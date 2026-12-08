// The series check (embre, 17 November): every series in the library is
// looked up online on a schedule (Attune › Compendium; once a month
// unless changed), quietly, one series at a time with a rest between, so it
// never gets in the way. Books found that weren't on a series' list before
// are kept here as "New in your series", for Sanctum and the series page.
// Nothing is added to the library: the person decides.
//
// A book stays on the list until it's in the library or the person ignores it
// (embre, 2 December); ignoring only takes it off New in your series. The list
// syncs with the other kept lists (keptStore.ts).

import { useEffect, useState } from "react";
import { api, isApp, isHome, isWeb } from "../api";
import type { MissingBook, SeriesReview, SourceLink } from "../api/types";
import type { AppSettings } from "../settings/appSettings";
import { checkWatched } from "./watchList";
import { savedOnlineCover } from "../lib/onlineCover";

const LAST_KEY = "tbv.series.lastCheck";
const NEWS_KEY = "tbv.series.news";
const ART_KEY = "tbv.series.recoveredArt";
/** Sent when the news or the last check changes. */
export const SERIES_NEWS = "tbv:series-news";
/** A rest between series, so a large library's check never crowds other work. */
const REST_MS = 3_000;
/** How long after opening before a due check starts, and how often it's looked at after. */
const FIRST_LOOK_MS = 90_000;
const LOOK_EVERY_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

/** A book found by the check that wasn't on its series' list before. */
export interface SeriesNews {
  series: string;
  key: string;
  title: string;
  position: number | null;
  authors: string[];
  coverUrl: string | null;
  foundAt: string;
  /** The pages the book was found on (0.195; older finds have none until looked up again). */
  links?: SourceLink[];
  /** Kept off New in your series by the person, though still missing from its series. */
  ignored?: boolean;
}

/** Tells one series' book apart from the rest. */
export const newsId = (n: Pick<SeriesNews, "series" | "key">) => `${n.series}|${n.key}`;

/** The series check can run here: the app, not the web or home versions. */
export const canCheckSeries = (isApp || api.kind === "preview") && !isWeb && !isHome;

/** Days between checks, or null for never. */
export function checkEveryDays(s: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">): number | null {
  switch (s.seriesCheck) {
    case "never":
      return null;
    case "day":
      return 1;
    case "week":
      return 7;
    case "month":
      return 30;
    case "year":
      return 365;
    case "custom":
      return Math.max(1, s.seriesCheckDays);
  }
}

/** Whether a check is due: never run, or the days have passed since the last. */
export function checkDue(s: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">, last: string | null, now = Date.now()): boolean {
  const days = checkEveryDays(s);
  if (days === null) return false;
  const at = last ? Date.parse(last) : NaN;
  return Number.isNaN(at) || now - at >= days * DAY_MS;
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
  window.dispatchEvent(new Event(SERIES_NEWS));
}

export const lastSeriesCheck = (): string | null => read<string | null>(LAST_KEY, null);
export const seriesNews = (): SeriesNews[] => read<SeriesNews[]>(NEWS_KEY, []);

/** Takes books off the news for good: those now in the library. */
export function dropSeriesNews(ids: Iterable<string>) {
  const gone = new Set(ids);
  const news = seriesNews();
  const left = news.filter((n) => !gone.has(newsId(n)));
  if (left.length !== news.length) write(NEWS_KEY, left);
}

/** Ignores books (off New in your series, still missing from their series), or stops ignoring them. */
export function ignoreSeriesNews(ids: Iterable<string>, ignored: boolean) {
  const these = new Set(ids);
  write(
    NEWS_KEY,
    seriesNews().map((n) => {
      if (!these.has(newsId(n))) return n;
      const { ignored: _was, ...rest } = n;
      return ignored ? { ...rest, ignored: true } : rest;
    }),
  );
}

/**
 * The news as it stands against each series' list: books now in the library
 * (or taken out of the series) are gone, and each book gets its pages from
 * the list when it has none of its own.
 */
export function newsAgainst(news: SeriesNews[], reviews: Map<string, SeriesReview>): { kept: SeriesNews[]; gone: string[] } {
  const kept: SeriesNews[] = [];
  const gone: string[] = [];
  for (const n of news) {
    const review = reviews.get(n.series);
    // A series not looked up here yet says nothing about its books.
    if (!review || review.checkedAt === null) {
      kept.push(n);
      continue;
    }
    const missing = review.missing.find((m) => m.key === n.key);
    if (!missing || missing.removed) {
      gone.push(newsId(n));
      continue;
    }
    kept.push(n.links?.length || !missing.links?.length ? n : { ...n, links: missing.links });
  }
  return { kept, gone };
}

