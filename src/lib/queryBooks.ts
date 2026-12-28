// The Library page's filtering, sorting and paging, done in the page itself.

import type { BookPreview, FacetCounts, ItemKind, LibraryExclude, LibraryPage, LibraryQuery, Shelf, TagCount } from "../api/types";
import { firstLast, lastFirst } from "./authorNames";
import { placeIn, placesOf } from "./details";
import { matchesTerms, searchTerms } from "./searchWords";

/** Where a place sorts: its number, or just after the book a side story follows. */
const placeOrder = (book: BookPreview, name: string) => {
  const p = placeIn(book, name);
  return p?.number ?? (p?.after != null ? p.after + 0.001 : null);
};

/** A series stack's main author: who wrote the most of it, and on a tie the
 *  earliest book's author (stack_authors in browse.rs). */
export function stackAuthor(books: BookPreview[]): string | null {
  const ordered = [...books].sort((a, b) => nullsLast(a.seriesIndex, b.seriesIndex, (x, y) => x - y));
  const counts = new Map<string, number>();
  for (const b of ordered) if (b.authors[0]?.trim()) counts.set(b.authors[0], (counts.get(b.authors[0]) ?? 0) + 1);
  let best: string | null = null;
  for (const [name, n] of counts) if (best === null || n > counts.get(best)!) best = name;
  return best;
}

/** The kinds of file the Documents page holds (DOCUMENT_FORMATS in the core). */
export const DOCUMENT_FORMATS = ["pdf", "doc", "docx", "txt"];
export const isDocument = (format: string) => DOCUMENT_FORMATS.includes(format.toLowerCase());
/** Audio formats, kept on the Audiobooks page (AUDIO_FORMATS in the core). */
export const AUDIO_FORMATS = ["m4b", "m4a", "mp3", "aac", "ogg", "oga", "opus", "flac", "tbvaudio"];
export const isAudio = (format: string) => AUDIO_FORMATS.includes(format.toLowerCase());
export const kindOf = (format: string): ItemKind => (isAudio(format) ? "audiobooks" : isDocument(format) ? "documents" : "books");
export const ofKind = (b: BookPreview, kind: ItemKind | null | undefined) => !kind || kindOf(b.format) === kind;
const hasAny = (names: string[] | undefined, wanted: string[] | undefined) =>
  !wanted?.length || (names ?? []).some((n) => wanted.some((w) => w.toLowerCase() === n.toLowerCase()));

const articles = /^(the|an|a) /i;
const sortTitle = (b: BookPreview) => b.title.replace(articles, "").toLowerCase();
const byTitle = (a: BookPreview, b: BookPreview) => sortTitle(a).localeCompare(sortTitle(b));
const nullsLast = <T>(a: T | null, b: T | null, cmp: (x: T, y: T) => number) =>
  a === null ? (b === null ? 0 : 1) : b === null ? -1 : cmp(a, b);

/** First unfinished volume in series order, unless a cover was chosen. */
export function seriesCover(books: BookPreview[], chosen?: string) {
  const finished = (book: BookPreview) => Number(book.status === "read" || book.status === "dropped");
  return books.find((book) => book.id === chosen) ?? [...books].sort((a, b) =>
    finished(a) - finished(b) || nullsLast(a.seriesIndex, b.seriesIndex, (x, y) => x - y) ||
    byTitle(a, b) || a.id.localeCompare(b.id)
  )[0];
}

/** Whether a book has any of the things chosen to leave out. */
/** Whether a book is on a shelf ("all": every book), as the core decides. */
function onShelf(b: BookPreview, shelf: Shelf): boolean {
  switch (shelf) {
    case "favorites": return !!b.favorite;
    case "want_to_read": return !!b.wantToRead;
    case "send_to_device": return !!b.phoneWanted;
    case "read": return b.status === "read" || b.status === "dropped";
    case "in_progress": case "unread": return b.status === shelf;
    default: return true;
  }
}

function excluded(b: BookPreview, x: LibraryExclude): boolean {
  const any = (has: (string | null | undefined)[], out: string[]) => {
    const o = out.map((v) => v.toLowerCase());
    return has.some((v) => v != null && o.includes(v.toLowerCase()));
  };
  return (
    any([b.format], x.formats) ||
    any(b.tags, x.tags) ||
    any(b.genres ?? [], x.genres) ||
    any(b.authors, x.authors) ||
    any(b.narrators ?? [], x.narrators) ||
    any([b.series], x.series) ||
    any([b.language], x.languages) ||
    (x.ratings ?? []).includes(starsOf(b)) ||
    (x.shelves ?? []).some((shelf) => onShelf(b, shelf))
  );
}

