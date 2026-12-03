// The right-click menu of a book missing from a series (embre, 2 December):
// on the series page and in New in your series.

import type { SourceLink } from "../api/types";
import type { MenuEntry } from "../components/Menu";
import type { ShowToast } from "../components/Toast";
import { openInNexus } from "../browse/discoverQueue";
import { bookSearchAddress, bookSearchSite } from "../browse/browserPrefs";
import { authorLine } from "../lib/format";
import { ignoreSeriesNews, newsId, type SeriesNews } from "./seriesCheck";
import { watchMenu } from "./watchList";

interface Missing {
  title: string;
  authors: string[];
  links?: SourceLink[];
}

/** "Title, Author", as copied and searched for. */
export const titleAndAuthor = (book: Missing) => {
  const by = authorLine(book.authors);
  return by ? `${book.title} ${by}` : book.title;
};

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
  extra: { news?: SeriesNews | null; series?: string; onOpenSeries?: () => void; onAddFromArchive?: () => void } = {},
): MenuEntry[] {
  const { news, onOpenSeries, onAddFromArchive } = extra;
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
  const site = bookSearchSite();
  if (site) items.splice(1, 0, { label: `Search on ${site}`, icon: "search", onSelect: () => openInNexus(bookSearchAddress(titleAndAuthor(book))) });
  const watch = watchMenu({ title: book.title, authors: book.authors, series: extra.series });
  if (watch) items.push(watch);
  if (onAddFromArchive) items.push("divider", { label: "Add book from Archive", icon: "plus", onSelect: onAddFromArchive });
  if (onOpenSeries) items.push({ label: "Open the series", icon: "layers", onSelect: onOpenSeries });
  if (news)
    items.push(
      "divider",
      news.ignored
        ? { label: "Stop ignoring", icon: "eye", onSelect: () => ignoreSeriesNews([newsId(news)], false) }
        : { label: "Ignore", icon: "eyeOff", hint: "Off Missing from your library only", onSelect: () => ignoreSeriesNews([newsId(news)], true) },
    );
  return items;
}
