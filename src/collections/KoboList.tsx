// "Locked by Kobo" (embre, 30 November 2026): the Kobo books and audiobooks
// that are copy-protected, so TBV doesn't bring them in. Each one opens in
// Kobo instead. The list goes once the account is signed out.

import { useNarrow } from "../lib/useNarrow";
import { holdForMenu } from "../components/ContextMenu";
import { useEffect, useMemo, useState } from "react";
import { api, openExternal } from "../api";
import type { KoboLockedBook } from "../api/types";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { missingMenu } from "../library/missingMenu";
import { useToast } from "../components/Toast";
import { hashOf } from "../lib/format";
import { CoverStrip } from "./CollectionCards";
import { bookCount } from "./collectionInfo";
import { matchesTerms, searchTerms } from "../lib/searchWords";

export const KOBO_NAME = "Locked by Kobo";

/** The locked books, kept up to date as Kobo checks. */
export function useKoboLocked(refreshKey: number) {
  const [list, setList] = useState<KoboLockedBook[] | null>(null);
  useEffect(() => {
    let live = true;
    const load = () => api.koboLockedBooks().then((l) => live && setList(l), () => undefined);
    void load();
    const stop = api.onKoboChanged(() => void load());
    return () => {
      live = false;
      stop();
    };
  }, [refreshKey]);
  return list;
}

export function KoboCard({ books, layout, onOpen }: { books: KoboLockedBook[]; layout: "grid" | "list"; onOpen: () => void }) {
  return (
    <li className={`collection-card collection-card-${layout} kindle-card`} data-tone={hashOf(KOBO_NAME) % 4} {...holdForMenu(KOBO_NAME, () => [{ label: "Open", onSelect: onOpen }])}>
      <button type="button" className="collection-card-open" onClick={onOpen}>
        <span className="collection-card-head">
          <span className="collection-card-name">
            {/* No icon on a computer's cards (embre, 11 December). */}
            {useNarrow() && <Icon name="ereader" size={16} />}
            {KOBO_NAME}
          </span>
          <span className="collection-card-meta">{bookCount(books.length)} · From Kobo</span>
        </span>
        {layout === "grid" ? (
          <CoverStrip covers={[]} count={books.length} missing={books.slice(0, 3)} />
        ) : (
          <span className="collection-card-desc">Copy-protected by Kobo. They open in Kobo.</span>
        )}
      </button>
    </li>
  );
}

export function KoboView({ books, filter, onBack }: { books: KoboLockedBook[]; filter: string; onBack: () => void }) {
  const q = filter.trim();
  const matching = useMemo(() => {
    const terms = searchTerms(q);
    return books.filter((b) => matchesTerms(terms, b.title, b.author));
  }, [books, q]);
  return (
    <div className="collection-view kindle-view">
      <header className="collection-hero kindle-hero">
        <div className="collection-hero-text">
          <button type="button" className="back-link" onClick={onBack}>
            <Icon name="chevronLeft" size={14} /> Collections
          </button>
          <h1>
            <Icon name="ereader" size={26} />
            {KOBO_NAME}
          </h1>
          <p className="collection-hero-meta">{bookCount(books.length)} · From Kobo</p>
          <p className="collection-hero-description">These Kobo books are copy-protected, so they can't come into TBV. Each one opens in Kobo.</p>
        </div>
      </header>
      {matching.length === 0 ? (
        <div className="library-empty collections-empty">
          <h2>{q ? "Nothing matches" : "No locked books"}</h2>
          <p className="muted">{q ? `No locked books match “${filter.trim()}”.` : "Every book in your Kobo library came into TBV."}</p>
        </div>
      ) : (
        <ul className="missing-row kindle-row">
          {matching.map((b) => (
            <KoboBook key={b.id} book={b} />
          ))}
        </ul>
      )}
    </div>
  );
}

function KoboBook({ book }: { book: KoboLockedBook }) {
  const toast = useToast();
  const [failed, setFailed] = useState(false);
  const read = () => void openExternal(book.link ?? "https://www.kobo.com").catch(() => toast("Kobo couldn't be opened."));
  // A ••• menu, as the Kindle list has (embre, 3 December); right-click opens it too.
  const menu = (): MenuEntry[] => [
    { label: "Read in Kobo", icon: "bookOpen", onSelect: read },
    "divider",
    ...missingMenu({ title: book.title, authors: book.author ? [book.author] : [] }, toast),
  ];
  return (
    <li className="missing-card">
      <button type="button" className="cover cover-m missing-cover kindle-cover kobo-cover" title={`Read ${book.title} in Kobo`} onClick={read}>
        {book.coverUrl && !failed ? (
          <img className="private-picture" src={book.coverUrl} alt="" draggable={false} onError={() => setFailed(true)} />
        ) : (
          <div className="cover-generated missing-blank">
            <span className="cover-title">{book.title}</span>
          </div>
        )}
        {book.audiobook && <span className="missing-badge">Audiobook</span>}
      </button>
      <span className="missing-title" title={book.title}>
        {book.title}
      </span>
      <span className="kindle-author muted" title={book.author}>
        {book.author || "Unknown author"}
      </span>
      <span className="missing-meta">
        <button type="button" className="btn btn-quiet btn-small" onClick={read}>
          Read in Kobo
        </button>
        <Menu label={"More for " + book.title} trigger={<Icon name="more" size={16} />} items={menu} />
      </span>
    </li>
  );
}
