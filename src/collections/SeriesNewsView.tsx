// The New in your series smart compendium (embre, 2 December): every book the
// series check found that isn't in the library, by series. A book stays until
// it's added to the library or ignored; ignoring only takes it off here (and
// off Sanctum), and the series page still lists it as missing.

import { useState } from "react";
import { PageSwitch } from "../library/Library";
import { holdForMenu } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { NewsCover, bookNumber, groupNews, stackMenu } from "../home/SeriesNewsRow";
import { ExistingSeriesBook, type ExistingBookAction } from "../library/ExistingSeriesBook";
import { missingMenu } from "../library/missingMenu";
import { SeriesMatchesAll } from "../library/SeriesMatchesAll";
import { bySeriesName, ignoreSeriesNews, matchCount, newsId, useLiveSeriesNews, useSeriesMatches, type SeriesNews } from "../library/seriesCheck";
import { Badge } from "./badges";
import { bookCount } from "./collectionInfo";

export const SERIES_NEWS_INFO = {
  name: "Missing from your library",
  badge: "sparkle",
  description: "Books found online in your series that aren't in your library yet.",
};

/** Which half of the page shows: books missing from the library, or books in it to approve. */
/** Words being highlighted to copy: that drag isn't a click on the card. */
const hasSelection = () => !!window.getSelection()?.toString();

export type SeriesNewsTab = "missing" | "approve";
const TAB_KEY = "tbv.seriesNews.tab";
const rememberedTab = (): SeriesNewsTab | null => {
  try {
    const t = localStorage.getItem(TAB_KEY);
    return t === "missing" || t === "approve" ? t : null;
  } catch {
    return null;
  }
};

export function SeriesNewsView({
  onBack,
  onOpenSeries,
  onChanged,
  tab: askedTab,
  focus,
}: {
  onBack: () => void;
  onOpenSeries: (name: string) => void;
  onChanged?: () => void;
  /** The half to open on: a link (Review in a notice) wins over the one last used. */
  tab?: SeriesNewsTab;
  /** A book to go straight to on To approve. */
  focus?: { series: string; bookId: string };
}) {
  const toast = useToast();
  const { shown, ignored } = useLiveSeriesNews();
  const toApprove = matchCount(useSeriesMatches());
  // Missing and To approve apart (embre, 10 December), the last one used remembered.
  const [tab, setTabState] = useState<SeriesNewsTab>(() => (focus ? "approve" : askedTab ?? rememberedTab() ?? (shown.length || !toApprove ? "missing" : "approve")));
  const setTab = (next: SeriesNewsTab) => {
    setTabState(next);
    setChosen(null);
    try {
      localStorage.setItem(TAB_KEY, next);
    } catch {
      // Not remembered, then.
    }
  };
  const [showIgnored, setShowIgnored] = useState(false);
  const [existing, setExisting] = useState<{ book: SeriesNews; action: ExistingBookAction } | null>(null);
  const seeExisting = (book: SeriesNews, action: ExistingBookAction) => setExisting({ book, action });
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  const list = showIgnored ? ignored : shown;
  // Series A to Z here; Sanctum's row keeps the newest finds first.
  const groups = groupNews(list).sort((a, b) => bySeriesName(a.series, b.series));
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
        // While choosing, a click anywhere on the card chooses it.
        onClick={chosen ? () => !hasSelection() && toggle([id]) : undefined}
        // Right-click, or a held finger on a phone or iPad (embre, 3 December).
        {...holdForMenu(book.title, () => missingMenu(book, toast, { news: book, onOpenSeries: () => onOpenSeries(book.series), onExisting: (action) => seeExisting(book, action) }))}
      >
        <div className="shelf-book">
          {/* The cover does the click; the title and the rest can be selected and copied (embre, 10 December). */}
          <button
            type="button"
            className="shelf-book-cover"
            aria-pressed={chosen ? on : undefined}
            aria-label={chosen ? `Choose ${book.title}` : `Open the ${book.series} series`}
            title={chosen ? undefined : `${book.title}, not in your library`}
            onClick={(e) => {
              e.stopPropagation();
              if (chosen) toggle([id]);
              else onOpenSeries(book.series);
            }}
          >
            <span className="series-news-cover">
              <NewsCover book={book} />
              {chosen && (
                <span className={`select-mark${on ? " is-on" : ""}`} aria-hidden>
                  {on && <Icon name="check" size={14} />}
                </span>
              )}
            </span>
          </button>
          <span className="book-title">{book.title}</span>
          <span className="book-author">{bookNumber(book) || "No number"} · Not in your library</span>
        </div>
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

      <div className="series-news-switch">
        <PageSwitch<SeriesNewsTab>
          label="Missing books or books to approve"
          value={tab}
          options={[
            { value: "missing", label: `Missing (${shown.length.toLocaleString()})` },
            { value: "approve", label: `To approve (${toApprove.toLocaleString()})` },
          ]}
          onChange={setTab}
        />
      </div>

      {tab === "approve" ? (
        <SeriesMatchesAll onOpenSeries={onOpenSeries} onChanged={onChanged} focus={focus} />
      ) : (
      <>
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
      </>
      )}
      {existing && <ExistingSeriesBook listing={existing.book} action={existing.action} onClose={() => setExisting(null)} />}
    </div>
  );
}
