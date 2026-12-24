// The series check (embre, 17 November): every series in the library is
// looked up online on a schedule (Attune › Compendium; once a month
// unless changed), quietly, one series at a time with a rest between, so it
// never gets in the way. Books found that weren't on a series' list before
// are kept here as "New in your series", for Sanctum and the series page.
// Nothing is added to the library: the person decides.
//
// A book stays on the list until it's in the library or the person ignores it
// (embre, 2 December); ignoring only takes it off New in your series. The list
// syncs with the other kept lists (keptStore.ts).

import { useEffect, useState } from "react";
import { api, isAndroid, isApp, isHome, isIOS, isWeb } from "../api";
import type { MissingBook, SeriesMatch, SeriesReview, SeriesSuggestion, SourceLink } from "../api/types";
import type { AppSettings } from "../settings/appSettings";
import { WATCH_LAST_KEY, checkWatched, lastWatchCheck } from "./watchList";
import { savedOnlineCover } from "../lib/onlineCover";
import { logTiming } from "../lib/timingLog";
import { onReadingChange, readingNow } from "../lib/readingNow";
import { keptByHand } from "../lib/keptStore";
import { noteMatchingLook, noteSeriesLookup } from "../lib/heatLog";

const LAST_KEY = "tbv.series.lastCheck";
const NEWS_KEY = "tbv.series.news";
const ART_KEY = "tbv.series.recoveredArt";
/** Sent when the news or the last check changes. */
export const SERIES_NEWS = "tbv:series-news";
/** Sent as a check moves on from one series to the next (Attune's progress), without the news changing. */
export const SERIES_PROGRESS = "tbv:series-progress";
/** A rest between series, so a large library's check never crowds other work. */
const REST_MS = 3_000;
/** How long after opening before a due check starts, and how often it's looked at after. */
const FIRST_LOOK_MS = 90_000;
const LOOK_EVERY_MS = 60 * 60_000;
/** After a book is closed, the wait before upkeep that gave way to it carries on. */
const AFTER_READING_MS = 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** A book found by the check that wasn't on its series' list before. */
export interface SeriesNews {
  series: string;
  key: string;
  title: string;
  position: number | null;
  authors: string[];
  coverUrl: string | null;
  foundAt: string;
  /** The pages the book was found on (0.195; older finds have none until looked up again). */
  links?: SourceLink[];
  /** Kept off New in your series by the person, though still missing from its series. */
  ignored?: boolean;
}

/** Tells one series' book apart from the rest. */
export const newsId = (n: Pick<SeriesNews, "series" | "key">) => `${n.series}|${n.key}`;

/** The series check can run here: the app, not the web or home versions. */
export const canCheckSeries = (isApp || api.kind === "preview") && !isWeb && !isHome;

/** Days between checks, or null for never. */
export function checkEveryDays(s: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">): number | null {
  switch (s.seriesCheck) {
    case "never":
      return null;
    case "day":
      return 1;
    case "week":
      return 7;
    case "month":
      return 30;
    case "year":
      return 365;
    case "custom":
      return Math.max(1, s.seriesCheckDays);
  }
}

/** Whether a check is due: never run, or the days have passed since the last. */
export function checkDue(s: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">, last: string | null, now = Date.now()): boolean {
  const days = checkEveryDays(s);
  if (days === null) return false;
  const at = last ? Date.parse(last) : NaN;
  return Number.isNaN(at) || now - at >= days * DAY_MS;
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Kept for this session only.
  }
  window.dispatchEvent(new Event(SERIES_NEWS));
}

export const lastSeriesCheck = (): string | null => read<string | null>(LAST_KEY, null);
export const seriesNews = (): SeriesNews[] => read<SeriesNews[]>(NEWS_KEY, []);

/** Takes books off the news for good: those now in the library. */
export function dropSeriesNews(ids: Iterable<string>) {
  const gone = new Set(ids);
  const news = seriesNews();
  const left = news.filter((n) => !gone.has(newsId(n)));
  if (left.length !== news.length) write(NEWS_KEY, left);
}

/** Ignores books (off New in your series, still missing from their series), or stops ignoring them. */
export function ignoreSeriesNews(ids: Iterable<string>, ignored: boolean) {
  const these = new Set(ids);
  // The person's choice: sent without waiting like the check's own finds.
  keptByHand("series");
  write(
    NEWS_KEY,
    seriesNews().map((n) => {
      if (!these.has(newsId(n))) return n;
      const { ignored: _was, ...rest } = n;
      return ignored ? { ...rest, ignored: true } : rest;
    }),
  );
}

