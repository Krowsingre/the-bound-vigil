// A book left out of an import because it looks like one already in the
// Archive (another copy or format, cloud-only ones too): the Imports row
// shows the cover of the book you have, so you can tell at a glance whether
// to add this one anyway (embre, 18 December).

import { useEffect, useState } from "react";
import { api, isWeb } from "../api";
import type { BookPreview } from "../api/types";
import { BookCover } from "../components/BookCover";

/** The Archive's books by id, read once for the ids given (none on the web). */
export function useArchiveBooks(ids: string[], refreshKey = 0): Map<string, BookPreview> {
  const key = JSON.stringify([...new Set(ids)].sort());
  const [books, setBooks] = useState<Map<string, BookPreview>>(new Map());
  useEffect(() => {
    const wanted = JSON.parse(key) as string[];
    if (isWeb || !wanted.length) {
      setBooks(new Map());
      return;
    }
    let current = true;
    void api.getLibrary({
      ids: wanted, shelf: "all", sort: "title", search: null, formats: [], location: null,
      page: 0, pageSize: wanted.length, omitFacets: true,
    }).then(({ books }) => {
      if (current) setBooks(new Map(books.map((b) => [b.id, b])));
    }, () => undefined);
    return () => { current = false; };
  }, [key, refreshKey]);
  return books;
}

/** The cover of the book already in the Archive, in place of the row's tick. */
export function ArchiveMatchCover({ book, title }: { book: BookPreview | undefined; title: string }) {
  return (
    <div className="import-match-cover" title={`In your Archive: ${book?.title ?? title}`}>
      <BookCover book={book ?? { id: `sha256:${title}` as BookPreview["id"], title, authors: [], coverPath: null }} size="s" />
    </div>
  );
}

/** "Already in your Archive as Dracula (EPUB) · same title and author". */
export function archiveMatchText(archiveTitle: string, how: string, book: BookPreview | undefined, format?: string): string {
  const theirs = book?.format ? ` (${book.format.toUpperCase()})` : "";
  const mine = format ? ` · this one is ${format.toUpperCase()}` : "";
  const why = how.charAt(0).toLowerCase() + how.slice(1);
  return `Already in your Archive as ${book?.title ?? archiveTitle}${theirs} · ${why}${mine}`;
}
