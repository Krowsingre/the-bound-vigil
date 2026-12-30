import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BookPreview, LibraryPage, LibraryQuery } from "../api/types";
import { ContextMenuHost } from "../components/ContextMenu";
import { ToastProvider } from "../components/Toast";
import { queryBooks } from "../lib/queryBooks";
import { Library } from "./Library";
import { BookGrid, BookList, BookTable, PhoneList } from "./BookViews";
import type { BookActions } from "../home/bookActions";
import { FinishedDownloadPrompt } from "./FinishedDownloadPrompt";
import type { LibraryView } from "./libraryView";

const getLibrary = vi.fn<(q: LibraryQuery) => Promise<LibraryPage>>();
let backupId: string | null = null;
const setFavorite = vi.fn(async () => {});
const downloadBook = vi.fn<(id: string) => Promise<void>>();
const removeDownload = vi.fn<(id: string) => Promise<void>>(async () => {});
const getCollection = vi.fn();
const archiveSeriesPins = vi.fn<() => Promise<string[]>>(async () => []);
const setBookStatus = vi.fn<(id: string, status: string) => Promise<void>>(async () => {});
const editDetails = vi.fn(async (_ids: string[], _changes: unknown[]) => {});
const deleteBook = vi.fn(async (_id: string) => {});
const setRating = vi.fn(async (_id: string, _rating: number | null) => {});
vi.mock("../api", () => ({
  isApp: false,
  isWeb: false,
  isHome: false,
  isIOS: false,
  isAndroid: false,
  api: {
    kind: "app",
    backupBook: async () => backupId,
    getLibrary: (q: LibraryQuery) => getLibrary(q),
    getCollections: async () => [],
    getCollection: (...args: unknown[]) => getCollection(...args),
    downloadBook: (id: string) => downloadBook(id),
    removeDownload: (id: string) => removeDownload(id),
    seriesReview: async () => null,
    timeSpent: async () => [],
    setFavorite: (...a: unknown[]) => setFavorite(...(a as [])),
    setWantToRead: vi.fn(),
    setBookStatus: (id: string, status: string) => setBookStatus(id, status),
    archiveSeriesPins: () => archiveSeriesPins(),
    coverUrl: () => "",
    deleteBook: (id: string) => deleteBook(id),
    setRating: (id: string, rating: number | null) => setRating(id, rating),
    editDetails: (ids: string[], changes: unknown[]) => editDetails(ids, changes),
  },
}));

const book = (n: number, extra: Partial<BookPreview> = {}): BookPreview => ({
  id: `sha256:${n}`,
  title: `Book ${n}`,
  authors: ["Author"],
  coverPath: null,
  format: "epub",
  synopsis: null,
  series: null,
  seriesIndex: null,
  addedAt: "2026-10-16T10:00:00.000Z",
  lastOpenedAt: null,
  status: "unread",
  totalProgression: null,
  resumeLocator: null,
  availability: "local",
  remotePositions: [],
  favorite: false,
  wantToRead: false,
  rating: null,
  finishedAt: null,
  tags: [],
  inCloud: false,
  genres: [],
  ...extra,
});

const counts = { all: 30, favorites: 1, wantToRead: 0, sendToDevice: 0, inProgress: 2, read: 3, unread: 25, collections: 0 };
const view: LibraryView = { tab: "all", sort: "recently_added", reverse: false, formats: [], location: null, tags: [], genres: [], languages: [], downloadable: false, authors: [], series: [], narrators: [], hideRead: false, onlyRead: false, ratings: [], exclude: { formats: [], tags: [], genres: [], authors: [], narrators: [], series: [], languages: [] }, page: 0, layout: "grid", seriesGrouping: "individual" };

function renderLibrary(props: Partial<React.ComponentProps<typeof Library>> = {}) {
  const onChange = vi.fn();
  render(
    <ToastProvider>
      <Library
        view={view}
        search=""
        refreshKey={0}
        onChange={onChange}
        onClearSearch={() => {}}
        onImportBooks={() => {}}
        onImportFolder={() => {}}
        onOpenBook={() => {}}
        onOpenCollection={() => {}}
        {...props}
      />
      <FinishedDownloadPrompt />
      <ContextMenuHost />
    </ToastProvider>,
  );
  return onChange;
}

beforeEach(() => getLibrary.mockReset());

test("shows the page of books and where it is in the list", async () => {
  getLibrary.mockResolvedValue({
    books: [book(1, { status: "in_progress", totalProgression: 0.56 }), book(2)],
    total: 30,
    page: 0,
    pageSize: 24,
    counts,
    formats: ["epub"],
    tags: [],
    genres: [],
    authors: [],
    narrators: [],
    languages: [],
  });
  const onChange = renderLibrary();
  expect((await screen.findAllByText("Book 1")).length).toBeGreaterThan(0);
  expect(screen.getByText("56%")).toBeInTheDocument();
  expect(screen.getByText("Showing 1–24 of 30 books")).toBeInTheDocument();
  expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ shelf: "all", page: 0, pageSize: 24, search: null }));
  fireEvent.click(screen.getAllByRole("button", { name: "Page 2" })[0]);
  expect(onChange).toHaveBeenCalledWith({ page: 1 });
});