/** Books and documents share a series' stack (embre, 30 November); audiobooks keep to themselves. */
export const sameShelf = (b: BookPreview, kind: ItemKind | null | undefined) =>
  !kind || (kind === "audiobooks" ? isAudio(b.format) : !isAudio(b.format));

/** What a Library query looks through: one kind, or for series stacks the
 *  other of books and documents too, in a series this kind also has. */
function sharedStacks(everything: BookPreview[], own: BookPreview[], q: LibraryQuery): BookPreview[] {
  if (!q.kind || q.kind === "audiobooks") return own;
  if (q.series?.length) return everything.filter((b) => sameShelf(b, q.kind));
  if (!q.groupSeries && !q.stackMembers) return own;
  const key = (b: BookPreview) => b.series?.trim().toLowerCase();
  const names = new Set(own.map(key).filter(Boolean));
  return everything.filter((b) => ofKind(b, q.kind) || (sameShelf(b, q.kind) && !(q.pinnedFirst && b.pinnedAt) && names.has(key(b))));
}

/** Mirrors the core's Library query, for the browser preview and the web version. */
export function queryBooks(everything: BookPreview[], q: LibraryQuery, collectionCount: number): LibraryPage {
  const all = everything.filter((b) => ofKind(b, q.kind));
  const pool = sharedStacks(everything, all, q);
  const search = searchTerms(q.search ?? "");
  const only = q.ids && new Set(q.ids);
  let list = pool.filter((b) => {
    if (only && !only.has(b.id)) return false;
    if (!onShelf(b, q.shelf)) return false;
    if (q.formats.length && !q.formats.includes(b.format)) return false;
    if (q.location === "on_device" && b.availability !== "local") return false;
    if (q.location === "cloud_only" && b.availability !== "cloud") return false;
    if (q.tags?.length && !b.tags.some((t) => q.tags!.some((w) => w.toLowerCase() === t.toLowerCase()))) return false;
    if (q.languages?.length && !q.languages.includes(b.language ?? "")) return false;
    if (q.downloadable && !b.inCloud) return false;
    if (q.hideRead && (b.status === "read" || b.status === "dropped")) return false;
    if (q.onlyRead && !(b.status === "read" || b.status === "dropped")) return false;
    if (q.skipDropped && b.status === "dropped") return false;
    if (q.ratings?.length && !q.ratings.includes(starsOf(b))) return false;
    if (q.pinned != null && !!b.pinnedAt !== q.pinned) return false;
    if (q.audioType && (b.audioType ?? "audiobook") !== q.audioType) return false;
    if (q.paired != null && !!b.paired !== q.paired) return false;
    if (!hasAny(b.genres, q.genres) || !hasAny(b.authors, q.authors) || !hasAny(b.narrators, q.narrators)) return false;
    if (q.series?.length && !q.series.some((s) => placesOf(b).some((p) => p.name.trim().toLowerCase() === s.trim().toLowerCase()))) return false;
    if (q.exclude && excluded(b, q.exclude)) return false;
    if (!matchesTerms(search, b.title, ...b.authors, b.series)) return false;
    return true;
  });
  const listedAt = new Map((q.ids ?? []).map((id, i) => [id, i]));
  const sorters: Record<LibraryQuery["sort"], (a: BookPreview, b: BookPreview) => number> = {
    listed: (a, b) => (listedAt.get(a.id) ?? Infinity) - (listedAt.get(b.id) ?? Infinity),
    recently_added: (a, b) => b.addedAt.localeCompare(a.addedAt),
    recently_opened: (a, b) =>
      nullsLast(a.lastOpenedAt, b.lastOpenedAt, (x, y) => y.localeCompare(x)) || b.addedAt.localeCompare(a.addedAt),
    title: byTitle,
    // Surname first, as the app sorts (embre, 4 December).
    author: (a, b) => lastFirst(firstLast(a.authors[0] ?? "")).localeCompare(lastFirst(firstLast(b.authors[0] ?? ""))) || byTitle(a, b),
    series: (a, b) =>
      // One series: each book where it is in that series.
      (q.series?.length === 1 ? nullsLast(placeOrder(a, q.series[0]), placeOrder(b, q.series[0]), (x, y) => x - y) || byTitle(a, b) : 0) ||
      nullsLast(a.series, b.series, (x, y) => x.localeCompare(y)) ||
      nullsLast(a.seriesIndex, b.seriesIndex, (x, y) => x - y) ||
      byTitle(a, b),
    progress: (a, b) => (b.totalProgression ?? 0) - (a.totalProgression ?? 0) || byTitle(a, b),
    rating: (a, b) => nullsLast(a.rating, b.rating, (x, y) => y - x) || byTitle(a, b),
    language: (a, b) => nullsLast(a.language ?? null, b.language ?? null, (x, y) => x.localeCompare(y)) || byTitle(a, b),
    genre: (a, b) =>
      nullsLast(a.genres?.[0] ?? null, b.genres?.[0] ?? null, (x, y) => x.localeCompare(y, undefined, { sensitivity: "base" })) || byTitle(a, b),
  };
  const pins = (a: BookPreview, b: BookPreview) => (q.pinnedFirst ? Number(!!b.pinnedAt) - Number(!!a.pinnedAt) : 0);
  // Turned round (embre, 4 December): every sort can go the other way.
  // One series always reads in its own order (embre, 6 December).
  const turn = q.reverse && !(q.sort === "series" && q.series?.length === 1) ? -1 : 1;
  list = [...list].sort((a, b) => pins(a, b) || turn * sorters[q.sort](a, b));
  const seriesCounts: Record<string, number> = {};
  // How many of each stack's books match the search and filters.
  const matched: Record<string, number> = {};
  if (q.groupSeries) {
    const stacks = new Map<string, BookPreview>();
    list = list.filter((book) => {
      const name = book.series?.trim().toLowerCase();
      if (!name || (q.pinnedFirst && book.pinnedAt)) return true;
      const first = stacks.get(name);
      if (first) {
        matched[first.id] = (matched[first.id] ?? 1) + 1;
        return false;
      }
      stacks.set(name, book);
      seriesCounts[book.id] = 1;
      return true;
    });
    const titleOf = (book: BookPreview) => seriesCounts[book.id] && book.series
      ? { ...book, title: book.series.trim() } : book;
    list.sort((a, b) => pins(a, b) || (q.mixSeries
      ? q.sort === "title" ? turn * byTitle(titleOf(a), titleOf(b)) || a.id.localeCompare(b.id) : 0
      : Number(Boolean(seriesCounts[b.id])) - Number(Boolean(seriesCounts[a.id]))));
  }
  const pageSize = q.pageSize || 24;
  // The cards leading the first page (Pinned, Last read) count as its first places.
  const lead = Math.min(q.leadSlots ?? 0, pageSize - 1);
  const page = Math.min(q.page, Math.max(0, Math.ceil((list.length + lead) / pageSize) - 1));
  const start = page === 0 ? 0 : page * pageSize - lead;
  const books = list.slice(start, (page + 1) * pageSize - lead);
  const seriesCovers: Record<string, BookPreview> = {};
  const seriesAuthors: Record<string, string> = {};
  const seriesKey = (b: BookPreview) => b.series?.trim().toLowerCase();
  // With a search or a filter on, a stack holds just its matching books, its
  // cover is the matching book's own, and one match stays a stack (browse.rs filters_on).
  const filtered = filtersOn(q);
  for (const book of books) {
    if (!seriesCounts[book.id]) continue;
    if (filtered) {
      seriesCounts[book.id] = matched[book.id] ?? 1;
      continue;
    }
    const name = seriesKey(book);
    const chosen = name && q.seriesCoverChoices?.[name];
    // With Downloaded or Cloud only on, a stack is only its books that are there (embre, 3 December).
    const there = (b: BookPreview) =>
      q.location === "on_device" ? b.availability === "local" : q.location === "cloud_only" ? b.availability === "cloud" : true;
    const candidates = everything.filter((b) => seriesKey(b) === name && sameShelf(b, q.kind) && there(b));
    if (q.location && candidates.length < 2) {
      delete seriesCounts[book.id];
      continue;
    }
    seriesCounts[book.id] = candidates.length;
    const cover = seriesCover(candidates, chosen || undefined);
    if (cover) seriesCovers[book.id] = cover;
    const author = stackAuthor(candidates);
    if (author) seriesAuthors[book.id] = author;
  }
  return {
    books,
    seriesCovers,
    seriesAuthors,
    seriesNames: q.omitFacets ? [] : namesIn(all, (book) => book.series ? [book.series] : []),
    seriesCounts: Object.fromEntries(books.flatMap((book) => seriesCounts[book.id] ? [[book.id, seriesCounts[book.id]]] : [])),
    total: list.length,
    page,
    pageSize,
    counts: q.omitFacets ? { all: 0, favorites: 0, wantToRead: 0, sendToDevice: 0, inProgress: 0, read: 0, unread: 0, collections: 0 } : {
      all: all.length,
      favorites: all.filter((b) => b.favorite).length,
      wantToRead: all.filter((b) => b.wantToRead).length,
      sendToDevice: all.filter((b) => b.phoneWanted).length,
      inProgress: all.filter((b) => b.status === "in_progress").length,
      read: all.filter((b) => b.status === "read").length,
      unread: all.filter((b) => b.status === "unread").length,
      collections: collectionCount,
    },
    formats: q.omitFacets ? [] : [...new Set(all.map((b) => b.format))].sort(),
    tags: q.omitFacets ? [] : tagCounts(everything).map((t) => t.name),
    genres: q.omitFacets ? [] : namesIn(all, (b) => b.genres ?? []),
    languages: q.omitFacets ? [] : [...new Set(all.flatMap((b) => (b.language ? [b.language] : [])))].sort(),
    authors: !q.omitFacets && q.kind === "audiobooks" ? namesIn(all, (b) => b.authors) : [],
    narrators: !q.omitFacets && q.kind === "audiobooks" ? namesIn(all, (b) => b.narrators ?? []) : [],
    // A compendium's counts are of its own books, as the core counts them.
    ...(q.facetCounts ? { facetCounts: facetCounts(all.filter((b) => (!q.audioType || (b.audioType ?? "audiobook") === q.audioType) && (!only || only.has(b.id))), q.kind === "audiobooks") } : {}),
  };
}

