// The covers a compendium shows (embre, 11 December): up to three books chosen
// from it, "random" (drawn from its books each time it shows), or "none"
// (its plain card). With nothing chosen it shows its first three books, as
// before. The first cover is the one Sanctum and the Bookshelf show.
//
// Kept for every kind of compendium alike (your collections, the smart lists,
// another device's), by the same names as Sanctum's picks, and synced with
// them (keptStore.ts, the "sanctum" record).

import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview, CollectionRef, CoverRef } from "../api/types";

export const COVERS_KEY = "tbv.compendium.covers";
export const COVERS_CHANGED = "tbv:compendium-covers";
/** Three at most (embre, 11 December). */
export const MOST_COVERS = 3;

export type CoverPick = "none" | "random" | string[];

/** How a compendium is named among the picks. */
export function coverKey(ref: CollectionRef): string | null {
  switch (ref.kind) {
    case "collection":
      return `collection:${ref.id}`;
    case "smart":
      return `smart:${ref.smart}`;
    case "device":
      return `device:${ref.id}`;
    case "series":
      return `series:${ref.name.trim().toLowerCase()}`;
    default:
      return null;
  }
}

const usable = (v: unknown): v is CoverPick =>
  v === "none" || v === "random" || (Array.isArray(v) && v.every((x) => typeof x === "string"));

export function readCoverPicks(): Record<string, CoverPick> {
  try {
    const all = JSON.parse(localStorage.getItem(COVERS_KEY) ?? "{}") as unknown;
    if (!all || typeof all !== "object" || Array.isArray(all)) return {};
    return Object.fromEntries(Object.entries(all).filter(([, v]) => usable(v))) as Record<string, CoverPick>;
  } catch {
    return {};
  }
}

/** What a compendium shows, or undefined for its first three books. */
export function coverPickOf(ref: CollectionRef, picks = readCoverPicks()): CoverPick | undefined {
  const key = coverKey(ref);
  return key ? picks[key] : undefined;
}

/** Sets what it shows; null goes back to its first three books. */
export function setCoverPick(ref: CollectionRef, pick: CoverPick | null) {
  const key = coverKey(ref);
  if (!key) return;
  const all = readCoverPicks();
  if (pick === null || (Array.isArray(pick) && !pick.length)) delete all[key];
  else all[key] = Array.isArray(pick) ? [...new Set(pick)].slice(0, MOST_COVERS) : pick;
  try {
    localStorage.setItem(COVERS_KEY, JSON.stringify(all));
  } catch {
    // Private windows: not kept.
  }
  window.dispatchEvent(new Event(COVERS_CHANGED));
}

/**
 * Set as compendium cover › Cover 1, 2 or 3: the book takes that place, and
 * leaves any other place it had. Places before it that are empty close up.
 */
export function placeCover(ref: CollectionRef, slot: number, bookId: string) {
  const had = coverPickOf(ref);
  const list = (Array.isArray(had) ? had : []).filter((id) => id !== bookId);
  list.splice(Math.min(slot, list.length), slot < list.length ? 1 : 0, bookId);
  setCoverPick(ref, list);
}

/** Every pick, kept up to date. */
export function useCoverPicks(): Record<string, CoverPick> {
  const [picks, setPicks] = useState(readCoverPicks);
  useEffect(() => {
    const again = () => setPicks(readCoverPicks());
    window.addEventListener(COVERS_CHANGED, again);
    window.addEventListener("storage", again);
    return () => {
      window.removeEventListener(COVERS_CHANGED, again);
      window.removeEventListener("storage", again);
    };
  }, []);
  return picks;
}

const coverOf = ({ id, title, authors, coverPath }: BookPreview | CoverRef): CoverRef => ({ id, title, authors, coverPath });

/** Up to three, in a random order: a new draw each time it's asked for. */
export function drawCovers<T>(books: T[], most = MOST_COVERS): T[] {
  const pool = [...books];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, most);
}

/**
 * The covers a compendium's card shows: the chosen ones, a random draw, none,
 * or `first` (its first three) when nothing is chosen.
 */
export function useCompendiumCovers(ref: CollectionRef | null, first: CoverRef[]): CoverRef[] {
  const picks = useCoverPicks();
  const pick = ref ? coverPickOf(ref, picks) : undefined;
  const pickKey = JSON.stringify(pick ?? null);
  const refKey = JSON.stringify(ref);
  const [found, setFound] = useState<CoverRef[] | null>(null);
  useEffect(() => {
    setFound(null);
    if (!ref || pick === undefined || pick === "none") return;
    let current = true;
    const ask =
      pick === "random"
        ? api.getCollection(ref).then((d) => drawCovers(d.books).map(coverOf))
        : api
            .getLibrary({ shelf: "all", sort: "recently_added", search: null, formats: [], location: null, ids: pick, page: 0, pageSize: MOST_COVERS, omitFacets: true })
            // In the order chosen; a book that's gone is left out.
            .then((p) => pick.flatMap((id) => p.books.filter((b) => b.id === id).map(coverOf)));
    ask.then(
      (covers) => current && setFound(covers),
      () => current && setFound([]),
    );
    return () => {
      current = false;
    };
    // `pickKey` and `refKey` stand for `pick` and `ref`, new objects on each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pickKey, refKey]);
  if (pick === undefined) return first;
  if (pick === "none") return [];
  return found ?? [];
}
