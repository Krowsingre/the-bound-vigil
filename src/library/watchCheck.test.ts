// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({
  watchAuthorBooks: vi.fn(async () => []),
  watchFindBook: vi.fn(async (): Promise<unknown> => null),
  findSeriesBooks: vi.fn(async (): Promise<unknown> => ({ missing: [] })),
}));
vi.mock("../api", () => ({ api: native }));

it("an empty check doesn't stop later ones", async () => {
  localStorage.clear();
  const { checkWatched, watchAuthor } = await import("./watchList");
  await checkWatched();
  watchAuthor("A. Writer");
  await checkWatched();
  expect(native.watchAuthorBooks).toHaveBeenCalledWith("A. Writer");
});

it("“It's out” said while a check is looking the book up stays said", async () => {
  localStorage.clear();
  const { checkWatched, markOut, watchList } = await import("./watchList");
  const book = { kind: "book", key: "bond to ascend", title: "Bond to Ascend", author: "Kaz Velveto", date: null, coverUrl: null, link: null, addedAt: "", released: false };
  localStorage.setItem("tbv.watch.list", JSON.stringify([book]));
  let answer: (value: null) => void = () => undefined;
  native.watchFindBook.mockImplementationOnce(() => new Promise((done) => { answer = done; }));
  const checking = checkWatched();
  await vi.waitFor(() => expect(native.watchFindBook).toHaveBeenCalled());
  markOut(book as Parameters<typeof markOut>[0]);
  answer(null);
  await checking;
  expect(watchList()[0]).toMatchObject({ released: true });
});

it("a book watched by its number is found by that number, never as book 1 of the same name", async () => {
  localStorage.clear();
  const { checkWatched, watchList } = await import("./watchList");
  const at = (n: number) => ({ kind: "book", key: `land of chaos #${n}`, title: "The Land of Chaos", author: "Patrick Stewart", date: null, coverUrl: null, link: null, addedAt: "", released: false, inSeries: "The Land of Chaos", number: n });
  localStorage.setItem("tbv.watch.list", JSON.stringify([at(7), at(9)]));
  native.findSeriesBooks.mockResolvedValue({
    missing: [
      { title: "The Land of Chaos 7", position: 7, authors: ["Patrick Stewart"], published: "2027-05", coverUrl: null },
      { title: "The Land of Chaos 8", position: 8, authors: ["Patrick Stewart"], published: "2027-09", coverUrl: null },
    ],
  });
  // Not in the series' list: by its title, where only book 1 is found.
  native.watchFindBook.mockResolvedValue({ key: "land of chaos", title: "The Land of Chaos: Book 1", authors: ["Patrick Stewart"], date: "2024-01-01", coverUrl: null, link: null });
  await checkWatched();
  expect(native.findSeriesBooks).toHaveBeenCalledTimes(1);
  const [seven, nine] = watchList() as { date: string | null; checkedAt?: string; released: boolean }[];
  expect(seven).toMatchObject({ date: "2027-05", released: false });
  expect(seven.checkedAt).toBeTruthy();
  expect(nine).toMatchObject({ date: null, released: false });
}, 15_000);

it("a first look reports books out lately, and nothing ignored or already in the library", async () => {
  localStorage.clear();
  const { checkWatched, ignoreWatchResult, watchAuthor, watchNews, watchList, setRecentDays } = await import("./watchList");
  const day = 24 * 60 * 60_000;
  const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
  const book = (title: string, date: string) => ({ key: title.toLowerCase(), title, authors: ["A. Writer"], date, coverUrl: null, link: null });
  native.watchAuthorBooks.mockResolvedValueOnce([
    book("Last Month", iso(Date.now() - 30 * day)),
    book("Long Ago", iso(Date.now() - 400 * day)),
    book("Owned Already", iso(Date.now() - 10 * day)),
    book("Coming Soon", iso(Date.now() + 30 * day)),
    book("Not Wanted", iso(Date.now() + 60 * day)),
  ] as never);
  (native as Record<string, unknown>).watchInLibrary = vi.fn(async (books: { title: string }[]) => books.map((b) => b.title === "Owned Already"));
  ignoreWatchResult({ key: "not wanted", title: "Not Wanted", authors: ["A. Writer"] });
  setRecentDays(90);
  watchAuthor("A. Writer");
  await checkWatched();
  expect(watchNews().map((n) => n.title).sort()).toEqual(["Coming Soon", "Last Month"]);
  // Followed until it's out: only the one still to come that isn't ignored.
  expect(watchList().flatMap((w) => (w.kind === "book" ? [w.title] : []))).toEqual(["Coming Soon"]);
  delete (native as Record<string, unknown>).watchInLibrary;
});

it("news of a book now in the library comes off, and a book watched by hand says it's there", async () => {
  localStorage.clear();
  const { settleWatchWithLibrary, watchNews, watchList, watchStatus } = await import("./watchList");
  const mine = { kind: "book", key: "bond to ascend", title: "Bond to Ascend", author: "Kaz Velveto", date: "2026-11-01", coverUrl: null, link: null, addedAt: "", released: true };
  localStorage.setItem("tbv.watch.list", JSON.stringify([mine]));
  localStorage.setItem("tbv.watch.news", JSON.stringify([
    { kind: "released", key: "bond to ascend", title: "Bond to Ascend", authors: ["Kaz Velveto"], date: "2026-11-01", coverUrl: null, link: null, foundAt: "" },
    { kind: "announced", key: "other", title: "Other", authors: ["Kaz Velveto"], date: "2027", coverUrl: null, link: null, foundAt: "" },
  ]));
  (native as Record<string, unknown>).watchInLibrary = vi.fn(async (books: { title: string }[]) => books.map((b) => b.title === "Bond to Ascend"));
  await settleWatchWithLibrary();
  expect(watchNews().map((n) => n.title)).toEqual(["Other"]);
  const [book] = watchList();
  expect(book).toMatchObject({ inLibrary: true });
  expect(watchStatus(book as Parameters<typeof watchStatus>[0])).toBe("In your library");
  delete (native as Record<string, unknown>).watchInLibrary;
});

it("a book shown again after being ignored is found again by its author's next check", async () => {
  localStorage.clear();
  const { checkWatched, ignoreWatchResult, unignoreWatchResult, watchNews } = await import("./watchList");
  const coming = { key: "next one", title: "Next One", authors: ["A. Writer"], date: "2099-01-01", coverUrl: null, link: null };
  localStorage.setItem("tbv.watch.list", JSON.stringify([{ kind: "author", name: "A. Writer", addedAt: "", known: ["next one"], primed: true }]));
  ignoreWatchResult(coming);
  unignoreWatchResult("next one");
  native.watchAuthorBooks.mockResolvedValueOnce([coming] as never);
  await checkWatched();
  expect(watchNews().map((n) => n.title)).toEqual(["Next One"]);
});
