import { describe, expect, it } from "vitest";
import type { NoteItem } from "../api/types";
import { noteHeadline, personalTitle, placeLine } from "./noteInfo";
import { notesPageOf } from "./noteQuery";

const note = (over: Partial<NoteItem>): NoteItem => ({
  id: "n",
  kind: "highlight",
  book: null,
  excerpt: "",
  note: null,
  title: null,
  color: null,
  locator: null,
  createdAt: "2026-10-01T00:00:00Z",
  updatedAt: "2026-10-01T00:00:00Z",
  ...over,
});

describe("notes", () => {
  it("Book: Last Read puts the book read most recently first, notes in page order (embre, 29 December)", () => {
    const book = (id: string, title: string) => ({ id: `sha256:${id}` as const, title, authors: [], coverPath: null });
    const list = [
      note({ id: "a2", book: book("a", "Alpha"), locator: { totalProgression: 0.5 } }),
      note({ id: "a1", book: book("a", "Alpha"), locator: { totalProgression: 0.1 } }),
      note({ id: "b1", book: book("b", "Beta"), locator: { totalProgression: 0.3 } }),
      note({ id: "p", kind: "personal", book: null }),
    ];
    const opened: Record<string, string> = { "sha256:a": "2026-12-01T00:00:00Z", "sha256:b": "2026-12-20T00:00:00Z" };
    const page = notesPageOf(list, { tab: "all", sort: "book", search: null, colors: [] } as never, (id) => opened[id]);
    expect(page.notes.map((n) => n.id)).toEqual(["b1", "a1", "a2", "p"]);
  });

  it("says where a note is, as far as it knows", () => {
    expect(placeLine(note({ locator: { chapter: "Chapter 8", pageIndex: 316 } }))).toBe("Chapter 8 · p. 317");
    expect(placeLine(note({ locator: { pageIndex: 0 } }))).toBe("p. 1");
    expect(placeLine(note({}))).toBe("");
  });

  it("shows the highlighted words and your own", () => {
    expect(noteHeadline(note({ excerpt: "words" }))).toEqual({ quote: "words", text: null });
    expect(noteHeadline(note({ kind: "annotation", excerpt: "words", note: "mine" }))).toEqual({ quote: "words", text: "mine" });
    expect(noteHeadline(note({ kind: "book_note", note: "about it" }))).toEqual({ quote: null, text: "about it" });
  });

  it("names a personal note by its title or first words", () => {
    expect(personalTitle(note({ kind: "personal", title: "Plan" }))).toBe("Plan");
    expect(personalTitle(note({ kind: "personal", note: "one two three four five six seven" }))).toBe("one two three four five six…");
    expect(personalTitle(note({ kind: "personal" }))).toBe("Untitled note");
  });
});
