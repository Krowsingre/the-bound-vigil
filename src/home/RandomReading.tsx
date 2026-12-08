import { useEffect, useSyncExternalStore } from "react";
import { api } from "../api";
import type { BookPreview, LibraryPage, LibraryQuery } from "../api/types";
import { BookCover } from "../components/BookCover";
import { authorLine } from "../lib/format";
import { EmptyNote, Section } from "./Section";

const archive: LibraryQuery = {
  kind: "books", shelf: "all", sort: "title", search: null,
  formats: [], location: null, omitFacets: true, page: 0, pageSize: 1,
};

type Draw = { book: BookPreview; page: number; total: number };
type FetchPage = (query: LibraryQuery) => Promise<Pick<LibraryPage, "books" | "page" | "total">>;

export async function drawArchiveBook(fetchPage: FetchPage, previous: Draw | null, random = Math.random): Promise<Draw | null> {
  // One row per page: draw from all Archive books without downloading the whole list.
  const first = await fetchPage(archive);
  if (!first.total || !first.books.length) return null;
  const excluded = previous && previous.page < first.total && first.total > 1 ? previous.page : -1;
  const index = Math.floor(random() * (first.total - Number(excluded >= 0)));
  const page = excluded >= 0 && index >= excluded ? index + 1 : index;
  const get = (at: number) => at === 0 ? Promise.resolve(first) : fetchPage({ ...archive, page: at });
  const chosen = await get(page);
  let result = chosen.books.length ? chosen : first;
  // Imports/removals can move the previous book between the two draws.
  if (result.books[0]?.id === previous?.book.id && result.total > 1) {
    const other = await get((result.page + 1) % result.total);
    if (other.books.length) result = other;
  }
  return result.books[0] ? { book: result.books[0], page: result.page, total: result.total } : null;
}

type State = { draw: Draw | null; busy: boolean; failed: boolean };
let state: State = { draw: null, busy: false, failed: false };
const listeners = new Set<() => void>();
const subscribe = (change: () => void) => {
  listeners.add(change);
  return () => { listeners.delete(change); };
};
const snapshot = () => state;
const publish = (next: State) => {
  state = next;
  listeners.forEach((change) => change());
};

function pick() {
  if (state.busy) return;
  const previous = state.draw;
  publish({ draw: previous, busy: true, failed: false });
  void drawArchiveBook((query) => api.getLibrary(query), previous).then(
    (draw) => publish({ draw, busy: false, failed: false }),
    () => publish({ draw: previous, busy: false, failed: true }),
  );
}

export function RandomReading({ refreshKey, onOpenBook }: { refreshKey: number; onOpenBook: (id: string) => void }) {
  const { draw, busy, failed } = useSyncExternalStore(subscribe, snapshot);
  useEffect(() => {
    // A route or layout remount is not a new app session.
    if (!state.draw) pick();
  }, [refreshKey]);

  return (
    <Section title="Random" className="random-reading">
      {draw ? (
        <>
          <button type="button" className="shelf-book random-book" onClick={() => onOpenBook(draw.book.id)} aria-label={`Open ${draw.book.title}`}>
            <BookCover key={draw.book.id} book={draw.book} />
            <span className="book-title">{draw.book.title}</span>
            <span className="book-author">{authorLine(draw.book.authors)}</span>
          </button>
          <button type="button" className="view-all random-pick" onClick={pick} disabled={busy || draw.total < 2}>
            Pick another
          </button>
          {failed && <span role="status" className="muted">Couldn't pick another book.</span>}
        </>
      ) : failed ? (
        <button type="button" className="view-all random-pick" onClick={pick}>Try again</button>
      ) : (
        <EmptyNote>{busy ? "Picking a book…" : "No books in the Archive yet."}</EmptyNote>
      )}
    </Section>
  );
}
