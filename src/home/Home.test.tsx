import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BookPreview, HomeViewModel } from "../api/types";
import type { Route } from "../shell/routes";
import { dayOf } from "../lib/timeSpent";
import { ToastProvider } from "../components/Toast";
import { Home } from "./Home";
import { SANCTUM_DISCOVER_NAME } from "./SanctumDiscover";

const getHome = vi.fn<() => Promise<HomeViewModel>>();
const getLibrary = vi.fn();
const getSigils = vi.fn(async () => [] as { id: string; title: string; target: string; icon: string; picture: string }[]);
const details = vi.hoisted(() => ({ showBookDetails: vi.fn() }));
const player = vi.hoisted(() => ({ playAudiobook: vi.fn() }));
vi.mock("../details/openDetails", () => details);
vi.mock("../audio/player", async (real) => ({ ...(await real<object>()), playAudiobook: player.playAudiobook }));
vi.mock("../splash/startup", () => ({ startupStep: () => undefined }));
vi.mock("../api", () => ({
  isApp: false,
  isWeb: false,
  isHome: false,
  api: {
    kind: "app",
    getHome: () => getHome(),
    getLibrary: (q: unknown) => getLibrary(q),
    timeSpent: async () => [{ day: "2000-01-01", read: 3600, listen: 720 }, { day: dayOf(), read: 12000, listen: 2880 }],
    sanctumLinks: () => getSigils(),
    getSetting: async () => null,
    getCollectionsOverview: async () => ({ pinned: [], smart: [], collections: [], series: [] }),
    coverUrl: () => "",
    setBookStatus: vi.fn(),
    setFavorite: vi.fn(),
    setWantToRead: vi.fn(),
    readingHistory: async () => [],
  },
}));

const emptyHome: HomeViewModel = {
  resumeBook: null,
  recentlyAdded: [],
  inProgress: [],
  collections: [],
  annotations: [],
  libraryCounts: { total: 0, unread: 0, inProgress: 0, read: 0 },
  activity: null,
  sync: { state: "disabled", lastSuccessAt: null },
};

const dracula: BookPreview = {
  id: "sha256:ab",
  title: "Dracula",
  authors: ["Bram Stoker"],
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
};

function renderHome(onNavigate: (route: Route) => void = () => {}, onOpenWatchNews?: () => void, onOpenCompendium = vi.fn()) {
  return render(
    <ToastProvider>
      <Home refreshKey={0} onNavigate={onNavigate} onOpenLibrary={() => {}} onImportBooks={() => {}} onImportFolder={() => {}} onOpenBook={() => {}} onOpenCompendium={onOpenCompendium} onOpenCollection={() => {}} onOpenWatchNews={onOpenWatchNews} />
    </ToastProvider>,
  );
}

test("an empty library offers import and invents nothing", async () => {
  getHome.mockResolvedValue(emptyHome);
  const onNavigate = vi.fn();
  renderHome(onNavigate);
  expect(await screen.findByText("Your library is empty")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Import books/ })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: /Join an existing library/ }));
  expect(onNavigate).toHaveBeenCalledWith("sync");
  expect(screen.queryByText(/Personal activity/i)).toBeNull();
});

test("a library with nothing in progress invites the reader to begin", async () => {
  getHome.mockResolvedValue({
    ...emptyHome,
    recentlyAdded: [dracula],
    libraryCounts: { total: 1, unread: 1, inProgress: 0, read: 0 },
  });
  renderHome();
  expect(await screen.findByText("Begin reading")).toBeInTheDocument();
  expect(screen.getAllByText("Dracula").length).toBeGreaterThan(0);
  expect(screen.getByRole("heading", { name: "Sanctum", level: 1 })).toBeInTheDocument();
  expect(screen.queryByRole("region", { name: "Compendium" })).not.toBeInTheDocument();
  expect(screen.getByText("No goal set")).toBeInTheDocument();
});

