import { useState } from "react";
import type { CollectionRef, CollectionSummary, CoverRef, MissingCover, SeriesSummary, SmartSummary } from "../api/types";
import { useCompendiumCovers } from "./coverPicks";
import { useNarrow } from "../lib/useNarrow";
import { BookCover } from "../components/BookCover";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { holdForMenu } from "../components/ContextMenu";
import { Stars } from "../components/StarRating";
import { hashOf } from "../lib/format";
import { Badge } from "./badges";
import type { ReorderProps } from "./useReorder";
import { bookCount, KIND_LABEL, pictureUrl, SMART_INFO } from "./collectionInfo";
import type { GalleryShape } from "./gallery";

/** A collection's picture, or a quiet tone when it has none. */
export function CollectionPicture({
  collection,
  className = "",
  shape = "wide",
  cref,
}: {
  /** Which compendium it is, for the covers chosen for it. */
  cref?: CollectionRef | null;
  collection: Pick<CollectionSummary, "id" | "picture" | "picturePath" | "covers">;
  className?: string;
  /** Which shape of gallery picture fits the space: banners take the wide one. */
  shape?: GalleryShape;
}) {
  const src = pictureUrl(collection, shape);
  // The covers chosen for it (embre, 11 December), or its first three.
  const covers = useCompendiumCovers(src ? null : (cref ?? null), collection.covers);
  return (
    <span className={`collection-picture ${className}`} data-tone={hashOf(collection.id) % 4}>
      {src ? (
        <img className={collection.picture?.startsWith("gallery:") ? undefined : "private-picture"} src={src} alt="" draggable={false} />
      ) : (
        <span className="collection-picture-covers">
          {covers.slice(0, 3).map((c) => (
            <BookCover key={c.id} book={c} size="m" />
          ))}
        </span>
      )}
    </span>
  );
}

export function CoverStrip({ covers, count, missing = [] }: { covers: CoverRef[]; count: number; missing?: MissingCover[] }) {
  const lacking = missing.slice(0, Math.max(0, 3 - covers.length));
  return (
    <span className="cover-strip">
      {covers.map((c) => (
        <BookCover key={c.id} book={c} size="m" />
      ))}
      {lacking.map((m, i) => (
        <MissingStripCover key={`missing-${i}`} book={m} />
      ))}
      {Array.from({ length: Math.max(0, 3 - covers.length - lacking.length) }, (_, i) => (
        <span key={i} className="cover-strip-empty" aria-hidden>
          {i === 0 && count === 0 ? "Empty" : ""}
        </span>
      ))}
    </span>
  );
}

/** A book of the series the library lacks, greyed out as on the series' own page. */
function MissingStripCover({ book }: { book: MissingCover }) {
  const [failed, setFailed] = useState(false);
  return (
    <span className="cover cover-m missing-cover" title={`${book.title} (missing)`}>
      {book.coverUrl && !failed ? (
        <img className="private-picture" src={book.coverUrl} alt="" draggable={false} onError={() => setFailed(true)} />
      ) : (
        <span className="cover-generated missing-blank">
          <span className="cover-title">{book.title}</span>
        </span>
      )}
    </span>
  );
}

export function SmartCard({
  smart,
  info: given,
  menu,
  selected,
  reorder,
  onSelect,
  onOpen,
}: {
  smart: SmartSummary | { count: number };
  /** For a smart compendium that isn't one of the fixed kinds, such as "Downloaded on". */
  info?: { name: string; badge: string; description: string };
  /** Its right-click (or held) menu, such as Show in Sanctum. */
  menu?: () => MenuEntry[];
  selected: boolean;
  reorder?: ReorderProps;
  onSelect: () => void;
  onOpen: () => void;
}) {
  const info = given ?? ("kind" in smart ? SMART_INFO[smart.kind] : undefined);
  if (!info) return null;
  return (
    <li {...reorder} {...(menu ? holdForMenu(info.name, menu) : {})}>
      <button
        type="button"
        className={`smart-card${selected ? " is-selected" : ""}`}
        onClick={onSelect}
        onDoubleClick={onOpen}
        aria-pressed={selected}
        title={info.description || undefined}
      >
        <Badge name={info.badge} size={20} />
        <span className="smart-text">
          <span className="smart-name">{info.name}</span>
          <span className="smart-count">{bookCount(smart.count)}</span>
        </span>
      </button>
    </li>
  );
}

