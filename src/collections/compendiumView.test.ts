import { describe, expect, it } from "vitest";
import type { BookPreview } from "../api/types";
import type { CompendiumFilter } from "./compendiumView";
import { NO_FILTER, savedSort, seriesBooks, viewCompendium } from "./compendiumView";

const book = (id: string, extra: Partial<BookPreview>): BookPreview =>
  ({
    id,
    title: id,
    authors: [],
    format: "epub",
    status: "unread",
    addedAt: "2026-01-01T00:00:00Z",
    lastOpenedAt: null,
    totalProgression: null,
    rating: null,
    series: null,
    tags: [],
    ...extra,
  }) as BookPreview;

const books = [
  book("Persuasion", { authors: ["Jane Austen"], status: "in_progress", totalProgression: 0.4, addedAt: "2026-03-01T00:00:00Z", rating: 4 }),
  book("Émile", { authors: ["Jean-Jacques Rousseau"], status: "read", lastOpenedAt: "2026-05-01T00:00:00Z" }),
  book("Dracula", { authors: ["Bram Stoker"], format: "m4b", status: "in_progress", totalProgression: 0.8, lastOpenedAt: "2026-06-01T00:00:00Z" }),
];
const ids = (list: BookPreview[]) => list.map((b) => b.id);

describe("filtering and sorting a compendium", () => {
  it("keeps the compendium's own order unless asked", () => {
    expect(ids(viewCompendium(books, "", NO_FILTER, "own"))).toEqual(["Persuasion", "Émile", "Dracula"]);
  });

  it("finds words in any order, without accents", () => {
    expect(ids(viewCompendium(books, "emile", NO_FILTER, "own"))).toEqual(["Émile"]);
    expect(ids(viewCompendium(books, "austen jane", NO_FILTER, "own"))).toEqual(["Persuasion"]);
  });

  it("shows one kind of book", () => {
    const only = (kinds: CompendiumFilter["kinds"], stages: CompendiumFilter["stages"] = []) => ({ kinds, stages });
    expect(ids(viewCompendium(books, "", only(["audiobook"]), "own"))).toEqual(["Dracula"]);
    expect(ids(viewCompendium(books, "", only(["ebook"]), "own"))).toEqual(["Persuasion", "Émile"]);
    expect(ids(viewCompendium(books, "", only([], ["in_progress"]), "own"))).toEqual(["Persuasion", "Dracula"]);
    expect(ids(viewCompendium(books, "", only([], ["read"]), "own"))).toEqual(["Émile"]);
  });

  it("ticks several kinds and stages at once", () => {
    const more = [...books, book("Notes", { format: "pdf", status: "unread" })];
    expect(ids(viewCompendium(more, "", { kinds: ["ebook", "document"], stages: ["unread", "in_progress"] }, "own"))).toEqual(["Persuasion", "Notes"]);
    expect(ids(viewCompendium(more, "", { kinds: ["audiobook", "document"], stages: [] }, "own"))).toEqual(["Dracula", "Notes"]);
  });

  it("turns any sort round", () => {
    expect(ids(viewCompendium(books, "", NO_FILTER, "title", true))).toEqual(["Persuasion", "Émile", "Dracula"]);
    expect(ids(viewCompendium(books, "", NO_FILTER, "own", true))).toEqual(["Dracula", "Émile", "Persuasion"]);
  });

  it("sorts", () => {
    expect(ids(viewCompendium(books, "", NO_FILTER, "title"))).toEqual(["Dracula", "Émile", "Persuasion"]);
    expect(ids(viewCompendium(books, "", NO_FILTER, "author"))).toEqual(["Persuasion", "Émile", "Dracula"]);
    expect(ids(viewCompendium(books, "", NO_FILTER, "recently_added"))).toEqual(["Persuasion", "Dracula", "Émile"]);
    expect(ids(viewCompendium(books, "", NO_FILTER, "recently_opened"))).toEqual(["Dracula", "Émile", "Persuasion"]);
    expect(ids(viewCompendium(books, "", NO_FILTER, "progress"))).toEqual(["Dracula", "Persuasion", "Émile"]);
    expect(ids(viewCompendium(books, "", NO_FILTER, "rating"))).toEqual(["Persuasion", "Dracula", "Émile"]);
  });

  it("sorts by the Archive's series, genre and language too, with books that have none last", () => {
    const more = [
      book("Persuasion", { series: null, genres: ["Romance"], language: "en" }),
      book("Émile", { series: "Treatises", seriesIndex: 2, genres: [], language: "fr" }),
      book("Dracula", { series: "Treatises", seriesIndex: 1, genres: ["Gothic"], language: null }),
    ];
    expect(ids(viewCompendium(more, "", NO_FILTER, "series"))).toEqual(["Dracula", "Émile", "Persuasion"]);
    expect(ids(viewCompendium(more, "", NO_FILTER, "genre"))).toEqual(["Dracula", "Persuasion", "Émile"]);
    expect(ids(viewCompendium(more, "", NO_FILTER, "language"))).toEqual(["Persuasion", "Émile", "Dracula"]);
  });

  it("reads a sort saved under its old name", () => {
    localStorage.setItem("tbv.compendium.sort", JSON.stringify({ c1: "added" }));
    expect(savedSort("c1")).toBe("recently_added");
    localStorage.clear();
  });
});

describe("a series fanned out in a compendium", () => {
  it("goes in series order, a side story just after the book it follows, unnumbered last", () => {
    const list = [
      book("Three", { series: "Saga", seriesIndex: 3 }),
      book("Loose", { series: "Saga", seriesIndex: null }),
      book("Side", { series: "Saga", seriesIndex: null, seriesPlaces: [{ name: "Saga", number: null, after: 1 }] } as Partial<BookPreview>),
      book("One", { series: "Saga", seriesIndex: 1 }),
      book("Two", { series: "saga", seriesIndex: 2 }),
    ];
    expect(seriesBooks(list, "Saga").map((b) => b.id)).toEqual(["One", "Side", "Two", "Three", "Loose"]);
  });
});