/** The books on a series' list now that weren't on it before. */
export function newlyListed(before: MissingBook[], after: MissingBook[]): MissingBook[] {
  const known = new Set(before.map((m) => m.key));
  return after.filter((m) => !m.hidden && !m.removed && !known.has(m.key));
}

const RECHECK_KEY = "tbv.series.recheck";
const RECHECK = "0.239";

let running: Promise<void> | null = null;
/** How far the running check is, for Attune. */
let progress: { done: number; total: number } | null = null;
export const seriesCheckProgress = () => progress;

/**
 * Looks every series up online, one at a time (or only the series named). A
 * check already running is joined, not started again.
 */
export function checkAllSeries(only?: string[]): Promise<void> {
  running ??= (async () => {
    try {
      const all = (await api.getCollectionsOverview()).series;
      const series = only ? all.filter((s) => only.includes(s.name)) : all;
      progress = { done: 0, total: series.length };
      write(NEWS_KEY, seriesNews());
      // Only a run that reached at least one series counts as a check: offline, it's tried again later.
      let reached = series.length === 0;
      for (const s of series) {
        try {
          const before = await api.seriesReview(s.name);
          const after = await api.findSeriesBooks(s.name, s.authors[0] ?? "");
          reached = true;
          const found = newlyListed(before.missing, after.missing);
          // What this series' list says now: books since added to the library go, and older finds get their pages.
          const theirs = seriesNews().filter((n) => n.series === s.name);
          const { kept, gone } = newsAgainst(theirs, new Map([[s.name, after]]));
          const changed = gone.length > 0 || kept.some((n) => !theirs.includes(n));
          if (found.length || changed) {
            const others = seriesNews().filter((n) => n.series !== s.name);
            const now = new Date().toISOString();
            const was = new Map(kept.map((n) => [n.key, n]));
            const fresh = found.map((f): SeriesNews => ({
              series: s.name,
              key: f.key,
              title: f.title,
              position: f.position,
              authors: f.authors,
              coverUrl: f.coverUrl,
              foundAt: now,
              ...(f.links?.length ? { links: f.links } : {}),
              // Found again after it had left the list: still ignored if it was.
              ...(was.get(f.key)?.ignored ? { ignored: true } : {}),
            }));
            write(NEWS_KEY, [...others, ...kept.filter((n) => !found.some((f) => f.key === n.key)), ...fresh]);
          }
        } catch {
          // One series that can't be found online doesn't stop the rest.
        }
        progress = { done: progress.done + 1, total: progress.total };
        window.dispatchEvent(new Event(SERIES_NEWS));
        await new Promise((r) => setTimeout(r, REST_MS));
      }
      if (only) return;
      // Watched authors and books are looked up on the same schedule.
      await checkWatched().catch(() => 0);
      if (reached) write(LAST_KEY, new Date().toISOString());
    } finally {
      progress = null;
      running = null;
      window.dispatchEvent(new Event(SERIES_NEWS));
    }
  })();
  return running;
}

/** Runs the check in the background when it's due (App). */
export function useSeriesSchedule(settings: Pick<AppSettings, "seriesCheck" | "seriesCheckDays">) {
  const { seriesCheck, seriesCheckDays } = settings;
  useEffect(() => {
    if (!canCheckSeries || seriesCheck === "never") return;
    const look = () => {
      if (!running && navigator.onLine !== false && checkDue({ seriesCheck, seriesCheckDays }, lastSeriesCheck())) void checkAllSeries();
    };
    const first = window.setTimeout(() => {
      // Once after 0.239: the series with news are looked up again, so books a
      // list held before games and guides were left out (Perfect Dark Zero,
      // embre 4 December) come off Missing from your library now, not a month on.
      const names = [...new Set(seriesNews().map((n) => n.series))];
      if (!running && navigator.onLine !== false && localStorage.getItem(RECHECK_KEY) !== RECHECK && names.length) {
        localStorage.setItem(RECHECK_KEY, RECHECK);
        void checkAllSeries(names).then(look);
      } else look();
    }, FIRST_LOOK_MS);
    const every = window.setInterval(look, LOOK_EVERY_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(every);
    };
  }, [seriesCheck, seriesCheckDays]);
}

/**
 * New in your series as it should be shown: each series' list looked at, so
 * books now in the library are taken off (for good) and older finds get
 * their pages. `shown` leaves out ignored books; `ignored` is only those.
 */
