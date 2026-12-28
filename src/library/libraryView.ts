import type { AudioType, ItemKind, LibraryExclude, Location, Shelf, SortOrder } from "../api/types";

export type LibraryTab = Shelf | "collections";
export type Layout = "grid" | "list" | "compact";
export type SeriesGrouping = "individual" | "mixed" | "seriesFirst";

/** What the Library page is showing. Search lives in the header, so it is kept apart. */
export interface LibraryView {
  tab: LibraryTab;
  sort: SortOrder;
  /** The sort turned round: chosen a second time (embre, 4 December). */
  reverse: boolean;
  formats: string[];
  location: Location | null;
  /** Books with any of these tags. */
  tags: string[];
  /** Books with any of these genres. */
  genres: string[];
  /** Books in any of these languages (short codes). */
  languages: string[];
  /** Phone version: only books that can be downloaded here. */
  downloadable: boolean;
  /** Books by any of these authors. */
  authors: string[];
  /** Books in any of these series (Show series, in a book's menu). */
  series: string[];
  /** Audiobooks read by any of these narrators. */
  narrators: string[];
  /** Leaves out books marked read. Remembered, like sort and layout. */
  hideRead: boolean;
  /** Only books marked finished: the Finished button's first state (embre, 5 December). */
  onlyRead: boolean;
  /** Books rated in any of these whole stars ("1" to "5", "none"). */
  ratings: string[];
  /** Resonance's tab: always one kind of audio, Audiobooks to start (embre, 20 November). */
  audioType?: AudioType | null;
  /** Filters turned round (a second click): books with any of these are left out. */
  exclude: LibraryExclude;
  page: number;
  layout: Layout;
  seriesGrouping: SeriesGrouping;
}

export const PAGE_SIZE = 24;

/** The shelves a book can be on (Filter's Shelf group). */
export const SHELVES: Shelf[] = ["favorites", "want_to_read", "send_to_device", "in_progress", "read", "unread"];

export const NO_EXCLUDE: LibraryExclude = { formats: [], tags: [], genres: [], authors: [], narrators: [], series: [], languages: [], ratings: [], shelves: [] };

/** How many things are left out. */
export const excludeCount = (x: LibraryExclude) => Object.values(x).reduce((n, list) => n + list.length, 0);

/** Every filter off. */
export const NO_FILTERS: Partial<LibraryView> = {
  formats: [],
  location: null,
  tags: [],
  genres: [],
  languages: [],
  downloadable: false,
  authors: [],
  series: [],
  narrators: [],
  hideRead: false,
  onlyRead: false,
  ratings: [],
  exclude: NO_EXCLUDE,
};

export const TABS: { tab: LibraryTab; label: string }[] = [
  { tab: "all", label: "All books" },
  { tab: "favorites", label: "Favourites" },
  { tab: "want_to_read", label: "Queue Shelf" },
  { tab: "send_to_device", label: "Sent to device" },
  { tab: "in_progress", label: "In progress" },
  { tab: "read", label: "Finished" },
  { tab: "unread", label: "Unread" },
  { tab: "collections", label: "Collections" },
];

export const SORTS: { sort: SortOrder; label: string }[] = [
  { sort: "recently_added", label: "Recently added" },
  { sort: "recently_opened", label: "Recently opened" },
  { sort: "title", label: "Title" },
  { sort: "author", label: "Author" },
  { sort: "series", label: "Series" },
  { sort: "progress", label: "Progress" },
  { sort: "rating", label: "Your rating" },
  { sort: "genre", label: "Genre" },
  { sort: "language", label: "Language" },
];

const KEY = "tbv.libraryView";
const keyOf = (kind: ItemKind) => (kind === "books" ? KEY : `tbv.${kind}View`);

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * Sort, layout and the filters are remembered on this device, for each page of
 * books, so they're still set after TBV restarts (embre, 1 December). The tab
 * and the page start fresh.
 */
