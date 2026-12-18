// Files from servers as books: an audiobook's parts are one book, and each
// book has one row that goes Queued → Downloading → Adding to Archive → how
// it ended (embre, 13 December). A download that came down isn't Added until
// the import says the book is in.

import type { QueuedServerFile, ServerQueueCounts } from "../api/types";
import { formatBytes } from "../settings/controls";

export interface ServerBook {
  key: string;
  batch: string;
  serverName: string;
  parts: QueuedServerFile[];
}

export type BookStage =
  | { kind: "queued" }
  | { kind: "downloading"; done: number; size: number }
  | { kind: "adding" }
  | { kind: "added"; title: string | null; bookId: string | null }
  | { kind: "already"; title: string; bookId: string }
  | { kind: "inArchive"; title: string; bookId: string; how: string }
  | { kind: "skipped"; title: string; bookId: string; path: string; import: number; blocked: boolean; reason: string; archiveId?: string }
  | { kind: "notABook" }
  | { kind: "importFailed"; reason: string }
  | { kind: "downloadFailed"; error: string };

/** The rows, one per book, in the order they were chosen. */
export function serverBooks(rows: QueuedServerFile[]): ServerBook[] {
  const out: ServerBook[] = [];
  const byKey = new Map<string, ServerBook>();
  for (const f of rows) {
    const key = f.book ? `${f.batch}\u0000${f.book}` : `file-${f.id}`;
    const known = byKey.get(key);
    if (known) known.parts.push(f);
    else {
      const book = { key, batch: f.batch, serverName: f.serverName, parts: [f] };
      byKey.set(key, book);
      out.push(book);
    }
  }
  return out;
}

export function bookStage(parts: QueuedServerFile[]): BookStage {
  const moving = parts.some((f) => f.state === "waiting" || f.state === "downloading");
  const failed = parts.find((f) => f.state === "failed");
  if (failed && !moving) {
    const importFailed = parts.find((f) => f.outcome?.kind === "importFailed");
    if (importFailed?.outcome?.kind === "importFailed") return { kind: "importFailed", reason: importFailed.outcome.reason };
    return { kind: "downloadFailed", error: failed.error ?? "Couldn't be downloaded." };
  }
  if (moving) {
    if (parts.every((f) => f.state === "waiting")) return { kind: "queued" };
    const size = parts.reduce((n, f) => n + f.size, 0);
    const done = parts.reduce((n, f) => n + (f.state === "downloading" ? f.bytesDone : f.state === "waiting" || f.state === "failed" ? 0 : f.size), 0);
    return { kind: "downloading", done, size };
  }
  const outcome = parts.find((f) => f.outcome)?.outcome;
  switch (outcome?.kind) {
    case "added":
      return { kind: "added", title: outcome.title, bookId: outcome.bookId };
    case "already":
      return { kind: "already", title: outcome.title, bookId: outcome.bookId };
    case "inArchive":
      return { kind: "inArchive", title: outcome.title, bookId: outcome.bookId, how: outcome.how };
    case "skipped":
      return { ...outcome, kind: "skipped" };
    case "notABook":
      return { kind: "notABook" };
    case "importFailed":
      return { kind: "importFailed", reason: outcome.reason };
  }
  // Done before TBV kept how imports went.
  if (parts.every((f) => f.state === "done")) return { kind: "added", title: null, bookId: null };
  return { kind: "adding" };
}

/** The book's name: its title once it's in, else its audiobook folder or file name. */
export function bookName(book: ServerBook, stage: BookStage = bookStage(book.parts)): string {
  if ("title" in stage && stage.title) return stage.title;
  const first = book.parts[0];
  if (book.parts.length > 1 && first.book) return first.book.split("/").filter(Boolean).pop() ?? first.name;
  return first.name;
}

export type Tone = "ok" | "now" | "bad" | "wait" | "same";

export function stageText(stage: BookStage, size: number): { text: string; tone: Tone } {
  switch (stage.kind) {
    case "queued":
      return { text: `Queued · ${formatBytes(size)}`, tone: "wait" };
    case "downloading":
      return { text: `Downloading ${formatBytes(stage.done)} of ${formatBytes(stage.size)}`, tone: "now" };
    case "adding":
      return { text: "Adding to Archive…", tone: "now" };
    case "added":
      return { text: "Added to Archive", tone: "ok" };
    case "already":
      return { text: "Already in your Archive", tone: "same" };
    case "inArchive":
      return { text: `Already in your Archive, not downloaded (${stage.how.toLowerCase()})`, tone: "same" };
    case "skipped":
      return { text: stage.reason, tone: "same" };
    case "notABook":
      return { text: "Downloaded, but it isn't a book format TBV reads", tone: "bad" };
    case "importFailed":
      return { text: `Downloaded, but couldn't be added: ${stage.reason}`, tone: "bad" };
    case "downloadFailed":
      return { text: `Download failed: ${stage.error}`, tone: "bad" };
  }
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One line for a batch (or all of them): how many books, and how they ended. */
export function countsText(c: ServerQueueCounts): string {
  const parts: string[] = [];
  if (c.added) parts.push(`${c.added} added`);
  if (c.already) parts.push(`${c.already} already in your Archive`);
  if (c.skipped) parts.push(`${c.skipped} skipped`);
  if (c.importFailed) parts.push(`${c.importFailed} couldn't be added`);
  if (c.downloadFailed) parts.push(`${plural(c.downloadFailed, "download")} failed`);
  const left = c.books - c.booksDone;
  const head = left > 0 ? `${c.booksDone} of ${plural(c.books, "book")} done` : `${plural(c.books, "book")}, all done`;
  return parts.length ? `${head} · ${parts.join(", ")}` : head;
}

/** The same counts the app keeps, for the preview. */
export function serverCountsOf(files: QueuedServerFile[]): ServerQueueCounts {
  const count = (...states: QueuedServerFile["state"][]) => files.filter((f) => states.includes(f.state)).length;
  const c: ServerQueueCounts = {
    total: files.length,
    waiting: count("waiting"),
    downloading: count("downloading"),
    downloaded: count("downloaded", "importing"),
    done: count("done"),
    failed: count("failed"),
    bytesTotal: files.reduce((n, f) => n + f.size, 0),
    bytesDone: files.reduce((n, f) => n + (f.state === "waiting" || (f.state === "failed" && f.outcome?.kind !== "importFailed") ? 0 : f.state === "downloading" ? f.bytesDone : f.size), 0),
    books: 0, booksDone: 0, added: 0, already: 0, skipped: 0, downloadFailed: 0, importFailed: 0,
  };
  for (const book of serverBooks(files)) {
    c.books += 1;
    const s = bookStage(book.parts);
    const ended = { added: "added", already: "already", inArchive: "already", skipped: "skipped", notABook: "importFailed", importFailed: "importFailed", downloadFailed: "downloadFailed" } as const;
    if (s.kind in ended) {
      c[ended[s.kind as keyof typeof ended]] += 1;
      c.booksDone += 1;
    }
  }
  return c;
}
