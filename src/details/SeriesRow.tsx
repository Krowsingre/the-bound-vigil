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
import { bookContextMenu, type BookActions } from "../home/bookActions";
import { isAudio, kindOf } from "../lib/queryBooks";
import { NO_FILTERS } from "../library/libraryView";
import { missingMenu } from "../library/missingMenu";
import { useSeriesNews } from "../library/seriesCheck";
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
}: {
  name: string;
  author: string;
  bookId: string;
  refreshKey: number;
  /** In several series: each row says which. */
  titled?: boolean;
  /** For a book you have: its usual right-click menu. */
  actions?: BookActions;
}) {
  const toast = useToast();
  const { news } = useSeriesNews();
  const [review, setReview] = useState<SeriesReview | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    api.seriesReview(name).then(
      (r) => current && setReview(r),
      () => current && setReview(null),
    );
    return () => {
      current = false;
    };
  }, [name, refreshKey]);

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
  const find = () => run(() => api.findSeriesBooks(name, author));
  const approve = (matches: SeriesMatch[]) =>
    run(() => api.approveSeriesMatches(name, matches.map((m) => ({ bookId: m.book.id, position: m.position }))));
  const deny = (matches: SeriesMatch[]) => run(() => api.denySeriesMatches(name, matches.map((m) => m.book.id)));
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
  const ownedMenu = (book: OwnedBook["book"]) => (actions ? bookContextMenu(book, actions) : {});
  const missingItems = (m: MissingBook): MenuEntry[] => {
    const items = missingMenu(m, toast, { news: newsFor.get(m.key), series: name, onOpenSeries: openSeries });
    const own: MenuEntry[] = [
      "divider",
      { label: m.read ? "Not finished after all" : "Mark as finished", icon: "check", hint: m.read ? undefined : "Read somewhere else", onSelect: () => run(() => api.markSeriesBookRead(name, m.key, !m.read)) },
      { label: "Hide", icon: "eyeOff", hint: "A short story or another edition, say", onSelect: () => run(() => api.hideSeriesBook(name, m.key, true)) },
      m.source === "you"
        ? { label: "Take it off the list", icon: "trash", onSelect: () => run(() => api.removeSeriesBook(name, m.key)) }
        : { label: "Not in this series", icon: "close", hint: "A wrong match online", onSelect: () => run(() => api.removeListedSeriesBook(name, m.key, true)) },
    ];
    // Before the Ignore at the end, when there is one.
    const ignoreAt = items.findIndex((e) => typeof e !== "string" && "label" in e && (e.label === "Ignore" || e.label === "Stop ignoring"));
    if (ignoreAt > 0) items.splice(ignoreAt - 1, 0, ...own);
    else items.push(...own);
    return items;
  };
  // A listed book that's already in the library under other details.
  const inLibrary = (key: string) => review.matches.find((m) => m.forKey === key)?.book ?? null;

  return (
    <section className="details-section">
      <h2>
        <button type="button" className="series-strip-head" title={`Open the ${name} series`} onClick={openSeries}>
          {titled ? name : "In this series"}
        </button>
        {review.checkedAt && (
          <span className="details-origin">
            You have {review.owned} of {review.listed}
          </span>
        )}
      </h2>
      <ul className="series-strip">
        {items.map((item) =>
          "owned" in item ? (
            <li key={item.owned.book.id} className={item.owned.book.id === bookId ? "is-current" : undefined} {...ownedMenu(item.owned.book)}>
              <button
                type="button"
                className="series-strip-book"
                onClick={() => showBookDetails(item.owned.book.id)}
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
                </span>
              </button>
            </li>
          ) : (
            (() => {
              const here = inLibrary(item.missing.key);
              return here ? (
                <li key={`missing-${item.missing.key}`} {...ownedMenu(here)}>
                  <button type="button" className="series-strip-book" onClick={() => showBookDetails(here.id)}>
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
                  </span>
                </li>
              );
            })()
          ),
        )}
      </ul>
      {review.checkedAt && items.length <= 1 && <p className="muted">No other books of this series were found online.</p>}
      <SeriesMatches matches={review.matches} busy={busy} onApprove={approve} onDeny={deny} />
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
