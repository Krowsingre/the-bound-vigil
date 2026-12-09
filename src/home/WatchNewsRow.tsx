// Sanctum's watch news: books newly announced or just out, by authors and for
// books on the watch list (watchList.ts). Nothing here is in the library; each
// opens its page in Nexus. On a computer it shares the bottom stripe with New in
// your series, one sideways-scrolling row (embre, 3 December).

import { useState } from "react";
import { Marquee } from "../components/Marquee";
import { CLOTH } from "../components/BookCover";
import { authorLine, hashOf } from "../lib/format";
import { clearWatchNews, ignoreWatchResult, useWatch, whenLine, type WatchNews } from "../library/watchList";
import { useNarrow } from "../lib/useNarrow";
import { useOnlineCover } from "../lib/onlineCover";
import { holdForMenu } from "../components/ContextMenu";
import type { MenuEntry } from "../components/Menu";
import { useToast, type ShowToast } from "../components/Toast";
import { missingMenu } from "../library/missingMenu";
import { ScrollArrows } from "./SeriesNewsRow";
import { Section } from "./Section";
import { useSideScroll } from "./useSideScroll";

export function WatchCover({ book }: { book: WatchNews }) {
  // A cover in full, the book's own or one found online (embre, 4 December), not faded.
  // Every picture that didn't load, so none is tried again and again.
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const url = useOnlineCover(book.title, book.authors, book.coverUrl && !failed.has(book.coverUrl) ? book.coverUrl : null);
  return (
    <div className="cover cover-m news-cover">
      {url && !failed.has(url) ? (
        <img className="private-picture" src={url} alt="" loading="lazy" draggable={false} onError={() => setFailed((was) => new Set(was).add(url))} />
      ) : (
        <div className="cover-generated" style={{ background: CLOTH[hashOf(book.key) % CLOTH.length] }}>
          <span className="cover-title">{book.title}</span>
          <span className="cover-author">{authorLine(book.authors)}</span>
        </div>
      )}
      <span className={`missing-badge${book.kind === "released" ? " is-new" : ""}`}>{book.kind === "released" ? "Out now" : "Coming"}</span>
    </div>
  );
}

/**
 * A Coming soon book's menu, on Sanctum and on its compendium page. Right-click
 * (or a held finger): the same menu as Missing from your library's books, plus
 * taking just this one off (embre, 3 December).
 */
export function watchNewsMenu(book: WatchNews, toast: ShowToast, onOpenLink?: (url: string) => void): MenuEntry[] {
  return [
    ...(book.link && onOpenLink ? [{ label: "Open its page", icon: "globe" as const, onSelect: () => onOpenLink(book.link!) }, "divider" as const] : []),
    ...missingMenu(book, toast),
    "divider",
    { label: "Take off Coming soon", icon: "close", onSelect: () => clearWatchNews(book.key) },
    // For good (embre, 4 December): never news again, until shown again in Attunement › Watching.
    { label: "Ignore this book", icon: "eyeOff", hint: "It won't show again", onSelect: () => ignoreWatchResult(book) },
  ];
}

export function WatchNewsRow({ onOpenLink, onViewAll, limit }: { limit?: number; onOpenLink?: (url: string) => void; onViewAll?: () => void }) {
  const { news } = useWatch();
  const narrow = useNarrow();
  const toast = useToast();
  const menu = (book: WatchNews) => watchNewsMenu(book, toast, onOpenLink);
  const { row, ends, measure, page } = useSideScroll([news.length, narrow]);
  if (!news.length && !limit) return null;
  const sorted = [...news].sort((a, b) => b.foundAt.localeCompare(a.foundAt));
  const shown = sorted.slice(0, limit ?? (narrow ? 12 : sorted.length));
  return (
    <Section
      title="Coming soon"
      className="series-news watch-news"
      // View all opens Coming soon's own compendium, where it can be cleared (embre, 4 December).
      onViewAll={onViewAll}
      action={!narrow && !limit ? <ScrollArrows ends={ends} page={page} /> : undefined}
    >
      {shown.length === 0 ? <p className="empty-note">No upcoming books right now.</p> : <ul ref={narrow || limit ? undefined : row} className={narrow || limit ? "shelf" : "shelf series-news-row"} onScroll={narrow || limit ? undefined : measure}>
        {shown.map((book) => (
          <li key={book.key} {...holdForMenu(book.title, () => menu(book))}>
            <button
              type="button"
              className="shelf-book"
              title={`${book.title}, not in your library`}
              disabled={!book.link || !onOpenLink}
              onClick={() => book.link && onOpenLink?.(book.link)}
            >
              <WatchCover book={book} />
              <Marquee className="book-title">{book.title}</Marquee>
              <span className="book-author">{whenLine(book)}</span>
            </button>
          </li>
        ))}
      </ul>}
    </Section>
  );
}
