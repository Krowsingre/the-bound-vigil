// The New in your series smart compendium (embre, 2 December): every book the
// series check found that isn't in the library, by series. A book stays until
// it's added to the library or ignored; ignoring only takes it off here (and
// off Sanctum), and the series page still lists it as missing.

import { useMemo, useState } from "react";
import { api } from "../api";
import { makeBookActions } from "../home/bookActions";
import { useDetailsReturnHere } from "../details/openDetails";
import { PageSwitch } from "../library/Library";
import { Menu } from "../components/Menu";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { useNarrow } from "../lib/useNarrow";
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
import { searchTerms } from "../lib/searchWords";

export const SERIES_NEWS_INFO = {
  name: "Missing from your library",
  badge: "sparkle",
  description: "Books found online in your series that aren't in your library yet.",
};

/** Which half of the page shows: books missing from the library, or books in it to approve. */
/** Words being highlighted to copy: that drag isn't a click on the card. */
const hasSelection = () => !!window.getSelection()?.toString();

export type SeriesNewsTab = "missing" | "approve";

/** The Missing page's sort and layout on a computer (embre, 11 December). */
type NewsSort = "series" | "newest" | "most";
type NewsLayout = "grid" | "list";
const NEWS_SORTS: { value: NewsSort; label: string }[] = [
  { value: "series", label: "Series A–Z" },
  { value: "newest", label: "Newest found" },
  { value: "most", label: "Most missing" },
];
const NEWS_VIEW_KEY = "tbv.seriesNews.view";
const OPEN_KEY = "tbv.seriesNews.open";
function readJson<T>(key: string, fallback: T): T {
  try {
    const v = JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
    return v ?? fallback;
  } catch {
    return fallback;
  }
}
function keepJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Not remembered, then.
  }
}

/**
 * A book's title without its series' name (embre, 11 December): "86--EIGHTY-SIX
 * (Light Novel), Vol. 2" under 86--EIGHTY-SIX shows as "Volume 2". A title
 * that is only the series' name, or doesn't start with it, stays whole.
 */