test("on a computer Downloaded and Finished are three-state icon buttons, and no Filter button", async () => {
  getLibrary.mockResolvedValue({ books: [book(1)], total: 1, page: 0, pageSize: 24, counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [] });
  const onChange = renderLibrary();
  await screen.findAllByText("Book 1");
  expect(screen.queryByRole("button", { name: "Filter" })).toBeNull();
  // Downloaded: only downloaded, then only on the cloud, then off.
  fireEvent.click(screen.getByRole("button", { name: "Downloaded: no filter" }));
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ location: "on_device" }));
  // Finished: finished hidden comes first (embre, 24 December).
  fireEvent.click(screen.getByRole("button", { name: "Finished: no filter" }));
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ onlyRead: false, hideRead: true }));
});

test("the Finished button moves on from hidden, to only, to off", async () => {
  getLibrary.mockResolvedValue({ books: [book(1)], total: 1, page: 0, pageSize: 24, counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [] });
  const onChange = renderLibrary({ view: { ...view, hideRead: true, location: "cloud_only" } });
  await screen.findAllByText("Book 1");
  fireEvent.click(screen.getByRole("button", { name: "Finished hidden" }));
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ onlyRead: true, hideRead: false }));
  fireEvent.click(screen.getByRole("button", { name: "Only on the cloud" }));
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ location: null }));
});

test("the side filter lists names with counts, and a name takes three clicks", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: [book(1)], total: 1, page: 0, pageSize: 24, counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [],
    facetCounts: query?.facetCounts ? { authors: [{ name: "Ann Leckie", count: 3 }], series: [], tags: [], genres: [], formats: [], languages: [], ratings: [{ name: "5", count: 2 }, { name: "none", count: 1 }], narrators: [] } : undefined,
  }));
  const onChange = renderLibrary({ view: { ...view, exclude: { ...view.exclude, ratings: [] } } });
  // Authors fold under their surname's letter (embre, 5 December): L for Leckie.
  fireEvent.click(await screen.findByRole("button", { name: /^L\s*1$/ }));
  const author = await screen.findByRole("button", { name: /Ann Leckie\s*3/ });
  fireEvent.click(author);
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ authors: ["Ann Leckie"] }));
  fireEvent.click(screen.getByRole("button", { name: /Rating/ }));
  fireEvent.click(screen.getByRole("button", { name: /Not rated/ }));
  expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ ratings: ["none"] }));
  localStorage.clear();
});

test("pinned books are the first stack, opened like a series", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.pinned ? [book(1, { pinnedAt: "2026-01-01" })] : [book(25)],
    total: query?.pinned ? 1 : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary();
  // No folding section any more: a Pinned card leads the list.
  expect(screen.queryByText("Pinned books")).toBeNull();
  const card = await screen.findByRole("button", { name: "Open Pinned, 1 pinned" });
  expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ pinned: true, page: 0 }));
  expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ pinned: false, page: 0 }));
  fireEvent.click(card);
  expect(await screen.findByRole("heading", { name: "Pinned" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "More for Book 1" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Back to/ }));
  expect(await screen.findByRole("button", { name: "More for Book 25" })).toBeInTheDocument();
});

