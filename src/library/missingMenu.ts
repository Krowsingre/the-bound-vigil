// The right-click menu of a book missing from a series (embre, 2 December):
// on the series page and in New in your series.

import { api } from "../api";
import type { SeriesReview, SourceLink } from "../api/types";
import type { MenuEntry } from "../components/Menu";
import type { ShowToast } from "../components/Toast";
import { openInNexus } from "../browse/discoverQueue";
import { canSearch, readProviders, searchAddress, searchSite } from "../lib/providers";
import { authorLine } from "../lib/format";
import { ignoreSeriesNews, newsId, type SeriesNews } from "./seriesCheck";
import { watchMenu } from "./watchList";
import { listingCover, type ExistingBookAction } from "./ExistingSeriesBook";

interface Missing {
  title: string;
  authors: string[];
  links?: SourceLink[];
  /** Its number in the series, when the list gives one. */
  position?: number | null;
}

/** "Title, Author", as copied and searched for. */
export const titleAndAuthor = (book: Missing) => {
  const by = authorLine(book.authors);
  return by ? `${book.title} ${by}` : book.title;
};

/**
 * "Search on <site>" with the search picked in Attunement › Nexus › Metadata /
 * services providers, for any book TBV
 * knows only by title and author: missing from a series, watched, suggested (embre,
 * 3 December: the same everywhere). Null until a search is set.
 */
export function searchItem(book: { title: string; authors: string[] }): MenuEntry | null {
  const { picked } = readProviders();
  const site = picked && canSearch(picked) ? searchSite(picked) : null;
  return site ? { label: `Search on ${site}`, icon: "search", onSelect: () => openInNexus(searchAddress(titleAndAuthor(book), picked)) } : null;
}

/** Opens a missing book's first source page in Nexus; false when it has none. */
export function openSource(book: Missing): boolean {
  const first = book.links?.[0];
  if (!first) return false;
  openInNexus(first.url);
  return true;
}

/** A book can turn up twice on one site (another edition); the menu names each site once, first found. */
const onePerSite = (links: SourceLink[] = []) => links.filter((link, i) => links.findIndex((l) => l.site === link.site) === i);

export function missingMenu(
  book: Missing,
  toast: ShowToast,
  extra: {
    news?: SeriesNews | null;
    series?: string;
    onOpenSeries?: () => void;
    onAddFromArchive?: () => void;
    onExisting?: (action: ExistingBookAction) => void;
    /** Its place on the series' list, where the list is shown: Mark as finished, Hide and Not in this series act on it there. */
    listed?: { key: string; read?: boolean; hidden?: boolean; source?: string; run: (work: () => Promise<SeriesReview>) => void };
  } = {},
): MenuEntry[] {
  const { news, onOpenSeries, onAddFromArchive, listed } = extra;
  extra = { ...extra, series: extra.series ?? news?.series };
  const items: MenuEntry[] = [
    {
      label: "Copy title and author",
      icon: "copy",
      onSelect: () =>
        void navigator.clipboard.writeText(titleAndAuthor(book)).then(
          () => toast("Copied the title and author."),
          () => toast("Couldn't copy the title and author."),
        ),
    },
    ...onePerSite(book.links).map((link): MenuEntry => ({ label: `Open on ${link.site}`, icon: "globe", onSelect: () => openInNexus(link.url) })),
  ];
  // The site set in Attunement › Nexus; nothing built in, so no item until one is set (embre, 3 December).
  const search = searchItem(book);
  if (search) items.splice(1, 0, search);
  const watch = watchMenu({ title: book.title, authors: book.authors, series: extra.series, seriesIndex: book.position });
  if (watch) items.push(watch);
  // Everywhere a missing book shows: on the series page too (embre, 18 December).
  if (extra.onExisting) {
    const open = extra.onExisting;
    items.push("divider", { label: "Already in my Archive…", icon: "bookClosed", onSelect: () => open("match") });
    if (news && api.addOnlineBookCover && listingCover(news)) items.push({ label: "Save cover to existing book…", icon: "copy", onSelect: () => open("cover") });
  }
  if (onAddFromArchive) items.push("divider", { label: "Add book from Archive", icon: "plus", onSelect: onAddFromArchive });
  if (onOpenSeries) items.push({ label: "Open the series", icon: "layers", onSelect: onOpenSeries });
  // The same three everywhere a missing book shows (embre, 3 December). Away
  // from the series page they also take it off Missing from your library.
  const name = extra.series;
  const key = listed?.key ?? news?.key;
  if (name && key) {
    const act = (work: () => Promise<SeriesReview>) => {
      if (listed) listed.run(work);
      else void work().then(() => news && ignoreSeriesNews([newsId(news)], true), (e: unknown) => toast(String(e).replace(/^Error: /, "")));
    };
    const read = !!listed?.read;
    items.push(
      "divider",
      { label: read ? "Not finished after all" : "Mark as finished", icon: "check", hint: read ? undefined : "Read somewhere else", onSelect: () => act(() => api.markSeriesBookRead(name, key, !read)) },
      listed?.hidden
        ? { label: "Show it again", icon: "eye", onSelect: () => act(() => api.hideSeriesBook(name, key, false)) }
        : { label: "Hide", icon: "eyeOff", hint: "A short story or another edition, say", onSelect: () => act(() => api.hideSeriesBook(name, key, true)) },
      listed?.source === "you"
        ? { label: "Take it off the list", icon: "trash", onSelect: () => act(() => api.removeSeriesBook(name, key)) }
        : { label: "Not in this series", icon: "close", hint: "A wrong match online", onSelect: () => act(() => api.removeListedSeriesBook(name, key, true)) },
    );
  }
  if (news)
    items.push(
      "divider",
      news.ignored
        ? { label: "Stop ignoring", icon: "eye", onSelect: () => ignoreSeriesNews([newsId(news)], false) }
        : { label: "Ignore", icon: "eyeOff", hint: "Off Missing from your library only", onSelect: () => ignoreSeriesNews([newsId(news)], true) },
    );
  return items;
}
