import { describe, expect, it } from "vitest";
import type { QueuedServerFile } from "../api/types";
import { took } from "./ServerRows";
import { bookName, bookStage, countsText, serverBooks, serverCountsOf, stageText } from "./serverBooks";

let next = 1;
const file = (over: Partial<QueuedServerFile>): QueuedServerFile => ({
  id: next++,
  serverName: "Seedbox",
  remote: "/books/Dracula.epub",
  name: "Dracula.epub",
  size: 2_000_000,
  bytesDone: 0,
  state: "waiting",
  error: null,
  startedAt: null,
  finishedAt: null,
  batch: "b1",
  ...over,
});

const text = (f: QueuedServerFile) => stageText(bookStage([f]), f.size).text;

describe("server rows", () => {
  it("say how long a download took", () => {
    expect(took("2026-10-21T10:00:00Z", "2026-10-21T10:00:45Z")).toBe("45 s");
    expect(took("2026-10-21T10:00:00Z", "2026-10-21T10:03:20Z")).toBe("3 min 20 s");
    expect(took("2026-10-21T10:00:00Z", "2026-10-21T11:05:00Z")).toBe("1 h 5 min");
    expect(took(null, "2026-10-21T11:05:00Z")).toBeNull();
  });

  it("go Queued, Downloading, Adding to Archive, then say how the import went", () => {
    expect(text(file({}))).toMatch(/^Queued/);
    expect(text(file({ state: "downloading", bytesDone: 1_000_000 }))).toMatch(/^Downloading/);
    expect(text(file({ state: "importing" }))).toBe("Adding to Archive…");
    // Down isn't added: the row waits for the import.
    expect(text(file({ state: "importing" }))).not.toMatch(/Added/);
    expect(text(file({ state: "done", outcome: { kind: "added", title: "Dracula", bookId: "b" } }))).toBe("Added to Archive");
    expect(text(file({ state: "done", outcome: { kind: "already", title: "Dracula", bookId: "b" } }))).toBe("Already in your Archive");
    expect(text(file({ state: "importing", outcome: { kind: "skipped", title: "Dracula", bookId: "b", path: "p", import: 4, blocked: false, reason: "Deleted before, skipped" } }))).toBe("Deleted before, skipped");
  });

  it("tell a failed download from a failed import", () => {
    expect(bookStage([file({ state: "failed", error: "The connection was lost." })])).toEqual({ kind: "downloadFailed", error: "The connection was lost." });
    expect(text(file({ state: "failed", error: "Damaged", outcome: { kind: "importFailed", reason: "Damaged" } }))).toBe("Downloaded, but couldn't be added: Damaged");
  });

  it("show an audiobook's parts as one book", () => {
    const parts = [
      file({ name: "01.mp3", book: "Audiobooks/Frankenstein", state: "downloaded", size: 10 }),
      file({ name: "02.mp3", book: "Audiobooks/Frankenstein", state: "downloading", bytesDone: 5, size: 10 }),
      file({ name: "Carmilla.epub" }),
    ];
    const books = serverBooks(parts);
    expect(books).toHaveLength(2);
    expect(bookName(books[0])).toBe("Frankenstein");
    expect(bookStage(books[0].parts)).toEqual({ kind: "downloading", done: 15, size: 20 });
    const c = serverCountsOf(parts);
    expect([c.total, c.books, c.booksDone]).toEqual([3, 2, 0]);
  });

  it("sum up a batch in one line", () => {
    const c = serverCountsOf([
      file({ state: "done", outcome: { kind: "added", title: "A", bookId: "a" } }),
      file({ state: "done", outcome: { kind: "already", title: "B", bookId: "b" } }),
      file({ state: "failed", error: "Lost" }),
      file({}),
    ]);
    expect(countsText(c)).toBe("3 of 4 books done · 1 added, 1 already in your Archive, 1 download failed");
  });
});
