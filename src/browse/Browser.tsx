import { finishSplitTabReadiness, pendingSplitTabs, registerMainTabRecipient, registerSplitTabSource } from "./splitTabHandoff";
import { TAB_WAITING, tabWaiting, takeBehind, takeWaitingBook, WAITING, waiting, type TabBook } from "./discoverQueue";
import { foundFromPage, PAGE_DETAILS_LABEL, pageReadOf, READ_PAGE_DETAILS } from "./pageDetails";
import { WhichBook } from "./WhichBook";
import { SetCoverConfirm } from "./SetCover";
import { fromSite, loadPagePicture, type PagePicture } from "./pagePicture";
import type { BookPreview } from "../api/types";
import { askFetchFromPage, askWatchFromPage } from "../details/openDetails";
import { checkForPip, notePopped, whenStillOpen } from "./pipReturn";
export { openInDiscover } from "./discoverQueue";
import { wasStopped } from "../library/cloudDownloads";
import { workspaceFrame, workspaceHost } from "../shell/workspaceFrame";
import { placeWorkspaceBrowser, workspaceOffset } from "./workspaceBrowser";
// Discover: a web browser inside TBV. Each tab's page shows in a view of its
// own laid over the space below the tab row (see src-tauri/src/browser.rs);
// this draws the tabs, the Downloads list and reader mode, and keeps the
// page's view in place. The top bar's search box is the address bar, with the
// page's buttons (back, forward, reload, home, bookmark, reader) beside it.

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, isIOS, isIPhone, isMac, isWindows, openExternal } from "../api";
import type { Bookmark, BrowserEvent, BrowserFrame, BrowserPane, DeviceTabs, OpenTab, ReaderArticle } from "../api/types";
import { Eidolon } from "./Eidolon";
import { endEidolon, eidolonNow, onEidolon, setMode, startEidolon, type EidolonMode } from "./eidolonPlayer";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { openContextMenu, openContextMenuAt } from "../components/ContextMenu";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { floatMenus } from "../components/menuPopups";
import { useToast } from "../components/Toast";
import { askSendWithLocalSend } from "../localsend/SendWithLocalSend";
import { formatLabel } from "../lib/queryBooks";
import { BROWSER_NARROW, useNarrow } from "../lib/useNarrow";
import type { Route } from "../shell/routes";
import { SplitDivider } from "./SplitDivider";
import { aiName, keepTranslateWidth, translatePage, TRANSLATE_MIN, TRANSLATE_TAB, translateOnPage, translateWidth } from "./nexusTranslate";
import { googleTranslate } from "../lib/googleTranslate";
import {
  addressFor,
  SEARCH_ENGINES,
  searchFor,
  desktopHosts,
  homeOf,
  isAddress,
  isStartPage,
  lowerFor,
  onBrowserPrefs,
  protectionOf,
  readableAddress,
  readBrowserPrefs,
  redirectHost,
  setSiteSettings,
  siteOf,
  zoomStep,
  siteSettings,
  START_PAGE,
  writeBrowserPrefs,
} from "./browserPrefs";
import {
  closeOtherTabs,
  closeTab,
  closeTabs,
  duplicateTab,
  freshTabs,
  moveTab,
  newTabId,
  onClosedTabs,
  openTab,
  othersOf,
  pinTab,
  readClosedTabs,
  readTabs,
  rememberClosed,
  reopenTab,
  rightOf,
  takeClosed,
  updateTab,
  writeTabs,
  type ClosedTab,
  type TabsState,
  clearClosedTabs,
  restoreClosedTabs,
} from "./browserTabs";
import { addLabel, answerDownload, BOOK_FILE, downloadFrom, downloadSource, downloadState, hasActiveTransfer, isActiveDownload, needsRetry, progressShare, progressText, rememberDownloadSource, removeDownloads, STOPPED_BY_YOU, stopTransfer, useDownloadProgress, useDownloads, type Fetched } from "./browserDownloads";
import { HAS_PIP, INSTALL_YOUTUBE_PIP, isYouTube, BRING_BACK, PAGE_REPORT, READ_SELECTION, REMOVE_FROM_PAGE } from "./pageTools";
import { requestAppHistory } from "../shell/navigationKeys";
import { addToHistory } from "./browserHistory";
import { HistoryPanel } from "./HistoryPanel";
import { onBrowserAsk, type BrowserAsk } from "./browserAsk";
import { addToReadingList, bookIdOf } from "./readingList";
import { ClosedList } from "./ClosedList";
import { SiteInfo } from "./SiteInfo";
import { SessionsPanel, readLiveSession, restoreSession, snapshotSession, writeLiveSession, type LiveSession } from "./SessionsPanel";
import { BookmarksPanel, ReadingListPanel } from "./StartPanels";
import { StartPage, type StartPanel } from "./StartPage";
import { useTabDrag } from "./useTabDrag";
import { articleByline, articleEpub, articleFrom, cleanArticle, readerScript } from "./readerArticle";
import { useShortcuts } from "../lib/shortcuts";
import { SearchBox } from "../components/SearchBox";
import { Dialog } from "../components/Dialog";
import { FindBar } from "./FindBar";

/** The header's search box, on Discover, sends what's typed here. */
export const BROWSER_NEW = "tbv:browser-new";
export const BROWSER_GO = "tbv:browser-go";

/** The page in front, told to the header so its search box can show the address. */
export const BROWSER_PAGE = "tbv:browser-page";

/** The top bar's buttons, on Discover, ask the browser here: "back", "forward", "reload", "stop", "home", "mark", "reader", "site" (the Site information sheet), or "travel:back|forward:x:y". */
const BROWSER_DO = "tbv:browser-do";
/** The address suggestions' "Switch to tab", with the tab's id. */
export const BROWSER_SWITCH = "tbv:browser-switch";
/** The page in front's state, told to the top bar's buttons. */
const BROWSER_STATE = "tbv:browser-state";

/** Book sites to start from, until you've bookmarked your own. */
export const SUGGESTED_SITES: { title: string; url: string }[] = [
  { title: "Project Gutenberg", url: "https://www.gutenberg.org/" },
  { title: "Internet Archive", url: "https://archive.org/details/texts" },
  { title: "Open Library", url: "https://openlibrary.org/" },
  { title: "Standard Ebooks", url: "https://standardebooks.org/" },
  { title: "Faded Page", url: "https://www.fadedpage.com/" },
  { title: "LibriVox (audiobooks)", url: "https://librivox.org/" },
];


/** What the top bar's buttons show about the page in front. */
interface BarState {
  busy: boolean;
  marked: boolean;
  bookmarks: Bookmark[];
  reader: boolean;
  /** A web page (not the start page), which can be bookmarked or read in reader view. */
  web: boolean;
  /** Split screen: what Discover can be split with (its other tabs, TBV's pages), and whether it is now; null where it can't. */
  split: { on: boolean; choices: { id: string; label: string }[] } | null;
  /** Whether there's a page behind or ahead to go to; the arrow is dimmed when not (embre, 5 December). */
  canBack: boolean;
  canForward: boolean;
}
const BAR_START: BarState = { busy: false, marked: false, bookmarks: [], reader: false, web: false, split: null, canBack: true, canForward: true };
let barNow = BAR_START;

/** TBV's pages Discover can sit beside. */
const SPLIT_ROUTES = [{ label: "Sanctum", route: "home" }, { label: "Archive", route: "library" }, { label: "Resonance", route: "audiobooks" },
  { label: "Scribe", route: "writing" }, { label: "Compendium", route: "collections" }, { label: "Attunement", route: "settings" }] as const;

const ask = (what: string) => window.dispatchEvent(new CustomEvent(BROWSER_DO, { detail: what }));
/** A Back or Forward arrow with nowhere to go: dimmed, and says so, but still holds its (empty) list. */
const dim = (can: boolean): React.ButtonHTMLAttributes<HTMLButtonElement> => (can ? {} : { "aria-disabled": true });
/** Webpage Back/Forward when a control in TBV, rather than the native page, has focus. */
export const navigateBrowserHistory = (direction: "back" | "forward") => ask(direction);

/** Holding Back or Forward (or right-clicking it) lists the pages that way. */
function useTravel(way: "back" | "forward") {
  const timer = useRef<number | null>(null);
  const swallowUntil = useRef(0);
  return {
    onContextMenu: (e: React.MouseEvent) => {
      e.preventDefault();
      ask(`travel:${way}:${e.clientX}:${e.clientY}`);
    },
    onTouchStart: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (!t) return;
      const [x, y] = [t.clientX, t.clientY];
      timer.current = window.setTimeout(() => {
        timer.current = null;
        swallowUntil.current = Date.now() + 800;
        ask(`travel:${way}:${x}:${y}`);
      }, 500);
    },
    onTouchEnd: () => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = null;
    },
    // Holding the mouse button down on it, like other browsers (embre, 5 December):
    // the list opens under the button, and letting go doesn't also go a page.
    onPointerDown: (e: React.PointerEvent<HTMLButtonElement>) => {
      if (e.pointerType === "touch" || e.button !== 0) return;
      const r = e.currentTarget.getBoundingClientRect();
      // Letting go anywhere still ends the hold here.
      try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* not every press can be captured */ }
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = window.setTimeout(() => {
        timer.current = null;
        swallowUntil.current = Date.now() + 60_000;
        ask(`travel:${way}:${r.left}:${r.bottom + 4}`);
      }, 500);
    },
    onPointerUp: () => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = null;
      // The list is open: only the click that ends this press is kept from going a page.
      if (swallowUntil.current > Date.now() + 1000) swallowUntil.current = Date.now() + 400;
    },
    onPointerCancel: () => {
      if (timer.current) window.clearTimeout(timer.current);
      timer.current = null;
    },
    onClickCapture: (e: React.MouseEvent) => {
      // The press that opened the list doesn't also go back a page.
      if (Date.now() < swallowUntil.current) {
        swallowUntil.current = 0;
        e.preventDefault();
        e.stopPropagation();
      }
    },
  };
}

/**
 * The top bar's buttons on Discover, before the address: Back, Forward and
 * Reload, with Home left of Back when it's turned on in Attune ›
 * Discover (embre, 19 November). A phone, an iPad held upright and the Duo
 * folded have Home here and the rest in the row under the bar.
 */
export function BrowserNav() {
  const phoneBar = useNarrow(BROWSER_NARROW);
  const [state, setState] = useState(barNow);
  const [home, setHome] = useState(() => readBrowserPrefs().homeButton);
  useEffect(() => onBrowserPrefs(() => setHome(readBrowserPrefs().homeButton)), []);
  useEffect(() => {
    const heard = (e: Event) => setState((e as CustomEvent<BarState>).detail);
    window.addEventListener(BROWSER_STATE, heard);
    return () => window.removeEventListener(BROWSER_STATE, heard);
  }, []);
  const back = useTravel("back");
  const forward = useTravel("forward");
  const button = (label: string, icon: Parameters<typeof Icon>[0]["name"], what: string, more: React.ButtonHTMLAttributes<HTMLButtonElement> = {}) => (
    <button type="button" className="header-action" aria-label={label} title={label} onClick={() => ask(what)} {...more}>
      <Icon name={icon} size={20} />
    </button>
  );
  if (phoneBar) return button("Home page", "home", "home");
  return (
    <div className="browser-nav">
      {home && button("Home page", "home", "home")}
      {button("Back", "arrowLeft", "back", { ...back, ...dim(state.canBack) })}
      {button("Forward", "arrowRight", "forward", { ...forward, ...dim(state.canForward) })}
      {button(state.busy ? "Stop" : "Reload", state.busy ? "close" : "sync", state.busy ? "stop" : "reload")}
    </div>
  );
}

/**
 * Inside the left of the address, where the magnifier sits on other pages: a
 * lock for a secure page, a warning for one that isn't, opening the Site
 * information sheet.
 */
export function BrowserSiteButton({ url }: { url: string }) {
  const web = /^https?:/i.test(url);
  if (!web) return <Icon name={url ? "compass" : "search"} size={18} />;
  const secure = /^https:/i.test(url);
  return (
    <button
      type="button"
      className={`search-action browser-site${secure ? "" : " is-unsafe"}`}
      onMouseDown={(e) => e.preventDefault()}
      aria-label={secure ? "Secure connection: about this site" : "Not secure: about this site"}
      title="About this site"
      onClick={() => window.dispatchEvent(new CustomEvent(BROWSER_DO, { detail: "site" }))}
    >
      <Icon name={secure ? "lock" : "warning"} size={17} />
    </button>
  );
}

