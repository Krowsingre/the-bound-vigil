import type { BookPreview } from "../api/types";
import type { MenuEntry, MenuItem } from "../components/Menu";
import { bookMenu, bookMenuParts, desktopBookMenu, downloadItem, type BookActions } from "./bookActions";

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

test("the approved desktop tabs keep their own action groups without changing the mobile sheet", () => {
  const menu = bookMenu(book, actions);
  expect(items(menu.mobileBook).map(item => item.label)).toEqual(["Read", "View info"]);
  expect(items(menu.mobileLibrary).map(item => item.label)).toEqual(["Mark as", "Add to"]);
  expect(items(menu.file).map(item => item.label)).toEqual(["Share"]);
  expect(menu.footer.map(item => item.label)).toEqual(["Remove download", "Delete…"]);
  expect(menu.footer[0].disabled).toBe(true);
  expect(menu.footer[1].danger).toBe(true);
  expect(items(menu.book).map(item => item.label)).toEqual(["Read", "View info", "Edit info", "Reading tools", "Share"]);
  expect(items(items(menu.book).find(item => item.label === "Reading tools")?.submenu ?? []).map(item => item.label)).toEqual(["Pair with audiobook…"]);
  expect(items(menu.library).map(item => item.label)).toEqual(["Mark as", "Add to", "Go to", "Watch", "Hide", "Ignore author"]);
  const desktop = items(desktopBookMenu(book, actions));
  expect(desktop.map(item => item.label)).toEqual(["Read", "View info", "Mark as", "Add to", "Share", "More", "Delete…"]);
  const more = items(desktop.find(item => item.label === "More")?.submenu ?? []);
  expect(more.map(item => item.label)).toEqual(expect.arrayContaining(["Edit info", "Find info online…", "Pair with audiobook…", "Hide", "Series"]));
  expect(JSON.stringify(menu)).not.toMatch(/"label":"More"|backup/i);
  items(menu.mobileBook)[0].onSelect?.();
  expect(actions.open).toHaveBeenCalledWith(book);
  more.find(item => item.label === "Hide")?.onSelect?.();
  expect(actions.hide).toHaveBeenCalledWith(book);
});

test("audio-specific actions remain usable after consolidation", () => {
  const setAudioType = vi.fn();
  const audio = { ...book, format: "m4b", audioType: "music" } as const;
  const menu = bookMenu(audio, { ...actions, setAudioType });
  expect(items(menu.mobileBook)[0].label).toBe("Listen");
  const types = items(bookMenuParts(audio, { ...actions, setAudioType }).audioType?.submenu ?? []);
  expect(types.find(item => item.label === "Music")?.icon).toBe("check");
  types.find(item => item.label === "Audiobook")?.onSelect?.();
  expect(setAudioType).toHaveBeenCalledWith(audio, "audiobook");
});

test("download action keeps local-only items protected and has no removable-copy subtitle", () => {
  const removeDownload = vi.fn();
  const download = vi.fn();
  const handler = { ...actions, download, removeDownload };
  const stored = { ...book, inCloud: true };
  const item = downloadItem(stored, handler);
  expect(item).toMatchObject({ label: "Remove download", disabled: false });
  expect(item.hint).toBeUndefined();
  const menu = bookMenu(stored, handler);
  expect(menu.footer[0].hint).toBeUndefined();
  expect(menu.desktopFooter[0].description).toBe("Keeps the cloud copy");
  item.onSelect?.();
  expect(removeDownload).toHaveBeenCalledWith(stored);
  expect(downloadItem(book, handler).disabled).toBe(true);
  expect(downloadItem({ ...stored, availability: "cloud" }, handler).label).toBe("Download");
  expect(downloadItem({ ...stored, availability: "missing" }, handler).label).toBe("Download again");
});
