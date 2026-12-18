// Imports: books being added, like a downloads page. The newest import's
// books stay listed until cleared, with what happened to each.

import { useEffect, useState } from "react";
import { api, isWeb } from "../api";
import type { BookPreview, ImportResult, ImportsView } from "../api/types";
import { Icon } from "../components/Icon";
import { ProgressBar } from "../components/ProgressBar";
import type { ServerQueue } from "./serverQueue";
import { ServerRows } from "./ServerRows";
import { useImportActions } from "./importActions";
import { LocalSendRows } from "./LocalSendRows";
import { ArchiveMatchCover, archiveMatchText, useArchiveBooks } from "./archiveMatch";
import type { SentFile } from "../api/types";

export function importCounts(view: ImportsView) {
  return { done: view.done, total: view.total, running: view.done < view.total };
}

function size(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(bytes >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

function outcome(result: ImportResult | null): { text: string; tone: "ok" | "same" | "bad" } {
  switch (result?.outcome) {
    case "imported":
      return result.returned ? { text: "Deleted before, added to Previously deleted", tone: "same" } : { text: "Added", tone: "ok" };
    case "skippedDeleted":
      return { text: "Deleted before, skipped", tone: "same" };
    case "skippedBlocked":
      return { text: `Skipped: ${result.author} is ignored`, tone: "same" };
    case "skippedInArchive":
      return { text: archiveMatchText(result.archiveTitle, result.how, undefined, result.format), tone: "same" };
    case "alreadyInLibrary":
      return { text: "Already in your library", tone: "same" };
    case "unsupported":
      return { text: "Not a book format TBV reads", tone: "bad" };
    case "failed":
      return { text: `Couldn't be added: ${result.reason}`, tone: "bad" };
    default:
      return { text: "Done", tone: "ok" };
  }
}

export function Imports({
  view,
  onCancel,
  onClear,
  onImportBooks,
  onImportFolder,
  onOpenBook,
  servers,
  sent = [],
  embedded = false,
  refreshKey = 0,
}: {
  view: ImportsView;
  /** Files coming down from servers, desktop only. */
  servers?: ServerQueue;
  /** Files sent with LocalSend, desktop only. */
  sent?: SentFile[];
  onCancel: () => void;
  onClear: () => void;
  onImportBooks: () => void;
  onImportFolder: () => void;
  onOpenBook: (bookId: string) => void;
  /** Shown inside Attune › Activity, which gives the page its name. */
  embedded?: boolean;
  refreshKey?: number;
}) {
  const { done, total, running } = importCounts(view);
  const { overridden, addAnyway, deleteImported } = useImportActions();
  // Books from servers are listed once, on the server rows (embre, 13 December).
  const ours = (i: { fromServer?: boolean }) => !i.fromServer;
  const current = view.current.filter(ours);
  const waiting = view.waiting.filter(ours);
  const finished = view.finished.filter(ours);
  const onlyServers = total > 0 && total === (view.fromServers ?? 0);
  const [available, setAvailable] = useState<{ ids: string; books: Map<string, BookPreview> } | null>(null);
  const finishedIds = JSON.stringify([...new Set(
    finished.flatMap(({ result }) => result?.outcome === "imported" || result?.outcome === "alreadyInLibrary" ? [result.bookId] : []),
  )]);
  useEffect(() => {
    // Only native builds have the reversible bin. Refresh the visible history
    // against the live library so a binned book is never offered for reading.
    if (isWeb) return;
    const ids = JSON.parse(finishedIds) as string[];
    if (!ids.length) { setAvailable(null); return; }
    let current = true;
    void api.getLibrary({
      ids, shelf: "all", sort: "title", search: null, formats: [], location: null,
      page: 0, pageSize: ids.length, omitFacets: true,
    }).then(({ books }) => {
      if (current) setAvailable({ ids: finishedIds, books: new Map(books.map((book) => [book.id, book])) });
    }, () => undefined);
    return () => { current = false; };
  }, [finishedIds, refreshKey]);
  // The books already in the Archive that skipped books look like, for their covers.
  const archive = useArchiveBooks(finished.flatMap(({ result }) => (result?.outcome === "skippedInArchive" ? [result.archiveId] : [])), refreshKey);
  const deleteHere = (book: BookPreview) => deleteImported(book, () => {
    setAvailable((before) => {
      if (!before) return before;
      const books = new Map(before.books);
      books.delete(book.id);
      return { ...before, books };
    });
  });
  // Whole-import progress counts the books under way by how much of them is read.
  const partly = view.currentBytes ? (view.currentRead / view.currentBytes) * current.length : 0;
  const overall = total ? (done + partly * 0.9) / total : 0;
  const added = view.added;
  const problems = view.failed + view.unsupported;

  return (
    <div className={`imports-page${embedded ? " activity-pane" : " library"}`}>
      <header className={embedded ? "activity-head" : "library-head"}>
        {/* No line under the title (embre, 1 December). */}
        <div>{!embedded && <h1 className="library-title">Imports</h1>}</div>
        <div className="imports-actions">
          <button type="button" className="btn btn-quiet" onClick={onImportFolder}>
            <Icon name="folder" size={16} /> Import folder
          </button>
          <button type="button" className="btn btn-primary" onClick={onImportBooks}>
            <span aria-hidden>+</span> Import books
          </button>
        </div>
      </header>

      <LocalSendRows rows={sent} />
      {servers && <ServerRows queue={servers} onOpenBook={onOpenBook} onClearImports={onClear} />}

      {total === 0 || onlyServers ? (
        sent.length > 0 || (servers && (servers.view.counts.total > 0 || servers.view.looking.length > 0)) ? null : (
        <div className="imports-empty">
          <Icon name="download" size={28} />
          <p>Nothing is being imported. Books you import, or drop on the window, show up here while they're added.</p>
        </div>
        )
      ) : (
        <>
          <section className="imports-summary" aria-live="polite">
            <div className="imports-summary-text">
              <h2>{running ? `Adding ${Math.min(done + 1, total)} of ${total} ${total === 1 ? "book" : "books"}` : `Finished: ${total} ${total === 1 ? "book" : "books"}`}</h2>
              <p className="settings-row-hint">
                {added} added
                {view.returned > 0 && ` (${view.returned} previously deleted, in the Previously deleted collection)`}
                {view.already > 0 && `, ${view.already} already in your library`}
                {view.skippedDeleted > 0 && `, ${view.skippedDeleted} previously deleted and skipped`}
                {view.skippedBlocked > 0 && `, ${view.skippedBlocked} by ignored authors and skipped`}
                {(view.skippedInArchive ?? 0) > 0 && `, ${view.skippedInArchive} already in your Archive as another copy, skipped`}
                {problems > 0 && `, ${problems} couldn't be added`}
                {running && ". You can keep using TBV meanwhile."}
              </p>
            </div>
            <ProgressBar value={running ? overall : 1} label={`${Math.round((running ? overall : 1) * 100)}% imported`} />
            <div className="imports-summary-actions">
              {(view.waitingCount > 0 || view.current.length > 0) && (
                <button type="button" className="btn btn-quiet btn-danger-text" onClick={onCancel}>
                  Stop importing
                </button>
              )}
              {done > 0 && (
                <button type="button" className="btn btn-quiet" onClick={onClear}>
                  Clear finished
                </button>
              )}
            </div>
          </section>

          {current.length > 0 && (
            <section className="imports-group">
              <h3 className="section-label">Now</h3>
              <ul className="imports-list">
                {current.map((i) => (
                  <li key={i.id} className="import-row is-current">
                    <Icon name="download" size={18} />
                    <div className="import-text">
                      <span className="import-name">{i.name}</span>
                      <span className="import-detail">
                        {i.stage === "adding"
                          ? "Copying into your library…"
                          : `Reading ${size(i.bytesRead)} of ${size(i.bytes)}${i.bytes > 5 * 1024 * 1024 ? " (files in a cloud folder may download first)" : ""}`}
                      </span>
                      <ProgressBar value={i.bytes ? i.bytesRead / i.bytes : 0} label={`${i.name} progress`} />
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {waiting.length > 0 && (
            <section className="imports-group">
              <h3 className="section-label">Up next · {view.waitingCount}</h3>
              <ul className="imports-list">
                {waiting.map((i) => (
                  <li key={i.id} className="import-row">
                    <Icon name="clock" size={18} />
                    <div className="import-text">
                      <span className="import-name">{i.name}</span>
                      <span className="import-detail">{size(i.bytes)}</span>
                    </div>
                  </li>
                ))}
              </ul>
              {view.waitingCount > waiting.length && <p className="settings-row-hint">And {view.waitingCount - waiting.length} more.</p>}
            </section>
          )}

          {finished.length > 0 && (
            <section className="imports-group">
              <h3 className="section-label">
                Finished · {done}
                {done > finished.length && ` · latest ${finished.length} shown`}
              </h3>
              <ul className="imports-list">
                {finished.map((i) => {
                  const o = outcome(i.result);
                  const bookId = i.result?.outcome === "imported" || i.result?.outcome === "alreadyInLibrary" ? i.result.bookId : null;
                  const availableBook = bookId ? available?.books.get(bookId) : undefined;
                  const unavailable = bookId !== null && available?.ids === finishedIds && !availableBook;
                  const match = i.result?.outcome === "skippedInArchive" ? i.result : null;
                  const matchBook = match ? archive.get(match.archiveId) : undefined;
                  // Gone from the Archive since (deleted, or in the bin): nothing to open.
                  const matchGone = match !== null && !isWeb && archive.size > 0 && !matchBook;
                  const detail = match ? archiveMatchText(match.archiveTitle, match.how, matchBook, match.format) : o.text;
                  return (
                    <li key={i.id} className={`import-row is-${o.tone}${match ? " is-match" : ""}`}>
                      {match ? <ArchiveMatchCover book={matchBook} title={match.archiveTitle} /> : <Icon name={o.tone === "bad" ? "warning" : "check"} size={18} />}
                      <div className="import-text">
                        <span className="import-name">{i.result && "title" in i.result ? i.result.title : i.name}</span>
                        <span className="import-detail">{unavailable ? `${o.text} · No longer available` : detail}</span>
                      </div>
                      {match ? (
                        <div className="import-book-actions">
                          <button type="button" className="btn btn-quiet" disabled={overridden.has(i.id)} title="Adds this copy too, as its own book"
                            onClick={() => void addAnyway(i.id, match.bookId, match.path, true)}>
                            {overridden.has(i.id) ? "Adding…" : "Add anyway"}
                          </button>
                          {!matchGone && (
                            <button type="button" className="btn btn-quiet" title="Opens the book already in your Archive" onClick={() => onOpenBook(match.archiveId)}>
                              Read yours
                            </button>
                          )}
                        </div>
                      ) : i.result?.outcome === "skippedDeleted" || i.result?.outcome === "skippedBlocked" ? (
                        <button type="button" className="btn btn-quiet" disabled={overridden.has(i.id)}
                          onClick={() => (i.result?.outcome === "skippedDeleted" || i.result?.outcome === "skippedBlocked") && void addAnyway(i.id, i.result.bookId, i.result.path, i.result.outcome === "skippedBlocked")}>
                          {overridden.has(i.id) ? "Adding…" : "Add anyway"}
                        </button>
                      ) : bookId && !unavailable && (
                        <div className="import-book-actions">
                          {i.result?.outcome === "imported" && availableBook && (
                            <button type="button" className="btn btn-quiet btn-danger-text" onClick={() => void deleteHere(availableBook)}>
                              Delete
                            </button>
                          )}
                          <button type="button" className="btn btn-quiet" onClick={() => onOpenBook(bookId)}>
                            Read
                          </button>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
