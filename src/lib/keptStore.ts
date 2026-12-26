// What TBV keeps in the app window's own storage, made safe (embre, 1 December).
// That storage can be emptied by an update, so:
//
// 1. Lists people make or choose are kept in the library and synced, as a
//    handful of records (one per kind of list, see tbv-core kept.rs), each
//    item carrying when it last changed, so two devices merge item by item.
//    A record is only touched, and so only sent, when an item really changes;
//    changes are gathered for 30 seconds and sent when TBV closes or goes to
//    the background.
// 2. Everything else of TBV's there (Nexus tabs, view choices and the rest)
//    is copied into the library on this device only, and put back if the
//    window's storage comes back empty.

import { api, isApp } from "../api";
import { onBeforeQuit } from "./beforeQuit";

type Id = (item: unknown) => string | null;
type Shape =
  | "whole"
  | "map"
  | { list: Id; order?: (a: unknown, b: unknown) => number };

const field = (item: unknown, name: string): unknown =>
  item && typeof item === "object"
    ? (item as Record<string, unknown>)[name]
    : undefined;
const text = (item: unknown, name: string) => {
  const v = field(item, name);
  return typeof v === "string" ? v : null;
};
const newestFirst = (name: string) => (a: unknown, b: unknown) =>
  String(field(b, name) ?? "").localeCompare(String(field(a, name) ?? ""));

/** Synced lists, by record name: each stored value and how its items are told apart. */
export const KEPT_LISTS: Record<string, Record<string, Shape>> = {
  watch: {
    "tbv.watch.list": {
      list: (w) =>
        field(w, "kind") === "author"
          ? `a:${(text(w, "name") ?? "").trim().toLowerCase()}`
          : field(w, "kind") === "series"
            ? `s:${(text(w, "name") ?? "").trim().toLowerCase()}`
            : text(w, "key") && `b:${text(w, "key")}`,
    },
    "tbv.watch.news": {
      list: (n) => text(n, "key") && `${text(n, "kind")}:${text(n, "key")}`,
      order: newestFirst("foundAt"),
    },
  },
  series: {
    "tbv.series.news": {
      list: (n) => text(n, "key") && `${text(n, "series")}|${text(n, "key")}`,
      order: newestFirst("foundAt"),
    },
    "tbv.series.lastCheck": "whole",
  },
  directions: { "reader.directions": "map" },
  reading_list: {
    "tbv.browser.reading": {
      list: (e) => text(e, "bookId"),
      order: (a, b) =>
        Number(field(b, "at") ?? 0) - Number(field(a, "at") ?? 0),
    },
  },
  duplicates: { "tbv.duplicates": "whole" },
  scribe_stores: {
    "tbv.editions.stores": { list: (s) => (typeof s === "string" ? s : null) },
    "tbv.preflight.stores": { list: (s) => (typeof s === "string" ? s : null) },
  },
  languages: {
    "tbv.translate.into": "whole",
    "tbv.bible.translation": "whole",
  },
  // The collections chosen for Sanctum's Compendium row, in order (embre, 4 December).
  // And the covers each compendium shows (embre, 11 December).
  sanctum: { "tbv.sanctum.compendiums": "whole", "tbv.compendium.covers": "map" },
  // Attunement › Nexus › Metadata / services providers (src/lib/providers.ts),
  // read by TBV's core too (tbv-core providers.rs).
  providers: {
    "tbv.providers": { list: (a) => (typeof a === "string" ? a.toLowerCase() : null) },
    "tbv.providers.picked": "whole",
    "tbv.providers.googleKey": "whole",
  },
  // Read by imports too (tbv-core library.rs blocked_authors).
  blocked_authors: {
    "tbv.blocked.authors": {
      list: (a) => (typeof a === "string" ? a.trim().toLowerCase() : null),
    },
  },
};

/** Sent so open pages read their lists again (alongside a storage event). */
const CHANGE_EVENTS: Record<string, string> = {
  "tbv.watch.list": "tbv:watch",
  "tbv.watch.news": "tbv:watch",
  "tbv.series.news": "tbv:series-news",
  "tbv.series.lastCheck": "tbv:series-news",
  "tbv.browser.reading": "tbv:browser-reading",
  "tbv.blocked.authors": "tbv:blocked-authors",
  "tbv.sanctum.compendiums": "tbv:sanctum-compendiums",
  "tbv.compendium.covers": "tbv:compendium-covers",
  "tbv.providers": "tbv:providers",
  "tbv.providers.picked": "tbv:providers",
  "tbv.providers.googleKey": "tbv:providers",
};

