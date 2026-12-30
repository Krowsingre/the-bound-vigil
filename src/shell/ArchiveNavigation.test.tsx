import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { api } from "../api";
import type { NoteItem } from "../api/types";
import type { WidgetLink } from "../widgets";
import type { Route } from "./routes";
import { App } from "../App";
import { showBookDetails, showInLibrary } from "../details/openDetails";
import { NO_FILTERS, type LibraryView } from "../library/libraryView";

const saves = vi.hoisted(() => ({ local: vi.fn<() => Promise<void>>() }));
const fixtures = vi.hoisted(() => ({
  mounts: vi.fn(),
  widget: null as ((link: WidgetLink) => void) | null,
}));
vi.mock("../widgets", async (original) => ({
  ...await original<typeof import("../widgets")>(),
  useWidgetLinks: (follow: (link: WidgetLink) => void) => { fixtures.widget = follow; },
}));
vi.mock("../settings/Settings", () => ({
  Settings: ({ activity }: { activity: { imports: React.ReactNode } }) => <>{activity.imports}</>,
}));
vi.mock("../imports/Imports", async (original) => ({
  ...await original<typeof import("../imports/Imports")>(),
  Imports: ({ onOpenBook }: { onOpenBook: (id: string) => void }) =>
    <button onClick={() => onOpenBook("import-pdf")}>Read from Activity</button>,
}));
vi.mock("../audio/player", async (original) => ({
  ...await original<typeof import("../audio/player")>(),
  usePlayer: () => ({ book: null }),
}));
vi.mock("../audio/PlayerBar", () => ({ PlayerBar: () => null }));
vi.mock("../home/Home", () => ({
  Home: ({ onOpenBook }: { onOpenBook: (id: string) => void }) => <>
    <h1>Sanctum root</h1>
    <button onClick={() => onOpenBook("home-ebook")}>Read from Sanctum</button>
    <button onClick={() => showBookDetails("pdf-details")}>View PDF info</button>
    <button onClick={() => showBookDetails("m4b-details")}>View audiobook info</button>
  </>,
}));
vi.mock("../audio/Audiobooks", () => ({
  Audiobooks: ({ view, seriesBack, onReadAlong }: { view: LibraryView; seriesBack?: () => void; onReadAlong: (id: string) => void }) => {
    const [selected, setSelected] = useState(false);
    return <>
      <h1>{seriesBack ? "Temporary album" : "Resonance root"}</h1>
      <output aria-label="Audio kind">{view.audioType}</output>
      <button onClick={() => setSelected(true)}>Select paired audiobook</button>
      {selected && <>
        <h2>The chosen audiobook</h2>
        <button onClick={() => onReadAlong("paired-ebook")}>Read along</button>
        <button onClick={() => showBookDetails("paired-ebook")}>View paired ebook info</button>
        <button onClick={() => showBookDetails("m4b-details")}>View audiobook info</button>
      </>}
    </>;
  },
}));
vi.mock("../library/Library", () => ({
  PageSwitch: () => null,
  Library: ({ kind, view, search, onChange, onOpenSeries, seriesBack, restoreScroll, onOpenBook }: {
    kind?: string;
    onOpenBook: (id: string) => void;
    view: LibraryView;
    search: string;
    onChange: (change: Partial<LibraryView>) => void;
    onOpenSeries: (name: string) => void;
    seriesBack?: () => void;
    restoreScroll?: number | null;
  }) => {
    const [fanned, fan] = useState(false);
    useLayoutEffect(() => { fixtures.mounts(kind ?? "books"); }, [kind]);
    return <>
      <h1>{seriesBack ? "Temporary series" : kind === "documents" ? "Documents root" : "Archive root"}</h1>
      <output aria-label="Current series filter">{view.series.join(",")}</output>
      <output aria-label="Current query">{search}</output>
      <output aria-label="Scroll restoration">{restoreScroll ?? ""}</output>
      <button onClick={() => onChange({ series: ["User's filter"], layout: "list" })}>Apply manual filter</button>
      <button onClick={() => fan(true)}>Fan stack</button>
      {fanned && <button onClick={() => onOpenSeries("Somerset")}>Open fanned series</button>}
      {seriesBack && <button onClick={seriesBack}>Back from series</button>}
      <button onClick={() => showBookDetails("first")}>Open first details</button>
      <button onClick={() => onOpenBook("archive-ebook")}>Read from Archive</button>
    </>;
  },
}));
vi.mock("../details/BookDetailsPage", () => ({
  BookDetailsPage: ({ bookId, onBack, onOpenBook }: { bookId: string; onBack: () => void; onOpenBook: (id: string) => void }) => <>
    <h1>Details {bookId}</h1>
    <button onClick={() => showBookDetails("sibling")}>Open sibling details</button>
    <button onClick={onBack}>Back from details</button>
    <button onClick={() => onOpenBook(bookId)}>Read this book</button>
    <button onClick={() => showInLibrary("books", { ...NO_FILTERS, tab: "all", series: ["Somerset"], sort: "series" })}>Go to series</button>
  </>,
}));
vi.mock("../reader/Reader", () => ({
  Reader: ({ bookId, openAt, onClose, exitRequest }: {
    bookId: string;
    openAt?: string;
    onClose: (format?: string) => void;
    exitRequest: { current: ((enter: () => void) => void) | null };
  }) => {
    useLayoutEffect(() => {
      let busy = false;
      const leave = (enter: () => void) => {
        if (busy) return;
        busy = true;
        void saves.local().then(enter, () => { busy = false; });
      };
      exitRequest.current = leave;
      return () => { exitRequest.current = null; };
    }, [exitRequest]);
    return <><h1>Reading {bookId}</h1>{openAt && <output aria-label="Reading locator">{openAt}</output>}
      <button onClick={() => exitRequest.current?.(() => onClose(bookId.includes("pdf") ? "pdf" : "epub"))}>Close Reader</button></>;
  },
}));

