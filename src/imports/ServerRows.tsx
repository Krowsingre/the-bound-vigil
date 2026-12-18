// Books from servers on the Imports page: one row per book (an audiobook's
// parts are one row), going Queued → Downloading → Adding to Archive → how it
// ended (embre, 13 December). A few files come down at once (Discover ›
// Commune › Connections); each book joins the import queue as it arrives, and
// its row says Added only once the import says it's in. Several "Bring in"s
// each fold under a summary line.

import type { BookPreview, ServerBatch } from "../api/types";
import { api } from "../api";
import { Icon } from "../components/Icon";
import { ProgressBar } from "../components/ProgressBar";
import { formatBytes } from "../settings/controls";
import type { ServerQueue } from "./serverQueue";
import { bookName, bookStage, countsText, serverBooks, stageText, type ServerBook } from "./serverBooks";
import { useImportActions } from "./importActions";
import { ArchiveMatchCover, useArchiveBooks } from "./archiveMatch";

/** How long something took, in words: "45 s", "3 min 20 s", "1 h 5 min". */
export function took(from: string | null, to: string | null): string | null {
  if (!from || !to) return null;
  const s = Math.max(0, Math.round((Date.parse(to) - Date.parse(from)) / 1000));
  if (s < 60) return `${Math.max(1, s)} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`;
  return `${Math.floor(s / 3600)} h${Math.floor((s % 3600) / 60) ? ` ${Math.floor((s % 3600) / 60)} min` : ""}`;
}



/** The book in the Archive a server book looks like, if any. */
function matchOf(stage: ReturnType<typeof bookStage>): string | undefined {
  if (stage.kind === "inArchive") return stage.bookId;
  if (stage.kind === "skipped") return stage.archiveId;
  return undefined;
}

