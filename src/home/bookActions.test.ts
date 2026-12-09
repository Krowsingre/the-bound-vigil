import type { BookPreview } from "../api/types";
import type { MenuEntry, MenuItem } from "../components/Menu";
import { bookMenu, type BookActions } from "./bookActions";

const items = (entries: MenuEntry[]) => entries.filter((entry): entry is MenuItem => typeof entry === "object" && "label" in entry);

const book: BookPreview = {
  id: "sha256:book", title: "Example", format: "epub", status: "in_progress",
  authors: ["Author 1", "Author 2"], series: "Series", rating: 3, availability: "local",
  coverPath: null, synopsis: null, seriesIndex: null, lastOpenedAt: null,
  addedAt: "2026-12-09T00:00:00.000Z", totalProgression: null, resumeLocator: null,
  remotePositions: [], favorite: false, wantToRead: false, finishedAt: null, tags: [], inCloud: false, genres: [],
};
const actions: BookActions = {
  open: vi.fn(), setStatus: vi.fn(), setFavorite: vi.fn(), setWantToRead: vi.fn(), setRating: vi.fn(), hide: vi.fn(),
};

test("the main book menu stays short and doesn't expose a backup designation", () => {
  const main = items(bookMenu(book, actions));
  expect(main.map(item => item.label)).toEqual(["Read", "View info", "Mark as", "Add to", "Share", "More", "Delete…"]);
  main[0].onSelect?.();
  expect(actions.open).toHaveBeenCalledWith(book);
  expect(main.find(item => item.label === "Delete…")?.danger).toBe(true);
  const more = items(main.find(item => item.label === "More")?.submenu ?? []);
  expect(more.map(item => item.label)).toEqual(expect.arrayContaining(["Edit info", "Find info online…", "Pair with audiobook…", "Hide", "Series"]));
  expect(more.some(item => item.submenu || /backup/i.test(item.label))).toBe(false);
  more.find(item => item.label === "Hide")?.onSelect?.();
  expect(actions.hide).toHaveBeenCalledWith(book);
});

test("audio-specific actions remain usable after consolidation", () => {
  const setAudioType = vi.fn();
  const audio = { ...book, format: "m4b", audioType: "music" } as const;
  const main = items(bookMenu(audio, { ...actions, setAudioType }));
  expect(main[0].label).toBe("Listen");
  const more = items(main.find(item => item.label === "More")?.submenu ?? []);
  expect(more.find(item => item.label === "Music")?.icon).toBe("check");
  more.find(item => item.label === "Audiobook")?.onSelect?.();
  expect(setAudioType).toHaveBeenCalledWith(audio, "audiobook");
});
