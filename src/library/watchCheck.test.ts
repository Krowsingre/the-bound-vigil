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
