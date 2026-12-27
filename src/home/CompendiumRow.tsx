// Sanctum's Compendium row: the collections and smart compendiums chosen with
// "Show in Sanctum", in their order (embre, 4 December). With none chosen, your
// collections on their pictures, pinned ones first, or with none of your own
// yet, the smart compendiums. Each card says how many books it holds.

import { collectionGrimoireEntries } from "../localsend/SendWithLocalSend";
import { useEffect, useState } from "react";
import { Marquee } from "../components/Marquee";
import { api } from "../api";
import type { CollectionRef, CollectionSummary, CollectionsOverview, CoverRef, SmartKind } from "../api/types";
import { BookCover } from "../components/BookCover";
import { useCompendiumCovers } from "../collections/coverPicks";
import { Badge } from "../collections/badges";
import { deviceInfo, pictureUrl, SMART_INFO } from "../collections/collectionInfo";
import { collectionDownloadEntries } from "../collections/CollectionDownloads";
import { movePick, readPicks, writePicks, useSanctumPicks } from "./sanctumCompendiums";
import { GALLERY, galleryUrl } from "../collections/gallery";
import { hashOf } from "../lib/format";
import { EmptyNote, Section } from "./Section";
import { useNarrow } from "../lib/useNarrow";
import { holdForMenu } from "../components/ContextMenu";
import type { MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { askOathkin } from "../library/SendToOathkin";

/** Sanctum shows five collections at most (embre, 4 December). */
export const SHOWN = 5;

interface Card {
  key: string;
  name: string;
  count: number;
  badge: string | null;
  /** Its own picture (a painting or one of yours), which shows instead of a cover. */
  picture: string | null;
  /** The compendium, for the covers chosen for it, and its first books' covers. */
  cref: CollectionRef;
  covers: CoverRef[];
  /** A cover or your own picture, hidden in privacy mode; gallery paintings stay. */
  own: boolean;
  open: () => void;
  /** Its right-click (or held) menu, as on the Compendium page (embre, 3 December). */
  menu: () => MenuEntry[];
}

/** A gallery painting for a collection that has no picture of its own, the same one each time. */
const paintingFor = (id: string) => galleryUrl(GALLERY[hashOf(id) % GALLERY.length].name, "square");

/** The size of Recently added's covers, so the collections match them exactly. */
function useCoverSize() {
  const [size, setSize] = useState<{ width: number; gap: string } | null>(null);
  useEffect(() => {
    const shelf = document.querySelector<HTMLElement>(".recent .shelf");
    if (!shelf || typeof ResizeObserver !== "function") return;
    const measure = () => {
      const first = shelf.querySelector("li");
      const width = first?.getBoundingClientRect().width;
      setSize(width ? { width: Math.round(width * 100) / 100, gap: getComputedStyle(shelf).columnGap } : null);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(shelf);
    return () => watch.disconnect();
  }, []);
  return size;
}

const items = (n: number) => `${n.toLocaleString()} ${n === 1 ? "item" : "items"}`;

/**
 * A compendium's one cover (embre, 11 December): its picture if it has one,
 * else the first of its covers (Cover 1, or its first book), else a painting.
 */
function CardCover({ card }: { card: Card }) {
  const covers = useCompendiumCovers(card.cref, card.covers);
  const first = covers[0];
  return (
    <span className="cover compendium-cover">
      {card.picture ? (
        <img className={card.own ? "private-picture" : undefined} src={card.picture} alt="" loading="lazy" draggable={false} />
      ) : first ? (
        <BookCover book={first} size="m" />
      ) : (
        <img src={paintingFor(card.key) ?? undefined} alt="" loading="lazy" draggable={false} />
      )}
      {card.badge && (
        <span className="compendium-cover-badge">
          <Badge name={card.badge} size={18} />
        </span>
      )}
    </span>
  );
}

export function CompendiumRow({
  bare = false,
  fixedSlots = false,
  refreshKey,
  onOpenCollection,
  onOpenCompendium,
  onOpenRef,
  onViewAll,
}: {
  refreshKey: number;
  fixedSlots?: boolean;
  onOpenCollection: (id: string) => void;
  onOpenCompendium: (kind: SmartKind) => void;
  /** Opens another device's compendium. */
  onOpenRef?: (ref: CollectionRef) => void;
  onViewAll: () => void;
  /** Just the covers, for the Bookshelf's Compendium tab (embre, 11 December). */
  bare?: boolean;
}) {
  const narrow = useNarrow();
  const toast = useToast();
  const [reload, setReload] = useState(0);
  const [overview, setOverview] = useState<CollectionsOverview | null>(null);
  useEffect(() => {
    let current = true;
    api.getCollectionsOverview().then(
      (o) => current && setOverview(o),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [refreshKey, reload]);

  const picks = useSanctumPicks();
  const beside = useCoverSize();
  const own = overview ? [...overview.pinned, ...overview.collections.filter((c) => !overview.pinned.some((p) => p.id === c.id))] : [];
  // A chosen card's own entries: move it along, or take it off (embre, 4 December).
  const pickEntries = (pick: string): MenuEntry[] => {
    const at = picks.indexOf(pick);
    if (at < 0) return [];
    return [
      "divider",
      ...(at > 0 ? [{ label: "Move earlier", icon: "chevronLeft" as const, onSelect: () => movePick(pick, -1) }] : []),
      ...(at < picks.length - 1 ? [{ label: "Move later", icon: "chevronRight" as const, onSelect: () => movePick(pick, 1) }] : []),
      { label: "Remove from Sanctum", icon: "close", onSelect: () => writePicks(readPicks().filter((p) => p !== pick)) },
    ];
  };
  const ownCard = (c: CollectionSummary): Card => {
        const open = () => onOpenCollection(c.id);
        const menu = (): MenuEntry[] => [
          { label: "Open", onSelect: open },
          {
            label: c.pinned ? "Unpin from the top" : "Pin to the top",
            onSelect: () =>
              void api
                .updateCollection(c.id, { name: c.name, description: c.description, kind: c.kind, badge: c.badge, pinned: !c.pinned, rules: c.rules })
                .then(() => setReload((n) => n + 1), (e: unknown) => toast(String(e))),
          },
          ...(api.sendToFriend && c.kind !== "shelf"
            ? [{
                label: "Share to Oathkin…",
                icon: "person" as const,
                onSelect: () =>
                  void api.getCollection({ kind: "collection", id: c.id }).then(
                    ({ books }) => (books.length ? askOathkin(books, c.name) : toast(`${c.name} has no books to send.`)),
                    (e: unknown) => toast(String(e)),
                  ),
              }]
            : []),
          ...collectionGrimoireEntries({ kind: "collection", id: c.id }, c.name, toast),
          "divider",
          { label: "Edit in the Compendium", icon: "edit", hint: "Picture, badge, books", onSelect: open },
          ...pickEntries(`collection:${c.id}`),
          ...collectionDownloadEntries({ kind: "collection", id: c.id }, c.name),
        ];
        return { key: c.id, name: c.name, count: c.count, badge: c.badge, picture: pictureUrl(c), own: !!pictureUrl(c) && !c.picture?.startsWith("gallery:"), cref: { kind: "collection", id: c.id }, covers: c.covers, open, menu };
  };
  const smartCard = (kind: SmartKind, count: number, covers: CoverRef[] = []): Card => {
    const open = () => onOpenCompendium(kind);
    // No built-in badge (embre, 11 December): only one you chose shows.
    return { key: kind, name: SMART_INFO[kind].name, count, badge: null, picture: null, own: false, cref: { kind: "smart", smart: kind }, covers, open, menu: (): MenuEntry[] => [{ label: "Open", onSelect: open }, ...pickEntries(`smart:${kind}`), ...collectionGrimoireEntries({ kind: "smart", smart: kind }, SMART_INFO[kind].name, toast), ...collectionDownloadEntries({ kind: "smart", smart: kind }, SMART_INFO[kind].name)] };
  };
  const chosen: Card[] = !overview
    ? []
    : picks.flatMap((pick): Card[] => {
        const [kind, ...rest] = pick.split(":");
        const id = rest.join(":");
        if (kind === "collection") {
          const c = overview.collections.find((x) => x.id === id) ?? overview.pinned.find((x) => x.id === id);
          return c ? [ownCard(c)] : [];
        }
        if (kind === "smart") {
          const s = overview.smart.find((x) => x.kind === id);
          return s ? [smartCard(s.kind, s.count, s.covers)] : [];
        }
        if (kind === "device") {
          const d = overview.devices?.find((x) => x.id === id);
          if (!d) return [];
          const ref: CollectionRef = { kind: "device", id: d.id, name: d.name, device: d.kind };
          const info = deviceInfo(ref);
          const open = () => onOpenRef?.(ref);
          return [{ key: pick, name: info.name, count: d.count, badge: null, picture: null, own: false, cref: ref, covers: d.covers ?? [], open, menu: (): MenuEntry[] => [{ label: "Open", onSelect: open }, ...pickEntries(pick), ...collectionGrimoireEntries(ref, info.name, toast), ...collectionDownloadEntries(ref, info.name)] }];
        }
        return [];
      });
  // Sanctum's Bookshelf shows only the compendiums you chose for it, never
  // ones it picked itself that you couldn't take off (embre, 12 December).
  const cards: Card[] = chosen.length || bare
    ? chosen
    : own.length
      ? own.slice(0, SHOWN).map(ownCard)
      : (overview?.smart ?? [])
          // Sent to device is gone from the computer (embre, 21 November); phones keep it until the mobile update.
          .filter((s) => s.kind !== "recently_added" && (narrow || s.kind !== "send_to_device"))
          .slice(0, SHOWN)
          .map((s) => smartCard(s.kind, s.count, s.covers));

  const shelf = (
    <ul className="shelf compendium-shelf">
      {cards.slice(0, SHOWN).map((c) => (
        <li key={c.key} {...holdForMenu(c.name, c.menu)}>
          <button type="button" className="shelf-book compendium-book" onClick={c.open} title={c.name}>
            <CardCover card={c} />
            <Marquee className="book-title">{c.name}</Marquee>
            <span className="book-author">{items(c.count)}</span>
          </button>
        </li>
      ))}
    </ul>
  );
  if (bare)
    return (
      <div className="room-compendium">
        {overview && cards.length === 0 ? <EmptyNote>Choose Show in Sanctum in a compendium's menu to see it here.</EmptyNote> : shelf}
        <div className="room-tab-foot">
          <button type="button" className="view-all" onClick={onViewAll}>View all <span aria-hidden>→</span></button>
        </div>
      </div>
    );
  return (
    <Section title="Compendium" className="compendium-row" onViewAll={onViewAll}>
      {!fixedSlots && overview && cards.length === 0 ? (
        <EmptyNote>Collections you make in the Compendium will show here.</EmptyNote>
      ) : (
        // Shaped and named like the book covers in the rows beside it, five at most (embre, 4 December).
        <ul className="shelf compendium-shelf" style={!fixedSlots && beside ? { gridTemplateColumns: `repeat(${SHOWN}, ${beside.width}px)`, columnGap: beside.gap } : undefined}>
          {cards.slice(0, SHOWN).map((c) => (
            <li key={c.key} {...holdForMenu(c.name, c.menu)}>
              <button type="button" className="shelf-book compendium-book" onClick={c.open} title={c.name}>
                <CardCover card={c} />
                <Marquee className="book-title">{c.name}</Marquee>
                <span className="book-author">{items(c.count)}</span>
              </button>
            </li>
          ))}
          {fixedSlots && Array.from({ length: SHOWN - Math.min(SHOWN, cards.length) }, (_, index) => (
            <li key={`empty-${index}`} className="compendium-slot-empty" aria-hidden="true"><span className="cover" /></li>
          ))}
        </ul>
      )}
    </Section>
  );
}
