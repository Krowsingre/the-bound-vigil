// Choosing one book of the library by searching it: a new reading note's
// book, or the book a cover is copied from.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { BookCover } from "./BookCover";
import { Icon } from "./Icon";
import { authorLine } from "../lib/format";
import { SearchBox } from "./SearchBox";

export function BookPicker({
  onPick,
  except,
  placeholder = "Which book?",
  withCover = false,
}: {
  /** Only books that have a cover. */
  withCover?: boolean;
  onPick: (book: BookPreview) => void;
  /** A book left out of the list (the one being changed). */
  except?: string;
  placeholder?: string;
}) {
  const [search, setSearch] = useState("");
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  useEffect(() => {
    let current = true;
    const t = setTimeout(() => {
      api
        .getLibrary({ shelf: "all", sort: "recently_opened", search: search.trim() || null, formats: [], location: null, page: 0, pageSize: 50 })
        .then((p) => current && setBooks(p.books.filter((b) => b.id !== except && (!withCover || !!b.coverPath))), () => current && setBooks([]));
    }, 150);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [search, except, withCover]);
  return (
    <div className="book-picker">
      <label className="search">
        <Icon name="search" size={16} />
        <SearchBox autoFocus placeholder={placeholder} value={search} onValue={setSearch} aria-label="Find the book" />
      </label>
      <ul className="add-books-list book-picker-list">
        {books === null ? (
          <li className="library-loading" aria-busy="true" />
        ) : books.length === 0 ? (
          <li className="muted">No books match.</li>
        ) : (
          books.map((b) => (
            <li key={b.id}>
              <button type="button" className="add-book" onClick={() => onPick(b)}>
                <BookCover book={b} size="s" />
                <span className="add-book-text">
                  <span className="add-book-title">{b.title}</span>
                  <span className="muted">{authorLine(b.authors)}</span>
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}
