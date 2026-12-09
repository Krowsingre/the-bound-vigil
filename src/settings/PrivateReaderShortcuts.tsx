import { useEffect, useRef, useState, type FormEvent } from "react";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { isDownloading, tracked, wasStopped } from "../library/cloudDownloads";
import { BACKUP_CHANGED } from "../reader/backupBook";
import { AtRow, AtRows, AtSection, usePhone } from "./attune";

export function PrivateReaderShortcuts() {
  const [revealed, setRevealed] = useState(false);
  if (!api.backupBook || !api.setBackupBook) return null;
  return (
    <AtSection id="private-shortcuts" title="Private shortcuts" startFolded>
      <AtRows>
        <AtRow label="Private reader settings" wide>
          <button className="btn btn-quiet" type="button" aria-expanded={revealed} onClick={() => setRevealed(!revealed)}>
            {revealed ? "Hide" : "Reveal"}
          </button>
        </AtRow>
        {revealed && <BackupBookSetting />}
      </AtRows>
    </AtSection>
  );
}

function BackupBookSetting() {
  const phone = usePhone();
  const [title, setTitle] = useState<string | null>();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<BookPreview[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const searchId = useRef(0);
  useEffect(() => {
    let alive = true;
    void api.backupBook!().then((id) => id ? api.readerBook(id).then((found) => found.book.title) : null)
      .then((name) => { if (alive) setTitle(name); }, () => { if (alive) setTitle(null); });
    return () => { alive = false; };
  }, []);
  async function find(event: FormEvent) {
    event.preventDefault();
    const search = query.trim();
    if (!search || busy) return;
    const request = ++searchId.current;
    setMessage("Searching…");
    setResults(null);
    try {
      const page = await api.getLibrary({
        kind: "books", shelf: "all", sort: "title", search, formats: [],
        location: null, page: 0, pageSize: 25, omitFacets: true,
      }, true);
      if (searchId.current !== request) return;
      setResults(page.books);
      setMessage(page.total > page.books.length ? "Refine the search to see more matches." : "");
    } catch {
      if (searchId.current === request) setMessage("Couldn’t search Archive.");
    }
  }
  async function choose(book: BookPreview | null) {
    if (busy || title === undefined) return;
    if (book) {
      setMessage(book.availability === "local" ? "Saving…" : "Downloading…");
    }
    setBusy(true);
    try {
      if (book && book.availability !== "local") await tracked(book.id, api.downloadBook(book.id));
      await api.setBackupBook!(book?.id ?? null);
      setTitle(book?.title ?? null);
      setResults(null);
      setQuery("");
      setMessage("");
      window.dispatchEvent(new Event(BACKUP_CHANGED));
    } catch (error) {
      setMessage(wasStopped(error) ? "" : "Couldn’t save. Choose a readable Archive ebook available on this device or in your cloud library.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <AtRow label="Backup book" hint={phone ? "Press and hold Home in the reader to switch." : "Press Ctrl + Alt + Shift + Space in the reader to switch and switch back."} wide>
      <div className="private-reader-choice">
        <p>{title === undefined ? "Loading…" : title ?? "None selected"}</p>
        {title && <button className="btn btn-quiet" type="button" disabled={busy} onClick={() => void choose(null)}>Clear</button>}
        <form onSubmit={(event) => void find(event)}>
          <input className="input" type="search" aria-label="Find an Archive ebook" placeholder="Find an Archive ebook" value={query} disabled={busy} onChange={(e) => { ++searchId.current; setQuery(e.target.value); setResults(null); setMessage(""); }} />
          <button className="btn btn-quiet" type="submit" disabled={busy || !query.trim()}>Find</button>
        </form>
        {results && (results.length ? <ul>
          {results.map((book) => <li key={book.id}><button className="btn btn-quiet" type="button" disabled={busy || title === undefined || book.fileUnavailable || isDownloading(book.id)}
            onClick={() => void choose(book)}>{book.title}{book.authors.length > 0 ? ` · ${book.authors.join(", ")}` : ""}</button></li>)}
        </ul> : <p>No matching ebooks.</p>)}
        {message && <p role="status">{message}</p>}
      </div>
    </AtRow>
  );
}
