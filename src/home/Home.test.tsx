import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BookPreview, HomeViewModel } from "../api/types";
import type { Route } from "../shell/routes";
import { ToastProvider } from "../components/Toast";
import { Home } from "./Home";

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
    timeSpent: async () => [],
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

function renderHome(onNavigate: (route: Route) => void = () => {}) {
  return render(
    <ToastProvider>
      <Home refreshKey={0} onNavigate={onNavigate} onOpenLibrary={() => {}} onImportBooks={() => {}} onImportFolder={() => {}} onOpenBook={() => {}} onOpenCompendium={() => {}} onOpenCollection={() => {}} />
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
  // Personal Activity counts the Archive and Resonance; with no goal, the strip says so.
  expect(screen.getByText("Personal activity")).toBeInTheDocument();
  expect(screen.getByText("Unplayed")).toBeInTheDocument();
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
  expect(await screen.findByRole("heading", { name: "Dracula", level: 1 })).toBeInTheDocument();
  expect(screen.getByText(/On Phone you're at 50%/)).toBeInTheDocument();
  expect(screen.getByRole("button", { name: /Continue reading/ })).toBeInTheDocument();
});

test("Continue reading and Continue listening take turns; the cover opens details", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const reading = { ...dracula, status: "in_progress" as const, totalProgression: 0.42 };
  const listening = { ...dracula, id: "sha256:cd", title: "Carmilla", format: "m4b", status: "in_progress" as const, totalProgression: 0.1 };
  getLibrary.mockResolvedValue({ books: [listening], total: 1 });
  getHome.mockResolvedValue({ ...emptyHome, resumeBook: reading, inProgress: [reading], libraryCounts: { total: 2, unread: 0, inProgress: 2, read: 0 } });
  renderHome();
  expect(await screen.findByRole("heading", { name: "Dracula", level: 1 })).toBeInTheDocument();
  expect(await screen.findByRole("button", { name: "Next" })).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Show Continue reading" })).toHaveAttribute("aria-current", "true");

  // It turns by itself.
  await vi.advanceTimersByTimeAsync(8000);
  await waitFor(() => expect(screen.getByRole("button", { name: "Show Continue listening" })).toHaveAttribute("aria-current", "true"));
  fireEvent.click(screen.getByRole("button", { name: "Continue listening" }));
  expect(player.playAudiobook).toHaveBeenCalledWith("sha256:cd");

  // Arrows turn it back, and the cover opens Book details.
  fireEvent.click(screen.getByRole("button", { name: "Previous" }));
  fireEvent.click(screen.getByRole("button", { name: "Details of Dracula" }));
  expect(details.showBookDetails).toHaveBeenCalledWith("sha256:ab");
  vi.useRealTimers();
});

test("mobile Sanctum keeps both history rows above Personal Activity and the original bottom news", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: query.includes("max-width: 760px"), addEventListener: () => {}, removeEventListener: () => {},
  }));
  const missing = { series: "Test series", key: "missing", title: "Missing sequel", position: 2, authors: ["Test Author"], coverUrl: null, foundAt: "2026-12-08" };
  const next = { kind: "announced", key: "next", title: "Next book", authors: ["Test Author"], coverUrl: null, date: "2027-06", link: null, foundAt: "2026-12-08" };
  localStorage.setItem("tbv.series.news", JSON.stringify([missing]));
  localStorage.setItem("tbv.watch.news", JSON.stringify([next]));
  const reading = { ...dracula, status: "in_progress" as const, totalProgression: 0.42 };
  getHome.mockResolvedValue({
    ...emptyHome, resumeBook: reading, recentlyAdded: [dracula], inProgress: [reading],
    libraryCounts: { total: 1, unread: 0, inProgress: 1, read: 0 },
  });
  getLibrary.mockResolvedValue({ books: [dracula], page: 0, total: 1 });
  getSigils.mockResolvedValue(["One", "Two", "Three"].map(title => ({ id: title, title, target: "page:library", icon: "", picture: "" })));
  try {
    const { container, unmount } = renderHome();
    expect(await screen.findByRole("button", { name: /Continue reading/ })).toBeInTheDocument();
    const titles = [...container.querySelectorAll(".home-phone h2")].map(node => node.textContent);
    expect(titles.slice(-7)).toEqual(["Recently added", "In progress", "Random", "Sigils", "Personal activity", "Missing from your library", "Coming soon"]);
    const missingToggle = screen.getByRole("button", { name: "Missing from your library" });
    const comingToggle = screen.getByRole("button", { name: "Coming soon" });
    expect(missingToggle).toHaveAttribute("aria-expanded", "false");
    expect(comingToggle).toHaveAttribute("aria-expanded", "false");
    const activityToggle = screen.getByRole("button", { name: "Personal activity" });
    expect(activityToggle).toHaveAttribute("aria-expanded", "false");
    expect(activityToggle.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    fireEvent.click(activityToggle);
    expect(activityToggle).toHaveAttribute("aria-expanded", "true");
    expect(missingToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(activityToggle);
    fireEvent.click(missingToggle);
    expect(missingToggle).toHaveAttribute("aria-expanded", "true");
    expect(comingToggle).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(comingToggle);
    expect(screen.getByRole("button", { name: /Next book/ })).toBeInTheDocument();

    const [history, discovery] = container.querySelectorAll(".home-phone > .home-trio");
    expect([...history.querySelectorAll("h2")].map(n => n.textContent)).toEqual(["Recently added", "In progress"]);
    expect([...discovery.querySelectorAll("h2")].map(n => n.textContent)).toEqual(["Random", "Sigils"]);
    const sigils = screen.getByRole("region", { name: "Sigils" });
    await within(sigils).findByRole("button", { name: "Two" });
    expect(sigils.querySelectorAll(".link-tiles > li")).toHaveLength(2);
    expect(within(sigils).queryByRole("button", { name: "Three" })).not.toBeInTheDocument();
    fireEvent.click(within(sigils).getByRole("button", { name: "Edit" }));
    expect(within(screen.getByRole("dialog", { name: "Edit Sigils" })).getByText("Three")).toBeInTheDocument();

    const random = screen.getByRole("region", { name: "Random" });
    expect(await within(random).findByRole("button", { name: "Pick another" })).toHaveTextContent(/^Pick another$/);
    expect(random.querySelectorAll(".random-book .cover")).toHaveLength(1);
    expect(random.querySelector(".random-book > .book-author")).toHaveTextContent("Bram Stoker");
    unmount();
  } finally {
    localStorage.removeItem("tbv.series.news");
    localStorage.removeItem("tbv.watch.news");
    localStorage.removeItem("tbv.sanctum.folds");
    getSigils.mockResolvedValue([]);
    vi.unstubAllGlobals();
  }
});