test("pinned books and series stay pinned whether downloaded or in the cloud (embre, 28 December)", async () => {
  archiveSeriesPins.mockResolvedValueOnce(["Saga"]);
  getLibrary.mockImplementation(async (query) => ({
    // A pinned book in the cloud, and a pinned series with nothing downloaded.
    books: query?.pinned ? (query.location ? [] : [book(1, { pinnedAt: "2026-01-01" })]) : query?.series?.length ? (query.location ? [] : [book(7, { series: "Saga" })]) : [book(25)],
    seriesCounts: query?.series?.length && query.groupSeries && !query.location ? { "sha256:7": 3 } : undefined,
    total: query?.pinned ? (query.location ? 0 : 1) : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary({ view: { ...view, location: "on_device" } });
  expect(await screen.findByRole("button", { name: "Open Pinned, 2 pinned" })).toBeInTheDocument();
  const pinCalls = getLibrary.mock.calls.filter(([q]) => q?.pinned === true || (q?.series?.length && q.groupSeries));
  expect(pinCalls.length).toBeGreaterThan(0);
  expect(pinCalls.every(([q]) => !q?.location && !q?.downloadable)).toBe(true);
});

test("opening a series from Pinned shows that series' books", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.pinned ? [book(1, { pinnedAt: "2026-01-01" })] : query?.series?.length ? [book(7, { series: "Saga" })] : [book(25)],
    total: query?.pinned ? 1 : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  const props = { search: "", refreshKey: 0, onChange: vi.fn(), onClearSearch: () => {}, onImportBooks: () => {}, onImportFolder: () => {}, onOpenBook: () => {}, onOpenCollection: () => {} };
  const { rerender } = render(<ToastProvider><Library view={view} {...props} /></ToastProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Open Pinned, 1 pinned" }));
  expect(await screen.findByRole("heading", { name: "Pinned" })).toBeInTheDocument();
  // The app keeps the same Library and hands it the series.
  rerender(<ToastProvider><Library view={{ ...view, series: ["Saga"] }} seriesBack={() => {}} {...props} /></ToastProvider>);
  expect(await screen.findByRole("heading", { name: "Saga" })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "More for Book 7" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "More for Book 1" })).toBeNull();
});

test("Pinned's Select all takes a pinned series as the shelf shows it", async () => {
  archiveSeriesPins.mockResolvedValueOnce(["Saga"]);
  getLibrary.mockImplementation(async (query) => ({
    books: query?.pinned ? [] : query?.series?.length ? [book(7, { series: "Saga" })] : [book(25)],
    seriesCounts: query?.series?.length && query.groupSeries ? { "sha256:7": 2 } : undefined,
    total: query?.pinned ? 0 : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary({ view: { ...view, tab: "in_progress" } });
  fireEvent.click(await screen.findByRole("button", { name: "Open Pinned, 1 pinned" }));
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(await screen.findByText("1 selected")).toBeInTheDocument();
  // The series' books come from the shelf showing: on a computer always the whole
  // library, since a shelf kept from before the side filter no longer applies there.
  expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ series: ["Saga"], shelf: "all", groupSeries: false }));
});

test("chosen pinned books keep up with changes, so the right actions stay open", async () => {
  let favourite = false;
  getLibrary.mockImplementation(async (query) => ({
    books: query?.pinned || query?.ids?.includes("sha256:1") ? [book(1, { pinnedAt: "2026-01-01", favorite: favourite })] : [book(25)],
    total: query?.pinned ? 1 : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  const props = { view, search: "", onChange: vi.fn(), onClearSearch: () => {}, onImportBooks: () => {}, onImportFolder: () => {}, onOpenBook: () => {}, onOpenCollection: () => {} };
  const { rerender } = render(<ToastProvider><Library refreshKey={0} {...props} /><ContextMenuHost /></ToastProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Open Pinned, 1 pinned" }));
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  await screen.findByText("1 selected");
  // The book becomes a favourite elsewhere, and the lists are read again.
  favourite = true;
  rerender(<ToastProvider><Library refreshKey={1} {...props} /><ContextMenuHost /></ToastProvider>);
  await waitFor(() => expect(getLibrary.mock.calls.filter(([q]) => q.pinned === true).length).toBeGreaterThanOrEqual(2));
  await new Promise((r) => setTimeout(r, 50));
  fireEvent.click(screen.getByRole("button", { name: /Actions for the selected/ }));
  // The same Add to as a book's own menu: Favourites is ticked and offers to take it out.
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /^Add To/ }));
  await waitFor(() => expect(screen.getByRole("menuitem", { name: /Favourites.*Take out/ })).toBeEnabled());
});

test("the Pinned stack only leads the first page", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.pinned ? [book(1, { pinnedAt: "2026-01-01" })] : [book(25)],
    total: query?.pinned ? 1 : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary({ view: { ...view, page: 1 } });
  expect(await screen.findByRole("button", { name: "More for Book 25" })).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: /Open Pinned/ })).toBeNull();
});

test("Series stacks and Series first only works while Series is on", async () => {
  getLibrary.mockResolvedValue({ books: [book(1)], total: 1, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  const onChange = vi.fn();
  renderLibrary({ onChange });
  const series = await screen.findByRole("button", { name: "Series", pressed: false });
  expect(screen.getByRole("switch", { name: /Series first/ })).toBeDisabled();
  fireEvent.click(series);
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ seriesGrouping: "mixed" }));
});

