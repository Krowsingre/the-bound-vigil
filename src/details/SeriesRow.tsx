// A book's details: the other books of its series, in order. Books not in
// the library are greyed out, as on the series' own page. A book of the list
// that's in Archive or Resonance under another series (or none) shows in its
// place, marked In your library, and is offered under the strip to approve.
//
// As on the series page (embre, 3 December): a book you have has its usual
// right-click menu, a missing one has the series page's (with Mark as
// finished, Hide and Not in this series), a missing cover's click shows it
// large, and the heading opens the series page.

import { useEffect, useState } from "react";
import { useDetailsEdited } from "../lib/useDetailsEdited";
import { api, isHome, isWeb } from "../api";
import type { MissingBook, OwnedBook, SeriesMatch, SeriesReview } from "../api/types";
import { placesIn, placesWords, placeWords } from "../lib/details";
import { BookCover } from "../components/BookCover";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { SeriesMatches } from "../library/SeriesPanel";
import { holdForMenu } from "../components/ContextMenu";
import { previewCover } from "../components/CoverPreview";
import type { MenuEntry } from "../components/Menu";
import { bookContextMenu, clickBook, type BookActions } from "../home/bookActions";
import { isAudio, kindOf } from "../lib/queryBooks";
import { NO_FILTERS } from "../library/libraryView";
import { missingMenu } from "../library/missingMenu";
import { approveSeriesMatches, denySeriesMatches, lookForSeriesMatches, useSeriesNews } from "../library/seriesCheck";
import { showBookDetails, showInLibrary } from "./openDetails";

type Item = { owned: OwnedBook } | { missing: MissingBook };

const position = (i: Item) => ("owned" in i ? i.owned.position : i.missing.position);

