// The New in your series smart compendium (embre, 2 December): every book the
// series check found that isn't in the library, by series. A book stays until
// it's added to the library or ignored; ignoring only takes it off here (and
// off Sanctum), and the series page still lists it as missing.

import { useState } from "react";
import { holdForMenu } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { NewsCover, bookNumber, groupNews, stackMenu } from "../home/SeriesNewsRow";
import { ExistingSeriesBook, type ExistingBookAction } from "../library/ExistingSeriesBook";
import { missingMenu } from "../library/missingMenu";
import { SeriesMatchesAll } from "../library/SeriesMatchesAll";
import { ignoreSeriesNews, newsId, useLiveSeriesNews, type SeriesNews } from "../library/seriesCheck";
import { Badge } from "./badges";
import { bookCount } from "./collectionInfo";

export const SERIES_NEWS_INFO = {
  name: "Missing from your library",
  badge: "sparkle",
  description: "Books found online in your series that aren't in your library yet.",
};

export function SeriesNewsView({ onBack, onOpenSeries, onChanged }: { onBack: () => void; onOpenSeries: (name: string) => void; onChanged?: () => void }) {
  const toast = useToast();
  const { shown, ignored } = useLiveSeriesNews();
  const [showIgnored, setShowIgnored] = useState(false);
  const [existing, setExisting] = useState<{ book: SeriesNews; action: ExistingBookAction } | null>(null);
  const seeExisting = (book: SeriesNews, action: ExistingBookAction) => setExisting({ book, action });
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const list = showIgnored ? ignored : shown;
  const groups = groupNews(list);
  const toggle = (ids: string[]) =>
    setChosen((was) => {
      const next = new Set(was);
      const on = ids.some((id) => !next.has(id));
      for (const id of ids) on ? next.add(id) : next.delete(id);
      return next;
    });
  const act = (ignore: boolean) => {
    if (!chosen?.size) return;
    ignoreSeriesNews(chosen, ignore);
    toast(ignore ? `Ignored ${bookCount(chosen.size)}.` : `${bookCount(chosen.size)} back in Missing from your library.`);
    setChosen(null);
  };
  const allIds = list.map(newsId);
  const allChosen = !!chosen && allIds.length > 0 && allIds.every((id) => chosen.has(id));

  const card = (book: SeriesNews) => {
    const id = newsId(book);
    const on = !!chosen?.has(id);
    return (
      <li
        key={id}
        className={on ? "is-selected" : undefined}
        // Right-click, or a held finger on a phone or iPad (embre, 3 December).
        {...holdForMenu(book.title, () => missingMenu(book, toast, { news: book, onOpenSeries: () => onOpenSeries(book.series), onExisting: (action) => seeExisting(book, action) }))}
      >
        <button
          type="button"
          className="shelf-book"
          aria-pressed={chosen ? on : undefined}
          title={chosen ? undefined : `${book.title}, not in your library`}
          onClick={() => (chosen ? toggle([id]) : onOpenSeries(book.series))}
        >
          <span className="series-news-cover">
            <NewsCover book={book} />
            {chosen && (
              <span className={`select-mark${on ? " is-on" : ""}`} aria-hidden>
                {on && <Icon name="check" size={14} />}
              </span>
            )}
          </span>
          <span className="book-title">{book.title}</span>
          <span className="book-author">{bookNumber(book) || "No number"} · Not in your library</span>
        </button>
      </li>
    );
  };

  return (
    <div className="collection-view series-news-view">
      <header className="collection-hero is-plain">
        <div className="collection-hero-text">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={14} /> Collections
          </button>
          <h1>
            <Badge name={SERIES_NEWS_INFO.badge} size={28} />
            {SERIES_NEWS_INFO.name}
          </h1>
          <p className="collection-hero-meta">
            {bookCount(shown.length)} · Smart collection
          </p>
          <p className="collection-hero-description">{SERIES_NEWS_INFO.description}</p>
        </div>
      </header>

      <div className="collection-view-tools">
        <p className="muted">
          {showIgnored ? "Books you ignored. They're still listed as missing on their series' pages." : "A book stays here until it's in your library or you ignore it."}
        </p>
        <div className="compendium-tools">
          {(ignored.length > 0 || showIgnored) && (
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => {
                setShowIgnored((s) => !s);
                setChosen(null);
              }}
            >
              <Icon name={showIgnored ? "eye" : "eyeOff"} size={16} /> {showIgnored ? "Back to new books" : `Ignored (${ignored.length})`}
            </button>
          )}
          {list.length > 0 && (
            <button type="button" className="btn btn-quiet" aria-pressed={!!chosen} onClick={() => setChosen(chosen ? null : new Set())}>
              <Icon name="check" size={16} /> {chosen ? "Done" : "Select"}
            </button>
          )}
        </div>
      </div>

      {chosen && (
        <div className="select-bar" role="toolbar" aria-label="Change many books">
          <span className="select-count">{chosen.size ? `${chosen.size} chosen` : "Click books to choose them"}</span>
          <span className="select-actions">
            <button type="button" className="btn btn-primary" disabled={!chosen.size} onClick={() => act(!showIgnored)}>
              <Icon name={showIgnored ? "eye" : "eyeOff"} size={16} /> {showIgnored ? "Stop ignoring" : "Ignore"}
            </button>
            <label className="select-all">
              <input type="checkbox" checked={allChosen} onChange={(e) => setChosen(e.target.checked ? new Set(allIds) : new Set())} />
              Select all
            </label>
          </span>
        </div>
      )}

      {/* Books already here that may belong to one of the series, to approve in one place (embre, 10 December). */}
      {!showIgnored && !chosen && <SeriesMatchesAll onOpenSeries={onOpenSeries} onChanged={onChanged} />}

      {list.length === 0 ? (
        <div className="library-empty">
          <h2>{showIgnored ? "No ignored books" : "Nothing missing from your library"}</h2>
          <p className="muted">
            {showIgnored ? "Books you ignore show here." : "When the series check finds a book in one of your series that you don't have, it shows here."}
          </p>
        </div>
      ) : (
        groups.map(({ series, books }) => (
          <section key={series} className="series-news-group" aria-label={series}>
            <div className="section-head">
              <button
                type="button"
                className="series-news-name"
                onClick={() => (chosen ? toggle(books.map(newsId)) : onOpenSeries(series))}
                {...(showIgnored ? {} : holdForMenu(series, () => stackMenu(books, () => onOpenSeries(series), seeExisting)))}
              >
                <h2>{series}</h2>
                <span className="muted">{bookCount(books.length)}</span>
                {!chosen && <Icon name="chevronRight" size={16} />}
              </button>
            </div>
            <ul className="shelf series-news-shelf">{books.map(card)}</ul>
          </section>
        ))
      )}
      {existing && <ExistingSeriesBook listing={existing.book} action={existing.action} onClose={() => setExisting(null)} />}
    </div>
  );
}
