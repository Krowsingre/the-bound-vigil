import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useLayoutEffect, useState } from "react";
import { App } from "../App";
import { showBookDetails, showInLibrary } from "../details/openDetails";
import { NO_FILTERS, type LibraryView } from "../library/libraryView";

const saves = vi.hoisted(() => ({ local: vi.fn<() => Promise<void>>() }));

vi.mock("../audio/player", async (original) => ({
  ...await original<typeof import("../audio/player")>(),
  usePlayer: () => ({ book: null }),
}));
vi.mock("../audio/PlayerBar", () => ({ PlayerBar: () => null }));
vi.mock("../home/Home", () => ({ Home: () => <h1>Sanctum root</h1> }));
vi.mock("../audio/Audiobooks", () => ({
  Audiobooks: ({ view, seriesBack }: { view: LibraryView; seriesBack?: () => void }) => <>
    <h1>{seriesBack ? "Temporary album" : "Resonance root"}</h1>
    <output aria-label="Audio kind">{view.audioType}</output>
  </>,
}));
vi.mock("../library/Library", () => ({
  PageSwitch: () => null,
  Library: ({ view, search, onChange, onOpenSeries, seriesBack, restoreScroll }: {
    view: LibraryView;
    search: string;
    onChange: (change: Partial<LibraryView>) => void;
    onOpenSeries: (name: string) => void;
    seriesBack?: () => void;
    restoreScroll?: number | null;
  }) => {
    const [fanned, fan] = useState(false);
    return <>
      <h1>{seriesBack ? "Temporary series" : "Archive root"}</h1>
      <output aria-label="Current series filter">{view.series.join(",")}</output>
      <output aria-label="Current query">{search}</output>
      <output aria-label="Scroll restoration">{restoreScroll ?? ""}</output>
      <button onClick={() => onChange({ series: ["User's filter"], layout: "list" })}>Apply manual filter</button>
      <button onClick={() => fan(true)}>Fan stack</button>
      {fanned && <button onClick={() => onOpenSeries("Somerset")}>Open fanned series</button>}
      {seriesBack && <button onClick={seriesBack}>Back from series</button>}
      <button onClick={() => showBookDetails("first")}>Open first details</button>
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
  Reader: ({ bookId, onClose, exitRequest }: {
    bookId: string;
    onClose: () => void;
    exitRequest: { current: ((enter: () => void) => void) | null };
  }) => {
    useLayoutEffect(() => {
      const leave = (enter: () => void) => { void saves.local().then(enter, () => undefined); };
      exitRequest.current = leave;
      return () => { exitRequest.current = null; };
    }, [exitRequest]);
    return <><h1>Reading {bookId}</h1><button onClick={() => exitRequest.current?.(onClose)}>Close Reader</button></>;
  },
}));

beforeEach(() => {
  localStorage.clear();
  saves.local.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
  vi.stubGlobal("matchMedia", () => Object.assign(new EventTarget(), { matches: false }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const button = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const heading = (name: string) => screen.getByRole("heading", { name });
const sidebar = (route: "Archive" | "Sanctum" | "Resonance") => button(new RegExp(`^${route}($| )`));
const history = (key = "ArrowLeft") => {
  fireEvent.keyDown(window, { key, altKey: true });
};
const mount = async (route: "library" | "audiobooks", split = false) => {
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
