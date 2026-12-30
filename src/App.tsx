import { advanceLibraryRevision } from "./lib/libraryRevision";
import { noteSyncState } from "./lib/syncNow";
import { OPEN_ATTUNEMENT } from "./lib/openAttunement";
import { bindSignet } from "./settings/AccountPage";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { DETAILS_EDITED } from "./lib/detailsEditedEvent";
import { onReadingChange, readingNow } from "./lib/readingNow";
import { keepHeatNotes } from "./lib/heatLog";
import { SERIES_MATCHES_FOUND, detailsEdited, lookForSeriesMatches, settleImportedSeriesNews, settleSeriesNews, useSeriesSchedule, useWatchSchedule } from "./library/seriesCheck";
import { settleWatchWithLibrary, useWatchAlerts } from "./library/watchList";
import { api, isAndroid, isApp, isHome, isWeb } from "./api";
import type { BookPreview, CompendiumRef, HomeViewModel, ImportsView, KindleImport, Profile, ReaderLocator, SmartKind, SyncStatus } from "./api/types";
import { isKindleList, KINDLE_CHANGED, KindleReviewDialog } from "./imports/KindleReview";
import { ImportSeriesDialog, isArchive } from "./imports/ImportSeries";
import { AddToCollectionHost } from "./collections/AddToCollection";
import { ContextMenuHost } from "./components/ContextMenu";
import { BookDialogsHost } from "./library/BookDialogs";
import { CoverPreviewHost } from "./components/CoverPreview";
import { HiddenDialogsHost } from "./library/hidden";
import { SendToOathkinHost } from "./library/SendToOathkin";
import { SendToEreaderHost } from "./ereaders/SendToEreader";
import { SendWithLocalSendHost } from "./localsend/SendWithLocalSend";
import { BookDetailsPage } from "./details/BookDetailsPage";
import { DetailsHost } from "./details/DetailsHost";
import { type AroundList, onShowBookDetails, onShowBookDetailsBeside, onShowInLibrary } from "./details/openDetails";
import { Collections } from "./collections/Collections";
import { Writing, type WritingSection } from "./writing/Writing";
import { Browse } from "./browse/Browse";
import { Libram } from "./catalogs/Libram";
import { Geas } from "./browse/Geas";
import { UpNextReplacementHost } from "./library/UpNextReplacement";
import { TopFiveReplaceHost } from "./library/favourites";
import { workspaceFrame } from "./shell/workspaceFrame";
import { BROWSER_GO, BROWSER_PAGE, BROWSER_SWITCH, BrowserNav, BrowserSiteButton, navigateBrowserHistory, openInDiscover } from "./browse/Browser";
import { OPEN_IN_NEXUS, showTabInDiscover } from "./browse/discoverQueue";
import { PIP_RETURN } from "./browse/pipReturn";
import { AddressSuggestions } from "./browse/AddressSuggestions";
import { readBrowserPrefs, shortAddress } from "./browse/browserPrefs";
import { loadHistory } from "./browse/browserHistory";
import { askBrowser } from "./browse/browserAsk";
import { isActiveDownload, listenForDownloads, useDownloads } from "./browse/browserDownloads";
import { Audiobooks } from "./audio/Audiobooks";
import { PlayerBar } from "./audio/PlayerBar";
import { usePlayer } from "./audio/player";
import { useWidgetLinks, useWidgetRefresh, type ScribeAsk, type WidgetLink } from "./widgets";
import { followLink } from "./home/QuickLinks";
import { useToast } from "./components/Toast";
import { useStartupUpdateCheck } from "./settings/updates";
import { Home } from "./home/Home";
import { Imports, importCounts } from "./imports/Imports";
import { NO_IMPORTS as NOTHING_IMPORTED } from "./imports/view";
import { useServerQueue } from "./imports/serverQueue";
import { useLocalSendRows } from "./imports/LocalSendRows";
import { LocalSendOffers } from "./imports/LocalSendOffer";
import { PROFILE_CHANGED } from "./settings/ProfileSection";
import { SyncActivity } from "./sync/SyncActivity";
import { startLiningUp } from "./readAlong/lineUp";
import type { ActivitySide } from "./settings/ActivityTab";
import { BookPlacesPage } from "./sync/BookPlaces";
import { importSummary } from "./lib/importSummary";
import { Library, PageSwitch } from "./library/Library";
import { useKindTotals } from "./library/kindTotals";
import { Reader } from "./reader/Reader";
import { BACKUP_CHANGED, type BackupSwap } from "./reader/backupBook";
import { initialView, NO_FILTERS, rememberView, type LibraryView } from "./library/libraryView";
import { useAppSettings } from "./settings/appSettings";
import { Settings } from "./settings/Settings";
import type { SettingsTab } from "./settings/settingsIndex";
import { Header } from "./shell/Header";
import { useSideBySide } from "./lib/useSideBySide";
import { navFor, navRouteOf, NO_SEARCHES, routesFor, searchAreaOf, type Route, type SearchArea } from "./shell/routes";
import { useArrowScroll } from "./lib/arrowScroll";
import { Sidebar } from "./shell/Sidebar";
import { Icon } from "./components/Icon";
import { PairHost } from "./audio/LinkEbook";
import { PHONE_SIDEWAYS, useNarrow } from "./lib/useNarrow";
import { useSwipes } from "./shell/useSwipes";
import { drawImportedCovers } from "./reader/formats";
import { useNavigationHistory } from "./shell/useNavigationHistory";
import { useNavigationShortcuts } from "./shell/useNavigationShortcuts";
import { isAudio } from "./lib/queryBooks";
import { archiveRootFor, archiveOrigin, readerReturn, type ReaderEntry } from "./shell/readerRoute";
import { usePageBackHandler } from "./shell/pageBack";
import { pageScroller } from "./lib/pageScroller";

const COLLAPSE_KEY = "tbv.sidebarCollapsed";
const NO_IMPORTS = isHome
  ? "Add books in TBV on the computer. They show up here straight away."
  : "Importing works in the desktop app. This browser preview uses sample books.";

function readCollapsed(): boolean {
  try {
    return localStorage.getItem(COLLAPSE_KEY) === "1";
  } catch {
    return false;
  }
}

/** The least time between looks for series matches set off by syncs. */
const SYNC_LOOK_GAP = 5 * 60_000;

/** How long imports must stay quiet before the library refreshes and every
 *  series is checked again (one file at a time would otherwise redo it each time). */
const IMPORT_QUIET_MS = 30_000;

