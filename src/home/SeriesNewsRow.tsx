// Sanctum's "New in your series": books the series check found that weren't
// on their series' list before (seriesCheck.ts). Nothing here is in the
// library; each opens its series, where it can be found or added.
//
// On a computer (embre, 2 December): one row, a series' books stacked into
// one card, and View all opens the New in your series smart compendium.

import { useState } from "react";
import { api } from "../api";
import { ExistingSeriesBook, listingCover, type ExistingBookAction } from "../library/ExistingSeriesBook";
import { Marquee } from "../components/Marquee";
import { Icon } from "../components/Icon";
import { CLOTH } from "../components/BookCover";
import { holdForMenu } from "../components/ContextMenu";
import type { MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { authorLine, hashOf } from "../lib/format";
import { useNarrow } from "../lib/useNarrow";
import { useOnlineCover } from "../lib/onlineCover";
import { missingMenu } from "../library/missingMenu";
import { ignoreSeriesNews, newsId, useLiveSeriesNews, type SeriesNews } from "../library/seriesCheck";
import { Section } from "./Section";
import { useSideScroll } from "./useSideScroll";

export function NewsCover({ book, count }: { book: SeriesNews; count?: number }) {
  // A cover in full, the book's own or one found online (embre, 4 December), not faded.
  // Every picture that didn't load, so none is tried again and again.
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const url = useOnlineCover(book.title, book.authors, book.coverUrl && !failed.has(book.coverUrl) ? book.coverUrl : null);
  return (
    <div className="cover cover-m news-cover">
      {url && !failed.has(url) ? (
        <img className="private-picture" src={url} alt="" loading="lazy" draggable={false} onError={() => setFailed((was) => new Set(was).add(url))} />
      ) : (
        <div className="cover-generated" style={{ background: CLOTH[hashOf(book.series + book.key) % CLOTH.length] }}>
          <span className="cover-title">{book.title}</span>
          <span className="cover-author">{authorLine(book.authors)}</span>
        </div>
      )}
      {count !== undefined && (
        <span className="cover-series-count" title={`${count} new books in this series`} aria-label={`${count} new books`}>
          {count}
        </span>
      )}
    </div>
  );
}

/** A book's place in its series, in words: "Book 3", or nothing. */
export const bookNumber = (book: SeriesNews) => (book.position !== null ? `Book ${book.position}` : "");

/** The news by series, the series with the newest find first, each series' books in order. */
export function groupNews(news: SeriesNews[]): { series: string; books: SeriesNews[] }[] {
  const groups = new Map<string, SeriesNews[]>();
  for (const n of [...news].sort((a, b) => b.foundAt.localeCompare(a.foundAt))) {
    const list = groups.get(n.series);
    if (list) list.push(n);
    else groups.set(n.series, [n]);
  }
  return [...groups].map(([series, books]) => ({
    series,
    books: books.sort((a, b) => (a.position ?? Number.MAX_VALUE) - (b.position ?? Number.MAX_VALUE) || a.title.localeCompare(b.title)),
  }));
}

/** A series' stacked card's menu. */
export function stackMenu(books: SeriesNews[], onOpenSeries?: () => void, onExisting?: (book: SeriesNews, action: ExistingBookAction) => void): MenuEntry[] {
  const items: MenuEntry[] = [];
  if (onOpenSeries) items.push({ label: "Open the series", icon: "layers", onSelect: onOpenSeries }, "divider");
  if (onExisting) {
    items.push({ label: "Already in my Archive…", icon: "bookClosed", submenu: books.map((book) => ({
      label: book.title, onSelect: () => onExisting(book, "match"),
    })) });
    const withCovers = api.addOnlineBookCover ? books.filter(listingCover) : [];
    if (withCovers.length) items.push({ label: "Save cover to existing book…", icon: "copy", submenu: withCovers.map((book) => ({
      label: book.title, onSelect: () => onExisting(book, "cover"),
    })) });
    items.push("divider");
  }
  items.push({
    label: books.length === 1 ? "Ignore" : `Ignore all ${books.length}`,
    icon: "eyeOff",
    hint: "Off Missing from your library only",
    onSelect: () => ignoreSeriesNews(books.map(newsId), true),
  });
  return items;
}

export function SeriesNewsRow({ onOpenSeries, onViewAll, limit }: { limit?: number; onOpenSeries?: (name: string) => void; onViewAll?: () => void }) {
  const narrow = useNarrow();
  const toast = useToast();
  const { shown } = useLiveSeriesNews();
  const [existing, setExisting] = useState<{ book: SeriesNews; action: ExistingBookAction } | null>(null);
  const seeExisting = (book: SeriesNews, action: ExistingBookAction) => setExisting({ book, action });
  // The computer's row scrolls sideways; the arrows move it a screen at a time (embre, 3 December).
  const { row, ends, measure, page } = useSideScroll([shown.length, narrow]);
  if (!shown.length && !existing && !limit) return null;
  const open = (series: string) => onOpenSeries?.(series);
  const bookCard = (book: SeriesNews, caption: string) => (
    // Right-click, or a held finger on a phone (embre, 3 December), opens its menu.
    <li key={newsId(book)} {...holdForMenu(book.title, () => missingMenu(book, toast, { news: book, onOpenSeries: () => open(book.series), onExisting: (action) => seeExisting(book, action) }))}>
      <button type="button" className="shelf-book" title={`${book.title}, not in your library`} onClick={() => open(book.series)}>
        <NewsCover book={book} />
        <Marquee className="book-title">{book.title}</Marquee>
        <span className="book-author">{caption}</span>
      </button>
    </li>
  );
  return (
    <Section
      title="Missing from your library"
      className="series-news"
      onViewAll={onViewAll}
      action={
        !narrow && !limit ? <ScrollArrows ends={ends} page={page} /> : undefined
      }
    >
      {!shown.length ? <p className="empty-note">No missing books right now.</p> : narrow ? (
        <ul className="shelf">{shown.slice(0, 12).map((book) => bookCard(book, [book.series, bookNumber(book)].filter(Boolean).join(", ")))}</ul>
      ) : (
        // One row that never wraps, holding every series and book; it scrolls sideways (home.css).
        <ul ref={limit ? undefined : row} className={limit ? "shelf" : "shelf series-news-row"} onScroll={limit ? undefined : measure}>
          {groupNews(shown)
            .slice(0, limit)
            .map(({ series, books }) =>
              books.length === 1 ? (
                bookCard(books[0], [series, bookNumber(books[0])].filter(Boolean).join(", "))
              ) : (
                <li key={series} className="series-stack" {...holdForMenu(series, () => stackMenu(books, () => open(series), seeExisting))}>
                  <button type="button" className="shelf-book" aria-label={`Open series ${series}, ${books.length} new books`} onClick={() => open(series)}>
                    <NewsCover book={books[0]} count={books.length} />
                    <Marquee className="book-title">{series}</Marquee>
                    <span className="book-author">{books.length} new books</span>
                  </button>
                </li>
              ),
            )}
        </ul>
      )}
      {existing && <ExistingSeriesBook listing={existing.book} action={existing.action} onClose={() => setExisting(null)} />}
    </Section>
  );
}

/** The ‹ › beside a sideways row's heading, shown only when the row is wider than its room. */
export function ScrollArrows({ ends, page }: { ends: { left: boolean; right: boolean }; page: (direction: 1 | -1) => void }) {
  if (!ends.left && !ends.right) return null;
  return (
    <span className="series-news-arrows">
      <button type="button" className="icon-btn" aria-label="Scroll left" title="Scroll left" disabled={!ends.left} onClick={() => page(-1)}>
        <Icon name="chevronLeft" size={16} />
      </button>
      <button type="button" className="icon-btn" aria-label="Scroll right" title="Scroll right" disabled={!ends.right} onClick={() => page(1)}>
        <Icon name="chevronRight" size={16} />
      </button>
    </span>
  );
}
