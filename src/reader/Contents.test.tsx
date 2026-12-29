import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Annotation, BookPreview } from "../api/types";
import { LeftPanel, RightPanel, type RightTab } from "./ReaderPanels";
import { ReaderBottomBar } from "./ReaderBars";
import type { ContentsEntry } from "./pages";

vi.mock("../api", () => ({ api: { coverUrl: () => "", getSetting: async () => null } }));
vi.mock("../components/BookCover", () => ({ BookCover: () => null }));
vi.mock("../shell/WindowControls", () => ({ WindowControls: () => null }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
const book: BookPreview = {
  id: "sha256:book", title: "Test book", authors: ["Author"], coverPath: null, format: "epub",
  synopsis: null, series: null, seriesIndex: null, addedAt: "2026-11-08", lastOpenedAt: null,
  status: "unread", totalProgression: null, resumeLocator: null, availability: "local",
  remotePositions: [], favorite: false, wantToRead: false, rating: null, finishedAt: null,
  tags: [], inCloud: false, genres: [],
};
const entry = (id: string, parents: string[] = [], hasChildren = false): ContentsEntry => ({ id, label: id, href: `${id}.xhtml`, page: 1, depth: parents.length, parents, hasChildren });

function Harness({ entries, currentId, request = 0, fraction = 0.5 }: { entries: ContentsEntry[]; currentId: string; request?: number; fraction?: number }) {
  return <LeftPanel book={book} fraction={fraction} position={null} previouslyOpenedAt={null}
    entries={entries} currentId={currentId} revealRequest={request}
    onGoHref={vi.fn()} />;
}

// Give the list and rows realistic geometry. A scrollIntoView stub would not
// catch accidentally scrolling the reading surface or window instead.
function geometry(positions: Record<string, [number, number]>) {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    const pair = this.classList.contains("reader-left-body") ? [100, 300] :
      this.matches(".toc > li") ? positions[this.textContent?.replace(/1$/, "") ?? ""] ?? [0, 0] : [0, 0];
    return { top: pair[0], bottom: pair[1], left: 0, right: 300, width: 300, height: pair[1] - pair[0], x: 0, y: pair[0], toJSON() {} };
  });
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(function (this: HTMLElement) {
    return this.classList.contains("reader-left-body") ? 200 : 0;
  });
}

test("opening Contents reveals the current entry by moving only its list", () => {
  geometry({ first: [110, 140], current: [460, 490] });
  const page = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  const { container } = render(<Harness entries={[entry("first"), entry("current")]} currentId="current" />);
  const body = container.querySelector(".reader-left-body") as HTMLElement;
  expect(body.scrollTop).toBe(190);
  expect(screen.getByRole("button", { name: "current 1" })).toHaveAttribute("aria-current", "location");
  expect(page).not.toHaveBeenCalled();
});

test("same-chapter reading and manual list browsing do not recenter; chapter changes and Contents reopening do", () => {
  geometry({ first: [40, 70], second: [440, 470] });
  const entries = [entry("first"), entry("second")];
  const { container, rerender } = render(<Harness entries={entries} currentId="second" />);
  const body = container.querySelector(".reader-left-body") as HTMLElement;
  body.scrollTop = 777;
  // Fresh metadata objects with the same chapter must not steal the list's position.
  rerender(<Harness entries={entries.map(e => ({ ...e }))} currentId="second" fraction={0.7} />);
  expect(body.scrollTop).toBe(777);
  rerender(<Harness entries={entries} currentId="first" />);
  expect(body.scrollTop).toBe(717);
  rerender(<Harness entries={entries} currentId="first" request={1} />);
  expect(body.scrollTop).toBe(657);
});