/**
 * The news as it stands against each series' list: books now in the library
 * (or taken out of the series) are gone, and each book gets its pages from
 * the list when it has none of its own.
 */
export function newsAgainst(news: SeriesNews[], reviews: Map<string, SeriesReview>): { kept: SeriesNews[]; gone: string[] } {
  const kept: SeriesNews[] = [];
  const gone: string[] = [];
  for (const n of news) {
    const review = reviews.get(n.series);
    // A series not looked up here yet says nothing about its books.
    if (!review || review.checkedAt === null) {
      kept.push(n);
      continue;
    }
    const missing = review.missing.find((m) => m.key === n.key);
    if (!missing || missing.removed) {
      gone.push(newsId(n));
      continue;
    }
    kept.push(n.links?.length || !missing.links?.length ? n : { ...n, links: missing.links });
  }
  return { kept, gone };
}

/** The books on a series' list now that weren't on it before. */
export function newlyListed(before: MissingBook[], after: MissingBook[]): MissingBook[] {
  const known = new Set(before.map((m) => m.key));
  return after.filter((m) => !m.hidden && !m.removed && !known.has(m.key));
}

const RECHECK_KEY = "tbv.series.recheck";
const RECHECK = "0.250.18";
/**
 * How far this device's scheduled check has gone (kept here only, never
 * synced): the series looked up, and those that couldn't be reached with
 * how often they were tried. A check cut off (TBV closed, a book opened)
 * carries on from here instead of starting again from the first series
 * (heat while reading, embre 23 December: a phone needed about 9 hours
 * for 825 series and started over at every opening).
 */
const SCAN_KEY = "tbv.series.scan";
/** Tries for a series that can't be reached before it's left until the next check. */
const MOST_TRIES = 3;
/** The wait before series that couldn't be reached are tried again. */
const RETRY_AFTER_MS = 6 * 60 * 60_000;
/** Phones and tablets leave the one-time look-up of every series to a computer, whose lists arrive by sync. */
const onPhone = () => isIOS || isAndroid;

export interface SeriesScan {
  /** When this round of checking began. */
  began: string;
  /** Series (by name, folded) already looked up in this round. */
  done: string[];
  /** Series that couldn't be reached, and how often they were tried. */
  failed: Record<string, number>;
  /** Not before this time: the series still failing are tried again then. */
  retryAt?: string;
}

const fold = (name: string) => name.trim().toLowerCase();

export function readScan(): SeriesScan | null {
  const scan = read<SeriesScan | null>(SCAN_KEY, null);
  return scan && typeof scan.began === "string" && Array.isArray(scan.done) ? { ...scan, failed: scan.failed ?? {} } : null;
}

function saveScan(scan: SeriesScan | null) {
  try {
    if (scan) localStorage.setItem(SCAN_KEY, JSON.stringify(scan));
    else localStorage.removeItem(SCAN_KEY);
  } catch {
    // Starts from the first series next time, then.
  }
}

/**
 * The series a scheduled check still has to look up, in the library's
 * order: those not done in this round, leaving out the ones that failed too
 * often. A series added since the round began is simply among them; one
 * renamed or taken out is no longer listed, so it's never looked for.
 */
export function seriesLeft<T extends { name: string }>(all: T[], scan: SeriesScan | null): T[] {
  if (!scan) return all;
  const done = new Set(scan.done);
  return all.filter((s) => !done.has(fold(s.name)) && (scan.failed[fold(s.name)] ?? 0) < MOST_TRIES);
}

/** Whether a scheduled check may start now: not while failed series wait for their retry. */
export function scanReady(scan: SeriesScan | null, now = Date.now()): boolean {
  return !scan?.retryAt || now >= Date.parse(scan.retryAt);
}

let running: Promise<void> | null = null;
/** How far the running check is, for Attune. */
let progress: { done: number; total: number } | null = null;
export const seriesCheckProgress = () => progress;

/**
 * Looks every series up online, one at a time (or only the series named). A
 * check already running is joined, not started again. `scheduled`: started
 * by the schedule, so it keeps its place (SCAN_KEY), and stops while a book
 * is open to carry on later; one asked for (Check now) looks at every series.
 */