/** A book's rating in whole stars, as the side filter lists it ("1" to "5", or "none"). */
const starsOf = (b: BookPreview) => (b.rating == null ? "none" : String(Math.max(1, Math.min(5, Math.trunc(b.rating)))));

/** The side filter's lists with how many books carry each name (facet_counts in browse.rs). */
function facetCounts(all: BookPreview[], audio: boolean): FacetCounts {
  const count = (names: (b: BookPreview) => (string | null | undefined)[]) =>
    tagCounts(all.map((b) => ({ ...b, tags: [...new Set(names(b).filter((n): n is string => !!n?.trim()))] })));
  const ratings = count((b) => [starsOf(b)]).sort((a, b) => (a.name === "none" ? 10 : 5 - Number(a.name)) - (b.name === "none" ? 10 : 5 - Number(b.name)));
  return {
    // Surname first, as browse.rs sorts them.
    authors: count((b) => b.authors).map((a) => ({ ...a, sort: lastFirst(firstLast(a.name)) })).sort((a, b) => a.sort.localeCompare(b.sort)),
    series: count((b) => [b.series]),
    tags: count((b) => b.tags),
    genres: count((b) => b.genres ?? []),
    formats: count((b) => [b.format]),
    languages: count((b) => [b.language]),
    ratings,
    narrators: audio ? count((b) => b.narrators ?? []) : [],
  };
}

