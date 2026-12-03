// Sanctum's watch news: books newly announced or just out, by authors and for
// books on the watch list (watchList.ts). Nothing here is in the library; each
// opens its page in Nexus. On a computer it shares the bottom stripe with New in
// your series, one sideways-scrolling row (embre, 3 December).

import { useState } from "react";
import { CLOTH } from "../components/BookCover";
import { authorLine, hashOf } from "../lib/format";
import { clearWatchNews, useWatch, whenLine, type WatchNews } from "../library/watchList";
import { useNarrow } from "../lib/useNarrow";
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
          <li key={book.key}>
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