test("Deselect all lets every chosen book go and Select ends choosing", async () => {
  getLibrary.mockResolvedValue({ books: [book(1)], total: 1, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  renderLibrary();
  const select = await screen.findByRole("button", { name: "Select" });
  fireEvent.click(select);
  expect(screen.queryByRole("button", { name: "Done" })).toBeNull();
  const deselect = screen.getByRole("button", { name: "Deselect all" });
  expect(deselect).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: /Book 1/, pressed: false }));
  expect(await screen.findByText("1 selected")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Deselect all" }));
  expect(await screen.findByText(/Click books to select them/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Select", pressed: true }));
  expect(screen.queryByRole("button", { name: "Deselect all" })).toBeNull();
});

test("the last listened item moves to the front of the list, marked (embre, 12 December)", async () => {
  getLibrary.mockResolvedValue({ books: [book(1), book(2)], total: 2, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  const onFirstShown = vi.fn();
  renderLibrary({ kind: "audiobooks", lead: book(2), onFirstShown });
  await screen.findByRole("button", { name: "More for Book 1" });
  const titles = screen.getAllByRole("button", { name: /^More for Book/ }).map((b) => b.getAttribute("aria-label"));
  expect(titles).toEqual(["More for Book 2", "More for Book 1"]);
  expect(screen.getByText("Last listened")).toBeInTheDocument();
  // Counted once: the total is the library's own.
  await waitFor(() => expect(onFirstShown).toHaveBeenLastCalledWith(book(2).id));
});

test("the Archive leads with the last book read, marked Last read", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.sort === "recently_opened" && query.pageSize === 1 ? [book(3, { lastOpenedAt: "2026-11-19T10:00:00.000Z" })] : [book(1), book(3)],
    total: 2, page: 0, pageSize: query?.pageSize ?? 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary();
  expect(await screen.findByText("Last read")).toBeInTheDocument();
  const titles = screen.getAllByRole("button", { name: /^More for Book/ }).map((b) => b.getAttribute("aria-label"));
  expect(titles).toEqual(["More for Book 3", "More for Book 1"]);
});

test("Last read still leads whatever the sort or its direction, and ignores the Downloaded and Finished buttons", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.sort === "recently_opened" && query.pageSize === 1 ? [book(3, { lastOpenedAt: "2026-11-19T10:00:00.000Z" })] : [book(1), book(3)],
    total: 2, page: 0, pageSize: query?.pageSize ?? 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary({ view: { ...view, sort: "title", reverse: true, location: "on_device", hideRead: true } });
  expect(await screen.findByText("Last read")).toBeInTheDocument();
  const titles = screen.getAllByRole("button", { name: /^More for Book/ }).map((b) => b.getAttribute("aria-label"));
  expect(titles[0]).toBe("More for Book 3");
    expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ sort: "recently_opened", pageSize: 1, location: null, skipDropped: true }));
  // Not the last read of what the Downloaded and Finished buttons leave (embre, 28 December).
  const leadCalls = getLibrary.mock.calls.filter(([q]) => q?.sort === "recently_opened" && q.pageSize === 1);
  expect(leadCalls.every(([q]) => !q?.hideRead && !q?.onlyRead && !q?.location)).toBe(true);
});

test("a finished last-read book is marked Finished instead of Last read", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.sort === "recently_opened" && query.pageSize === 1 ? [book(3, { lastOpenedAt: "2026-11-19T10:00:00.000Z", status: "read" })] : [book(1), book(3)],
    total: 2, page: 0, pageSize: query?.pageSize ?? 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary();
  expect(await screen.findByText("Finished", { selector: ".lead-label" })).toBeInTheDocument();
  expect(screen.queryByText("Last read")).toBeNull();
});

test("no Last read card once a filter or search narrows the list", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.sort === "recently_opened" && query.pageSize === 1 ? [book(3, { lastOpenedAt: "2026-11-19T10:00:00.000Z" })] : [book(1)],
    total: 1, page: 0, pageSize: query?.pageSize ?? 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary({ search: "Book 1" });
  await screen.findByRole("button", { name: "More for Book 1" });
  expect(screen.queryByText("Last read")).toBeNull();
});

test("Pinned has its own Select, with Select all for the pinned books", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.pinned ? [book(1, { pinnedAt: "2026-01-01" }), book(2, { pinnedAt: "2026-01-02" })] : [book(25)],
    total: query?.pinned ? 2 : 30,
    page: query?.page ?? 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "Open Pinned, 2 pinned" }));
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  expect(screen.queryByText("Select page")).toBeNull();
  fireEvent.click(screen.getByRole("checkbox", { name: "Select all" }));
  expect(await screen.findByText("2 selected")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Deselect all" }));
  expect(await screen.findByText(/to select them/)).toBeInTheDocument();
});

test("search with no results says so and offers a way back", async () => {
  getLibrary.mockResolvedValue({ books: [], total: 0, page: 0, pageSize: 24, counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [] });
  const onClearSearch = vi.fn();
  renderLibrary({ search: "zzz", onClearSearch });
  expect(await screen.findByText("Nothing matches")).toBeInTheDocument();
  expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ search: "zzz" }));
  fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
  expect(onClearSearch).toHaveBeenCalled();
});

test("an empty library offers import instead of an empty grid", async () => {
  getLibrary.mockResolvedValue({
    books: [],
    total: 0,
    page: 0,
    pageSize: 24,
    counts: { ...counts, all: 0, favorites: 0, inProgress: 0, read: 0, unread: 0 },
    formats: [],
    tags: [],
    genres: [],
    authors: [],
    narrators: [],
    languages: [],
  });
  renderLibrary();
  expect(await screen.findByText("No books yet")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Import books/ })).toBeInTheDocument();
});

test("the book menu can add a favourite", async () => {
  getLibrary.mockResolvedValue({ books: [book(7)], total: 1, page: 0, pageSize: 24, counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [] });
  renderLibrary();
  await screen.findAllByText("Book 7");
  fireEvent.click(screen.getByRole("button", { name: "More for Book 7" }));
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Add To" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Favourites" }));
  expect(setFavorite).toHaveBeenCalledWith("sha256:7", true);
});

