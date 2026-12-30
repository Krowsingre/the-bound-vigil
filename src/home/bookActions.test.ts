import type { BookPreview } from "../api/types";
import type { MenuEntry, MenuItem } from "../components/Menu";
import { bookMenu, bookMenuParts, downloadItem, type BookActions } from "./bookActions";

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

test("the desktop tabs keep their action groups, and the mobile sheet shows the same ones", () => {
  const menu = bookMenu(book, actions);
  // Phones and iPads show the computer menu's tabs and items (embre, 30 December).
  expect(menu.mobileBook).toEqual(menu.book);
  expect(menu.mobileLibrary).toEqual(menu.library);
  expect(menu.file).toEqual([]);
  // Rate Book leads the fixed foot, with Download and Delete (embre, 30 December).
  expect(typeof menu.footer[0] === "object" && "heading" in menu.footer[0]).toBe(true);
  expect(items(menu.footer).map(item => item.label)).toEqual(["Remove Download", "Delete…"]);
  expect(items(menu.footer)[0].disabled).toBe(true);
  expect(items(menu.footer)[1].danger).toBe(true);
  expect(items(menu.book).map(item => item.label)).toEqual(["Read", "View Info", "Edit Info", "Find Info Online…", "Reading Tools", "Share"]);
  expect(items(items(menu.book).find(item => item.label === "Reading Tools")?.submenu ?? []).map(item => item.label)).toEqual(["Pair with Audiobook…"]);
  expect(items(menu.library).map(item => item.label)).toEqual(["Mark As", "Add To", "Go To", "Watch", "Ignore Author"]);
  // Hide sits at the foot of Watch (embre, 30 December).
  const watch = items(menu.library).find(item => item.label === "Watch");
  expect(items(watch?.submenu ?? []).at(-1)?.label).toBe("Hide");
  expect(menu.library.some((entry) => typeof entry === "object" && "heading" in entry)).toBe(false);
  expect(JSON.stringify(menu)).not.toMatch(/"label":"More"|backup/i);
  items(menu.book)[0].onSelect?.();
  expect(actions.open).toHaveBeenCalledWith(book);
  items(watch?.submenu ?? []).find(item => item.label === "Hide")?.onSelect?.();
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
  expect(items(menu.footer)[0].hint).toBeUndefined();
  expect(items(menu.desktopFooter)[0].description).toBeUndefined();
  item.onSelect?.();
  expect(removeDownload).toHaveBeenCalledWith(stored);
  expect(downloadItem(book, handler).disabled).toBe(true);
  expect(downloadItem({ ...stored, availability: "cloud" }, handler).label).toBe("Download");
  expect(downloadItem({ ...stored, availability: "missing" }, handler).label).toBe("Download again");
});

test("Pin Book is one item, first among the download and delete items (embre, 28 December), under Rate Book", () => {
  const setPinned = vi.fn();
  const unpinned = bookMenu(book, { ...actions, setPinned });
  expect(items(unpinned.footer).map(item => item.label)).toEqual(["Pin Book", "Remove Download", "Delete…"]);
  expect(items(unpinned.desktopFooter).map(item => item.label)[0]).toBe("Pin Book");
  // Not inside Add to any more.
  expect(JSON.stringify(unpinned.library)).not.toMatch(/Pin/);
  items(unpinned.footer)[0].onSelect?.();
  expect(setPinned).toHaveBeenCalledWith(book, true);
  const pinned = bookMenu({ ...book, pinnedAt: "2026-12-28T00:00:00.000Z" }, { ...actions, setPinned });
  expect(items(pinned.footer)[0].label).toBe("Unpin Book");
  items(pinned.footer)[0].onSelect?.();
  expect(setPinned).toHaveBeenLastCalledWith(expect.objectContaining({ id: book.id }), false);
});