beforeEach(() => {
  localStorage.clear();
  fixtures.mounts.mockClear();
  fixtures.widget = null;
  vi.spyOn(api, "bookDetails").mockImplementation(async (id) => ({ book: { format: id.includes("pdf") ? "pdf" : id.includes("m4b") ? "m4b" : "epub" } } as Awaited<ReturnType<typeof api.bookDetails>>));
  saves.local.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const button = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const heading = (name: string) => screen.getByRole("heading", { name });
const sidebar = (route: "Archive" | "Sanctum" | "Resonance") => button(new RegExp(`^${route}($| )`));
const history = (key = "ArrowLeft") => {
  fireEvent.keyDown(window, { key, ctrlKey: true, altKey: true });
};
const mount = async (route: Route, split = false) => {
  await act(async () => { render(<App initialRoute={route} workspaceSplit={split} />); });
};

test("the Archive → disclosure → series → sibling Details path keeps one Details level", async () => {
  await mount("library");
  button("Fan stack");
  button("Open fanned series");
  expect(heading("Temporary series")).toBeVisible();
  button("Open first details");
  button("Open sibling details");
  expect(heading("Details sibling")).toBeVisible();
  button("Back from details");
  expect(heading("Temporary series")).toBeVisible();
  button("Back from series");
  expect(heading("Archive root")).toBeVisible();
  history("ArrowRight");
  expect(heading("Archive root")).toBeVisible();
});

test("an explicit Archive root drops the temporary series, keeps manual filters and doesn't resurrect it", async () => {
  await mount("library");
  button("Apply manual filter");
  fireEvent.change(screen.getByRole("searchbox", { name: "Search" }), { target: { value: "root query" } });
  button("Open first details");
  button("Go to series");
  expect(screen.getByLabelText("Current series filter")).toHaveTextContent("Somerset");
  expect(screen.getByLabelText("Current query")).toBeEmptyDOMElement();
  expect(JSON.parse(localStorage.getItem("tbv.libraryView")!).series).toEqual(["User's filter"]);
  sidebar("Sanctum");
  expect(heading("Sanctum root")).toBeVisible();
  sidebar("Archive");
  expect(heading("Archive root")).toBeVisible();
  expect(screen.getByLabelText("Current series filter")).toHaveTextContent("User's filter");
  expect(screen.getByLabelText("Current query")).toHaveTextContent("root query");
  history();
  expect(heading("Sanctum root")).toBeVisible();
  history();
  expect(screen.queryByRole("heading", { name: "Temporary series" })).toBeNull();
});

test("split rail waits for a local save then goes straight to Archive, not the originating Details", async () => {
  let finish!: () => void;
  saves.local.mockImplementation(() => new Promise<void>((resolve) => { finish = resolve; }));
  await mount("library", true);
  button("Fan stack");
  button("Open fanned series");
  button("Open first details");
  button("Open sibling details");
  button("Read this book");
  expect(heading("Reading sibling")).toBeVisible();
  sidebar("Archive");
  expect(saves.local).toHaveBeenCalledOnce();
  expect(heading("Reading sibling")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Details sibling" })).toBeNull();
  await act(async () => finish());
  expect(heading("Archive root")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Details sibling" })).toBeNull();
});

test("single-window Close Reader returns to the sibling detail", async () => {
  await mount("library");
  button("Open first details");
  button("Open sibling details");
  button("Read this book");
  expect(screen.queryByRole("button", { name: /^Archive/ })).toBeNull();
  await act(async () => button("Close Reader"));
  expect(saves.local).toHaveBeenCalledOnce();
  expect(heading("Details sibling")).toBeVisible();
});

test("Go to Album visits its kind temporarily and Resonance returns to the chosen root kind", async () => {
  await mount("audiobooks");
  expect(screen.getByLabelText("Audio kind")).toHaveTextContent("audiobook");
  act(() => showInLibrary("audiobooks", { ...NO_FILTERS, tab: "all", series: ["The album"], audioType: "music" }));
  expect(heading("Temporary album")).toBeVisible();
  expect(screen.getByLabelText("Audio kind")).toHaveTextContent("music");
  sidebar("Resonance");
  expect(heading("Resonance root")).toBeVisible();
  expect(screen.getByLabelText("Audio kind")).toHaveTextContent("audiobook");
  history();
  expect(heading("Resonance root")).toBeVisible();
});

test("explicit Archive restores the genuine root scroll, never the visited series's scroll", async () => {
  await mount("library");
  const page = screen.getByRole("main");
  page.scrollTop = 286;
  fireEvent.scroll(page);
  button("Fan stack");
  button("Open fanned series");
  page.scrollTop = 55;
  fireEvent.scroll(page);
  sidebar("Archive");
  expect(heading("Archive root")).toBeVisible();
  expect(screen.getByLabelText("Scroll restoration")).toHaveTextContent("286");
});

test("Sanctum Read opens Reader directly and ordinary close waits for local save, then comes back to Sanctum", async () => {
  await mount("home");
  button("Read from Sanctum");
  expect(heading("Reading home-ebook")).toBeVisible();
  expect(fixtures.mounts).not.toHaveBeenCalled();
  saves.local.mockRejectedValueOnce(new Error("disk error"));
  await act(async () => button("Close Reader"));
  expect(heading("Reading home-ebook")).toBeVisible();
  expect(fixtures.mounts).not.toHaveBeenCalled();
  await act(async () => button("Close Reader"));
  expect(heading("Sanctum root")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Archive root" })).toBeNull();
  expect(saves.local).toHaveBeenCalledTimes(2);
});

test("Activity imports open directly and close back onto the page they were opened from", async () => {
  await mount("settings");
  button("Read from Activity");
  expect(heading("Reading import-pdf")).toBeVisible();
  expect(fixtures.mounts).not.toHaveBeenCalled();
  await act(async () => button("Close Reader"));
  expect(screen.queryByRole("heading", { name: "Documents root" })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Reading import-pdf" })).toBeNull();
});

test("global book link takes canonical Documents even if an Archive series happened to be open", async () => {
  await mount("library");
  button("Fan stack");
  button("Open fanned series");
  act(() => fixtures.widget?.({ kind: "book", id: "shortcut-pdf" }));
  expect(heading("Reading shortcut-pdf")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Documents root" })).toBeNull();
  await act(async () => button("Close Reader"));
  expect(heading("Documents root")).toBeVisible();
  history();
  expect(screen.queryByRole("heading", { name: "Temporary series" })).toBeNull();
});

test("Book Info opened from Sanctum comes back to Sanctum (Back goes back to where you were)", async () => {
  await mount("home");
  button("View PDF info");
  await waitFor(() => expect(heading("Details pdf-details")).toBeVisible());
  expect(screen.getByRole("button", { name: /^Sanctum/ })).toHaveAttribute("aria-current", "page");
  expect(fixtures.mounts).not.toHaveBeenCalled();
  button("Open sibling details");
  button("Back from details");
  expect(heading("Sanctum root")).toBeVisible();
  history("ArrowRight");
  expect(heading("Details sibling")).toBeVisible();
  history();
  expect(heading("Sanctum root")).toBeVisible();
});

test("ordinary Archive reader close keeps the same fanned/filter/scroll context", async () => {
  await mount("library");
  button("Apply manual filter");
  button("Fan stack");
  const page = screen.getByRole("main");
  page.scrollTop = 202;
  button("Read from Archive");
  expect(screen.queryByRole("heading", { name: "Archive root" })).toBeNull();
  await act(async () => button("Close Reader"));
  expect(screen.getByRole("main")).toBe(page);
  expect(page.scrollTop).toBe(202);
  expect(screen.getByRole("button", { name: "Open fanned series" })).toBeVisible();
  expect(screen.getByLabelText("Current series filter")).toHaveTextContent("User's filter");
});

test("explicit Read Along in Resonance keeps the exact selected audio context; a paired title's info is not an exception", async () => {
  await mount("audiobooks");
  button("Select paired audiobook");
  button("Read along");
  expect(heading("Reading paired-ebook")).toBeVisible();
  await act(async () => button("Close Reader"));
  expect(heading("The chosen audiobook")).toBeVisible();
  button("View paired ebook info");
  await waitFor(() => expect(heading("Details paired-ebook")).toBeVisible());
  button("Read this book");
  await act(async () => button("Close Reader"));
  expect(heading("Details paired-ebook")).toBeVisible();
  // Back goes back to where you were: Resonance, not the Archive (embre, 30 December).
  button("Back from details");
  expect(heading("Resonance root")).toBeVisible();
  expect(screen.queryByRole("heading", { name: "Archive root" })).toBeNull();
});

test("the exact Scribe passage returns to the same open note, and opening its linked book comes back to Scribe too", async () => {
  const note: NoteItem = {
    id: "anchored", kind: "highlight", color: "amber", locator: { cfi: "epubcfi(/6/4)" },
    excerpt: "An anchored passage", title: null, note: null,
    book: { id: "sha256:aa", title: "Book with notes", authors: ["Test Author"], coverPath: null },
    createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
  };
  vi.spyOn(api, "getNotes").mockResolvedValue({
    notes: [note, { ...note, id: "unanchored", kind: "book_note", color: null, locator: null, excerpt: "", note: "A general book note" }],
    counts: { all: 2, highlights: 1, annotations: 0, bookNotes: 1, personal: 0 }, books: [note.book!], tags: [],
  });
  await mount("writing");
  fireEvent.click(await screen.findByRole("button", { name: /An anchored passage/ }));
  button("Open in Reader");
  expect(screen.getByLabelText("Reading locator")).toHaveTextContent("epubcfi(/6/4)");
  await act(async () => button("Close Reader"));
  expect(screen.getByRole("button", { name: "Open in Reader" })).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: /A general book note/, pressed: false }));
  button("Open the book");
  await act(async () => button("Close Reader"));
  expect(screen.queryByRole("heading", { name: "Archive root" })).toBeNull();
  expect(screen.getByRole("button", { name: /A general book note/ })).toBeVisible();
});

test("an explicit Resonance navigation after a save overrides the canonical Archive close", async () => {
  await mount("home", true);
  button("Read from Sanctum");
  saves.local.mockRejectedValueOnce(new Error("disk error"));
  await act(async () => sidebar("Resonance"));
  expect(heading("Reading home-ebook")).toBeVisible();
  await act(async () => sidebar("Resonance"));
  expect(heading("Resonance root")).toBeVisible();
  expect(fixtures.mounts).not.toHaveBeenCalled();
});

test("reader close changes only its own App pane", async () => {
  await act(async () => { render(<>
    <section aria-label="First pane"><App initialRoute="library" workspaceSplit /></section>
    <section aria-label="Second pane"><App initialRoute="home" workspaceSplit /></section>
  </>); });
  const first = within(screen.getByRole("region", { name: "First pane" }));
  const second = within(screen.getByRole("region", { name: "Second pane" }));
  fireEvent.click(first.getByRole("button", { name: "Apply manual filter" }));
  fireEvent.click(first.getByRole("button", { name: "Fan stack" }));
  fireEvent.click(second.getByRole("button", { name: "Read from Sanctum" }));
  await act(async () => fireEvent.click(second.getByRole("button", { name: "Close Reader" })));
  expect(second.getByRole("heading", { name: "Sanctum root" })).toBeVisible();
  expect(first.getByRole("button", { name: "Open fanned series" })).toBeVisible();
  expect(first.getByLabelText("Current series filter")).toHaveTextContent("User's filter");
});

test("a global deep link to the currently open book saves first and opens a fresh Reader session", async () => {
  await mount("library");
  button("Read from Archive");
  await act(async () => fixtures.widget?.({ kind: "book", id: "archive-ebook" }));
  expect(saves.local).toHaveBeenCalledOnce();
  expect(heading("Reading archive-ebook")).toBeVisible();
  await act(async () => button("Close Reader"));
  expect(saves.local).toHaveBeenCalledTimes(2);
  expect(heading("Archive root")).toBeVisible();
});

test.each([
  ["audiobooks", "Resonance", "Resonance root"],
  ["home", "Sanctum", "Sanctum root"],
] as const)("audiobook Details and Back preserve the original %s context", async (route, nav, root) => {
  await mount(route);
  if (route === "audiobooks") button("Select paired audiobook");
  button("View audiobook info");
  await waitFor(() => expect(heading("Details m4b-details")).toBeVisible());
  expect(screen.getByRole("button", { name: new RegExp(`^${nav}`) })).toHaveAttribute("aria-current", "page");
  button("Back from details");
  expect(heading(root)).toBeVisible();
  expect(fixtures.mounts).not.toHaveBeenCalled();
  expect(saves.local).not.toHaveBeenCalled();
});
