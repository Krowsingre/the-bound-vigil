import { useEffect, useState } from "react";
import { useRangePick, withShift } from "../lib/rangePick";
import { api } from "../api";
import type { BookPreview, KindlePurchase, LibraryPage, SeriesSummary } from "../api/types";
import { Pagination } from "../library/Pagination";
import { SearchBox } from "../components/SearchBox";

const fold = (value: string) => " " + value.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";

export function KindleArchivePicker({ purchase, onClose }: {
  purchase: KindlePurchase;
  onClose: (matched: boolean) => void;
}) {
  const [search, setSearch] = useState("");
  const [series, setSeries] = useState("");
  const [suggested, setSuggested] = useState<SeriesSummary[]>([]);
  useEffect(() => {
    let live = true;
    const title = fold(purchase.title);
    const author = fold(purchase.author);
    const box = /\b(box\s*set|collection|omnibus|books|volumes|trilogy)\b/i.test(purchase.title);
    void api.getCollectionsOverview().then((overview) => {
      if (!live) return;
      const matches = overview.series.filter((item) => {
        const name = fold(item.name);
        return name.trim().length >= 3 && title.includes(name);
      });
      const related = box && author.trim() ? overview.series.filter((item) => item.authors.some((name) => fold(name) === author)) : [];
      setSuggested([...new Map([...matches, ...related].map((item) => [item.name, item])).values()].slice(0, 4));
    }, () => undefined);
    return () => { live = false; };
  }, [purchase]);
  const [page, setPage] = useState(0);
  const [results, setResults] = useState<LibraryPage | null>(null);
  const [picked, setPicked] = useState<BookPreview[]>([]);
  const [markRead, setMarkRead] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const ids = purchase.bookIds ?? [];
    if (!ids.length) return;
    let live = true;
    void api.getLibrary({ shelf: "all", kind: "books", ids, sort: "title", search: null, formats: [], location: null, page: 0, pageSize: 200 })
      .then((found) => { if (live) setPicked(found.books); }, () => undefined);
    return () => { live = false; };
  }, [purchase]);
  useEffect(() => {
    let live = true;
    setResults(null);
    setError("");
    const timer = window.setTimeout(() => {
      void api.getLibrary({
        shelf: "all", kind: "books", sort: series ? "series" : "title", search: search.trim() || null,
        formats: [], location: null, series: series ? [series] : [], page, pageSize: 24,
      }).then((found) => { if (live) setResults(found); }, (failure: unknown) => { if (live) setError(String(failure)); });
    }, 140);
    return () => { live = false; clearTimeout(timer); };
  }, [search, series, page]);
  const showSeries = (name: string) => { setSeries(name); setSearch(""); setPage(0); };
  const pickRange = useRangePick();
  const choose = (book: BookPreview, shift = false) => {
    const shown = results?.books ?? [];
    const ids = pickRange(new Set(picked.map((item) => item.id)), shown.map((b) => b.id), book.id, shift);
    const known = new Map([...picked, ...shown, book].map((b) => [b.id, b]));
    setPicked([...ids].flatMap((id) => known.get(id as BookPreview["id"]) ?? []));
  };
  const save = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    try {
      await api.matchKindleManually(purchase.asin, picked.map((book) => book.id), markRead);
      onClose(true);
    } catch (failure) {
      setError(String(failure));
      setBusy(false);
    }
  };
  return (
    <div className="dialog-backdrop" onPointerDown={(event) => { if (!busy && event.target === event.currentTarget) onClose(false); }}>
      <div className="dialog details-dialog kindle-archive-picker" role="dialog" aria-label="Match a Kindle purchase" onKeyDown={(event) => { if (!busy && event.key === "Escape") onClose(false); }}>
        <h2>Match with your Archive</h2>
        <p>Choose one book or the members of “{purchase.title}”.</p>
        <SearchBox autoFocus aria-label="Search Archive" placeholder="Search by title, author or series" value={search} onValue={(value) => { setSearch(value); setPage(0); }} />
        <div className="hero-actions">
          {purchase.author && <button type="button" className="btn btn-quiet btn-small" onClick={() => { setSearch(purchase.author); setSeries(""); setPage(0); }}>Books by {purchase.author}</button>}
          {series && <button type="button" className="btn btn-quiet btn-small" onClick={() => { setSeries(""); setPage(0); }}>Clear series filter</button>}
        </div>
        {!series && suggested.length > 0 && (
          <div className="hero-actions">
            <span className="muted">Suggested series</span>
            {suggested.map((item) => <button key={item.name} type="button" className="btn btn-quiet btn-small" onClick={() => showSeries(item.name)}>{item.name}</button>)}
          </div>
        )}
        {picked.length > 0 && <p className="muted">Selected {picked.length} · {picked.map((book) => book.title).join(", ")}</p>}
        {results && (
          <>
            {results.books.length === 0 && <p>No Archive books match.</p>}
            <ul className="history-list kindle-picker-results">
              {results.books.map((book) => (
                <li key={book.id} className="history-row">
                  <label>
                    <input type="checkbox" checked={picked.some((item) => item.id === book.id)} onChange={(e) => choose(book, withShift(e))} />
                    {" "}{book.title} · {book.authors.join(", ")}
                  </label>
                  {book.series && !series && <button type="button" className="btn btn-quiet btn-small" onClick={() => showSeries(book.series!)}>Show {book.series}</button>}
                </li>
              ))}
            </ul>
            <Pagination page={results.page} pageSize={results.pageSize} total={results.total} onPage={setPage} />
          </>
        )}
        {purchase.read && <label><input type="checkbox" checked={markRead} onChange={(event) => setMarkRead(event.target.checked)} /> Mark selected unread books Finished</label>}
        {error && <p role="alert">{error}</p>}
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => onClose(false)}>Cancel</button>
          <button type="button" className="btn btn-primary" disabled={busy || !picked.length} onClick={() => void save()}>Confirm match</button>
        </div>
      </div>
    </div>
  );
}