export function checkAllSeries(only?: string[], { scheduled = false, yieldToReading = scheduled }: { scheduled?: boolean; yieldToReading?: boolean } = {}): Promise<void> {
  running ??= (async () => {
    let stopped = false;
    try {
      const all = (await api.getCollectionsOverview()).series;
      let scan = scheduled && !only ? readScan() ?? { began: new Date().toISOString(), done: [], failed: {} } : null;
      if (scan) scan.retryAt = undefined;
      const series = only ? all.filter((s) => only.includes(s.name)) : seriesLeft(all, scan);
      progress = { done: 0, total: series.length };
      const began = performance.now();
      const secs = () => ((performance.now() - began) / 1000).toFixed(0);
      const carried = scan?.done.length ?? 0;
      logTiming("series check", only ? `started for ${series.length} series (${only.slice(0, 3).join(", ")}${only.length > 3 ? "…" : ""})` : carried ? `carrying on: ${series.length} series left, ${carried} done before` : `started for all ${series.length} series`);
      // Only a run that reached at least one series counts as a check: offline, it's tried again later.
      let reached = series.length === 0;
      for (const s of series) {
        // A scheduled check gives way to reading, and carries on afterwards.
        if (yieldToReading && readingNow()) {
          stopped = true;
          logTiming("series check", `paused while a book is open, after ${progress.done} of ${progress.total} series`);
          break;
        }
        try {
          const before = await api.seriesReview(s.name);
          // A book can open while the library is read: look again before going online (heat, 24 December).
          if (yieldToReading && readingNow()) {
            stopped = true;
            logTiming("series check", `paused while a book is open, after ${progress.done} of ${progress.total} series`);
            break;
          }
          noteSeriesLookup();
          const after = await api.findSeriesBooks(s.name, s.authors[0] ?? "");
          reached = true;
          if (scan) {
            scan.done.push(fold(s.name));
            delete scan.failed[fold(s.name)];
          }
          const found = newlyListed(before.missing, after.missing);
          // Only this series' news is worked out; the whole list is read and written again only when it changed.
          const news = seriesNews();
          const theirs = news.filter((n) => n.series === s.name);
          const { kept, gone } = newsAgainst(theirs, new Map([[s.name, after]]));
          const changed = gone.length > 0 || kept.some((n) => !theirs.includes(n));
          if (found.length || changed) {
            const others = news.filter((n) => n.series !== s.name);
            const now = new Date().toISOString();
            const was = new Map(kept.map((n) => [n.key, n]));
            const fresh = found.map((f): SeriesNews => ({
              series: s.name,
              key: f.key,
              title: f.title,
              position: f.position,
              authors: f.authors,
              coverUrl: f.coverUrl,
              foundAt: now,
              ...(f.links?.length ? { links: f.links } : {}),
              // Found again after it had left the list: still ignored if it was.
              ...(was.get(f.key)?.ignored ? { ignored: true } : {}),
            }));
            write(NEWS_KEY, [...others, ...kept.filter((n) => !found.some((f) => f.key === n.key)), ...fresh]);
          }
        } catch {
          // One series that can't be found online doesn't stop the rest; it's tried again later.
          if (scan) scan.failed[fold(s.name)] = (scan.failed[fold(s.name)] ?? 0) + 1;
        }
        if (scan) saveScan(scan);
        progress = { done: progress.done + 1, total: progress.total };
        if (progress.done % 100 === 0) logTiming("series check", `${progress.done} of ${progress.total} series after ${secs()} s`);
        // How far it is, for Attune (the news itself is announced only when it changes, by write()).
        window.dispatchEvent(new Event(SERIES_PROGRESS));
        await new Promise((r) => setTimeout(r, REST_MS));
      }
      if (stopped) return;
      logTiming("series check", `looked up ${series.length} series in ${secs()} s`);
      // New lists can mean books in the library that belong to them.
      void lookForSeriesMatches();
      if (only) return;
      // Series that couldn't be reached keep the check open, to be tried again later.
      // Only series still in the library count: one renamed or taken out since it failed is let go.
      if (scan) {
        const present = new Set(all.map((x) => fold(x.name)));
        scan.failed = Object.fromEntries(Object.entries(scan.failed).filter(([name]) => present.has(name)));
      }
      const failing = scan ? Object.values(scan.failed).filter((n) => n < MOST_TRIES).length : 0;
      if (scan && failing) {
        scan.retryAt = new Date(Date.now() + RETRY_AFTER_MS).toISOString();
        saveScan(scan);
        logTiming("series check", `${failing} series couldn't be reached; tried again later`);
      } else if (reached) {
        saveScan(null);
        write(LAST_KEY, new Date().toISOString());
      }
      // A check asked for also looks at watched authors and books; the schedule does that on its own (useWatchSchedule).
      if (!scheduled) await checkWatched().catch(() => 0);
    } finally {
      progress = null;
      running = null;
      window.dispatchEvent(new Event(SERIES_PROGRESS));
      window.dispatchEvent(new Event(SERIES_NEWS));
    }
  })();
  return running;
}

