// Discover's browser choices, kept on this device: the search engine, the
// home page, whether ebook downloads go straight into the library, and how
// much the browser blocks (and for which sites that's lowered).

import { HISTORY_KEEPS, type HistoryKeep } from "./browserHistory";

export type SearchEngine = "duckduckgo" | "google" | "bing" | "brave" | "startpage" | "ecosia";

export const SEARCH_ENGINES: { value: SearchEngine; label: string; url: string }[] = [
  { value: "duckduckgo", label: "DuckDuckGo", url: "https://duckduckgo.com/?q=" },
  { value: "google", label: "Google", url: "https://www.google.com/search?q=" },
  { value: "bing", label: "Bing", url: "https://www.bing.com/search?q=" },
  { value: "brave", label: "Brave Search", url: "https://search.brave.com/search?q=" },
  { value: "startpage", label: "Startpage", url: "https://www.startpage.com/do/search?q=" },
  { value: "ecosia", label: "Ecosia", url: "https://www.ecosia.org/search?q=" },
];

export const DEFAULT_HOME = "https://www.gutenberg.org/";

export type RedirectMode = "allow" | "block" | "ask";
export const REDIRECT_MODES: { value: RedirectMode; label: string }[] = [
  { value: "allow", label: "Automatically approve" },
  { value: "block", label: "Automatically reject" },
  { value: "ask", label: "Ask every time" },
];