export function SeriesRow({
  name,
  author,
  bookId,
  refreshKey,
  titled = false,
  actions,
  phone = false,
}: {
  name: string;
  author: string;
  bookId: string;
  refreshKey: number;
  /** In several series: each row says which. */
  titled?: boolean;
  /** For a book you have: its usual right-click menu. */
  actions?: BookActions;
  /** The iPhone book page (embre, 30 December): name, "You have 3 of 5" and Open series on top; Finished, This book, Missing under the books. */
  phone?: boolean;
}) {
  const toast = useToast();
  const { news } = useSeriesNews();
  const [review, setReview] = useState<SeriesReview | null>(null);
  const [busy, setBusy] = useState(false);
  // A book fixed by hand in Edit info: its suggestion goes, or changes, at once.
  const edits = useDetailsEdited();

  useEffect(() => {
    let current = true;
    api.seriesReview(name).then(
      (r) => current && setReview(r),
      () => current && setReview(null),
    );
    return () => {
      current = false;
    };
  }, [name, refreshKey, edits]);

  if (!review) return null;
  const items: Item[] = [
    ...review.ownedBooks.map((owned) => ({ owned })),
    ...review.missing.filter((m) => !m.hidden && !m.removed).map((missing) => ({ missing })),
  ].sort((a, b) => (position(a) ?? 1e9) - (position(b) ?? 1e9));
  const canLook = !isWeb && !isHome;
  // With nothing to show and no way to look, there's no section; once it can look, it's always offered.
  if (items.length <= 1 && !canLook) return null;

  const run = (work: () => Promise<SeriesReview>) => {
    setBusy(true);
    work()
      .then(setReview, (e: unknown) => toast(String(e).replace(/^Error: /, "")))
      .finally(() => setBusy(false));
  };
  const find = () => run(() => api.findSeriesBooks(name, author).then((r) => (void lookForSeriesMatches({ quiet: true }), r)));
  const approve = (matches: SeriesMatch[], replace?: string | null) => run(() => approveSeriesMatches(name, matches, replace));
  const deny = (matches: SeriesMatch[]) => run(() => denySeriesMatches(name, matches));
  const newsFor = new Map(news.filter((n) => n.series === name).map((n) => [n.key, n]));
  // The series page, in Archive or Resonance as this book is.
  const thisBook = review.ownedBooks.find((o) => o.book.id === bookId)?.book;
  const openSeries = () =>
    showInLibrary(thisBook ? kindOf(thisBook.format) : "books", {
      ...NO_FILTERS,
      ...(thisBook && isAudio(thisBook.format) ? { audioType: thisBook.audioType ?? "audiobook" } : {}),
      tab: "all",
      series: [name],
      sort: "series",
    });
  const ownedMenu = (book: OwnedBook["book"]) => (actions ? bookContextMenu(book, actions, review.ownedBooks.map((o) => o.book)) : {});
  const missingItems = (m: MissingBook): MenuEntry[] =>
    missingMenu(m, toast, { news: newsFor.get(m.key), series: name, onOpenSeries: openSeries, listed: { key: m.key, read: m.read, hidden: m.hidden, source: m.source, run } });
  // A listed book that's already in the library under other details.
  const inLibrary = (key: string) => review.matches.find((m) => m.forKey === key)?.book ?? null;

  return (
    <section className={`details-section${phone ? " phone-series" : ""}`}>
      {phone ? (
        <div className="phone-series-head">
          <div>
            <h3>{name}</h3>
            {review.checkedAt && <p className="muted">You have {review.owned} of {review.listed}</p>}
          </div>
          <button type="button" className="view-all" onClick={openSeries}>Open series</button>
        </div>
      ) : <h2>
        <button type="button" className="series-strip-head" title={`Open the ${name} series`} onClick={openSeries}>
          {titled ? name : "In this series"}
        </button>
        {review.checkedAt && (
          <span className="details-origin">
            You have {review.owned} of {review.listed}
          </span>
        )}
      </h2>}
      <ul className="series-strip">
        {items.map((item) =>
          "owned" in item ? (
            <li key={item.owned.book.id} className={item.owned.book.id === bookId ? "is-current" : undefined} {...ownedMenu(item.owned.book)}>
              <button
                type="button"
                className="series-strip-book"
                onClick={() => (actions ? clickBook(item.owned.book, actions) : showBookDetails(item.owned.book.id))}
                disabled={item.owned.book.id === bookId}
              >
                <BookCover book={item.owned.book} size="s" />
                <span className="series-strip-title" title={item.owned.book.title}>
                  {item.owned.book.title}
                </span>
                <span className="muted">
                  {placesIn(item.owned.book, name).length > 1
                    ? placesWords(placesIn(item.owned.book, name))
                    : item.owned.place
                      ? placeWords(item.owned.place)
                      : item.owned.position !== null ? `Book ${item.owned.position}` : "No number"}
                  {phone && (item.owned.book.id === bookId
                    ? <span className="phone-series-mark"> · This book</span>
                    : item.owned.book.status === "read" ? <span className="phone-series-mark"> · Finished</span> : null)}
                </span>
              </button>
            </li>
          ) : (
            (() => {
              const here = inLibrary(item.missing.key);
              return here ? (
                <li key={`missing-${item.missing.key}`} {...ownedMenu(here)}>
                  <button type="button" className="series-strip-book" onClick={() => (actions ? clickBook(here, actions) : showBookDetails(here.id))}>
                    <BookCover book={here} size="s" />
                    <span className="series-strip-title" title={here.title}>
                      {here.title}
                    </span>
                    <span className="muted">
                      {item.missing.position !== null ? `Book ${item.missing.position}` : "No number"} · In your library
                    </span>
                  </button>
                </li>
              ) : (
                <li key={`missing-${item.missing.key}`} className="is-missing" {...holdForMenu(item.missing.title, () => missingItems(item.missing))}>
                  <MissingCover book={item.missing} />
                  <span className="series-strip-title" title={item.missing.title}>
                    {item.missing.title}
                  </span>
                  <span className="muted">
                    {item.missing.position !== null ? `Book ${item.missing.position}` : "No number"}
                    {item.missing.read ? " · Finished" : ""}
                    {phone && <span className="phone-series-mark"> · Missing</span>}
                  </span>
                </li>
              );
            })()
          ),
        )}
      </ul>
      {review.checkedAt && items.length <= 1 && <p className="muted">No other books of this series were found online.</p>}
      <SeriesMatches series={name} matches={review.matches} busy={busy} onApprove={approve} onDeny={deny} actions={actions} />
      {canLook && (
        <button type="button" className="view-all" disabled={busy} onClick={find}>
          <Icon name="search" size={14} /> {busy ? "Looking…" : review.checkedAt ? "Check again" : "Find the rest of the series online"}
        </button>
      )}
    </section>
  );
}

function MissingCover({ book }: { book: MissingBook }) {
  const [failed, setFailed] = useState(false);
  const shown = !!book.coverUrl && !failed;
  // A click shows the cover large, as on the series page.
  return (
    <button
      type="button"
      className="cover cover-s missing-cover"
      title={`${book.title} (not in your library)`}
      aria-label={shown ? `Show the cover of ${book.title}` : book.title}
      disabled={!shown}
      onClick={() => previewCover(book.coverUrl, book.title)}
    >
      {shown ? (
        <img className="private-picture" src={book.coverUrl!} alt="" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <div className="cover-generated missing-blank">
          <span className="cover-title">{book.title}</span>
        </div>
      )}
    </button>
  );
}
