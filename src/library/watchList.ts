// Watching authors and books (embre, 19 November). Each watched author's
// books are looked up online with the series check (same schedule, set in
// Attune › Compendium), and each watched book's release date. News is
// a book newly announced, or one whose release date has come; it shows in
// Sanctum and as a message when a check finds it. Nothing is added to the
// library. The list is kept on this device, like the series news.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { SeriesReview, WatchedBook, WatchProbe } from "../api/types";
import type { MenuEntry } from "../components/Menu";

const LIST_KEY = "tbv.watch.list";
const NEWS_KEY = "tbv.watch.news";
const IGNORED_KEY = "tbv.watch.ignored";
const RECENT_KEY = "tbv.watch.recentDays";
/** When this device last looked every watched author and book up (kept here only). */
export const WATCH_LAST_KEY = "tbv.watch.lastCheck";
export const lastWatchCheck = (): string | null => {
  try {
    return localStorage.getItem(WATCH_LAST_KEY);
  } catch {
    return null;
  }
};
/** How far back a first look reports books already out (embre, 4 December), unless set otherwise. */
export const RECENT_DAYS = 90;
const DAY_MS = 24 * 60 * 60_000;
/** Sent when the list or the news changes. */
export const WATCH_CHANGED = "tbv:watch";
const REST_MS = 3_000;

export interface WatchedAuthor {
  kind: "author";
  name: string;
  addedAt: string;
  /** Books already seen, so only new ones are news. */
  known: string[];
  /** Looked up at least once. */
  primed: boolean;
  /** When the last lookup answered. */
  checkedAt?: string;
  /** The last lookup couldn't reach any source. */
  failed?: boolean;
}

export interface WatchedTitle {
  kind: "book";
  key: string;
  title: string;
  author: string;
  date: string | null;
  coverUrl: string | null;
  link: string | null;
  addedAt: string;
  released: boolean;
  /** Followed for a watched author (or series) until it's out, then let go. */
  auto?: boolean;
  /** Followed for this watched series, not an author. */
  series?: string;
  /** The last lookup couldn't reach any source. */
  failed?: boolean;
  /** When it was last looked up (embre, 4 December: books say so too, like authors and series). */
  checkedAt?: string;
  /**
   * The series it's in and its number there, given when it was watched
   * (embre, 4 December): it's found by that number, so "Book 7" is never
   * taken for book 1 of the same name.
   */
  inSeries?: string;
  number?: number;
  /** The library has it (embre, 4 December): it says so, and gives no news. */
  inLibrary?: boolean;
  /** Said to be out by hand ("It's out"): out, with whatever date a source gives, never the day it was said. */
  markedOut?: boolean;
  /** Its date was taken from a page by hand (Extract metadata, embre 26 December): checks don't change it. */
  datedByHand?: boolean;
}

/** A result taken off for good (embre, 4 December): it never shows again, until shown again from Watching. */
export interface IgnoredBook {
  key: string;
  title: string;
  authors: string[];
  at: string;
}

/** A watched series (embre, 2 December): news when a book of it is announced, and when it's out. */
export interface WatchedSeries {
  kind: "series";
  name: string;
  /** Narrows the lookup; may be empty. */
  author: string;
  addedAt: string;
  /** Books of it already seen (title keys), so only new ones are news. */
  known: string[];
  primed: boolean;
  checkedAt?: string;
  failed?: boolean;
}

export type Watched = WatchedAuthor | WatchedTitle | WatchedSeries;

export interface WatchNews {
  kind: "announced" | "released";
  key: string;
  title: string;
  authors: string[];
  date: string | null;
  coverUrl: string | null;
  link: string | null;
  foundAt: string;
  /** For a book watched by its number in a series: so the library check doesn't take another book of the series for it. */
  inSeries?: string;
  number?: number;
}

/** When a date ("2027-03-04", "2027-03" or "2027") begins. */
export function dateStart(date: string): number {
  const [y, m, d] = date.split("-").map(Number);
  return Date.UTC(y, (m || 1) - 1, d || 1);
}

/** Whether a book is out by `now`. A book with no date isn't. */
export const isOut = (date: string | null, now = Date.now()) => date !== null && dateStart(date) <= now;

const fold = (s: string) => s.trim().toLowerCase();

/**
 * A book's title as one key, the same as TBV's core makes for books found
 * online: no subtitle, punctuation or leading "The/A/An", lower case. So a
 * book watched by hand and the same book found for its author are one.
 */