export function redirectHost(value: string): string | null {
  const text = value.trim();
  try {
    const url = new URL(/^https?:\/\//i.test(text) ? text : "https://" + text);
    return /^https?:$/.test(url.protocol) && url.hostname && !url.username && !url.password
      ? url.hostname.toLowerCase().replace(/^www\./, "").replace(/\.$/, "") : null;
  } catch { return null; }
}

export type ProtectionLevel = "strict" | "balanced" | "off";

export const PROTECTION_LEVELS: { value: ProtectionLevel; label: string; hint: string }[] = [
  { value: "strict", label: "Strict", hint: "Blocks trackers, advertising, harmful sites, cryptocurrency miners and fingerprinting, and cookies from other sites. Uses the EasyList, EasyPrivacy and Malicious URL lists, updated daily." },
  { value: "balanced", label: "Balanced", hint: "Blocks trackers, harmful sites and miners, and lets advertising and sign-in cookies through. Uses the EasyPrivacy and Malicious URL lists, updated daily." },
  { value: "off", label: "Off", hint: "Blocks nothing." },
];

export type ComeBack = "keep" | "leave" | "close";

export const COME_BACK: { value: ComeBack; label: string }[] = [
  { value: "keep", label: "Where you left off, with your tabs" },
  { value: "leave", label: "At the home page, after leaving Discover" },
  { value: "close", label: "At the home page, after closing TBV" },
];

export type LinksOpen = "newTab" | "current" | "browser";

export const LINKS_OPEN: { value: LinksOpen; label: string }[] = [
  { value: "newTab", label: "In a new tab" },
  { value: "current", label: "In the tab you're on" },
];

export interface BrowserPrefs {
  search: SearchEngine;
  /** Missing-book searches, each a site's search address with %s for the title and author (embre, 3 December). */
  bookSearches: string[];
  /** The one in use (one of bookSearches), or "" for none. */
  bookSearch: string;
  home: string;
  /** Ebook downloads join the library without asking first. */
  addWithoutAsking: boolean;
  deleteTemporaryWithHistory: boolean;
  downloadFolder: string | null;
  askDownloadFolder: boolean;
  protection: ProtectionLevel;
  redirects: RedirectMode;
  redirectAllowlist: string[];
  /** Videos and sound go on playing after leaving Discover (otherwise they pause). */
  keepPlaying: boolean;
  /** Bringing a popped-out video back to full size goes to its tab in Nexus. */
  pipReturn: boolean;
  /** Videos go on playing when TBV is minimized or the screen locks (pages aren't told they're out of sight). */
  backgroundPlay: boolean;
  /** Sites' text boxes don't hear Tab, so their suggestions can't take the word on Tab. */
  quietTab: boolean;
  /** Tabs remember what's typed in sites' forms and offer it back (Windows; off unless chosen). Passwords are separate. */
  formMemory: boolean;
  /** Where Discover is when you come back: as you left it, or at the home
   * page with the other tabs closed after leaving Discover or after closing TBV. */
  comeBack: ComeBack;
  /** Where a website opened from Sanctum's Quick links goes. */
  linksOpen: LinksOpen;
  /** Pages visited are kept in History (••• › History). */
  historyOn: boolean;
  /** Words searched for from the address box are kept too. */
  historySearches: boolean;
  /** How long History keeps things. */
  historyKeep: HistoryKeep;
  /** Sites (hosts, without "www.") whose protection was lowered from Discover's ••• menu. */
  lowered: string[];
  /** New tabs and the Home button open TBV's own start page, not the home page website. */
  startPage: boolean;
  /** The start page lists sites from History. */
  showRecent: boolean;
  /** The picture behind the start page: "" for none, "gallery:<name>", or "own" (kept on this device). */
  background: string;
  /** The address box suggests from History, bookmarks, Quick Links and open tabs. */
  suggest: boolean;
  /** Each site's own choices from its Site information sheet, by site (as `siteOf` names it). */
  sites: Record<string, SiteSettings>;
  /** Links for other apps (mail, a phone number) ask before they open. */
  askApps: boolean;
  /** Every site's cookies and data are cleared each time TBV starts. */
  clearOnStart: boolean;
  /** The computer's top bar has a Home button, left of Back (off unless chosen; embre, 19 November). */
  homeButton: boolean;
}

/** A site's own choices. Left out, it's as everywhere else. */
export interface SiteSettings {
  /** How large its pages are drawn; 1 is the site's own size. */
  zoom?: number;
  /** iPhone and iPad: its computer version, not its phone one. */
  desktop?: boolean;
}

/** The sizes Zoom steps through. */
export const ZOOMS = [0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5];
/** The zoom one step bigger (`by` 1) or smaller (-1); a size between the steps (Ctrl+wheel) goes to the nearest one that way. */
export function zoomStep(zoom: number, by: number): number {
  const at = ZOOMS.indexOf(zoom);
  const from = at >= 0 ? at : (() => { const above = ZOOMS.findIndex((z) => z > zoom); return (above < 0 ? ZOOMS.length : above) - (by > 0 ? 1 : 0); })();
  return ZOOMS[Math.max(0, Math.min(ZOOMS.length - 1, from + by))];
}

/** What a tab showing TBV's start page has for its address. */
export const START_PAGE = "tbv:start";

export const isStartPage = (url: string) => url === START_PAGE;

/** Where new tabs and the Home button go. */
export function homeOf(prefs: BrowserPrefs = readBrowserPrefs()): string {
  return prefs.startPage ? START_PAGE : prefs.home;
}

const KEY = "tbv.browser.prefs";
/** Where the home page was kept before these choices were gathered together. */
const OLD_HOME_KEY = "tbv.browser.home";
const CHANGED = "tbv:browser-prefs";

/**
 * Sites that moved to a new address: a site trusted with redirects, or with
 * protection lowered, at the old address is trusted at the new one too, once
 * (embre, 21 December: Z-Library moved from z-lib.sk to z-library.sk, and
 * every download asked "Allow this redirect?" again).
 */
export const MOVED_SITES: Record<string, string> = { "z-lib.sk": "z-library.sk" };
const MOVED_KEY = "tbv.browser.movedSites";

/** The saved choices with moved sites carried over, the first time each move is seen. */
export function carryMovedSites(saved: Partial<BrowserPrefs>, done: string[]): { saved: Partial<BrowserPrefs>; done: string[] } {
  const moves = Object.entries(MOVED_SITES).filter(([from]) => !done.includes(from));
  if (!moves.length) return { saved, done };
  const carry = (list: unknown) => {
    if (!Array.isArray(list)) return list;
    const next = [...list];
    for (const [from, to] of moves) if (next.includes(from) && !next.includes(to)) next.push(to);
    return next;
  };
  return {
    saved: { ...saved, redirectAllowlist: carry(saved.redirectAllowlist) as string[] | undefined, lowered: carry(saved.lowered) as string[] | undefined },
    done: [...done, ...moves.map(([from]) => from)],
  };
}

export function readBrowserPrefs(): BrowserPrefs {
  let saved: Partial<BrowserPrefs> = {};
  let oldHome: string | null = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<BrowserPrefs>;
    oldHome = localStorage.getItem(OLD_HOME_KEY);
    const done = JSON.parse(localStorage.getItem(MOVED_KEY) ?? "[]") as unknown;
    const moved = carryMovedSites(saved, Array.isArray(done) ? done.filter((d): d is string => typeof d === "string") : []);
    if (moved.saved !== saved) {
      saved = moved.saved;
      localStorage.setItem(KEY, JSON.stringify(saved));
      localStorage.setItem(MOVED_KEY, JSON.stringify(moved.done));
    }
  } catch {
    // The defaults, then.
  }
  const home = typeof saved.home === "string" && /^https?:\/\//i.test(saved.home) ? saved.home : oldHome ?? DEFAULT_HOME;
  return {
    search: SEARCH_ENGINES.some((e) => e.value === saved.search) ? (saved.search as SearchEngine) : "duckduckgo",
    ...bookSearchesFrom(saved),
    home,
    addWithoutAsking: saved.addWithoutAsking === true,
    deleteTemporaryWithHistory: saved.deleteTemporaryWithHistory !== false,
    downloadFolder: typeof saved.downloadFolder === "string" ? saved.downloadFolder : null,
    askDownloadFolder: saved.askDownloadFolder === true,
    redirects: saved.redirects === "block" || saved.redirects === "ask" ? saved.redirects : "allow",
    redirectAllowlist: [...new Set((Array.isArray(saved.redirectAllowlist) ? saved.redirectAllowlist : [])
      .flatMap((host) => typeof host === "string" ? redirectHost(host) ?? [] : []))],
    keepPlaying: saved.keepPlaying === true,
    pipReturn: saved.pipReturn !== false,
    backgroundPlay: saved.backgroundPlay === true,
    quietTab: saved.quietTab === true,
    formMemory: saved.formMemory === true,
    historyOn: saved.historyOn !== false,
    historySearches: saved.historySearches !== false,
    historyKeep: HISTORY_KEEPS.some((k) => k.value === saved.historyKeep) ? (saved.historyKeep as HistoryKeep) : "quarter",
    comeBack: COME_BACK.some((c) => c.value === saved.comeBack) ? (saved.comeBack as ComeBack) : "keep",
    linksOpen: saved.linksOpen === "current" || saved.linksOpen === "browser" ? saved.linksOpen : "newTab",
    protection: PROTECTION_LEVELS.some((p) => p.value === saved.protection) ? (saved.protection as ProtectionLevel) : "strict",
    lowered: Array.isArray(saved.lowered) ? saved.lowered.filter((h): h is string => typeof h === "string") : [],
    startPage: saved.startPage !== false,
    showRecent: saved.showRecent !== false,
    background: typeof saved.background === "string" && /^(own|gallery:[a-z-]+)$/.test(saved.background) ? saved.background : "",
    suggest: saved.suggest !== false,
    sites: readSites(saved.sites),
    askApps: saved.askApps !== false,
    clearOnStart: saved.clearOnStart === true,
    homeButton: saved.homeButton === true,
  };
}

