import { describe, expect, it } from "vitest";
import type { WatchedBook } from "../api/types";
import { authorUpdate, bookUpdate, isOut, markOut, watchStatus, seriesBooks, seriesUpdate, titleKey, unwatch, watchList, whenLine, type WatchedAuthor, type WatchedSeries, type WatchedTitle } from "./watchList";

const now = Date.UTC(2026, 10, 19);
const book = (key: string, date: string | null): WatchedBook => ({ key, title: key, authors: ["A. Writer"], date, coverUrl: null, link: null });
const author: WatchedAuthor = { kind: "author", name: "A. Writer", addedAt: "", known: [], primed: false };

describe("watching", () => {
  it("knows when a book is out, by the start of its date", () => {
    expect(isOut("2026-11-19", now)).toBe(true);
    expect(isOut("2026-11-20", now)).toBe(false);
    expect(isOut("2026-11", now)).toBe(true);
    expect(isOut("2027", now)).toBe(false);
    expect(isOut(null, now)).toBe(false);
  });

  it("first look: only books still to come are news, and they're followed", () => {
    const first = authorUpdate(author, [book("old", "2001"), book("soon", "2027-03-04")], now);
    expect(first.news.map((n) => [n.kind, n.key])).toEqual([["announced", "soon"]]);
    expect(first.follow.map((b) => b.key)).toEqual(["soon"]);
    expect(first.author).toMatchObject({ primed: true, known: ["old", "soon"] });
  });

  it("after that, a book not seen before is news, out or announced", () => {
    const primed = { ...author, primed: true, known: ["old"] };
    const next = authorUpdate(primed, [book("old", "2001"), book("surprise", "2026-11-01"), book("later", null)], now);
    expect(next.news.map((n) => [n.kind, n.key])).toEqual([["released", "surprise"], ["announced", "later"]]);
    expect(next.follow.map((b) => b.key)).toEqual(["later"]);
  });

  it("a watched book: its date announced, then out once", () => {
    const watched: WatchedTitle = { kind: "book", key: "w", title: "W", author: "A. Writer", date: null, coverUrl: null, link: null, addedAt: "", released: false };
    const dated = bookUpdate(watched, book("w", "2026-12-01"), now);
    expect(dated.news.map((n) => n.kind)).toEqual(["announced"]);
    expect(bookUpdate(dated.book, null, now).news).toEqual([]);
    const out = bookUpdate(dated.book, null, Date.UTC(2026, 11, 1));
    expect(out.news.map((n) => n.kind)).toEqual(["released"]);
    expect(bookUpdate(out.book, null, Date.UTC(2026, 11, 2)).news).toEqual([]);
  });

  it("says when", () => {
    expect(whenLine({ kind: "released", date: "2020" })).toBe("Out now");
    expect(whenLine({ kind: "announced", date: null })).toBe("Announced");
    expect(whenLine({ kind: "announced", date: "2027" })).toBe("Coming 2027");
  });
  it("a watched book's date can move later without calling it out", () => {
    const followed: WatchedTitle = { kind: "book", key: "next", title: "next", author: "A. Writer", date: "2026-11-10", coverUrl: null, link: null, addedAt: "", released: false, auto: true };
    const moved = bookUpdate({ ...followed, date: "2026-12-01" }, book("next", "2027-02-01"), now);
    expect(moved.book.date).toBe("2027-02-01");
    expect(moved.news).toEqual([]);
  });

  it("a book said to be out by hand is out from today, and a lookup keeps it out", () => {
    const mine: WatchedTitle = { kind: "book", key: "bond to ascend", title: "Bond to Ascend", author: "Kaz Velveto", date: null, coverUrl: null, link: null, addedAt: "", released: false };
    localStorage.setItem("tbv.watch.list", JSON.stringify([mine]));
    markOut(mine, now);
    const marked = watchList()[0] as WatchedTitle;
    expect(marked).toMatchObject({ released: true, date: "2026-11-19" });
    expect(watchStatus(marked, now)).toMatch(/^Out /);
    expect(bookUpdate(marked, null, now).news).toEqual([]);
    localStorage.clear();
  });

  it("stopping an author also stops the books followed for them", () => {
    localStorage.setItem("tbv.watch.list", JSON.stringify([
      author,
      { kind: "book", key: "next", title: "Next", author: "A. Writer", date: null, coverUrl: null, link: null, addedAt: "", released: false, auto: true },
      { kind: "book", key: "mine", title: "Mine", author: "A. Writer", date: null, coverUrl: null, link: null, addedAt: "", released: false },
    ]));
    unwatch(author);
    expect(watchList().map((w) => (w.kind === "book" ? w.key : w.name))).toEqual(["mine"]);
    localStorage.clear();
  });
  it("keys titles as the core does, so one book is one watch", () => {
    expect(titleKey("The Next Book: A Novel")).toBe("next book");
    expect(titleKey("Monte-Cristo (Vol. 1)")).toBe("monte cristo");
    expect(titleKey("A")).toBe("a");
    expect(titleKey("Él & Ñu")).toBe("él ñu");
  });

  it("watches a series as it does an author, and its followed books go with it", () => {
    const series: WatchedSeries = { kind: "series", name: "Mystic Knight", author: "Ryan Jackson", addedAt: "", known: [], primed: false };
    const books = seriesBooks([
      { title: "Mystic Knight: Fallout", authors: ["Ryan Jackson"], published: "2025-05-01", coverUrl: null, links: [{ url: "https://x/3" }] },
      { title: "Mystic Knight: Unforgotten", authors: ["Ryan Jackson"], published: "2027-02", coverUrl: null },
    ]);
    const first = seriesUpdate(series, books, now);
    expect(first.news.map((n) => n.kind)).toEqual(["announced"]);
    expect(first.follow[0]).toMatchObject({ series: "Mystic Knight", auto: true, author: "Ryan Jackson" });
    expect(first.series).toMatchObject({ primed: true, known: books.map((b) => b.key) });
    expect(books[0].link).toBe("https://x/3");
    localStorage.setItem("tbv.watch.list", JSON.stringify([first.series, ...first.follow, { ...author, name: "Ryan Jackson" }]));
    // Letting the author go keeps the series' books; letting the series go takes them.
    unwatch({ ...author, name: "Ryan Jackson" });
    expect(watchList().map((w) => w.kind)).toEqual(["series", "book"]);
    unwatch(first.series);
    expect(watchList()).toEqual([]);
  });
});
