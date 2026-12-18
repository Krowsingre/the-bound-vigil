// Filtering and sorting inside one compendium. The books are all here
// already, so it's done on the page: nothing changes the compendium itself.

import type { BookPreview, SortOrder } from "../api/types";
import { placeIn, placeOrder } from "../lib/details";
import { isAudio, isDocument } from "../lib/queryBooks";
import { SORTS } from "../library/libraryView";
import { searchTerms } from "../lib/searchWords";

/** Filter, any number at once (embre, 4 December): books of any ticked kind, at
 *  any ticked stage. Nothing ticked in a group means every one. */
export type CompendiumKind = "ebook" | "document" | "audiobook";
export type CompendiumStage = "unread" | "in_progress" | "read";
export interface CompendiumFilter {
  kinds: CompendiumKind[];
  stages: CompendiumStage[];
}
export const NO_FILTER: CompendiumFilter = { kinds: [], stages: [] };
/** Its own order, or any of the Archive's (one sort list, with the same names: consistency audit, 3 December). */
export type CompendiumSort = "own" | SortOrder;

export const KIND_OPTIONS: { value: CompendiumKind; label: string }[] = [
  { value: "ebook", label: "Ebook" },
  { value: "document", label: "Document" },
  { value: "audiobook", label: "Audiobook" },
];

/** The device compendiums leave out Finished (embre, 4 December). */
export const stageOptions = (device: boolean): { value: CompendiumStage; label: string }[] => [
  { value: "unread", label: "Not started" },
  { value: "in_progress", label: "In progress" },
  ...(device ? [] : [{ value: "read" as const, label: "Finished" }]),
];

const kindOfBook = (b: BookPreview): CompendiumKind => (isAudio(b.format) ? "audiobook" : isDocument(b.format) ? "document" : "ebook");
const stageOf = (b: BookPreview): CompendiumStage => (b.status === "read" || b.status === "dropped" ? "read" : b.status === "in_progress" ? "in_progress" : "unread");

export const SORT_OPTIONS: { value: CompendiumSort; label: string }[] = [
  { value: "own", label: "Compendium order" },
  ...SORTS.map((s) => ({ value: s.sort, label: s.label })),
];

/** The sorts for another device's books (embre, 4 December). */
export const DEVICE_SORT_OPTIONS: { value: CompendiumSort; label: string }[] = (["recently_added", "recently_opened", "title", "author", "series"] as const).map(
  (sort) => ({ value: sort, label: SORTS.find((s) => s.sort === sort)!.label }),
);

/** Sorts saved before the names were the Archive's. */
const OLD_SORTS: Record<string, CompendiumSort> = { added: "recently_added", opened: "recently_opened" };

const fold = (text: string) => text.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase();
const compare = new Intl.Collator(undefined, { sensitivity: "base", numeric: true }).compare;
/** Surname first, so "Jane Austen" sorts under A. */
const authorKey = (b: BookPreview) => {
  const first = b.authors[0] ?? "";
  if (first.includes(",")) return first;
  const parts = first.trim().split(/\s+/);
  return parts.length > 1 ? `${parts.at(-1)}, ${parts.slice(0, -1).join(" ")}` : first;
};
/** A to Z; books without one go last. */
const lastIfEmpty = (a: string | null | undefined, b: string | null | undefined) => (a === b ? 0 : !a ? 1 : !b ? -1 : compare(a, b));
/** Newest first; books with no date go last. */
const newest = (a: string | null, b: string | null) => (a === b ? 0 : !a ? 1 : !b ? -1 : a < b ? 1 : -1);

export function viewCompendium(books: BookPreview[], words: string, filter: CompendiumFilter, sort: CompendiumSort, reverse = false): BookPreview[] {
  const terms = searchTerms(fold(words));
  const shown = books.filter((b) => {
    if (filter.kinds.length && !filter.kinds.includes(kindOfBook(b))) return false;
    if (filter.stages.length && !filter.stages.includes(stageOf(b))) return false;
    if (!terms.length) return true;
    const text = fold([b.title, ...b.authors, b.series ?? "", ...(b.narrators ?? []), ...b.tags].join(" "));
    return terms.every((t) => text.includes(t));
  });
  // Chosen a second time, a sort turns round (embre, 4 December).
  if (sort === "own") return reverse ? [...shown].reverse() : shown;
  const title = (a: BookPreview, b: BookPreview) => compare(a.title, b.title);
  const by: Record<Exclude<CompendiumSort, "own">, (a: BookPreview, b: BookPreview) => number> = {
    title,
    author: (a, b) => compare(authorKey(a), authorKey(b)) || title(a, b),
    recently_added: (a, b) => newest(a.addedAt, b.addedAt) || title(a, b),
    recently_opened: (a, b) => newest(a.lastOpenedAt, b.lastOpenedAt) || title(a, b),
    progress: (a, b) => (b.totalProgression ?? -1) - (a.totalProgression ?? -1) || title(a, b),
    rating: (a, b) => (b.rating ?? -1) - (a.rating ?? -1) || title(a, b),
    // Books with no series, genre or language go last.
    series: (a, b) => lastIfEmpty(a.series, b.series) || (a.seriesIndex ?? Infinity) - (b.seriesIndex ?? Infinity) || title(a, b),
    genre: (a, b) => lastIfEmpty(a.genres[0], b.genres[0]) || title(a, b),
    language: (a, b) => lastIfEmpty(a.language, b.language) || title(a, b),
    // Its own order is the order it came in.
    listed: () => 0,
  };
  const sorted = [...shown].sort(by[sort]);
  return reverse ? sorted.reverse() : sorted;
}

