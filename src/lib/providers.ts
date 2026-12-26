// Attunement › Nexus › Metadata / services providers (embre, 26 December): the
// one list of places TBV looks books up. Hardcover is always first and can't
// be taken off; every other place is added here by the person, and only then
// does any part of TBV (Find info online, series lists, Watching, covers,
// suggestions, Search on …) use it. The list is synced between the library's
// devices as a kept list ("providers"); TBV's core reads the same list
// (tbv-core providers.rs, whose kind_of matches kindOf here).
//
// An entry is a web address. TBV reads book details from the services it has
// code for, known by the address's site; any other address is a website
// search only. Google Books is read only with the person's own Google Books
// API key; without one it's a website search too.

import { api, isApp } from "../api";
import { siteOf } from "../browse/browserPrefs";
import { webAddress } from "./webAddress";
import { keptNow } from "./keptStore";

export type ProviderKind = "hardcover" | "google" | "openlibrary" | "audible" | "apple" | "isfdb" | "wikidata" | "musicbrainz";

/** Always first on the list. */
export const HARDCOVER_SEARCH = "https://hardcover.app/search?q=%s";

/** The synced list (Hardcover left out, since it's always there), the search picked, and the Google Books key. */
export const PROVIDERS_KEY = "tbv.providers";
export const PICKED_KEY = "tbv.providers.picked";
export const GOOGLE_KEY_KEY = "tbv.providers.googleKey";
/** Set once this device's earlier setup has been brought into the list. */
const MOVED_KEY = "tbv.providers.from";
/** The searches this device had before the list, kept until they're moved. */
const LEGACY_KEY = "tbv.providers.legacy";
const BROWSER_PREFS = "tbv.browser.prefs";
/**
 * This device is unlocked with the owner's code (kept here only, read from
 * the license at each start): Google Books is asked without a key, as before
 * the list (embre, 26 December: "my version should work entirely"). Sold
 * copies need the person's own key; no key is built into TBV.
 */
const OWNER_KEY = "tbv.providers.owner";
export const PROVIDERS_CHANGED = "tbv:providers";

export const PROVIDER_NAME: Record<ProviderKind, string> = {
  hardcover: "Hardcover",
  google: "Google Books",
  openlibrary: "Open Library",
  audible: "Audible",
  apple: "Apple Books",
  isfdb: "ISFDB",
  wikidata: "Wikidata",
  musicbrainz: "MusicBrainz",
};

/** Each service's own search, for an address typed as just the site ("audible.co.uk"). */
const SEARCH_PATHS: Partial<Record<ProviderKind, string>> = {
  hardcover: "/search?q=%s",
  google: "/books?q=%s",
  openlibrary: "/search?q=%s",
  audible: "/search?keywords=%s",
  isfdb: "/cgi-bin/se.cgi?arg=%s&type=All+Titles",
  wikidata: "/w/index.php?search=%s",
  musicbrainz: "/search?query=%s&type=release",
};

/**
 * Amazon (embre, 26 December): a website only, never read by itself, since
 * Amazon's terms forbid it. Typed as just the store's site ("amazon.co.uk"),
 * it searches that store's books; a book with an ASIN opens on its own page.
 */
const AMAZON_SEARCH = "/s?k=%s&i=stripbooks";

/** Whether an address is one of Amazon's stores (amazon.com, amazon.co.uk, amazon.de…). */
export function isAmazon(address: string): boolean {
  const labels = hostOf(address).split(".").filter(Boolean);
  return labels[0] === "amazon" && labels.length >= 2 && labels.length <= 3 && labels.slice(1).every((l) => l.length <= 3);
}