test("with a filter on, a series stack counts only its matching books (embre, 5 December)", () => {
  const books = [
    book(1, { series: "Shared series", status: "read" }),
    book(2, { series: "Shared series", availability: "cloud" }),
    book(3, { series: "Shared series", status: "dropped" }),
  ];
  const query: LibraryQuery = { kind: "books", shelf: "all", sort: "title", search: null, formats: [], location: null, hideRead: true, groupSeries: true, page: 0, pageSize: 24 };
  const page = queryBooks(books, query, 0);
  expect(page.books.map(({ id }) => id)).toEqual([books[1].id]);
  expect(page.seriesCounts?.[books[1].id]).toBe(1);
  expect(queryBooks(books, { ...query, location: "on_device" }, 0).total).toBe(0);
});

test("books and documents in one series share its stack in both tabs", () => {
  const books = [
    book(1, { series: "Shared series" }),
    book(2, { series: "shared series", format: "pdf" }),
    book(3, { series: "Documents only", format: "txt" }),
  ];
  const query: LibraryQuery = { kind: "books", shelf: "all", sort: "title", search: null, formats: [], location: null, groupSeries: true, page: 0, pageSize: 24 };
  const shelf = queryBooks(books, query, 0);
  expect(shelf.total).toBe(1);
  expect(shelf.seriesCounts?.[shelf.books[0].id]).toBe(2);
  expect(queryBooks(books, { ...query, kind: "documents" }, 0).total).toBe(2);
  const opened = queryBooks(books, { ...query, kind: "documents", groupSeries: false, series: ["Shared series"] }, 0);
  expect(opened.books.map(({ id }) => id).sort()).toEqual([books[0].id, books[1].id].sort());
  expect(queryBooks(books, { ...query, groupSeries: false }, 0).books.map(({ id }) => id)).toEqual([books[0].id]);
  expect(queryBooks(books, { ...query, groupSeries: false, stackMembers: true }, 0).total).toBe(2);
});

test("series details report the filtered count and offer to show the rest", async () => {
  const showAll = vi.fn();
  getLibrary.mockImplementation(async (query) => ({
    books: [book(1, { series: "Shared series" })], total: query?.hideRead ? 1 : 5,
    page: 0, pageSize: 24, counts, formats: ["epub"], tags: [], genres: [], authors: [], narrators: [], languages: [],
  }));
  renderLibrary({ view: { ...view, series: ["Shared series"], hideRead: true }, seriesBack: () => {}, onShowAllSeries: showAll });
  expect(await screen.findByText("1 of 5 books shown")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Show all books in this series" }));
  expect(showAll).toHaveBeenCalledOnce();
});

test("series download skips local files and retries only the failed title", async () => {
  const local = book(1, { series: "Shared series" });
  const remote = book(2, { availability: "cloud" });
  const failed = book(3, { availability: "cloud" });
  // The series still has books in the cloud, so its Download works.
  getLibrary.mockImplementation(async (query) => query?.location === "cloud_only"
    ? { books: [{ ...remote, series: "Shared series" }], seriesCounts: { [remote.id]: 2 }, total: 1, page: 0, pageSize: 200, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] }
    : { books: [local], total: 3, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  getCollection.mockResolvedValue({ books: [local, remote, failed] });
  downloadBook.mockReset().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("Offline")).mockResolvedValueOnce(undefined);
  renderLibrary({ view: { ...view, series: ["Shared series"] }, seriesBack: () => {} });
  fireEvent.click(await screen.findByRole("button", { name: "Download" }));
  expect(await screen.findByRole("region", { name: "Failed downloads" })).toHaveTextContent("Book 3");
  fireEvent.click(screen.getByRole("button", { name: "Retry failed" }));
  await waitFor(() => expect(screen.queryByRole("region", { name: "Failed downloads" })).toBeNull());
  expect(downloadBook.mock.calls).toEqual([[remote.id], [failed.id], [failed.id]]);
});

test("Undo restores reading status after dismissing the download prompt", async () => {
  const reading = book(4, { status: "in_progress", inCloud: true });
  getLibrary.mockResolvedValue({ books: [reading], total: 1, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  setBookStatus.mockClear();
  renderLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "More for Book 4" }));
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark As" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Finished" }));
  fireEvent.click(await screen.findByRole("button", { name: "Keep on device" }));
  fireEvent.click(await screen.findByRole("button", { name: "Undo" }));
  expect(setBookStatus.mock.calls).toEqual([[reading.id, "read"], [reading.id, "in_progress"]]);
});

test("the mobile Archive series ellipsis opens the shared bottom sheet, not a popover", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  try {
    const lead = book(1, { series: "Shared series", inCloud: true });
    const member = book(2, { series: "Shared series" });
    getLibrary.mockResolvedValue({
      books: [lead], seriesCounts: { [lead.id]: 2 }, total: 1, page: 0, pageSize: 24,
      counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [],
    });
    getCollection.mockResolvedValue({ books: [lead, member] });
    renderLibrary({ view: { ...view, seriesGrouping: "mixed" } });
    fireEvent.click(await screen.findByRole("button", { name: "More for Shared series" }));
    const sheet = screen.getByRole("dialog", { name: "Shared series" });
    expect(within(sheet).getByRole("tab", { name: "Series" })).toHaveAttribute("aria-selected", "true");
    expect(within(sheet).getByRole("group", { name: "File" })).toBeVisible();
    fireEvent.click(within(sheet).getByRole("tab", { name: "Library" }));
    expect(within(sheet).getByText("Rate Series")).toBeVisible();
    expect(screen.queryByRole("menu", { name: "More for Shared series" })).not.toBeInTheDocument();
    expect(within(sheet).getByRole("button", { name: "Delete Books…" })).toBeVisible();
  } finally {
    vi.unstubAllGlobals();
  }
});