export function useLiveSeriesNews(_refreshKey = 0) {
  // Opening a page only shows the saved list (embre, 2 December): books come
  // off it when they're added to the library (settleSeriesNews), never here.
  const { news } = useSeriesNews();
  const newest = [...news].sort((a, b) => b.foundAt.localeCompare(a.foundAt));
  return { shown: newest.filter((n) => !n.ignored), ignored: newest.filter((n) => n.ignored), all: newest };
}

type RecoveredArt = Record<string, SeriesNews[]>;

/** Artwork remains available after its listing is no longer missing. */
export function recoveredSeriesArt(bookId: string): SeriesNews[] {
  return read<RecoveredArt>(ART_KEY, {})[bookId] ?? [];
}

function keepSeriesArt(bookId: string, items: SeriesNews[]) {
  const existing = read<RecoveredArt>(ART_KEY, {});
  const withCovers = items.map((item) => ({ ...item, coverUrl: item.coverUrl ?? savedOnlineCover(item.title, item.authors) }));
  const joined = new Map((existing[bookId] ?? []).map((item) => [newsId(item), item]));
  for (const item of withCovers) {
    const before = joined.get(newsId(item));
    joined.set(newsId(item), { ...item, coverUrl: item.coverUrl ?? before?.coverUrl ?? null, links: item.links ?? before?.links });
  }
  write(ART_KEY, { ...existing, [bookId]: [...joined.values()] });
}

/** The person explicitly identified the copy. This does not merge records. */
export function recordConfirmedSeriesNews(bookId: string, listing: SeriesNews) {
  keepSeriesArt(bookId, [listing]);
  dropSeriesNews([newsId(listing)]);
}

/**
 * A single successful import commit changes only cached listings it can own.
 * Keep the original snapshot so simultaneous finishes cannot lose the artwork.
 */
export async function settleImportedSeriesNews(bookId: string): Promise<boolean> {
  const candidates = seriesNews();
  if (!candidates.length || !api.matchImportedSeriesListings) return false;
  try {
    const identities = candidates.map(({ series, key, title, authors, position }) => ({ series, key, title, authors, position }));
    const matched = (await api.matchImportedSeriesListings(bookId, identities)).flatMap((at) => candidates[at] ? [candidates[at]] : []);
    if (!matched.length) return false;
    keepSeriesArt(bookId, matched);
    dropSeriesNews(matched.map(newsId));
    return true;
  } catch {
    return false;
  }
}

let settling: Promise<void> | null = null;
/**
 * After books are added (an import finishing): takes the ones now in the
 * library off New in your series. Only the series on the list are looked at,
 * each reading just its own books (embre, 2 December: 0.195 read the whole
 * library once per series every time Sanctum or Compendium opened).
 */
export function settleSeriesNews(): Promise<void> {
  if (settling) return settling;
  settling = (async () => {
    const names = [...new Set(seriesNews().map((n) => n.series))];
    if (!names.length || !api.seriesNewsReview) return;
    const reviews = await api.seriesNewsReview(names);
    const byName = new Map(names.map((name, i) => [name, reviews[i]] as const).filter((e): e is readonly [string, SeriesReview] => !!e[1]));
    const now = seriesNews();
    const { kept, gone } = newsAgainst(now, byName);
    const links = new Map(kept.filter((n) => n.links?.length).map((n) => [newsId(n), n.links]));
    const goneIds = new Set(gone);
    const left = now.filter((n) => !goneIds.has(newsId(n)));
    const next = left.map((n) => (n.links?.length || !links.get(newsId(n)) ? n : { ...n, links: links.get(newsId(n)) }));
    if (gone.length || next.some((n, i) => n !== left[i])) write(NEWS_KEY, next);
  })()
    .catch(() => undefined)
    .finally(() => {
      settling = null;
    });
  return settling;
}

/** The news, the last check and how far a running one is, kept up to date. */
export function useSeriesNews() {
  const [state, setState] = useState(() => ({ news: seriesNews(), last: lastSeriesCheck(), progress: seriesCheckProgress() }));
  useEffect(() => {
    const changed = () => setState({ news: seriesNews(), last: lastSeriesCheck(), progress: seriesCheckProgress() });
    window.addEventListener(SERIES_NEWS, changed);
    window.addEventListener("storage", changed);
    return () => {
      window.removeEventListener(SERIES_NEWS, changed);
      window.removeEventListener("storage", changed);
    };
  }, []);
  return state;
}
