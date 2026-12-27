import { collectionDownloadEntries } from "./CollectionDownloads";
import { collectionGrimoireEntries } from "../localsend/SendWithLocalSend";
import { useEffect, useMemo, useState } from "react";
import { sanctumEntry, useSanctumPicks } from "../home/sanctumCompendiums";
import { holdForMenu } from "../components/ContextMenu";
import { useToast } from "../components/Toast";
import { bookContextMenu, clickBook, makeBookActions } from "../home/bookActions";
import { api } from "../api";
import type { CollectionDetail, CollectionRef, SeriesSummary } from "../api/types";
import { BookCover } from "../components/BookCover";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { authorLine, percent } from "../lib/format";
import { Badge } from "./badges";
import { CollectionPicture } from "./CollectionCards";
import { bookCount, KIND_LABEL, smartInfo } from "./collectionInfo";
import { BookMore } from "../home/BookMore";

const PANEL_BOOKS = 5;

/** The selected collection, at the side of the Collections page. */
export function CollectionPanel({
  selected,
  series,
  refreshKey,
  menuFor,
  onOpen,
  onOpenBook,
}: {
  selected: CollectionRef;
  series: SeriesSummary[];
  refreshKey: number;
  menuFor: (detail: CollectionDetail) => MenuEntry[];
  onOpen: () => void;
  onOpenBook: (bookId: string) => void;
}) {
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  // Its menu says Show in or Remove from Sanctum, so it is made again when that changes.
  useSanctumPicks();
  const [error, setError] = useState<string | null>(null);
  const key = JSON.stringify(selected);
  const toast = useToast();
  const [reload, setReload] = useState(0);
  // Each book has its usual right-click menu, as everywhere else (embre, 3 December).
  const actions = useMemo(() => makeBookActions(api, toast, () => setReload((n) => n + 1), onOpenBook), [toast, onOpenBook]);

  useEffect(() => {
    let current = true;
    setError(null);
    api.getCollection(selected).then(
      (d) => current && setDetail(d),
      (e: unknown) => current && setError(String(e)),
    );
    return () => {
      current = false;
    };
    // `key` stands for `selected`, which is a fresh object on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey, reload]);

  if (error) return <aside className="collection-panel muted">{error}</aside>;
  if (!detail) return <aside className="collection-panel" aria-busy="true" />;

  const c = detail.collection;
  const smartOne = smartInfo(selected);
  const name = smartOne ? smartOne.name : selected.kind === "series" ? selected.name : (c?.name ?? "");
  const description =
    smartOne
      ? smartOne.description
      : selected.kind === "series"
        ? `A series by ${authorLine(series.find((s) => s.name === selected.name)?.authors ?? []) || "unknown authors"}, in reading order.`
        : c?.description;
  const kindLabel = smartOne ? "Smart collection" : selected.kind === "series" ? "Series" : c?.rules ? "Filled by rules" : c && KIND_LABEL[c.kind];
  const covers = detail.books.slice(0, 3).map(({ id, title, authors, coverPath }) => ({ id, title, authors, coverPath }));
  const menu = [...menuFor(detail), ...(selected.kind === "collection" ? [] : [...sanctumEntry(selected), ...collectionGrimoireEntries(selected, name, toast), ...collectionDownloadEntries(selected, name)])];

  return (
    <aside className="collection-panel" aria-label={`${name}, selected`}>
      {/* The picture's right-click is the collection's menu. */}
      <div className="hero-picture-hold" {...holdForMenu(name, () => (menu.length ? menu : [{ label: "View collection", onSelect: onOpen }]))}>
        <CollectionPicture
          collection={{ id: c?.id ?? name, picture: c?.picture ?? null, picturePath: c?.picturePath ?? null, covers }}
          className="panel-picture"
          shape="square"
          cref={selected}
        />
      </div>
      <div className="panel-title" data-item-menu>
        {/* Only a badge chosen for it, never a built-in one (embre, 11 December). */}
        {c?.badge && !smartOne && <Badge name={c.badge} size={22} />}
        <h2>{name}</h2>
        {menu.length > 0 && <Menu label={`More for ${name}`} trigger={<Icon name="more" />} items={menu} />}
      </div>
      <p className="panel-meta">
        {bookCount(detail.books.length)}
        {kindLabel && <> · {kindLabel}</>}
      </p>
      {description && <p className="panel-description">{description}</p>}

      <h3 className="panel-heading">Books in this collection</h3>
      {detail.books.length === 0 ? (
        <p className="muted panel-empty">
          {selected.kind === "collection" && c?.kind !== "shelf"
            ? "No books yet. Add them from any book's … menu, or from the collection itself."
            : "No books here right now."}
        </p>
      ) : (
        <ul className="panel-books">
          {detail.books.slice(0, PANEL_BOOKS).map((b) => (
            <li key={b.id} {...bookContextMenu(b, actions, detail.books)}>
              {/* A click does what it does everywhere: details, and a double click opens it. */}
              <button type="button" className="panel-book" onClick={() => clickBook(b, actions)} title={b.title}>
                <BookCover book={b} size="s" />
                <span className="panel-book-text">
                  <span className="panel-book-title">{b.title}</span>
                  <span className="panel-book-author">{authorLine(b.authors)}</span>
                  {b.status === "in_progress" && <span className="panel-book-progress">{percent(b.totalProgression)}</span>}
                </span>
              </button>
              <BookMore book={b} actions={actions} around={detail.books} className="icon-btn icon-btn-s panel-book-more" size={16} />
            </li>
          ))}
        </ul>
      )}
      {detail.books.length > PANEL_BOOKS && (
        <p className="muted panel-more">and {bookCount(detail.books.length - PANEL_BOOKS)} more</p>
      )}
      <button type="button" className="btn btn-quiet btn-wide panel-view" onClick={onOpen}>
        View collection <Icon name="arrowRight" size={16} />
      </button>
    </aside>
  );
}
