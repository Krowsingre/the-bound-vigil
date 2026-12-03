// Discover's Downloads list: what the browser brought down, kept on this
// device (the last 50), so it's still there next time with Retry, Read now
// and Send with Grimoire.

import { useEffect, useState, useSyncExternalStore } from "react";
import { api } from "../api";
import type { BrowserEvent } from "../api/types";
import { workspaceFrame, workspaceHost } from "../shell/workspaceFrame";
import { readBrowserPrefs } from "./browserPrefs";

export const BOOK_FILE = /\.(epub|kepub|pdf|mobi|azw3?|fb2|cbz|cbr|djvu|txt|docx?|rtf|m4b|mp3|m4a)(\?|#|$)/i;

export interface Fetched {
  id: string;
  name: string;
  state: "coming" | "checking" | "done" | "failed" | "importing" | "importFailed" | "added" | "kept";
  direct?: boolean;
  media?: "ebook" | "audio" | "document" | "other";
  savedTo?: string;
  error?: string;
  securityBlocked?: boolean;
  path?: string;
  /** Where it came from, for Retry. */
  url?: string;
  sourceUrl?: string;
  /** The tab it came down in. */
  tab?: string;
  /** Once added: the id its book has in the library. */
  bookId?: string;
  /** Still waiting for an answer: add it, keep it, or not. */
  asking?: boolean;
  /** When it started, as milliseconds since 1970. */
  at: number;
  /** TBV already fetched it itself after the page's download failed. */
  fellBack?: boolean;
  /** Didn't finish, but the same file came down later, so nothing is left to try again. */
  retried?: boolean;
}

const KEY = "tbv.browser.downloads";
/** The history keeps this many finished rows, failed ones included (embre, 3 December). */
export const MOST_DOWNLOADS = 200;
const interrupted = "The transfer is no longer running.";
/** What a download someone stopped says, in the history. */
export const STOPPED_BY_YOU = "You stopped it.";
/** How long a page's download may go with nothing new before TBV takes it over. */
export const STALL_MS = 90_000;

/** Didn't finish, and nothing since brought the same file down: one to try again. */
export const needsRetry = (d: Fetched) => (d.state === "failed" || d.state === "importFailed") && !d.retried;

const SUCCEEDED = new Set<Fetched["state"]>(["done", "added", "kept"]);
/** Marks failures whose file came down later from the same address. */
function markRetried(rows: Fetched[]): Fetched[] {
  const got = new Map<string, number>();
  for (const row of rows) {
    if (row.url && SUCCEEDED.has(row.state)) got.set(row.url, Math.max(got.get(row.url) ?? 0, row.at));
  }
  return rows.map((row) => row.state === "failed" && !row.retried && row.url && (got.get(row.url) ?? -1) >= row.at ? { ...row, retried: true } : row);
}

export function readDownloads(): Fetched[] {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]") as unknown;
    if (!Array.isArray(saved)) return [];
    return (
      saved
        .filter((d): d is Fetched => !!d && typeof d.id === "string" && typeof d.name === "string" && typeof d.state === "string")
        .map((d) => ({ ...d, at: typeof d.at === "number" ? d.at : 0 }))
    );
  } catch {
    return [];
  }
}

export function writeDownloads(list: Fetched[]): void {
  try {
    const pending = (d: Fetched) => isActiveDownload(d) || d.asking;
    localStorage.setItem(KEY, JSON.stringify([...list.filter(pending), ...list.filter((d) => !pending(d)).slice(0, MOST_DOWNLOADS)]));
  } catch {
    // Forgotten after this visit.
  }
}

export const isActiveDownload = (d: Fetched) => d.state === "coming" || d.state === "checking" || d.state === "importing";

