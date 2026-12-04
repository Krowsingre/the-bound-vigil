// The collections and smart compendiums chosen for Sanctum's Compendium row
// (embre, 4 December): "Show in Sanctum" in any collection's menu adds one,
// "Remove from Sanctum" takes it off, and the row shows them in the order
// chosen. With none chosen, the row picks for itself as before. Kept in the
// window's storage and synced to every device as one of the kept lists
// (keptStore.ts, tbv-core kept.rs).

import { useEffect, useState } from "react";
import type { CollectionRef } from "../api/types";
import type { MenuEntry } from "../components/Menu";

export const SANCTUM_KEY = "tbv.sanctum.compendiums";
export const SANCTUM_CHANGED = "tbv:sanctum-compendiums";
/** Five at most, so they fit one row (embre, 4 December). */
export const SANCTUM_MOST = 5;

/** How a collection is named in the list. Series aren't offered. */
export function pickOf(ref: CollectionRef): string | null {
  switch (ref.kind) {
    case "collection":
      return `collection:${ref.id}`;
    case "smart":
      return `smart:${ref.smart}`;
    case "device":
      return `device:${ref.id}`;
    default:
      return null;
  }
}

export function readPicks(): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(SANCTUM_KEY) ?? "[]") as unknown;
    return Array.isArray(list) ? list.filter((p): p is string => typeof p === "string") : [];
  } catch {
    return [];
  }
}

export function writePicks(list: string[]) {
  try {
    if (list.length) localStorage.setItem(SANCTUM_KEY, JSON.stringify([...new Set(list)].slice(0, SANCTUM_MOST)));
    else localStorage.removeItem(SANCTUM_KEY);
  } catch {
    // Private windows: not kept.
  }
  window.dispatchEvent(new Event(SANCTUM_CHANGED));
}

/** Moves one a place earlier (-1) or later (+1). */
export function movePick(pick: string, by: -1 | 1) {
  const list = readPicks();
  const from = list.indexOf(pick);
  const to = from + by;
  if (from < 0 || to < 0 || to >= list.length) return;
  [list[from], list[to]] = [list[to], list[from]];
  writePicks(list);
}

/** The list as it is now, kept up to date. */
export function useSanctumPicks(): string[] {
  const [picks, setPicks] = useState(readPicks);
  useEffect(() => {
    const again = () => setPicks(readPicks());
    window.addEventListener(SANCTUM_CHANGED, again);
    window.addEventListener("storage", again);
    return () => {
      window.removeEventListener(SANCTUM_CHANGED, again);
      window.removeEventListener("storage", again);
    };
  }, []);
  return picks;
}

/** "Show in Sanctum" or "Remove from Sanctum", for any collection's menu. */
export function sanctumEntry(ref: CollectionRef): MenuEntry[] {
  const pick = pickOf(ref);
  if (!pick) return [];
  const shown = readPicks().includes(pick);
  return [
    shown
      ? { label: "Remove from Sanctum", icon: "home", onSelect: () => writePicks(readPicks().filter((p) => p !== pick)) }
      : readPicks().length >= SANCTUM_MOST
        ? { label: "Show in Sanctum", icon: "home", hint: "Sanctum holds five", disabled: true }
        : { label: "Show in Sanctum", icon: "home", onSelect: () => writePicks([...readPicks(), pick]) },
  ];
}