function hostOf(address: string): string {
  let rest = address.trim();
  const scheme = rest.indexOf("://");
  if (scheme >= 0) rest = rest.slice(scheme + 3);
  const host = rest.split(/[/?#]/)[0].split("@").pop()!.split(":")[0].replace(/\.$/, "").toLowerCase();
  return host.replace(/^www\./, "");
}

/** Which service an address is, by its site; null for any other site. */
export function kindOf(address: string): ProviderKind | null {
  const host = hostOf(address);
  const labels = host.split(".").filter(Boolean);
  if (labels.length < 2) return null;
  const is = (site: string) => host === site || host.endsWith(`.${site}`);
  // A country ending, like "com", "co.uk" or "de".
  const country = (rest: string[]) => rest.length >= 1 && rest.length <= 2 && rest.every((l) => l.length <= 3);
  if (is("hardcover.app")) return "hardcover";
  if (labels[0] === "books" && labels[1] === "google" && country(labels.slice(2))) return "google";
  if (is("openlibrary.org")) return "openlibrary";
  if (labels[0] === "audible" && country(labels.slice(1))) return "audible";
  if (["books", "music", "itunes"].includes(labels[0]) && host.endsWith("apple.com") && labels.length === 3) return "apple";
  if (is("isfdb.org")) return "isfdb";
  if (is("wikidata.org")) return "wikidata";
  if (is("musicbrainz.org")) return "musicbrainz";
  return null;
}

/**
 * What was typed, as it's kept: a web address (https:// added), and for a
 * known service typed as just its site, that service's search. Null when it
 * isn't an address.
 */
export function providerAddress(typed: string): string | null {
  const address = webAddress(typed.trim());
  if (!address || !siteOf(address.split("%s").join("x"))) return null;
  const kind = kindOf(address);
  const path = (kind && SEARCH_PATHS[kind]) || (isAmazon(address) ? AMAZON_SEARCH : undefined);
  if (path && !address.includes("%s")) {
    try {
      const url = new URL(address);
      // Amazon's stores answer on www. only, sending a bare address there first.
      const host = isAmazon(address) && !url.host.startsWith("www.") ? `www.${url.host}` : url.host;
      if ((url.pathname === "/" || url.pathname === "") && !url.search) return `https://${host}${path}`;
    } catch {
      return address;
    }
  }
  return address;
}

export interface ProvidersState {
  /** Every entry, Hardcover first. */
  entries: string[];
  /** The one "Search on …" opens ("" for none). */
  picked: string;
  /** The person's own Google Books API key ("" for none). */
  googleKey: string;
  /** The owner's device: Google Books needs no key. */
  owner?: boolean;
}

function read(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function listOf(raw: string | null): string[] {
  try {
    const parsed = JSON.parse(raw ?? "[]") as unknown;
    return Array.isArray(parsed) ? parsed.filter((a): a is string => typeof a === "string" && /^https?:\/\//i.test(a)) : [];
  } catch {
    return [];
  }
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

export function readProviders(): ProvidersState {
  const added = listOf(read(PROVIDERS_KEY)).filter((a) => kindOf(a) !== "hardcover");
  const entries = [HARDCOVER_SEARCH, ...added.filter((a, i) => added.findIndex((b) => same(a, b)) === i)];
  const saved = read(PICKED_KEY);
  // Nothing picked yet: Hardcover's search, as before the list.
  const picked = saved === null ? HARDCOVER_SEARCH : entries.find((e) => same(e, saved)) ?? "";
  return { entries, picked, googleKey: (read(GOOGLE_KEY_KEY) ?? "").trim(), owner: read(OWNER_KEY) === "1" };
}

/** Saves a change and sends it to the library straight away, since TBV's core reads the list too. */
export function writeProviders(change: Partial<ProvidersState>) {
  try {
    if (change.entries) localStorage.setItem(PROVIDERS_KEY, JSON.stringify(change.entries.filter((a) => kindOf(a) !== "hardcover")));
    if (change.picked !== undefined) localStorage.setItem(PICKED_KEY, change.picked);
    if (change.googleKey !== undefined) {
      if (change.googleKey.trim()) localStorage.setItem(GOOGLE_KEY_KEY, change.googleKey.trim());
      else localStorage.removeItem(GOOGLE_KEY_KEY);
    }
  } catch {
    // Kept for this visit only.
  }
  window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED));
  void keptNow().catch(() => undefined);
}

/** Whether TBV reads book details from this service: Hardcover always (when connected), Google Books only with a key (or on the owner's devices). */
export function uses(kind: ProviderKind, state: ProvidersState = readProviders()): boolean {
  if (kind === "hardcover") return true;
  const listed = state.entries.some((e) => kindOf(e) === kind);
  return kind === "google" ? listed && (!!state.googleKey || !!state.owner) : listed;
}

/** Reads from the license whether this is the owner's device (each start, so a code added or taken off counts). */
export async function noteOwnerDevice(): Promise<void> {
  if (!isApp) return;
  let owner: boolean;
  try {
    owner = (await api.licenseStatus()).ownerCode === true;
  } catch {
    return; // Unchanged until the next start.
  }
  if ((read(OWNER_KEY) === "1") === owner) return;
  try {
    if (owner) localStorage.setItem(OWNER_KEY, "1");
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    return;
  }
  window.dispatchEvent(new CustomEvent(PROVIDERS_CHANGED));
}

/** Whether anything besides Hardcover gives book details. */
export const usesOthers = (state: ProvidersState = readProviders()) => state.entries.some((e) => {
  const kind = kindOf(e);
  return kind !== null && kind !== "hardcover" && uses(kind, state);
});

/** Whether an entry can search: it has %s, or more than a bare site to add the words to. */
export function canSearch(address: string): boolean {
  if (address.includes("%s")) return true;
  try {
    const url = new URL(address);
    return !((url.pathname === "/" || url.pathname === "") && !url.search);
  } catch {
    return false;
  }
}

/** A search address with the words where %s is, or on the end when there's none. */
export function searchAddress(words: string, address: string): string {
  const text = encodeURIComponent(words.trim());
  return address.includes("%s") ? address.split("%s").join(text) : address + text;
}

/**
 * Where Open online goes on one source for a book (embre, 26 December): an
 * Amazon store straight to the book's page when it has an ASIN, a bare site
 * to the site itself, anything else its search for the title and author.
 */
export function bookAddress(address: string, book: { words: string; asin?: string | null }): string {
  const asin = (book.asin ?? "").trim().toUpperCase();
  if (isAmazon(address) && /^[A-Z0-9]{10}$/.test(asin)) {
    try {
      return `https://${new URL(address).host}/dp/${asin}`;
    } catch {
      // Searched for instead.
    }
  }
  return canSearch(address) ? searchAddress(book.words, address) : address;
}

/** A search's site, as "Search on …" names it ("audible.com"). */
export const searchSite = (address: string) => siteOf(address.split("%s").join("x"));

/**
 * Once per device: brings what this device had into the list. On the owner's
 * devices (unlocked with the owner's code), that's its searches and every
 * service TBV read from before the list (embre, 26 December: "convert what I
 * already have"); everyone else starts with Hardcover only. The searches are
 * put aside first, in case the license can't be read yet.
 */
export function keepLegacySearches() {
  if (read(MOVED_KEY) !== null || read(LEGACY_KEY) !== null) return;
  try {
    const prefs = JSON.parse(read(BROWSER_PREFS) ?? "{}") as { bookSearches?: unknown; bookSearch?: unknown };
    const searches = Array.isArray(prefs.bookSearches) ? prefs.bookSearches : null;
    localStorage.setItem(LEGACY_KEY, JSON.stringify({ searches, picked: typeof prefs.bookSearch === "string" ? prefs.bookSearch : null }));
  } catch {
    // Nothing to keep.
  }
}

/** The services TBV read from before the list, as the owner's list starts. */
export const BEFORE_THE_LIST = [
  "https://openlibrary.org/search?q=%s",
  "https://books.google.com/books?q=%s",
  "https://www.audible.com/search?keywords=%s",
  "https://books.apple.com",
  "https://www.isfdb.org/cgi-bin/se.cgi?arg=%s&type=All+Titles",
  "https://www.wikidata.org/w/index.php?search=%s",
  "https://musicbrainz.org/search?query=%s&type=release",
];

/** The list after moving this device's earlier setup into `now`. */
export function movedList(now: ProvidersState, legacy: { searches: unknown; picked: unknown } | null, owner: boolean): Partial<ProvidersState> {
  if (!owner) return {};
  const searches = Array.isArray(legacy?.searches) ? legacy.searches.filter((a): a is string => typeof a === "string" && /^https?:\/\//i.test(a)) : [];
  const entries = [...now.entries];
  for (const address of [...searches, ...BEFORE_THE_LIST]) {
    const kind = kindOf(address);
    const had = entries.some((e) => same(e, address) || (kind !== null && kindOf(e) === kind));
    if (!had) entries.push(address);
  }
  const picked = typeof legacy?.picked === "string" ? entries.find((e) => same(e, legacy.picked as string)) : undefined;
  return { entries, ...(picked && read(PICKED_KEY) === null ? { picked } : {}) };
}

export async function moveLegacySetup(): Promise<void> {
  if (read(MOVED_KEY) !== null) return;
  keepLegacySearches();
  let owner = false;
  if (isApp) {
    try {
      owner = (await api.licenseStatus()).ownerCode === true;
    } catch {
      return; // Tried again next time.
    }
  }
  let legacy: { searches: unknown; picked: unknown } | null = null;
  try {
    legacy = JSON.parse(read(LEGACY_KEY) ?? "null") as typeof legacy;
  } catch {
    legacy = null;
  }
  const change = movedList(readProviders(), legacy, owner);
  if (Object.keys(change).length) writeProviders(change);
  try {
    localStorage.setItem(MOVED_KEY, owner ? "owner" : "fresh");
    localStorage.removeItem(LEGACY_KEY);
  } catch {
    // Done again next time.
  }
}
