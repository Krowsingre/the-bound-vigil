import { useEffect, useRef, useState, type ReactNode } from "react";
import { useDetailsEdited } from "../lib/useDetailsEdited";
import { api } from "../api";
import type { BookPreview, MissingBook, SeriesMatch, SeriesReview } from "../api/types";
import { bulkPlaces, placeChanges } from "../details/SeriesEditor";
import { BookCover } from "../components/BookCover";
import { CoverZoom } from "../components/CoverZoom";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { authorLine } from "../lib/format";
import { holdForMenu, openContextMenuAt } from "../components/ContextMenu";
import { useExpandCover } from "../components/CoverZoom";
import { askMarkOmnibus } from "../details/openDetails";
import type { MenuEntry } from "../components/Menu";
import { missingMenu } from "./missingMenu";
import { bookMenu, type BookActions } from "../home/bookActions";
import { showBookDetails } from "../details/openDetails";
import { previewCover } from "../components/CoverPreview";
import { approveSeriesMatches, denySeriesMatches, lookForSeriesMatches, settleImportedSeriesNews, settleSeriesNews, useSeriesNews, type SeriesNews } from "./seriesCheck";
import { canWatch, isWatchingBook, unwatchBook, useWatch, watchBook } from "./watchList";
import { SearchBox } from "../components/SearchBox";
import { ExistingSeriesBook, type ExistingBookAction } from "./ExistingSeriesBook";

const number = (n: number | null) => (n === null ? null : `Book ${n}`);

/**
 * A suggestion's short label (embre, 11 December): what it changes, what the
 * book says now and what TBV proposes, e.g. "Volume number missing ·
 * Suggested: Book 2". The evidence it has goes on the line below.
 */
export function matchLabel(m: SeriesMatch, series: string): string {
  const suggested = [series, number(m.position)].filter(Boolean).join(" ");
  if (m.kind === "omnibus" || m.omnibus || m.end != null) return "Possible omnibus";
  if (m.kind === "noNumber") return `Volume number missing · Suggested: ${number(m.position) ?? "a number"}`;
  if (m.kind === "otherSeries" || m.yours?.length) return `Different series suggested · Yours: ${(m.yours ?? m.replace ?? []).join(", ") || "another series"} · Suggested: ${suggested}`;
  return `Series missing · Suggested: ${suggested}`;
}

export interface SeriesState {
  review: SeriesReview | null;
  busy: boolean;
  /** Looks the series up online for the books missing here. */
  find: () => void;
  run: (work: () => Promise<SeriesReview>, changed?: boolean) => Promise<void>;
}

