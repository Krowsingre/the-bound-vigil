// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

const native = vi.hoisted(() => ({ watchAuthorBooks: vi.fn(async () => []), watchFindBook: vi.fn(async () => null) }));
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