/**
 * Whether this device runs the scheduled check now. Never while a book is
 * open. On a phone or tablet, only when no other device has done it within
 * the chosen days (the last check syncs), so a computer in the library
 * does it for the phone; a library with only a phone still gets its check.
 */
export function scheduledCheckDue(
  settings: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">,
  last: string | null,
  scan: SeriesScan | null,
  now = Date.now(),
): boolean {
  if (readingNow() || !scanReady(scan, now)) return false;
  // A round already under way here carries on; otherwise it starts when due.
  return (!!scan && checkEveryDays(settings) !== null) || checkDue(settings, last, now);
}

/** Runs the check in the background when it's due (App). */
export function useSeriesSchedule(settings: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">) {
  const { seriesCheck, seriesCheckDays } = settings;
  useEffect(() => {
    if (!canCheckSeries || seriesCheck === "never") return;
    const look = () => {
      if (!running && navigator.onLine !== false && scheduledCheckDue({ seriesCheck, seriesCheckDays }, lastSeriesCheck(), readScan())) void checkAllSeries(undefined, { scheduled: true });
    };
    const first = window.setTimeout(() => {
      // Once after 0.250.18: every series is looked up again, so lists that an
      // online source filled with another series' books (the names that kept
      // swapping, embre 10 December) are made again from the sources that
      // really list them. Phones and tablets leave that to the computer:
      // the lists it makes arrive by sync.
      if (!onPhone() && !running && !readingNow() && navigator.onLine !== false && localStorage.getItem(RECHECK_KEY) !== RECHECK) {
        localStorage.setItem(RECHECK_KEY, RECHECK);
        logTiming("series check", `the one-time look-up of every series after ${RECHECK} is starting`);
        saveScan({ began: new Date().toISOString(), done: [], failed: {} });
        void checkAllSeries(undefined, { scheduled: true }).then(look);
      } else {
        if (onPhone()) localStorage.setItem(RECHECK_KEY, RECHECK);
        look();
      }
    }, FIRST_LOOK_MS);
    const every = window.setInterval(look, LOOK_EVERY_MS);
    // A check that gave way to a book carries on a little after it's closed.
    let after = 0;
    const off = onReadingChange((reading) => {
      window.clearTimeout(after);
      if (!reading) after = window.setTimeout(look, AFTER_READING_MS);
    });
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
      window.clearTimeout(after);
      off();
    };
  }, [seriesCheck, seriesCheckDays]);
}

/**
 * Watched authors and books are looked up on the same days as the series,
 * on a schedule of their own (they used to wait for the whole series check,
 * which a phone never finished). Not while a book is open. Every device
 * looks its own up: the list is short.
 */
export function useWatchSchedule(settings: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">) {
  const { seriesCheck, seriesCheckDays } = settings;
  useEffect(() => {
    if (!canCheckSeries || seriesCheck === "never") return;
    // Before this schedule, the last series check stood for the watched list
    // too: taken over once, before a series check can finish and move it.
    if (lastWatchCheck() === null) {
      const before = lastSeriesCheck();
      if (before) {
        try {
          localStorage.setItem(WATCH_LAST_KEY, before);
        } catch {
          // Looked up at the first chance instead.
        }
      }
    }
    const look = () => {
      if (readingNow() || navigator.onLine === false) return;
      if (checkDue({ seriesCheck, seriesCheckDays }, lastWatchCheck())) void checkWatched();
    };
    const first = window.setTimeout(look, FIRST_LOOK_MS + 30_000);
    const every = window.setInterval(look, LOOK_EVERY_MS);
    let after = 0;
    const off = onReadingChange((reading) => {
      window.clearTimeout(after);
      if (!reading) after = window.setTimeout(look, AFTER_READING_MS + 30_000);
    });
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
      window.clearTimeout(after);
      off();
    };
  }, [seriesCheck, seriesCheckDays]);
}

