// The Coming soon smart compendium (embre, 4 December): every book Watching
// found, opened from Sanctum's View all. Clear lives here now, not on Sanctum;
// a book also leaves when it's in the library or ignored.

import { useState } from "react";
import { holdForMenu } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { WatchCover, watchNewsMenu } from "../home/WatchNewsRow";
import { clearWatchNews, ignoreWatchResult, restoreWatchNews, useWatch, whenLine, type WatchNews } from "../library/watchList";
import { authorLine } from "../lib/format";
import { Badge } from "./badges";
import { useNarrow } from "../lib/useNarrow";
import { bookCount } from "./collectionInfo";
import { searchTerms } from "../lib/searchWords";

export const WATCH_NEWS_INFO = {
  name: "Coming soon",
  badge: "hourglass",
  description: "Books just out or on the way from the authors, series and books you watch.",
} as const;

export function WatchNewsView({ onBack, onOpenLink, search = "" }: { onBack: () => void; onOpenLink?: (url: string) => void; search?: string }) {
  const toast = useToast();
  const narrow = useNarrow();
  const { news } = useWatch();
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const everything = [...news].sort((a, b) => b.foundAt.localeCompare(a.foundAt));
  // The top bar's search searches only this page while it's open (embre, 12 December).
  const words = searchTerms(search);
  const list = words.length
    ? everything.filter((n) => words.every((w) => `${n.title} ${n.authors.join(" ")} ${n.inSeries ?? ""}`.toLowerCase().includes(w)))
    : everything;
  const allKeys = list.map((n) => n.key);
  const allChosen = !!chosen && allKeys.length > 0 && allKeys.every((k) => chosen.has(k));
  const toggle = (key: string) =>
    setChosen((was) => {
      const next = new Set(was);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  // Cleared books can come back from the toast, in case of a slip.
  const takeOff = (books: WatchNews[]) => {
    if (!books.length) return;
    clearWatchNews(books.length === everything.length ? undefined : books.map((b) => b.key));
    toast(books.length === everything.length ? "Coming soon cleared." : `Took ${bookCount(books.length)} off Coming soon.`, { label: "Undo", run: () => restoreWatchNews(books) });
    setChosen(null);
  };
  const ignore = (books: WatchNews[]) => {
    for (const b of books) ignoreWatchResult(b);
    toast(`Ignored ${bookCount(books.length)}. They won't show again.`);
    setChosen(null);
  };

  const card = (book: WatchNews) => {
    const on = !!chosen?.has(book.key);
    return (
      <li key={book.key} className={on ? "is-selected" : undefined} {...holdForMenu(book.title, () => watchNewsMenu(book, toast, onOpenLink))}>
        <button
          type="button"
          className="shelf-book"
          aria-pressed={chosen ? on : undefined}
          title={chosen ? undefined : `${book.title}, not in your library`}
          disabled={!chosen && (!book.link || !onOpenLink)}
          onClick={() => (chosen ? toggle(book.key) : book.link && onOpenLink?.(book.link))}
        >
          <span className="series-news-cover">
            <WatchCover book={book} />
            {chosen && (
              <span className={`select-mark${on ? " is-on" : ""}`} aria-hidden>
                {on && <Icon name="check" size={14} />}
              </span>
            )}
          </span>
          <span className="book-title">{book.title}</span>
          <span className="book-author">{[authorLine(book.authors), whenLine(book)].filter(Boolean).join(" · ")}</span>
        </button>
      </li>
    );
  };

  return (
    <div className="collection-view series-news-view watch-news-view">
      {!narrow ? (
        // The big title alone, as on the Archive (embre, 11 December).
        <header className="library-head is-stacked">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={14} /> Compendium
          </button>
          <div className="library-title-row">
            <h1 className="library-title">{WATCH_NEWS_INFO.name}</h1>
          </div>
        </header>
      ) : (
      <header className="collection-hero is-plain">
        <div className="collection-hero-text">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={14} /> Collections
          </button>
          <h1>
            <Badge name={WATCH_NEWS_INFO.badge} size={28} />
            {WATCH_NEWS_INFO.name}
          </h1>
          <p className="collection-hero-meta">{bookCount(list.length)} · Smart List</p>
          <p className="collection-hero-description">{WATCH_NEWS_INFO.description}</p>
        </div>
      </header>
      )}

      <div className="collection-view-tools">
        <p className="muted">A book stays here until it's in your library, you take it off, or you clear the list.</p>
        {list.length > 0 && (
          <div className="compendium-tools">
            <button type="button" className="btn btn-quiet" aria-pressed={!!chosen} onClick={() => setChosen(chosen ? null : new Set())}>
              <Icon name="check" size={16} /> {chosen ? "Done" : "Select"}
            </button>
            {!chosen && (
              <button type="button" className="btn btn-quiet" onClick={() => takeOff(list)}>
                <Icon name="close" size={16} /> Clear
              </button>
            )}
          </div>
        )}
      </div>

      {chosen && (
        <div className="select-bar" role="toolbar" aria-label="Change many books">
          <span className="select-count">{chosen.size ? `${chosen.size.toLocaleString()} selected` : "Click books to select them"}</span>
          <span className="select-actions">
            <button type="button" className="btn btn-primary" disabled={!chosen.size} onClick={() => takeOff(list.filter((b) => chosen.has(b.key)))}>
              <Icon name="close" size={16} /> Take off
            </button>
            <button type="button" className="btn btn-quiet" disabled={!chosen.size} onClick={() => ignore(list.filter((b) => chosen.has(b.key)))}>
              <Icon name="eyeOff" size={16} /> Ignore
            </button>
            <label className="select-all">
              <input type="checkbox" checked={allChosen} onChange={(e) => setChosen(e.target.checked ? new Set(allKeys) : new Set())} />
              Select all
            </label>
          </span>
        </div>
      )}

      {list.length === 0 ? (
        <div className="library-empty">
          <h2>{words.length ? `Nothing matches “${search.trim()}”` : "Nothing coming soon"}</h2>
          <p className="muted">When an author, series or book you watch has a new book out or on the way, it shows here.</p>
        </div>
      ) : (
        <ul className="shelf series-news-shelf">{list.map(card)}</ul>
      )}
    </div>
  );
}