/** What each synced value held when last matched with the library: item id → its JSON. */
const SEEN_KEY = "tbv.kept.seen";
/** This device's copy of the rest, in the library's device settings. */
const DEVICE_SETTING = "web.storage";
/** Never copied: markers for one opening, and the bookkeeping above. */
const NOT_COPIED = [SEEN_KEY, "tbv.update.to", "tbv.print.job", "tbv.preview."];
/** A single value bigger than this (a cache, say) isn't copied. */
const MOST_BYTES = 512 * 1024;
const EVERY_MS = 30_000;

const SYNCED = new Set(
  Object.values(KEPT_LISTS).flatMap((l) => Object.keys(l)),
);

export type Item = { at: number; v: unknown };
export type Items = Record<string, Record<string, Item>>;

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function put(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Full or unavailable: the library still has it.
  }
}

/** A stored value's items, by id, as JSON. Null when it isn't stored. */
export function itemsOf(
  shape: Shape,
  raw: string | null,
): Map<string, string> | null {
  if (raw === null) return null;
  const out = new Map<string, string>();
  if (shape === "whole") {
    out.set("=", JSON.stringify(raw));
    return out;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return out;
  }
  if (shape === "map") {
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed))
      for (const [k, v] of Object.entries(parsed))
        out.set(k, JSON.stringify(v));
    return out;
  }
  if (Array.isArray(parsed))
    for (const item of parsed) {
      const id = shape.list(item);
      if (id && !out.has(id)) out.set(id, JSON.stringify(item));
    }
  return out;
}

/** The stored value for a list's live items, keeping the order it has here; null when there's nothing. */
export function valueOf(
  shape: Shape,
  items: Record<string, Item>,
  raw: string | null,
): string | null {
  const live = Object.entries(items).filter(
    ([, i]) => i.v !== null && i.v !== undefined,
  );
  if (shape === "whole") {
    const v = items["="]?.v;
    return typeof v === "string" ? v : null;
  }
  if (!live.length && raw === null) return null;
  if (shape === "map")
    return JSON.stringify(Object.fromEntries(live.map(([k, i]) => [k, i.v])));
  const here = [...(itemsOf(shape, raw)?.keys() ?? [])];
  const byId = new Map(live);
  const list = [
    ...here.filter((id) => byId.has(id)),
    ...live.map(([id]) => id).filter((id) => !here.includes(id)),
  ].map((id) => byId.get(id)!.v);
  if (shape.order) list.sort(shape.order);
  return JSON.stringify(list);
}

/**
 * This device's changes to one list since it was last matched with the
 * library (`seen`), stamped `now`. Without `seen` (the first time), anything
 * here the library doesn't have the same is a change, and nothing is taken away.
 */
export function changesOf(
  shape: Shape,
  raw: string | null,
  seen: Record<string, string> | undefined,
  inLibrary: Record<string, Item>,
  now: number,
): Record<string, Item> {
  const here = itemsOf(shape, raw) ?? new Map<string, string>();
  const out: Record<string, Item> = {};
  if (seen) {
    for (const [id, json] of here)
      if (seen[id] !== json) out[id] = { at: now, v: JSON.parse(json) };
    for (const id of Object.keys(seen))
      if (!here.has(id)) out[id] = { at: now, v: null };
  } else {
    for (const [id, json] of here) {
      const kept = inLibrary[id];
      if (!kept || kept.v === null || JSON.stringify(kept.v) !== json)
        out[id] = { at: now, v: JSON.parse(json) };
    }
  }
  return out;
}

let seen: Record<string, Record<string, string>> = {};
let chain: Promise<void> = Promise.resolve();
let lastLook = "";
let lastCopy = "";

function readSeen() {
  try {
    const parsed = JSON.parse(read(SEEN_KEY) ?? "{}") as unknown;
    seen = parsed && typeof parsed === "object" ? (parsed as typeof seen) : {};
  } catch {
    seen = {};
  }
}

/** The synced values as they are now, to notice a change cheaply. */
const look = () => [...SYNCED].map((k) => read(k) ?? "\u0000").join("\u0001");