interface DownloadStore {
  downloads?: Fetched[];
  listeners: Set<() => void>;
  answering: Set<string>;
  sources: Map<string, string>;
  classifying: Set<string>;
}
const host = workspaceHost as Window & { tbvDownloadStore?: DownloadStore };
const store = (workspaceFrame ? host.tbvDownloadStore : undefined) ?? {
  listeners: new Set(), answering: new Set(), sources: new Map(), classifying: new Set(),
} as DownloadStore;
if (!workspaceFrame) host.tbvDownloadStore = store;
const { listeners, answering } = store;

export function rememberDownloadSource(tab: string, url: string | undefined) {
  if (url && /^https?:\/\//i.test(url) && !BOOK_FILE.test(url)) store.sources.set(tab, url);
  else if (!url) store.sources.delete(tab);
}

export function downloadSource(tab: string, file?: string) {
  const source = store.sources.get(tab);
  return source === file ? undefined : source;
}

export function hasActiveTransfer(tab: string) {
  return snapshot().some((row) => row.tab === tab && row.state === "coming");
}

// Switching screens
// leaves this store and its native event subscription in place.
function snapshot(): Fetched[] {
  return store.downloads ??= markRetried(readDownloads().map((d) => {
    if (d.state === "importing") return { ...d, state: "importFailed", asking: !!d.path, error: "The app closed during import." };
    return d;
  }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useDownloads() {
  return useSyncExternalStore(subscribe, snapshot);
}

export function setDownloads(update: (rows: Fetched[]) => Fetched[]) {
  const next = markRetried(update(snapshot()));
  store.downloads = [...next.filter((d) => isActiveDownload(d) || d.asking), ...next.filter((d) => !isActiveDownload(d) && !d.asking).slice(0, MOST_DOWNLOADS)]
    .sort((a, b) => b.at - a.at);
  writeDownloads(store.downloads);
  listeners.forEach((listener) => listener());
}

function updateDownload(id: string, change: Partial<Fetched>) {
  setDownloads((rows) => rows.map((d) => d.id === id ? { ...d, ...change } : d));
}

export async function answerDownload(d: Fetched, how: "add" | "keep", toast: (message: string) => void) {
  const current = snapshot().find((row) => row.id === d.id);
  if (!current?.path || !current.asking || answering.has(d.id)) return;
  const path = current.path;
  answering.add(d.id);
  try {
    if (how === "add") {
      updateDownload(d.id, { state: "importing", asking: false, error: undefined });
      await api.browserAddDownload(path, d.id);
    } else {
      const prefs = readBrowserPrefs();
      const folder = prefs.askDownloadFolder ? await api.chooseFolder("Save download to this folder", prefs.downloadFolder) : prefs.downloadFolder;
      if (prefs.askDownloadFolder && !folder) return;
      const where = await api.browserKeepDownload(path, folder);
      updateDownload(d.id, { state: "kept", asking: false, savedTo: where, error: undefined });
      toast(`Saved to ${where}`);
    }
  } catch (e) {
    if (how === "add") updateDownload(d.id, { state: "importFailed", asking: true, error: String(e) });
    toast(String(e));
  } finally {
    answering.delete(d.id);
  }
}

export async function removeDownloads(ids: string[], toast: (message: string) => void) {
  const deleteFiles = readBrowserPrefs().deleteTemporaryWithHistory;
  for (const id of ids) {
    const row = snapshot().find((item) => item.id === id);
    if (!row || isActiveDownload(row) || answering.has(id)) continue;
    answering.add(id);
    try {
      if (deleteFiles && row.path) await api.browserDiscardDownload(row.path);
      setDownloads((rows) => rows.filter((item) => item.id !== id));
    } catch (error) {
      toast(String(error));
    } finally {
      answering.delete(id);
    }
  }
}

export async function temporaryDownloads(remove: boolean) {
  const active = snapshot().filter((row) => isActiveDownload(row) || answering.has(row.id)).map((row) => row.id);
  const result = await api.browserTemporaryDownloads(active, remove);
  if (remove && result.removed.length) {
    const gone = new Set(result.removed.map((id) => id.toLowerCase()));
    setDownloads((rows) => rows.map((row) => {
      const directory = row.path?.split(/[\\/]/).at(-2);
      return directory && gone.has(directory.toLowerCase())
        ? { ...row, path: undefined, asking: false } : row;
    }));
  }
  return result;
}

async function finishDownload(row: Fetched, toast: (message: string) => void) {
  if (!row.path || store.classifying.has(row.id)) return;
  store.classifying.add(row.id);
  try {
    const media = await api.browserDownloadKind(row.path);
    updateDownload(row.id, { state: "done", media, asking: true });
    if (media === "other") await answerDownload(row, "keep", toast);
    else if (media === "ebook" && readBrowserPrefs().addWithoutAsking) await answerDownload(row, "add", toast);
  } catch (error) {
    // Keep a completed file available for manual import if classification failed.
    updateDownload(row.id, { state: "done", asking: true, error: String(error) });
  } finally {
    store.classifying.delete(row.id);
  }
}

/**
 * A book file the page's own download couldn't finish (the browser
 * interrupted it), by its link or by the name the site gave it, is fetched once by TBV itself and added to the library,
 * as "Download and add to library" does by hand. Once means once: the mark
 * is kept on the row, so leaving Nexus and coming back doesn't fetch it again
 * (that was one click saving the same book 5 or 6 times).
 */
function fallBack(row: Fetched | undefined, toast: (message: string) => void) {
  // TBV's own downloads have no page to fall back from, unless TBV closed under them.
  if (!row || row.state !== "failed" || row.fellBack || row.retried || row.securityBlocked || row.direct) return;
  // Many book sites' links don't end in .epub or the like, but the file they send is named as a book.
  if (!row.url || !/^https?:\/\//i.test(row.url) || !(BOOK_FILE.test(row.url) || BOOK_FILE.test(row.name))) return;
  updateDownload(row.id, { fellBack: true });
  void api.downloadWebBook(row.url, row.name, row.sourceUrl).then(
    () => toast(`“${row.name}” didn't finish in the page, so TBV downloaded it itself.`),
    () => undefined,
  );
}

function receiveDownload(event: BrowserEvent, toast: (message: string) => void) {
  if (event.kind === "downloadStart" || event.kind === "directDownloadStart") {
    const row: Fetched = {
      id: event.id, name: event.name, url: event.url, at: Date.now(), state: "coming",
      ...(event.kind === "directDownloadStart" ? { direct: true, sourceUrl: event.sourceUrl ?? undefined } : {
        tab: event.tab,
        sourceUrl: downloadSource(event.tab, event.url),
      }),
    };
    setDownloads((rows) => [row, ...rows.filter((d) => d.id !== row.id)]);
  } else if (event.kind === "download") {
    const before = snapshot().find((d) => d.id === event.id);
    if (before && before.state !== "coming" && before.error !== interrupted) return;
    const direct = before?.direct === true;
    const row: Fetched = {
      ...before, direct, id: event.id, name: event.name, tab: event.tab,
      path: event.path || undefined, at: before?.at ?? Date.now(),
      state: event.ok && event.path ? direct ? "importing" : "checking" : "failed",
      asking: false,
      error: event.error ?? undefined,
      securityBlocked: event.securityBlocked,
    };
    setDownloads((rows) => [row, ...rows.filter((d) => d.id !== row.id)]);
    if (row.state === "checking" && row.path) void finishDownload(row, toast);
    else fallBack(snapshot().find((d) => d.id === row.id), toast);
  } else if (event.kind === "downloadImport") {
    if (!snapshot().some((row) => row.id === event.id && row.state === "importing")) return;
    updateDownload(event.id, {
      state: event.bookId ? "added" : "importFailed",
      bookId: event.bookId ?? undefined, asking: !event.bookId,
      ...(event.bookId && !event.error ? { path: undefined } : {}),
      error: event.error ?? undefined,
    });
    if (event.error) toast(event.error);
  }
}

export function listenForDownloads(toast: (message: string) => void) {
  const stop = api.onBrowserEvent((event) => receiveDownload(event, toast));
  for (const row of snapshot()) {
    if (row.state === "checking") {
      if (row.path) void finishDownload(row, toast);
      else updateDownload(row.id, { state: "failed", error: "The downloaded file is missing." });
    }
  }
  const missing = new Set<string>();
  /** A page's download: what had come when it last moved, and when. */
  const moved = new Map<string, { received: number; at: number }>();
  /**
   * A page's download with nothing new for 90 seconds (a site that stopped
   * sending, or one waiting behind others to the same site) is taken over:
   * the page's transfer stops and a book file comes down through TBV's own
   * downloads, which take turns (embre, 3 December: "downloads appear to stall").
   */
  const watchStalls = async () => {
    if (!api.browserDownloadProgress) return;
    const pages = snapshot().filter((row) => row.state === "coming" && !row.direct);
    for (const id of moved.keys()) if (!pages.some((row) => row.id === id)) moved.delete(id);
    if (!pages.length) return;
    const now = Date.now();
    const got = new Map((await api.browserDownloadProgress(pages.map((row) => row.id))).map((p) => [p.id, p.received]));
    if (disposed) return;
    const stillComing = (id: string) => snapshot().find((d) => d.id === id)?.state === "coming";
    for (const row of pages) {
      // No measurement (a Mac's or Linux's web view, or none yet) is not zero bytes.
      const received = got.get(row.id);
      if (received === undefined) continue;
      const last = moved.get(row.id);
      if (!last || received !== last.received) {
        moved.set(row.id, { received, at: now });
        continue;
      }
      if (now - last.at < STALL_MS) continue;
      moved.delete(row.id);
      // It may have finished while TBV was asking: then it's left as it is.
      if (!stillComing(row.id)) continue;
      await api.browserCancelDownload(row.id).catch(() => undefined);
      if (disposed || !stillComing(row.id)) continue;
      updateDownload(row.id, { state: "failed", error: `Nothing came for ${STALL_MS / 1000} seconds, so the page's download was stopped.` });
      fallBack(snapshot().find((d) => d.id === row.id), toast);
    }
  };
  let disposed = false;
  let checking = false;
  const reconcile = async () => {
    if (checking || !api.browserDownloadStatus) return;
    void watchStalls().catch(() => undefined);
    const pending = snapshot().filter((row) => row.state === "coming" || (row.direct && row.state === "importing"));
    if (!pending.length) return;
    checking = true;
    try {
      const status = await api.browserDownloadStatus(pending.map((row) => row.id));
      if (disposed) return;
      const finished = new Set(status.finished.filter((event) => event.kind === "download").map((event) => event.id));
      for (const event of status.finished) {
        if (snapshot().some((row) => row.id === event.id)) receiveDownload(event, toast);
      }
      const active = new Set(status.active);
      for (const row of pending) {
        if (snapshot().find((item) => item.id === row.id)?.state !== "coming") continue;
        if (finished.has(row.id) || active.has(row.id)) missing.delete(row.id);
        else if (missing.has(row.id)) {
          updateDownload(row.id, { state: "failed", error: interrupted });
          fallBack(snapshot().find((d) => d.id === row.id), toast);
        } else {
          // WebKit can finish just before its completion event reaches Rust.
          missing.add(row.id);
        }
      }
      const waiting = new Set(snapshot().filter((row) => row.state === "coming").map((row) => row.id));
      for (const id of missing) if (!waiting.has(id)) missing.delete(id);
    } catch {
      // A failed status check cannot establish that a download stopped.
      missing.clear();
    } finally {
      checking = false;
    }
  };
  void reconcile();
  const timer = api.browserDownloadStatus ? setInterval(() => void reconcile(), 2_000) : undefined;
  return () => {
    disposed = true;
    clearInterval(timer);
    stop();
  };
}

/** What a download's line says under its name. */
export function downloadState(d: Fetched): string {
  switch (d.state) {
    case "coming":
      return "Downloading…";
    case "checking":
      return "Checking file…";
    case "failed":
      return d.retried ? "Didn't finish, came down later" : d.error === STOPPED_BY_YOU ? "Stopped" : "Didn't finish";
    case "importing":
      return "Adding to your library…";
    case "importFailed":
      return "Couldn't add to your library";
    case "added":
      return "Added to your library";
    case "kept":
      return d.savedTo ? `Saved to ${d.savedTo}` : "Saved to Downloads";
    default:
      return "Downloaded";
  }
}

/** How far a download has come, and how fast. */
export interface Progress {
  received: number;
  /** The whole size, when the site gave it. */
  total: number | null;
  /** Bytes a second over the last few seconds; null until there's enough to tell. */
  speed: number | null;
  /** Waiting for its turn: TBV's own downloads go three at a time. */
  waiting?: boolean;
}

/** Sizes as other browsers show them: 820 KB, 3.2 MB, 1.4 GB. */
export function bytesText(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  const units = ["KB", "MB", "GB"];
  let n = bytes / 1000;
  let unit = 0;
  while (n >= 1000 && unit < units.length - 1) {
    n /= 1000;
    unit++;
  }
  return `${n < 10 ? n.toFixed(1) : Math.round(n)} ${units[unit]}`;
}

function timeLeft(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} sec left`;
  if (seconds < 3600) return `${Math.round(seconds / 60)} min left`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.round((seconds % 3600) / 60);
  return minutes ? `${hours} hr ${minutes} min left` : `${hours} hr left`;
}

/** "3.2 of 15 MB · 2.1 MB/s · 6 sec left", leaving out what isn't known. */
export function progressText(p: Progress): string {
  if (p.waiting) return "Waiting for its turn…";
  const parts: string[] = [];
  if (p.total) {
    const [got, whole] = [bytesText(p.received), bytesText(p.total)];
    const unit = whole.split(" ")[1];
    parts.push(got.endsWith(` ${unit}`) ? `${got.split(" ")[0]} of ${whole}` : `${got} of ${whole}`);
  } else {
    parts.push(bytesText(p.received));
  }
  if (p.speed && p.speed > 0) {
    parts.push(`${bytesText(p.speed)}/s`);
    if (p.total && p.total > p.received) parts.push(timeLeft((p.total - p.received) / p.speed));
  }
  return parts.join(" · ");
}

/** How far along a download is, 0 to 1; null when its size isn't known. */
export function progressShare(p: Progress | undefined): number | null {
  return p?.total ? Math.min(1, p.received / p.total) : null;
}

/** How long the speed is averaged over. */
const SPEED_WINDOW_MS = 3000;

/** Asks how far these downloads have come, twice a second while any are under way. */
export function useDownloadProgress(ids: string[]): Record<string, Progress> {
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const key = ids.join(",");
  useEffect(() => {
    const wanted = key ? key.split(",") : [];
    if (!wanted.length || !api.browserDownloadProgress) {
      setProgress({});
      return;
    }
    const samples = new Map<string, { at: number; received: number }[]>();
    let stopped = false;
    const ask = () =>
      void api.browserDownloadProgress!(wanted).then(
        (rows) => {
          if (stopped) return;
          const now = Date.now();
          const next: Record<string, Progress> = {};
          for (const row of rows) {
            const seen = (samples.get(row.id) ?? []).filter((s) => now - s.at <= SPEED_WINDOW_MS);
            seen.push({ at: now, received: row.received });
            samples.set(row.id, seen);
            const first = seen[0];
            const span = (now - first.at) / 1000;
            next[row.id] = { received: row.received, total: row.total, waiting: row.waiting, speed: span >= 0.9 ? Math.max(0, (row.received - first.received) / span) : null };
          }
          setProgress(next);
        },
        () => undefined,
      );
    ask();
    const timer = window.setInterval(ask, 500);
    return () => {
      stopped = true;
      window.clearInterval(timer);
    };
  }, [key]);
  return progress;
}