function BookRow({ book, onOpenBook, archive }: { book: ServerBook; onOpenBook: (bookId: string) => void; archive: Map<string, BookPreview> }) {
  const { overridden, addAnyway, deleteImported } = useImportActions();
  const stage = bookStage(book.parts);
  const size = book.parts.reduce((n, f) => n + f.size, 0);
  const t = stageText(stage, size);
  const name = bookName(book, stage);
  const files = book.parts.length > 1 ? ` · ${book.parts.length} files` : "";
  // All of a book's parts at once: stopping an audiobook never adds the parts already down.
  const remove = () => void api.removeServerFiles(book.parts.filter((f) => ["waiting", "downloading", "downloaded", "failed"].includes(f.state)).map((f) => f.id));
  const openDelete = async (bookId: string) => {
    const { books } = await api.getLibrary({
      ids: [bookId], shelf: "all", sort: "title", search: null, formats: [], location: null, page: 0, pageSize: 1, omitFacets: true,
    });
    if (books[0]) await deleteImported(books[0]);
  };
  const matchId = matchOf(stage);
  return (
    <li className={`import-row is-${t.tone === "now" ? "current" : t.tone}${matchId ? " is-match" : ""}`}>
      {matchId ? (
        <ArchiveMatchCover book={archive.get(matchId)} title={stage.kind === "inArchive" ? stage.title : name} />
      ) : (
        <Icon name={t.tone === "bad" ? "warning" : t.tone === "ok" || t.tone === "same" ? "check" : t.tone === "wait" ? "clock" : "download"} size={18} />
      )}
      <div className="import-text">
        <span className="import-name" title={book.parts.map((f) => f.remote).join("\n")}>
          {name}
        </span>
        <span className="import-detail">
          {book.serverName}
          {files} · {t.text}
        </span>
        {stage.kind === "downloading" && <ProgressBar value={stage.size ? stage.done / stage.size : 0} label={`${name} progress`} />}
      </div>
      {(stage.kind === "queued" || stage.kind === "downloading") && (
        <button type="button" className="btn btn-quiet btn-small btn-danger-text" aria-label={`Stop ${name}`} onClick={remove}>
          Stop
        </button>
      )}
      {(stage.kind === "downloadFailed" || stage.kind === "importFailed") && (
        <>
          <button type="button" className="btn btn-quiet" title={stage.kind === "importFailed" ? "Adds the copy already downloaded" : "Downloads it again"}
            onClick={() => void Promise.all(book.parts.filter((f) => f.state === "failed").map((f) => api.retryServerFile(f.id)))}>
            Try again
          </button>
          <button type="button" className="icon-btn" aria-label={`Remove ${name}`} title="Remove" onClick={remove}>
            <Icon name="close" size={16} />
          </button>
        </>
      )}
      {stage.kind === "skipped" && (
        <div className="import-book-actions">
          <button type="button" className="btn btn-quiet" disabled={overridden.has(stage.import)}
            onClick={() => void addAnyway(stage.import, stage.bookId, stage.path, stage.blocked)}>
            {overridden.has(stage.import) ? "Adding…" : "Add anyway"}
          </button>
          {stage.archiveId && archive.has(stage.archiveId) && (
            <button type="button" className="btn btn-quiet" title="Opens the book already in your Archive" onClick={() => onOpenBook(stage.archiveId!)}>
              Read yours
            </button>
          )}
        </div>
      )}
      {stage.kind === "inArchive" && (
        <div className="import-book-actions">
          <button type="button" className="btn btn-quiet" title="Brings it down and adds it, though it looks like a book you have"
            onClick={() => void Promise.all(book.parts.map((f) => api.retryServerFile(f.id)))}>
            Download anyway
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => onOpenBook(stage.bookId)}>
            Read
          </button>
        </div>
      )}
      {(stage.kind === "added" || stage.kind === "already") && stage.bookId && (
        <div className="import-book-actions">
          {stage.kind === "added" && (
            <button type="button" className="btn btn-quiet btn-danger-text" onClick={() => void openDelete(stage.bookId!)}>
              Delete
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={() => onOpenBook(stage.bookId!)}>
            Read
          </button>
        </div>
      )}
    </li>
  );
}

function BookList({ books, onOpenBook }: { books: ServerBook[]; onOpenBook: (bookId: string) => void }) {
  // Covers of the books already in the Archive that these look like.
  const archive = useArchiveBooks(books.flatMap((b) => matchOf(bookStage(b.parts)) ?? []));
  return (
    <ul className="imports-list">
      {books.map((b) => (
        <BookRow key={b.key} book={b} onOpenBook={onOpenBook} archive={archive} />
      ))}
    </ul>
  );
}

export function ServerRows({ queue, onOpenBook, onClearImports }: {
  queue: ServerQueue;
  onOpenBook: (bookId: string) => void;
  /** Clears the import queue's finished rows too: a skipped book's file is kept there for "Add anyway". */
  onClearImports?: () => void;
}) {
  const { view, rows, showMore } = queue;
  const c = view.counts;
  if (c.total === 0 && view.looking.length === 0 && !view.problem) return null;
  const books = serverBooks(rows);
  const batches: ServerBatch[] = view.batches ?? [];
  const moving = c.waiting + c.downloading;
  const clear = async () => {
    onClearImports?.();
    await api.clearServerFinished();
  };
  return (
    <section className="imports-group server-rows" aria-label="From servers">
      <div className="server-rows-head">
        <h3 className="section-label">
          From servers · {c.books} {c.books === 1 ? "book" : "books"}
          {c.downloading > 0 && ` · ${c.downloading} downloading`}
          {c.waiting > 0 && ` · ${c.waiting} queued`}
        </h3>
        <div className="imports-summary-actions">
          {moving > 0 && (
            <button type="button" className="btn btn-quiet btn-danger-text" onClick={() => void api.cancelServerQueue()}>
              Stop all
            </button>
          )}
          {c.booksDone > 0 && (
            <button type="button" className="btn btn-quiet" onClick={() => void clear()}>
              Clear finished
            </button>
          )}
        </div>
      </div>
      {c.total > 0 && (
        <>
          <ProgressBar value={c.bytesTotal ? c.bytesDone / c.bytesTotal : 0} label="Downloaded from servers" />
          <p className="settings-row-hint">
            {formatBytes(c.bytesDone)} of {formatBytes(c.bytesTotal)} downloaded · up to {view.connections} at once (Discover › Commune)
          </p>
        </>
      )}
      {view.looking.map((name, i) => (
        <p key={`${name}-${i}`} className="settings-row-hint" role="status">
          Looking through {name} for what you chose…
        </p>
      ))}
      {view.problem && <p className="form-error">{view.problem.startsWith("new-host-key:") ? "The server's key wasn't trusted, so nothing came down." : view.problem}</p>}
      {batches.length <= 1 ? (
        <>
          {batches[0] && <p className="settings-row-hint server-batch-line">{countsText(batches[0].counts)}</p>}
          <BookList books={books} onOpenBook={onOpenBook} />
        </>
      ) : (
        batches.map((b, i) => {
          const mine = books.filter((x) => x.batch === b.batch);
          const over = b.counts.booksDone >= b.counts.books;
          return (
            <details key={b.batch} className="server-batch" open={!over || i === batches.length - 1}>
              <summary>
                <span className="server-batch-name">{b.serverName}</span>
                <span className="server-batch-line">{countsText(b.counts)}</span>
              </summary>
              {mine.length > 0 ? <BookList books={mine} onOpenBook={onOpenBook} /> : <p className="settings-row-hint">Use Show more below to list these books.</p>}
            </details>
          );
        })
      )}
      {c.total > rows.length && (
        <button type="button" className="btn btn-quiet server-rows-more" onClick={showMore}>
          Show more ({c.total - rows.length} {c.total - rows.length === 1 ? "file" : "files"} not listed yet)
        </button>
      )}
    </section>
  );
}
