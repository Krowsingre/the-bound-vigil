import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { Annotation, BookPreview } from "../api/types";
import { LeftPanel, MoreCard, WideRightPanel } from "./ReaderPanels";
import { ColumnPageNumbers } from "./ReaderBars";
import { AppearancePanel } from "./ReaderPopovers";
import { DEFAULT_SETTINGS } from "./settings";

vi.mock("../api", () => ({ api: { coverUrl: () => "", getSetting: async () => null, bookDetails: async () => ({}) }, isAndroid: false, isApp: false, isIOS: false }));
vi.mock("../components/BookCover", () => ({ BookCover: () => null }));
afterEach(() => { cleanup(); localStorage.clear(); });

const book: BookPreview = {
  id: "sha256:book", title: "Test book", authors: ["Author"], coverPath: null, format: "epub",
  synopsis: null, series: null, seriesIndex: null, addedAt: "2026-11-08", lastOpenedAt: null,
  status: "unread", totalProgression: null, resumeLocator: null, availability: "local",
  remotePositions: [], favorite: false, wantToRead: false, rating: null, finishedAt: null,
  tags: [], inCloud: false, genres: [],
};
const handlers = { onGo: vi.fn(), onEditNote: vi.fn(), onRecolor: vi.fn(), onDelete: vi.fn(), onCopy: vi.fn() };
const mark: Annotation = { id: "mark", bookId: book.id, kind: "bookmark", excerpt: "Saved page", note: null, color: null,
  locator: { pageIndex: 3 }, createdAt: "2026-12-01", updatedAt: "2026-12-01" };
const direction = { value: "ltr" as const, own: "ltr" as const, onChange: vi.fn() };