/**
 * New in your series as it should be shown: each series' list looked at, so
 * books now in the library are taken off (for good) and older finds get
 * their pages. `shown` leaves out ignored books; `ignored` is only those.
 */
export function useLiveSeriesNews(_refreshKey = 0) {
  // Opening a page only shows the saved list (embre, 2 December): books come
  // off it when they're added to the library (settleSeriesNews), never here.
  const { news } = useSeriesNews();
  const newest = [...news].sort((a, b) => b.foundAt.localeCompare(a.foundAt));
  return { shown: newest.filter((n) => !n.ignored), ignored: newest.filter((n) => n.ignored), all: newest };
}

type RecoveredArt = Record<string, SeriesNews[]>;

/** Artwork remains available after its listing is no longer missing. */
export function recoveredSeriesArt(bookId: string): SeriesNews[] {
  return read<RecoveredArt>(ART_KEY, {})[bookId] ?? [];
}

function keepSeriesArt(bookId: string, items: SeriesNews[]) {
  const existing = read<RecoveredArt>(ART_KEY, {});
  const withCovers = items.map((item) => ({ ...item, coverUrl: item.coverUrl ?? savedOnlineCover(item.title, item.authors) }));
  const joined = new Map((existing[bookId] ?? []).map((item) => [newsId(item), item]));
  for (const item of withCovers) {
    const before = joined.get(newsId(item));
    joined.set(newsId(item), { ...item, coverUrl: item.coverUrl ?? before?.coverUrl ?? null, links: item.links ?? before?.links });
  }
  write(ART_KEY, { ...existing, [bookId]: [...joined.values()] });
}

/** The person explicitly identified the copy. This does not merge records. */
export function recordConfirmedSeriesNews(bookId: string, listing: SeriesNews) {
  keepSeriesArt(bookId, [listing]);
  dropSeriesNews([newsId(listing)]);
}

/**
 * A single successful import commit changes only cached listings it can own.
 * Keep the original snapshot so simultaneous finishes cannot lose the artwork.
 */
export async function settleImportedSeriesNews(bookId: string): Promise<boolean> {
  const candidates = seriesNews();
  if (!candidates.length || !api.matchImportedSeriesListings) return false;
  try {
    const identities = candidates.map(({ series, key, title, authors, position }) => ({ series, key, title, authors, position }));
    const matched = (await api.matchImportedSeriesListings(bookId, identities)).flatMap((at) => candidates[at] ? [candidates[at]] : []);
    if (!matched.length) return false;
    keepSeriesArt(bookId, matched);
    dropSeriesNews(matched.map(newsId));
    return true;
  } catch {
    return false;
  }
}

/**
 * Asked for while a book is open (an import ending, a sync, a page left
 * loaded under the reader): New in your series and Might be in your series
 * are looked at once, a minute after the book is closed, whoever asked
 * (heat while reading, 23 December: 0.251.42 held back only App's own look).
 */
let deferred: { loud: boolean; off: () => void; timer?: number } | null = null;
function afterReading(loud: boolean): Promise<void> {
  if (deferred) {
    deferred.loud ||= loud;
    return Promise.resolve();
  }
  const off = onReadingChange((reading) => {
    const wait = deferred;
    if (!wait) return;
    window.clearTimeout(wait.timer);
    wait.timer = undefined;
    // Opened again within the minute: still waiting, one look after the last close.
    if (reading) return;
    wait.timer = window.setTimeout(() => {
      if (deferred !== wait || readingNow()) return;
      wait.off();
      deferred = null;
      void settleSeriesNews().then(() => lookForSeriesMatches({ quiet: !wait.loud }));
    }, AFTER_READING_MS);
  });
  deferred = { loud, off };
  return Promise.resolve();
}

let settling: Promise<void> | null = null;
/**
 * After books are added (an import finishing): takes the ones now in the
 * library off New in your series. Only the series on the list are looked at,
 * each reading just its own books (embre, 2 December: 0.195 read the whole
 * library once per series every time Sanctum or Compendium opened).
 */