export function initialView(kind: ItemKind = "books"): LibraryView {
  const view: LibraryView = { tab: "all", sort: "recently_added", reverse: false, formats: [], location: null, tags: [], genres: [], languages: [], downloadable: false, authors: [], series: [], narrators: [], hideRead: false, onlyRead: false, ratings: [], exclude: NO_EXCLUDE, page: 0, layout: "grid", seriesGrouping: "individual" };
  try {
    const saved = JSON.parse(localStorage.getItem(keyOf(kind)) ?? "{}") as Partial<Omit<LibraryView, "layout">> & { layout?: Layout | "series" };
    if (SORTS.some((s) => s.sort === saved.sort)) view.sort = saved.sort!;
    view.reverse = saved.reverse === true;
    if (saved.layout === "grid" || saved.layout === "list" || saved.layout === "compact") view.layout = saved.layout;
    if (saved.layout === "series") view.seriesGrouping = "seriesFirst";
    else if (saved.seriesGrouping === "mixed" || saved.seriesGrouping === "seriesFirst") view.seriesGrouping = saved.seriesGrouping;
    view.hideRead = saved.hideRead === true;
    view.onlyRead = saved.onlyRead === true && !view.hideRead;
    view.ratings = strings(saved.ratings);
    view.formats = strings(saved.formats);
    view.tags = strings(saved.tags);
    view.genres = strings(saved.genres);
    view.languages = strings(saved.languages);
    view.authors = strings(saved.authors);
    view.series = strings(saved.series);
    view.narrators = strings(saved.narrators);
    if (saved.location === "on_device" || saved.location === "cloud_only") view.location = saved.location;
    view.downloadable = saved.downloadable === true;
    const x = (saved.exclude ?? {}) as Partial<LibraryExclude>;
    view.exclude = {
      formats: strings(x.formats),
      tags: strings(x.tags),
      genres: strings(x.genres),
      authors: strings(x.authors),
      narrators: strings(x.narrators),
      series: strings(x.series),
      languages: strings(x.languages),
      ratings: strings(x.ratings),
      shelves: strings(x.shelves).filter((s): s is Shelf => SHELVES.includes(s as Shelf)),
    };
  } catch {
    /* fall back to defaults */
  }
  if (kind === "audiobooks") {
    view.audioType = "audiobook";
    try {
      const saved = JSON.parse(localStorage.getItem(keyOf(kind)) ?? "{}") as { audioType?: unknown };
      if (["audiobook", "podcast", "music", "other"].includes(saved.audioType as string)) view.audioType = saved.audioType as AudioType;
    } catch {
      /* Audiobooks, then */
    }
  }
  return view;
}

export function rememberView(view: LibraryView, kind: ItemKind = "books") {
  try {
    localStorage.setItem(
      keyOf(kind),
      JSON.stringify({
        sort: view.sort,
        reverse: view.reverse,
        layout: view.layout,
        seriesGrouping: view.seriesGrouping,
        hideRead: view.hideRead,
        onlyRead: view.onlyRead,
        ratings: view.ratings,
        formats: view.formats,
        location: view.location,
        tags: view.tags,
        genres: view.genres,
        languages: view.languages,
        downloadable: view.downloadable,
        authors: view.authors,
        series: view.series,
        narrators: view.narrators,
        exclude: view.exclude,
        audioType: view.audioType ?? undefined,
      }),
    );
  } catch {
    /* the choice just won't be remembered */
  }
}

/** Page numbers to show, with null for a gap: 1 … 4 5 6 … 12. */
export function pageItems(current: number, count: number): (number | null)[] {
  if (count <= 7) return Array.from({ length: count }, (_, i) => i);
  const keep = new Set([0, count - 1, current - 1, current, current + 1]);
  if (current <= 2) [1, 2, 3].forEach((p) => keep.add(p));
  if (current >= count - 3) [count - 4, count - 3, count - 2].forEach((p) => keep.add(p));
  const pages = [...keep].filter((p) => p >= 0 && p < count).sort((a, b) => a - b);
  const items: (number | null)[] = [];
  pages.forEach((p, i) => {
    if (i > 0 && p - pages[i - 1] > 1) items.push(null);
    items.push(p);
  });
  return items;
}