export function shortTitle(title: string, series: string): string {
  const fold = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
  const words = fold(series);
  if (!words) return title;
  // Walk the title until its folded form has passed the series' name.
  let cut = -1;
  for (let i = 1; i <= title.length; i++) {
    if (fold(title.slice(0, i)) === words && !/[\p{L}\p{N}]/u.test(title[i] ?? "")) {
      cut = i;
      break;
    }
  }
  if (cut < 0) return title;
  let rest = title.slice(cut).replace(/^[\s:,.\-–—]*(\((light novel|manga|novel|graphic novel|comic)\))?[\s:,.\-–—]*/iu, "");
  rest = rest.replace(/^vol(ume)?\.?\s*(?=\d)/iu, "Volume ").replace(/^bk\.?\s*(?=\d)/iu, "Book ").replace(/^#\s*(?=\d)/u, "Book ");
  return rest.trim() || title;
}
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
  search = "",
  onOpenBook,
}: {
  /** Opens a book from a row's menu (Read). */
  onOpenBook?: (bookId: string) => void;
  /** The top bar's search, which searches only this page while it's open (embre, 12 December). */
  search?: string;
  onBack: () => void;
  onOpenSeries: (name: string) => void;
  onChanged?: () => void;
  /** The half to open on: a link (Review in a notice) wins over the one last used. */
  tab?: SeriesNewsTab;
  /** A book to go straight to on For review. */
  focus?: { series: string; bookId: string };
}) {
  const toast = useToast();
  // For review rows get the same book menu as everywhere else (embre, 11
  // December): Edit info, Find info online and the rest, after Approve / Deny.
  const actions = useMemo(
    () => makeBookActions(api, toast, () => onChanged?.(), (id) => onOpenBook?.(id)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toast, onOpenBook],
  );
  // View info from here comes back here, not to the Archive (embre, 11 December).
  useDetailsReturnHere();
  const { shown, ignored } = useLiveSeriesNews();
  const toApprove = matchCount(useSeriesMatches());
  // Missing and For review apart (embre, 10 December; "For review" 11 December), the last one used remembered.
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
  const narrow = useNarrow();
  const [newsView, setNewsView] = useState<{ sort: NewsSort; reverse: boolean; layout: NewsLayout }>(() => {
    const v = readJson<{ sort?: string; reverse?: boolean; layout?: string }>(NEWS_VIEW_KEY, {});
    return {
      sort: NEWS_SORTS.some((x) => x.value === v.sort) ? (v.sort as NewsSort) : "series",
      reverse: v.reverse === true,
      layout: v.layout === "list" ? "list" : "grid",
    };
  });
  const changeNewsView = (change: Partial<typeof newsView>) => {
    const next = { ...newsView, ...change };
    setNewsView(next);
    keepJson(NEWS_VIEW_KEY, next);
  };
  // The series opened, by name: each folds open and shut by its arrow (embre, 11 December).
  const [opened, setOpened] = useState<string[]>(() => readJson<string[]>(OPEN_KEY, []));
  const flipOpen = (series: string) => {
    const next = opened.includes(series) ? opened.filter((n) => n !== series) : [...opened, series];
    setOpened(next);
    keepJson(OPEN_KEY, next);
  };
  const [existing, setExisting] = useState<{ book: SeriesNews; action: ExistingBookAction } | null>(null);
  const seeExisting = (book: SeriesNews, action: ExistingBookAction) => setExisting({ book, action });
  const [chosen, setChosen] = useState<Set<string> | null>(null);
  // Words typed in the top bar: each must be in the series, the title or an author.
  const words = searchTerms(search);
  const matches = (book: SeriesNews) => {
    if (!words.length) return true;
    const text = `${book.series} ${book.title} ${book.authors.join(" ")}`.toLowerCase();
    return words.every((w) => text.includes(w));
  };
  const list = (showIgnored ? ignored : shown).filter(matches);
  // Series A to Z here; Sanctum's row keeps the newest finds first.
  const sortedGroups = groupNews(list).sort((a, b) =>
    narrow || newsView.sort === "series"
      ? bySeriesName(a.series, b.series)
      : newsView.sort === "most"
        ? b.books.length - a.books.length || bySeriesName(a.series, b.series)
        : Math.max(...b.books.map((x) => Date.parse(x.foundAt) || 0)) - Math.max(...a.books.map((x) => Date.parse(x.foundAt) || 0)),
  );
  const groups = !narrow && newsView.reverse ? sortedGroups.reverse() : sortedGroups;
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
          {narrow ? (
            <span className="book-title">{book.title}</span>
          ) : (
            // Only what tells it apart from the series' name, with its own ••• (embre, 11 December).
            <span className="series-news-card-title">
              <span className="book-title" title={book.title}>{shortTitle(book.title, book.series)}</span>
              {!chosen && (
                <Menu
                  label={`More for ${book.title}`}
                  className="icon-btn icon-btn-s"
                  trigger={<Icon name="more" size={16} />}
                  items={() => missingMenu(book, toast, { news: book, onOpenSeries: () => onOpenSeries(book.series), onExisting: (action) => seeExisting(book, action) })}
                />
              )}
            </span>
          )}
          <span className="book-author">{bookNumber(book) || "No number"} · Not in your library</span>
        </div>
      </li>
    );
  };

  return (
    <div className="collection-view series-news-view">
      {!narrow ? (
        // The big title alone, and the small switch with counts beside it (embre, 11 December).
        <header className="library-head is-stacked">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={14} /> Compendium
          </button>
          <div className="library-title-row">
            <h1 className="library-title">{SERIES_NEWS_INFO.name}</h1>
            <PageSwitch<SeriesNewsTab>
              label="Missing books or books for review"
              value={tab}
              options={[
                { value: "missing", label: "Missing", count: shown.length },
                { value: "approve", label: "For review", count: toApprove },
              ]}
              onChange={setTab}
            />
          </div>
        </header>
      ) : (
      <>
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
            {bookCount(shown.length)} · Smart List
          </p>
          <p className="collection-hero-description">{SERIES_NEWS_INFO.description}</p>
        </div>
      </header>

      <div className="series-news-switch">
        <PageSwitch<SeriesNewsTab>
          label="Missing books or books for review"
          value={tab}
          options={[
            { value: "missing", label: `Missing (${shown.length.toLocaleString()})` },
            { value: "approve", label: `For review (${toApprove.toLocaleString()})` },
          ]}
          onChange={setTab}
        />
      </div>
      </>
      )}

      {tab === "approve" ? (
        <SeriesMatchesAll onOpenSeries={onOpenSeries} onChanged={onChanged} focus={focus} search={search} actions={actions} />
      ) : (
      <>
      <div className="collection-view-tools">
        <p className="muted">
          {showIgnored ? "Books you ignored. They're still listed as missing on their series' pages." : "A book stays here until it's in your library or you ignore it."}
        </p>
        <div className="compendium-tools">
          {!narrow && (
            <>
              <Menu
                label={`Sort by ${NEWS_SORTS.find((x) => x.value === newsView.sort)?.label ?? ""}`}
                className="toolbar-button"
                trigger={<><SortIcon reversed={newsView.reverse} className="toolbar-icon" /> <Icon name="chevronDown" size={12} className="toolbar-chevron" /></>}
                items={() => sortEntries(NEWS_SORTS, newsView.sort, newsView.reverse, (sort, reverse) => changeNewsView({ sort, reverse }))}
              />
              <div className="layout-switch" role="radiogroup" aria-label="Layout">
                {(
                  [
                    ["grid", "Grid", "grid"],
                    ["list", "List", "list"],
                  ] as const
                ).map(([value, label, icon]) => (
                  <button key={value} type="button" role="radio" aria-checked={newsView.layout === value} aria-label={label} title={label}
                    className={newsView.layout === value ? "is-active" : undefined} onClick={() => changeNewsView({ layout: value })}>
                    <Icon name={icon} size={16} />
                  </button>
                ))}
              </div>
            </>
          )}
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
          <span className="select-count">{chosen.size ? `${chosen.size.toLocaleString()} selected` : "Click books to select them"}</span>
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
          <h2>{words.length ? `Nothing matches “${search.trim()}”` : showIgnored ? "No ignored books" : "Nothing missing from your library"}</h2>
          <p className="muted">
            {showIgnored ? "Books you ignore show here." : "When the series check finds a book in one of your series that you don't have, it shows here."}
          </p>
        </div>
      ) : !narrow ? (
        // Each series a row that folds open by its arrow, only here (embre, 11 December).
        <div className="series-fold-list">
          {groups.map(({ series, books }) => {
            const open = opened.includes(series) || !!chosen;
            const author = books.find((b) => b.authors.length)?.authors[0] ?? "";
            return (
              <section key={series} className={`series-fold${open ? " is-open" : ""}`} aria-label={series}>
                <div className="series-fold-row" {...(showIgnored ? {} : holdForMenu(series, () => stackMenu(books, () => onOpenSeries(series), seeExisting)))}>
                  <button type="button" className="series-fold-arrow" aria-expanded={open} aria-label={open ? `Fold ${series}` : `Open ${series}`}
                    onClick={() => (chosen ? toggle(books.map(newsId)) : flipOpen(series))}>
                    <Icon name={open ? "chevronDown" : "chevronRight"} size={16} />
                  </button>
                  <button type="button" className="series-fold-name" onClick={() => (chosen ? toggle(books.map(newsId)) : flipOpen(series))}
                    onDoubleClick={() => !chosen && onOpenSeries(series)}>
                    <span className="series-fold-title">{series}</span>
                    {author && <span className="muted">{author}</span>}
                  </button>
                  <span className="series-fold-count muted num">{books.length.toLocaleString()} missing</span>
                  <button type="button" className="btn btn-quiet btn-small" onClick={() => onOpenSeries(series)}>
                    Open series
                  </button>
                </div>
                {open && (newsView.layout === "grid" ? (
                  <ul className="shelf series-news-shelf">{books.map(card)}</ul>
                ) : (
                  <ul className="series-news-lines">{books.map(card)}</ul>
                ))}
              </section>
            );
          })}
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