export function titleKey(title: string): string {
  const main = title.split(/[:([]/)[0] ?? title;
  const words = main.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const skip = words.length > 1 && ["the", "a", "an"].includes(words[0] ?? "") ? 1 : 0;
  return words.slice(skip).join(" ");
}

function news(kind: WatchNews["kind"], b: WatchedBook, at: string): WatchNews {
  return { kind, key: b.key, title: b.title, authors: b.authors, date: b.date, coverUrl: b.coverUrl, link: b.link, foundAt: at };
}

function tracked(b: WatchedBook, author: string, at: string): WatchedTitle {
  return { kind: "book", key: b.key, title: b.title, author, date: b.date, coverUrl: b.coverUrl, link: b.link, addedAt: at, released: false, auto: true };
}

/** Whether a book came out within the last `days` days. */
export const outLately = (date: string | null, days: number, now = Date.now()) => date !== null && isOut(date, now) && dateStart(date) >= now - days * DAY_MS;

/**
 * A watched author against the books found for them now. The first look
 * learns what's there: books still to come are news, and so are books out in
 * the last `recentDays` days (embre, 4 December: 90 unless set otherwise).
 * After that, a book not seen before is news: out already, or announced. Books
 * still to come are followed until they're out.
 */
export function authorUpdate(author: WatchedAuthor, found: WatchedBook[], now = Date.now(), recentDays = RECENT_DAYS) {
  const at = new Date(now).toISOString();
  const known = new Set(author.known);
  const fresh = found.filter((b) => !known.has(b.key));
  const items: WatchNews[] = [];
  const follow: WatchedTitle[] = [];
  for (const b of fresh) {
    const coming = !isOut(b.date, now);
    if (coming) follow.push(tracked(b, author.name, at));
    if (coming) items.push(news("announced", b, at));
    else if (author.primed || outLately(b.date, recentDays, now)) items.push(news("released", b, at));
  }
  return {
    author: { ...author, primed: true, checkedAt: at, failed: false, known: [...author.known, ...fresh.map((b) => b.key)] },
    news: items,
    follow,
  };
}

/**
 * A watched series against its books listed online now, as a watched author
 * is: the first look only learns what's there (books still to come are news),
 * then a book not seen before is news, and books to come are followed.
 */
export function seriesUpdate(series: WatchedSeries, found: WatchedBook[], now = Date.now(), recentDays = RECENT_DAYS) {
  const as: WatchedAuthor = { kind: "author", name: series.author, addedAt: series.addedAt, known: series.known, primed: series.primed };
  const update = authorUpdate(as, found, now, recentDays);
  return {
    series: { ...series, primed: true, checkedAt: update.author.checkedAt, failed: false, known: update.author.known },
    news: update.news,
    follow: update.follow.map((b): WatchedTitle => ({ ...b, series: series.name })),
  };
}

/** A series' list as watched books: each by its title key. */
export function seriesBooks(missing: { title: string; authors: string[]; published?: string | null; coverUrl: string | null; links?: { url: string }[] }[]): WatchedBook[] {
  return missing.flatMap((m) => {
    const key = titleKey(m.title);
    return key ? [{ key, title: m.title, authors: m.authors, date: m.published ?? null, coverUrl: m.coverUrl, link: m.links?.[0]?.url ?? null }] : [];
  });
}

/** A watched book's key: its title's, and its number in its series when it has one. */
export function bookKey(title: string, number?: number | null): string {
  const key = titleKey(title);
  return key && number != null ? `${key} #${number}` : key;
}

/** A typed series number ("7", "2.5"), or undefined when there's none or it isn't a number. */
export function seriesNumber(typed: string | number | null | undefined): number | undefined {
  if (typed === null || typed === undefined) return undefined;
  const n = typeof typed === "number" ? typed : Number(typed.trim().replace(",", "."));
  return typeof typed === "string" && !typed.trim() ? undefined : Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** The book of a series' online list with this number (only one: two with it is no answer). */
export function byNumber(list: { position: number | null; title: string; authors: string[]; published?: string | null; coverUrl: string | null; links?: { url: string }[] }[], number: number) {
  const same = list.filter((m) => m.position === number);
  return same.length === 1 ? seriesBooks(same)[0] ?? null : null;
}

/**
 * Whether a title found online can be book `number` of its series: it names
 * no number at all, or names this one ("Book 7", "#7", "Vol. 7", a closing 7).
 */
export function sameNumber(title: string, number: number): boolean {
  const named = [...title.matchAll(/(?:\b(?:book|volume|vol\.?|part|no\.?)\s*|#)(\d+(?:\.\d+)?)\b|\b(\d+(?:\.\d+)?)\s*(?=$|[:)\]])/gi)].map((m) => Number(m[1] ?? m[2]));
  return named.length === 0 || named.includes(number);
}

/** A watched book against what's known of it now (`found` is null offline or when it can't be found). */
export function bookUpdate(book: WatchedTitle, found: WatchedBook | null, now = Date.now(), failed = false) {
  const at = new Date(now).toISOString();
  const was = book.date;
  const next: WatchedTitle = found
    ? { ...book, date: book.datedByHand ? book.date : found.date ?? book.date, coverUrl: found.coverUrl ?? book.coverUrl, link: found.link ?? book.link, failed: false, checkedAt: at }
    : { ...book, failed, checkedAt: failed ? book.checkedAt : at };
  const items: WatchNews[] = [];
  const asFound: WatchedBook = { key: next.key, title: next.title, authors: [next.author], date: next.date, coverUrl: next.coverUrl, link: next.link };
  const place = next.inSeries && next.number !== undefined ? { inSeries: next.inSeries, number: next.number } : {};
  if (!next.released && isOut(next.date, now)) {
    next.released = true;
    items.push({ ...news("released", asFound, at), ...place });
  } else if (was === null && next.date !== null && !next.released) {
    items.push({ ...news("announced", asFound, at), ...place });
  }
  return { book: next, news: items };
}

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Kept for this session only.
  }
  window.dispatchEvent(new Event(WATCH_CHANGED));
}

/**
 * A date as saved, without sites' stand-ins (embre, 5 December): 2100 or
 * later is a placeholder for "no date yet" (Hardcover's 2200-01-01), and a
 * 1 January date is a guess at the year, so only the year is kept.
 */
export function realDate(date: string | null | undefined): string | null {
  if (!date) return null;
  if (Number(date.slice(0, 4)) >= 2100) return null;
  return /^\d{4}-01-01$/.test(date) ? date.slice(0, 4) : date;
}

const placeholder = (date: string | null | undefined) => !!date && realDate(date) === null;

export const watchList = (): Watched[] =>
  read<Watched[]>(LIST_KEY, []).map((w) => (w.kind === "book" && w.date !== realDate(w.date) ? { ...w, date: realDate(w.date) } : w));
// A placeholder record (Hardcover's "Medieval England", dated 2200) was never a book.
export const watchNews = (): WatchNews[] => read<WatchNews[]>(NEWS_KEY, []).filter((n) => !placeholder(n.date)).map((n) => (n.date !== realDate(n.date) ? { ...n, date: realDate(n.date) } : n));
export const ignoredBooks = (): IgnoredBook[] => read<IgnoredBook[]>(IGNORED_KEY, []);

/** How many days back a first look reports books already out (Attunement › Watching). */
export function recentDays(): number {
  const n = read<number>(RECENT_KEY, RECENT_DAYS);
  return Number.isFinite(n) && n >= 0 ? Math.round(n) : RECENT_DAYS;
}

export function setRecentDays(days: number) {
  if (Number.isFinite(days) && days >= 0) write(RECENT_KEY, Math.min(Math.round(days), 3650));
}

const isIgnored = (key: string, ignored = new Set(ignoredBooks().map((i) => i.key))) => ignored.has(key);

/**
 * Ignores a result (embre, 4 December): off Coming soon now, no longer
 * followed, and never news again. Shown again from Attunement › Watching.
 */
export function ignoreWatchResult(book: { key: string; title: string; authors: string[] }) {
  if (!isIgnored(book.key)) write(IGNORED_KEY, [...ignoredBooks(), { key: book.key, title: book.title, authors: book.authors, at: new Date().toISOString() }]);
  write(NEWS_KEY, watchNews().filter((n) => n.key !== book.key));
  write(LIST_KEY, watchList().filter((w) => !(w.kind === "book" && w.auto && w.key === book.key)));
}

/** Shows an ignored result again: it's news the next time a check finds it new. */
export function unignoreWatchResult(key: string) {
  write(IGNORED_KEY, ignoredBooks().filter((i) => i.key !== key));
  // Forgotten by the authors and series that had seen it, so the next check finds it again.
  write(LIST_KEY, watchList().map((w) => (w.kind !== "book" && w.known.includes(key) ? { ...w, known: w.known.filter((k) => k !== key) } : w)));
}

/** A watched book or a piece of news, as the library is asked about it. */
const probeOf = (b: WatchedTitle | WatchNews): WatchProbe =>
  b.kind === "book"
    ? { title: b.title, authors: b.author ? [b.author] : [], series: b.inSeries ?? b.series ?? null, number: b.number ?? null }
    : { title: b.title, authors: b.authors, series: b.inSeries ?? null, number: b.number ?? null };

/** For each, whether the library has it; all false where the app can't say. */
async function inLibrary(items: (WatchedTitle | WatchNews)[]): Promise<boolean[]> {
  if (!items.length || !api.watchInLibrary) return items.map(() => false);
  try {
    return await api.watchInLibrary(items.map(probeOf));
  } catch {
    return items.map(() => false);
  }
}

/**
 * Checks the watch list against the library (embre, 4 December): news of a
 * book you have comes off Coming soon, a book followed for an author or
 * series you have stops being followed, and a book watched by hand says it's
 * in your library. Run after each check and when books are added or removed.
 */
export async function settleWatchWithLibrary(): Promise<void> {
  const news = watchNews();
  const books = watchList().filter((w): w is WatchedTitle => w.kind === "book");
  const has = await inLibrary([...news, ...books]);
  const ownedNews = new Set(news.filter((_, i) => has[i]).map((n) => n.key));
  const owned = new Map(books.map((b, i) => [b.key, has[news.length + i]]));
  if (ownedNews.size) write(NEWS_KEY, watchNews().filter((n) => !ownedNews.has(n.key)));
  const list = watchList();
  const next = list.flatMap((w): Watched[] => {
    if (w.kind !== "book" || !owned.has(w.key)) return [w];
    const here = owned.get(w.key)!;
    if (w.auto) return here ? [] : [w];
    if (!!w.inLibrary === here) return [w];
    const book: WatchedTitle = { ...w, inLibrary: here };
    if (!here) delete book.inLibrary;
    return [book];
  });
  if (next.length !== list.length || next.some((w, i) => w !== list[i])) write(LIST_KEY, next);
}
/** Watching here: the app's own lookups. */
export const canWatch = () => !!api.watchAuthorBooks && !!api.watchFindBook;

/** What's watched, as quick lookups; read again only when the saved list changes (book menus ask per card). */
let watchedKeys: { raw: string | null; authors: Set<string>; books: Set<string>; series: Set<string> } | null = null;
function watched() {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(LIST_KEY);
  } catch {
    // Unavailable: nothing watched.
  }
  if (watchedKeys?.raw === raw) return watchedKeys;
  const list = watchList();
  watchedKeys = {
    raw,
    authors: new Set(list.flatMap((w) => (w.kind === "author" ? [fold(w.name)] : []))),
    books: new Set(list.flatMap((w) => (w.kind === "book" && !w.auto ? [w.key] : []))),
    series: new Set(list.flatMap((w) => (w.kind === "series" ? [fold(w.name)] : []))),
  };
  return watchedKeys;
}

export const isWatchingAuthor = (name: string) => watched().authors.has(fold(name));

/** Watched by hand: with this number, or by its title alone. */
export const isWatchingBook = (title: string, number?: number | null) => watched().books.has(bookKey(title, number)) || watched().books.has(titleKey(title));

/** The same book: by its key, or (watched by title alone) by its title. */
const sameBook = (w: WatchedTitle, title: string, number?: number | null) => w.key === bookKey(title, number) || (w.key === titleKey(w.title) && titleKey(w.title) === titleKey(title));

const sameSeries = (w: Watched, name: string) => w.kind === "series" && fold(w.name) === fold(name);

export const isWatchingSeries = (name: string) => watched().series.has(fold(name));

export function watchSeries(name: string, author: string) {
  if (!name.trim() || isWatchingSeries(name)) return;
  write(LIST_KEY, [...watchList(), { kind: "series", name: name.trim(), author: author.trim(), addedAt: new Date().toISOString(), known: [], primed: false }]);
  void checkWatched();
}

/** Stops watching a series, and the books followed for it. */
export function unwatchSeries(name: string) {
  write(LIST_KEY, watchList().filter((w) => !sameSeries(w, name) && !(w.kind === "book" && w.auto && w.series && fold(w.series) === fold(name))));
}

/** Stops watching an author, and the books followed for them. */
export function unwatchAuthor(name: string) {
  const item = watchList().find((w) => w.kind === "author" && fold(w.name) === fold(name));
  if (item) unwatch(item);
}

export function watchAuthor(name: string) {
  if (!name.trim() || isWatchingAuthor(name)) return;
  write(LIST_KEY, [...watchList(), { kind: "author", name: name.trim(), addedAt: new Date().toISOString(), known: [], primed: false }]);
  void checkWatched();
}

/** Watches a book: by its title, or by its number in a series when one is given. */
export function watchBook(title: string, author: string, place?: { series?: string | null; number?: number | null }) {
  const series = place?.series?.trim() || undefined;
  const number = series ? place?.number ?? undefined : undefined;
  const key = bookKey(title, number);
  if (!key) return;
  const list = watchList().filter((w) => !(w.kind === "book" && w.auto && (w.key === key || titleKey(w.title) === key)));
  if (list.some((w) => w.kind === "book" && !w.auto && sameBook(w, title, number))) return;
  const book: WatchedTitle = { kind: "book", key, title: title.trim(), author: author.trim(), date: null, coverUrl: null, link: null, addedAt: new Date().toISOString(), released: false };
  if (series) book.inSeries = series;
  if (number !== undefined) book.number = number;
  write(LIST_KEY, [...list, book]);
  void checkWatched();
}

/**
 * Changes what's watched (embre, 4 December). A book with another title,
 * series or number is a new lookup: what was found for the old one goes. An
 * author or series under another name starts again quietly: books already
 * seen stay seen, so only what's new for the new name is news. Says why it
 * can't, in words, or null when it's done.
 */
export function editWatched(item: Watched, to: { name?: string; title?: string; author?: string; series?: string; number?: number | null }): string | null {
  const list = watchList();
  const now = new Date().toISOString();
  if (item.kind === "book") {
    const title = (to.title ?? item.title).trim();
    const author = (to.author ?? item.author).trim();
    const series = (to.series ?? item.inSeries ?? "").trim() || undefined;
    const number = series ? (to.number === undefined ? item.number : to.number ?? undefined) : undefined;
    const key = bookKey(title, number);
    if (!key) return "Type the book's title.";
    if (list.some((w) => w.kind === "book" && !w.auto && w.key !== item.key && w.key === key)) return "That book is watched already.";
    const lookup = key !== item.key || fold(author) !== fold(item.author) || fold(series ?? "") !== fold(item.inSeries ?? "");
    const next: WatchedTitle = { ...item, key, title, author, inSeries: series, number };
    if (!series) delete next.inSeries;
    if (number === undefined) delete next.number;
    if (lookup) Object.assign(next, { date: null, coverUrl: null, link: null, released: false, failed: false, checkedAt: undefined, datedByHand: undefined });
    write(LIST_KEY, list.map((w) => (w.kind === "book" && w.key === item.key ? next : w)));
    if (lookup) void checkWatched();
    return null;
  }
  const name = (to.name ?? item.name).trim();
  if (!name) return item.kind === "author" ? "Type the author's name." : "Type the series' name.";
  if (item.kind === "author") {
    if (fold(name) !== fold(item.name) && isWatchingAuthor(name)) return "That author is watched already.";
    const renamed = fold(name) !== fold(item.name);
    write(LIST_KEY, list.flatMap((w): Watched[] => {
      if (w.kind === "author" && fold(w.name) === fold(item.name)) return [{ ...w, name, ...(renamed ? { primed: false, checkedAt: undefined, failed: false } : {}) }];
      // Books followed for the old name were found for it, not the new one.
      if (renamed && w.kind === "book" && w.auto && !w.series && fold(w.author) === fold(item.name)) return [];
      return [w];
    }));
    if (renamed) void checkWatched();
    return null;
  }
  const author = (to.author ?? item.author).trim();
  if (fold(name) !== fold(item.name) && isWatchingSeries(name)) return "That series is watched already.";
  const changed = fold(name) !== fold(item.name) || fold(author) !== fold(item.author);
  write(LIST_KEY, list.flatMap((w): Watched[] => {
    if (sameSeries(w, item.name)) return [{ ...item, name, author, ...(changed ? { primed: false, checkedAt: undefined, failed: false } : {}), addedAt: item.addedAt || now }];
    if (changed && w.kind === "book" && w.auto && w.series && fold(w.series) === fold(item.name)) return [];
    return [w];
  }));
  if (changed) void checkWatched();
  return null;
}

/**
 * "It's out", said by hand (embre, 3 December: a Kindle book out for two days
 * that no source dated yet). It counts as released, but saying so gives no
 * date (embre, 26 December: Bond to Ascend, out for months, read "Out
 * December 26"): a date found already stays if it's past, and a later check
 * fills one in when a source has it.
 */
export function markOut(book: WatchedTitle, now = Date.now()) {
  write(LIST_KEY, watchList().map((w) => {
    if (w.kind !== "book" || w.key !== book.key) return w;
    return { ...w, released: true, markedOut: true, date: w.date && isOut(w.date, now) ? w.date : null, failed: false };
  }));
}

/**
 * Extract metadata on a watched book's tab (embre, 26 December): the release
 * date (as checked and changed by the person) and the page it came from. A
 * date given this way stays, whatever a later check finds; a past one makes
 * the book out, with news as a check would give. A book that isn't watched
 * any more: false.
 */
export async function fillWatched(key: string, from: { date: string | null; link: string | null }, now = Date.now()): Promise<boolean> {
  const current = watchList().find((w): w is WatchedTitle => w.kind === "book" && w.key === key);
  if (!current) return false;
  const date = realDate(from.date?.trim() || null);
  // As a check would take it, with what the page gave as the source's answer.
  // A date still to come, given by hand, makes it not out yet: a source's wrong date or "It's out" said earlier gives way.
  const base: WatchedTitle = { ...current, datedByHand: false };
  if (date !== null && !isOut(date, now)) {
    base.released = false;
    delete base.markedOut;
  }
  const update = bookUpdate(base, { key, title: current.title, authors: [current.author], date, coverUrl: null, link: from.link ?? current.link }, now);
  const next: WatchedTitle = { ...update.book };
  if (date !== null) next.datedByHand = true;
  else delete next.datedByHand;
  write(LIST_KEY, watchList().flatMap((w) => {
    if (w.kind !== "book" || w.key !== key) return [w];
    return next.auto && next.released ? [] : [next];
  }));
  if (!next.inLibrary) await addNews(update.news);
  return true;
}

/** Set once books marked out before 26 December have had their made-up date taken off. */
const MARKED_REPAIR_KEY = "tbv.watch.markedRepair";

/**
 * "It's out" used to save the day it was said as the release date. Such a
 * date can't be told from a real one by looking, so each book watched by
 * hand that's out with a full date on or after the day it was watched loses
 * that date, once, and a check runs: a source that has the real date gives it
 * back at once (a book out before it was watched keeps its date untouched).
 */
export function repairMarkedDates(): boolean {
  try {
    if (localStorage.getItem(MARKED_REPAIR_KEY)) return false;
    localStorage.setItem(MARKED_REPAIR_KEY, "0.251.62");
  } catch {
    return false;
  }
  const list = watchList();
  let changed = false;
  const next = list.map((w) => {
    if (w.kind !== "book" || w.auto || !w.released || !w.date || !/^\d{4}-\d{2}-\d{2}$/.test(w.date)) return w;
    if (w.date < w.addedAt.slice(0, 10)) return w;
    changed = true;
    return { ...w, date: null, markedOut: true };
  });
  if (!changed) return false;
  write(LIST_KEY, next);
  if (canWatch()) void checkWatched();
  return true;
}

/** Stops watching a book watched by hand: with this number, or by its title alone. */
export function unwatchBook(title: string, number?: number | null) {
  write(LIST_KEY, watchList().filter((w) => !(w.kind === "book" && !w.auto && sameBook(w, title, number))));
}

/** Stops watching one. An author takes the books followed for them along. */
export function unwatch(item: Watched) {
  write(LIST_KEY, watchList().filter((w) => {
    if (item.kind === "series") return !sameSeries(w, item.name) && !(w.kind === "book" && w.auto && w.series && fold(w.series) === fold(item.name));
    if (item.kind === "author") {
      if (w.kind === "author") return fold(w.name) !== fold(item.name);
      if (w.kind === "series") return true;
      return !(w.auto && !w.series && fold(w.author) === fold(item.name));
    }
    return !(w.kind === "book" && w.key === item.key);
  }));
}

export function clearWatchNews(key?: string | string[]) {
  const keys = key === undefined ? null : new Set(Array.isArray(key) ? key : [key]);
  write(NEWS_KEY, keys === null ? [] : watchNews().filter((n) => !keys.has(n.key)));
}

/** Puts cleared news back (the toast's Undo): what's there now stays, the rest returns. */
export function restoreWatchNews(news: WatchNews[]) {
  const now = watchNews();
  const have = new Set(now.map((n) => n.key));
  write(NEWS_KEY, [...now, ...news.filter((n) => !have.has(n.key))]);
}

let running: Promise<number> | null = null;
/** Something was added while a check ran: it goes round again for it. */
let again = false;

/** Looks every watched author and book up, one at a time. Says how much news it found. */
export function checkWatched(): Promise<number> {
  if (!canWatch()) return Promise.resolve(0);
  if (running) {
    again = true;
    return running;
  }
  running = (async () => {
    let found = 0;
    // Waits a turn first, so `running` is set before the end clears it
    // (an empty list would otherwise finish at once and never be cleared).
    await Promise.resolve();
    try {
      const rest = () => new Promise((r) => setTimeout(r, REST_MS));
      do {
        again = false;
        // What each author's lookup just said about their books, so books
        // followed for them pick up a newly set or moved release date.
        const latest = new Map<string, WatchedBook>();
        const failedAuthors = new Set<string>();
        const failedSeries = new Set<string>();
        // Series lists asked for books watched by number, once each per check.
        const seriesLists = new Map<string, Promise<SeriesReview["missing"]>>();
        const listOf = (series: string, author: string) => {
          const at = `${fold(series)}\u0000${fold(author)}`;
          let list = seriesLists.get(at);
          if (!list) {
            list = api.findSeriesBooks(series, author).then((r) => r.missing.filter((m) => !m.removed));
            seriesLists.set(at, list);
          }
          return list;
        };
        for (const item of watchList()) {
          try {
            if (item.kind === "series") {
              let books: WatchedBook[];
              try {
                const review = await api.findSeriesBooks(item.name, item.author);
                books = seriesBooks(review.missing.filter((m) => !m.removed));
              } catch {
                failedSeries.add(fold(item.name));
                write(LIST_KEY, watchList().map((w) => (sameSeries(w, item.name) ? { ...w, failed: true } : w)));
                continue;
              }
              for (const b of books) latest.set(b.key, b);
              if (!isWatchingSeries(item.name)) continue;
              const update = seriesUpdate(item, books, Date.now(), recentDays());
              const list = watchList();
              const watched = list.filter((w): w is WatchedTitle => w.kind === "book");
              const keys = new Set(watched.flatMap((w) => [w.key, titleKey(w.title)]));
              const byHand = new Set(watched.filter((w) => !w.auto).flatMap((w) => [w.key, titleKey(w.title)]));
              write(LIST_KEY, [
                ...list.map((w) => (sameSeries(w, item.name) ? update.series : w)),
                ...update.follow.filter((b) => !keys.has(b.key) && !isIgnored(b.key)),
              ]);
              found += await addNews(update.news.filter((n) => !byHand.has(n.key)));
              await rest();
            } else if (item.kind === "author") {
              let books: WatchedBook[];
              try {
                books = await api.watchAuthorBooks!(item.name);
              } catch {
                // No source could be asked: said as "Couldn't check", and its books keep what they had.
                failedAuthors.add(fold(item.name));
                write(LIST_KEY, watchList().map((w) => (w.kind === "author" && fold(w.name) === fold(item.name) ? { ...w, failed: true } : w)));
                continue;
              }
              for (const b of books) latest.set(b.key, b);
              // Stopped watching while the lookup ran: nothing of it is kept.
              if (!isWatchingAuthor(item.name)) continue;
              const update = authorUpdate(item, books, Date.now(), recentDays());
              const list = watchList();
              // Books already watched (by hand, or for another author) are
              // one watch, with one set of news, however their titles are written.
              const watched = list.filter((w): w is WatchedTitle => w.kind === "book");
              const keys = new Set(watched.flatMap((w) => [w.key, titleKey(w.title)]));
              const byHand = new Set(watched.filter((w) => !w.auto).flatMap((w) => [w.key, titleKey(w.title)]));
              write(LIST_KEY, [
                ...list.map((w) => (w.kind === "author" && fold(w.name) === fold(item.name) ? update.author : w)),
                ...update.follow.filter((b) => !keys.has(b.key) && !isIgnored(b.key)),
              ]);
              found += await addNews(update.news.filter((n) => !byHand.has(n.key)));
              await rest();
            } else {
              // Followed for an author: their lookup just above says what's new, so no lookup of its own.
              let failed = item.auto ? (item.series ? failedSeries.has(fold(item.series)) : failedAuthors.has(fold(item.author))) : false;
              let online: WatchedBook | null;
              if (item.auto) online = latest.get(item.key) ?? null;
              else {
                // Watched by its number in a series: that book of the series' list, then by its title if the list hasn't it.
                const numbered =
                  item.inSeries && item.number !== undefined
                    ? await listOf(item.inSeries, item.author).then(
                        (list) => byNumber(list, item.number!),
                        () => null,
                      )
                    : null;
                online =
                  numbered ??
                  (await api.watchFindBook!(item.title, item.author).catch(() => {
                    failed = true;
                    return null;
                  }));
                // Found by title alone, a numbered book must say the same number, or it's another book of the series.
                if (!numbered && online && item.number !== undefined && !sameNumber(online.title, item.number)) online = null;
              }
              // Stopped watching (it, or its author) while it was looked up: nothing of it is kept.
              const current = watchList().find((w): w is WatchedTitle => w.kind === "book" && w.key === item.key);
              if (!current) continue;
              // Edited while it was looked up: the answer was for what it said before, so it waits for the next check.
              if (!item.auto && (current.title !== item.title || current.author !== item.author || current.inSeries !== item.inSeries || current.number !== item.number)) continue;
              // As it is now, not as it was when the check began: "It's out" said meanwhile stays said.
              const update = bookUpdate(current, online, Date.now(), failed);
              write(LIST_KEY, watchList().flatMap((w) => {
                if (w.kind !== "book" || w.key !== item.key) return [w];
                return update.book.auto && update.book.released ? [] : [update.book];
              }));
              // A book watched by hand that the library has gives no news.
              found += update.book.inLibrary ? 0 : await addNews(update.news);
              if (!item.auto) await rest();
            }
          } catch {
            // One that can't be looked up doesn't stop the rest.
          }
        }
      } while (again);
      await settleWatchWithLibrary();
      try {
        localStorage.setItem(WATCH_LAST_KEY, new Date().toISOString());
      } catch {
        // Looked at again at the next schedule.
      }
    } finally {
      running = null;
      window.dispatchEvent(new Event(WATCH_CHANGED));
    }
    return found;
  })();
  return running;
}

/** Sent with the news a check just found, for its message. */
export const WATCH_NEWS = "tbv:watch-news";

/** News, less what's ignored and what the library has, added to Coming soon with a message. */
async function addNews(found: WatchNews[]): Promise<number> {
  const ignored = new Set(ignoredBooks().map((i) => i.key));
  const fresh = found.filter((n) => !isIgnored(n.key, ignored));
  const has = await inLibrary(fresh);
  const items = fresh.filter((_, i) => !has[i]);
  if (!items.length) return 0;
  const keep = watchNews().filter((n) => !items.some((i) => i.key === n.key));
  write(NEWS_KEY, [...keep, ...items]);
  window.dispatchEvent(new CustomEvent<WatchNews[]>(WATCH_NEWS, { detail: items }));
  return items.length;
}

/** The message for news just found: one book by name, or how many. */
export function alertText(items: WatchNews[]): string {
  if (items.length === 1) {
    const n = items[0];
    return n.kind === "released" ? `“${n.title}” is out now.` : `“${n.title}” is announced: ${whenLine(n).replace(/^Coming /, "coming ")}.`;
  }
  return `${items.length} new from authors, series and books you watch. See them in Sanctum.`;
}

/** Shows a message whenever a check finds news (App). */
export function useWatchAlerts(show: (text: string) => void) {
  useEffect(() => {
    const heard = (e: Event) => show(alertText((e as CustomEvent<WatchNews[]>).detail));
    window.addEventListener(WATCH_NEWS, heard);
    return () => window.removeEventListener(WATCH_NEWS, heard);
  }, [show]);
}

/** The watch list and its news, kept up to date. */
export function useWatch() {
  const now = () => ({ list: watchList(), news: watchNews(), ignored: ignoredBooks(), recentDays: recentDays() });
  const [state, setState] = useState(now);
  useEffect(() => {
    const changed = () => setState(now());
    window.addEventListener(WATCH_CHANGED, changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener(WATCH_CHANGED, changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  return state;
}

/** A date as words: "25 November 2026", "March 2027" or "2027". */
export function dateWords(date: string): string {
  const parts = date.split("-");
  const opts: Intl.DateTimeFormatOptions =
    parts.length === 3 ? { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
      : parts.length === 2 ? { month: "long", year: "numeric", timeZone: "UTC" } : { year: "numeric", timeZone: "UTC" };
  return new Date(dateStart(date)).toLocaleDateString(undefined, opts);
}

/**
 * A watched book's state in a few words (embre, 2 December): "Out 25 November 2026",
 * "Coming 4 March 2027", "No date found" (nothing online gives one) or
 * "Couldn't check" (no source could be asked).
 */
export function watchStatus(b: WatchedTitle, now = Date.now()): string {
  if (b.inLibrary) return "In your library";
  if (b.released || isOut(b.date, now)) return b.date ? `Out ${dateWords(b.date)}` : b.markedOut ? "Out, no date found" : "Out now";
  if (b.date) return `Coming ${dateWords(b.date)}`;
  return b.failed ? "Couldn't check" : "No date found";
}

/** "Out now", "Coming 4 March 2027", "Coming March 2027" or "Coming 2027". */
export function whenLine(n: Pick<WatchNews, "kind" | "date">): string {
  if (n.kind === "released") return "Out now";
  // No date online: the same words as everywhere else (embre, 5 December).
  if (!n.date) return "No date found";
  const parts = n.date.split("-");
  const when = new Date(dateStart(n.date));
  const opts: Intl.DateTimeFormatOptions =
    parts.length === 3 ? { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }
      : parts.length === 2 ? { month: "long", year: "numeric", timeZone: "UTC" } : { year: "numeric", timeZone: "UTC" };
  return `Coming ${when.toLocaleDateString(undefined, opts)}`;
}

/**
 * The Watch item of a book's menus (embre, 2 December): the book, its
 * author(s) and its series, each watched or let go from here. Null where
 * watching isn't offered.
 */
export function watchMenu(book: { title: string; authors: string[]; series?: string | null; seriesIndex?: number | null }): MenuEntry | null {
  if (!canWatch()) return null;
  const author = book.authors[0] ?? "";
  // In a series with a number: watched by that number (embre, 4 December).
  const number = book.series?.trim() ? book.seriesIndex ?? null : null;
  const items: MenuEntry[] = [
    isWatchingBook(book.title, number)
      ? { label: "Stop watching book", icon: "bell", onSelect: () => unwatchBook(book.title, number) }
      : { label: "Watch book", icon: "bell", hint: "News when it's announced and when it's out", onSelect: () => watchBook(book.title, author, { series: book.series, number }) },
    ...authorWatchItems(book.authors),
  ];
  const series = book.series?.trim();
  if (series) items.push(seriesWatchItem(series, author));
  return { label: "Watch", icon: "bell", submenu: items };
}

/** Watch or stop watching each of up to three authors. */
function authorWatchItems(authors: string[]): MenuEntry[] {
  return authors.slice(0, 3).map((name): MenuEntry =>
    isWatchingAuthor(name)
      ? { label: authors.length > 1 ? `Stop watching ${name}` : "Stop watching author", icon: "person", onSelect: () => unwatchAuthor(name) }
      : { label: authors.length > 1 ? `Watch ${name}` : "Watch author", icon: "person", hint: authors.length > 1 ? undefined : name, onSelect: () => watchAuthor(name) });
}

function seriesWatchItem(series: string, author: string): MenuEntry {
  return isWatchingSeries(series)
    ? { label: "Stop watching series", icon: "layers", hint: series, onSelect: () => unwatchSeries(series) }
    : { label: "Watch series", icon: "layers", hint: series, onSelect: () => watchSeries(series, author) };
}

/**
 * The Watch item of a series' menu (embre, 30 December): the series first, then its
 * author(s), as in a book's Watch. Null where watching isn't offered.
 */
export function seriesWatchMenu(series: string, authors: string[]): MenuEntry | null {
  if (!canWatch() || !series.trim()) return null;
  const items: MenuEntry[] = [
    seriesWatchItem(series.trim(), authors[0] ?? ""),
    ...authorWatchItems(authors),
  ];
  return { label: "Watch", icon: "bell", submenu: items };
}
