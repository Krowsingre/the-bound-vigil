import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BookPreview, LibraryQuery } from "../api/types";
import { RandomReading, drawDesktopBooks, drawArchiveBook } from "./RandomReading";

const getLibrary = vi.hoisted(() => vi.fn());
vi.mock("../api", () => ({ api: { getLibrary } }));
vi.mock("../components/BookCover", () => ({ BookCover: () => <span aria-hidden /> }));

const book = (title: string) => ({ id: title, title, authors: ["A. Writer"] }) as BookPreview;
const alpha = book("Alpha");
const beta = book("Beta");
const gamma = book("Gamma");
const pages = (books: BookPreview[]) => vi.fn(async ({ page }: LibraryQuery) => ({
  books: books.slice(page, page + 1), page, total: books.length,
}));

test("draws from the entire ungrouped Archive, not from suggested or recently added books", async () => {
  const load = pages([alpha, beta, gamma]);
  expect((await drawArchiveBook(load, null, () => .99))?.book).toBe(gamma);
  expect(load.mock.calls.map(([q]) => [q.kind, q.shelf, q.page, q.pageSize])).toEqual([
    ["books", "all", 0, 1], ["books", "all", 2, 1],
  ]);
});

test("finished books never come up: every draw asks the Archive to leave them out", async () => {
  const load = pages([alpha, beta, gamma]);
  await drawArchiveBook(load, null, () => .5);
  await drawDesktopBooks(load, [], () => 0);
  expect(load.mock.calls.length).toBeGreaterThan(2);
  expect(load.mock.calls.every(([q]) => q.hideRead === true)).toBe(true);
});

test("returns a different book even if its old index has changed", async () => {
  expect((await drawArchiveBook(pages([alpha, gamma, beta]), { book: beta, page: 0, total: 3 }, () => .99))?.book).toBe(alpha);
  expect(await drawArchiveBook(pages([]), null, () => .99)).toBeNull();
});

test("a route remount keeps the same book; Pick another changes it", async () => {
  getLibrary.mockImplementation(pages([alpha, beta]));
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  const onOpenBook = vi.fn();
  try {
    const first = render(<RandomReading refreshKey={0} onOpenBook={onOpenBook} />);
    fireEvent.click(await screen.findByRole("button", { name: "Open Alpha" }));
    expect(onOpenBook).toHaveBeenCalledWith(alpha.id);
    first.unmount();
    const draws = getLibrary.mock.calls.length;
    render(<RandomReading refreshKey={1} onOpenBook={onOpenBook} />);
    expect(screen.getByRole("button", { name: "Open Alpha" })).toBeTruthy();
    expect(getLibrary).toHaveBeenCalledTimes(draws);
    fireEvent.click(screen.getByRole("button", { name: "Pick another" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Open Beta" })).toBeTruthy());
  } finally {
    random.mockRestore();
  }
});

test("desktop deals up to five different books and avoids the previous hand where possible", async () => {
  const dozen = Array.from({ length: 12 }, (_, index) => book(`Book ${index}`));
  const first = await drawDesktopBooks(pages(dozen), [], () => 0);
  expect(first.map(({ book }) => book)).toEqual(dozen.slice(0, 5));
  const next = await drawDesktopBooks(pages(dozen), first, () => 0);
  expect(next.map(({ book }) => book)).toEqual(dozen.slice(5, 10));
  const small = await drawDesktopBooks(pages(dozen.slice(0, 6)), first, () => 0);
  expect(new Set(small.map(({ book }) => book.id)).size).toBe(5);
  expect(small[0].book).toBe(dozen[5]);
  expect(await drawDesktopBooks(pages([]), [], () => 0)).toEqual([]);
});
