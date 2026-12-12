// Attunement › Management › Finished with no date (embre, 12 December):
// books marked Finished that have no finished date. Marking a book Finished
// yourself always dates it, so these were marked another way (a Goodreads
// or Kindle import, a duplicate merge, another device). Unmark all or some.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { UndatedFinished } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { SearchBox } from "../components/SearchBox";
import { useToast } from "../components/Toast";
import { authorLine } from "../lib/format";
import { finishedByWords } from "../lib/statusMark";
import { Section } from "./controls";

/** How many show before "Show all". */
const FIRST = 30;

export function UndatedFinishedSection() {
  const toast = useToast();
  const [books, setBooks] = useState<UndatedFinished[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState<string[] | null>(null);
  useEffect(() => {
    let live = true;
    api.undatedFinished().then(
      (list) => live && setBooks(list),
      () => live && setBooks([]),
    );
    return () => {
      live = false;
    };
  }, []);

  const words = search.trim().toLowerCase();
  const found = (books ?? []).filter((b) => !words || `${b.title} ${b.authors.join(" ")}`.toLowerCase().includes(words));
  const shown = all || words ? found : found.slice(0, FIRST);
  const toggle = (id: string) =>
    setPicked((now) => {
      const next = new Set(now);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const unmark = async (ids: string[]) => {
    setAsking(null);
    try {
      const changed = await api.unmarkUndatedFinished(ids);
      const gone = new Set(ids);
      setBooks((list) => (list ?? []).filter((b) => !gone.has(b.bookId)));
      setPicked(new Set());
      toast(changed === 1 ? "Unmarked 1 book." : `Unmarked ${changed.toLocaleString()} books.`);
    } catch (e) {
      toast(`That didn't work: ${String(e)}`);
    }
  };

  return (
    <Section
      id="undated-finished"
      title="Finished with no date"
      collapsible
      lede="Books marked Finished without a finished date. Marking a book Finished yourself always dates it, so these were marked another way, shown under each one. Unmarked books with reading progress go back to In progress; the rest go back to Unread."
    >
      {books === null ? (
        <div className="library-loading" aria-busy="true" aria-label="Loading finished books with no date" />
      ) : books.length === 0 ? (
        <p className="settings-row-hint">None. Every finished book has a date.</p>
      ) : (
        <>
          <div className="undated-actions">
            {books.length > 8 && (
              <label className="history-search">
                <Icon name="search" size={15} />
                <SearchBox value={search} onValue={setSearch} placeholder="Find a book" aria-label="Find a finished book with no date" />
              </label>
            )}
            <span className="settings-row-hint">
              {books.length.toLocaleString()} {books.length === 1 ? "book" : "books"}
              {picked.size > 0 && `, ${picked.size.toLocaleString()} picked`}
            </span>
            <button
              type="button"
              className="btn btn-quiet btn-small"
              onClick={() => setPicked(picked.size === found.length ? new Set() : new Set(found.map((b) => b.bookId)))}
            >
              {picked.size === found.length ? "Pick none" : words ? "Pick all shown" : "Pick all"}
            </button>
            <button type="button" className="btn btn-small" disabled={picked.size === 0} onClick={() => setAsking([...picked])}>
              Unmark picked
            </button>
            <button type="button" className="btn btn-small btn-danger-text" onClick={() => setAsking(books.map((b) => b.bookId))}>
              Unmark all
            </button>
          </div>
          <ul className="history-list">
            {shown.map((b) => (
              <li key={b.bookId} className="history-row">
                <input
                  type="checkbox"
                  checked={picked.has(b.bookId)}
                  onChange={() => toggle(b.bookId)}
                  aria-label={`Pick ${b.title}`}
                />
                <span className="history-text">
                  <span className="history-title">{b.title}</span>
                  <span className="muted history-meta">
                    {[authorLine(b.authors), `Marked by: ${finishedByWords(b.mark, true)}`].filter(Boolean).join(" · ")}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          {words && found.length === 0 && <p className="settings-row-hint">No book here matches “{search.trim()}”.</p>}
          {!all && !words && found.length > FIRST && (
            <button type="button" className="btn btn-quiet btn-small" onClick={() => setAll(true)}>
              Show all {found.length.toLocaleString()}
            </button>
          )}
        </>
      )}
      {asking && (
        <ConfirmDialog
          title={asking.length === 1 ? "Unmark 1 book?" : `Unmark ${asking.length.toLocaleString()} books?`}
          body="They stop being Finished on all your devices. Books with reading progress go back to In progress, keeping their place; the rest go back to Unread. You can mark any of them Finished again."
          confirm="Unmark"
          onCancel={() => setAsking(null)}
          onConfirm={() => void unmark(asking)}
        />
      )}
    </Section>
  );
}