function readSites(saved: unknown): Record<string, SiteSettings> {
  if (!saved || typeof saved !== "object") return {};
  const sites: Record<string, SiteSettings> = {};
  for (const [site, value] of Object.entries(saved as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const v = value as SiteSettings;
    const kept: SiteSettings = {};
    if (typeof v.zoom === "number" && v.zoom >= 0.3 && v.zoom <= 3 && v.zoom !== 1) kept.zoom = v.zoom;
    if (v.desktop === true) kept.desktop = true;
    if (Object.keys(kept).length) sites[site] = kept;
  }
  return sites;
}

export function writeBrowserPrefs(change: Partial<BrowserPrefs>): BrowserPrefs {
  const next = { ...readBrowserPrefs(), ...change };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Kept for this visit only.
  }
  window.dispatchEvent(new CustomEvent(CHANGED));
  return next;
}

export function onBrowserPrefs(listener: () => void): () => void {
  window.addEventListener(CHANGED, listener);
  return () => window.removeEventListener(CHANGED, listener);
}

/** What was typed, as an address: a web address as is, anything else searched for. */
/** The missing-book search to start with; it can be edited or deleted like any other (embre, 3 December). */
export const HARDCOVER_SEARCH = "https://hardcover.app/search?q=%s";

function bookSearchesFrom(saved: Partial<BrowserPrefs>): Pick<BrowserPrefs, "bookSearches" | "bookSearch"> {
  if (!Array.isArray(saved.bookSearches)) return { bookSearches: [HARDCOVER_SEARCH], bookSearch: HARDCOVER_SEARCH };
  const bookSearches = [...new Set(saved.bookSearches.filter((a): a is string => typeof a === "string" && /^https?:\/\//i.test(a)))];
  const bookSearch = typeof saved.bookSearch === "string" && bookSearches.includes(saved.bookSearch) ? saved.bookSearch : "";
  return { bookSearches, bookSearch };
}

/** A missing book's search address: the words go where %s is, or on the end when there's none. */
export function bookSearchAddress(words: string, address: string = readBrowserPrefs().bookSearch): string {
  const text = encodeURIComponent(words.trim());
  return address.includes("%s") ? address.split("%s").join(text) : address + text;
}

/** The missing-book search's site, as its menu item names it ("audible.com"). */
export const bookSearchSite = (address: string = readBrowserPrefs().bookSearch) => siteOf(address.split("%s").join("x"));

/** Whether what's typed is a web address rather than words to search for. */
export function isAddress(typed: string): boolean {
  const text = typed.trim();
  return /^https?:\/\//i.test(text) || (!/\s/.test(text) && /^[^/]+\.[a-z]{2,}(\/|$|:)/i.test(text));
}

export function addressFor(typed: string, engine: SearchEngine = "duckduckgo"): string | null {
  const text = typed.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (isAddress(text)) return `https://${text}`;
  const search = SEARCH_ENGINES.find((e) => e.value === engine) ?? SEARCH_ENGINES[0];
  return `${search.url}${encodeURIComponent(text)}`;
}

/** A search for `text` with the chosen engine, even when it looks like an address (the page menu's Search). */
export function searchFor(text: string, engine: SearchEngine = "duckduckgo"): string | null {
  const words = text.trim();
  if (!words) return null;
  const search = SEARCH_ENGINES.find((e) => e.value === engine) ?? SEARCH_ENGINES[0];
  return `${search.url}${encodeURIComponent(words)}`;
}

/** A page's site, as protection is lowered for it: its host without "www.". */
export function siteOf(url: string): string | null {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) ? parsed.hostname.replace(/^www\./, "").toLowerCase() : null;
  } catch {
    return null;
  }
}

/** The address box's address while not typing: just the site, without "www.". */
export function shortAddress(url: string): string {
  return siteOf(url) ?? url;
}

/** An address as people read it: without "https://", "www." or a lone "/" at the end. */
export function readableAddress(url: string): string {
  return url.replace(/^https?:\/\//i, "").replace(/^www\./i, "").replace(/\/$/, "");
}

/** What the browser is told about protection. */
export function protectionOf(prefs: BrowserPrefs) {
  return { level: prefs.protection, lowered: prefs.lowered, redirects: prefs.redirects, redirectAllowlist: prefs.redirectAllowlist };
}

/** Lowers protection for a site, or puts it back. */
export function lowerFor(site: string, lowered: boolean): BrowserPrefs {
  const list = readBrowserPrefs().lowered.filter((h) => h !== site);
  return writeBrowserPrefs({ lowered: lowered ? [...list, site] : list });
}

/** A site's own choices, or none. */
export function siteSettings(site: string | null, prefs: BrowserPrefs = readBrowserPrefs()): SiteSettings {
  return (site && prefs.sites[site]) || {};
}

/** Changes a site's own choices; one back to how it is everywhere else is forgotten. */
export function setSiteSettings(site: string, change: Partial<SiteSettings>): BrowserPrefs {
  const prefs = readBrowserPrefs();
  const next = { ...prefs.sites, [site]: { ...prefs.sites[site], ...change } };
  return writeBrowserPrefs({ sites: readSites(next) });
}

/** Every site with a choice of its own (protection, zoom or desktop version), A to Z. */
export function sitesWithSettings(prefs: BrowserPrefs = readBrowserPrefs()): string[] {
  return [...new Set([...prefs.lowered, ...Object.keys(prefs.sites)])].sort();
}

/** Puts a site back as everywhere else. */
export function resetSite(site: string): BrowserPrefs {
  const prefs = readBrowserPrefs();
  const sites = { ...prefs.sites };
  delete sites[site];
  return writeBrowserPrefs({ sites, lowered: prefs.lowered.filter((h) => h !== site) });
}

/** The hosts given their desktop version, as Apple's web view names them (with and without "www."). */
export function desktopHosts(prefs: BrowserPrefs = readBrowserPrefs()): string[] {
  return Object.entries(prefs.sites).flatMap(([site, s]) => (s.desktop ? [site, `www.${site}`] : []));
}

/** A zoom as people read it: "125%". */
export const zoomLabel = (zoom: number) => `${Math.round(zoom * 100)}%`;
