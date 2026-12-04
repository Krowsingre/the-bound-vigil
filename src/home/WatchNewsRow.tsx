// Sanctum's watch news: books newly announced or just out, by authors and for
// books on the watch list (watchList.ts). Nothing here is in the library; each
// opens its page in Nexus. On a computer it shares the bottom stripe with New in
// your series, one sideways-scrolling row (embre, 3 December).

import { useState } from "react";
import { CLOTH } from "../components/BookCover";
import { authorLine, hashOf } from "../lib/format";
import { clearWatchNews, ignoreWatchResult, useWatch, whenLine, type WatchNews } from "../library/watchList";
import { useNarrow } from "../lib/useNarrow";
import { holdForMenu } from "../components/ContextMenu";
import type { MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { missingMenu } from "../library/missingMenu";
import { ScrollArrows } from "./SeriesNewsRow";
import { Section } from "./Section";
import { useSideScroll } from "./useSideScroll";

function NewsCover({ book }: { book: WatchNews }) {
  const [failed, setFailed] = useState(false);
  return (
    <div className="cover cover-m missing-cover">
      {book.coverUrl && !failed ? (
        <img className="private-picture" src={book.coverUrl} alt="" draggable={false} onError={() => setFailed(true)} />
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

export function WatchNewsRow({ onOpenLink }: { onOpenLink?: (url: string) => void }) {
  const { news } = useWatch();
  const narrow = useNarrow();
  const toast = useToast();
  // Right-click (or a held finger): the same menu as Missing from your library's
  // books, plus taking just this one off (embre, 3 December).
  const menu = (book: WatchNews): MenuEntry[] => [
    ...(book.link && onOpenLink ? [{ label: "Open its page", icon: "globe" as const, onSelect: () => onOpenLink(book.link!) }, "divider" as const] : []),
    ...missingMenu(book, toast),
    "divider",
    { label: "Take off Coming soon", icon: "close", onSelect: () => clearWatchNews(book.key) },
    // For good (embre, 4 December): never news again, until shown again in Attunement › Watching.
    { label: "Ignore this book", icon: "eyeOff", hint: "It won't show again", onSelect: () => ignoreWatchResult(book) },
  ];
  const { row, ends, measure, page } = useSideScroll([news.length, narrow]);
  if (!news.length) return null;
  const sorted = [...news].sort((a, b) => b.foundAt.localeCompare(a.foundAt));
  const shown = narrow ? sorted.slice(0, 12) : sorted;
  return (
    <Section
      title="Coming soon"
      className="series-news watch-news"
      action={
        <>
          {!narrow && <ScrollArrows ends={ends} page={page} />}
          <button type="button" className="view-all" onClick={() => clearWatchNews()}>
          Clear
          </button>
        </>
      }
    >
      <ul ref={narrow ? undefined : row} className={narrow ? "shelf" : "shelf series-news-row"} onScroll={narrow ? undefined : measure}>
        {shown.map((book) => (
          <li key={book.key} {...holdForMenu(book.title, () => menu(book))}>
            <button
              type="button"
              className="shelf-book"
              title={`${book.title}, not in your library`}
              disabled={!book.link || !onOpenLink}
              onClick={() => book.link && onOpenLink?.(book.link)}
            >
              <NewsCover book={book} />
              <span className="book-title">{book.title}</span>
              <span className="book-author">{whenLine(book)}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  );
}