test("the computer's left panel holds Contents and Bookmarks, with no book block above them", () => {
  const onTab = vi.fn();
  const props = { book, fraction: 0.2, position: null, previouslyOpenedAt: null, entries: [], currentId: null, revealRequest: 0, onGoHref: vi.fn() };
  const { rerender } = render(<LeftPanel {...props} wide={{ tab: "contents", onTab, annotations: [mark], totalPages: 10, handlers }} />);
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Contents", "Bookmarks"]);
  expect(screen.queryByText("Test book")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Bookmarks" }));
  expect(onTab).toHaveBeenCalledWith("bookmarks");
  rerender(<LeftPanel {...props} wide={{ tab: "bookmarks", onTab, annotations: [mark], totalPages: 10, handlers }} />);
  expect(screen.getByText("Saved page")).toBeInTheDocument();
});

test("the computer's right panel holds Appearance and Info; Info carries the book's details", () => {
  const info = { book, publisher: null, language: null, fileSize: 0, previouslyOpenedAt: null };
  const { rerender } = render(<WideRightPanel tab="appearance" onTab={vi.fn()} appearance={<p>Settings here</p>} info={info} totalPages={10} fraction={0.2} position={null} />);
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Appearance", "Info"]);
  expect(screen.getByText("Settings here")).toBeInTheDocument();
  expect(screen.queryByRole("tab", { name: "Highlights & Notes" })).not.toBeInTheDocument();
  rerender(<WideRightPanel tab="info" onTab={vi.fn()} appearance={<p>Settings here</p>} info={info} totalPages={10} fraction={0.2} position={null} />);
  expect(screen.getByRole("heading", { name: "Test book" })).toBeInTheDocument();
  expect(screen.getByText("First time reading")).toBeInTheDocument();
  expect(screen.getByText("Your rating")).toBeInTheDocument();
});

test("Appearance shows the everyday settings and folds the rest under More settings", () => {
  const onChange = vi.fn();
  render(<AppearancePanel settings={DEFAULT_SETTINGS} onChange={onChange} direction={direction} fixed={false} scale={1} />);
  for (const name of ["Page colour", "Text size", "Line spacing", "Page width", "Reading mode"]) expect(screen.getByText(name)).toBeInTheDocument();
  expect(screen.getByRole("combobox")).toHaveValue("lora");
  expect(screen.queryByText("Reading direction (this book)")).not.toBeInTheDocument();
  const match = screen.getByRole("switch", { name: "Match reader theme" });
  expect(match).toHaveAttribute("aria-checked", "false");
  fireEvent.click(match);
  expect(onChange).toHaveBeenCalledWith({ matchReaderTheme: true });
  fireEvent.click(screen.getByRole("button", { name: "More settings" }));
  for (const name of ["Reading direction (this book)", "Pages at a time", "Fade strength"]) expect(screen.getByText(name)).toBeInTheDocument();
  expect(screen.getByText("Justify text (even right edge)")).toBeInTheDocument();
});

test("PDFs and comics get their page settings in Appearance", () => {
  render(<AppearancePanel settings={DEFAULT_SETTINGS} onChange={vi.fn()} direction={direction} fixed scale={1} />);
  expect(screen.getByText("Fit")).toBeInTheDocument();
  expect(screen.getByText("Vertical strip")).toBeInTheDocument();
  expect(screen.getByRole("switch", { name: "Match reader theme" })).toBeInTheDocument();
});

test("on computers Appearance has Style and Layout tabs, as in embre's pictures", () => {
  const onChange = vi.fn();
  render(<AppearancePanel settings={{ ...DEFAULT_SETTINGS, flow: "paginated" }} onChange={onChange} direction={direction} fixed={false} scale={1} split />);
  expect(screen.getAllByRole("tab").map((t) => t.textContent)).toEqual(["Style", "Layout"]);
  expect(screen.getAllByRole("radio").map((r) => r.textContent)).toEqual(["Auto", "Light", "Paper", "Dark", "Vesper"]);
  for (const name of ["Match reader theme", "Justify text"]) expect(screen.getByRole("switch", { name })).toBeInTheDocument();
  expect(screen.getByRole("slider", { name: "Text size" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("tab", { name: "Layout" }));
  fireEvent.click(screen.getByRole("switch", { name: "Two columns" }));
  expect(onChange).toHaveBeenCalledWith({ textSpread: DEFAULT_SETTINGS.textSpread === "auto" ? "one" : "auto" });
  fireEvent.click(screen.getByRole("switch", { name: "Scroll" }));
  expect(onChange).toHaveBeenCalledWith({ flow: "scrolled" });
  expect(screen.getByRole("combobox")).toHaveValue("default");
  expect(screen.getByRole("button", { name: "More settings" })).toBeInTheDocument();
  // Remembered.
  expect(localStorage.getItem("tbv.reader.appearanceTab")).toBe("layout");
});

test("the More card does what's chosen and closes", () => {
  const onClose = vi.fn();
  const search = vi.fn();
  render(<MoreCard onClose={onClose} items={[{ label: "Search This Book", icon: "search", hint: "Ctrl+F", onSelect: search }, "divider", { label: "Full Screen", icon: "fullscreen", hint: "F11" }]} />);
  expect(screen.getByRole("heading", { name: "More" })).toBeInTheDocument();
  fireEvent.click(screen.getByRole("menuitem", { name: /Search This Book/ }));
  expect(search).toHaveBeenCalled();
  expect(onClose).toHaveBeenCalled();
});

test("an empty column at a chapter's end gets no page number", () => {
  render(<ColumnPageNumbers total={22} lifted={false} columns={[{ page: 3, x: 100, y: 800 }, { page: 4, x: 600, y: 800, empty: true }]} />);
  expect(screen.getByText("Page 3 of 22")).toBeInTheDocument();
  expect(screen.queryByText("Page 4 of 22")).not.toBeInTheDocument();
});

test("Two columns shows only while Scroll is off", () => {
  render(<AppearancePanel settings={{ ...DEFAULT_SETTINGS, flow: "scrolled" }} onChange={vi.fn()} direction={direction} fixed={false} scale={1} split />);
  fireEvent.click(screen.getByRole("tab", { name: "Layout" }));
  expect(screen.getByRole("switch", { name: "Scroll" })).toHaveAttribute("aria-checked", "true");
  expect(screen.queryByRole("switch", { name: "Two columns" })).not.toBeInTheDocument();
});
