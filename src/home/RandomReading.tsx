import { useEffect, useState, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { api } from "../api";
import type { BookPreview, LibraryPage, LibraryQuery } from "../api/types";
import { BookCover } from "../components/BookCover";
import { authorLine } from "../lib/format";
import { EmptyNote, Section } from "./Section";

const archive: LibraryQuery = {
  kind: "books", shelf: "all", sort: "title", search: null,
  formats: [], location: null, omitFacets: true, page: 0, pageSize: 1,
  // A finished book never comes up in Random (embre, 10 December).
  hideRead: true,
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

export function RandomReading({ desktop, ...props }: { desktop?: boolean; limit?: 4 | 5; inDiscover?: boolean; toolbar?: HTMLElement | null; refreshKey: number; onOpenBook: (id: string) => void }) {
  return desktop ? <DesktopRandomReading key={props.limit ?? 5} {...props} /> : <MobileRandomReading {...props} />;
}

function MobileRandomReading({ refreshKey, onOpenBook }: { refreshKey: number; onOpenBook: (id: string) => void }) {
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
        <EmptyNote>{busy ? "Picking a book…" : "No unfinished books in the Archive."}</EmptyNote>
      )}
    </Section>
  );
}

/** Five distinct Archive pages, with no repeats from the previous draw when possible. */
export async function drawDesktopBooks(fetchPage: FetchPage, previous: Draw[], random = Math.random, limit = 5): Promise<Draw[]> {
  const first = await fetchPage(archive);
  const count = Math.min(first.total, limit);
  const oldPages = new Set(previous.map(({ page }) => page).filter((page) => page < first.total));
  // Pick uniformly from available indexes. Keep the small exclusion list sorted
  // so we can skip previously seen pages without allocating an array of the library.
  const excluded = [...oldPages].sort((a, b) => a - b);
  const picked: number[] = [];
  function sample(blocked: number[]) {
    let index = Math.floor(random() * (first.total - blocked.length));
    for (const n of blocked) if (index >= n) index++;
    return index;
  }
  for (let i = 0; i < count; i++) {
    const fresh = [...excluded, ...picked.filter((page) => !oldPages.has(page))].sort((a, b) => a - b);
    picked.push(sample(fresh.length < first.total ? fresh : [...picked].sort((a, b) => a - b)));
  }
  const pages = await Promise.all(picked.map((page) => page === 0 ? first : fetchPage({ ...archive, page })));
  const unique = new Map<string, Draw>();
  for (const { books, page, total } of pages) if (books[0]) unique.set(books[0].id, { book: books[0], page, total });
  return [...unique.values()];
}

type Shelf = { draw: Draw[]; pending: Promise<Draw[]> | null };
const shelves: Record<4 | 5, Shelf> = { 4: { draw: [], pending: null }, 5: { draw: [], pending: null } };
function pickShelf(limit: 4 | 5) {
  const shelf = shelves[limit];
  if (shelf.pending) return shelf.pending;
  // One quick foreground read when the app has it (embre, 10 December: Shuffle was slow);
  // otherwise one page per book as before.
  const draw = api.randomBooks
    ? api.randomBooks(limit, shelf.draw.map(({ book }) => book.id)).then((books) =>
        books.map((book, page): Draw => ({ book, page, total: books.length })))
    : drawDesktopBooks((query) => api.getLibrary(query), shelf.draw, Math.random, limit);
  return shelf.pending = draw
    .then((draw) => (shelf.draw = draw))
    .finally(() => { shelf.pending = null; });
}

function DesktopRandomReading({ limit = 5, inDiscover, toolbar, refreshKey, onOpenBook }: { limit?: 4 | 5; inDiscover?: boolean; toolbar?: HTMLElement | null; refreshKey: number; onOpenBook: (id: string) => void }) {
  const [draw, setDraw] = useState(shelves[limit].draw);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const stored = shelves[limit].draw;
    setDraw(stored);
    if (stored.length) {
      setBusy(false);
      setFailed(false);
      return;
    }
    let current = true;
    setBusy(true);
    void pickShelf(limit).then((next) => { if (current) setDraw(next); }, () => { if (current) setFailed(true); })
      .finally(() => { if (current) setBusy(false); });
    return () => { current = false; };
  }, [refreshKey, limit]);

  const reroll = () => {
    setBusy(true);
    setFailed(false);
    void pickShelf(limit).then(setDraw, () => setFailed(true)).finally(() => setBusy(false));
  };
  return (
    <Section embedded={inDiscover} title="Random" className="random-reading" titleAction={{
      label: `Random: pick ${limit === 4 ? "four" : "five"} different books`, onClick: reroll, disabled: busy,
    }}>
      {inDiscover && toolbar && createPortal(
        <button type="button" className="room-shuffle" onClick={reroll} disabled={busy || (draw.length > 0 && draw[0].total < 2)}>Shuffle</button>, toolbar,
      )}
      {draw.length > 0 ? (
        <ul className="shelf random-shelf" aria-live="polite">
          {draw.map(({ book }) => (
            <li key={book.id}>
              <button type="button" className="shelf-book" onClick={() => onOpenBook(book.id)} aria-label={`Open ${book.title}`}>
                <BookCover book={book} />
                <span className="book-title">{book.title}</span>
                <span className="book-author">{authorLine(book.authors)}</span>
              </button>
            </li>
          ))}
        </ul>
      ) : <EmptyNote>{busy ? "Picking books…" : "No unfinished books in the Archive."}</EmptyNote>}
      {inDiscover && !toolbar && <div className="room-tab-foot"><button type="button" className="view-all" onClick={reroll} disabled={busy || (draw.length > 0 && draw[0].total < 2)}>Shuffle</button></div>}
      {failed && <span className="muted" role="status">Couldn't pick more books.</span>}
    </Section>
  );
}