const SORT_KEY = "tbv.compendium.sort";
const REVERSE_KEY = "tbv.compendium.reverse";

/** Each compendium remembers its own sort, on this device; `fallback` is where one starts. */
export function savedSort(key: string, fallback: CompendiumSort = "own", options = SORT_OPTIONS): CompendiumSort {
  try {
    const all = JSON.parse(localStorage.getItem(SORT_KEY) ?? "{}") as Record<string, string>;
    const value = OLD_SORTS[all[key]] ?? all[key];
    return options.some((o) => o.value === value) ? (value as CompendiumSort) : fallback;
  } catch {
    return fallback;
  }
}

/** Whether a compendium's sort was turned round. */
export function savedReverse(key: string): boolean {
  try {
    return (JSON.parse(localStorage.getItem(REVERSE_KEY) ?? "[]") as string[]).includes(key);
  } catch {
    return false;
  }
}

export function saveSort(key: string, sort: CompendiumSort, reverse = false) {
  try {
    const all = JSON.parse(localStorage.getItem(SORT_KEY) ?? "{}") as Record<string, string>;
    if (sort === "own") delete all[key];
    else all[key] = sort;
    localStorage.setItem(SORT_KEY, JSON.stringify(all));
    const turned = (JSON.parse(localStorage.getItem(REVERSE_KEY) ?? "[]") as string[]).filter((k) => k !== key);
    localStorage.setItem(REVERSE_KEY, JSON.stringify(reverse ? [...turned, key] : turned));
  } catch {
    // Private windows: the sort just isn't remembered.
  }
}

/**
 * Series stacked, as in the Archive (embre, 4 December): each series's first
 * book in the shown order stands for it, with how many it holds. "seriesFirst"
 * puts the stacks ahead of the single books.
 */
export function stackSeries(books: BookPreview[], grouping: "individual" | "mixed" | "seriesFirst") {
  const counts: Record<string, number> = {};
  if (grouping === "individual") return { books, counts };
  const first = new Map<string, BookPreview>();
  const kept: BookPreview[] = [];
  for (const b of books) {
    const name = b.series?.trim().toLowerCase();
    if (!name) {
      kept.push(b);
      continue;
    }
    const lead = first.get(name);
    if (lead) counts[lead.id] += 1;
    else {
      first.set(name, b);
      counts[b.id] = 1;
      kept.push(b);
    }
  }
  const stacked = grouping === "seriesFirst" ? [...kept.filter((b) => counts[b.id]), ...kept.filter((b) => !counts[b.id])] : kept;
  return { books: stacked, counts };
}

/** One series's books among these, in series order. */
export const seriesBooks = (books: BookPreview[], name: string) =>
  books
    .filter((b) => b.series?.trim().toLowerCase() === name.trim().toLowerCase())
    // Where each is in this series, side stories just after the book they follow (embre, 6 December).
    .sort((a, b) => {
      const [x, y] = [spot(a, name), spot(b, name)];
      return (x === y ? 0 : x == null ? 1 : y == null ? -1 : x - y) || compare(a.title, b.title);
    });

const spot = (book: BookPreview, name: string): number | null => {
  const place = placeIn(book, name);
  return (place ? placeOrder(place) : null) ?? book.seriesIndex ?? null;
};

const GROUPING_KEY = "tbv.compendium.series";

/** Whether a compendium stacks its series: on until turned off (embre, 4 December). */
export function savedGrouping(key: string): "individual" | "mixed" | "seriesFirst" {
  try {
    const value = (JSON.parse(localStorage.getItem(GROUPING_KEY) ?? "{}") as Record<string, string>)[key];
    return value === "individual" || value === "seriesFirst" ? value : "mixed";
  } catch {
    return "mixed";
  }
}

export function saveGrouping(key: string, grouping: "individual" | "mixed" | "seriesFirst") {
  try {
    const all = JSON.parse(localStorage.getItem(GROUPING_KEY) ?? "{}") as Record<string, string>;
    all[key] = grouping;
    localStorage.setItem(GROUPING_KEY, JSON.stringify(all));
  } catch {
    // Private windows: just not remembered.
  }
}