test("mobile stack rating and confirmed deletion only affect books matching the active filter", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  }));
  const matching = book(1, { series: "Shared series", authors: ["Matching author"] });
  const unchanged = book(2, { series: "Shared series", authors: ["Other author"] });
  const mockPage = { counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [] };
  getLibrary.mockImplementation(async (query) => {
    const books = query?.series?.includes("Shared series") && !query.authors?.includes("Matching author")
      ? [matching, unchanged] : [matching];
    return { ...mockPage, books, total: books.length, page: query?.page ?? 0, pageSize: query?.pageSize ?? 24,
      seriesCounts: { [matching.id]: 1 }, seriesPublished: { [matching.id]: 2 } };
  });
  getCollection.mockResolvedValue({ books: [matching, unchanged] });
  deleteBook.mockClear();
  setRating.mockClear();
  try {
    renderLibrary({ view: { ...view, layout: "list", authors: ["Matching author"], seriesGrouping: "mixed" } });
    fireEvent.click(await screen.findByRole("button", { name: "More for Shared series" }));
    const sheet = screen.getByRole("dialog", { name: "Shared series" });
    expect(sheet).toHaveAccessibleDescription("Batch actions apply to matching books.");
    fireEvent.click(within(sheet).getByRole("tab", { name: "Library" }));
    expect(within(sheet).getByText("Rate matching books")).toBeVisible();
    fireEvent.keyDown(within(sheet).getByRole("slider"), { key: "End" });
    await waitFor(() => expect(setRating.mock.calls).toEqual([[matching.id, 5]]));
    fireEvent.click(within(sheet).getByRole("button", { name: "Delete Books…" }));
    const confirm = await screen.findByRole("button", { name: "Delete" });
    expect(deleteBook).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(deleteBook.mock.calls).toEqual([[matching.id]]));
  } finally {
    vi.unstubAllGlobals();
  }
});

test.each([["grid", BookGrid], ["list", BookList], ["table", BookTable], ["phone list", PhoneList]] as const)(
  "the %s series stack routes its ellipsis and long press to the same mobile sheet",
  (_layout, Layout) => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      media: query, matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn(),
    }));
    const lead = book(1, { series: "Shared series" });
    const actions = { open: vi.fn() } as unknown as BookActions;
    try {
      const { container } = render(<>
        <Layout books={[lead]} actions={actions} onOpenSeries={vi.fn()} seriesCounts={{ [lead.id]: 2 }}
          seriesMenu={(name) => ({ title: name, book: [{ label: "Old popover" }], library: [], mobileBook: [], mobileLibrary: [], file: [], desktopFooter: [], footer: [] })}
          seriesSheet={(name) => ({ title: name, primarySection: "Series", book: [{ label: "Open series" }], library: [], file: [], footer: [] })} />
        <ContextMenuHost />
      </>);
      const trigger = screen.getByRole("button", { name: "More for Shared series" });
      fireEvent.click(trigger);
      const sheet = screen.getByRole("dialog", { name: "Shared series" });
      expect(within(sheet).getByRole("button", { name: "Open series" })).toBeVisible();
      expect(screen.queryByText("Old popover")).not.toBeInTheDocument();
      fireEvent.click(within(sheet).getByRole("button", { name: "Close book menu" }));

      const row = container.querySelector<HTMLElement>("[data-hold]")!;
      vi.useFakeTimers();
      fireEvent.touchStart(row, { touches: [{ clientX: 8, clientY: 24 }] });
      act(() => vi.advanceTimersByTime(500));
      expect(screen.getByRole("dialog", { name: "Shared series" })).toBeVisible();
      fireEvent.touchEnd(row);
      // The click that can follow a long press must not also open the stack.
      fireEvent.click(trigger);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  },
);