const namesIn = (books: BookPreview[], names: (b: BookPreview) => string[]) =>
  tagCounts(books.map((b) => ({ ...b, tags: names(b) }))).map((t) => t.name);

/** "8h 24m", "41m" or "52s": how long, for people. */
export function formatLength(ms: number | null | undefined): string {
  if (!ms || ms < 0) return "";
  const minutes = Math.round(ms / 60000);
  if (minutes < 1) return `${Math.max(1, Math.round(ms / 1000))}s`;
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return h ? `${h}h ${m}m` : `${m}m`;
}

/** Every tag on these books, A to Z, with how many carry it. One spelling per tag. */
export function tagCounts(all: BookPreview[]): TagCount[] {
  const counts = new Map<string, TagCount>();
  for (const b of all)
    for (const t of b.tags) {
      const found = counts.get(t.toLowerCase());
      if (found) found.count++;
      else counts.set(t.toLowerCase(), { name: t, count: 1 });
    }
  return [...counts.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** A tag as it's kept: single spaces, at most 40 letters. Null when nothing's left. */
export function cleanTag(tag: string): string | null {
  const t = tag.split(/\s+/).filter(Boolean).join(" ").slice(0, 40);
  return t || null;
}

/** A format as people know it. A folder of audio files kept as one book is "Audio". */
export const formatLabel = (format: string) => (format === "tbvaudio" ? "Audio" : format.toUpperCase());

/** A search or any filter besides Downloaded is on (filters_on in browse.rs). */
export function filtersOn(q: Pick<LibraryQuery, "search" | "hideRead" | "onlyRead" | "formats" | "tags" | "genres" | "authors" | "narrators" | "languages" | "ratings" | "exclude">): boolean {
  const e = q.exclude;
  return !!q.search?.trim() || !!q.hideRead || !!q.onlyRead ||
    [q.formats, q.tags, q.genres, q.authors, q.narrators, q.languages, q.ratings].some((list) => !!list?.length) ||
    (!!e && [e.formats, e.tags, e.genres, e.authors, e.narrators, e.series, e.languages, e.ratings].some((list) => !!list?.length));
}