export function App({ initialRoute = "home", requestedRoute, onRouteHandled, onSplit, workspaceSplit = false, compactReader = false, onCloseSplit }: {
  initialRoute?: Route;
  requestedRoute?: Route;
  onRouteHandled?: () => void;
  onSplit?: (route: Route, bookId?: string) => void;
  workspaceSplit?: boolean;
  compactReader?: boolean;
  onCloseSplit?: () => void;
} = {}) {
  const [route, setRoute] = useState<Route>(initialRoute);
  const [collapsedWide, setCollapsed] = useState(readCollapsed);
  // On a phone the sidebar is a menu opened from the header, always with names.
  const narrow = useNarrow();
  // A phone held sideways keeps the search box on Sanctum, with the reading goal after it (embre, 18 December).
  const sideways = useNarrow(PHONE_SIDEWAYS);
  const collapsed = workspaceSplit || (collapsedWide && !narrow);
  const [menuOpen, setMenuOpen] = useState(false);
  const [refreshKey, setRefreshKey] = useState(0);
  const refresh = useCallback(() => {
    advanceLibraryRevision();
    setRefreshKey((k) => k + 1);
  }, []);
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [dropping, setDropping] = useState(false);
  const [imports, setImports] = useState<ImportsView>(NOTHING_IMPORTED);
  const servers = useServerQueue(!isWeb && !isHome);
  const serverCounts = servers.view.counts;
  const sent = useLocalSendRows(!isWeb && !isHome);
  // PDF covers are drawn one at a time, in the background.
  const drawingCovers = useRef(false);
  const wasRunning = useRef(false);
  const [libraryView, setLibraryView] = useState<LibraryView>(() => initialView("books"));
  type SeriesPlace = { route: "library" | "documents" | "audiobooks"; name: string; parentScroll: number; showAll?: boolean; overrides?: Partial<LibraryView> };
  const [seriesPlace, setSeriesPlace] = useState<SeriesPlace | null>(null);
  const [unfilteredSeries, setUnfilteredSeries] = useState<SeriesPlace | null>(null);
  const [seriesScroll, setSeriesScroll] = useState<number | null>(null);
  const [seriesSearch, setSeriesSearch] = useState("");
  const [seriesPage, setSeriesPage] = useState(0);
  const [rootRevision, setRootRevision] = useState(0);
  const rootScroll = useRef({ library: 0, documents: 0, audiobooks: 0 });
  const openSeries = (destination: SeriesPlace["route"], name: string) => {
    rememberRootScroll();
    setSeriesPlace({ route: destination, name, showAll: route !== destination, parentScroll: pageScroller()?.scrollTop ?? 0 });
    // A series starts with an empty search: the top bar searches only inside it (embre, 4 December).
    setSeriesSearch("");
    setSeriesPage(0);
  };
  const [documentsView, setDocumentsView] = useState<LibraryView>(() => initialView("documents"));
  const [audiobooksView, setAudiobooksView] = useState<LibraryView>(() => initialView("audiobooks"));
  const player = usePlayer();
  // The book the details page shows, and the page to go back to.
  const [details, setDetails] = useState<{ bookId: string; from: Route; canonical?: true; around?: AroundList } | null>(null);
  // Each page keeps its own search, and Attunement's never touches the others (embre, 4 December).
  const [searches, setSearches] = useState<Record<SearchArea, string>>(NO_SEARCHES);
  const area = searchAreaOf(route === "book" ? details?.from ?? "library" : route);
  const searchText = searches[area];
  const setSearchText = (text: string, which: SearchArea = area) => setSearches((all) => (all[which] === text ? all : { ...all, [which]: text }));
  // Inside a collection, series or list on the Compendium page, the top bar searches only
  // that one, and leaving it clears the search (embre, 4 December).
  const [insideSearch, setInsideSearch] = useState("");
  const [compendiumList, setCompendiumList] = useState<string | null>(null);
  const [kindleOpen, setKindleOpen] = useState(false);
  const [browserDraft, setBrowserDraft] = useState("");
  const [profile, setProfile] = useState<Profile | null>(null);
  const [reading, setReading] = useState<{ bookId: string; at?: string; fileId?: string; offlineBackup?: boolean; returningFromBackup?: boolean; returnLocator?: ReaderLocator; returnToArchive: boolean; entryId: number } | null>(null);
  const readerEntryId = useRef(0);
  // Private, pane-local presentation state. Never persist or sync the association.
  const [backupSwap, setBackupSwap] = useState<BackupSwap | null>(null);
  useEffect(() => {
    const changed = () => { setBackupSwap(null); refresh(); };
    window.addEventListener(BACKUP_CHANGED, changed);
    return () => window.removeEventListener(BACKUP_CHANGED, changed);
  }, [refresh]);
  useArrowScroll(!reading && (route === "library" || route === "documents" || route === "audiobooks"));
  // Each pane owns its genuine root scroll, separate from temporary visits.
  const rememberRootScroll = (source?: EventTarget) => {
    if (reading || seriesPlace || seriesScroll !== null || (route !== "library" && route !== "documents" && route !== "audiobooks")) return;
    const content = pageScroller();
    if (content && (!source || source === content)) rootScroll.current[route] = content.scrollTop;
  };
  const originScroll = useRef<{ node: HTMLElement; top: number } | null>(null);
  useLayoutEffect(() => {
    if (reading || !originScroll.current) return;
    const { node, top } = originScroll.current;
    originScroll.current = null;
    if (node.isConnected) node.scrollTop = top;
  }, [reading]);
  const exitReader = useRef<((enter: () => void) => void) | null>(null);
  const enterAfterReader = useCallback((enter: () => void) => {
    if (exitReader.current) exitReader.current(enter);
    else enter();
  }, []);
  const leaveReaderFor = useCallback((enter: () => void) => enterAfterReader(() => {
    originScroll.current = null;
    setReading(null);
    enter();
  }), [enterAfterReader]);
  const [writingSection, setWritingSection] = useState<WritingSection>("notes");
  const [writingBook, setWritingBook] = useState<string | null>(null);
  // An open book beside its tools searches only itself (Scribe, 18 November).
  const scribeSideBySide = useSideBySide();
  /** A widget asking Scribe for a new note, or to show one. */
  const [scribeAsk, setScribeAsk] = useState<ScribeAsk | null>(null);
  const [openCollection, setOpenCollection] = useState<CompendiumRef | null>(null);
  const [settingsTab, setSettingsTab] = useState<SettingsTab | null>(null);
  /** A section of Attune to show once it opens. */
  const [settingsJump, setSettingsJump] = useState<string | null>(null);
  const [activitySide, setActivitySide] = useState<ActivitySide>(isWeb ? "imports" : "sync");
  const search = useRef<HTMLInputElement>(null);
  const toast = useToast();
  const activeDownloads = useDownloads().filter(isActiveDownload).length;
  useEffect(() => workspaceFrame ? undefined : listenForDownloads(toast), [toast]);
  // The heat note in the log while a book is open (embre, 23 December).
  useEffect(() => {
    if (!workspaceFrame) keepHeatNotes();
  }, []);
  const { refreshAdaptive, togglePrivacy, settings: appSettings } = useAppSettings();
  // Series looked up online on the schedule set in Attune, quietly.
  useSeriesSchedule(appSettings);
  useWatchSchedule(appSettings);
  useWatchAlerts(toast);
  // Books added or removed: watch news of books you now have comes off (embre, 4 December).
  useEffect(() => {
    if (refreshKey > 0) void settleWatchWithLibrary();
  }, [refreshKey]);
  useStartupUpdateCheck(!workspaceFrame);

  const navigate = useCallback((r: Route) => {
    setMenuOpen(false);
    setSeriesPlace(null);
    setSeriesScroll(null);
    setDetails(null);
    // The sidebar's Collections always starts at the overview.
    if (r === "collections") setOpenCollection(null);
    // Sync & Accounts is a page inside Settings.
    if (r === "sync") {
      setSettingsTab("sync");
      r = "settings";
    } else if (r === "imports" || r === "activity" || r === "lining") {
      // Imports, Sync activity and lining up are sides of Attune › Activity.
      setSettingsTab("activity");
      setActivitySide(r === "imports" ? "imports" : r === "activity" ? "sync" : "lining");
      r = "settings";
    } else if (r === "settings") {
      // Settings opens at its landing page of tabs.
      setSettingsTab(null);
    }
    setRoute(r);
  }, []);

  type SidebarPlace = {
    route: Route;
    details: typeof details;
    series: typeof seriesPlace;
    seriesSearch: string;
    seriesPage: number;
    scroll: number;
    collection: typeof openCollection;
    kindle: boolean;
    settings: typeof settingsTab;
    activity: ActivitySide;
    writingSection: WritingSection;
    writingBook: string | null;
  };
  const sidebarPlaces = useRef(new Map<Route, SidebarPlace>());
  const section = navRouteOf(route === "book" ? details?.from ?? "library" : route);
  const selectSidebar = (target: Route) => enterAfterReader(() => {
    const root = target === "home" || target === "library" || target === "audiobooks";
    rememberRootScroll();
    if (reading) {
      originScroll.current = null;
      finishReader();
    }
    if (!routesFor({ web: isWeb, home: isHome, android: isAndroid }).some((route) => route === target)) {
      navigate(target);
      return;
    }
    const content = pageScroller();
    const same = target === section;
    if (!same && section !== "home" && section !== "library" && section !== "audiobooks") {
      sidebarPlaces.current.set(section, {
        route, details, series: seriesPlace, seriesSearch, seriesPage,
        scroll: content?.scrollTop ?? 0, collection: openCollection, kindle: kindleOpen,
        settings: settingsTab, activity: activitySide, writingSection, writingBook,
      });
    }
    const place = same || root ? undefined : sidebarPlaces.current.get(target);
    setMenuOpen(false);
    setDetails(place?.details ?? null);
    setSeriesPlace(place?.series ?? null);
    setSeriesSearch(place?.seriesSearch ?? "");
    setSeriesPage(place?.seriesPage ?? 0);
    setOpenCollection(place?.collection ?? null);
    setKindleOpen(place?.kindle ?? false);
    setSettingsTab(place?.settings ?? null);
    setSettingsJump(null);
    setActivitySide(place?.activity ?? "imports");
    setWritingSection(place?.writingSection ?? "notes");
    setWritingBook(place?.writingBook ?? null);
    setRoute(place?.route ?? target);
    if (target === "library" || target === "audiobooks") {
      // Fold local disclosures but retain the user's root view and scroll.
      setRootRevision((n) => n + 1);
      setSeriesScroll(rootScroll.current[target]);
    } else {
      setSeriesScroll(null);
      if (same && content) content.scrollTop = 0;
    }
    if (same && target === "catalogs") {
      setBrowserDraft("");
      askBrowser({ start: true });
    }
  });
  const sidebarAction = useRef(selectSidebar);
  sidebarAction.current = selectSidebar;

  const toggleSidebar = useCallback(() => {
    setCollapsed((c) => {
      try {
        localStorage.setItem(COLLAPSE_KEY, c ? "0" : "1");
      } catch {
        /* the choice just won't be remembered */
      }
      return !c;
    });
  }, []);

  // Any change except turning the page starts again from page one.
  const changeLibraryView = useCallback((change: Partial<LibraryView>) => {
    setLibraryView((v) => {
      const next = { ...v, ...change, page: change.page ?? 0 };
      rememberView(next);
      return next;
    });
  }, []);

  const changeDocumentsView = useCallback((change: Partial<LibraryView>) => {
    setDocumentsView((v) => {
      const next = { ...v, ...change, page: change.page ?? 0 };
      rememberView(next, "documents");
      return next;
    });
  }, []);

  const changeAudiobooksView = useCallback((change: Partial<LibraryView>) => {
    setAudiobooksView((v) => {
      const next = { ...v, ...change, page: change.page ?? 0 };
      rememberView(next, "audiobooks");
      return next;
    });
  }, []);

  const setArchiveRoot = useCallback((destination: "library" | "documents") => {
    navigate(destination);
    setRootRevision((n) => n + 1);
    setSeriesSearch("");
    setSeriesPage(0);
    setSeriesScroll(rootScroll.current[destination]);
  }, [navigate]);

  // One event surface per pane (the secondary pane has its own iframe). Read a
  // stable callback here; only a genuinely external opener needs format lookup.
  const detailsRequest = useRef(0);
  const activePlace = useRef({ route, details, seriesPlace, reading });
  activePlace.current = { route, details, seriesPlace, reading };
  const openDetailsNow = useRef<(bookId: string, external?: boolean, around?: AroundList) => void>(() => {});
  openDetailsNow.current = (bookId, external = false, around) => {
    const request = ++detailsRequest.current;
    const place = activePlace.current;
    const stillHere = () => request === detailsRequest.current &&
      activePlace.current.route === place.route && activePlace.current.details === place.details &&
      activePlace.current.seriesPlace === place.seriesPlace && activePlace.current.reading === place.reading;
    // A page that asks to be come back to (For review) is where Back goes.
    // Back goes back to where you were (embre, 30 December): the page the
    // book was opened from, whichever it is. Only a book opened from outside
    // TBV (a widget, a shared link) has no page behind it, and goes to the Archive.
    const from = external ? null : place.route === "book" ? place.details?.from ?? null : place.route;
    const show = (format?: string) => {
      if (!stillHere()) return;
      // Audio has its own playback and navigation. A book's metadata must
      // not move an audiobook's Details out of its existing context.
      const audio = !!format && isAudio(format);
      const originalFrom = place.route === "book" ? place.details?.from ?? "library" : place.route;
      const destination = audio ? originalFrom : from ?? archiveRootFor(format);
      rememberRootScroll();
      if (!from && !audio) {
        setSeriesPlace(null);
        setSeriesSearch("");
        setSeriesPage(0);
        setSeriesScroll(null);
        setMenuOpen(false);
      }
      setDetails({ bookId, from: destination, ...(around ? { around } : {}), canonical: !audio && (!from || place.details?.canonical) ? true : undefined });
      setRoute("book");
    };
    if (from) show();
    else void api.bookDetails(bookId).then((data) => show(data.book.format), () => show());
  };
  const [detailsAfterReader, setDetailsAfterReader] = useState<{ bookId: string; external: boolean; around?: AroundList } | null>(null);
  const openDetails = useCallback((bookId: string, external = false, around?: AroundList) => {
    if (!activePlace.current.reading) openDetailsNow.current(bookId, external, around);
    else leaveReaderFor(() => setDetailsAfterReader({ bookId, external, around }));
  }, [leaveReaderFor]);
  useEffect(() => onShowBookDetails((bookId, around) => openDetails(bookId, false, around)), [openDetails]);
  useEffect(() => {
    if (reading || !detailsAfterReader) return;
    setDetailsAfterReader(null);
    openDetailsNow.current(detailsAfterReader.bookId, detailsAfterReader.external, detailsAfterReader.around);
  }, [reading, detailsAfterReader]);

  // Split screen from a book menu: its details in the other pane.
  const splitNow = useRef(onSplit);
  splitNow.current = onSplit;
  const canSplitHere = !!onSplit && !workspaceFrame;
  useEffect(() => (canSplitHere ? onShowBookDetailsBeside((bookId) => splitNow.current?.("book", bookId)) : undefined), [canSplitHere]);
  // The other pane, opened on a book's details.
  useEffect(() => {
    if (!workspaceFrame) return;
    const bookId = new URLSearchParams(location.search).get("book");
    if (bookId) openDetailsNow.current(bookId, true);
  }, []);

  const rememberRootNow = useRef(rememberRootScroll);
  rememberRootNow.current = rememberRootScroll;

  // Show series / Show author, from any book menu.
  useEffect(
    () =>
      onShowInLibrary((kind, change) => {
        rememberRootNow.current();
        const destination = kind === "books" ? "library" : kind;
        setSeriesScroll(null);
        setDetails(null);
        if (change.series?.length) {
          // A series/album shortcut is a visit, not a saved filter change.
          setSeriesPlace({ route: destination, name: change.series[0], overrides: change, showAll: true, parentScroll: pageScroller()?.scrollTop ?? 0 });
          setSeriesSearch("");
          setSeriesPage(0);
        } else {
          setSeriesPlace(null);
          setSearchText("", kind === "audiobooks" ? "audiobooks" : "archive");
          if (kind === "documents") changeDocumentsView(change);
          else if (kind === "audiobooks") changeAudiobooksView(change);
          else changeLibraryView(change);
        }
        setRoute(destination);
      }),
    [changeLibraryView, changeDocumentsView, changeAudiobooksView],
  );

  const openLibrary = useCallback(
    (change: Partial<LibraryView> = {}) => {
      setSeriesPlace(null);
      setSeriesScroll(null);
      changeLibraryView(change);
      setRoute("library");
    },
    [changeLibraryView],
  );

  const changeSearch = (text: string) => {
    setSearchText(text);
    // Typing on the Library page filters it straight away, from page one.
    setLibraryView((v) => (v.page === 0 ? v : { ...v, page: 0 }));
    setDocumentsView((v) => (v.page === 0 ? v : { ...v, page: 0 }));
    setAudiobooksView((v) => (v.page === 0 ? v : { ...v, page: 0 }));
  };

  useEffect(() => api.onHardcoverNotice((message) => toast(message)), [toast]);
  useEffect(() => api.onSharedBooks((message) => toast(message)), [toast]);
  // Installed again: the old install's place in sync, name and sign-ins came back.
  useEffect(() => {
    void api.welcomedBack().then((back) => back && toast("Welcome back. TBV is picking up where you left off."), () => undefined);
  }, [toast]);

  // Chosen in Attune › Discover: every site's cookies and data go each time TBV starts.
  useEffect(() => {
    if (!workspaceFrame && api.kind === "app" && readBrowserPrefs().clearOnStart) void api.browserClear().catch(() => undefined);
  }, []);

  // Discover's history comes from the library, and again when sync brings some from another device.
  useEffect(() => {
    if (api.kind !== "app") return;
    const load = () => void loadHistory(readBrowserPrefs().historyKeep);
    load();
    return api.onSync({ libraryChanged: load });
  }, []);

  useEffect(() => {
    const load = () => api.getProfile().then(setProfile, () => setProfile({ avatarPath: null }));
    void load();
    // The picture is shared by every device, so one chosen elsewhere arrives with sync.
    return api.onSync({ libraryChanged: () => void load() });
  }, []);

  // Names changed in Settings show in the sync circle's menu straight away.
  useEffect(() => {
    const changed = (e: Event) => setProfile((e as CustomEvent<Profile>).detail);
    window.addEventListener(PROFILE_CHANGED, changed);
    return () => window.removeEventListener(PROFILE_CHANGED, changed);
  }, []);

  // Attune › Profile.
  const openProfile = useCallback(() => leaveReaderFor(() => {
    setMenuOpen(false);
    setSettingsTab("profile");
    setSettingsJump("profile");
    setRoute("settings");
  }), [leaveReaderFor]);

  // Attune › Your plan, where nothing can be bought it isn't offered.
  const openPlan = useCallback(() => leaveReaderFor(() => {
    setMenuOpen(false);
    setSettingsTab("plan");
    setRoute("settings");
  }), [leaveReaderFor]);

  // Imports run in the background, book by book; the Imports page follows them.
  useEffect(() => {
    const drawCovers = async () => {
      if (drawingCovers.current) return;
      drawingCovers.current = true;
      try {
        for (let ids = await api.takePdfCovers(); ids.length; ids = await api.takePdfCovers()) {
          if (await drawImportedCovers(ids)) refresh();
        }
      } finally {
        drawingCovers.current = false;
      }
    };
    const settled = new Map<string, Promise<boolean>>();
    const settleBook = (bookId: string) => {
      if (!settled.has(bookId)) settled.set(bookId, settleImportedSeriesNews(bookId));
    };
    // Per-book matches finished since the last quiet run.
    const waiting = new Set<Promise<boolean>>();
    let quietTimer: ReturnType<typeof setTimeout> | undefined;
    const afterQuiet = () => {
      quietTimer = undefined;
      const batch = [...waiting];
      waiting.clear();
      refresh();
      // After the per-book matches had a chance to keep discovered art, every
      // series on Missing from your library is looked at again: a book added
      // under other details, or in a batch too big for the per-book look,
      // comes off too (embre, 10 December: the list didn't follow new books).
      void Promise.all(batch).then(() => settleSeriesNews()).then(() => lookForSeriesMatches());
    };
    const seen = (view: ImportsView) => {
      setImports(view);
      // Replay the small finished window if a commit raced event subscription.
      if (!view.total) settled.clear();
      for (const { result } of view.finished) {
        if (result?.outcome === "imported") settleBook(result.bookId);
      }
      if (view.pdfCovers > 0) void drawCovers();
      const { running } = importCounts(view);
      if (running) {
        // More books arrived: the once-quiet work waits for them too.
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = undefined;
      }
      if (wasRunning.current && !running) {
        toast(importSummary(view));
        for (const p of settled.values()) waiting.add(p);
        // Downloads trickle in one file at a time, and each one ends a "batch".
        // Refreshing and re-checking every series after each of them ran the
        // whole-library work 3-5 times a minute (embre's log, 13 December), so
        // it waits until imports have been quiet for a while, then runs once.
        if (quietTimer) clearTimeout(quietTimer);
        quietTimer = setTimeout(afterQuiet, IMPORT_QUIET_MS);
      }
      wasRunning.current = running;
    };
    const offProgress = api.onImports(seen);
    const offImported = api.onBookImported?.(settleBook);
    void api.importQueue().then(seen, () => undefined);
    return () => {
      offProgress();
      offImported?.();
      if (quietTimer) {
        clearTimeout(quietTimer);
        afterQuiet();
      }
    };
  }, [toast, refresh]);

  const [kindleReview, setKindleReview] = useState<KindleImport | null>(null);
  // Several books chosen by hand wait here while the series is asked for.
  const [askingSeries, setAskingSeries] = useState<string[] | null>(null);
  const runImport = useCallback(
    async (chosen: string[], series?: string, collection?: string) => {
      // A list of books bought on Kindle is read as a list, then reviewed.
      const lists = chosen.filter(isKindleList);
      const paths = chosen.filter((p) => !isKindleList(p));
      for (const list of lists) {
        try {
          setKindleReview(await api.importKindle(list));
        } catch (e) {
          toast(`${list.split(/[\\/]/).pop()} isn't a book TBV can read.`);
          console.warn(e);
        }
      }
      if (paths.length === 0) return;
      try {
        const found = await api.queueImports(paths, series, collection);
        toast(found === 0 ? "No book files were found there." : `Importing ${found} ${found === 1 ? "book" : "books"}. Follow along in Imports.`);
      } catch (e) {
        toast(`Import didn't start: ${String(e)}`);
      }
    },
    [toast],
  );
  const reloadImports = useCallback(() => void api.importQueue().then(setImports, () => undefined), []);

  // Chosen by hand (not dropped): several books, a folder or an archive may
  // all go in one series, asked first (embre, 30 November).
  const importChosen = useCallback(
    (chosen: string[], folder: boolean) => {
      const books = chosen.filter((p) => !isKindleList(p));
      if (isApp && (folder || books.length > 1 || books.some(isArchive))) setAskingSeries(chosen);
      else void runImport(chosen);
    },
    [runImport],
  );
  const importBooks = useCallback(() => {
    if (isHome || (!isApp && !isWeb)) return toast(NO_IMPORTS);
    void api.pickBooks().then((chosen) => importChosen(chosen, false));
  }, [importChosen, toast]);
  const importFolder = useCallback(() => {
    if (isHome || (!isApp && !isWeb)) return toast(NO_IMPORTS);
    void api.pickFolder().then((chosen) => chosen.length > 0 && importChosen(chosen, true));
  }, [importChosen, toast]);

  // Lining up paired books and audiobooks word by word, in the background.
  useEffect(() => {
    if (isApp && !workspaceFrame) startLiningUp();
  }, []);

  // Dropping files or folders anywhere on the window imports them.
  useEffect(() => {
    if (!isApp || workspaceFrame) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webview").then(async ({ getCurrentWebview }) => {
      unlisten = await getCurrentWebview().onDragDropEvent(({ payload }) => {
        if (payload.type === "enter" || payload.type === "over") setDropping(true);
        else if (payload.type === "leave") setDropping(false);
        else if (payload.type === "drop") {
          setDropping(false);
          void runImport(payload.paths);
        }
      });
    });
    return () => unlisten?.();
  }, [runImport]);

  // App Back/Forward (Ctrl+Alt+Left/Right everywhere; Alt alone is Nexus's webpage history).
  type Place = { route: Route; collection: CompendiumRef | null; details: typeof details; series: SeriesPlace | null };
  const { back, forward } = useNavigationHistory<Place>(
    { route, collection: route === "collections" ? openCollection : null, details: route === "book" ? details : null,
      series: route === "book" || seriesPlace?.route === route ? seriesPlace : null },
    (place) => {
      if (seriesPlace && !place.series && seriesPlace.route === place.route) setSeriesScroll(seriesPlace.parentScroll);
      else if (!place.series && (place.route === "library" || place.route === "documents") && details?.canonical) {
        setRootRevision((n) => n + 1);
        setSeriesScroll(rootScroll.current[place.route]);
      }
      if (place.series !== seriesPlace) {
        setSeriesSearch("");
        setSeriesPage(0);
      }
      setSeriesPlace(place.series);
      setDetails(place.details);
      setOpenCollection(place.collection);
      setRoute(place.route);
    },
    (a, b) => a.route === b.route && JSON.stringify(a.collection) === JSON.stringify(b.collection) &&
      a.details?.bookId === b.details?.bookId && a.details?.from === b.details?.from && a.series === b.series,
    {
      via: (to) => to.route === "book" && to.details?.canonical
        ? { route: to.details.from, collection: null, details: null, series: null }
        : undefined,
      replace: (from, to) => from.route === "book" && to.route === "book" && from.details?.from === to.details?.from && from.series === to.series,
      discard: (entry, from, to) => !!from.series && from.series !== to.series && entry.series === from.series,
    },
  );
  const showingSeries = seriesPlace?.route === route ? seriesPlace : null;
  const showAllSeries = !!showingSeries && (showingSeries.showAll || unfilteredSeries === showingSeries);
  const searchingKindle = route === "collections" && kindleOpen && !openCollection;
  // Which collection or list is open on the Compendium page, if any: its search is its own.
  const insideKey = route !== "collections" ? null : openCollection ? JSON.stringify(openCollection) : kindleOpen ? "kindle" : compendiumList;
  const inside = insideKey !== null;
  useEffect(() => setInsideSearch(""), [insideKey]);

  useEffect(() => {
    if (!requestedRoute) return;
    onRouteHandled?.();
    leaveReaderFor(() => navigate(requestedRoute));
  }, [requestedRoute, onRouteHandled, navigate, leaveReaderFor]);
  // A page asked for from a page with no way to Nexus of its own (a series' missing book).
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<string | string[]>).detail;
      const urls = (Array.isArray(detail) ? detail : [detail]).filter(Boolean);
      if (!urls.length) return;
      leaveReaderFor(() => {
        navigate("catalogs");
        for (const url of urls) openInDiscover(url);
      });
    };
    window.addEventListener(OPEN_IN_NEXUS, open);
    return () => window.removeEventListener(OPEN_IN_NEXUS, open);
  }, [navigate, leaveReaderFor]);
  useEffect(() => {
    const open = (event: Event) => {
      const target = (event as CustomEvent<string>).detail;
      if (target.startsWith("book:")) openDetails(target.slice(5), true);
      else leaveReaderFor(() => navigate(target as Route));
    };
    if (!workspaceFrame) return;
    window.addEventListener("tbv:workspace-navigate", open);
    return () => window.removeEventListener("tbv:workspace-navigate", open);
  }, [navigate, leaveReaderFor, openDetails]);
  const seriesView = (base: LibraryView): LibraryView => showingSeries
    ? { ...base, ...(showAllSeries ? { ...NO_FILTERS, tab: "all" as const } : {}), ...showingSeries.overrides, series: [showingSeries.name], sort: "series", reverse: false, seriesGrouping: "individual", page: seriesPage }
    : base;
  useNavigationShortcuts({ back, forward, reading: !!reading, discover: route === "catalogs", webpage: navigateBrowserHistory });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Privacy mode works everywhere, the reader included.
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "h") {
        e.preventDefault();
        togglePrivacy();
        return;
      }
      if (!(e.ctrlKey || e.metaKey) || e.altKey || reading) return;
      const n = Number(e.key);
      if (e.key === "\\") { if (!workspaceSplit) toggleSidebar(); }
      else if (e.key.toLowerCase() === "o" && !e.shiftKey) importBooks();
      else if (e.key.toLowerCase() === "f" || e.key.toLowerCase() === "l") {
        search.current?.focus();
      }
      else if (n >= 1 && n <= navFor({ web: isWeb, home: isHome, android: isAndroid }).length) sidebarAction.current(navFor({ web: isWeb, home: isHome, android: isAndroid })[n - 1].route);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggleSidebar, importBooks, reading, navigate, togglePrivacy, workspaceSplit]);

  const onHomeLoaded = useCallback((home: HomeViewModel) => setSync(home.sync), []);
  const startReader = useCallback((entry: ReaderEntry, bookId: string, at?: string, fileId?: string, reopenBackup = false) => {
    const place = activePlace.current;
    const returnToArchive = readerReturn(entry, place.route, place.details?.from) === "archive";
    rememberRootNow.current();
    const scroller = returnToArchive ? null : pageScroller();
    if (!place.reading) originScroll.current = scroller ? { node: scroller, top: scroller.scrollTop } : null;
    ++detailsRequest.current;
    enterAfterReader(() => {
      if (returnToArchive) originScroll.current = null;
      setReading({ bookId, at, fileId, offlineBackup: reopenBackup, returnToArchive, entryId: ++readerEntryId.current });
    });
  }, [enterAfterReader]);
  const openBook = useCallback((bookId: string, at?: string, fileId?: string) => {
    // Reopening the substituted book keeps the private return target until it
    // is used or the designation changes. Without a swap it opens normally.
    startReader("ordinary", bookId, at, fileId, backupSwap?.backup.id === bookId);
  }, [startReader, backupSwap]);
  const openReadAlong = useCallback((bookId: string) => startReader("read-along", bookId), [startReader]);
  const openNotePassage = useCallback((bookId: string, at: string) => startReader("note-passage", bookId, at), [startReader]);
  const switchToBackup = useCallback((from: string, backup: BookPreview | null, fileId?: string, returnLocator?: ReaderLocator) => {
    const current = activePlace.current.reading;
    if (!current || current.bookId !== from) return;
    if (backup) {
      setBackupSwap({ original: { bookId: from, fileId, returnLocator }, backup });
      setReading({ ...current, bookId: backup.id, at: undefined, fileId: undefined, offlineBackup: true, returningFromBackup: false, returnLocator: undefined });
    } else if (backupSwap && backupSwap.backup.id === from && current.offlineBackup) {
      const original = backupSwap.original;
      setBackupSwap(null);
      // Don't bump the original's position in the list; the saved locator is
      // already current and this isn't a new ordinary open.
      setReading({ ...current, ...original, at: undefined, offlineBackup: false, returningFromBackup: true });
    }
  }, [backupSwap]);
  const onBackupPosition = useCallback((bookId: string, progress: number | null) => {
    setBackupSwap((swap) => !swap || swap.backup.id !== bookId ? swap
      : { ...swap, backup: { ...swap.backup, totalProgression: progress } });
  }, []);
  const showCollection = useCallback((id: string) => {
    setOpenCollection({ kind: "collection", id });
    setRoute("collections");
  }, []);
  const openCompendium = useCallback((smart: SmartKind) => {
    setOpenCollection({ kind: "smart", smart });
    setRoute("collections");
  }, []);
  const openSeriesNews = useCallback((focus?: { series: string; bookId: string } | null) => {
    setOpenCollection(focus ? { kind: "series_news", tab: "approve", focus } : { kind: "series_news" });
    setRoute("collections");
  }, []);
  // A book fixed by hand in Edit info (or Find info online) leaves For review
  // on its own once saved; either pane of a split screen (embre, 11 December).
  useEffect(() => {
    const edited = (e: Event) => detailsEdited((e as CustomEvent<{ bookIds: string[] }>).detail?.bookIds ?? []);
    window.addEventListener(DETAILS_EDITED, edited);
    return () => window.removeEventListener(DETAILS_EDITED, edited);
  }, []);
  // Books arriving by sync (added on another device), and the library as it
  // is when TBV opens, are matched against Missing from your library and the
  // series too; anything new to approve is offered, never applied on its own
  // (embre, 10 December).
  useEffect(() => {
    if (workspaceFrame) return;
    let timer = 0;
    let last = 0;
    // While a book is open the look waits, and happens once after it's closed (heat, 23 December).
    let waiting = false;
    const look = () => {
      if (readingNow()) {
        waiting = true;
        return;
      }
      waiting = false;
      last = Date.now();
      void settleSeriesNews().then(() => lookForSeriesMatches());
    };
    const offReading = onReadingChange((reading) => {
      if (!reading && waiting) soon();
    });
    // Syncs bring changes every few minutes; a look after each one kept TBV
    // looking through the library back to back (embre's log, 11 December),
    // so after a sync it looks at most once every five minutes.
    const soon = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(look, Math.max(15_000, last + SYNC_LOOK_GAP - Date.now()));
    };
    const first = window.setTimeout(look, 20_000);
    const off = api.onSync({ libraryChanged: soon });
    return () => {
      window.clearTimeout(first);
      window.clearTimeout(timer);
      off();
      offReading();
    };
  }, []);
  useEffect(() => {
    if (workspaceFrame) return;
    const found = (e: Event) => {
      // Review goes straight to the book on For review (embre, 10 December).
      const { count: n, first } = (e as CustomEvent<{ count: number; first: { series: string; bookId: string } | null }>).detail;
      toast(`${n === 1 ? "A book" : `${n} books`} in your library might be in a series`, { label: "Review", run: () => openSeriesNews(first) });
    };
    window.addEventListener(SERIES_MATCHES_FOUND, found);
    return () => window.removeEventListener(SERIES_MATCHES_FOUND, found);
  }, [toast, openSeriesNews]);
  const openWatchNews = useCallback(() => {
    setOpenCollection({ kind: "watch_news" });
    setRoute("collections");
  }, []);

  // What's in the book folder is read once on opening TBV and on coming back to
  // it (at most once a minute), so Downloaded and the devices' smart compendiums
  // follow files added or removed outside TBV (embre, 4 December).
  useEffect(() => {
    let last = 0;
    const look = () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 60_000) return;
      last = Date.now();
      void api.noteDownloads?.().then((changed) => changed && refresh(), () => {});
    };
    look();
    document.addEventListener("visibilitychange", look);
    window.addEventListener("focus", look);
    return () => {
      document.removeEventListener("visibilitychange", look);
      window.removeEventListener("focus", look);
    };
  }, [refresh]);

  // Taps on the iPhone's widgets.
  const playerNow = useRef(player);
  playerNow.current = player;
  const followWidget = useCallback(
    (link: WidgetLink) => {
      const p = playerNow.current;
      if (link.kind === "book") {
        startReader("external", link.id);
        return;
      }
      if (link.kind === "audio") {
        // Audio controls can run while reading without navigating either pane.
        const loaded = p.book?.book.id;
        const want = link.bookId ?? loaded;
        if (!want) return;
        if (want !== loaded) {
          void p.load(want, link.action !== "back").then(() => link.action === "back" && playerNow.current.skip(-30_000));
        } else if (link.action === "toggle" || (link.action === "play" && !p.playing)) p.toggle();
        else if (link.action === "back") p.skip(-30_000);
        return;
      }
      leaveReaderFor(() => {
        if (link.kind === "home") navigate("home");
        else if (link.kind === "bind") {
          navigate("settings");
          setSettingsTab("account");
          bindSignet(link.signet);
        } else if (link.kind === "page") navigate(link.route);
        else if (link.kind === "scribe") {
          navigate("writing");
          if (link.open === "book" && link.id) {
            setWritingSection("books");
            setWritingBook(link.id);
          } else {
            setWritingBook(null);
            setWritingSection("notes");
            setScribeAsk((a) => ({ open: link.open === "note" ? "note" : "new", id: link.id, n: (a?.n ?? 0) + 1 }));
          }
        } else void api.sanctumLinks().then(
          (links) => {
            const sigil = links.find((l) => l.id === link.id);
            if (sigil) followLink(sigil.target, { onNavigate: navigate, onOpenBook: (id) => startReader("external", id), onOpenCollection: showCollection });
          },
          () => undefined,
        );
      });
    },
    [startReader, leaveReaderFor, navigate, showCollection],
  );
  useWidgetLinks(followWidget, !workspaceFrame);
  useWidgetRefresh();

  // Sync runs in the background; show its state, and what it brings in.
  useEffect(() => {
    api.syncOverview().then(
      (o) => { noteSyncState(o.status?.state); setSync(o.status); },
      () => undefined,
    );
    return api.onSync({ status: (s) => { noteSyncState(s?.state); setSync(s); }, libraryChanged: refresh });
  }, [refresh]);

  const finishReader = useCallback(() => {
    setReading(null);
    refresh();
    // Adaptive takes its colour from the book just read.
    refreshAdaptive();
  }, [refresh, refreshAdaptive]);
  const closeBook = useCallback((format?: string) => {
    if (activePlace.current.reading?.returnToArchive && (!format || !isAudio(format))) setArchiveRoot(archiveRootFor(format));
    finishReader();
  }, [finishReader, setArchiveRoot]);

  // A video popped out of a Nexus tab, brought back to full size: Nexus, at
  // that tab (Attune › Discover can turn this off; see pipReturn.ts).
  useEffect(() => {
    if (workspaceFrame) return;
    const back = (event: Event) => enterAfterReader(() => {
      if (reading) {
        originScroll.current = null;
        finishReader();
      }
      navigate("catalogs");
      showTabInDiscover((event as CustomEvent<string>).detail);
    });
    window.addEventListener(PIP_RETURN, back);
    return () => window.removeEventListener(PIP_RETURN, back);
  }, [reading, finishReader, navigate, enterAfterReader]);

  // The reader's Translate, with no AI set up: Attunement at Reading.
  useEffect(() => {
    const open = (event: Event) => leaveReaderFor(() => {
      // After navigate, which opens Attunement at its first page.
      navigate("settings");
      setSettingsTab((event as CustomEvent<SettingsTab>).detail ?? "reading");
    });
    window.addEventListener(OPEN_ATTUNEMENT, open);
    return () => window.removeEventListener(OPEN_ATTUNEMENT, open);
  }, [navigate, leaveReaderFor]);

  const shell = {
    sync,
    profile,
    onOpenProfile: openProfile,
    onOpenPlan: isApp || api.kind === "preview" ? openPlan : undefined,
    onOpenPreferences: api.kind === "web" ? undefined : () => leaveReaderFor(() => navigate("settings")),
    onImportBooks: importBooks,
    onImportFolder: importFolder,
    onOpenSyncSettings: () => leaveReaderFor(() => navigate("sync")),
    // The reader's Search (and Translate where Apple's isn't there): a new Discover tab.
    onOpenWeb: (url: string) => enterAfterReader(() => {
      closeBook();
      navigate("catalogs");
      openInDiscover(url);
    }),
    // The phone version syncs in the background with no activity page.
    onOpenActivity:
      api.kind === "web"
        ? undefined
        : () => leaveReaderFor(() => navigate("activity")),
    onOpenPlaces:
      api.kind === "web"
        ? undefined
        : () => leaveReaderFor(() => navigate("places")),
  };

  // Phone swipes: left to the Archive, right opens the sidebar; a long pull
  // down from the top bar, or past the top of any page but Nexus, goes to
  // Sanctum. The Reader keeps its swipes for turning pages.
  const appRoot = useRef<HTMLDivElement>(null);
  const pullHome = useRef<HTMLDivElement>(null);
  const toLibrary = useCallback(() => navigate("library"), [navigate]);
  const openMenu = useCallback(() => setMenuOpen(true), []);
  // On Discover the top search box shows the address of the page in front.
  const [browserAddress, setBrowserAddress] = useState("");
  useEffect(() => {
    const heard = (e: Event) => setBrowserAddress((e as CustomEvent<string>).detail);
    window.addEventListener(BROWSER_PAGE, heard);
    return () => window.removeEventListener(BROWSER_PAGE, heard);
  }, []);
  // The Archive holds books and documents, one switch apart, each with its count.
  // Each number is what that side shows under its own filters and the search (embre, 26 December).
  // A change made on the Archive itself (a book marked unread, a download removed) counts again too.
  const [archiveChanges, setArchiveChanges] = useState(0);
  const archiveChanged = useCallback(() => setArchiveChanges((n) => n + 1), []);
  const kindTotals = useKindTotals(libraryView, documentsView, searches.archive, narrow, refreshKey + archiveChanges);
  const archiveSwitch = (
    <PageSwitch<"library" | "documents">
      label="Books or documents"
      value={route === "documents" ? "documents" : "library"}
      options={[
        { value: "library", label: "Books", count: kindTotals?.books },
        { value: "documents", label: "Documents", count: kindTotals?.documents },
      ]}
      onChange={(next) => next !== route && navigate(next)}
    />
  );
  const toHome = useCallback(() => navigate("home"), [navigate]);
  useSwipes(appRoot, pullHome, narrow && !workspaceSplit && !menuOpen && !reading, {
    // Left goes to the library from any other page; right opens the menu of pages.
    onLeft: route !== "library" ? toLibrary : undefined,
    onRight: openMenu,
    onPullDown: route !== "home" ? toHome : undefined,
    // Nexus reloads when pulled (embre, 3 December).
    pullPastTop: route !== "catalogs",
  });
  // With the menu of pages open, a swipe left closes it, back to the page underneath.
  const closeMenu = useCallback(() => setMenuOpen(false), []);
  useSwipes(appRoot, pullHome, narrow && !workspaceSplit && menuOpen && !reading, { onLeft: closeMenu, overMenu: true });

  const leaveSeries = () => {
    if (back()) return;
    if (seriesPlace) setSeriesScroll(seriesPlace.parentScroll);
    setSeriesPlace(null);
    setSeriesSearch("");
    setSeriesPage(0);
  };
  // The phone's back button, one layer deep (embre, 30 December).
  const pageBack = usePageBackHandler();
  const headerBack = !narrow || workspaceSplit || reading ? undefined
    : route === "book" && details ? () => closeDetails()
    : showingSeries ? () => leaveSeries()
    : route === "collections" && openCollection ? () => { if (!back()) setOpenCollection(null); }
    : pageBack ? pageBack
    : route === "collections" && kindleOpen ? () => setKindleOpen(false)
    : undefined;
  const closeDetails = () => {
    if (back()) return;
    if (details?.canonical) return setArchiveRoot(archiveOrigin("book", details.from) ?? "library");
    const destination = details?.from;
    setDetails(null);
    setRoute(destination && destination !== "book" ? destination : "library");
  };
  const sidebar = (
    <Sidebar
      route={route === "book" && details ? details.from : route}
      collapsed={collapsed}
      lockedCollapsed={workspaceSplit}
      onCloseSplit={onCloseSplit}
      drawerOpen={!workspaceSplit && narrow && menuOpen}
      onCloseDrawer={() => setMenuOpen(false)}
      onNavigate={selectSidebar}
      onSplit={onSplit && ((target) => {
        setMenuOpen(false);
        onSplit(target);
      })}
      onToggle={toggleSidebar}
      preview={api.kind === "preview"}
      imports={
        imports.total > (imports.fromServers ?? 0)
          ? importCounts(imports)
          : serverCounts.total
            // Books, not files, and only once each is in the Archive (embre, 13 December).
            ? { done: serverCounts.booksDone, total: serverCounts.books, running: serverCounts.booksDone < serverCounts.books }
            : sent.length
              ? {
                  done: sent.filter((f) => f.state !== "waiting" && f.state !== "arriving").length,
                  total: sent.length,
                  running: sent.some((f) => f.state === "waiting" || f.state === "arriving"),
                }
              : null
      }
    />
  );
  const rail = workspaceSplit ? ` workspace-rail${onCloseSplit ? " workspace-right" : ""}` : "";
  let readerOverlay = null;
  if (reading) {
    const reader = <Reader key={`${reading.entryId}/${reading.bookId}/${reading.fileId ?? ""}`} bookId={reading.bookId}
      fileId={reading.fileId} openAt={reading.at} compact={compactReader || workspaceSplit} shell={shell} onClose={closeBook}
      offlineBackup={reading.offlineBackup} returningFromBackup={reading.returningFromBackup} returnLocator={reading.returnLocator}
      canReturnFromBackup={!!reading.offlineBackup && backupSwap?.backup.id === reading.bookId}
      onBackupPosition={onBackupPosition} onSwitchToBackup={switchToBackup} exitRequest={exitReader} />;
    readerOverlay = workspaceSplit
      ? <div key="reader" className={`app sidebar-collapsed${rail}`}>{sidebar}<div className="main">{reader}</div><ContextMenuHost /></div>
      : <div key="reader" style={{ display: "contents" }}>{reader}</div>;
  }

  return (
    <>
    {(!reading || !reading.returnToArchive) && <div key="origin" ref={appRoot} className={`app${collapsed ? " sidebar-collapsed" : ""}${rail}${player.book ? " has-player" : ""}`}
      hidden={!!reading} style={reading ? { display: "none" } : undefined}>
      {narrow && !workspaceSplit && route !== "home" && (
        <div ref={pullHome} className="pull-home" aria-hidden>
          <Icon name="home" size={16} /> <span className="pull-home-far">Keep pulling for Sanctum</span>
          <span className="pull-home-ready">Let go for Sanctum</span>
        </div>
      )}
      {!reading && sidebar}
      <div className="main">
        <Header
          ref={search}
          onOpenMenu={workspaceSplit ? undefined : () => setMenuOpen(true)}
          onBack={headerBack}
          sync={sync}
          profile={profile}
          search={route === "catalogs" ? browserDraft : inside ? insideSearch : showingSeries ? seriesSearch : searchText}
          onSearchChange={route === "catalogs" ? setBrowserDraft : inside ? setInsideSearch : showingSeries ? (value) => { setSeriesSearch(value); setSeriesPage(0); } : changeSearch}
          placeholder={
            route === "writing" && writingBook && scribeSideBySide
              ? "Search this book…"
              : route === "notes" || route === "writing"
              ? "Search notes, books, authors or words…"
              : route === "audiobooks"
                ? "Search audiobooks…"
                : route === "catalogs"
                  ? "Search or enter a website…"
                  : route === "collections"
                    ? searchingKindle
                      ? "Find a Kindle title or author…"
                      : openCollection?.kind === "series"
                        ? "Search this series…"
                        : inside
                          ? "Search this collection…"
                          : "Search the Compendium…"
                    : route === "settings"
                      ? "Search Attunement…"
                  : undefined
          }
          onSearchSubmit={() => {
            // On Discover the top search box is the browser's address bar.
            if (route === "catalogs") {
              window.dispatchEvent(new CustomEvent(BROWSER_GO, { detail: browserDraft }));
              setBrowserDraft("");
            } else if (route === "library" || route === "audiobooks" || route === "documents") {
              window.dispatchEvent(new Event("tbv:submit-library-search"));
            } else if (route !== "notes" && route !== "writing" && route !== "collections" && route !== "settings") setRoute("library");
          }}
          noSearch={narrow && !sideways && route === "home"}
          sanctum={narrow && route === "home"}
          onPasteAndGo={route === "catalogs" && !narrow ? (text) => {
            window.dispatchEvent(new CustomEvent(BROWSER_GO, { detail: text }));
          } : undefined}
          address={route === "catalogs" ? browserAddress : undefined}
          pageAction={route === "catalogs" ? <BrowserNav /> : undefined}
          searchStart={route === "catalogs" ? <BrowserSiteButton url={browserAddress} /> : undefined}
          addressLabel={route === "catalogs" ? shortAddress(browserAddress) : undefined}
          typingPanel={
            route === "catalogs"
              ? (typed, done) => (
                  <AddressSuggestions
                    showPaste={narrow}
                    typed={typed}
                    current={browserAddress}
                    onGo={(text) => {
                      window.dispatchEvent(new CustomEvent(BROWSER_GO, { detail: text }));
                      done();
                    }}
                    onOpen={(url) => {
                      // Like any browser: a suggestion opens in the tab it was typed in.
                      window.dispatchEvent(new CustomEvent(BROWSER_GO, { detail: url }));
                      done();
                    }}
                    onTab={(id) => {
                      window.dispatchEvent(new CustomEvent(BROWSER_SWITCH, { detail: id }));
                      done();
                    }}
                  />
                )
              : undefined
          }
          onOpenProfile={openProfile}
          onOpenPlan={isApp || api.kind === "preview" ? openPlan : undefined}
          onImportBooks={importBooks}
          onImportFolder={importFolder}
          onOpenSyncSettings={() => navigate("sync")}
          onOpenActivity={shell.onOpenActivity}
          onOpenPreferences={shell.onOpenPreferences}
        />
        <div className="workspace-content">
        {route !== "catalogs" && <main className="content" onScrollCapture={(event) => rememberRootScroll(event.target)}>
          {route === "home" ? (
            <Home
              refreshKey={refreshKey}
              onNavigate={navigate}
              onOpenLibrary={openLibrary}
              onOpenSeries={(name) => {
                setRoute("library");
                openSeries("library", name);
              }}
              onImportBooks={importBooks}
              onImportFolder={importFolder}
              onLoaded={onHomeLoaded}
              onOpenBook={openBook}
              backupSwap={backupSwap}
              onOpenCompendium={openCompendium}
              onOpenSeriesNews={() => openSeriesNews()}
              onOpenRef={(ref) => {
                setOpenCollection(ref);
                setRoute("collections");
              }}
              onOpenWatchNews={openWatchNews}
              onOpenCollection={showCollection}
            />
          ) : route === "library" ? (
            <Library
              key={rootRevision}
              switcher={archiveSwitch}
              onLibraryChanged={archiveChanged}
              view={seriesView(libraryView)}
              search={showingSeries ? seriesSearch : searchText}
              refreshKey={refreshKey}
              onChange={showingSeries ? (change) => setSeriesPage(change.page ?? 0) : changeLibraryView}
              onClearSearch={() => showingSeries ? setSeriesSearch("") : changeSearch("")}
              onOpenSeries={(name) => openSeries("library", name)}
              seriesBack={showingSeries ? leaveSeries : undefined}
              onShowAllSeries={showingSeries && !showAllSeries ? () => { setUnfilteredSeries(showingSeries); setSeriesSearch(""); setSeriesPage(0); } : undefined}
              restoreScroll={seriesScroll}
              onScrollRestored={() => setSeriesScroll(null)}
              onImportBooks={importBooks}
              onImportFolder={importFolder}
              onOpenBook={openBook}
              onOpenCollection={showCollection}
            />
          ) : route === "documents" ? (
            <Library
              key={rootRevision}
              kind="documents"
              switcher={archiveSwitch}
              onLibraryChanged={archiveChanged}
              view={seriesView(documentsView)}
              search={showingSeries ? seriesSearch : searchText}
              refreshKey={refreshKey}
              onChange={showingSeries ? (change) => setSeriesPage(change.page ?? 0) : changeDocumentsView}
              onClearSearch={() => showingSeries ? setSeriesSearch("") : changeSearch("")}
              seriesBack={showingSeries ? leaveSeries : undefined}
              restoreScroll={seriesScroll}
              onScrollRestored={() => setSeriesScroll(null)}
              onImportBooks={importBooks}
              onImportFolder={importFolder}
              onOpenBook={openBook}
              onOpenCollection={showCollection}
            />
          ) : route === "book" && details ? (
            <BookDetailsPage
              bookId={details.bookId}
              around={details.around}
              refreshKey={refreshKey}
              onBack={closeDetails}
              onOpenBook={openBook}
              onOpenCollection={showCollection}
              onOpenLibrary={(genre, documents) => {
                const change = { tab: "all" as const, genres: [genre], formats: [], tags: [], location: null };
                if (documents) {
                  changeDocumentsView(change);
                  setRoute("documents");
                } else openLibrary(change);
              }}
            />
          ) : route === "collections" ? (
            <Collections
              open={openCollection}
              kindleOpen={kindleOpen} setKindleOpen={setKindleOpen}
              insideSearch={insideSearch}
              onClearInsideSearch={() => setInsideSearch("")}
              onList={setCompendiumList}
              refreshKey={refreshKey}
              onOpen={setOpenCollection}
              onDiscover={navFor({ web: isWeb, home: isHome, android: isAndroid }).some((item) => item.route === "catalogs") ? () => navigate("catalogs") : undefined}
              onOpenBook={openBook}
              onChanged={refresh}
              backupSwap={backupSwap}
              search={searchText}
            />
          ) : route === "audiobooks" ? (
            <Audiobooks
              key={rootRevision}
              view={seriesView(audiobooksView)}
              search={showingSeries ? seriesSearch : searchText}
              refreshKey={refreshKey}
              onChange={showingSeries ? (change) => setSeriesPage(change.page ?? 0) : changeAudiobooksView}
              onClearSearch={() => showingSeries ? setSeriesSearch("") : changeSearch("")}
              onOpenSeries={(name) => openSeries("audiobooks", name)}
              seriesBack={showingSeries ? leaveSeries : undefined}
              onShowAllSeries={showingSeries && !showAllSeries ? () => { setUnfilteredSeries(showingSeries); setSeriesSearch(""); setSeriesPage(0); } : undefined}
              restoreScroll={seriesScroll}
              onScrollRestored={() => setSeriesScroll(null)}
              onImportBooks={importBooks}
              onImportFolder={importFolder}
              onOpenCollection={showCollection}
              onReadAlong={openReadAlong}
            />
          ) : route === "geas" ? (
            <Geas
              onOpenWeb={(url) => {
                navigate("catalogs");
                openInDiscover(url);
              }}
            />
          ) : route === "libram" ? (
            <Libram
              refreshKey={refreshKey}
              onOpenBook={openBook}
              onOpenSite={(url) => {
                navigate("catalogs");
                askBrowser({ url });
              }}
            />
          ) : route === "places" ? (
            <BookPlacesPage onOpenSyncSettings={() => navigate("sync")} />
          ) : route === "notes" || route === "writing" ? (
            <Writing
              chip={writingSection} setChip={setWritingSection}
              openId={writingBook} setOpenId={setWritingBook}
              widgetAsk={scribeAsk}
              booksShown={!isHome}
              search={searchText}
              refreshKey={refreshKey}
              onClearSearch={() => changeSearch("")}
              onOpenBook={openBook}
              onOpenPassage={openNotePassage}
            />
          ) : (
            <Settings
              tab={settingsTab}
              onTab={setSettingsTab}
              jump={settingsJump}
              onJumped={() => setSettingsJump(null)}
              libraryLayout={libraryView.layout}
              librarySort={libraryView.sort}
              onLibraryView={changeLibraryView}
              sidebarShown={!collapsed}
              onSidebarShown={(shown) => shown === collapsed && toggleSidebar()}
              // Settings, profile and reader preferences are held all over the app,
              // so a restore starts the window afresh to read them back.
              onRestored={() => window.location.reload()}
              query={searchText}
              onQuery={changeSearch}
              onOpenPlaces={shell.onOpenPlaces}
              activity={{
                side: activitySide,
                onSide: setActivitySide,
                imports: (
                  <Imports
                    embedded
                    view={imports}
                    refreshKey={refreshKey}
                    servers={isWeb ? undefined : servers}
                    sent={sent}
                    onCancel={() => void api.cancelImports().then(reloadImports)}
                    onClear={() => {
                      void api.clearFinishedImports().then(reloadImports);
                    }}
                    onImportBooks={importBooks}
                    onImportFolder={importFolder}
                    onOpenBook={openBook}
                  />
                ),
                sync: <SyncActivity embedded sync={sync} onOpenSyncSettings={() => navigate("sync")} />,
              }}
            />
          )}
        </main>}
        {route === "catalogs" && <main className="content discover-workspace-pane" key="discover-workspace">
          <Browse onOpenBook={openBook}
            search={browserDraft} onSearchChange={setBrowserDraft}
            allowTabSplit={!workspaceSplit && !workspaceFrame}
            onSplitWith={workspaceSplit ? undefined : onSplit} />
        </main>}
        </div>
      </div>
      {!reading && <>
      {dropping && (
        <div className="drop-overlay" aria-hidden>
          <p>Drop to add to your library</p>
        </div>
      )}
      {route !== "catalogs" && activeDownloads > 0 ? (
        <button type="button" className="import-progress" onClick={() => { askBrowser({ panel: "downloads" }); navigate("catalogs"); }}>
          {activeDownloads} {activeDownloads === 1 ? "download" : "downloads"} in progress <span className="import-progress-link">View</span>
        </button>
      ) : !(route === "settings" && settingsTab === "activity" && activitySide === "imports") && importCounts(imports).running && (
        <button type="button" className="import-progress" onClick={() => navigate("imports")}>
          Imported {importCounts(imports).done} of {importCounts(imports).total} books <span className="import-progress-link">View</span>
        </button>
      )}
      {askingSeries && (
        <ImportSeriesDialog
          onImport={(series, collection) => {
            const chosen = askingSeries;
            setAskingSeries(null);
            void runImport(chosen, series || undefined, collection || undefined);
          }}
          onCancel={() => setAskingSeries(null)}
        />
      )}
      {kindleReview && (
        <KindleReviewDialog
          review={kindleReview.review}
          imported={kindleReview}
          onClose={(applied) => {
            setKindleReview(null);
            // The list was kept even when nothing was applied, so the Compendium shows it.
            window.dispatchEvent(new Event(KINDLE_CHANGED));
            if (applied) refresh();
          }}
        />
      )}
      {!isWeb && !isHome && <LocalSendOffers />}
      <PlayerBar onShowAudiobooks={() => navigate("audiobooks")} onReadAlong={openReadAlong} />
      <AddToCollectionHost onChanged={refresh} />
      <BookDialogsHost onChanged={refresh} />
      <CoverPreviewHost />
      <HiddenDialogsHost />
      <SendToOathkinHost />
      <UpNextReplacementHost onChanged={refresh} />
      <TopFiveReplaceHost />
      <DetailsHost onChanged={refresh} />
      <SendToEreaderHost
        onSetUp={() => {
          navigate("settings");
          setSettingsTab("ereaders");
        }}
      />
      <SendWithLocalSendHost />
      <ContextMenuHost />
      <PairHost />
      </>}
    </div>}
    {readerOverlay}
    </>
  );
}