export function settleSeriesNews(): Promise<void> {
  if (readingNow()) return afterReading(false);
  if (settling) return settling;
  settling = (async () => {
    const names = [...new Set(seriesNews().map((n) => n.series))];
    if (!names.length || !api.seriesNewsReview) return;
    const reviews = await api.seriesNewsReview(names);
    const byName = new Map(names.map((name, i) => [name, reviews[i]] as const).filter((e): e is readonly [string, SeriesReview] => !!e[1]));
    const now = seriesNews();
    const { kept, gone } = newsAgainst(now, byName);
    const links = new Map(kept.filter((n) => n.links?.length).map((n) => [newsId(n), n.links]));
    const goneIds = new Set(gone);
    const left = now.filter((n) => !goneIds.has(newsId(n)));
    const next = left.map((n) => (n.links?.length || !links.get(newsId(n)) ? n : { ...n, links: links.get(newsId(n)) }));
    if (gone.length || next.some((n, i) => n !== left[i])) write(NEWS_KEY, next);
  })()
    .catch(() => undefined)
    .finally(() => {
      settling = null;
    });
  return settling;
}

/** The news, the last check and how far a running one is, kept up to date. */
export function useSeriesNews() {
  const [state, setState] = useState(() => ({ news: seriesNews(), last: lastSeriesCheck(), progress: seriesCheckProgress() }));
  useEffect(() => {
    const changed = () => setState({ news: seriesNews(), last: lastSeriesCheck(), progress: seriesCheckProgress() });
    // A check moving on doesn't change the news: only how far it is is read again.
    const moved = () => setState((was) => ({ ...was, last: lastSeriesCheck(), progress: seriesCheckProgress() }));
    window.addEventListener(SERIES_NEWS, changed);
    window.addEventListener(SERIES_PROGRESS, moved);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener(SERIES_NEWS, changed);
      window.removeEventListener(SERIES_PROGRESS, moved);
      window.removeEventListener("storage", changed);
    };
  }, []);
  return state;
}

// Might be in your series (embre, 10 December): "TBV can tell when a book
// belongs to a series, so why doesn't it offer that at will?" Every series'
// books to approve are looked for across the whole library (on this device,
// no internet) after imports, syncs and series checks, and whenever asked;
// they're kept here so Missing from your library and a book's page show them
// at once.

const MATCHES_KEY = "tbv.series.matches";
const MATCHES_SEEN_KEY = "tbv.series.matchesSeen";
/** Sent with the number of books not offered before, after a look that wasn't asked for on the page. */
export const SERIES_MATCHES_FOUND = "tbv:series-matches-found";

export const seriesMatches = (): SeriesSuggestion[] => read<SeriesSuggestion[]>(MATCHES_KEY, []);
/** A series' name as it sorts: A to Z, without a leading "The", "A" or "An" (embre, 10 December). */
export const seriesSortName = (name: string) => name.trim().replace(/^(the|a|an)\s+/i, "");
export const bySeriesName = (a: string, b: string) => seriesSortName(a).localeCompare(seriesSortName(b), undefined, { sensitivity: "base", numeric: true });
export const matchId = (series: string, bookId: string) => `${series.trim().toLowerCase()}|${bookId}`;
/** How many books there are to approve (a book offered for two series counts once). */
export const matchCount = (all: SeriesSuggestion[]) => new Set(all.flatMap((s) => s.matches.map((m) => m.book.id))).size;

let looking: Promise<number> | null = null;
/** Counts Approve and Deny decisions, so a look started before one is never kept. */
let decisions = 0;

/** The first book a look found that wasn't offered before, for Review to go straight to (embre, 10 December). */
export type FreshMatch = { series: string; bookId: string };
let firstFresh: FreshMatch | null = null;
export const freshMatch = () => firstFresh;

const LABEL_LOOKUPS_KEY = "tbv.series.labelLookups";
const LABEL_RETRY_MS = 24 * 60 * 60 * 1000;
/**
 * Series named in books' details that were never looked up are looked up
 * now, so TBV can tell whether those books are right where they are (embre,
 * 10 December: "look it up"). One that can't be found isn't tried again for a day.
 */
function lookUpLabels(found: SeriesSuggestion[]): string[] {
  const tried = read<Record<string, string>>(LABEL_LOOKUPS_KEY, {});
  const now = Date.now();
  const names = [...new Set(found.flatMap((s) => s.unchecked ?? []))].filter((name) => {
    const at = tried[name.toLowerCase()];
    return !at || now - Date.parse(at) > LABEL_RETRY_MS;
  });
  if (!names.length) return [];
  for (const name of names) tried[name.toLowerCase()] = new Date(now).toISOString();
  write(LABEL_LOOKUPS_KEY, tried);
  return names;
}

