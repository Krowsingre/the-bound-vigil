import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview, SeriesPlace } from "../api/types";
import { BookCover } from "../components/BookCover";
import { CoverZoom } from "../components/CoverZoom";
import { Dialog } from "../components/Dialog";
import { SearchBox } from "../components/SearchBox";
import { useToast } from "../components/Toast";
import { placeChanges } from "../details/SeriesEditor";
import { placesOf } from "../lib/details";
import { authorLine } from "../lib/format";
import { savedOnlineCover } from "../lib/onlineCover";
import { recordConfirmedSeriesNews, type SeriesNews } from "./seriesCheck";
import { archiveListingSearch, isSameOmnibus } from "./seriesIdentity";

export type ExistingBookAction = "match" | "cover";

export function listingCover(listing: SeriesNews): string | null {
  const url = listing.coverUrl ?? savedOnlineCover(listing.title, listing.authors);
  return url?.startsWith("https://") ? url : null;
}

/** A person may confirm a match, but never silently replace an existing volume/range. */
export function placesForConfirmedListing(book: BookPreview, listing: SeriesNews): SeriesPlace[] | null {
  const all = placesOf(book);
  const same = (place: SeriesPlace) => place.name.trim().toLowerCase() === listing.series.trim().toLowerCase();
  const known = all.filter(same);
  if (isSameOmnibus(book, listing)) return all;
  const n = listing.position;
  if (!known.length) return [...all, { name: listing.series, number: n }];
  if (n === null || known.some((p) => p.number != null && n >= p.number && n <= (p.end ?? p.number))) return all;
  if (known.some((p) => p.number != null || p.after != null)) return null;
  return all.map((p) => p === known[0] ? { ...p, number: n } : p);
}

export function ExistingSeriesBook({ listing, action, onClose, onDone }: { listing: SeriesNews; action: ExistingBookAction; onClose: () => void; /** After a match is saved. */ onDone?: () => void }) {
  const toast = useToast();
  const [query, setQuery] = useState(archiveListingSearch(listing));
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  const [selected, select] = useState<BookPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const alternate = action === "cover";
  const cover = listingCover(listing);
  const title = alternate ? "Save cover to an existing book" : "Already in my Archive";
  useEffect(() => {
    let live = true;
    const term = query.trim();
    if (!term) {
      setBooks([]);
      return;
    }
    setBooks(null);
    const timer = window.setTimeout(() => {
      // One bounded local search across book formats; no online lookup.
      void api.getLibrary({ shelf: "all", sort: "title", search: term, formats: [], location: null, page: 0, pageSize: 30, omitFacets: true })
        .then((page) => live && setBooks(page.books.filter((b) => !b.audioType || b.audioType === "audiobook")),
          () => { if (live) { setBooks([]); setError("Couldn't search the Archive."); } });
    }, 160);
    return () => { live = false; window.clearTimeout(timer); };
  }, [query]);

  const confirm = async () => {
    if (!selected || busy) return;
    setBusy(true);
    setError("");
    try {
      // Re-read before writing so recent edits or a deletion aren't overwritten.
      const { book } = await api.bookDetails(selected.id);
      if (alternate) {
        if (!cover || !api.addOnlineBookCover) throw new Error("This listing does not have a cover to save.");
        const covers = await api.bookCovers(book.id);
        const whole = isSameOmnibus(book, listing);
        const part = whole ? undefined : covers.omnibus?.parts.find((p) => listing.position != null && String(listing.position) === p.part &&
          covers.omnibus?.series.trim().toLowerCase() === listing.series.trim().toLowerCase());
        if (covers.omnibus && !whole && !part && book.title.trim().toLowerCase() !== listing.title.trim().toLowerCase()) {
          throw new Error("Choose the right volume in this omnibus’s Book Details → Covers.");
        }
        await api.addOnlineBookCover(book.id, part?.part ?? "", `${listing.links?.[0]?.site ?? "Series listing"} · ${listing.title}`, cover);
        toast("Added as an alternate cover. The selected cover is unchanged.");
      } else {
        const after = placesForConfirmedListing(book, listing);
        // A copy already holding another number keeps it: the listing is
        // remembered as that book instead (embre, 18 December: one book
        // listed twice online showed as missing).
        if (!after && !api.linkSeriesBook) throw new Error("This copy already has a different volume number in the series. Review its series details first.");
        if (after && JSON.stringify(after) !== JSON.stringify(placesOf(book))) await api.editDetails([book.id], placeChanges(after));
        // Remembered with the series list (it syncs), so it stays counted as owned.
        if (api.linkSeriesBook) await api.linkSeriesBook(listing.series, listing.key, book.id);
        recordConfirmedSeriesNews(book.id, listing);
        onDone?.();
        toast("Counted as already in your Archive. No formats were merged.");
      }
      onClose();
    } catch (e) {
      setError(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };

  return <Dialog className="dialog" aria-label={title} onClose={() => !busy && onClose()}>
    <h2>{title}</h2>
    <p><strong>{listing.title}</strong>{authorLine(listing.authors) ? ` · ${authorLine(listing.authors)}` : ""}</p>
    <p className="muted">{alternate
      ? "Choose which edition gets the artwork. This does not change its selected cover, series or reading record."
      : "Choose the copy you already own. It then counts as in your library, and gets its place in this series if it has none. Ebook and audiobook records remain separate."}</p>
    <SearchBox placeholder="Search your Archive" aria-label="Search your Archive" value={query}
      onValue={(value) => { setQuery(value); select(null); setError(""); }} autoFocus />
    <ul className="add-books-list book-picker-list">
      {books === null ? <li className="library-loading" aria-busy="true" />
        : !books.length ? <li className="muted">No copies found. Try another title or the author’s name.</li>
        : books.map((b) => <li key={b.id} className="has-cover-zoom">
          <CoverZoom book={b} />
          <button type="button" className="add-book" aria-pressed={selected?.id === b.id} aria-label={`Choose ${b.title} (${b.format.toUpperCase()})`}
            disabled={busy} onClick={() => { select(b); setError(""); }}>
            <BookCover book={b} size="s" />
            <span className="add-book-text">
              <span className="add-book-title">{b.title}</span>
              <span className="muted">{[authorLine(b.authors), b.format.toUpperCase(), b.series].filter(Boolean).join(" · ")}</span>
            </span>
          </button>
        </li>)}
    </ul>
    {selected && <p className="muted" role="status">Selected: {selected.title} ({selected.format.toUpperCase()})</p>}
    {error && <p role="alert">{error}</p>}
    <div className="dialog-actions">
      <button type="button" className="btn btn-quiet" onClick={onClose} disabled={busy}>Cancel</button>
      <button type="button" className="btn btn-primary" disabled={!selected || busy || (alternate && !cover)} onClick={() => void confirm()}>
        {busy ? "Saving…" : alternate ? "Save as alternate" : "Confirm match"}
      </button>
    </div>
  </Dialog>;
}