test("removing downloads from a stack keeps cloud-only and local-only books untouched", async () => {
  const backedUp = book(1, { series: "Shared series", inCloud: true });
  const onlyCopy = book(2, { series: "Shared series" });
  const cloudOnly = book(3, { series: "Shared series", availability: "cloud", inCloud: true });
  getLibrary.mockResolvedValue({
    books: [backedUp], seriesCounts: { [backedUp.id]: 3 }, total: 1, page: 0, pageSize: 24,
    counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [],
  });
  getCollection.mockResolvedValue({ books: [backedUp, onlyCopy, cloudOnly] });
  removeDownload.mockClear();
  renderLibrary({ view: { ...view, seriesGrouping: "mixed" } });
  fireEvent.click(await screen.findByRole("button", { name: "More for Shared series" }));
  // The book menu's shape (embre, 30 December): Series and Library tabs, file actions fixed below.
  expect(screen.getByRole("tab", { name: "Series" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("menuitem", { name: "Download" })).toBeInTheDocument();
  // A stack's menu offers what the selection's Actions do, without choosing first.
  for (const name of ["Open Series Page", "Edit Info", "Find Info Online", "Choose Stack Cover", "Delete…"]) {
    expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  expect(screen.getByText("Rate Series")).toBeInTheDocument();
  // A stack's Add to can't tick its places, so adding and taking out are separate (27 December);
  // the series' own favourite is there too, as a book's is.
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark As" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Back" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Add To" }));
  for (const name of ["Favourites", "Queue Shelf", "Take Out of Queue Shelf", "Collection…"]) {
    expect(screen.getByRole("menuitem", { name })).toBeInTheDocument();
  }
  fireEvent.click(screen.getByRole("menuitem", { name: "Back" }));
  // Not in an item's menu (embre, 3 December).
  for (const name of ["Select", "Tags"]) {
    expect(screen.queryByRole("menuitem", { name })).toBeNull();
  }
  fireEvent.click(screen.getByRole("menuitem", { name: "Remove Download" }));
  const confirm = await screen.findByRole("button", { name: "Remove downloads" });
  // Only the one really downloaded here is counted (embre, 1 December).
  expect(screen.getByText("Remove the download of “Book 1”?")).toBeInTheDocument();
  expect(screen.getByText(/1 download retained pending upload/)).toBeInTheDocument();
  expect(removeDownload).not.toHaveBeenCalled();
  fireEvent.click(confirm);
  await waitFor(() => expect(screen.getByText("Removed 1 download.")).toBeInTheDocument());
  expect(removeDownload.mock.calls).toEqual([[backedUp.id]]);
});

test("marking chosen books read changes only the unread ones, says how many, and closes Select", async () => {
  const unread = book(1);
  const read = book(2, { status: "read" });
  getLibrary.mockResolvedValue({ books: [unread, read], total: 2, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  setBookStatus.mockClear();
  renderLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  fireEvent.click(screen.getByRole("button", { name: /Book 1/, pressed: false }));
  fireEvent.click(screen.getByRole("button", { name: /Book 2/, pressed: false }));
  expect(await screen.findByText("2 selected")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /Actions for the selected/ }));
  // The book menu's shape (embre, 30 December): Books and Library tabs, Rate and file actions below.
  expect(screen.getByRole("tab", { name: "Books" })).toHaveAttribute("aria-selected", "true");
  expect(screen.getByRole("menuitem", { name: "Delete…" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark As" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark as finished" }));
  expect(await screen.findByText("Marked 1 book as finished.")).toBeInTheDocument();
  expect(setBookStatus.mock.calls).toEqual([[unread.id, "read"]]);
  expect(screen.queryByText(/\d selected/)).toBeNull();
  expect(screen.getByRole("button", { name: "Select", pressed: false })).toBeInTheDocument();
});

test("Shift-click chooses a range of books, series stacks whole", async () => {
  const first = book(1);
  const stack = book(2, { series: "Long series" });
  const rest = book(3, { series: "Long series" });
  const last = book(4);
  const page = { counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [], page: 0, pageSize: 24 };
  getLibrary.mockImplementation(async (q) =>
    q?.series?.length
      ? { ...page, books: [stack, rest], total: 2 }
      : { ...page, books: [first, stack, last], seriesCounts: { [stack.id]: 2 }, total: 3 },
  );
  renderLibrary({ view: { ...view, seriesGrouping: "mixed" } });
  fireEvent.click(await screen.findByRole("button", { name: "Select" }));
  fireEvent.click(await screen.findByRole("button", { name: /Book 1/, pressed: false }));
  fireEvent.click(screen.getByRole("button", { name: /Book 4/, pressed: false }), { shiftKey: true });
  await waitFor(() => expect(screen.getByRole("button", { name: "Choose series Long series" })).toHaveAttribute("aria-pressed", "true"));
  expect(screen.getByText(/4 selected|4 books/)).toBeInTheDocument();
});

test("a series' Download and Remove download grey out when there's nothing for them to do", async () => {
  const local = book(1, { series: "Shared series" });
  // Every book is on this device: nothing in the cloud only.
  getLibrary.mockImplementation(async (query) => query?.location === "cloud_only"
    ? { books: [], total: 0, page: 0, pageSize: 200, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] }
    : query?.location === "on_device"
      ? { books: [local], seriesCounts: { [local.id]: 1 }, total: 1, page: 0, pageSize: 200, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] }
      : { books: [local], total: 1, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  renderLibrary({ view: { ...view, series: ["Shared series"] }, seriesBack: () => {} });
  await waitFor(() => expect(screen.getByRole("button", { name: "Download" })).toBeDisabled());
  expect(screen.getByRole("button", { name: "Remove download" })).toBeEnabled();
  // Inside a series: Select, and no counts row.
  expect(screen.getByRole("button", { name: /Select/ })).toBeInTheDocument();
  expect(screen.queryByText("In progress")).toBeNull();
});

test("a new filter never shows the books asked for under the old one", async () => {
  let release: (page: LibraryPage) => void = () => {};
  const page = (books: BookPreview[]): LibraryPage => ({
    books, total: books.length, page: 0, pageSize: 24, counts, formats: ["epub"],
    tags: [], genres: [], authors: [], narrators: [], languages: [],
  });
  getLibrary.mockImplementation((query) =>
    query?.location === "on_device" && query.pinned === false && !query.ids
      ? new Promise((resolve) => { release = resolve; })
      : Promise.resolve(page([book(9, { availability: "cloud" })])));
  const props = { search: "", refreshKey: 0, onChange: vi.fn(), onClearSearch: () => {}, onImportBooks: () => {}, onImportFolder: () => {}, onOpenBook: () => {}, onOpenCollection: () => {} };
  const { rerender } = render(<ToastProvider><Library view={view} {...props} /></ToastProvider>);
  expect(await screen.findByRole("button", { name: "More for Book 9" })).toBeInTheDocument();
  // Downloaded is turned on: while its list comes, the old books go.
  rerender(<ToastProvider><Library view={{ ...view, location: "on_device" }} {...props} /></ToastProvider>);
  await waitFor(() => expect(screen.queryByRole("button", { name: "More for Book 9" })).toBeNull());
  release(page([book(1)]));
  expect(await screen.findByRole("button", { name: "More for Book 1" })).toBeInTheDocument();
});

test("the side filter keeps a chosen name no book has any more, and right-click renames a name on every book", async () => {
  getLibrary.mockImplementation(async (query) => ({
    books: query?.authors?.includes("Jaz Primo") ? [book(1, { authors: ["Jaz Primo", "Ann Leckie"] }), book(2, { authors: ["Jaz Primo"] })] : [book(1)],
    total: query?.authors?.includes("Jaz Primo") ? 2 : 1, page: 0, pageSize: query?.pageSize ?? 24, counts, formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [],
    facetCounts: query?.facetCounts ? { authors: [{ name: "Jaz Primo", count: 2, sort: "Primo, Jaz" }], series: [], tags: [], genres: [], formats: [], languages: [], ratings: [], narrators: [] } : undefined,
  }));
  renderLibrary({ view: { ...view, authors: ["Old Name"] } });
  // "Old Name" was renamed away: still listed (at 0) so it can be turned off.
  fireEvent.click(await screen.findByRole("button", { name: /^N\s*1\s*1$/ }));
  expect(screen.getByRole("button", { name: /Old Name\s*0/ })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /^P\s*1$/ }));
  fireEvent.contextMenu(screen.getByRole("button", { name: /Jaz Primo\s*2/ }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Rename…" }));
  fireEvent.change(screen.getByRole("textbox", { name: "New name" }), { target: { value: "Jasper Primo" } });
  fireEvent.click(screen.getByRole("button", { name: "Rename" }));
  await waitFor(() => expect(editDetails).toHaveBeenCalledTimes(2));
  expect(editDetails).toHaveBeenCalledWith(["sha256:1"], [{ field: "authors", value: '["Jasper Primo","Ann Leckie"]' }]);
  expect(editDetails).toHaveBeenCalledWith(["sha256:2"], [{ field: "authors", value: '["Jasper Primo"]' }]);
  expect(await screen.findByText(/Renamed “Jaz Primo” to “Jasper Primo” on 2 books/)).toBeInTheDocument();
  localStorage.clear();
});

test("Archive does not reveal which book is designated for the private shortcut", async () => {
  backupId = "sha256:1";
  getLibrary.mockResolvedValue({
    books: [book(1, { availability: "local", inCloud: true })], total: 1, page: 0, pageSize: 24, counts,
    formats: ["epub"], tags: [], genres: [], languages: [], authors: [], narrators: [],
  });
  renderLibrary();
  fireEvent.click(await screen.findByRole("button", { name: "More for Book 1" }));
  expect(screen.queryByText(/Backup Book/i)).not.toBeInTheDocument();
  backupId = null;
});

test("a series' own page in a compendium never stacks its books, whatever the View says", async () => {
  getLibrary.mockResolvedValue({ books: [book(1, { series: "Isekai Farming" })], total: 1, page: 0, pageSize: 24, counts, formats: [], tags: [], genres: [], authors: [], narrators: [], languages: [] });
  renderLibrary({
    view: { ...view, seriesGrouping: "mixed" },
    scope: { ids: ["b1"], title: "Isekai Farming", listedLabel: "Series order", oneSeries: true },
  });
  await waitFor(() => expect(getLibrary).toHaveBeenCalled());
  const pages = getLibrary.mock.calls.map(([q]) => q).filter((q) => q.ids && "groupSeries" in q);
  expect(pages.length).toBeGreaterThan(0);
  for (const q of pages) expect(q).toEqual(expect.objectContaining({ groupSeries: false, mixSeries: false }));
  // No Series stacking choice there either.
  expect(screen.queryByRole("button", { name: /^Series$/ })).toBeNull();
});