/** Labels put off for a book (not looked up after all): tried again when it's closed, not a day later. */
function forgetLabelLookups(names: string[]) {
  const tried = read<Record<string, string>>(LABEL_LOOKUPS_KEY, {});
  for (const name of names) delete tried[name.toLowerCase()];
  write(LABEL_LOOKUPS_KEY, tried);
}

/**
 * Looks through the library for books that may be in a series their details
 * don't name. Returns how many weren't offered before. `quiet`: asked for on
 * the page that shows them, so no "found" notice.
 */
export function lookForSeriesMatches({ quiet = false }: { quiet?: boolean } = {}): Promise<number> {
  const find = api.seriesSuggestions;
  if (!find || !canCheckSeries) return Promise.resolve(0);
  if (readingNow()) return afterReading(!quiet).then(() => 0);
  looking ??= (async () => {
    try {
      // An Approve or Deny made while looking would be undone by the older
      // answer, so it looks again until no decision came in between.
      let found: SeriesSuggestion[];
      let at: number;
      const began = performance.now();
      let rounds = 0;
      do {
        at = decisions;
        found = await find();
        rounds += 1;
      } while (at !== decisions);
      logTiming("series check", `Might be in your series: looked through the library ${rounds === 1 ? "once" : `${rounds} times`} in ${((performance.now() - began) / 1000).toFixed(1)} s`);
      noteMatchingLook(performance.now() - began);
      const labels = lookUpLabels(found);
      found = found.filter((s) => s.matches.length);
      write(MATCHES_KEY, found);
      const ids = found.flatMap((s) => s.matches.map((m) => matchId(s.series, m.book.id)));
      const seen = new Set(read<string[]>(MATCHES_SEEN_KEY, []));
      const freshIds = ids.filter((id) => !seen.has(id));
      const fresh = new Set(freshIds.map((id) => id.slice(id.lastIndexOf("|") + 1))).size;
      if (freshIds.length) {
        const first = freshIds[0];
        const series = found.find((s) => s.series.trim().toLowerCase() === first.slice(0, first.lastIndexOf("|")))?.series ?? "";
        firstFresh = { series, bookId: first.slice(first.lastIndexOf("|") + 1) };
      }
      try {
        localStorage.setItem(MATCHES_SEEN_KEY, JSON.stringify([...new Set([...ids, ...seen])].slice(0, 5000)));
      } catch {
        // Offered again next time, then.
      }
      // Their lists, once looked up, say whether those books belong here or there.
      // Not while a book is open: then the whole look is made again once it's closed.
      if (labels.length) {
        const putOff = () => {
          forgetLabelLookups(labels);
          void afterReading(!quiet);
        };
        if (readingNow()) putOff();
        else
          void checkAllSeries(labels, { yieldToReading: true }).then(() => {
            // Stopped for a book: the labels it didn't reach (and the ones it did, cheaply) go again after.
            if (readingNow()) putOff();
            else void lookForSeriesMatches({ quiet });
          });
      }
      return fresh;
    } catch {
      return 0;
    } finally {
      looking = null;
    }
  })();
  return looking.then((fresh) => {
    if (fresh > 0 && !quiet) window.dispatchEvent(new CustomEvent(SERIES_MATCHES_FOUND, { detail: { count: fresh, first: firstFresh } }));
    return fresh;
  });
}

/** Takes books off Might be in your series at once, before the next look. */
function dropMatches(series: string, matches: SeriesMatch[]) {
  decisions += 1;
  const gone = new Set(matches.map((m) => matchId(series, m.book.id)));
  write(
    MATCHES_KEY,
    seriesMatches()
      .map((s) => ({ ...s, matches: s.matches.filter((m) => !gone.has(matchId(s.series, m.book.id))) }))
      .filter((s) => s.matches.length),
  );
}

/**
 * A book's details were saved by hand (Edit info, Find info online): an
 * edit is a decision too, so a look already running never brings the row
 * back, and Missing from your library and For review look again once the
 * saving stops (embre, 11 December).
 */