export function CollectionCard({
  collection,
  layout,
  selected,
  menu,
  reorder,
  onSelect,
  onOpen,
}: {
  collection: CollectionSummary;
  layout: "grid" | "list";
  selected: boolean;
  reorder?: ReorderProps;
  menu: MenuEntry[];
  onSelect: () => void;
  onOpen: () => void;
}) {
  return (
    <li {...reorder} className={`collection-card collection-card-${layout}${selected ? " is-selected" : ""}`} data-tone={hashOf(collection.id) % 4}>
      <button type="button" className="collection-card-open" onClick={onSelect} onDoubleClick={onOpen} aria-pressed={selected}>
        <span className="collection-card-head">
          <span className="collection-card-name">
            {/* A pinned collection's pin, on an iPhone (embre, 30 December: "fine for now"). */}
            {collection.pinned && <Icon name="pin" size={16} className="collection-pin" />}
            <Badge name={collection.badge} size={16} />
            {collection.name}
          </span>
          <span className="collection-card-meta">
            {bookCount(collection.count)}
            {collection.kind === "reading_list" && <> · {KIND_LABEL.reading_list}</>}
            {collection.rating !== null && <Stars value={collection.rating} size={11} label={`Average rating ${collection.rating.toFixed(1)} of 5`} />}
          </span>
        </span>
        {layout === "grid" ? (
          pictureUrl(collection) ? (
            <CollectionPicture collection={collection} className="collection-card-picture" />
          ) : (
            <ChosenStrip cref={{ kind: "collection", id: collection.id }} covers={collection.covers} count={collection.count} />
          )
        ) : (
          <span className="collection-card-desc">{collection.description}</span>
        )}
      </button>
      <Menu label={`More for ${collection.name}`} trigger={<Icon name="more" />} items={menu} />
    </li>
  );
}

export function SeriesCard({
  series,
  layout,
  selected,
  onSelect,
  onOpen,
  hold,
}: {
  series: SeriesSummary;
  layout: "grid" | "list";
  selected: boolean;
  onSelect: () => void;
  onOpen: () => void;
  /** Its right-click and press-and-hold menu, where it has one. */
  hold?: object;
}) {
  const narrow = useNarrow();
  return (
    <li className={`collection-card collection-card-${layout}${selected ? " is-selected" : ""}`} data-tone={hashOf(series.name) % 4} {...hold}>
      <button type="button" className="collection-card-open" onClick={onSelect} onDoubleClick={onOpen} aria-pressed={selected}>
        <span className="collection-card-head">
          <span className="collection-card-name">
            {/* No icon on a computer's cards (embre, 11 December). */}
            {narrow && <Badge name="scroll" size={16} />}
            {series.name}
          </span>
          <span className="collection-card-meta">
            {bookCount(series.count)} · Series
          </span>
        </span>
        {layout === "grid" ? (
          <ChosenStrip cref={{ kind: "series", name: series.name }} covers={series.covers} count={series.count} missing={series.missing} />
        ) : (
          <span className="collection-card-desc">{series.authors[0] ?? ""}</span>
        )}
      </button>
    </li>
  );
}

/** A cover strip of the covers chosen for a compendium, or its first three. */
export function ChosenStrip({ cref, covers, count, missing }: { cref: CollectionRef | null; covers: CoverRef[]; count: number; missing?: MissingCover[] }) {
  const shown = useCompendiumCovers(cref, covers);
  return <CoverStrip covers={shown} count={count} missing={shown === covers ? missing : []} />;
}

/**
 * A smart list on the Compendium page (embre, 11 December): a card like your
 * collections', with its covers and no icon.
 */
export function ListCard({
  cref,
  name,
  meta,
  description,
  covers,
  missing,
  count,
  layout,
  selected = false,
  menu,
  reorder,
  onSelect,
  onOpen,
}: {
  cref: CollectionRef | null;
  name: string;
  meta: string;
  description?: string;
  covers: CoverRef[];
  missing?: MissingCover[];
  count: number;
  layout: "grid" | "list";
  selected?: boolean;
  menu?: () => MenuEntry[];
  reorder?: ReorderProps;
  onSelect: () => void;
  onOpen: () => void;
}) {
  return (
    <li
      {...reorder}
      className={`collection-card collection-card-${layout}${selected ? " is-selected" : ""}`}
      data-tone={hashOf(name) % 4}
      {...(menu ? holdForMenu(name, menu) : {})}
    >
      <button type="button" className="collection-card-open" onClick={onSelect} onDoubleClick={onOpen} aria-pressed={selected} title={description || undefined}>
        <span className="collection-card-head">
          <span className="collection-card-name">{name}</span>
          <span className="collection-card-meta">{meta}</span>
        </span>
        {layout === "grid" ? (
          <ChosenStrip cref={cref} covers={covers} count={count} missing={missing} />
        ) : (
          <span className="collection-card-desc">{description}</span>
        )}
      </button>
      {menu && <Menu label={`More for ${name}`} trigger={<Icon name="more" />} items={menu} />}
    </li>
  );
}

/**
 * A smart list on an upright iPhone (embre, 30 December): one row with its
 * icon, name, how many books and its ••• menu.
 */
export function SmartRow({
  badge,
  name,
  meta,
  menu,
  reorder,
  onOpen,
}: {
  badge: string;
  name: string;
  meta: string;
  menu?: () => MenuEntry[];
  reorder?: ReorderProps;
  onOpen: () => void;
}) {
  return (
    <li {...reorder} className="smart-row-item" {...(menu ? holdForMenu(name, menu) : {})}>
      <button type="button" className="smart-row-open" onClick={onOpen}>
        <Badge name={badge} size={24} />
        <span className="smart-row-name">{name}</span>
        <span className="smart-row-count">{meta}</span>
      </button>
      {menu ? <Menu label={`More for ${name}`} trigger={<Icon name="more" />} items={menu} /> : <span className="smart-row-spacer" aria-hidden />}
    </li>
  );
}