async function matchAll() {
  if (!api.keptLists || !api.setKeptList) return;
  const inLibrary = async () => {
    const out: Record<string, Items> = {};
    for (const [name, items] of await api.keptLists!()) {
      try {
        out[name] = JSON.parse(items) as Items;
      } catch {
        out[name] = {};
      }
    }
    return out;
  };
  let library = await inLibrary();
  const now = Date.now();
  let sent = false;
  // What each value held when its changes were worked out: an edit made while
  // the library is busy is left for the next round, never overwritten.
  const submitted = new Map<string, string | null>();
  for (const [name, values] of Object.entries(KEPT_LISTS)) {
    const mine: Items = {};
    for (const [key, shape] of Object.entries(values)) {
      submitted.set(key, read(key));
      const changes = changesOf(
        shape,
        submitted.get(key) ?? null,
        seen[key],
        library[name]?.[key] ?? {},
        now,
      );
      if (Object.keys(changes).length) mine[key] = changes;
    }
    if (Object.keys(mine).length) {
      // The series check's news can wait for the next sync (heat while
      // reading, 23 December); a change the person made goes at once.
      const canWait = TBV_KEEPS.has(name) && !urgent.has(name);
      urgent.delete(name);
      await api.setKeptList(name, JSON.stringify(mine), canWait);
      sent = true;
    }
  }
  if (sent) library = await inLibrary();
  let changedMeanwhile = false;
  for (const [name, values] of Object.entries(KEPT_LISTS)) {
    for (const [key, shape] of Object.entries(values)) {
      const raw = read(key);
      if (raw !== submitted.get(key)) {
        changedMeanwhile = true;
        continue;
      }
      const items = library[name]?.[key] ?? {};
      const value = valueOf(shape, items, raw);
      if (value !== raw && !(value === null && !Object.keys(items).length)) {
        put(key, value);
        window.dispatchEvent(new StorageEvent("storage", { key }));
        const event = CHANGE_EVENTS[key];
        if (event) window.dispatchEvent(new Event(event));
      }
      seen[key] = Object.fromEntries(itemsOf(shape, read(key)) ?? []);
    }
  }
  put(SEEN_KEY, JSON.stringify(seen));
  lastLook = changedMeanwhile ? "" : look();
}

/** Everything else of TBV's in the window's storage. */
function copyable(): Record<string, string> {
  const out: Record<string, string> = {};
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !(key.startsWith("tbv.") || key.startsWith("reader.")))
        continue;
      if (
        SYNCED.has(key) ||
        NOT_COPIED.some(
          (n) => key === n || (n.endsWith(".") && key.startsWith(n)),
        )
      )
        continue;
      const value = localStorage.getItem(key);
      if (value !== null && value.length <= MOST_BYTES) out[key] = value;
    }
  } catch {
    // Unavailable: nothing to copy.
  }
  return out;
}

async function copyToLibrary() {
  const all = copyable();
  const text = JSON.stringify(all, Object.keys(all).sort());
  if (text === lastCopy) return;
  await api.setSetting(DEVICE_SETTING, text);
  lastCopy = text;
}

/** Runs one round after any already going: send this device's changes, take in other devices'. */
function round(): Promise<void> {
  chain = chain.then(
    () =>
      Promise.allSettled([
        look() !== lastLook || !lastLook ? matchAll() : Promise.resolve(),
        copyToLibrary(),
      ]).then(() => undefined),
    () => undefined,
  );
  return chain;
}

/** Lists TBV keeps up to date by itself, whose changes can wait for the next sync. */
const TBV_KEEPS = new Set(["series"]);
/** Lists the person just changed by hand: sent without waiting. */
const urgent = new Set<string>();

/** The person changed this list by hand (Ignore, say): it goes with the next round without waiting. */
export function keptByHand(name: string) {
  urgent.add(name);
}

/** Sends this device's changes now, for a list something else reads straight away (blocked authors and imports). */
export function keptNow(): Promise<void> {
  if (!isApp) return Promise.resolve();
  lastLook = "";
  return round();
}

/**
 * Before anything reads the window's storage: puts back whatever this device
 * had copied into the library and the storage has lost, then lines the
 * synced lists up with the library. Never waits long.
 */
export async function restoreKept(): Promise<void> {
  if (!isApp) return;
  const work = (async () => {
    const saved = await api.getSetting(DEVICE_SETTING).catch(() => null);
    if (saved) {
      try {
        const copy = JSON.parse(saved) as Record<string, string>;
        for (const [key, value] of Object.entries(copy))
          if (typeof value === "string" && read(key) === null) put(key, value);
        lastCopy = saved;
      } catch {
        // A damaged copy: the next round writes a fresh one.
      }
    }
    readSeen();
    await matchAll().catch(() => undefined);
  })();
  await Promise.race([work, new Promise((ok) => setTimeout(ok, 1_500))]);
}

let started = false;

/** Keeps the lists matched from now on: every 30 seconds if something changed, after a sync, and on closing. */
export function keepKept() {
  if (!isApp || started) return;
  started = true;
  window.setInterval(() => void round(), EVERY_MS);
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "hidden") void round();
  });
  onBeforeQuit(() => round());
  // Another device's lists arrived: take them in (forced, since nothing changed here).
  api.onSync({
    libraryChanged: () => {
      lastLook = "";
      void round();
    },
  });
}