/** What a link for another app will do, for asking first. */
export function appLinkAsk(url: string): string {
  const [scheme, ...rest] = url.split(":");
  const raw = rest.join(":").replace(/^\/\//, "").split("?")[0];
  let what = raw;
  try {
    what = decodeURIComponent(raw);
  } catch {
    // A badly written address is shown as it is.
  }
  switch (scheme.toLowerCase()) {
    case "mailto":
      return what ? `This page wants to open your mail app to write to ${what}.` : "This page wants to open your mail app.";
    case "tel":
      return `This page wants to call ${what}.`;
    case "sms":
      return `This page wants to send a text message to ${what}.`;
    default:
      return `This page wants to open another app with a "${scheme}:" link.`;
  }
}

/** A file name from an address, for its title in the library. */
const fileTitle = (url: string) => {
  try {
    const name = decodeURIComponent(new URL(url).pathname.split("/").pop() ?? "");
    return name.replace(/\.[a-z0-9]+$/i, "").replace(/[_-]+/g, " ").trim() || "A book from the web";
  } catch {
    return "A book from the web";
  }
};

/** Whether Discover has opened since TBV started, for starting afresh after closing TBV. */
let openedThisRun = false;

/** Tabs whose page view has been made. The views stay open while Discover
 * is left (unless Attune says to start afresh), so this outlives the
 * page: coming back shows them as they were instead of loading them again. */
const madeViews = new Set<string>();
/** Tab sound, kept as long as the tabs' views are (leaving Nexus keeps them). */
const tabSound: { playing: Record<string, boolean>; muted: Record<string, boolean> } = { playing: {}, muted: {} };
/** Tab sound (a speaker on tabs playing sound, and Mute tab): computers and iPad, as their own browsers have; never iPhone. */
const TAB_SOUND = isWindows || isMac || (isIOS && !isIPhone);
const releasingViews = new Set<string>();
const transferredViews = new Set<string>();
whenStillOpen((id) => madeViews.has(id) && !releasingViews.has(id));

function releaseView(id: string) {
  if (releasingViews.has(id)) return;
  releasingViews.add(id);
  const tryClose = async () => {
    const pip = await api.browserRead(id, HAS_PIP).catch(() => false);
    if (pip === true || hasActiveTransfer(id)) {
      window.setTimeout(() => void tryClose(), 1500);
      return;
    }
    madeViews.delete(id);
    rememberDownloadSource(id, undefined);
    try {
      await api.browserAct(id, "close");
    } catch {
      // The native view may have closed itself.
    } finally {
      releasingViews.delete(id);
    }
  };
  void tryClose();
}

// Chosen in Attune › Discover: videos go on playing in the background.
// Told once, before Discover opens any page, since each page starts with it.
if (api.kind === "app" && readBrowserPrefs().backgroundPlay) void api.browserKeepPlaying(true).catch(() => undefined);
if (api.kind === "app" && readBrowserPrefs().quietTab) void api.browserTabKeys(true).catch(() => undefined);
// Form memory is off unless chosen; the tabs are told before the first opens.
if (isWindows && readBrowserPrefs().formMemory) void api.browserFormMemory(true).catch(() => undefined);

/** The tabs Discover opens with, as chosen in Attune › Discover. */
// Whether Discover last opened on fresh tabs, leaving the open session behind.
let startedFresh = false;

function startingTabs(): TabsState {
  const prefs = readBrowserPrefs();
  const home = homeOf(prefs);
  const first = !openedThisRun;
  openedThisRun = true;
  startedFresh = false;
  if (!workspaceFrame) {
    const pending = pendingSplitTabs();
    if (pending) {
      pending.ready.forEach((id) => madeViews.add(id));
      return pending.tabs;
    }
  }
  if (!(prefs.comeBack === "leave" || (prefs.comeBack === "close" && first))) return readTabs(home);
  startedFresh = true;
  // Pages kept from before (when the choice was still to keep them) would
  // otherwise go on without a tab to close them by.
  if (!first)
    for (const t of readTabs(home).tabs) {
      releaseView(t.id);
    }
  return freshTabs(home);
}

/** Scrolls a web page back to its top, smoothly unless the person asked for less motion; says nothing back. */
const TO_TOP = `(function () {
  var el = document.scrollingElement || document.documentElement;
  if (el && el.scrollTop > 0) {
    var still = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    window.scrollTo({ top: 0, behavior: still ? "auto" : "smooth" });
  }
  return JSON.stringify(null);
})()`;
const reducedMotion = () => document.documentElement.hasAttribute("data-reduce-motion") || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const titleOf = (title: string | null, url: string, privately = false) => (isStartPage(url) ? (privately ? "Private tab" : "Start page") : title?.trim() || siteOf(url) || url);

/** Pauses every video and sound on a page, for leaving Discover. */
const PAUSE_ALL = `(function () {
  document.querySelectorAll("video, audio").forEach(function (m) {
    if (m !== document.pictureInPictureElement && m.webkitPresentationMode !== "picture-in-picture") {
      try { m.pause(); } catch (e) {}
    }
  });
  return JSON.stringify(null);
})()`;

/** Something on top (a menu, a dialog, the phone's menu of pages) would be hidden under the page, so the page steps aside. */
const covered = () => !!document.querySelector(".dialog-backdrop, [role=menu], [role=alertdialog], .sidebar-backdrop, .address-suggestions, dialog[open], .split-resizing");

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const clean = (e: unknown) => String(e).replace(/^Error: /, "");

/** Where the tab row was scrolled to, kept while TBV is open. */
const stripPlace = { tabs: 0, pins: 0 };

export function Browser({
  onOpenBook,
  search,
  onSearchChange,
  allowSplit,
  companion,
  onSplitWith,
}: {
  onOpenBook: (bookId: string) => void;
  /** The top search box's typing, which the start page's box shares. */
  search: string;
  onSearchChange: (text: string) => void;
  allowSplit: boolean;
  companion: boolean;
  onSplitWith?: (route: Route) => void;
}) {
  const narrow = useNarrow();
  /** The phone's row of buttons under the address, not the computer's bar (see BROWSER_NARROW). */
  const phoneBar = useNarrow(BROWSER_NARROW);
  /** What the tabs workspace shows: the open tabs, saved sessions, or recently closed and other devices'. */
  const [tabsView, setTabsView] = useState<"open" | "sessions" | "recent">("open");
  /** Where the computer's bar puts Eidolon and ••• (after the address). */
  const [barEnd, setBarEnd] = useState<HTMLElement | null>(null);
  useEffect(() => setBarEnd(document.getElementById("header-page-end")), [phoneBar]);
  // On Windows, menus open in a little window of their own over the page, so
  // the page stays in sight (embre, 19 November; see menuPopups).
  useEffect(() => {
    if (!isWindows || phoneBar || workspaceFrame) return;
    floatMenus(true);
    return () => floatMenus(false);
  }, [phoneBar]);
  const keys = useShortcuts();
  const [tabs, setTabs] = useState<TabsState>(startingTabs);
  // The session open now, if one is: it changes as tabs open, close and move (embre, 28 November).
  const [live, setLiveState] = useState<LiveSession | null>(() => {
    // Fresh tabs aren't the session's, so they mustn't be saved over it.
    if (!startedFresh) return readLiveSession();
    writeLiveSession(null);
    return null;
  });
  const setLive = (next: LiveSession | null) => {
    setLiveState(next);
    writeLiveSession(next);
  };
  useEffect(() => {
    if (!live || !api.updateLiveSession) return;
    const snap = snapshotSession(tabs);
    if (!snap.tabs.length) return;
    const wait = setTimeout(() => {
      void api.updateLiveSession!({ id: live.id, name: live.name, ...snap }).then(
        (kept) => {
          if (!kept) setLive(null);
        },
        () => undefined,
      );
    }, 800);
    return () => clearTimeout(wait);
  }, [tabs, live]); // eslint-disable-line react-hooks/exhaustive-deps
  const [pair, setPair] = useState<{ other: string; activeLeft: boolean } | null>(null);
  const [ratio, setRatio] = useState(50);
  const companionRef = useRef(companion);
  companionRef.current = companion;
  const secondary = useRef<HTMLDivElement>(null);
  // Translate's panel beside the page (Google, when no AI is set up), and its width.
  const [translateUrl, setTranslateUrl] = useState<string | null>(null);
  const translateUrlRef = useRef<string | null>(null);
  translateUrlRef.current = translateUrl;
  const translateRef = useRef<HTMLDivElement>(null);
  const translateMade = useRef(false);
  const [translateW, setTranslateW] = useState(() => translateWidth(typeof window === "undefined" ? 1280 : window.innerWidth));
  const activate = useRef<(id: string) => void>(() => undefined);
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [marks, setMarks] = useState<Bookmark[]>([]);
  const fetched = useDownloads();
  const [panel, setPanel] = useState<null | "tabs" | "site" | "bookmark-page" | "sessions" | StartPanel>(null);
  /** Extract metadata on a tab with no book: the details read, waiting for "Which book is this for?". */
  const [picking, setPicking] = useState<{ tab: string; start: string; then: (book: BookPreview) => void } | null>(null);
  /** Set as book cover on a book that has a cover already: the two side by side first. */
  const [replacing, setReplacing] = useState<{ book: BookPreview; picture: PagePicture } | null>(null);
  /** Downloads: everything, or only the ones that didn't finish and are left to try again (embre, 3 December). */
  const [downloadsView, setDownloadsView] = useState<"all" | "failed" | "nexus" | "cloud" | "catalog" | "commune">("all");
  // The tab view opens with the tab it was opened from on screen (embre, 28 November):
  // no scrolling to find it.
  useEffect(() => {
    if (panel !== "tabs" || tabsView !== "open") return;
    const frame = requestAnimationFrame(() => document.querySelector(".browser-grid-tab.is-active")?.scrollIntoView({ block: "center", inline: "nearest" }));
    return () => cancelAnimationFrame(frame);
  }, [panel, tabsView]); // eslint-disable-line react-hooks/exhaustive-deps
  const [tabSearch, setTabSearch] = useState("");
  useEffect(() => { if (panel !== "tabs") setTabSearch(""); }, [panel]);
  /** Pages that couldn't open, by tab: TBV's own page says why. */
  const [failed, setFailed] = useState<Record<string, { url: string; reason: string }>>({});
  const failedRef = useRef(failed);
  failedRef.current = failed;
  /** Tabs just closed, for the Undo line. */
  const [closedTabs, setClosedTabs] = useState(readClosedTabs);
  /** A link for another app, waiting for an answer. */
  const [redirects, setRedirects] = useState<Extract<BrowserEvent, { kind: "redirect" }>[]>([]);
  const [appLink, setAppLink] = useState<string | null>(null);
  const [finding, setFinding] = useState(false);
  /** Tab sound: which tabs are playing sound (or trying to, muted), and which are muted. */
  const [sounding, setSoundingState] = useState(() => tabSound.playing);
  const [muted, setMutedState] = useState(() => tabSound.muted);
  // Kept beyond this page, like the tabs' views: back in Nexus, muted tabs still say so.
  const setMuted = (next: (was: Record<string, boolean>) => Record<string, boolean>) =>
    setMutedState((was) => (tabSound.muted = next(was)));
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const [article, setArticle] = useState<ReaderArticle | null>(null);
  /** Video reader view: the page's video, playing in TBV's own player. */
  /** Eidolon open over the page. What it plays lives in eidolonPlayer, so it
   * can go on playing after leaving Nexus; coming back opens it again. */
  const [eidolonOpen, setEidolonOpen] = useState(() => !!eidolonNow());
  const [playing, setPlaying] = useState(eidolonNow);
  useEffect(() => onEidolon(() => {
    setPlaying(eidolonNow());
    if (!eidolonNow()) setEidolonOpen(false);
  }), []);
  const film = eidolonOpen ? playing : null;
  const closeEidolon = () => {
    setEidolonOpen(false);
    endEidolon();
  };
  const [saving, setSaving] = useState(false);
  const [prefs, setPrefs] = useState(readBrowserPrefs);
  /** Apple Translate can translate whole pages here (iOS 18 and newer). */
  const [appleReady, setAppleReady] = useState(false);
  useEffect(() => {
    if (isIOS) void api.appleTranslateReady?.().then(setAppleReady, () => setAppleReady(false));
  }, []);
  const [problem, setProblem] = useState<string | null>(null);
  const area = useRef<HTMLDivElement>(null);
  const made = useRef(madeViews);
  const preparing = useRef(new Map<string, Promise<void>>());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => void (mounted.current = false);
  }, []);
  const tabsRef = useRef(tabs);
  tabsRef.current = tabs;
  useLayoutEffect(() => {
    if (companion || isIOS) return;
    if (workspaceFrame) {
      registerSplitTabSource({
        owner: window.frameElement,
        read: () => tabsRef.current,
        ready: (id) => madeViews.has(id) && !releasingViews.has(id),
        retiring: (id) => releasingViews.has(id),
        settle: async () => {
          if (!preparing.current.size) return true;
          let timeout = 0;
          try {
            return await Promise.race([
              Promise.allSettled([...preparing.current.values()]).then(() => true),
              new Promise<boolean>((resolve) => { timeout = window.setTimeout(() => resolve(false), 750); }),
            ]);
          } finally { window.clearTimeout(timeout); }
        },
        detach: (ids) => ids.forEach((id) => {
          transferredViews.add(id);
          madeViews.delete(id);
        }),
      });
      return;
    }
    finishSplitTabReadiness();
    return registerMainTabRecipient({
      read: () => tabsRef.current,
      adopt: (next, ready) => {
        ready.forEach((id) => madeViews.add(id));
        tabsRef.current = next;
        setTabs(next);
      },
    });
  }, [companion]);
  const refit = useRef<() => void>(() => undefined);
  const heardAsk = useRef<(ask: BrowserAsk) => void>(() => undefined);
  /** A tab shortcut, pressed in TBV or (on Windows) while a page had the keyboard. */
  // The tabs open here go to the other devices (when Discover history syncs),
  // never private ones; theirs show under Every tab and in the tab grid.
  const [otherTabs, setOtherTabs] = useState<DeviceTabs[]>([]);
  const sharedTabs = JSON.stringify(companion || workspaceFrame ? null
    : tabs.tabs.filter((t) => !t.private && /^https?:\/\//i.test(t.url)).map((t) => ({ url: t.url, title: t.title })));
  useEffect(() => {
    const list = JSON.parse(sharedTabs) as OpenTab[] | null;
    if (!list) return;
    const wait = window.setTimeout(() => void api.setBrowserOpenTabs(list).catch(() => undefined), 2000);
    return () => window.clearTimeout(wait);
  }, [sharedTabs]);
  useEffect(() => {
    const look = () => void api.browserOtherTabs().then(setOtherTabs, () => undefined);
    look();
    const every = window.setInterval(look, 60_000);
    window.addEventListener("focus", look);
    return () => {
      window.clearInterval(every);
      window.removeEventListener("focus", look);
    };
  }, []);
  const shortcut = useRef<(key: string) => void>(() => undefined);
  // A private tab in front: TBV's top bar takes the private look too (browse.css).
  const privateInFront = !companion && !!tabs.tabs.find((t) => t.id === tabs.active)?.private;
  useEffect(() => {
    const root = document.documentElement;
    if (privateInFront) root.dataset.discoverPrivate = "";
    else delete root.dataset.discoverPrivate;
    return () => void delete root.dataset.discoverPrivate;
  }, [privateInFront]);
  const toast = useToast();

  const active = tabs.tabs.find((t) => t.id === tabs.active) ?? tabs.tabs[0];
  const url = active?.url ?? "";
  const other = allowSplit && !companion && pair?.other !== active.id
    ? tabs.tabs.find((tab) => tab.id === pair?.other) : undefined;
  const otherRef = useRef(other);
  otherRef.current = other;
  useEffect(() => {
    if (pair && (pair.other === active.id || !tabs.tabs.some((tab) => tab.id === pair.other))) setPair(null);
  }, [pair, active.id, tabs.tabs]);
  const onStart = isStartPage(url);
  const failure = onStart ? null : failed[active.id] ?? null;
  /** Reader mode, the tab grid, the start page and the error page cover the page, so the page's view steps aside. */
  const aside = useRef(false);
  aside.current = !!article || !!film || panel === "tabs" || onStart || !!failure;
  // Another tab, or another page, ends Eidolon (not coming back to Nexus, though).
  const pageOnly = url.split("#")[0];
  const firstPage = useRef(true);
  useEffect(() => {
    if (firstPage.current) {
      firstPage.current = false;
      return;
    }
    if (eidolonNow()) closeEidolon();
  }, [active.id, pageOnly]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => { writeTabs(tabs); }, [tabs]);
  useEffect(() => onClosedTabs(() => setClosedTabs(readClosedTabs())), []);
  // A tab that's gone (the oldest, past the most kept) has its page closed too.
  useEffect(() => {
    for (const id of [...made.current]) {
      if (tabs.tabs.some((t) => t.id === id)) continue;
      made.current.delete(id);
      void api.browserAct(id, "close");
    }
  }, [tabs.tabs]);
  useEffect(() => onBrowserPrefs(() => setPrefs(readBrowserPrefs())), []);
  // The page menu's "Search <engine> for" names the engine chosen in Attune › Discover.
  // iPhone and iPad's text menu also offers Translate with the AI set up in Attunement.
  useEffect(() => {
    const engine = SEARCH_ENGINES.find((e) => e.value === prefs.search)?.label ?? "DuckDuckGo";
    void aiName().then((ai) => api.browserSearchName(engine, ai)).catch(() => undefined);
  }, [prefs.search]);

  /** The zoom each tab's page has now, so it's changed only when its site wants another. */
  const zoomed = useRef<Record<string, number>>({});
  const fitZoom = useCallback((tab: string, at: string) => {
    if (!/^https?:/i.test(at) || !made.current.has(tab)) return;
    const want = siteSettings(siteOf(at)).zoom ?? 1;
    if ((zoomed.current[tab] ?? 1) === want) return;
    zoomed.current[tab] = want;
    void api.browserZoom(tab, want).catch(() => undefined);
  }, []);
  // A site's zoom changed in its sheet, or was reset in Attune.
  useEffect(() => {
    for (const t of tabsRef.current.tabs) fitZoom(t.id, t.url);
  }, [prefs.sites, fitZoom]);
  // iPhone and iPad: the sites shown in their computer version.
  const desktopList = desktopHosts(prefs).join("\n");
  useEffect(() => {
    if (isIOS) void api.browserDesktopSites(desktopList ? desktopList.split("\n") : []).catch(() => undefined);
  }, [desktopList]);

  // The top bar shows the address of the page in front.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(BROWSER_PAGE, { detail: isStartPage(url) ? "" : url }));
  }, [url]);
  useEffect(() => () => void window.dispatchEvent(new CustomEvent(BROWSER_PAGE, { detail: "" })), []);

  const frame = (element = area.current): BrowserFrame | null => {
    const r = element?.getBoundingClientRect();
    const offset = workspaceOffset();
    return r && r.width > 0 && r.height > 0 ? { x: r.left + offset.x, y: r.top + offset.y, width: r.width, height: r.height } : null;
  };

  const prepareTab = useCallback((id: string, url: string, privately: boolean, at = frame()) => {
    if (!at || !/^https?:/i.test(url)) return;
    const waiting = preparing.current.get(id);
    if (waiting) return waiting;
    if (made.current.has(id)) return;
    const task = new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
      .then(() => {
        if (!transferredViews.has(id) && mounted.current && tabsRef.current.tabs.some((tab) => tab.id === id)) {
          return api.browserShow(id, url, at, protectionOf(readBrowserPrefs()), privately, true);
        }
      })
      .then(() => {
        if (transferredViews.has(id)) return;
        if (mounted.current && tabsRef.current.tabs.some((tab) => tab.id === id)) {
          made.current.add(id);
          fitZoom(id, url);
        } else void api.browserAct(id, "close").catch(() => undefined);
      })
      .finally(() => preparing.current.delete(id));
    preparing.current.set(id, task);
    return task;
  }, [fitZoom]);

  /**
   * Makes these tabs' pages again, at the address each tab shows, when the
   * web engine behind them stopped or stopped answering, or Reload Nexus was
   * chosen: no restarting TBV (embre, 5 December). Tabs not on screen are
   * made again when they're next shown.
   */
  const rebuildRef = useRef<(ids: string[], reason: string) => Promise<void>>(async () => undefined);
  rebuildRef.current = async (ids, reason) => {
    await api.browserLogStuck?.(reason).catch(() => undefined);
    // A tab still bringing a file down is left as it is: on iPhone its view
    // only closes once the file is down, and would take the new page with it.
    const gone = ids.filter((id) => made.current.has(id) && !hasActiveTransfer(id));
    await Promise.all(gone.map((id) => {
      made.current.delete(id);
      delete zoomed.current[id];
      return api.browserAct(id, "close").catch(() => undefined);
    }));
    const without = <T,>(record: Record<string, T>) => (gone.some((id) => id in record) ? Object.fromEntries(Object.entries(record).filter(([id]) => !gone.includes(id))) : record);
    setLoading(without);
    setFailed(without);
    refit.current();
  };
  /** When the engine said so last, so one failure told by every tab makes them again once. */
  const lastStuck = useRef(0);

  const reloadMarks = useCallback(() => api.bookmarks().then(setMarks, () => undefined), []);
  useEffect(() => void reloadMarks(), [reloadMarks]);

  const downloadClose = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (panel !== "downloads") return;
    const previous = document.activeElement;
    downloadClose.current?.focus();
    return () => {
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
      else document.querySelector<HTMLElement>(".browser-more")?.focus();
    };
  }, [panel]);
  const removeDownloadRows = async (ids: string[], from: HTMLElement) => {
    const dialog = from.closest(".browser-downloads");
    const previous = Array.from(dialog?.querySelectorAll<HTMLButtonElement>("[data-remove-download]") ?? []);
    const index = previous.indexOf(from as HTMLButtonElement);
    await removeDownloads(ids, toast);
    requestAnimationFrame(() => {
      if (!dialog?.isConnected || (from.isConnected && !from.matches(":disabled"))) return;
      if (document.activeElement !== document.body && document.activeElement !== from) return;
      const buttons = dialog.querySelectorAll<HTMLButtonElement>("[data-remove-download]");
      (buttons[Math.min(Math.max(index, 0), buttons.length - 1)] ?? downloadClose.current)?.focus();
    });
  };
  const answer = (d: Fetched, how: "add" | "keep") => answerDownload(d, how, toast);

  // What the tabs did.
  useEffect(() => {
    const heard = (ev: BrowserEvent) => {
      const owner = ev.kind === "newTab" ? ev.from : "tab" in ev ? ev.tab : null;
      if (!owner || !tabsRef.current.tabs.some((tab) => tab.id === owner)) return;
      switch (ev.kind) {
        case "page": {
          setLoading((l) => ({ ...l, [ev.tab]: ev.loading }));
          // A muted tab stays muted on its next page, and one unmuted stays unmuted
          // (on the Mac and iPad each page is told; a site may remember it was muted).
          if (!ev.loading && ev.tab in mutedRef.current) void api.browserAct(ev.tab, mutedRef.current[ev.tab] ? "mute" : "unmute").catch(() => undefined);
          // Loading again (Try again, or another page): the error page goes.
          if (ev.loading) setFailed((f) => (f[ev.tab] ? Object.fromEntries(Object.entries(f).filter(([t]) => t !== ev.tab)) : f));
          fitZoom(ev.tab, ev.url);
          // Chosen in Attune › Discover: each page visited goes in History (not from a private tab).
          const keep = readBrowserPrefs();
          const privately = !!tabsRef.current.tabs.find((t) => t.id === ev.tab)?.private;
          if (!ev.loading && !privately) rememberDownloadSource(ev.tab, ev.url);
          if (!ev.loading && isYouTube(ev.url)) void api.browserRead(ev.tab, INSTALL_YOUTUBE_PIP).catch(() => undefined);
          if (!ev.loading && !privately && keep.historyOn && /^https?:/i.test(ev.url)) addToHistory({ kind: "page", url: ev.url, title: ev.title ?? null }, keep.historyKeep);
          if (/^https?:/i.test(ev.url)) {
            setTabs((s) => {
              const before = s.tabs.find((t) => t.id === ev.tab);
              // Gone home to the start page while this page was still coming: it stays there.
              if (before && isStartPage(before.url)) return s;
              const title = ev.title ?? (before?.url === ev.url ? before.title : null);
              return updateTab(s, ev.tab, { url: ev.url, title });
            });
          }
          break;
        }
        case "newTab": {
          const id = ev.tab ?? newTabId();
          // On iPhone and Windows the new tab's page is made already, still joined to
          // the page that opened it and carrying what it sent (a form's details).
          if (ev.tab) made.current.add(id);
          // Opened from a private tab, it's private too.
          const privately = !!tabsRef.current.tabs.find((t) => t.id === ev.from)?.private;
          if (!privately) rememberDownloadSource(id, downloadSource(ev.from));
          // Opened from a tab for a book (a search result), it's for that book too.
          const forBook = tabsRef.current.tabs.find((t) => t.id === ev.from)?.book;
          setTabs((s) => openTab(s, { id, url: /^https?:/i.test(ev.url) ? ev.url : homeOf(), title: null, private: privately || undefined, opener: ev.from, ...(forBook ? { book: forBook } : {}) }, !ev.foreground, ev.from));
          if (!ev.tab && !ev.foreground) void prepareTab(id, ev.url, privately)?.catch(() => undefined);
          break;
        }
        case "downloadStart":
          setLoading((loading) => ({ ...loading, [ev.tab]: false }));
          break;
        case "failed":
          setLoading((loading) => ({ ...loading, [ev.tab]: false }));
          setFailed((f) => ({ ...f, [ev.tab]: { url: ev.url, reason: ev.reason } }));
          if (/^https?:/i.test(ev.url)) setTabs((s) => updateTab(s, ev.tab, { url: ev.url }));
          break;
        case "redirect":
          setLoading((loading) => ({ ...loading, [ev.tab]: false }));
          if (ev.ask) setRedirects((pending) => [...pending.filter((item) => item.tab !== ev.tab), ev]);
          else toast("Redirect blocked from " + (siteOf(ev.from) ?? "this site") + ".");
          break;
        case "popupBlocked": {
          const from = siteOf(tabsRef.current.tabs.find((t) => t.id === ev.tab)?.url ?? "") ?? "this site";
          // A site on the block lists stays shut; one opened without a click can still be opened by hand.
          if (ev.listed) toast(`Blocked a pop-up from ${from} to a site on the block lists.`);
          else toast(`Blocked a pop-up from ${from}.`, /^https?:/i.test(ev.url) ? { label: "Open it", run: () => openInNewTabRef.current(ev.url, false) } : undefined);
          break;
        }
        case "external":
          if (readBrowserPrefs().askApps) setAppLink(ev.url);
          else void api.browserOpenApp(ev.url).catch((e: unknown) => toast(clean(e)));
          break;
        case "menu":
          if (ev.action === "videoReader") {
            void openVideoRef.current(ev.tab);
            break;
          }
          // Selected words: Translate shows your AI's card on the page, or Google beside it.
          if (ev.action === "translate") {
            const words = ev.url;
            void translateOnPage(ev.tab, words).then((shown) => { if (!shown && !isIOS) openTranslateRef.current(googleTranslate(words)); });
            break;
          }
          // Selected words: Search <engine> for "…" opens a tab beside the page.
          if (ev.action === "search") {
            const to = searchFor(ev.url, readBrowserPrefs().search);
            if (to) {
              const privately = !!tabsRef.current.tabs.find((t) => t.id === ev.tab)?.private;
              setArticle(null);
              setPanel(null);
              setTabs((s) => openTab(s, { id: newTabId(), url: to, title: null, private: privately || undefined }, false, ev.tab));
            }
            break;
          }
          if (!/^https?:/i.test(ev.url)) break;
          // Right-click a picture › Set as book cover (the computer only).
          if (ev.action === "cover") {
            void setCoverFromRef.current(ev.tab, ev.url);
            break;
          }
          if (ev.action === "newTab") {
            const privately = !!tabsRef.current.tabs.find((t) => t.id === ev.tab)?.private;
            const id = newTabId();
            if (!privately) rememberDownloadSource(id, downloadSource(ev.tab));
            // Opened from a tab for a book (a search result), it's for that book too.
            const forBook = tabsRef.current.tabs.find((t) => t.id === ev.tab)?.book;
            setTabs((s) => openTab(s, { id, url: ev.url, title: null, private: privately || undefined, ...(forBook ? { book: forBook } : {}) }, true, ev.tab));
            void prepareTab(id, ev.url, privately)?.catch(() => undefined);
          } else {
            void api.downloadWebBook(ev.url, fileTitle(ev.url), downloadSource(ev.tab, ev.url), undefined, ev.tab).then(
              () => toast("It's being added to your library."),
              (e: unknown) => wasStopped(e) || toast(clean(e)),
            );
          }
          break;
        case "zoom": {
          // Ctrl + mouse wheel on the page: the site keeps that zoom, as the site sheet's would.
          const site = siteOf(tabsRef.current.tabs.find((t) => t.id === ev.tab)?.url ?? "");
          zoomed.current[ev.tab] = ev.zoom;
          // Kept within the zooms a site can keep (30% to 300%); past them the page comes back to the edge.
          if (site) setSiteSettings(site, { zoom: Math.min(3, Math.max(0.3, Math.round(ev.zoom * 100) / 100)) });
          break;
        }
        case "focus":
          if (otherRef.current?.id === ev.tab && !covered()) activate.current(ev.tab);
          break;
        case "key":
          if (ev.key === "appBack" || ev.key === "appForward") requestAppHistory(ev.key === "appBack" ? "back" : "forward");
          else if (ev.key === "pageBack" || ev.key === "pageForward")
            travelRef.current(ev.key === "pageBack" ? "back" : "forward", ev.tab);
          else {
            if (otherRef.current?.id === ev.tab && !covered()) activate.current(ev.tab);
            shortcut.current(ev.key);
          }
          break;
        case "stuck": {
          const now = Date.now();
          if (ev.whole && now - lastStuck.current < 5000) break;
          if (ev.whole) lastStuck.current = now;
          void rebuildRef.current(ev.whole ? [...made.current] : [ev.tab], `Nexus: ${ev.why}; making ${ev.whole ? "every tab's page" : "the page"} again`);
          break;
        }
        case "sound":
          setSoundingState((p) => (tabSound.playing = !!p[ev.tab] === ev.playing ? p : { ...p, [ev.tab]: ev.playing }));
          break;
        case "closed":
          releaseView(ev.tab);
          setTabs((s) => closeTab(s, ev.tab, homeOf()));
          break;
      }
    };
    return api.onBrowserEvent(heard);
  }, [fitZoom, toast]);

  // Apply one visible set at a time. Late preparations never put a page over a dialog.
  useEffect(() => {
    let live = true;
    let frameRequest = 0;
    let running = false;
    let pending = false;
    let placed = "";
    const stopAsks = onBrowserAsk((ask) => heardAsk.current(ask));
    const visible = (): BrowserPane[] => {
      if (covered() || workspaceOffset().resizing) return [];
      const state = tabsRef.current;
      const front = state.tabs.find((tab) => tab.id === state.active);
      const panes: BrowserPane[] = [];
      const main = frame();
      if (front && main && !aside.current && /^https?:/i.test(front.url)) panes.push({ tab: front.id, frame: main });
      const back = otherRef.current;
      const second = frame(secondary.current);
      if (back && second && back.id !== front?.id && !failedRef.current[back.id] && /^https?:/i.test(back.url)) {
        panes.push({ tab: back.id, frame: second });
      }
      // Translate's panel takes the second place (split screen shows two pages at most).
      const side = translateUrlRef.current ? frame(translateRef.current) : null;
      if (side) {
        if (panes.length >= 2) panes[1] = { tab: TRANSLATE_TAB, frame: side };
        else panes.push({ tab: TRANSLATE_TAB, frame: side });
      }
      return panes;
    };
    const fit = async () => {
      if (!live) return;
      if (running) { pending = true; return; }
      running = true;
      try {
        const panes = visible();
        const id = tabsRef.current.active;
        const key = JSON.stringify([id, panes]);
        // A page made again (Reload Nexus, or a stuck one) has to be prepared even where nothing moved.
        const isMade = (tab: string) => (tab === TRANSLATE_TAB ? translateMade.current : made.current.has(tab));
        if (key === placed && panes.every((pane) => isMade(pane.tab))) return;
        const needed = panes.filter((pane) => !isMade(pane.tab));
        if (needed.length) {
          await placeWorkspaceBrowser(panes.filter((pane) => isMade(pane.tab)), id);
          await Promise.all(needed.map((pane) => {
            if (pane.tab === TRANSLATE_TAB) {
              const to = translateUrlRef.current;
              return to && api.browserShow(TRANSLATE_TAB, to, pane.frame, protectionOf(readBrowserPrefs()), false, true).then(() => { translateMade.current = !!translateUrlRef.current; });
            }
            const tab = tabsRef.current.tabs.find((item) => item.id === pane.tab);
            return tab && prepareTab(tab.id, tab.url, !!tab.private, pane.frame);
          }));
        }
        if (!live) return;
        const current = visible().filter((pane) => isMade(pane.tab));
        const activeTab = tabsRef.current.active;
        placed = JSON.stringify([activeTab, current]);
        await placeWorkspaceBrowser(current, activeTab);
      } catch (error) {
        if (live) setProblem(clean(error));
      } finally {
        running = false;
        if (!live) void placeWorkspaceBrowser([], "").catch(() => undefined);
        else if (pending) { pending = false; schedule(); }
      }
    };
    const schedule = () => {
      cancelAnimationFrame(frameRequest);
      frameRequest = requestAnimationFrame(() => void fit());
    };
    refit.current = schedule;
    const resized = new ResizeObserver(schedule);
    if (area.current) resized.observe(area.current);
    if (document.documentElement.classList.contains("tbv-workspace-frame") && window.frameElement) resized.observe(window.frameElement);
    const watching = new MutationObserver(schedule);
    watching.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["open", "class"] });
    workspaceHost.addEventListener("tbv:workspace-layout", schedule);
    window.addEventListener("resize", schedule);
    window.addEventListener("scroll", schedule, true);
    window.visualViewport?.addEventListener("resize", schedule);
    schedule();
    return () => {
      live = false;
      stopAsks();
      refit.current = () => undefined;
      cancelAnimationFrame(frameRequest);
      resized.disconnect();
      watching.disconnect();
      workspaceHost.removeEventListener("tbv:workspace-layout", schedule);
      window.removeEventListener("resize", schedule);
      window.removeEventListener("scroll", schedule, true);
      window.visualViewport?.removeEventListener("resize", schedule);
      void placeWorkspaceBrowser([], "").catch(() => undefined);
      if (readBrowserPrefs().comeBack === "leave") {
        for (const id of made.current) releaseView(id);
      } else if (!readBrowserPrefs().keepPlaying) {
        for (const id of made.current) void api.browserRead(id, PAUSE_ALL).catch(() => undefined);
      }
    };
  }, [prepareTab]);

  useEffect(() => refit.current(), [tabs.active, url, article, panel, !!failure, other, ratio, companion, translateUrl, translateW]);

  const openTranslate = (to: string) => {
    if (translateMade.current) void api.browserAct(TRANSLATE_TAB, "go", to).catch(() => undefined);
    setTranslateUrl(to);
  };
  const openTranslateRef = useRef(openTranslate);
  openTranslateRef.current = openTranslate;
  const closeTranslate = () => {
    setTranslateUrl(null);
    translateMade.current = false;
    void api.browserAct(TRANSLATE_TAB, "close").catch(() => undefined);
  };
  useEffect(() => () => void api.browserAct(TRANSLATE_TAB, "close").catch(() => undefined), []);

  const act = (action: "back" | "forward" | "reload" | "stop") => {
    if (action === "back" || action === "forward") return travelRef.current(action, active.id);
    if (action === "stop") setLoading((loading) => ({ ...loading, [active.id]: false }));
    void api.browserAct(active.id, action).catch(() => undefined);
  };

  /** The pages behind or ahead, listed to jump to one. */
  const showTravel = (way: "back" | "forward", x: number, y: number) => {
    const tab = active.id;
    if (!made.current.has(tab)) return;
    void api.browserTravelled(tab).then(
      (pages) => {
        const list = pages[way].slice(0, 15);
        if (!list.length) return;
        openContextMenuAt(
          x,
          y,
          way === "back" ? "Pages behind" : "Pages ahead",
          list.map((p, i) => ({
            label: p.title.trim() || readableAddress(p.url),
            icon: "globe" as const,
            hint: siteOf(p.url) ?? undefined,
            onSelect: () => void api.browserRead(tab, `(function () { history.go(${(way === "back" ? -1 : 1) * (p.step ?? i + 1)}); return JSON.stringify(null); })()`).catch(() => undefined),
          })),
        );
      },
      () => undefined,
    );
  };

  const go = (text: string) => {
    const prefsNow = readBrowserPrefs();
    const to = addressFor(text, prefsNow.search);
    if (!to) return;
    // Words rather than an address: a search, kept in History if chosen.
    if (prefsNow.historyOn && prefsNow.historySearches && !isAddress(text) && !tabsRef.current.tabs.find((t) => t.id === tabsRef.current.active)?.private)
      addToHistory({ kind: "search", url: to, title: text.trim() }, prefsNow.historyKeep);
    setArticle(null);
    const from = tabsRef.current.tabs.find((t) => t.id === tabsRef.current.active);
    if (from && isStartPage(from.url)) {
      startBehind.current.add(from.id);
      aheadOfStart.current.delete(from.id);
    }
    setTabs((s) => updateTab(s, s.active, { url: to, title: null }));
    if (made.current.has(tabsRef.current.active)) void api.browserAct(tabsRef.current.active, "go", to).catch((e: unknown) => toast(String(e)));
    else refit.current();
  };
  const goRef = useRef(go);
  goRef.current = go;
  /**
   * The start page counts as a page in a tab's history: Back from the first
   * website after it shows the start page again, and Forward from there goes
   * back to that website (as it was, not loaded again).
   */
  const startBehind = useRef(new Set<string>());
  const aheadOfStart = useRef(new Map<string, { url: string; title: string | null }>());
  const travelRef = useRef<(way: "back" | "forward", id: string) => void>(() => undefined);
  travelRef.current = (way, id) => {
    const tab = tabsRef.current.tabs.find((t) => t.id === id);
    if (!tab) return;
    const native = () => void api.browserAct(id, way).catch(() => undefined);
    if (way === "forward") {
      const ahead = aheadOfStart.current.get(id);
      if (!isStartPage(tab.url) || !ahead) return native();
      aheadOfStart.current.delete(id);
      setTabs((s) => updateTab(s, id, { url: ahead.url, title: ahead.title }));
      return;
    }
    if (isStartPage(tab.url) || !startBehind.current.has(id) || !made.current.has(id)) return native();
    void api.browserTravelled(id).then(
      (pages) => {
        // Only a web view that lists its history can say this is the first page.
        if (pages.back.length || pages.known === false) return native();
        aheadOfStart.current.set(id, { url: tab.url, title: tab.title });
        void api.browserAct(id, "stop").catch(() => undefined);
        void api.browserRead(id, PAUSE_ALL).catch(() => undefined);
        if (id === tabsRef.current.active) {
          setArticle(null);
          setPanel(null);
        }
        setTabs((s) => updateTab(s, id, { url: START_PAGE, title: null }));
      },
      native,
    );
  };
  useEffect(() => {
    const fromHeader = (e: Event) => goRef.current((e as CustomEvent<string>).detail);
    window.addEventListener(BROWSER_GO, fromHeader);
    return () => window.removeEventListener(BROWSER_GO, fromHeader);
  }, []);

  const newTab = (privately = false, beside?: string) => {
    setArticle(null);
    setPanel(null);
    setTabs((s) => openTab(s, { id: newTabId(), url: "tbv:start", title: null, private: privately || undefined }, false, beside));
    onSearchChange("");
    const input = document.getElementById(companionRef.current ? "discover-split-search" : "global-search");
    if (input) {
      input.dataset.blankTab = "";
      input.focus();
      delete input.dataset.blankTab;
    }
  };
  /**
   * A page in a tab of its own, from the start page's ⋮ menus. Opened from a
   * private tab, it's private too (`fromOutside`: asked by another TBV page, never private).
   */
  const openInNewTab = (to: string, background = true, fromOutside = false, book?: TabBook) => {
    if (!background) {
      setArticle(null);
      setPanel(null);
    }
    const now = tabsRef.current;
    const privately = !fromOutside && !!now.tabs.find((t) => t.id === now.active)?.private;
    const id = newTabId();
    setTabs((s) => openTab(s, { id, url: to, title: null, private: privately || undefined, ...(book ? { book } : {}) }, background));
    if (background) void prepareTab(id, to, privately)?.catch(() => undefined);
  };
  const openInNewTabRef = useRef(openInNewTab);
  openInNewTabRef.current = openInNewTab;
  /** Home: the start page (with the page left as it was, quiet), or the home page website. */
  const goHome = () => {
    const prefsNow = readBrowserPrefs();
    if (!prefsNow.startPage) return go(prefsNow.home);
    setArticle(null);
    setPanel(null);
    const id = tabsRef.current.active;
    if (made.current.has(id)) {
      void api.browserAct(id, "stop").catch(() => undefined);
      void api.browserRead(id, PAUSE_ALL).catch(() => undefined);
    }
    setTabs((s) => updateTab(s, s.active, { url: START_PAGE, title: null }));
  };
  const openNewRef = useRef(openInNewTab);
  openNewRef.current = openInNewTab;
  useEffect(() => {
    const open = (e: Event) => openNewRef.current((e as CustomEvent<string>).detail, false, true);
    window.addEventListener(BROWSER_NEW, open);
    return () => window.removeEventListener(BROWSER_NEW, open);
  }, []);
  useEffect(() => {
    const drain = () => {
      for (let url = waiting.shift(); url; url = waiting.shift()) openNewRef.current(url, takeBehind(url), true, takeWaitingBook(url));
    };
    drain();
    window.addEventListener(WAITING, drain);
    return () => window.removeEventListener(WAITING, drain);
  }, []);
  // A popped-out video brought back to full size: its tab comes to the front.
  useEffect(() => {
    if (companion || workspaceFrame) return;
    const drain = () => {
      const id = tabWaiting.id;
      tabWaiting.id = null;
      if (id) switchRef.current(id);
    };
    drain();
    window.addEventListener(TAB_WAITING, drain);
    return () => window.removeEventListener(TAB_WAITING, drain);
  }, [companion]);
  // A video popped out from the page itself (its own button, or the one TBV
  // puts on it): the tab in front is looked at now and then, and every tab
  // as Discover is left, so it's known when the video comes back.
  useEffect(() => {
    if (companion || workspaceFrame || api.kind !== "app") return;
    const front = () => {
      const id = tabsRef.current.active;
      if (made.current.has(id)) void checkForPip(id);
    };
    const every = window.setInterval(front, 2000);
    return () => {
      window.clearInterval(every);
      for (const id of made.current) void checkForPip(id);
    };
  }, [companion]);
  const switchTo = (id: string) => {
    const previous = tabsRef.current.active;
    if (id !== previous && otherRef.current?.id === id) {
      setPair((current) => current && { other: previous, activeLeft: !current.activeLeft });
    }
    setArticle(null);
    setPanel(null);
    onSearchChange("");
    tabsRef.current = { ...tabsRef.current, active: id };
    setTabs((s) => ({ ...s, active: id }));
  };
  activate.current = switchTo;
  /** Its tab clicked again while it's in front: the page goes back to its top, if it isn't there (embre, 2 December). */
  const backToTop = (id: string) => {
    const own = area.current?.querySelector<HTMLElement>(".start-page, .browser-reader");
    if (own) {
      if (own.scrollTop > 0) own.scrollTo({ top: 0, behavior: reducedMotion() ? "auto" : "smooth" });
      return;
    }
    void api.browserRead(id, TO_TOP).catch(() => undefined);
  };
  const clickTab = (id: string) => (id === tabsRef.current.active ? backToTop(id) : switchTo(id));
  const tabQuery = tabSearch.trim().toLowerCase();
  const matchingTabs = tabs.tabs.filter((tab) =>
    !tabQuery || [titleOf(tab.title, tab.url, tab.private), siteOf(tab.url), tab.url]
      .some((value) => value?.toLowerCase().includes(tabQuery)),
  );
  const splitWithTab = (id: string) => {
    if (id === tabsRef.current.active) return;
    setPair((current) => ({ other: id, activeLeft: current?.activeLeft ?? true }));
  };
  const drag = useTabDrag((id, onto) => setTabs((s) => moveTab(s, id, onto)));
  /** Closes tabs' pages; the tabs are remembered for Reopen closed tab. */
  const forget = (ids: string[]) => {
    rememberClosed(tabsRef.current, ids);
    for (const id of ids) {
      delete zoomed.current[id];
      if (hasActiveTransfer(id)) releaseView(id);
      else {
        made.current.delete(id);
        rememberDownloadSource(id, undefined);
        void api.browserAct(id, "close");
      }
    }
    setFailed((f) => Object.fromEntries(Object.entries(f).filter(([t]) => !ids.includes(t))));
  };
  const close = (id: string) => {
    forget([id]);
    setTabs((s) => closeTab(s, id, homeOf()));
  };
  const closeOthers = (id: string) => {
    setArticle(null);
    forget(othersOf(tabsRef.current, id));
    setTabs((s) => closeOtherTabs(s, id));
  };
  const closeRight = (id: string) => {
    const ids = rightOf(tabsRef.current, id);
    forget(ids);
    setTabs((s) => closeTabs(s, ids, id));
  };
  const duplicate = (id: string) => {
    setArticle(null);
    setPanel(null);
    setTabs((s) => duplicateTab(s, id));
  };
  /** Opens closed tabs again, back where they were: the last `count`, or the one at `index` in the list. */
  /**
   * What this tab's page did lately, as TBV and the page itself saw it, copied
   * to paste into a message when a button or link doesn't work.
   */
  const copyPageReport = async (tab: string) => {
    const [native, page] = await Promise.all([
      api.browserReport(tab).catch(() => [] as string[]),
      api.browserRead(tab, PAGE_REPORT).then((r) => (typeof r === "string" ? JSON.parse(r) : r) as { address: string; lines: string[] } | null).catch(() => null),
    ]);
    const text = [
      `TBV ${navigator.userAgent}`,
      `Protection: ${readBrowserPrefs().protection}, redirects: ${readBrowserPrefs().redirects}`,
      "",
      "What TBV saw:",
      ...(native.length ? native : ["(nothing)"]),
      "",
      `What the page did${page ? ` (${page.address})` : ""}:`,
      ...(page?.lines.length ? page.lines : ["(nothing, or the page doesn't allow it)"]),
    ].join("\n");
    try {
      await navigator.clipboard.writeText(text);
      toast("Page report copied. Paste it into a message.");
    } catch {
      toast("Copying isn't available here.");
    }
  };
  /** Empties Recently closed, with an Undo. */
  const clearClosedWithUndo = () => {
    const was = readClosedTabs();
    clearClosedTabs(null);
    toast("Recently closed tabs cleared.", { label: "Undo", run: () => restoreClosedTabs(was) });
  };
  const reopen = (count = 1, index?: number) => {
    const back: ClosedTab[] = [];
    for (let i = 0; i < count; i++) {
      const taken = takeClosed(index ?? 0);
      if (taken) back.push(taken);
    }
    if (!back.length) return;
    setArticle(null);
    setPanel(null);
    setTabs((s) => back.sort((a, b) => a.at - b.at).reduce(reopenTab, s));
  };
  const addToSigils = async (title: string | null, url: string) => {
    try {
      if ((await api.sanctumLinks()).some((l) => l.target === url)) return toast("That page is already in Sigils.");
      const name = titleOf(title, url, false);
      await api.addSanctumLink(name, url, "", "");
      toast(`Added ${name} to Sigils.`);
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    }
  };
  /** Mutes a tab, or brings its sound back. */
  const toggleMute = (id: string) => {
    const on = !mutedRef.current[id];
    setMuted((m) => ({ ...m, [id]: on }));
    if (made.current.has(id)) void api.browserAct(id, on ? "mute" : "unmute").catch(() => undefined);
  };
  /** The speaker on a tab playing sound, or muted: it mutes the tab, or brings its sound back. */
  const soundButton = (id: string, name: string, size: number) =>
    TAB_SOUND && (sounding[id] || muted[id]) ? (
      <button type="button" className={`browser-tab-sound${muted[id] ? " is-muted" : ""}`} aria-label={muted[id] ? `Unmute ${name}` : `Mute ${name}`} title={muted[id] ? "Unmute tab" : "Mute tab"} onClick={() => toggleMute(id)}>
        <Icon name={muted[id] ? "volumeOff" : "volume"} size={size} />
      </button>
    ) : null;
  const tabMenu = (id: string): MenuEntry[] => {
    const tab = tabsRef.current.tabs.find((t) => t.id === id);
    const web = /^https?:/i.test(tab?.url ?? "");
    return [
      // Private tabs aren't kept, so they can't stay pinned through a restart.
      tab?.pinned
        ? { label: "Unpin tab", icon: "pin", onSelect: () => setTabs((s) => pinTab(s, id, false)) }
        : { label: "Pin tab", icon: "pin", disabled: !!tab?.private, onSelect: () => setTabs((s) => pinTab(s, id, true)) },
      { label: "Close tab", icon: "close", onSelect: () => close(id) },
      ...(TAB_SOUND ? [muted[id]
        ? { label: "Unmute tab", icon: "volume" as const, onSelect: () => toggleMute(id) }
        : { label: "Mute tab", icon: "volumeOff" as const, disabled: !web, onSelect: () => toggleMute(id) }] : []),
      { label: "Duplicate tab", icon: "copy", disabled: !web, onSelect: () => duplicate(id) },
      // Right-click a tab › Add to sigils puts the site on Sanctum (embre, 4 December).
      { label: "Add to sigils", icon: "home", disabled: !web || !!tab?.private, onSelect: () => tab && void addToSigils(tab.title, tab.url) },
      "divider",
      { label: "Close tabs to the right", icon: "close", disabled: !rightOf(tabsRef.current, id).length, onSelect: () => closeRight(id) },
      { label: "Close other tabs", icon: "layers", disabled: !othersOf(tabsRef.current, id).length, onSelect: () => closeOthers(id) },
    ];
  };
  /** Find on page opens, or its box gets the keyboard again when it's open already. */
  const openFind = () => {
    setFinding(true);
    requestAnimationFrame(() => document.querySelector<HTMLInputElement>(".browser-find input")?.select());
  };
  shortcut.current = (key) => {
    const list = tabsRef.current.tabs;
    const at = list.findIndex((t) => t.id === tabsRef.current.active);
    if (key === "focusAddress") document.getElementById(companionRef.current ? "discover-split-search" : "global-search")?.focus();
    else if (key === "refreshApp") void workspaceHost.tbvWorkspace?.refresh?.();
    else if (key === "find") { if (!covered()) openFind(); }
    else if (key === "zoomIn" || key === "zoomOut" || key === "zoomReset") {
      const site = siteOf(list[at]?.url ?? "");
      if (!site || covered()) return;
      const now = siteSettings(site).zoom ?? 1;
      const next = key === "zoomReset" ? 1 : zoomStep(now, key === "zoomIn" ? 1 : -1);
      if (next !== now) setSiteSettings(site, { zoom: next });
    }
    else if (key === "reloadPage") {
      if (/^https?:/i.test(list[at]?.url ?? "") && made.current.has(tabsRef.current.active)) void api.browserAct(tabsRef.current.active, "reloadFresh").catch(() => undefined);
    }
    else if (key === "newTab") newTab();
    else if (key === "newPrivateTab") newTab(true);
    else if (key === "closeTab") close(tabsRef.current.active);
    else if (key === "reopenTab") reopen();
    else if (key === "bookmarkPage") {
      if (!covered() && /^https?:/i.test(list[at]?.url ?? "")) setPanel("bookmark-page");
    }
    else if (list.length > 1 && (key === "nextTab" || key === "previousTab")) switchTo(list[(at + (key === "nextTab" ? 1 : list.length - 1)) % list.length].id);
  };
  // Ctrl+T, Ctrl+W, Ctrl+Tab, Ctrl+Shift+Tab, Ctrl+Shift+T and Ctrl+Alt+T, as in other browsers.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (document.querySelector(".dialog-backdrop, dialog[open], [role=alertdialog]")) return;
      const inCompanion = companionRef.current && e.target instanceof Element && e.target.closest(".discover-workspace-pane");
      if (companionRef.current && !inCompanion) return;
      if (inCompanion && e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
        e.preventDefault();
        travelRef.current(e.key === "ArrowLeft" ? "back" : "forward", tabsRef.current.active);
        return;
      }
      // Ctrl+Alt+T (Cmd+Option+T on a Mac): a new private tab. (e.code, since Option changes the letter on a Mac.)
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && e.code === "KeyT") {
        e.preventDefault();
        shortcut.current("newPrivateTab");
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey) return;
      const k = e.key.toLowerCase();
      // Ctrl + plus / minus / 0 zoom the web page, as on the page itself.
      if (e.key === "=" || e.key === "+" || (e.key === "-" && !e.shiftKey) || (e.key === "0" && !e.shiftKey)) {
        e.preventDefault();
        shortcut.current(e.key === "-" ? "zoomOut" : e.key === "0" ? "zoomReset" : "zoomIn");
        return;
      }
      // Ctrl+Shift+R reloads the web page from the site (Ctrl+Alt+Shift+R refreshes TBV).
      if (k === "r" && e.shiftKey) {
        e.preventDefault();
        shortcut.current("reloadPage");
        return;
      }
      const what = k === "t" ? (e.shiftKey ? "reopenTab" : "newTab") : k === "w" && !e.shiftKey ? "closeTab" : k === "d" && !e.shiftKey ? "bookmarkPage" : e.key === "Tab" ? (e.shiftKey ? "previousTab" : "nextTab") : null;
      if (!what) return;
      e.preventDefault();
      shortcut.current(what);
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
  // Phone: a sideways swipe along the address box goes to the next tab, or the one before.
  const switchBy = useRef<(by: number) => void>(() => undefined);
  switchBy.current = (by) => {
    const list = tabsRef.current.tabs;
    const at = list.findIndex((t) => t.id === tabsRef.current.active);
    const to = list[at + by];
    if (to) switchTo(to.id);
  };
  useEffect(() => {
    if (!narrow) return;
    const pill = document.getElementById("global-search")?.closest("form");
    if (!pill) return;
    pill.dataset.ownSwipe = "";
    let start: { x: number; y: number } | null = null;
    const down = (e: TouchEvent) => {
      start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    };
    const up = (e: TouchEvent) => {
      const from = start;
      start = null;
      const t = e.changedTouches[0];
      // While typing, a sideways drag moves along the words instead.
      if (!from || !t || document.activeElement?.id === "global-search") return;
      const dx = t.clientX - from.x;
      if (Math.abs(dx) < 50 || Math.abs(dx) < Math.abs(t.clientY - from.y) * 1.5) return;
      switchBy.current(dx < 0 ? 1 : -1);
    };
    pill.addEventListener("touchstart", down, { passive: true });
    pill.addEventListener("touchend", up);
    return () => {
      delete pill.dataset.ownSwipe;
      pill.removeEventListener("touchstart", down);
      pill.removeEventListener("touchend", up);
    };
  }, [narrow]);

  const marked = marks.find((m) => m.url === url) ?? null;
  const isFile = BOOK_FILE.test(url);
  const site = siteOf(url);
  const busy = !!loading[active.id];
  /**
   * Whether the tab in front has a page behind or ahead, for dimming the
   * arrows. The start page counts: it's behind the first website opened from
   * it, and ahead of it after going back to it. Asked again as each page
   * starts and finishes; where the web view can't list its history (a Mac),
   * the arrows stay lit.
   */
  const [ways, setWays] = useState({ back: true, forward: true });
  useEffect(() => {
    const id = active.id;
    if (isStartPage(url)) {
      setWays({ back: false, forward: aheadOfStart.current.has(id) });
      return;
    }
    const startBack = startBehind.current.has(id);
    if (!made.current.has(id)) {
      setWays({ back: startBack, forward: false });
      return;
    }
    let live = true;
    void api.browserTravelled(id).then(
      (pages) => live && setWays(pages.known === false ? { back: true, forward: true } : { back: startBack || pages.back.length > 0, forward: pages.forward.length > 0 }),
      () => live && setWays({ back: true, forward: true }),
    );
    return () => {
      live = false;
    };
  }, [active.id, url, busy, made.current.size]); // eslint-disable-line react-hooks/exhaustive-deps
  const coming = fetched.filter(isActiveDownload).length;
  const progress = useDownloadProgress(fetched.filter((d) => d.state === "coming").map((d) => d.id));
  // All downloads under way together, for the ring around the count.
  const sized = Object.values(progress).filter((p) => p.total);
  const overall = sized.length ? sized.reduce((n, p) => n + p.received, 0) / sized.reduce((n, p) => n + (p.total ?? 0), 0) : null;
  const asking = fetched.filter((d) => d.asking && d.media !== "other");
  const web = url.startsWith("http") && !failure;
  const splitRoutes = onSplitWith ? SPLIT_ROUTES : [];
  const splitTabs = allowSplit ? tabs.tabs.filter((tab) => tab.id !== tabs.active) : [];
  const splitKey = JSON.stringify([!!other, splitTabs.map((t) => [t.id, titleOf(t.title, t.url, t.private)]), splitRoutes.length]);
  const canSplit = (allowSplit || !!onSplitWith) && !companion;
  useEffect(() => {
    const split = canSplit ? {
      on: !!other,
      choices: [
        ...splitTabs.map((tab) => ({ id: `tab:${tab.id}`, label: `Beside ${titleOf(tab.title, tab.url, tab.private)}` })),
        ...(splitTabs.length && splitRoutes.length ? [{ id: "divider", label: "" }] : []),
        ...splitRoutes.map(({ label, route }) => ({ id: `route:${route}`, label: `Beside ${label}` })),
      ],
    } : null;
    barNow = { busy: busy && !onStart, marked: !!marked, bookmarks: marks, reader: !!article, web, split, canBack: ways.back, canForward: ways.forward };
    window.dispatchEvent(new CustomEvent(BROWSER_STATE, { detail: barNow }));
  }, [busy, onStart, marked, marks, article, web, canSplit, splitKey, ways]); // eslint-disable-line react-hooks/exhaustive-deps
  const fromTop = useRef<(what: string) => void>(() => undefined);
  fromTop.current = (what) => {
    const travel = /^travel:(back|forward):(-?[\d.]+):(-?[\d.]+)$/.exec(what);
    if (travel) showTravel(travel[1] as "back" | "forward", Number(travel[2]), Number(travel[3]));
    else if (what === "home") goHome();
    else if (what === "site") setPanel("site");
    else if (what === "mark") void toggleMark();
    else if (what === "sessions") setPanel("sessions");
    else if (what === "bookmarks") setPanel("bookmarks");
    else if (what.startsWith("bookmark:")) go(what.slice("bookmark:".length));
    else if (what === "reader") void (article ? setArticle(null) : openReader());
    else if (what === "back" || what === "forward" || what === "stop") act(what);
    else if (what === "unsplit") setPair(null);
    else if (what.startsWith("split:tab:")) splitWithTab(what.slice("split:tab:".length));
    else if (what.startsWith("split:route:") && onSplitWith) {
      setPair(null);
      onSplitWith(what.slice("split:route:".length) as Route);
    }
    else act("reload");
  };
  // Sanctum's Quick Links: a website, or one of the panels.
  // Sanctum's Quick links, heard once the page in front is showing (see the
  // effect that shows it): a website goes in a new tab or the one in front,
  // as chosen in Attune › Discover.
  heardAsk.current = (ask) => {
    if ("panel" in ask) setPanel(ask.panel);
    else if ("start" in ask) {
      const start = tabsRef.current.tabs.find((tab) => isStartPage(tab.url) && !tab.private);
      if (start) switchTo(start.id);
      else openInNewTabRef.current(START_PAGE, false, true);
    }
    else if (!("url" in ask)) fromTop.current("home");
    else if (readBrowserPrefs().linksOpen === "newTab" && !isStartPage(tabsRef.current.tabs.find((t) => t.id === tabsRef.current.active)?.url ?? "")) openInNewTabRef.current(ask.url, false, true);
    else goRef.current(ask.url);
  };
  const switchRef = useRef<(id: string) => void>(() => undefined);
  switchRef.current = (id) => void (tabsRef.current.tabs.some((t) => t.id === id) && switchTo(id));
  useEffect(() => {
    const heard = (e: Event) => fromTop.current((e as CustomEvent<string>).detail);
    const toTab = (e: Event) => switchRef.current((e as CustomEvent<string>).detail);
    window.addEventListener(BROWSER_DO, heard);
    window.addEventListener(BROWSER_SWITCH, toTab);
    return () => {
      window.removeEventListener(BROWSER_DO, heard);
      window.removeEventListener(BROWSER_SWITCH, toTab);
      barNow = BAR_START;
      window.dispatchEvent(new CustomEvent(BROWSER_STATE, { detail: BAR_START }));
    };
  }, []);

  const share = (to: string, title: string) => {
    setPanel(null);
    void api.browserShare(to, title, null).catch((e: unknown) => toast(clean(e)));
  };

  const tryAgain = () => {
    if (!failure) return;
    const id = active.id;
    setFailed((f) => Object.fromEntries(Object.entries(f).filter(([t]) => t !== id)));
    void api.browserAct(id, "go", failure.url || url).catch((e: unknown) => toast(clean(e)));
  };

  /** Downloads › Stop: ends the transfer and deletes what came down; the row stays in the history as stopped. */
  const stoppable = (d: Fetched) => d.state === "coming" && (d.from ? !!d.stop && !!api.stopDownload : !d.direct || !!api.stopDownload);
  const stopFetch = (d: Fetched) => stopTransfer(d).catch((e: unknown) => toast(clean(e)));

  /** Downloads › Retry: the same address again, in its tab if that's still open. */
  const retry = (d: Fetched) => {
    // A cloud book or a catalogue's: asked for again where it came from.
    if (d.from === "cloud" && d.retry?.bookId) {
      void api.downloadBook(d.retry.bookId).catch((e: unknown) => wasStopped(e) || toast(clean(e)));
      return;
    }
    if (d.from === "catalog" && d.retry?.catalog && d.retry.file) {
      void api.downloadFromCatalog(d.retry.catalog, d.retry.file as Parameters<typeof api.downloadFromCatalog>[1], d.retry.title ?? d.name, d.retry.key).catch((e: unknown) => wasStopped(e) || toast(clean(e)));
      return;
    }
    if (d.from === "commune" && typeof d.retry?.file === "number") {
      void api.retryServerFile(d.retry.file).catch((e: unknown) => toast(clean(e)));
      return;
    }
    if (!d.url || !/^https?:/i.test(d.url) || d.securityBlocked) return;
    if (d.direct) {
      void api.downloadWebBook(d.url, d.name, d.sourceUrl, d.id, d.tab || undefined).catch((e: unknown) => wasStopped(e) || toast(clean(e)));
      return;
    }
    const tab = d.tab && made.current.has(d.tab) ? d.tab : made.current.has(active.id) && !onStart ? active.id : null;
    if (tab) void api.browserAct(tab, "go", d.url).catch((e: unknown) => toast(clean(e)));
    else go(d.url);
  };

  /** The book a download became, once the library has it (it can take a moment to be added). */
  const bookOf = async (d: Fetched) => {
    if (!d.bookId) return null;
    for (let tries = 0; tries < 30; tries++) {
      try {
        return await api.bookDetails(d.bookId);
      } catch {
        if (tries === 0) toast("It's still being added. One moment…");
        await wait(1500);
      }
    }
    toast("It isn't in your library yet. Try again in a moment.");
    return null;
  };
  const readNow = async (d: Fetched) => {
    const found = await bookOf(d);
    if (!found) return;
    setPanel(null);
    onOpenBook(found.book.id);
  };
  const sendWithGrimoire = async (d: Fetched) => {
    const found = await bookOf(d);
    if (!found) return;
    setPanel(null);
    askSendWithLocalSend([found.book]);
  };

  const siteActions = {
    onProtection: (lower: boolean) => {
      if (!site) return;
      void api.browserProtect(protectionOf(lowerFor(site, lower))).then(() => act("reload"));
    },
    onZoom: (zoom: number) => site && setSiteSettings(site, { zoom }),
    onDesktop: (desktop: boolean) => {
      if (!site) return;
      const hosts = desktopHosts(setSiteSettings(site, { desktop }));
      // Told first, so the reload asks for the right version.
      void api.browserDesktopSites(hosts).then(() => act("reload"), () => undefined);
    },
    onClearData: () => {
      if (!site) return;
      void api.browserClearSite(site).then(
        () => {
          toast(`${site}'s cookies and data are cleared.`);
          act("reload");
        },
        (e: unknown) => toast(clean(e)),
      );
    },
    onCopy: () => void navigator.clipboard?.writeText(url).then(() => toast("Link copied.")),
    onShare: () => share(url, titleOf(active.title, url)),
    onClose: () => setPanel(null),
  };

  const toggleMark = async () => {
    if (!url.startsWith("http")) return;
    // A new one asks which folder (the last one used is picked already).
    if (!marked) return setPanel("bookmark-page");
    try {
      const undo = await api.removeBookmarks([marked.id]);
      await reloadMarks();
      toast("Bookmark removed.", { label: "Undo", run: () => void api.undoBookmarks(undo).then(reloadMarks) });
    } catch (e) {
      toast(String(e));
    }
  };

  const addThisFile = async () => {
    try {
      await api.downloadWebBook(url, fileTitle(url), downloadSource(active.id, url), undefined, active.id);
      toast("It's being added to your library.");
    } catch (e) {
      if (!wasStopped(e)) toast(String(e));
    }
  };

  const saveSelection = async () => {
    try {
      const clip = await api.browserRead(active.id, READ_SELECTION) as { text?: string; title?: string; url?: string } | null;
      if (typeof clip?.text !== "string" || !clip.text.trim()) return toast("Select text on the page first.");
      if (typeof clip.url !== "string" || !/^https?:\/\//i.test(clip.url)) return toast("This selection has no web address.");
      const address = new URL(clip.url).href.replace(/[<>]/g, (character) => encodeURIComponent(character));
      const quote = clip.text.split(/\r?\n/).map((line) => "> " + line.replace(/[\\`*_~\[\]<>]/g, "\\$&")).join("\n");
      const title = typeof clip.title === "string" && clip.title.trim() ? clip.title.trim() : titleOf(active.title, url);
      await api.savePersonalNote(null, title, `${quote}\n\nSource: <${address}>`);
      toast("Saved the selection to Scribe.");
    } catch (error) {
      toast(clean(error));
    }
  };

  /** ••• › Save to Reading List: the page's article, saved without opening reader view. */
  const saveToReadingList = async () => {
    try {
      const found = articleFrom(await api.browserRead(active.id, readerScript()));
      if (found) await saveArticle(found);
      else toast("This page doesn't have an article TBV can find.");
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    }
  };

  /** Eidolon's Focus Video or Focus Audio (its menu, or a video's right-click menu). */
  const openVideo = async (tab: string = active.id, mode: EidolonMode = "video") => {
    if (film) return film.mode === mode ? closeEidolon() : setMode(mode);
    if (!web) return toast("Open a page with a video first.");
    try {
      const found = await api.browserVideo(tab);
      if (!found) toast("No video found on this page. Start it playing, then try again.");
      else if (found.kind === "dash") toast("This site's video comes in a form TBV can't play on its own yet.");
      else if (!found.src) toast("TBV can't tell where this video comes from, so it can't play it on its own.");
      else {
        setArticle(null);
        startEidolon(found, mode);
        setEidolonOpen(true);
      }
    } catch (e) {
      toast(clean(e));
    }
  };
  const openVideoRef = useRef(openVideo);
  openVideoRef.current = openVideo;

  const openReader = async () => {
    try {
      const found = articleFrom(await api.browserRead(active.id, readerScript()));
      if (found) setArticle(found);
      else toast("This page doesn't have an article TBV can find.");
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    }
  };

  /** Saves the article as a small EPUB, into the library and the Reading List. */
  const saveArticle = async (from: ReaderArticle | null = article) => {
    if (!from) return;
    setSaving(true);
    try {
      const { bytes, fileName } = await articleEpub(from, (src) => api.browserFetchPicture(src));
      await api.saveWritingEpub(bytes, fileName, null, true);
      addToReadingList({ bookId: await bookIdOf(bytes), title: from.title, url: from.url });
      toast(`"${from.title}" is being added to your library and Reading List.`);
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    } finally {
      setSaving(false);
    }
  };

  const splitItems: MenuEntry[] = [
    ...tabs.tabs.filter((tab) => allowSplit && tab.id !== tabs.active).map((tab) => ({
      label: `Beside ${titleOf(tab.title, tab.url, tab.private)}`, onSelect: () => splitWithTab(tab.id),
    })),
    "divider",
    ...(onSplitWith ? SPLIT_ROUTES
      .map(({ label, route }) => ({ label: `Beside ${label}`, onSelect: () => { setPair(null); onSplitWith(route); } })) : []),
  ];

  /** Eidolon: the page in a calmer form. Focus Audio joins these in 0.146 (embre, 19 November). */
  const eidolonItems: MenuEntry[] = [
    { label: article ? "Leave Focus Reader" : "Focus Reader", icon: "bookOpen", disabled: !web && !article, onSelect: () => { if (film) closeEidolon(); void (article ? setArticle(null) : openReader()); } },
    { label: film?.mode === "video" ? "Leave Focus Video" : "Focus Video", icon: "videoReader", disabled: !web && !film, onSelect: () => void openVideo(active.id, "video") },
    { label: film?.mode === "audio" ? "Leave Focus Audio" : "Focus Audio", icon: "headphones", disabled: !web && !film, onSelect: () => void openVideo(active.id, "audio") },
  ];

  const savedSites = marks.length ? marks : SUGGESTED_SITES;
  const bookmarkItems: MenuEntry[] = [
    { label: marked ? "Remove bookmark" : "Bookmark this page", icon: "bookmark", disabled: !web, onSelect: () => void toggleMark() },
    { label: "Manage bookmarks", icon: "edit", onSelect: () => setPanel("bookmarks") },
    "divider",
    { heading: <strong>{marks.length ? "Saved sites" : "Book sites to start with"}</strong> },
    ...savedSites.map((site) => ({ label: site.title, icon: "globe" as const, onSelect: () => go(site.url) })),
  ];
  /**
   * Extract metadata (embre, 26 December): reads the book details the open page
   * publishes and shows them in Find info online's Tick what to keep, for the
   * book this tab was opened for, or the one picked.
   */
  // A tab opened from a book goes straight to that book; "for another book" picks one (embre, 26 December).
  const extractMetadata = async (another = false) => {
    const tab = active;
    try {
      const read = pageReadOf(await api.browserRead(tab.id, READ_PAGE_DETAILS));
      const found = read ? foundFromPage(read) : null;
      if (!found) return toast("This page doesn't publish book details TBV can read. Try the book's own page.");
      const pick = () => setPicking({ tab: tab.id, start: found.title, then: (picked) => askFetchFromPage(picked, found) });
      if (another || !tab.book) return pick();
      if (tab.book.watch) {
        if (!askWatchFromPage(tab.book.id, found)) pick();
        return;
      }
      const book = await api.bookDetails(tab.book.id).then((d) => d.book, () => null);
      if (book) askFetchFromPage(book, found);
      else pick();
    } catch (e) {
      toast(`Couldn't read this page: ${String(e).replace(/^Error: /, "")}`);
    }
  };
  /** Keeps a page's picture as the book's cover, with Undo; the old one stays in its Covers section. */
  const useAsCover = async (book: BookPreview, picture: PagePicture, page = picture.page) => {
    try {
      const had = (await api.bookCovers(book.id).catch(() => null))?.groups.find((g) => g.part === "")?.covers ?? [];
      const before = had.find((c) => c.chosen)?.id ?? null;
      // The same picture already in Covers comes back with its own id: Undo
      // then only switches back, and never deletes a cover saved earlier.
      const id = await api.addBookCoverPicture(book.id, "", fromSite(page), picture.bytes);
      const added = !had.some((c) => c.id === id);
      toast(`Set as the cover of ${book.title}.`, {
        label: "Undo",
        run: () => void (async () => {
          if (before && before !== id) await api.chooseBookCover(book.id, before);
          if (added) await api.removeBookCover(book.id, id);
        })().catch((e: unknown) => toast(String(e).replace(/^Error: /, ""))),
      });
    } catch (e) {
      toast(`Couldn't set the cover: ${String(e).replace(/^Error: /, "")}`);
    } finally {
      URL.revokeObjectURL(picture.src);
    }
  };
  /**
   * Set as book cover (embre, 26 December): the picture right-clicked, for the
   * book this tab is for or the one picked. No cover yet: set at once, with
   * Undo. A cover already: the two side by side first.
   */
  const setCoverFrom = async (tabId: string, src: string) => {
    const tab = tabsRef.current.tabs.find((t) => t.id === tabId);
    if (!tab || !/^https?:/i.test(tab.url)) return;
    let picture: PagePicture;
    try {
      picture = await loadPagePicture(src, tab.url);
    } catch (e) {
      return toast(`TBV couldn't save that picture: ${String(e).replace(/^Error: /, "")}`);
    }
    const go = (book: BookPreview) => {
      if (book.coverPath) setReplacing({ book, picture });
      else void useAsCover(book, picture);
    };
    const book = tab.book && !tab.book.watch ? await api.bookDetails(tab.book.id).then((d) => d.book, () => null) : null;
    if (book) go(book);
    else setPicking({ tab: tab.id, start: titleOf(tab.title, tab.url).split(/\s[|–—-]\s/)[0], then: go });
  };
  const setCoverFromRef = useRef(setCoverFrom);
  setCoverFromRef.current = setCoverFrom;
  // ••• in the order embre set (19 November): Add to library first, then the groups.
  // Extract metadata is in ••• on every device for now (embre, 26 December).
  const moreItems: MenuEntry[] = [
    { label: PAGE_DETAILS_LABEL, icon: "library", disabled: !web || !!article, description: active.book ? `For ${active.book.title}` : undefined, onSelect: () => void extractMetadata() },
    // The tab is for a book: another can still be chosen (embre, 26 December).
    ...(active.book ? [{ label: `${PAGE_DETAILS_LABEL} for another book…`, icon: "library" as const, disabled: !web || !!article, onSelect: () => void extractMetadata(true) }] : []),
    "divider",
    ...(isFile ? [{ label: "Add to library", icon: "plus" as const, onSelect: () => void addThisFile() }, "divider" as const] : []),
    // A phone's Picture in picture, for now; a computer has the button on each video.
    ...(phoneBar ? [{ label: "Picture in picture", icon: "pictureInPicture" as const, disabled: !web, onSelect: () => void popOut() }] : []),
    // On a computer (and iPad across), Bookmarks and Downloads have buttons of their own (embre, 3 December).
    ...(phoneBar ? [
      { label: "Bookmarks", icon: "bookmark" as const, submenu: bookmarkItems },
      { label: coming ? `Downloads (${coming} in progress)` : "Downloads", icon: "download" as const, onSelect: () => setPanel("downloads") },
    ] : []),
    { label: "History", icon: "clock", onSelect: () => setPanel("history") },
    { label: "Reading List", icon: "bookOpen", submenu: [
      { label: "Save this page", icon: "notes", disabled: !web || saving, onSelect: () => void saveToReadingList() },
      { label: "Open Reading List", icon: "bookOpen", onSelect: () => setPanel("reading") },
    ] },
    { label: "Share and open", icon: "share", disabled: !web, submenu: [
      { label: "Copy link", icon: "copy", onSelect: () => void navigator.clipboard?.writeText(url).then(() => toast("Link copied.")) },
      { label: "Share...", icon: "share", onSelect: () => share(url, titleOf(active.title, url)) },
      { label: "Open in your normal browser", icon: "link", onSelect: () => void openExternal(url) },
    ] },
    { label: "Find on page", icon: "search", onSelect: () => openFind() },
    ...(TAB_SOUND ? [muted[active.id]
      ? { label: "Unmute tab", icon: "volume" as const, onSelect: () => toggleMute(active.id) }
      : { label: "Mute tab", icon: "volumeOff" as const, disabled: !web, onSelect: () => toggleMute(active.id) }] : []),
    // iPhone and iPad: the page's words in your language with Apple Translate, the page itself left loaded (embre, 22 December).
    ...(isIOS && appleReady ? [{ label: "Translate page", icon: "translate" as const, disabled: !web || !!article, onSelect: () => void translatePage(active.id) }] : []),
    // Pages that stopped loading: every tab's page is made again, without restarting TBV (embre, 5 December).
    { label: "Reload Nexus", icon: "sync", onSelect: () => void rebuildRef.current([...made.current], "Nexus: Reload Nexus chosen").then(() => toast("Nexus reloaded.")) },
    ...(canSplit ? [other
      ? { label: "Close split screen", icon: "splitScreen" as const, onSelect: () => setPair(null) }
      : { label: "Split screen", icon: "splitScreen" as const, submenu: splitItems.some((item) => item !== "divider") ? splitItems : [{ label: "Open another tab to split with", disabled: true }] }] : []),
    { label: "Page tools", icon: "sliders", submenu: [
      { label: "Save selection as Scribe note", icon: "notes", disabled: !web || !!article, onSelect: () => void saveSelection() },
      // Also on a page's right-click menu (Windows), for one thing at a time.
      { label: "Remove things from this page", icon: "eyeOff", disabled: !web || !!article, onSelect: () => void api.browserRead(active.id, REMOVE_FROM_PAGE).then((on) => {
        if (!on) toast("This page doesn't allow it.");
      }, () => toast("This page doesn't allow it.")) },
      { label: "Bring back removed things", icon: "undo", disabled: !web || !!article, onSelect: () => void api.browserRead(active.id, BRING_BACK).then((had) => {
        if (!had) toast("Nothing was removed from this site.");
      }, () => toast("Nothing was removed from this site.")) },
      { label: "Copy page report", icon: "copy", disabled: !web || !!article, onSelect: () => void copyPageReport(active.id) },
      ...(phoneBar ? [{ label: "Site information", icon: "info" as const, disabled: !site, onSelect: () => setPanel("site") }] : []),
    ] },
    { label: "Browser settings", icon: "settings", submenu: [
      { label: "Make this your home page", icon: "home", disabled: !web, onSelect: () => (writeBrowserPrefs({ home: url }), toast("This is your home page now.")) },
      { label: "Clear all cookies and site data", icon: "trash", onSelect: () => void api.browserClear().then(() => toast("Every site's cookies and data are cleared.")) },
    ] },
  ];

  const button = (label: string, icon: Parameters<typeof Icon>[0]["name"], onClick: () => void, extra = "", more: React.ButtonHTMLAttributes<HTMLButtonElement> = {}) => (
    <button type="button" className={`toolbar-button${extra}`} aria-label={label} title={label} onClick={onClick} {...more}>
      <Icon name={icon} size={17} />
    </button>
  );

  /** Pops out the video playing in this tab, or brings it back. */
  /** Closes every tab for a session's (or a fresh one at the home page). */
  const replaceAllTabs = (next: TabsState) => {
    forget(tabsRef.current.tabs.map((tab) => tab.id));
    setPair(null);
    setArticle(null);
    onSearchChange("");
    tabsRef.current = next;
    setTabs(next);
    setPanel(null);
  };
  /**
   * Open as session (embre, 28 November): the tabs open here are saved as a session
   * first, then every tab open on the other device opens here as a new session.
   */
  const openAsSession = async (device: DeviceTabs) => {
    const tabsThere = device.tabs.filter((t) => /^https?:\/\//i.test(t.url));
    if (!tabsThere.length) return;
    const when = new Date().toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
    const here = snapshotSession(tabsRef.current);
    try {
      if (here.tabs.length) await api.putBrowserSession({ id: newTabId(), name: `Tabs, ${when}`, ...here });
      const session = { id: newTabId(), name: device.name, tabs: tabsThere.map(({ url, title }) => ({ url, title })), active: 0 };
      await api.putBrowserSession(session);
      replaceAllTabs(restoreSession(session));
      setLive({ id: session.id, name: session.name });
      toast(here.tabs.length ? `Your tabs were saved as “Tabs, ${when}”.` : `Opened ${device.name}'s tabs.`);
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    }
  };
  const popOut = async () => {
    if (!web) return toast("Open a page with a video first.");
    try {
      const done = await api.browserPip(active.id);
      if (done === "popped") notePopped(active.id);
      if (done === "none") toast("No video is playing on this page. Start it, then try again.");
      else if (done === "refused") toast(narrow ? "This video can't be popped out from here. Tap the video and use the button on it." : "This video can't be popped out. Try pointing at the video and using the button on it.");
    } catch (e) {
      toast(clean(e));
    }
  };

  const backTravel = useTravel("back");
  const forwardTravel = useTravel("forward");
  // The download count rides on whatever opens Downloads: its own button on a
  // computer, ••• on a phone (embre, 19 November and 3 December).
  const badge = coming || asking.length;
  const badgeLabel = badge ? `, ${badge} download${badge === 1 ? "" : "s"}` : "";
  const countBadge = badge > 0 && (
    <span className={`browser-badge${coming && overall !== null ? " has-ring" : ""}`} style={coming && overall !== null ? ({ "--done": `${Math.round(Math.min(1, overall) * 360)}deg` } as React.CSSProperties) : undefined}>
      {badge > 99 ? "99+" : badge}
    </span>
  );
  const more = (
    <Menu label={phoneBar ? `More${badgeLabel}` : "More"} className="toolbar-button browser-more" trigger={<>
      <Icon name="more" size={17} />
      {phoneBar && countBadge}
    </>} items={moreItems} />
  );
  const bookmarksButton = (
    <Menu label="Bookmarks" className={`toolbar-button browser-bookmarks${marked ? " is-on" : ""}`} trigger={<Icon name="bookmark" size={17} />} items={bookmarkItems} />
  );
  const downloadsButton = (
    <button type="button" className={`toolbar-button browser-downloads-button${panel === "downloads" ? " is-on" : ""}`} aria-label={`Downloads${badgeLabel}`} title="Downloads"
      aria-expanded={panel === "downloads"} onClick={() => setPanel(panel === "downloads" ? null : "downloads")}>
      <Icon name="download" size={17} />
      {countBadge}
    </button>
  );
  const eidolon = (
    <Menu label="Eidolon" className={`toolbar-button browser-eidolon${article || film ? " is-on" : ""}`} trigger={<Icon name="focus" size={17} />} items={eidolonItems} />
  );
  const openTabs = (view: typeof tabsView = "open") => {
    setTabsView(view);
    setPanel("tabs");
  };

  const tabRow = (t: TabsState["tabs"][number]) => (
    <div
      key={t.id}
      className={`browser-tab${t.id === tabs.active ? " is-active" : ""}${t.id === tabs.active && loading[t.id] ? " is-loading" : ""}${t.private ? " is-private" : ""}${t.pinned ? " is-pinned" : ""}`}
      {...drag(t.id)}
      onContextMenu={(e) => openContextMenu(e, `${titleOf(t.title, t.url, t.private)}: tab`, tabMenu(t.id))}
    >
      <button type="button" role="tab" aria-selected={t.id === tabs.active} aria-busy={!!loading[t.id]} className="browser-tab-name" title={t.pinned ? `${titleOf(t.title, t.url)} (pinned)` : t.url} onClick={() => clickTab(t.id)}>
        {loading[t.id] ? <span className="browser-tab-busy" aria-hidden /> : <Icon name={t.private ? "eyeOff" : isStartPage(t.url) ? "compass" : "globe"} size={14} />}
        {!t.pinned && <span>{titleOf(t.title, t.url, t.private)}</span>}
      </button>
      {soundButton(t.id, titleOf(t.title, t.url, t.private), 13)}
      {!t.pinned && (
        <button type="button" className="browser-tab-close" aria-label={`Close ${titleOf(t.title, t.url, t.private)}`} onClick={() => close(t.id)}>
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
  );
  const strip = useRef<HTMLDivElement>(null);
  // Nexus is closed while another page shows: back on it, the tab row is where it was left,
  // not scrolled afresh to put the open tab at the far right (embre, 21 November).
  useLayoutEffect(() => {
    const list = strip.current;
    if (!list) return;
    const pins = () => list.querySelector<HTMLElement>(".browser-pinned-tabs");
    list.scrollLeft = stripPlace.tabs;
    const pinned = pins();
    if (pinned) pinned.scrollLeft = stripPlace.pins;
    const keep = () => {
      stripPlace.tabs = list.scrollLeft;
      stripPlace.pins = pins()?.scrollLeft ?? 0;
    };
    list.addEventListener("scroll", keep, { capture: true, passive: true });
    return () => list.removeEventListener("scroll", keep, { capture: true });
  }, [phoneBar]);
  useLayoutEffect(() => {
    const list = strip.current;
    if (!list) return;
    const reveal = () => {
      const selected = list.querySelector<HTMLElement>(".browser-tab.is-active");
      if (!selected) return;
      const pins = list.querySelector<HTMLElement>(".browser-pinned-tabs");
      const scroller = selected.parentElement === pins && pins ? pins : list;
      const bounds = scroller.getBoundingClientRect();
      const tab = selected.getBoundingClientRect();
      const left = bounds.left + (scroller === list ? pins?.offsetWidth ?? 0 : 0);
      if (tab.right > bounds.right) scroller.scrollLeft += tab.right - bounds.right;
      else if (tab.left < left) scroller.scrollLeft += tab.left - left;
    };
    const resize = new ResizeObserver(reveal);
    resize.observe(list);
    reveal();
    return () => resize.disconnect();
  }, [tabs, narrow]);

  return (
    <div className={`browser${active.private ? " is-private-tab" : ""}`}>
      {!phoneBar && (
        <div className="browser-strip">
          <div ref={strip} className="browser-tabs" role="tablist" aria-label="Tabs">
            <div className="browser-pinned-tabs">{tabs.tabs.filter((tab) => tab.pinned).map(tabRow)}</div>
            {tabs.tabs.filter((tab) => !tab.pinned).map(tabRow)}
            <button type="button" className="browser-tab-new" aria-label="New tab" title={keys ? "New tab (Ctrl+T). Private tab: Ctrl+Alt+T, or right-click" : "New tab"} onClick={() => newTab()} onContextMenu={(e) => openContextMenu(e, "New tab", [{ label: "New private tab", icon: "eyeOff", onSelect: () => newTab(true) }])}>
              <Icon name="plus" size={15} />
            </button>
          </div>
          <div className="browser-strip-tools">
            <button type="button" className={`toolbar-button${panel === "tabs" ? " is-on" : ""}`} aria-label="Tabs, sessions and recently closed" title="Tabs, sessions and recently closed"
              aria-expanded={panel === "tabs"} onClick={() => (panel === "tabs" ? setPanel(null) : openTabs())}>
              <Icon name="chevronDown" size={16} />
            </button>
          </div>
        </div>
      )}
      {!phoneBar && barEnd && createPortal(<div className="browser-bar-end">{more}{eidolon}{bookmarksButton}{downloadsButton}</div>, barEnd)}
      {phoneBar && busy && !onStart && <span className="browser-loading" role="progressbar" aria-label="Loading" />}
      {phoneBar && (
        <div className="browser-bar">
          {button("Back", "arrowLeft", () => act("back"), "", { ...backTravel, ...dim(ways.back) })}
          {button("Forward", "arrowRight", () => act("forward"), "", { ...forwardTravel, ...dim(ways.forward) })}
          {button(busy ? "Stop" : "Reload", busy ? "close" : "sync", () => act(busy ? "stop" : "reload"))}
          {eidolon}
          <button type="button" className={`toolbar-button browser-count${panel === "tabs" ? " is-on" : ""}`} aria-label={`Tabs: ${tabs.tabs.length} open`} title="Tabs" onClick={() => (panel === "tabs" ? setPanel(null) : openTabs())}>
            <span>{tabs.tabs.length}</span>
          </button>
          {more}
        </div>
      )}
      {finding && (
        <FindBar tab={active.id} searchable={/^https?:/i.test(active.url) && !failed[active.id] && !article} loaded={!loading[active.id]} onClose={() => setFinding(false)} />
      )}
      {asking.map((d) => (
        <div key={d.id} className="browser-offer" role="status">
          <span>
            {d.inArchive
              ? <><b title={d.name}>{d.name}</b> is already in your Archive as <b>{d.inArchive}</b>.</>
              : <>Downloaded <b title={d.name}>{d.name}</b>.</>}
          </span>
          {d.media !== "other" && (
            <button type="button" className="btn btn-primary btn-small" title={d.inArchive ? "Adds this copy too, as its own book" : undefined} onClick={() => void answer(d, "add")}>
              {d.inArchive ? "Add anyway" : d.media === "audio" ? "Add to Resonance" : "Add to Archive"}
            </button>
          )}
          <button type="button" className="btn btn-quiet btn-small" onClick={() => void answer(d, "keep")}>Save</button>
          <button type="button" className="btn btn-quiet btn-small" onClick={(e) => void removeDownloadRows([d.id], e.currentTarget)}>Remove</button>
        </div>
      ))}
      {isFile && !phoneBar && !fetched.some((d) => d.url === url && (isActiveDownload(d) || d.asking)) && (
        <div className="browser-offer" role="status">
          <span>This page is a {formatLabel(url.match(BOOK_FILE)![1].toLowerCase())} file.</span>
          <button type="button" className="btn btn-primary btn-small" onClick={() => void addThisFile()}>
            <Icon name="download" size={14} /> Add to library
          </button>
        </div>
      )}
      <div className="browser-translate-wrap">
      <div className={`browser-panes${other ? " is-split" : ""}`}
        style={other ? { gridTemplateColumns: `minmax(180px, ${ratio}fr) 12px minmax(180px, ${100 - ratio}fr)` } : undefined}>
      <section className="browser-pane" style={other ? { gridColumn: pair?.activeLeft ? 1 : 3 } : undefined} aria-label="Active browser pane">
        {other && <div className="browser-pane-title" aria-current="true">{titleOf(active.title, url, active.private)}</div>}
        <div className="browser-view" ref={area}>
        {onStart && !article && !film && (
          <StartPage
            onGo={go}
            onNewTab={openInNewTab}
            onPanel={setPanel}
            search={search}
            onSearchChange={onSearchChange}
            onSearch={(text) => {
              go(text);
              onSearchChange("");
            }}
            closed={closedTabs}
            onReopen={(index) => reopen(1, index)}
            privately={!!active.private}
          />
        )}
        {failure && !article && !film && (
          <div className="browser-failed" role="alert">
            <Icon name="cloudOff" size={44} />
            <h2>This page didn't open</h2>
            <p>{failure.reason}</p>
            {failure.url && <p className="muted browser-failed-url">{readableAddress(failure.url)}</p>}
            <div className="browser-failed-actions">
              <button type="button" className="btn btn-primary" onClick={tryAgain}>
                <Icon name="sync" size={15} /> Try again
              </button>
              <button type="button" className="btn btn-quiet" onClick={goHome}>
                <Icon name="home" size={15} /> Home
              </button>
            </div>
          </div>
        )}
        {problem && !onStart && (
          <div className="library-empty" role="alert">
            <h2>The browser couldn't open</h2>
            <p className="muted">{problem}</p>
          </div>
        )}
        {film && <Eidolon state={film} sheets={phoneBar} onClose={closeEidolon} />}
        {article && (
          <article className="browser-reader" lang={article.lang ?? undefined}>
            <div className="browser-reader-bar">
              <button type="button" className="btn btn-quiet btn-small" onClick={() => setArticle(null)}>
                <Icon name="arrowLeft" size={14} /> Back to the page
              </button>
              <button type="button" className="btn btn-primary btn-small" disabled={saving} onClick={() => void saveArticle()}>
                <Icon name="download" size={14} /> {saving ? "Saving…" : "Save to Reading List"}
              </button>
            </div>
            <header>
              <h1>{article.title}</h1>
              {articleByline(article) && <p className="muted">{articleByline(article)}</p>}
            </header>
            <div className="browser-reader-text" dangerouslySetInnerHTML={{ __html: cleanArticle(article.content) }} />
          </article>
        )}
        {panel === "tabs" && (
          <div className="browser-grid" role="dialog" aria-label="Tabs" onKeyDown={(event) => { if (event.key === "Escape") setPanel(null); }}>
            <div className="browser-grid-head">
              <div className="scribe-chips browser-tabs-views" role="tablist" aria-label="Tabs workspace">
                {([["open", `Open (${tabs.tabs.length})`], ["sessions", "Sessions"], ["recent", "Recent"]] as const).map(([view, label]) => (
                  <button key={view} type="button" role="tab" aria-selected={tabsView === view} className={`chip${tabsView === view ? " is-active" : ""}`} onClick={() => setTabsView(view)}>{label}</button>
                ))}
              </div>
              {tabsView === "open" && tabs.tabs.length > 1 && <span className="muted browser-grid-hint">{narrow ? "Hold a tab to move it" : "Drag a tab to move it"}</span>}
              {tabsView === "open" && (
                <>
                  <button type="button" className="btn btn-quiet btn-small" onClick={() => newTab()}>
                    <Icon name="plus" size={14} /> New tab
                  </button>
                  <button type="button" className="btn btn-quiet btn-small" aria-label="New private tab" onClick={() => newTab(true)}>
                    <Icon name="eyeOff" size={14} /> Private
                  </button>
                </>
              )}
              <button type="button" className="btn btn-primary btn-small" onClick={() => setPanel(null)}>
                Done
              </button>
            </div>
            {tabsView === "sessions" && <SessionsPanel bare current={tabs} onClose={() => setPanel(null)} live={live?.id ?? null} onLive={setLive} onLoad={(session) => (replaceAllTabs(restoreSession(session)), setLive({ id: session.id, name: session.name }))}
              onNew={() => (replaceAllTabs(freshTabs(homeOf())), setLive(null))} />}
            {tabsView === "open" && <>
            <SearchBox className="browser-tab-search" aria-label="Search open tabs" placeholder="Search open tabs"
              value={tabSearch} onValue={setTabSearch} onKeyDown={(event) => {
                if (event.key === "Enter" && !event.nativeEvent.isComposing && matchingTabs[0]) {
                  event.preventDefault();
                  switchTo(matchingTabs[0].id);
                }
              }} />
            {matchingTabs.length === 0 && <p className="muted">No matching open tabs.</p>}
            <div className="browser-grid-tabs">
              {matchingTabs.map((t) => (
                <div key={t.id} data-item-menu className={`browser-grid-tab${t.id === tabs.active ? " is-active" : ""}${t.id === tabs.active && loading[t.id] ? " is-loading" : ""}${t.private ? " is-private" : ""}`} {...drag(t.id)}>
                  <button type="button" className="browser-grid-open" onClick={() => switchTo(t.id)}>
                    <Icon name={t.private ? "eyeOff" : "globe"} size={22} />
                    <strong>{titleOf(t.title, t.url, t.private)}</strong>
                    <span className="muted">{t.private ? `Private${siteOf(t.url) ? ` · ${siteOf(t.url)}` : ""}` : siteOf(t.url)}</span>
                  </button>
                  {soundButton(t.id, titleOf(t.title, t.url, t.private), 16)}
                  <span className="browser-grid-more">
                    <Menu label={`More for ${titleOf(t.title, t.url, t.private)}`} trigger={<Icon name="moreVertical" size={16} />} items={tabMenu(t.id)} />
                  </span>
                  <button type="button" className="browser-tab-close" aria-label={`Close ${titleOf(t.title, t.url, t.private)}`} onClick={() => close(t.id)}>
                    <Icon name="close" size={14} />
                  </button>
                </div>
              ))}
            </div>
            </>}
            {tabsView === "recent" && !closedTabs.length && !otherTabs.length && <p className="muted">No recently closed tabs, and no tabs open on your other devices.</p>}
            {tabsView === "recent" && closedTabs.length > 0 && (
              <section className="browser-grid-closed" aria-labelledby="grid-closed">
                <header className="browser-grid-closed-head">
                  <h3 id="grid-closed">Recently closed</h3>
                  <button type="button" className="start-more" onClick={() => clearClosedWithUndo()}>
                    Clear <Icon name="chevronRight" size={16} />
                  </button>
                </header>
                <ClosedList closed={closedTabs} onReopen={(index) => reopen(1, index)} />
              </section>
            )}
            {tabsView === "recent" && otherTabs.map((device) => (
              <section key={device.deviceId} className="browser-grid-closed" aria-label={`Tabs open on ${device.name}`}>
                <header className="browser-grid-closed-head">
                  <h3>On {device.name}</h3>
                  <button type="button" className="start-more" onClick={() => void openAsSession(device)}>
                    Open as session <Icon name="chevronRight" size={16} />
                  </button>
                </header>
                <ul className="browser-download-list">
                  {device.tabs.map((t, i) => (
                    <li key={i}>
                      <button type="button" className="browser-history-open" title={t.url} onClick={() => { setPanel(null); openInNewTab(t.url, false); }}>
                        <Icon name={device.kind === "phone" ? "phone" : "computer"} size={16} />
                        <span className="browser-download-name">
                          <b>{t.title?.trim() || siteOf(t.url) || t.url}</b>
                          <span className="muted">{siteOf(t.url) ?? t.url}</span>
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </div>
        )}
        </div>
      </section>
      {other && <>
        <SplitDivider value={ratio} onChange={setRatio} label="Resize Discover tabs" minimum={186} />
        <section className="browser-pane" style={{ gridColumn: pair?.activeLeft ? 3 : 1 }} aria-label="Other browser pane">
          <button type="button" className="browser-pane-title" onClick={() => switchTo(other.id)}>
            Focus {titleOf(other.title, other.url, other.private)}
          </button>
          <div className="browser-view" ref={secondary}>
            {isStartPage(other.url) && <button type="button" className="btn btn-quiet" onClick={() => switchTo(other.id)}>Use this start page</button>}
            {failed[other.id] && <p className="muted">{failed[other.id].reason}</p>}
          </div>
        </section>
      </>}
      </div>
      {translateUrl && <>
        <div role="separator" aria-label="Resize Translate" aria-orientation="vertical" tabIndex={0} className="nexus-translate-divider"
          aria-valuenow={translateW} aria-valuemin={TRANSLATE_MIN}
          onPointerDown={(event) => {
            if (event.button !== 0) return;
            event.currentTarget.setPointerCapture(event.pointerId);
            document.body.classList.add("split-resizing");
          }}
          onPointerMove={(event) => {
            const el = event.currentTarget;
            if (!el.hasPointerCapture(event.pointerId)) return;
            const room = el.parentElement?.getBoundingClientRect();
            if (room) setTranslateW(translateWidth(room.width, room.right - event.clientX - 4));
          }}
          onLostPointerCapture={() => {
            document.body.classList.remove("split-resizing");
            setTranslateW((w) => (keepTranslateWidth(w), w));
          }}
          onKeyDown={(event) => {
            const by = event.key === "ArrowLeft" ? 20 : event.key === "ArrowRight" ? -20 : 0;
            if (!by) return;
            event.preventDefault();
            const room = event.currentTarget.parentElement?.getBoundingClientRect().width ?? window.innerWidth;
            setTranslateW((w) => { const next = translateWidth(room, w + by); keepTranslateWidth(next); return next; });
          }} />
        <aside className="nexus-translate" style={{ width: translateW }} aria-label="Translate">
          <header className="nexus-translate-head">
            <h2>Translate</h2>
            <span className="muted">translate.google.com</span>
            <button type="button" className="icon-btn" aria-label="Open in a tab" title="Open in a tab"
              onClick={() => { const to = translateUrl; closeTranslate(); openInNewTab(to, false); }}>
              <Icon name="external" size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label="Close Translate" title="Close" onClick={closeTranslate}>
              <Icon name="close" size={16} />
            </button>
          </header>
          <div className="browser-view" ref={translateRef} />
        </aside>
      </>}
      </div>
      {panel === "sessions" && <SessionsPanel current={tabs} onClose={() => setPanel(null)} live={live?.id ?? null} onLive={setLive} onLoad={(session) => (replaceAllTabs(restoreSession(session)), setLive({ id: session.id, name: session.name }))}
        onNew={() => (replaceAllTabs(freshTabs(homeOf())), setLive(null))} />}
      {(panel === "bookmarks" || panel === "bookmark-page") && (
        <BookmarksPanel
          key={panel}
          page={panel === "bookmark-page" ? marked ?? { id: "", title: titleOf(active.title, url), url } : undefined}
          onGo={(to) => (setPanel(null), go(to))}
          onClose={() => setPanel(null)}
          onChanged={reloadMarks}
          onOpenAll={(urls) => urls.forEach((to) => openInNewTab(to, true))}
        />
      )}
      {picking && (
        <WhichBook
          start={picking.start}
          onClose={() => setPicking(null)}
          onPick={(book) => {
            const { tab, then } = picking;
            setPicking(null);
            // From now on this tab is for that book.
            setTabs((s) => updateTab(s, tab, { book: { id: book.id, title: book.title } }));
            then(book);
          }}
        />
      )}
      {replacing && (
        <SetCoverConfirm
          book={replacing.book}
          picture={replacing.picture}
          onClose={() => { URL.revokeObjectURL(replacing.picture.src); setReplacing(null); }}
          onUse={() => { const { book, picture } = replacing; setReplacing(null); void useAsCover(book, picture); }}
        />
      )}
      {panel === "reading" && <ReadingListPanel onOpenBook={onOpenBook} onClose={() => setPanel(null)} />}
      {panel === "site" && site && <SiteInfo url={url} actions={siteActions} />}
      {panel === "history" && <HistoryPanel onGo={(to) => (setPanel(null), go(to))} onClose={() => setPanel(null)} />}
      {panel === "downloads" && (
        <Dialog
          className="dialog browser-downloads"
          aria-label="Downloads"
          onClose={() => setPanel(null)}
          backdropClassName="browser-downloads-backdrop"
        >
          <header className="catalogues-head">
            <h2>Downloads</h2>
            {fetched.filter(stoppable).length > 1 && (
              <button type="button" className="btn btn-quiet btn-small btn-danger-text"
                onClick={() => void Promise.all(fetched.filter(stoppable).map(stopFetch)).then(() => downloadClose.current?.focus({ preventScroll: true }))}>
                Stop all
              </button>
            )}
            <button type="button" className="btn btn-quiet btn-small" disabled={!fetched.some((d) => !isActiveDownload(d))}
              onClick={(e) => void removeDownloadRows(fetched.map((d) => d.id), e.currentTarget)}>
              Remove all
            </button>
            <button ref={downloadClose} type="button" className="icon-btn" aria-label="Close" onClick={() => setPanel(null)}>
              <Icon name="close" size={18} />
            </button>
          </header>
          {fetched.length > 0 && (
            <div className="scribe-chips browser-downloads-views" role="tablist" aria-label="Show downloads">
              {([
                ["all", "All"],
                ["failed", `Failed${fetched.some(needsRetry) ? ` (${fetched.filter(needsRetry).length})` : ""}`],
                // By where they came from, once more than Nexus's are here.
                ...(fetched.some((d) => d.from) ? [["nexus", "Nexus"], ["cloud", "Cloud"], ["catalog", "Catalogues"], ["commune", "Commune"]] as const : []),
              ] as const).filter(([view]) => view === "all" || view === "failed" || fetched.some((d) => downloadFrom(d) === view)).map(([view, label]) => (
                <button key={view} type="button" role="tab" aria-selected={downloadsView === view} className={`chip${downloadsView === view ? " is-active" : ""}`} onClick={() => setDownloadsView(view)}>{label}</button>
              ))}
            </div>
          )}
          {fetched.length === 0 ? (
            <p className="muted">Files you download (in Nexus, from the cloud, catalogues and Commune) show here, with the ones that failed so you can try them again.</p>
          ) : downloadsView === "failed" && !fetched.some(needsRetry) ? (
            <p className="muted">No failed downloads. Any that fail wait here to be tried again.</p>
          ) : (
            <ul className="browser-download-list">
              {fetched.filter((d) => downloadsView === "all" || (downloadsView === "failed" ? needsRetry(d) : downloadFrom(d) === downloadsView)).map((d) => (
                <li key={d.id}>
                  <Icon name="file" size={18} />
                  <span className="browser-download-name">
                    <b title={d.name}>{d.name}</b>
                    {d.state === "coming" && progress[d.id] && (
                      <span className={`browser-download-bar${progressShare(progress[d.id]) === null ? " is-unsized" : ""}`} role="progressbar" aria-label={`${d.name} downloading`}
                        aria-valuemin={0} aria-valuemax={100} aria-valuenow={progressShare(progress[d.id]) === null ? undefined : Math.round(progressShare(progress[d.id])! * 100)}>
                        <span style={{ width: `${(progressShare(progress[d.id]) ?? 1) * 100}%` }} />
                      </span>
                    )}
                    <span className="muted">
                      {d.state === "coming" && progress[d.id] ? progressText(progress[d.id]) : downloadState(d)}{d.error && d.error !== STOPPED_BY_YOU && !d.retried && !d.inArchive && ` · ${d.error}`}
                      {needsRetry(d) && d.url && !/^https?:/i.test(d.url) && !d.securityBlocked && " · Try the download again from the webpage"}
                      {d.at > 0 && d.state !== "coming" && ` · ${new Date(d.at).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`}
                    </span>
                  </span>
                  {d.sourceUrl && /^https?:\/\//i.test(d.sourceUrl) && (
                    <button type="button" className="btn btn-quiet btn-small" onClick={() => openInNewTab(d.sourceUrl!, false)}>Open source page</button>
                  )}
                  {needsRetry(d) && !d.securityBlocked && !d.direct && d.url && /^https?:\/\//i.test(d.url) && BOOK_FILE.test(d.url) && (
                    <button type="button" className="btn btn-quiet btn-small" onClick={() => void api.downloadWebBook(d.url!, d.name, d.sourceUrl, undefined, d.tab).catch((error: unknown) => wasStopped(error) || toast(clean(error)))}>
                      Download and add to library
                    </button>
                  )}
                  {stoppable(d) && (
                    <button
                      type="button"
                      className="btn btn-quiet btn-small btn-danger-text"
                      onClick={(event) => {
                        const button = event.currentTarget;
                        void stopFetch(d).then(() => {
                          if (document.activeElement === button || document.activeElement === document.body) downloadClose.current?.focus({ preventScroll: true });
                        });
                      }}
                    >
                      Stop
                    </button>
                  )}
                  {needsRetry(d) && d.from && d.retry && (
                    <button type="button" className="btn btn-quiet btn-small" onClick={() => retry(d)}>Retry</button>
                  )}
                  {d.state === "failed" && d.url && /^https?:/i.test(d.url) && !d.securityBlocked && (
                    <>
                      {needsRetry(d) && <button type="button" className="btn btn-quiet btn-small" onClick={() => retry(d)}>Retry</button>}
                      {/^https?:/i.test(d.url) && <Menu label={"Download options for " + d.name} trigger={<Icon name="more" size={16} />} items={[
                        { label: "Copy download link", icon: "copy", onSelect: () => void navigator.clipboard.writeText(d.url!).then(() => toast("Copied download link."), () => toast("Couldn't copy the download link.")) },
                        { label: "Open in your normal browser", icon: "link", onSelect: () => void openExternal(d.url!) },
                      ]} />}
                    </>
                  )}
                  {(d.state === "added" || (d.from === "cloud" && d.state === "done")) && d.bookId && (
                    <>
                      <button type="button" className="btn btn-primary btn-small" onClick={() => void readNow(d)}>
                        Read now
                      </button>
                      <Menu
                        label={`More for ${d.name}`}
                        className="icon-btn"
                        trigger={<Icon name="moreVertical" size={16} />}
                        items={[{ label: "Send with Grimoire", icon: "upload", onSelect: () => void sendWithGrimoire(d) }]}
                      />
                    </>
                  )}
                  {d.asking && (
                    <>
                      {d.media !== "other" && (
                        <button type="button" className="btn btn-primary btn-small" onClick={() => void answer(d, "add")}>
                          {addLabel(d)}
                        </button>
                      )}
                      <button type="button" className="btn btn-quiet btn-small" onClick={() => void answer(d, "keep")}>
                        Save
                      </button>
                    </>
                  )}
                  {!isActiveDownload(d) && (
                    <button type="button" className="icon-btn" data-remove-download aria-label={`Remove ${d.name} from the list`}
                      title="Remove from history" onClick={(e) => void removeDownloadRows([d.id], e.currentTarget)}>
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </Dialog>
      )}
      {redirects.length > 0 && (
        <ConfirmDialog
          title="Allow this redirect?"
          body={(siteOf(redirects[0].from) ?? "This site") + " wants to send you to " + (siteOf(redirects[0].url) ?? "another page") + "."}
          confirm="Allow once"
          onCancel={() => setRedirects((pending) => pending.slice(1))}
          onConfirm={() => {
            const target = redirects[0];
            setRedirects((pending) => pending.slice(1));
            void api.browserAct(target.tab, "go", target.url, target.from).catch((failure: unknown) => toast(clean(failure)));
          }}
          also={redirectHost(redirects[0].from) ? {
            label: "Always allow from this site",
            title: "Redirects from this site go ahead without asking. Remove it in Attunement › Nexus › Website redirects.",
            onSelect: () => {
              const target = redirects[0];
              const host = redirectHost(target.from);
              const sameSite = (r: typeof target) => redirectHost(r.from) === host;
              // Every redirect from this site waiting to be asked about goes ahead too.
              const waiting = redirects.filter(sameSite);
              setRedirects((pending) => pending.filter((r) => !sameSite(r)));
              if (host) {
                const prefs = readBrowserPrefs();
                const next = writeBrowserPrefs({ redirectAllowlist: [...new Set([...prefs.redirectAllowlist, host])] });
                void api.browserProtect(protectionOf(next)).catch(() => undefined);
                toast(`Redirects from ${host} are always allowed now.`);
              }
              for (const r of waiting) void api.browserAct(r.tab, "go", r.url, r.from).catch((failure: unknown) => toast(clean(failure)));
            },
          } : undefined}
        />
      )}
      {appLink && (
        <ConfirmDialog
          title="Open another app?"
          body={appLinkAsk(appLink)}
          confirm="Open"
          onCancel={() => setAppLink(null)}
          onConfirm={() => {
            const to = appLink;
            setAppLink(null);
            void api.browserOpenApp(to).catch((e: unknown) => toast(clean(e)));
          }}
        />
      )}
    </div>
  );
}