test("the resume hero shows the in-progress book and other devices' positions", async () => {
  const reading = {
    ...dracula,
    status: "in_progress" as const,
    totalProgression: 0.42,
    remotePositions: [{ deviceName: "Phone", totalProgression: 0.5, at: new Date().toISOString() }],
  };
  getHome.mockResolvedValue({
    ...emptyHome,
    resumeBook: reading,
    inProgress: [reading],
    recentlyAdded: [reading],
    libraryCounts: { total: 1, unread: 0, inProgress: 1, read: 0 },
  });
  renderHome();
  expect(await screen.findByRole("heading", { name: "Dracula", level: 2 })).toBeInTheDocument();
  expect(screen.getByText(/On Phone you're at 50%/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /^Continue Reading$/ })).toBeInTheDocument();
});

test("Continue reading and Continue listening take turns; the cover opens details", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const reading = { ...dracula, status: "in_progress" as const, totalProgression: 0.42 };
  const listening = { ...dracula, id: "sha256:cd", title: "Carmilla", format: "m4b", status: "in_progress" as const, totalProgression: 0.1 };
  getLibrary.mockResolvedValue({ books: [listening], total: 1 });
  getHome.mockResolvedValue({ ...emptyHome, resumeBook: reading, inProgress: [reading], libraryCounts: { total: 2, unread: 0, inProgress: 2, read: 0 } });
  renderHome();
  expect(await screen.findByRole("heading", { name: "Dracula", level: 2 })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Next" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show Continue Reading" })).toHaveAttribute("aria-current", "true");

  // It turns by itself.
  await act(async () => vi.advanceTimersByTimeAsync(8000));
  await waitFor(() => expect(screen.getByRole("button", { name: "Show Continue Listening" })).toHaveAttribute("aria-current", "true"));
  fireEvent.click(screen.getByRole("button", { name: "Continue Listening" }));
  expect(player.playAudiobook).toHaveBeenCalledWith("sha256:cd");

  // Arrows turn it back, and the cover opens Book details.
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  fireEvent.click(screen.getByRole("button", { name: "Details of Dracula" }));
  expect(details.showBookDetails).toHaveBeenCalledWith("sha256:ab");
  vi.useRealTimers();
});

