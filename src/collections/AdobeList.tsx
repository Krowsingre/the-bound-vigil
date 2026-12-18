// "Locked by Adobe" (embre, 30 November 2026): books in the library whose
// file carries Adobe's copy protection (EPUBs that came from an .acsm), so
// they can't be opened in TBV. Found by looking inside each file; nothing is
// changed. Each opens its own book page.

import { useNarrow } from "../lib/useNarrow";
import { holdForMenu } from "../components/ContextMenu";
import { useEffect, useMemo, useState } from "react";
import { useToast } from "../components/Toast";
import { makeBookActions } from "../home/bookActions";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { BookCover } from "../components/BookCover";
import { Icon } from "../components/Icon";
import { hashOf } from "../lib/format";
import { CoverStrip } from "./CollectionCards";
import { bookCount } from "./collectionInfo";
import { BookMore } from "../home/BookMore";
import { matchesTerms, searchTerms } from "../lib/searchWords";

export const ADOBE_NAME = "Locked by Adobe";

/** The books locked by Adobe, kept up to date as TBV finds them. */
export function useAdobeLocked(refreshKey: number) {
  const [list, setList] = useState<BookPreview[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api.adobeLockedBooks().then((l) => live && setList(l), () => undefined);
    void load();
    const stop = api.onLockedBooksChanged(() => void load());
    return () => {
      live = false;
      stop();
    };
  }, [refreshKey]);
  return list;
}

export function AdobeCard({ books, layout, onOpen }: { books: BookPreview[]; layout: "grid" | "list"; onOpen: () => void }) {
  return (
    <li className={`collection-card collection-card-${layout} kindle-card`} data-tone={hashOf(ADOBE_NAME) % 4} {...holdForMenu(ADOBE_NAME, () => [{ label: "Open", onSelect: onOpen }])}>
      <button type="button" className="collection-card-open" onClick={onOpen}>
        <span className="collection-card-head">
          <span className="collection-card-name">
            {/* No icon on a computer's cards (embre, 11 December). */}
            {useNarrow() && <Icon name="lock" size={16} />}
            {ADOBE_NAME}
          </span>
          <span className="collection-card-meta">{bookCount(books.length)}</span>
        </span>
        {layout === "grid" ? (
          <CoverStrip covers={books.slice(0, 3)} count={books.length} />
        ) : (
          <span className="collection-card-desc">Copy-protected by Adobe, so they can't be opened in TBV.</span>
        )}
      </button>
    </li>
  );
}

export function AdobeView({ books, filter, onBack, onOpenBook }: { books: BookPreview[]; filter: string; onBack: () => void; onOpenBook: (bookId: string) => void }) {
  const q = filter.trim();
  const toast = useToast();
  // Locked books can't be read here, so opening one shows its page.
  const actions = useMemo(() => makeBookActions(api, toast, () => undefined, onOpenBook), [toast, onOpenBook]);
  const matching = useMemo(
    () => { const terms = searchTerms(q); return books.filter((b) => matchesTerms(terms, b.title, ...b.authors)); },
    [books, q],
  );
  return (
    <div className="collection-view kindle-view">
      <header className="collection-hero kindle-hero">
        <div className="collection-hero-text">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={14} /> Collections
          </button>
          <h1>
            <Icon name="lock" size={26} />
            {ADOBE_NAME}
          </h1>
          <p className="collection-hero-meta">{bookCount(books.length)}</p>
          <p className="collection-hero-description">
            These books are protected by Adobe's DRM, so TBV can't open them. Read them in Adobe Digital Editions, or in the app of the store you bought them from.
          </p>
        </div>
      </header>
      {matching.length === 0 ? (
        <div className="library-empty collections-empty">
          <h2>{q ? "Nothing matches" : "No locked books"}</h2>
          <p className="muted">{q ? `No locked books match “${filter.trim()}”.` : "None of your books are locked by Adobe."}</p>
        </div>
      ) : (
        <ul className="missing-row kindle-row">
          {matching.map((b) => (
            <li key={b.id} className="missing-card">
              <button type="button" className="adobe-cover" title={b.title} onClick={() => onOpenBook(b.id)}>
                <BookCover book={b} size="m" />
              </button>
              <span className="missing-title" title={b.title}>
                {b.title}
              </span>
              <span className="kindle-author muted">{b.authors.join(", ") || "Unknown author"}</span>
              {/* A ••• menu, as the Kindle list has; right-click opens it too (embre, 3 December). */}
              <span className="missing-meta">
                <span />
                <BookMore book={b} actions={actions} around={matching} size={16} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