let editTimer: number | undefined;
export function detailsEdited(bookIds: string[]) {
  if (!bookIds.length) return;
  decisions += 1;
  // One look after a burst of saves (a whole selection edited is one look,
  // not one per book), on this device only.
  window.clearTimeout(editTimer);
  editTimer = window.setTimeout(() => {
    void settleSeriesNews().then(() => lookForSeriesMatches({ quiet: true }));
  }, EDIT_SETTLE_MS);
}
const EDIT_SETTLE_MS = 1500;

/** Puts books back on Might be in your series when saving a decision failed. */
function restoreMatches(series: string, matches: SeriesMatch[]) {
  decisions += 1;
  const all = seriesMatches();
  const here = all.find((s) => s.series === series);
  if (here) {
    const ids = new Set(here.matches.map((m) => m.book.id));
    here.matches = [...here.matches, ...matches.filter((m) => !ids.has(m.book.id))].sort((a, b) => (a.position ?? Infinity) - (b.position ?? Infinity));
  } else {
    all.push({ series, matches });
  }
  write(MATCHES_KEY, all);
}

/** What an approval writes: its number, the last number of an omnibus, and the series it replaces. */
export const approvalOf = (m: SeriesMatch, replace?: string | null) => ({ bookId: m.book.id, position: m.position, end: m.end ?? null, replace: replace ?? null });

let settleTimer: number | undefined;
const touched = new Set<string>();
/**
 * After a burst of decisions, once the person stops for a moment: Missing
 * from your library and the matches are looked at again, once (embre, 10
 * December: every Approve re-read everything and froze the page).
 */
function settleSoon(bookIds: string[]) {
  bookIds.forEach((id) => touched.add(id));
  window.clearTimeout(settleTimer);
  settleTimer = window.setTimeout(() => {
    const ids = [...touched];
    touched.clear();
    void (async () => {
      for (const id of ids) await settleImportedSeriesNews(id);
      await settleSeriesNews();
      await lookForSeriesMatches({ quiet: true });
    })();
  }, SETTLE_MS);
}
const SETTLE_MS = 3000;

/**
 * Approve: the books go into the series (with their numbers), come off
 * Missing from your library, and the rest is looked at again. The same
 * everywhere it's offered: a series' page, a book's page, Missing from your
 * library. `replace`: the series in its details this one replaces.
 */
export async function approveSeriesMatches(series: string, matches: SeriesMatch[], replace?: string | null): Promise<SeriesReview> {
  dropMatches(series, matches);
  try {
    const review = await api.approveSeriesMatches(series, matches.map((m) => approvalOf(m, replace)));
    settleSoon(matches.map((m) => m.book.id));
    return review;
  } catch (e) {
    restoreMatches(series, matches);
    throw e;
  }
}

/** Approve on a page of many books: off the list at once, saved without reading anything back. */
export async function approveQuietly(series: string, matches: SeriesMatch[], replace?: string | null): Promise<void> {
  if (!api.placeInSeries) {
    await approveSeriesMatches(series, matches, replace);
    return;
  }
  dropMatches(series, matches);
  try {
    await api.placeInSeries(series, matches.map((m) => approvalOf(m, replace)));
    settleSoon(matches.map((m) => m.book.id));
  } catch (e) {
    restoreMatches(series, matches);
    throw e;
  }
}

/** Deny: never offered for that series again. */
export async function denySeriesMatches(series: string, matches: SeriesMatch[]): Promise<SeriesReview> {
  dropMatches(series, matches);
  try {
    return await api.denySeriesMatches(series, matches.map((m) => m.book.id));
  } catch (e) {
    restoreMatches(series, matches);
    throw e;
  }
}

/** Deny on a page of many books: off the list at once, saved without reading anything back. */
export async function denyQuietly(series: string, matches: SeriesMatch[]): Promise<void> {
  if (!api.denyInSeries) {
    await denySeriesMatches(series, matches);
    return;
  }
  dropMatches(series, matches);
  try {
    await api.denyInSeries(series, matches.map((m) => m.book.id));
  } catch (e) {
    restoreMatches(series, matches);
    throw e;
  }
}

/** Might be in your series, kept up to date. */
export function useSeriesMatches(): SeriesSuggestion[] {
  const [all, setAll] = useState(seriesMatches);
  useEffect(() => {
    const changed = () => setAll(seriesMatches());
    window.addEventListener(SERIES_NEWS, changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener(SERIES_NEWS, changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  return all;
}
