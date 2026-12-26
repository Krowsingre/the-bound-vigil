import { describe, expect, it } from "vitest";
import type { WatchedBook } from "../api/types";
<<<<<<< HEAD
import { authorUpdate, bookKey, bookUpdate, byNumber, editWatched, fillWatched, isOut, isWatchingBook, sameNumber, seriesNumber, unwatchBook, watchBook, markOut, realDate, repairMarkedDates, watchStatus, seriesBooks, seriesUpdate, titleKey, unwatch, watchList, whenLine, type WatchedAuthor, type WatchedSeries, type WatchedTitle } from "./watchList";
=======
import { authorUpdate, bookKey, bookUpdate, byNumber, editWatched, isOut, isWatchingBook, sameNumber, seriesNumber, unwatchBook, watchBook, markOut, realDate, repairMarkedDates, watchStatus, seriesBooks, seriesUpdate, titleKey, unwatch, watchList, whenLine, type WatchedAuthor, type WatchedSeries, type WatchedTitle } from "./watchList";
>>>>>>> cb6c3135db7394cea3fac25ba09066d99f59b0bd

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
    expect(whenLine({ kind: "announced", date: null })).toBe("No date found");
    expect(whenLine({ kind: "announced", date: "2027" })).toBe("Coming 2027");
  });
  it("a watched book's date can move later without calling it out", () => {
    const followed: WatchedTitle = { kind: "book", key: "next", title: "next", author: "A. Writer", date: "2026-11-10", coverUrl: null, link: null, addedAt: "", released: false, auto: true };
    const moved = bookUpdate({ ...followed, date: "2026-12-01" }, book("next", "2027-02-01"), now);
    expect(moved.book.date).toBe("2027-02-01");
    expect(moved.news).toEqual([]);
  });

  it("a book said to be out by hand is out with no made-up date, and a lookup fills in the real one", () => {
    const mine: WatchedTitle = { kind: "book", key: "bond to ascend", title: "Bond to Ascend", author: "Kaz Velveto", date: null, coverUrl: null, link: null, addedAt: "", released: false };
    localStorage.setItem("tbv.watch.list", JSON.stringify([mine]));
    markOut(mine, now);
    const marked = watchList()[0] as WatchedTitle;
    expect(marked).toMatchObject({ released: true, date: null, markedOut: true });
    expect(watchStatus(marked, now)).toBe("Out, no date found");
    expect(bookUpdate(marked, null, now).news).toEqual([]);
    const dated = bookUpdate(marked, { key: "bond to ascend", title: "Bond to Ascend", authors: ["Kaz Velveto"], date: "2026-08-14", coverUrl: null, link: null }, now);
    expect(dated.book.date).toBe("2026-08-14");
    expect(dated.news).toEqual([]);
    localStorage.clear();
  });

  it("a date already found that's past stays when the book is said to be out", () => {
    const mine: WatchedTitle = { kind: "book", key: "x", title: "X", author: "A", date: "2026-10-02", coverUrl: null, link: null, addedAt: "", released: false };
    localStorage.setItem("tbv.watch.list", JSON.stringify([mine]));
    markOut(mine, now);
    expect(watchList()[0]).toMatchObject({ released: true, date: "2026-10-02" });
    localStorage.clear();
  });

  it("books marked out before the fix lose the day they were marked, once; books out before they were watched keep theirs", () => {
    const book = (key: string, date: string, extra: Partial<WatchedTitle> = {}): WatchedTitle =>
      ({ kind: "book", key, title: key, author: "A", date, coverUrl: null, link: null, addedAt: "2026-11-01T10:00:00.000Z", released: true, ...extra });
    localStorage.setItem("tbv.watch.list", JSON.stringify([
      book("marked", "2026-12-26"),
      book("older", "2026-08-14"),
      book("month", "2026-12"),
      book("followed", "2026-12-20", { auto: true }),
      book("coming", "2027-03-01", { released: false }),
    ]));
    expect(repairMarkedDates()).toBe(true);
    const after = watchList() as WatchedTitle[];
    expect(after.map((b) => b.date)).toEqual([null, "2026-08-14", "2026-12", "2026-12-20", "2027-03-01"]);
    expect(after[0].markedOut).toBe(true);
    localStorage.setItem("tbv.watch.list", JSON.stringify([book("marked", "2026-12-26")]));
    expect(repairMarkedDates()).toBe(false);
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

  it("says when a book was checked, unless no source could be asked (embre, 4 December)", () => {
    const b: WatchedTitle = { kind: "book", key: "x", title: "X", author: "A", date: null, coverUrl: null, link: null, addedAt: "", released: false };
    expect(bookUpdate(b, null, now).book.checkedAt).toBe(new Date(now).toISOString());
    expect(bookUpdate({ ...b, checkedAt: "2026-01-01T00:00:00.000Z" }, null, now, true).book.checkedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("keeps book 7 apart from book 1 of the same name", () => {
    expect(bookKey("The Land of Chaos (Book 7)", 7)).toBe("land of chaos #7");
    expect(bookKey("The Land of Chaos", null)).toBe("land of chaos");
    expect(sameNumber("The Land of Chaos (Book 7)", 7)).toBe(true);
    expect(sameNumber("The Land of Chaos 7", 7)).toBe(true);
    expect(sameNumber("The Land of Chaos #1", 7)).toBe(false);
    expect(sameNumber("The Land of Chaos: Book 1", 7)).toBe(false);
    expect(sameNumber("The Land of Chaos", 7)).toBe(true);
    expect(seriesNumber("2,5")).toBe(2.5);
    expect(seriesNumber("")).toBeUndefined();
    expect(seriesNumber("seven")).toBeUndefined();
    const list = [
      { title: "Chaos", position: 1, authors: ["P"], coverUrl: null },
      { title: "Chaos", position: 7, authors: ["P"], published: "2027-01", coverUrl: null },
    ];
    expect(byNumber(list, 7)).toMatchObject({ date: "2027-01" });
    expect(byNumber(list, 3)).toBeNull();
    localStorage.clear();
    watchBook("The Land of Chaos", "Patrick Stewart", { series: "The Land of Chaos", number: 1 });
    watchBook("The Land of Chaos", "Patrick Stewart", { series: "The Land of Chaos", number: 7 });
    expect(watchList().map((w) => (w.kind === "book" ? w.key : ""))).toEqual(["land of chaos #1", "land of chaos #7"]);
    expect(isWatchingBook("The Land of Chaos", 7)).toBe(true);
    unwatchBook("The Land of Chaos", 1);
    expect(watchList().map((w) => (w.kind === "book" ? w.number : 0))).toEqual([7]);
    localStorage.clear();
  });

  it("edits what's watched: a new title or number is looked up afresh", () => {
    localStorage.clear();
    watchBook("Bond to Ascend", "Kaz Velveto");
    const [first] = watchList() as WatchedTitle[];
    localStorage.setItem("tbv.watch.list", JSON.stringify([{ ...first, date: "2027-01", checkedAt: "x" }]));
    expect(editWatched(watchList()[0], { series: "Bond to Ascend", number: 2 })).toBeNull();
    expect(watchList()[0]).toMatchObject({ key: "bond to ascend #2", inSeries: "Bond to Ascend", number: 2, date: null });
    localStorage.setItem("tbv.watch.list", JSON.stringify([{ ...watchList()[0], date: "2027-01" }]));
    expect(editWatched(watchList()[0], { series: "Bond to Ascend Saga" })).toBeNull();
    expect(watchList()[0]).toMatchObject({ inSeries: "Bond to Ascend Saga", date: null });
    watchBook("Arcanivore", "Michael Dalton");
    expect(editWatched(watchList()[1], { title: "Bond to Ascend", series: "Bond to Ascend", number: 2 })).toMatch(/already/);
    localStorage.setItem("tbv.watch.list", JSON.stringify([
      { ...author, name: "Patrik Stewart", primed: true },
      { kind: "book", key: "y", title: "Y", author: "Patrik Stewart", date: null, coverUrl: null, link: null, addedAt: "", released: false, auto: true },
    ]));
    expect(editWatched(watchList()[0], { name: "Patrick Stewart" })).toBeNull();
    expect(watchList()).toEqual([expect.objectContaining({ kind: "author", name: "Patrick Stewart", primed: false })]);
    localStorage.clear();
  });
});

describe("realDate", () => {
  it("drops placeholder years and keeps only the year of a 1 January guess", () => {
    expect(realDate("2200-01-01")).toBeNull();
    expect(realDate("2031-01-01")).toBe("2031");
    expect(realDate("2026-11-04")).toBe("2026-11-04");
    expect(realDate(null)).toBeNull();
  });
});

describe("Extract metadata for a watched book", () => {
  const mine: WatchedTitle = { kind: "book", key: "bond to ascend", title: "Bond to Ascend", author: "Kaz Velveto", date: null, coverUrl: null, link: null, addedAt: "2026-12-01T00:00:00Z", released: false };
  it("keeps the date given, makes a past one out, and later checks don't change it", async () => {
    localStorage.setItem("tbv.watch.list", JSON.stringify([mine]));
    expect(await fillWatched(mine.key, { date: "2026-08-03", link: "https://www.amazon.com/dp/B0ABC12345" }, Date.UTC(2026, 11, 26))).toBe(true);
    const kept = watchList()[0] as WatchedTitle;
    expect(kept).toMatchObject({ date: "2026-08-03", released: true, datedByHand: true, link: "https://www.amazon.com/dp/B0ABC12345" });
    expect(bookUpdate(kept, { key: kept.key, title: kept.title, authors: [kept.author], date: "2027-01-01", coverUrl: null, link: null }).book.date).toBe("2026-08-03");
    expect(await fillWatched("not watched", { date: "2026", link: null })).toBe(false);
    localStorage.clear();
  });
});
