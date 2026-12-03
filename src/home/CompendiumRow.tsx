// Sanctum's Compendium row: your collections on their pictures, pinned
// ones first, each with how many books it holds. With none of your own yet,
// it shows the smart compendiums instead.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { CollectionsOverview, SmartKind } from "../api/types";
import { Badge } from "../collections/badges";
import { pictureUrl, SMART_INFO } from "../collections/collectionInfo";
import { GALLERY, galleryUrl } from "../collections/gallery";
import { hashOf } from "../lib/format";
import { EmptyNote, Section } from "./Section";
import { useNarrow } from "../lib/useNarrow";
import { holdForMenu } from "../components/ContextMenu";
import type { MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { askOathkin } from "../library/SendToOathkin";

const SHOWN = 4;

interface Card {
  key: string;
  name: string;
  count: number;
  badge: string | null;
  picture: string | null;
  /** A cover or your own picture, hidden in privacy mode; gallery paintings stay. */
  own: boolean;
  open: () => void;
  /** Its right-click (or held) menu, as on the Compendium page (embre, 3 December). */
  menu: () => MenuEntry[];
}

/** A gallery painting for a collection that has no picture of its own, the same one each time. */
const paintingFor = (id: string) => galleryUrl(GALLERY[hashOf(id) % GALLERY.length].name, "wide");

const items = (n: number) => `${n.toLocaleString()} ${n === 1 ? "item" : "items"}`;

export function CompendiumRow({
  refreshKey,
  onOpenCollection,
  onOpenCompendium,
  onViewAll,
}: {
  refreshKey: number;
  onOpenCollection: (id: string) => void;
  onOpenCompendium: (kind: SmartKind) => void;
  onViewAll: () => void;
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

  const own = overview ? [...overview.pinned, ...overview.collections.filter((c) => !overview.pinned.some((p) => p.id === c.id))] : [];
  const cards: Card[] = own.length
    ? own.slice(0, SHOWN).map((c) => {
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
          "divider",
          { label: "Edit in the Compendium", icon: "edit", hint: "Picture, badge, books", onSelect: open },
        ];
        return { key: c.id, name: c.name, count: c.count, badge: c.badge, picture: pictureUrl(c) ?? paintingFor(c.id), own: !!pictureUrl(c) && !c.picture?.startsWith("gallery:"), open, menu };
      })
    : (overview?.smart ?? [])
        // Sent to device is gone from the computer (embre, 21 November); phones keep it until the mobile update.
        .filter((s) => s.kind !== "recently_added" && (narrow || s.kind !== "send_to_device"))
        .slice(0, SHOWN)
        .map((s) => {
          const open = () => onOpenCompendium(s.kind);
          return { key: s.kind, name: SMART_INFO[s.kind].name, count: s.count, badge: SMART_INFO[s.kind].badge, picture: paintingFor(s.kind), own: false, open, menu: (): MenuEntry[] => [{ label: "Open", onSelect: open }] };
        });

  return (
    <Section title="Compendium" className="compendium-row" onViewAll={onViewAll}>
      {overview && cards.length === 0 ? (
        <EmptyNote>Collections you make in the Compendium will show here.</EmptyNote>
      ) : (
        <ul className="compendium-cards">
          {cards.map((c) => (
            <li key={c.key} {...holdForMenu(c.name, c.menu)}>
              <button type="button" className="compendium-card" onClick={c.open} title={c.name}>
                {c.picture && <img className={c.own ? "private-picture" : undefined} src={c.picture} alt="" loading="lazy" draggable={false} />}
                <span className="compendium-card-text">
                  <span className="compendium-card-name">
                    <Badge name={c.badge} size={22} />
                    {c.name}
                  </span>
                  <span className="compendium-card-count">{items(c.count)}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