test("mobile Sanctum keeps both shelves at four and opens the compact activity without old modules", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 760px"), addEventListener: () => {}, removeEventListener: () => {},
  }));
  const missing = { series: "Test series", key: "missing", title: "Missing sequel", position: 2, authors: ["Test Author"], coverUrl: null, foundAt: "2026-12-08" };
  const next = { kind: "announced", key: "next", title: "Next book", authors: ["Test Author"], coverUrl: null, date: "2027-06", link: null, foundAt: "2026-12-08" };
  localStorage.setItem("tbv.series.news", JSON.stringify([missing]));
  localStorage.setItem("tbv.watch.news", JSON.stringify([next]));
  const reading = { ...dracula, status: "in_progress" as const, totalProgression: 0.42 };
  const inProgress = Array.from({ length: 6 }, (_, i) => ({ ...reading, id: `sha256:mobile-${i}` as const, title: `Book ${i}` }));
  getHome.mockResolvedValue({
    ...emptyHome, resumeBook: reading, recentlyAdded: inProgress, inProgress,
    libraryCounts: { total: 6, unread: 0, inProgress: 6, read: 0 },
    archiveCounts: { all: 6, read: 1, inProgress: 4, unread: 1, favorites: 0, wantToRead: 0, sendToDevice: 0, collections: 0 },
  });
  getLibrary.mockImplementation(async (query) => ({ books: [inProgress[query.page]], page: query.page, total: inProgress.length }));
  getSigils.mockResolvedValue(["One", "Two", "Three"].map(title => ({ id: title, title, target: "page:library", icon: "", picture: "" })));
  try {
    const viewAllNews = vi.fn();
    const { container, unmount } = renderHome(undefined, viewAllNews);
    expect(await screen.findByRole("button", { name: "Continue Reading" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Sanctum" })).not.toBeInTheDocument();
    expect(container.querySelector(".home-reading-room")?.firstElementChild).toHaveClass("hero--reading-room");
    expect(container.querySelector(".reading-room-progress")?.nextElementSibling).toHaveClass("reading-room-recent");
    expect(container.querySelectorAll(".reading-room-progress .progress-row")).toHaveLength(4);
    expect(screen.queryByRole("button", { name: "Missing from your library" })).not.toBeInTheDocument();
    const hero = container.querySelector(".home-reading-room > .hero") as HTMLElement;
    expect(within(hero).queryByRole("button", { name: "Book info" })).not.toBeInTheDocument();
    expect(within(hero).getByRole("button", { name: "More for Dracula" })).toBeInTheDocument();
    fireEvent.click(within(hero).getByRole("button", { name: "Details of Dracula" }));
    expect(details.showBookDetails).toHaveBeenCalledWith(reading.id);
    expect(container.querySelectorAll(".reading-room-recent .shelf > li")).toHaveLength(4);
    const activityToggle = screen.getByRole("button", { name: "Personal Activity" });
    expect(activityToggle).toHaveAttribute("aria-expanded", "false");
    expect(activityToggle.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    const activity = screen.getByRole("region", { name: "Personal Activity" });
    expect(await within(activity).findByText("3h 20m")).toBeVisible();
    expect(within(activity).getByText("48m")).toBeVisible();
    expect(within(activity).queryByRole("table", { name: "All-time library counts" })).not.toBeInTheDocument();
    fireEvent.click(activityToggle);
    expect(activityToggle).toHaveAttribute("aria-expanded", "true");
    const countRow = within(activity).getByRole("row", { name: /^Archive/ });
    expect(within(countRow).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["6", "1", "4", "1"]);
    fireEvent.change(within(activity).getByRole("combobox", { name: "Time period" }), { target: { value: "all" } });
    expect(localStorage.getItem("tbv.home.activityPeriod")).toBe("all");
    expect(within(activity).getByText("4h 20m")).toBeVisible();
    expect(within(activity).getByText("1h 0m")).toBeVisible();
    expect(within(countRow).getAllByRole("cell").map(cell => cell.textContent)).toEqual(["6", "1", "4", "1"]);

    const discover = screen.getByRole("region", { name: SANCTUM_DISCOVER_NAME });
    expect(within(discover).getAllByRole("tab").map(tab => tab.textContent)).toEqual(["Random", "Coming Soon"]);
    expect(screen.queryByRole("region", { name: "Sigils" })).not.toBeInTheDocument();
    await waitFor(() => expect(discover.querySelectorAll(".random-shelf > li")).toHaveLength(4));
    expect(within(discover).getByRole("button", { name: /^Shuffle$/ })).toBeEnabled();
    fireEvent.click(within(discover).getByRole("tab", { name: "Coming Soon" }));
    const coming = within(discover).getByRole("tabpanel", { name: "Coming Soon" });
    expect(within(coming).getByText("Next book")).toBeInTheDocument();
    const viewAll = within(coming).getByRole("button", { name: "View all" });
    expect(viewAll.closest(".room-tab-foot")).not.toBeNull();
    expect(within(discover).queryByRole("button", { name: "Watch List" })).not.toBeInTheDocument();
    fireEvent.click(viewAll);
    expect(viewAllNews).toHaveBeenCalledOnce();
    unmount();
  } finally {
    localStorage.removeItem("tbv.series.news");
    localStorage.removeItem("tbv.watch.news");
    localStorage.removeItem("tbv.home.activityOpen");
    localStorage.removeItem("tbv.home.activityPeriod");
    getSigils.mockResolvedValue([]);
    vi.unstubAllGlobals();
  }
});

test("desktop Sanctum shows three real progress rows and keeps the five-slot Sigils row in the title", async () => {
  const reading = Array.from({ length: 5 }, (_, i) => ({ ...dracula, id: `sha256:book-${i}` as const, title: `Book ${i}`, status: "in_progress" as const }));
  getHome.mockResolvedValue({ ...emptyHome, resumeBook: reading[0], recentlyAdded: reading, inProgress: reading,
    libraryCounts: { total: 5, unread: 0, inProgress: 5, read: 0 } });
  getSigils.mockResolvedValueOnce([{ id: "one", title: "First", target: "page:library", icon: "", picture: "" }]);
  const openCompendium = vi.fn();
  const { container } = renderHome(undefined, undefined, openCompendium);
  expect(await screen.findByRole("heading", { name: "Sanctum" })).toBeInTheDocument();
  const progress = screen.getByRole("region", { name: "In progress" });
  expect(progress.querySelectorAll(".progress-list > li")).toHaveLength(3);
  expect(within(progress).queryByText("Book 3")).not.toBeInTheDocument();
  fireEvent.click(within(progress).getByRole("button", { name: "View all" }));
  expect(openCompendium).toHaveBeenCalledWith("in_progress");
  expect(container.querySelectorAll(".rr-recent .shelf > li")).toHaveLength(5);
  const sigils = await screen.findByRole("region", { name: "Sigils" });
  expect(sigils.closest(".rr-heading")).not.toBeNull();
  expect(sigils.querySelectorAll(".link-tiles > li")).toHaveLength(5);
  fireEvent.click(within(sigils).getByRole("button", { name: "Assign Sigil to slot 2" }));
  expect(screen.getByRole("dialog")).toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Missing from your library" })).not.toBeInTheDocument();
});
