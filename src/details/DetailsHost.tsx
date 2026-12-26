import { useEffect, useRef, useState } from "react";
import { AlbumDialog } from "../audio/AlbumDialog";
import { DetailsEditor } from "./DetailsEditor";
import { FetchDetails } from "./FetchDetails";
import { OpenOnlineDialog, WatchFromPage } from "./OpenOnline";
import type { BookPreview } from "../api/types";
import { onDetailsDialog, type DetailsAsk } from "./openDetails";

/** Shows the details editor and the online search, wherever they're asked for. */
export function DetailsHost({ onChanged }: { onChanged: () => void }) {
  const [ask, setAsk] = useState<DetailsAsk | null>(null);
  // Several books looked up in turn: which one is showing.
  const [at, setAt] = useState(0);
  // One book among others: the book showing, and the order they came in.
  const [current, setCurrent] = useState<BookPreview | null>(null);
  const order = useRef<BookPreview["id"][]>([]);
  const changedAny = useRef(false);
  useEffect(
    () =>
      onDetailsDialog((next) => {
        setAt(0);
        changedAny.current = false;
        order.current = next.kind === "edit" || next.kind === "fetch" ? (next.around?.() ?? []).map((b) => b.id) : [];
        setCurrent(next.kind === "edit" ? next.books[0] : next.kind === "fetch" ? next.book : null);
        setAsk(next);
      }),
    [],
  );
  if (!ask) return null;
  const close = (changed: boolean) => {
    setAsk(null);
    setCurrent(null);
    if (changed || changedAny.current) {
      onChanged();
      if ("onDone" in ask) ask.onDone?.();
    }
    changedAny.current = false;
  };
  /** Something was kept: the library shows it now, so filters it changed apply to what's next. */
  const kept = () => {
    changedAny.current = true;
    onChanged();
  };
  if ((ask.kind === "edit" || ask.kind === "fetch") && ask.around && current) {
    // One book among others (embre, 2 December): Previous and Next step through them,
    // in the order they came in. They're read again at every step (4 December), so a
    // book deleted or left out by a filter since then is no longer among them.
    const around = ask.around;
    const queue = () => {
      const now = new Map(around().map((b) => [b.id, b]));
      const ids = order.current.filter((id) => id === current.id || now.has(id));
      return { now, ids, here: ids.indexOf(current.id) };
    };
    const { ids, here } = queue();
    const move = (dir: 1 | -1, changed: boolean) => {
      if (changed) kept();
      const live = queue();
      const to = live.ids[live.here + dir];
      const book = to ? live.now.get(to) : undefined;
      if (book) setCurrent(book);
    };
    const step = { at: here, of: ids.length, onMove: move };
    if (ask.kind === "edit") return <DetailsEditor key={current.id} books={[current]} step={step} onClose={close} />;
    return (
      <FetchDetails
        key={current.id}
        book={current}
        step={{ ...step, onSkip: () => (queue().here + 1 < queue().ids.length ? move(1, false) : close(false)) }}
        onClose={close}
      />
    );
  }
  if (ask.kind === "online") return <OpenOnlineDialog target={ask.target} onClose={() => close(false)} />;
  if (ask.kind === "watchPage") return <WatchFromPage key={ask.book.key + ask.found.id} book={ask.book} found={ask.found} onClose={() => close(false)} />;
  if (ask.kind === "edit") return <DetailsEditor key={ask.books.map((b) => b.id).join()} books={ask.books} omnibus={ask.omnibus} onClose={close} />;
  if (ask.kind === "album") return <AlbumDialog key={ask.books.map((b) => b.id).join()} books={ask.books} ungroup={ask.ungroup} onClose={close} />;
  if (ask.kind === "fetch") return <FetchDetails key={ask.book.id + (ask.found?.id ?? "")} book={ask.book} found={ask.found} onClose={close} />;
  const { books } = ask;
  const next = () => {
    if (at + 1 < books.length) setAt(at + 1);
    else close(false);
  };
  return (
    <FetchDetails
      key={books[at].id}
      book={books[at]}
      step={{
        at,
        of: books.length,
        onSkip: next,
        onMove: (dir, changed) => {
          if (changed) changedAny.current = true;
          setAt(at + dir);
        },
      }}
      // Save and close ends the run (embre, 4 December); Previous and Next save and move.
      onClose={close}
    />
  );
}