/** A series' check for missing books, shared by its Find button and its panel. */
export function useSeriesReview(name: string | null, author: string, refreshKey: number, onChanged: () => void): SeriesState {
  const toast = useToast();
  const [review, setReview] = useState<SeriesReview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setReview(null);
    if (!name) return;
    let current = true;
    api.seriesReview(name).then(
      (r) => current && setReview(r),
      () => current && setReview(null),
    );
    return () => {
      current = false;
    };
  }, [name, refreshKey]);
  // A book fixed by hand in Edit info: its row goes, or changes, at once.
  const edits = useDetailsEdited();
  useEffect(() => {
    if (!name || !edits) return;
    let current = true;
    api.seriesReview(name).then((r) => current && setReview(r), () => undefined);
    return () => {
      current = false;
    };
  }, [name, edits]);

  const run = async (work: () => Promise<SeriesReview>, changed = false) => {
    setBusy(true);
    try {
      setReview(await work());
      if (changed) onChanged();
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  // A series looked up before 0.195 has no pages for its missing books: looked up
  // again quietly once when it's opened, so they can be opened in Nexus.
  const lookedFor = useRef(new Set<string>());
  useEffect(() => {
    if (!name || !review || review.name !== name.trim() || !review.checkedAt || lookedFor.current.has(name)) return;
    if (!review.missing.some((m) => m.source !== "you" && !m.links?.length)) return;
    lookedFor.current.add(name);
    let current = true;
    api.findSeriesBooks(name, author).then(
      (r) => current && setReview(r),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [name, author, review]);
  // A list just found may hold books already in the library under other details: Might be in your series follows.
  const find = () => void (name && run(() => api.findSeriesBooks(name, author)).then(() => lookForSeriesMatches({ quiet: true })));
  return { review, busy, run, find };
}

/** The series' Find missing books button. */
export function FindMissingButton({ state }: { state: SeriesState }) {
  // Shown at once, before the series' saved list has loaded: it never waits to appear.
  return (
    <button type="button" className="btn btn-quiet" disabled={state.busy} onClick={state.find}>
      <Icon name="search" size={16} /> {state.busy ? "Looking…" : state.review?.checkedAt ? "Check again" : "Find missing books"}
    </button>
  );
}

/**
 * Shown under a series: the books of it that aren't in the library (found
 * online, or added by hand), and books in the library that probably belong
 * to it, for Approve or Deny. Books already here aren't listed again.
 * Its Find button sits with the series' other buttons, unless `withFind`.
 */
export function SeriesPanel({
  name,
  author,
  refreshKey,
  onChanged,
  state: given,
  withFind = false,
  actions,
}: {
  name: string;
  /** Narrows the online search. */
  author: string;
  refreshKey: number;
  /** Books' details changed, so the books shown need loading again. */
  onChanged: () => void;
  /** The check, when the page holds it (its Find button is elsewhere). */
  state?: SeriesState;
  withFind?: boolean;
  /** The page's book actions, for the books' usual menus. */
  actions?: BookActions;
}) {
  const own = useSeriesReview(given ? null : name, author, refreshKey, onChanged);
  const { review, busy, run } = given ?? own;
  const [showHidden, setShowHidden] = useState(false);
  const [showRemoved, setShowRemoved] = useState(false);
  // Adding a book: one the list is missing, or one already in the Archive (embre, 2 December).
  const [adding, setAdding] = useState<null | "missing" | { title: string; position: number | null }>(null);
  // "Already in my Archive": the listed book the person says they have (embre, 18 December).
  const [existing, setExisting] = useState<{ book: SeriesNews; action: ExistingBookAction } | null>(null);
  const listingOf = (m: MissingBook): SeriesNews =>
    newsFor.get(m.key) ?? { series: name, key: m.key, title: m.title, position: m.position, authors: m.authors, coverUrl: m.coverUrl, foundAt: "", links: m.links };
  const addFromArchive = (book: BookPreview, position: number | null) =>
    void run(async () => {
      await api.editDetails([book.id], placeChanges(bulkPlaces(book, name, position, true)));
      return api.seriesReview(name);
    }, true).then(() => {
      setAdding(null);
      // It's in the library now: off New in your series.
      void settleImportedSeriesNews(book.id).then(() => settleSeriesNews()).then(() => lookForSeriesMatches({ quiet: true }));
    });
  // Books the series check found (New in your series), marked New here until
  // they're in the library or ignored (embre, 2 December).
  const toast = useToast();
  const { news } = useSeriesNews();
  const newsFor = new Map<string, SeriesNews>(news.filter((n) => n.series === name).map((n) => [n.key, n]));

  if (!review) return null;
  // Nothing to show until it has looked, or found a book that may belong.
  if (!withFind && !review.checkedAt && review.missing.length === 0 && review.matches.length === 0) return null;
  // A book said not to be in the series shows only with Show removed, even when hidden too.
  const visible = review.missing.filter((m) => (m.removed ? showRemoved : showHidden || !m.hidden));
  const hiddenCount = review.missing.filter((m) => m.hidden && !m.removed).length;
  const removedCount = review.missing.filter((m) => m.removed).length;
  const readCount = review.missing.filter((m) => m.read && !m.hidden && !m.removed).length;
  const stillMissing = review.missing.filter((m) => !m.removed).length;
  const approve = (matches: SeriesMatch[], replace?: string | null) => void run(() => approveSeriesMatches(name, matches, replace), true);
  const deny = (matches: SeriesMatch[]) => void run(() => denySeriesMatches(name, matches));

  return (
    <section className="series-panel" aria-label={`The ${name} series`}>
      <header className="series-head">
        <div>
          <strong>{name}</strong>
          <span className="muted">
            {review.checkedAt
              ? `You have ${review.owned} of the ${review.listed} books listed online${readCount ? ` · ${readCount} more read elsewhere` : ""}`
              : review.missing.length || review.matches.length
                ? "Books of this series that aren't in your library yet."
                : `${review.owned} ${review.owned === 1 ? "book" : "books"} here. Find out which ones you're missing.`}
          </span>
        </div>
        {withFind && <FindMissingButton state={given ?? own} />}
      </header>

      <SeriesMatches series={name} matches={review.matches} busy={busy} onApprove={approve} onDeny={deny}
        onMarkOmnibus={(m) => markOmnibus(name, m, () => void run(() => api.seriesReview(name), true).then(() => lookForSeriesMatches({ quiet: true })))} actions={actions} />

      {review.checkedAt && stillMissing === 0 && <p className="muted series-done">You have every book in the list.</p>}
      {(review.missing.length > 0 || review.checkedAt) && (
        <div className="series-missing">
          <div className="series-sub">
            <strong>Missing from your library</strong>
            <span className="series-sub-actions">
              {hiddenCount > 0 && (
                <button type="button" className="view-all" onClick={() => setShowHidden((s) => !s)}>
                  {showHidden ? "Leave hidden ones out" : `Show ${hiddenCount} hidden`}
                </button>
              )}
              {removedCount > 0 && (
                <button type="button" className="view-all" onClick={() => setShowRemoved((s) => !s)}>
                  {showRemoved ? "Leave removed ones out" : `Show ${removedCount} removed`}
                </button>
              )}
              {adding ? (
                <button type="button" className="view-all" onClick={() => setAdding(null)}>
                  Cancel
                </button>
              ) : (
                <>
                  <button type="button" className="view-all" onClick={() => setAdding("missing")}>
                    Add missing book
                  </button>
                  <button type="button" className="view-all" onClick={() => setAdding({ title: "", position: null })}>
                    Add book from Archive
                  </button>
                </>
              )}
            </span>
          </div>
          {adding === "missing" && (
            <AddMissing
              busy={busy}
              onAdd={(title, position) =>
                void run(() => api.addSeriesBook(name, title, position, author ? [author] : [])).then(() => setAdding(null))
              }
            />
          )}
          {adding && adding !== "missing" && (
            <AddFromArchive key={`${adding.title}|${adding.position}`} series={name} busy={busy} title={adding.title} position={adding.position} onAdd={addFromArchive} />
          )}
          {visible.length > 0 && (
            <ul className="missing-row">
              {visible.map((m) => (
                <MissingCard
                  key={m.key}
                  book={m}
                  series={name}
                  isNew={!!newsFor.get(m.key) && !newsFor.get(m.key)?.ignored}
                  busy={busy}
                  onExisting={api.linkSeriesBook && !m.removed ? () => setExisting({ book: listingOf(m), action: "match" }) : undefined}
                  menu={() => missingMenu(m, toast, { news: newsFor.get(m.key), series: name, onExisting: api.linkSeriesBook && !m.removed ? (action) => setExisting({ book: listingOf(m), action }) : undefined, onAddFromArchive: () => setAdding({ title: m.title, position: m.position }), listed: { key: m.key, read: m.read, hidden: m.hidden, source: m.source, run: (work) => void run(work) } })}
                  onHide={(hidden) => void run(() => api.hideSeriesBook(name, m.key, hidden))}
                  onRead={(read) => void run(() => api.markSeriesBookRead(name, m.key, read))}
                  onNotInSeries={m.source === "you" ? undefined : (removed) => void run(() => api.removeListedSeriesBook(name, m.key, removed))}
                  onRemove={m.source === "you" ? () => void run(() => api.removeSeriesBook(name, m.key)) : undefined}
                />
              ))}
            </ul>
          )}
        </div>
      )}
      {existing && (
        <ExistingSeriesBook
          listing={existing.book}
          action={existing.action}
          onClose={() => setExisting(null)}
          onDone={() => void run(() => api.seriesReview(name), true).then(() => lookForSeriesMatches({ quiet: true }))}
        />
      )}
    </section>
  );
}

/** Puts a book already in the Archive in this series at a number: as its series, or one more of its series. */
function AddFromArchive({
  series,
  busy,
  title,
  position,
  onAdd,
}: {
  series: string;
  busy: boolean;
  title: string;
  position: number | null;
  onAdd: (book: BookPreview, position: number | null) => void;
}) {
  const [search, setSearch] = useState(title);
  const [number, setNumber] = useState(position === null ? "" : String(position));
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  useEffect(() => {
    let current = true;
    const t = setTimeout(() => {
      api
        .getLibrary({ shelf: "all", sort: "title", search: search.trim() || null, formats: [], location: null, page: 0, pageSize: 30 })
        .then((p) => current && setBooks(p.books), () => current && setBooks([]));
    }, 150);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [search]);
  const n = number.trim() ? Number(number.replace(",", ".")) : null;
  const ok = n === null || (Number.isFinite(n) && n >= 0);
  return (
    <div className="series-add series-add-archive">
      <div className="series-add-fields">
        <SearchBox placeholder="Find the book in your Archive" aria-label="Find the book in your Archive" value={search} onValue={setSearch} autoFocus />
        <input type="text" inputMode="decimal" placeholder="Book number" aria-label="Book number" value={number} onChange={(e) => setNumber(e.target.value)} />
      </div>
      <ul className="add-books-list book-picker-list">
        {books === null ? (
          <li className="library-loading" aria-busy="true" />
        ) : books.length === 0 ? (
          <li className="muted">No books match.</li>
        ) : (
          books.map((b) => (
            <li key={b.id} className="has-cover-zoom">
              <CoverZoom book={b} />
              <button
                type="button"
                className="add-book"
                disabled={busy || !ok}
                title={`Put ${b.title} in ${series}${n !== null ? ` as book ${n}` : ""}`}
                onClick={() => onAdd(b, n)}
              >
                <BookCover book={b} size="s" />
                <span className="add-book-text">
                  <span className="add-book-title">{b.title}</span>
                  <span className="muted">
                    {authorLine(b.authors)}
                    {b.series ? ` · ${b.series}${b.seriesIndex != null ? ` ${b.seriesIndex}` : ""}` : ""}
                  </span>
                </span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

/** Adds a book no source lists: its title and number. */
function AddMissing({ busy, onAdd }: { busy: boolean; onAdd: (title: string, position: number | null) => void }) {
  const [title, setTitle] = useState("");
  const [position, setPosition] = useState("");
  const n = position.trim() ? Number(position.replace(",", ".")) : null;
  const ok = title.trim().length > 0 && (n === null || (Number.isFinite(n) && n >= 0));
  return (
    <form
      className="series-add"
      onSubmit={(e) => {
        e.preventDefault();
        if (ok) onAdd(title.trim(), n);
      }}
    >
      <input
        type="text"
        placeholder="Title"
        aria-label="Title"
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        autoFocus
      />
      <input
        type="text"
        inputMode="decimal"
        placeholder="Book number"
        aria-label="Book number"
        value={position}
        onChange={(e) => setPosition(e.target.value)}
      />
      <button type="submit" className="btn btn-primary btn-small" disabled={busy || !ok}>
        Add
      </button>
    </form>
  );
}

function MissingCard({
  book,
  series,
  isNew = false,
  busy,
  onHide,
  onRead,
  onRemove,
  onNotInSeries,
  onExisting,
  menu,
}: {
  book: MissingBook;
  /** The series it's missing from: watched by its number there. */
  series: string;
  /** Its menu, on a right-click or a held finger. */
  menu: () => MenuEntry[];
  /** Found by the last series check. */
  isNew?: boolean;
  busy: boolean;
  onHide: (hidden: boolean) => void;
  onRead: (read: boolean) => void;
  /** For books added by hand. */
  onRemove?: () => void;
  /** For books found online: says it isn't in the series at all, or puts it back. */
  onNotInSeries?: (removed: boolean) => void;
  /** "Already in my Archive": pick the copy already in the library. */
  onExisting?: () => void;
}) {
  const [failed, setFailed] = useState(false);
  useWatch(); // shown again when the watch list changes
  const watching = isWatchingBook(book.title, book.position);
  return (
    <li className={`missing-card${book.hidden || book.removed ? " is-hidden" : ""}${book.read ? " is-read" : ""}`} {...holdForMenu(book.title, menu)}>
      {/* A click shows the cover large, in its own colours; a second click closes it. Right-click searches or opens it online (embre, 3 December). */}
      <button
        type="button"
        className="cover cover-m missing-cover"
        disabled={!book.coverUrl || failed}
        title={book.coverUrl && !failed ? "Show cover" : undefined}
        aria-label={book.coverUrl && !failed ? `Show the cover of ${book.title}` : book.title}
        onClick={() => previewCover(book.coverUrl, book.title)}
      >
        <div className="cover-private" aria-hidden>
          <span className="cover-title">{book.title}</span>
        </div>
        {book.coverUrl && !failed ? (
          <img className="private-picture" src={book.coverUrl} alt="" draggable={false} onError={() => setFailed(true)} />
        ) : (
          <div className="cover-generated missing-blank">
            <span className="cover-title">{book.title}</span>
          </div>
        )}
        <span className={`missing-badge${isNew && !book.read && !book.removed ? " is-new" : ""}`}>
          {book.removed ? "Not in series" : book.read ? "Finished" : isNew ? "New" : "Missing"}
        </span>
      </button>
      <span className="missing-title" title={book.title}>
        {book.title}
      </span>
      <span className="missing-meta">
        <span className="muted">{number(book.position) ?? "No number"}</span>
        <span className="missing-actions">
          <button
            type="button"
            className={`icon-btn${book.read ? " is-on" : ""}`}
            disabled={busy}
            aria-pressed={book.read}
            title={book.read ? "Not finished after all" : "Mark as finished (read somewhere else)"}
            aria-label={book.read ? `${book.title} isn't finished` : `Mark ${book.title} as finished`}
            onClick={() => onRead(!book.read)}
          >
            <Icon name="check" size={14} />
          </button>
          {onExisting && (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              title="Already in my Archive: pick your copy"
              aria-label={`${book.title} is already in my Archive`}
              onClick={onExisting}
            >
              <Icon name="bookClosed" size={14} />
            </button>
          )}
          {canWatch() && !book.read && (
            <button
              type="button"
              className={`icon-btn${watching ? " is-on" : ""}`}
              aria-pressed={watching}
              title={watching ? "Stop watching it" : "Watch it: news when it's announced and when it's out"}
              aria-label={watching ? `Stop watching ${book.title}` : `Watch ${book.title}`}
              onClick={() => (watching ? unwatchBook(book.title, book.position) : watchBook(book.title, book.authors[0] ?? "", { series, number: book.position }))}
            >
              <Icon name="bell" size={14} />
            </button>
          )}
          {onRemove && (
            <button
              type="button"
              className="icon-btn"
              disabled={busy}
              title="Take it off the list"
              aria-label={`Take ${book.title} off the list`}
              onClick={onRemove}
            >
              <Icon name="trash" size={14} />
            </button>
          )}
          {onNotInSeries && (
            <button
              type="button"
              className={`icon-btn${book.removed ? " is-on" : ""}`}
              disabled={busy}
              aria-pressed={!!book.removed}
              title={book.removed ? "Put it back in the series" : "Not in this series (a wrong match online)"}
              aria-label={book.removed ? `Put ${book.title} back in the series` : `${book.title} is not in this series`}
              onClick={() => onNotInSeries(!book.removed)}
            >
              <Icon name="close" size={14} />
            </button>
          )}
          <button
            type="button"
            className="icon-btn"
            disabled={busy}
            title={book.hidden ? "Show it again" : "Hide it (a short story or another edition, say)"}
            aria-label={book.hidden ? `Show ${book.title} again` : `Hide ${book.title}`}
            onClick={() => onHide(!book.hidden)}
          >
            <Icon name={book.hidden ? "focus" : "eyeOff"} size={14} />
          </button>
        </span>
      </span>
    </li>
  );
}

/**
 * Books in the library (Archive or Resonance) that are probably in the
 * series, though their details don't say so: Approve puts them in, Deny
 * stops them being offered. Shown under a series and on a book's page.
 */
export function SeriesMatches({
  matches,
  busy,
  onApprove,
  onDeny,
  onMarkOmnibus,
  actions,
  title = "Might be in this series",
  focusId,
  series,
}: {
  /** The series they're offered for, named in each book's label. */
  series: string;
  matches: SeriesMatch[];
  busy: boolean;
  /** `replace`: the series in its details this one replaces (the others stay). */
  onApprove: (matches: SeriesMatch[], replace?: string | null) => void;
  onDeny: (matches: SeriesMatch[]) => void;
  /** Mark a book as an omnibus of this series, in Edit details' series row. */
  onMarkOmnibus?: (match: SeriesMatch) => void;
  /** The page's book actions, for each book's usual menu. */
  actions?: BookActions;
  /** The heading: the series' name where several series are listed. */
  title?: ReactNode;
  /** A book to show first: highlighted (Review in a notice). */
  focusId?: string;
}) {
  const expand = useExpandCover();
  if (!matches.length) return null;
  // A book whose details name other series, none of which has it: Approve asks
  // which of them this one replaces (embre, 10 December).
  const approve = (m: SeriesMatch, at?: HTMLElement | null) => {
    if (!m.replace?.length) return onApprove([m]);
    const where = at?.getBoundingClientRect();
    openContextMenuAt(
      where ? where.left : 0,
      where ? where.bottom + 4 : 0,
      "Replace which series?",
      m.replace.map((label): MenuEntry => ({ label: `Instead of ${label}`, hint: "Its other series stay", onSelect: () => onApprove([m], label) })),
      undefined,
      at ?? undefined,
    );
  };
  // Approve all takes only the books that need no choice.
  const plain = matches.filter((m) => !m.replace?.length && !(m.omnibus && m.position === null));
  const canApprove = (m: SeriesMatch) => !(m.omnibus && m.position === null);
  return (
    <div className="series-matches">
      <div className="series-sub">
        <span>
          <strong>{title}</strong>
          <span className="muted"> · their details don't say so yet</span>
        </span>
        {matches.length > 1 && (
          <span className="series-sub-actions">
            <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={() => onDeny(matches)}>
              Deny all
            </button>
            <button
              type="button"
              className="btn btn-primary btn-small"
              disabled={busy || !plain.length}
              title={plain.length < matches.length ? "Books that need a choice (which series to replace, or which books an omnibus holds) are left for you" : undefined}
              onClick={() => onApprove(plain)}
            >
              Approve all{plain.length < matches.length ? ` ${plain.length}` : ""}
            </button>
          </span>
        )}
      </div>
      <ul>
        {matches.map((m) => (
          // Right-click: Approve or Deny, then the book's usual menu (embre, 3 December).
          <li
            key={m.book.id}
            data-match={m.book.id}
            className={`duplicate-book${focusId === m.book.id ? " is-focus" : ""}`}
            {...holdForMenu(m.book.title, (): MenuEntry[] => [
              ...(canApprove(m) ? [{ label: m.replace?.length ? "Approve…" : "Approve", icon: "check" as const, hint: "It's in this series", disabled: busy, onSelect: () => approve(m) }] : []),
              { label: "Deny", icon: "close", hint: "It isn't", disabled: busy, onSelect: () => onDeny([m]) },
              ...(onMarkOmnibus ? [{ label: "Mark as omnibus…", icon: "layers" as const, hint: "In Edit details", disabled: busy, onSelect: () => onMarkOmnibus(m) }] : []),
              "divider",
              // With actions, the book menu itself opens (Book / Library tabs); this list is only its stand-in.
              { label: "View info", icon: "info" as const, onSelect: () => showBookDetails(m.book.id) },
            ], actions ? () => bookMenu(m.book, actions, matches.map((x) => x.book), [
              ...(canApprove(m) ? [{ label: "Approve", icon: "check" as const, disabled: busy, onSelect: () => approve(m) }] : []),
              { label: "Deny", icon: "close", disabled: busy, onSelect: () => onDeny([m]) },
            ]) : undefined)}
          >
            <BookCover book={m.book} size="s" onExpand={expand && ((src) => expand(src, m.book.title))} />
            <span className="duplicate-text">
              <strong>{m.book.title}</strong>
              <span className="muted">{authorLine(m.book.authors)}</span>
              <span className="duplicate-facts match-label">{matchLabel(m, series)}</span>
              {m.reason && <span className="muted duplicate-facts">{m.reason}</span>}
            </span>
            {onMarkOmnibus && (m.omnibus || m.end != null) && (
              <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={() => onMarkOmnibus(m)}>
                Mark as omnibus…
              </button>
            )}
            <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={() => onDeny([m])}>
              Deny
            </button>
            {canApprove(m) && (
              <button
                type="button"
                className="btn btn-primary btn-small"
                disabled={busy}
                aria-haspopup={m.replace?.length ? "menu" : undefined}
                title={m.replace?.length ? `Its details say ${m.replace.join(" and ")}: choose which this replaces` : undefined}
                onClick={(e) => approve(m, e.currentTarget)}
              >
                {m.replace?.length ? "Approve…" : "Approve"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Mark as omnibus (embre, 11 December): the book's Edit details, at its
 * series rows, with this series set to Omnibus. The books it holds are
 * filled in only when its title says; they can stay empty.
 */
export function markOmnibus(series: string, match: SeriesMatch, onDone: () => void) {
  const books = match.position != null && match.end != null ? `${match.position}–${match.end}` : "";
  askMarkOmnibus(match.book, { series, books }, onDone);
}
