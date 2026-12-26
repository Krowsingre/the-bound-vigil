// Finding a book in the Archive by typing, then clicking it. Used by a
// series' Add book from Archive and by Nexus's Extract metadata ("Which book
// is this for?"), so both look and work the same.

import { useEffect, useState, type ReactNode } from "react";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { BookCover } from "../components/BookCover";
import { CoverZoom } from "../components/CoverZoom";
import { SearchBox } from "../components/SearchBox";
import { authorLine } from "../lib/format";

export function BookFinder({
  start,
  disabled = false,
  titleFor,
  onPick,
  beside,
  autoFocus = true,
}: {
  /** What the search starts with (the title being looked for). */
  start: string;
  disabled?: boolean;
  /** A book's hover text. */
  titleFor?: (book: BookPreview) => string;
  onPick: (book: BookPreview) => void;
  /** More fields beside the search (a series' book number). */
  beside?: ReactNode;
  autoFocus?: boolean;
}) {
  const [search, setSearch] = useState(start);
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  useEffect(() => {
    let current = true;
    const t = setTimeout(() => {
      api
        .getLibrary({ shelf: "all", sort: "title", search: search.trim() || null, formats: [], location: null, page: 0, pageSize: 30 })
        .then((p) => current && setBooks(p.books), () => current && setBooks([]));
    }, 150);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [search]);
  return (
    <div className="series-add series-add-archive">
      <div className="series-add-fields">
        <SearchBox placeholder="Find the book in your Archive" aria-label="Find the book in your Archive" value={search} onValue={setSearch} autoFocus={autoFocus} />
        {beside}
      </div>
      <ul className="add-books-list book-picker-list">
        {books === null ? (
          <li className="library-loading" aria-busy="true" />
        ) : books.length === 0 ? (
          <li className="muted">No books match.</li>
        ) : (
          books.map((b) => (
            <li key={b.id} className="has-cover-zoom">
              <CoverZoom book={b} />
              <button type="button" className="add-book" disabled={disabled} title={titleFor?.(b)} onClick={() => onPick(b)}>
                <BookCover book={b} size="s" />
                <span className="add-book-text">
                  <span className="add-book-title">{b.title}</span>
                  <span className="muted">
                    {authorLine(b.authors)}
                    {b.series ? ` · ${b.series}${b.seriesIndex != null ? ` ${b.seriesIndex}` : ""}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