test("repeated footer requests expand collapsed current ancestors and reveal the row", () => {
  geometry({ part: [110, 140], nested: [400, 430] });
  const entries = [entry("part", [], true), entry("nested", ["part"])];
  const { container, rerender } = render(<Harness entries={entries} currentId="nested" />);
  const body = container.querySelector(".reader-left-body") as HTMLElement;
  expect(screen.getByRole("button", { name: "nested 1" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Fold part" }));
  expect(screen.queryByRole("button", { name: "nested 1" })).not.toBeInTheDocument();
  body.scrollTop = 0;
  rerender(<Harness entries={entries} currentId="nested" request={1} />);
  expect(screen.getByRole("button", { name: "nested 1" })).toBeInTheDocument();
  expect(body.scrollTop).toBe(130);
});

test("an already-visible current row does not scroll, and resizing can reveal it", () => {
  const positions: Record<string, [number, number]> = { current: [140, 170] };
  geometry(positions);
  let resized: (() => void) | undefined;
  const disconnect = vi.fn();
  vi.stubGlobal("ResizeObserver", class {
    constructor(callback: () => void) { resized = callback; }
    observe() {} disconnect = disconnect;
  });
  const { container, unmount } = render(<Harness entries={[entry("current")]} currentId="current" />);
  const body = container.querySelector(".reader-left-body") as HTMLElement;
  expect(body.scrollTop).toBe(0);
  positions.current = [280, 320];
  act(() => resized!());
  expect(body.scrollTop).toBe(20);
  unmount(); expect(disconnect).toHaveBeenCalled();
});

test("on a computer the footer shows the chapter and page and opens nothing", () => {
  const props = { position: { page: 59, total: 100 }, fraction: 0.59, onSeek: vi.fn(), onLeft: vi.fn(), onRight: vi.fn(), title: "Carmilla", focus: false, overlay: false, arrows: false };
  const { rerender } = render(<ReaderBottomBar {...props} chapter="Chapter 59" />);
  expect(screen.getByText("Chapter 59")).toBeTruthy();
  expect(screen.getByText("Page 59 of 100")).toBeTruthy();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
  rerender(<ReaderBottomBar {...props} chapter={null} focus />);
  expect(screen.queryByText("Chapter 59")).toBeNull();
  expect(screen.getByText("Page 59 of 100")).toBeTruthy();
});

test("on a phone the footer has the book's name, and the chapter swaps with the page on a tap", () => {
  localStorage.removeItem("tbv.reader.bottomShows");
  const props = { position: { page: 59, total: 100 }, fraction: 0.59, onSeek: vi.fn(), onLeft: vi.fn(), onRight: vi.fn(), title: "Carmilla", focus: false, overlay: true, arrows: false };
  const { unmount } = render(<ReaderBottomBar {...props} chapter="Chapter 59" />);
  expect(screen.getByText("Carmilla")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Chapter 59. Show the page" }));
  expect(screen.getByText("Page 59 of 100")).toBeTruthy();
  expect(screen.queryByText("Chapter 59")).toBeNull();
  unmount();
  // Remembered for the next book.
  render(<ReaderBottomBar {...props} chapter="Chapter 1" />);
  expect(screen.getByRole("button", { name: "Page 59 of 100. Show the chapter" })).toBeTruthy();
});

test("on a phone with no chapter name the footer shows the page", () => {
  const props = { position: { page: 3, total: 10 }, fraction: 0.3, onSeek: vi.fn(), onLeft: vi.fn(), onRight: vi.fn(), title: "Carmilla", focus: false, overlay: true, arrows: false };
  render(<ReaderBottomBar {...props} chapter={null} />);
  expect(screen.getByText("Page 3 of 10")).toBeTruthy();
});

test("scrolling books have no page-turn arrows, and on a phone the bar hides while reading", () => {
  const props = { position: { page: 3, total: 10 }, fraction: 0.3, chapter: "One", title: "Carmilla", onSeek: vi.fn(), onLeft: vi.fn(), onRight: vi.fn(), focus: false, overlay: true };
  const { rerender, container } = render(<ReaderBottomBar {...props} arrows />);
  expect(screen.queryByRole("button", { name: "Next page" })).toBeTruthy();
  rerender(<ReaderBottomBar {...props} arrows={false} />);
  expect(screen.queryByRole("button", { name: "Next page" })).toBeNull();
  rerender(<ReaderBottomBar {...props} arrows={false} focus />);
  expect(container.querySelector("footer")?.classList.contains("is-hidden")).toBe(true);
});


test("the right panel lists book info, bookmarks, and highlights and notes in order", () => {
  const handlers = { onGo: vi.fn(), onEditNote: vi.fn(), onRecolor: vi.fn(), onDelete: vi.fn(), onCopy: vi.fn() };
  const mark: Annotation = { id: "mark", bookId: book.id, kind: "bookmark", excerpt: "Saved page", note: null, color: null,
    locator: { pageIndex: 3 }, createdAt: "2026-12-01", updatedAt: "2026-12-01" };
  const highlight: Annotation = { ...mark, id: "highlight", kind: "highlight", excerpt: "A highlighted line", color: "rose", note: "A note" };
  const props = { annotations: [mark, highlight], totalPages: 10, handlers, onTab: vi.fn(),
    info: { book, publisher: null, language: null, fileSize: 0, previouslyOpenedAt: null } };
  const panel = (tab: RightTab) => <RightPanel {...props} tab={tab} />;
  const { rerender } = render(panel("bookmarks"));
  expect(screen.getAllByRole("tab").map((node) => node.textContent)).toEqual(["Book Info", "Bookmarks", "Highlights & Notes"]);
  expect(screen.getByText("Saved page")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Close panel" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Highlights & Notes" }));
  expect(props.onTab).toHaveBeenCalledWith("notes");
  rerender(panel("notes"));
  expect(screen.queryByRole("radio", { name: /All/ })).not.toBeInTheDocument();
  expect(screen.getByRole("radio", { name: "Highlights (1)" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByText("A highlighted line")).toBeInTheDocument();
  expect(screen.queryByText("Saved page")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("radio", { name: "Notes (1)" }));
  expect(screen.getByText("A note")).toBeInTheDocument();
});

test("on a computer, going back from Bookmarks to Contents reveals the current entry again", () => {
  geometry({ first: [110, 140], current: [460, 490] });
  const entries = [entry("first"), entry("current")];
  const wide = (tab: "contents" | "bookmarks") => ({ tab, onTab: vi.fn(), annotations: [], totalPages: 10, handlers: { onGo: vi.fn(), onEditNote: vi.fn(), onRecolor: vi.fn(), onDelete: vi.fn(), onCopy: vi.fn() } });
  const props = { book, fraction: 0.5, position: null, previouslyOpenedAt: null, entries, currentId: "current", revealRequest: 0, onGoHref: vi.fn() };
  const { container, rerender } = render(<LeftPanel {...props} wide={wide("bookmarks")} />);
  rerender(<LeftPanel {...props} wide={wide("contents")} />);
  expect((container.querySelector(".reader-left-body") as HTMLElement).scrollTop).toBe(190);
});
