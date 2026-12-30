import { offerFinishedDownloadRemoval } from "../library/FinishedDownloadPrompt";
import { EndOfBook } from "./EndOfBook";
import { prepareReaderExit } from "./prepareReaderExit";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { api, isAndroid, isApp, isIOS, isIPhone, isMac } from "../api";
import { READER_NARROW, useNarrow } from "../lib/useNarrow";
import type { Annotation, BookPreview, HighlightColor, OmnibusPart, Profile, ReadStatus, ReaderBook, ReaderLocator, SyncStatus, WordDefinition } from "../api/types";
import { Icon } from "../components/Icon";
import { MenusSuspended, type MenuEntry, type MenuItem } from "../components/Menu";
import { useToast } from "../components/Toast";
import { onBeforeQuit } from "../lib/beforeQuit";
import { noteReading, recordReading } from "../lib/recordTime";
import { SyncMenu } from "../shell/SyncMenu";
import type { TocItem } from "../vendor/foliate-js/view.js";
import { isBookmark, isNote } from "./annotations";
import { formatLabel, isDocument } from "../lib/queryBooks";
import { drawPdfCover, readerSource, type ReaderSource } from "./formats";
import { contentsEntries, currentEntry, pageOf, pushJump, type Jump } from "./pages";
import { parseBibleTarget } from "../browse/bibleBooks";
import { openChapter } from "../browse/openChapter";
import { isBackupShortcut, ownsBackupKey } from "./backupBook";
import { ColumnPageNumbers, PhoneReaderMenu, ReaderBottomBar, ReaderTopBar, ReturnPill, Popover, TouchBottom, TouchTopControls, type ColumnPage } from "./ReaderBars";
import { BookInfoBody, LeftPanel, MoreCard, RightPanel, WideRightPanel, type AnnotationHandlers, type LeftTab, type RightTab, type WideRightTab } from "./ReaderPanels";
import { navigationDirection } from "../shell/navigationKeys";
import { AppearancePanel, DefineCard, NoteDialog, PageSettings, ReaderSheet, ReadingAppearance, SelectionToolbar, ZoomControls } from "./ReaderPopovers";
import { addressFor, readBrowserPrefs } from "../browse/browserPrefs";
import { ReaderSearch } from "./ReaderSearch";
import { canTranslateInReader, TranslatePanel } from "./TranslatePanel";
import { googleTranslate } from "../lib/googleTranslate";
import { BOOK_OPENED, useAppSettings } from "../settings/appSettings";
import { DEFAULT_SETTINGS, isDarkPage, matchedReaderColors, PAGE_COLORS, parseSettings, resolveTheme, SETTINGS_KEY, zoomStep, type ReaderSettings } from "./settings";
import { useKeyboardScroll } from "./useKeyboardScroll";
import { ListeningDock, ListeningSheet, MS_PER_PAGE, type ListenMode, type ListenTimer, type NarrationPlace } from "./ListeningSheet";
import { useReadAloud } from "./useReadAloud";
import { useNativeReadAloud } from "./useNativeReadAloud";
import { useReadAlong } from "./useReadAlong";
import { createPositionSaver } from "./positionSaver";
import { StructuredViewer } from "./StructuredViewer";
import { PictureViewer } from "./PictureViewer";
import type { StructuredContent } from "./structuredContent";
import { useReaderStatusBar } from "./statusBar";
import { useReaderEngine, type ReadingDirection, type TextSelection } from "./useReaderEngine";
import { TranslateSheet, useBookTranslation } from "./TranslateBook";
import { writesAcross } from "./translation";

/** No highlights drawn: while a translation is shown, they'd mark the wrong words. */
const NO_ANNOTATIONS: Annotation[] = [];
import { isComputer, keyHint, useShortcuts } from "../lib/shortcuts";
import { readerOpened } from "../lib/readingNow";

export interface ReaderShellProps {
  sync: SyncStatus | null;
  profile: Profile | null;
  onImportBooks: () => void;
  onImportFolder: () => void;
  onOpenSyncSettings: () => void;
  onOpenProfile: () => void;
  onOpenPlan?: () => void;
  /** Leaves the book for a new Discover tab at this address (Search, and Translate where Apple's isn't there). */
  onOpenWeb?: (url: string) => void;
}

const PANELS_KEY = "tbv.reader.panels";
/** Computers and sideways iPads: the tab showing in each side panel (Contents | Bookmarks, Appearance | Info). */
const WIDE_TABS_KEY = "tbv.reader.wideTabs";

function readWideTabs(): { left: LeftTab; right: WideRightTab } {
  try {
    const saved = JSON.parse(localStorage.getItem(WIDE_TABS_KEY) ?? "null");
    return { left: saved?.left === "bookmarks" ? "bookmarks" : "contents", right: saved?.right === "info" ? "info" : "appearance" };
  } catch {
    return { left: "contents", right: "appearance" };
  }
}
/** Each book's last right panel tab; a book opened the first time starts on Book Info. */
const TABS_KEY = "tbv.reader.tabs.";

function readRightTab(bookId: string): RightTab {
  try {
    const saved = JSON.parse(localStorage.getItem(TABS_KEY + bookId) ?? "null");
    if (saved?.right === "bookmarks" || saved?.left === "bookmarks") return "bookmarks";
    if (saved?.right === "notes") return "notes";
  } catch { /* start with Book Info */ }
  return "info";
}

/** iPhone, iPad and Mac, which have Apple's own dictionary and translation. */
const isApple = isIOS || isMac;
/** iPhones, iPads and Android phones (and the web version on a touch screen); everything else is a computer. */
const isMobile = isIOS || isAndroid || (!isApp && typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches);
/** iPads and other tablets: their own reader layout, upright and sideways (embre, 29 December). */
const isTablet = isMobile && (isIOS ? !isIPhone : typeof screen !== "undefined" && Math.min(screen.width, screen.height) >= 600);
/** The ••• items the iPhone keeps under More: what's done less often. */
const PHONE_MORE = /^(Mark as|Not Dropped|Share|Use This Page)/;
/** Two quick taps in a row: no longer apart than this. */
const DOUBLE_TAP_GAP_MS = 400;

export { googleTranslate } from "../lib/googleTranslate";
const SAVE_DELAY_MS = 800;
/** iPhone and iPad: a place left still this long is sent to other devices. */
const IDLE_SEND_MS = 2 * 60_000;
/** A still page sends at most once per 15 minutes (embre, 24 December: heat while reading). */
const STILL_SEND_GAP_MS = 15 * 60_000;
/** iPhone and iPad: while auto-scrolling, the place is sent this often. */
const AUTO_SCROLL_SEND_MS = 5 * 60_000;
/** iPhone and iPad: a page that keeps moving is still saved at least this often. */
const SAVE_AT_MOST_MS = 30_000;

function readPanels(): { left: boolean; right: boolean } {
  // On a phone the panels cover the page, so it opens on the text alone; an
  // iPad's cards open only from their buttons.
  if (isTablet || (typeof matchMedia === "function" && matchMedia(READER_NARROW).matches)) return { left: false, right: false };
  try {
    const saved = JSON.parse(localStorage.getItem(PANELS_KEY) ?? "null");
    // On a computer each panel opens and closes on its own (embre, 29 December; until then both together).
    if (saved && typeof saved.left === "boolean" && typeof saved.right === "boolean") return { left: saved.left, right: saved.right };
  } catch {
    /* fall through to the default */
  }
  return { left: true, right: true };
}

async function setWindowFullscreen(on: boolean) {
  if (isApp) {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setFullscreen(on);
  } else if (on) await document.documentElement.requestFullscreen?.();
  else if (document.fullscreenElement) await document.exitFullscreen();
}

const isTyping = (target: EventTarget | null) => {
  const element = target as HTMLElement | null;
  return !!(element?.isContentEditable || element?.matches?.("input, textarea, select"));
};

/** How long a tap waits to be sure it isn't the first of three. */
// Long enough for a triple click to be told from one click.
const TAP_WAIT_MS = 420;
/** After seeking or jumping with the reader's own controls, the bars stay a moment. */
const QUIET_MS = 1500;

/** Each book's own Reading direction choice, kept on this device; missing means "what the book says". */
const DIRECTIONS_KEY = "reader.directions";
/** How the app starts its message for a book locked by Adobe (embre, 30 November). */
const ADOBE_LOCKED = "Locked by Adobe:";
function readDirections(): Record<string, ReadingDirection> {
  try {
    const parsed = JSON.parse(localStorage.getItem(DIRECTIONS_KEY) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}
function savedDirection(bookId: string): ReadingDirection | null {
  const d = readDirections()[bookId];
  return d === "ltr" || d === "rtl" ? d : null;
}
function saveDirection(bookId: string, dir: ReadingDirection | null) {
  try {
    const all = readDirections();
    if (dir) all[bookId] = dir;
    else delete all[bookId];
    localStorage.setItem(DIRECTIONS_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the choice lasts until the book closes.
  }
}

/** The reading screen. It replaces the sidebar and header while a book is open. */
export function Reader({
  bookId,
  fileId,
  openAt,
  compact = false,
  shell,
  onClose,
  exitRequest,
  offlineBackup,
  returningFromBackup,
  returnLocator,
  canReturnFromBackup,
  onBackupPosition,
  onSwitchToBackup,
}: {
  bookId: string;
  /** One of the book's files, when copies in other formats are kept with it. */
  fileId?: string;
  /** A place to go to once the book is open (a highlight from Notes). */
  openAt?: string;
  compact?: boolean;
  shell: ReaderShellProps;
  onClose: (format?: string) => void;
  /** Assigns the same saved exit for a direct destination in this pane. */
  exitRequest?: { current: ((enter: () => void) => void) | null };
  offlineBackup?: boolean;
  returningFromBackup?: boolean;
  returnLocator?: ReaderLocator;
  canReturnFromBackup?: boolean;
  onBackupPosition?: (bookId: string, progress: number | null) => void;
  onSwitchToBackup?: (from: string, backup: BookPreview | null, fileId?: string, locator?: ReaderLocator) => void;
}) {
  const toast = useToast();
  const leaving = useRef(false);
  const [exitSaving, setExitSaving] = useState(false);
  const exitAlive = useRef(true);
  useLayoutEffect(() => {
    exitAlive.current = true;
    return () => { exitAlive.current = false; };
  }, []);
  const [info, setInfo] = useState<ReaderBook | null>(null);
  const [file, setFile] = useState<ReaderSource | null>(null);
  // The format of the file open now, when it isn't the book's own.
  const [fileFormat, setFileFormat] = useState<string | null>(null);
  const [openedFile, setOpenedFile] = useState<{ id: string; format: string } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  // "Check this book's file": what each sync place shows of it.
  const [fileCheck, setFileCheck] = useState<string | null>(null);
  const [checkingFile, setCheckingFile] = useState(false);
  const [annotations, setAnnotations] = useState<Annotation[]>([]);
  const [settings, setSettings] = useState<ReaderSettings>(DEFAULT_SETTINGS);
  const [widePanels, setWidePanels] = useState(readPanels);
  const [compactPanels, setCompactPanels] = useState({ left: false, right: false });
  const panels = compact ? compactPanels : widePanels;
  const setPanels = compact ? setCompactPanels : setWidePanels;
  const [rightTab, setSavedRightTab] = useState(() => readRightTab(bookId));
  useEffect(() => setSavedRightTab(readRightTab(bookId)), [bookId]);
  const setRightTab = (right: RightTab) => {
    setSavedRightTab(right);
    try {
      localStorage.setItem(TABS_KEY + bookId, JSON.stringify({ right }));
    } catch { /* not remembered */ }
  };
  const [wideTabs, setSavedWideTabs] = useState(readWideTabs);
  const setWideTabs = (change: Partial<typeof wideTabs>) =>
    setSavedWideTabs((t) => {
      const next = { ...t, ...change };
      try {
        localStorage.setItem(WIDE_TABS_KEY, JSON.stringify(next));
      } catch { /* not remembered */ }
      return next;
    });
  const [contentsRequest, setContentsRequest] = useState(0);
  // Search in the book: a row under the top bar, opened from ••• (or Ctrl+F).
  const [phoneSearch, setPhoneSearch] = useState(false);
  // Aa: the Reading Appearance sheet.
  const [lookOpen, setLookOpen] = useState(false);
  const [listenOpen, setListenOpen] = useState(false);
  const closeListening = useCallback(() => setListenOpen(false), []);
  // Until one is picked, Immersion when the book has its audiobook.
  const [listenChoice, setListenChoice] = useState<ListenMode | null>(null);
  const [listenTimer, setListenTimer] = useState<ListenTimer>({ kind: "off" });
  const [fullscreen, setFullscreen] = useState(false);
  const [jumps, setJumps] = useState<Jump[]>([]);
  const [selection, setSelection] = useState<TextSelection | null>(null);
  const [defining, setDefining] = useState<{ text: string; rect: DOMRect; definitions: WordDefinition[] } | null>(null);
  const closeDefining = useCallback(() => setDefining(null), []);
  /** Google Translate in a panel beside the book (Windows), for these words. */
  const [translating, setTranslating] = useState<string | null>(null);
  const closeTranslating = useCallback(() => setTranslating(null), []);
  const [active, setActive] = useState<{ a: Annotation; rect: DOMRect } | null>(null);
  const [noteEdit, setNoteEdit] = useState<{ a?: Annotation; selection?: TextSelection } | null>(null);
  const [lastColor, setLastColor] = useState<HighlightColor>("rose");
  const host = useRef<HTMLDivElement>(null);
  const readerRoot = useRef<HTMLDivElement>(null);
  const [expandedContent, setExpandedContent] = useState<{ content: StructuredContent; cfi?: string; width: number; height: number } | null>(null);
  useEffect(() => setExpandedContent(null), [file]);
  const searchInput = useRef<HTMLInputElement>(null);
  // The app's own light or dark: what an Auto page follows, even while a
  // matched page has turned the reader's theme the other way.
  const { appDark: prefersDark, setReaderLook } = useAppSettings();
  const narrowViewport = useNarrow(READER_NARROW);
  const narrow = compact || narrowViewport;
  const keys = useShortcuts();
  const keysRef = useRef(keys);
  keysRef.current = keys;
  // iPhones and iPads have their own controls with no bar across the top
  // (embre, 29 December); a split-screen pane keeps the narrow computer controls.
  const touch = isMobile && !compact;
  const tablet = touch && isTablet;
  const phone = touch && !tablet;
  const touchRef = useRef(touch);
  touchRef.current = touch;
  // Phones (and a narrow pane): the bars lie over the page and slide away while
  // reading. iPads, upright too, have floating cards beside the text instead.
  const overlay = narrow && !tablet;
  const overlayRef = useRef(overlay);
  overlayRef.current = overlay;
  // Computers (embre, 30 December): out of Focus Mode, Contents | Bookmarks
  // and Appearance | Info are always showing, as floating cards; closing
  // either goes into Focus Mode. Listening and ••• (More) take the right
  // card's place while open, and closing them brings Appearance | Info back.
  const cards = !overlay && !touch;
  const [moreOpen, setMoreOpen] = useState(false);
  // Focus is the default everywhere.
  const [focus, setFocus] = useState(true);
  /** iPhone: the round menu in the corner. */
  const [phoneMenu, setPhoneMenu] = useState(false);
  /** iPhone: Info, a sheet from the bottom. */
  const [infoSheet, setInfoSheet] = useState(false);
  /** Taps counted towards a double tap (iPhones and iPads). */
  const taps = useRef({ n: 0, at: 0 });
  /** Moves made by the reader's own controls (seeking, jumping) don't hide the bars. */
  const quietUntil = useRef(0);
  const tapTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** What the tap and page-turn handlers need to know now, set each render. */
  const now = useRef({ busy: false, busyOther: false, selecting: false, overlay, focus, panels: false, toFocus: false });
  // Focus on a computer is one uninterrupted page: the book scrolls, fading
  // in at one edge and out at the other, whatever paging is chosen otherwise.
  // iPhones and iPads keep pages turning as chosen (embre, 29 December).
  const flowing = focus && !overlay && !isMobile;
  const viewSettings = useMemo<ReaderSettings>(
    () => (flowing ? { ...settings, flow: "scrolled", pageFlow: "scrolled" } : settings),
    [flowing, settings],
  );

  // While a book is open, library upkeep that can wait does (heat, 23 December).
  useEffect(() => readerOpened(), []);

  // Load the book, its highlights and the reading settings, then the file.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const [opened, list, saved] = await Promise.all([
          // Nothing is recorded (or synced) until the book's file has opened.
          api.readerBook(bookId),
          api.getAnnotations(bookId),
          api.getSetting(SETTINGS_KEY).catch(() => null),
        ]);
        if (cancelled) return;
        window.dispatchEvent(new Event(BOOK_OPENED));
        setInfo(opened);
        setAnnotations(list);
        setSettings(parseSettings(saved));
        if (returnLocator) opened.book = { ...opened.book, resumeLocator: returnLocator };
        const { title, authors, coverPath } = opened.book;
        // With copies kept together: the file asked for, the one a mark
        // being opened was made in, or else the one last read.
        const lastIn = (openAt ? list.find((a) => a.locator.cfi === openAt)?.locator : opened.book.resumeLocator)?.format;
        const chosen =
          fileId || (lastIn && lastIn !== opened.book.format)
            ? (await api.bookFiles(bookId).catch(() => [])).find((f) => (fileId ? f.id === fileId : f.format === lastIn) && (!offlineBackup || f.downloaded))
            : undefined;
        if (cancelled) return;
        const primary = { id: bookId, format: opened.book.format };
        let reading = chosen ?? primary;
        const blob = await api.readBookFile(reading.id, offlineBackup).catch((error: unknown) => {
          if (!offlineBackup || reading.id === primary.id) throw error;
          reading = primary;
          return api.readBookFile(primary.id, true);
        });
        if (cancelled) return;
        setFileFormat(reading.format === opened.book.format ? null : reading.format);
        const format = reading.format;
        // The page engine tells formats apart partly by file name.
        // A CBR arrives already made into a zip.
        const opensAs = format === "cbr" ? "cbz" : format;
        const named = new File([blob], `book.${opensAs}`, { type: blob.type });
        const source = await readerSource(named, opensAs, reading.id, { title, author: authors.join(", "), language: opened.language });
        if (!cancelled) {
          setFile(source);
          setOpenedFile(reading);
          // Now it counts as opened: when, and Unread becomes In progress.
          if (!returningFromBackup) void api.openBook(bookId).then(
            (now) => !cancelled && setInfo((i) => (i ? { ...i, book: { ...i.book, status: now.book.status, lastOpenedAt: now.book.lastOpenedAt, wantToRead: now.book.wantToRead } } : i)),
            () => undefined,
          );
        }
        // A PDF imported elsewhere, or whose cover couldn't be drawn then.
        if (format === "pdf" && !coverPath && reading.id === bookId) {
          void drawPdfCover(blob)
            .then(async (cover) => cover && api.fillCover(bookId, new Uint8Array(await cover.arrayBuffer())))
            .catch(() => undefined);
        }
      } catch (e) {
        if (!cancelled) setLoadError(String(e instanceof Error ? e.message : e));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [bookId, fileId, offlineBackup, returningFromBackup, returnLocator]);

  // A place or mark is found by its CFI only in the format it was made in;
  // in another of the book's files it's found by how far through it was.
  const mainFormat = info?.book.format;
  const usable = useCallback(
    (at: ReaderLocator | null | undefined) => !!at?.cfi && (at.format ?? mainFormat) === (fileFormat ?? mainFormat),
    [mainFormat, fileFormat],
  );
  const drawn = useMemo(() => annotations.filter((a) => usable(a.locator)), [annotations, usable]);

  // Positions are saved shortly after the reader stops moving, and on leaving.
  // A place the page reports again without having moved is not written again,
  // and the cloud is asked to sync on leaving only when a new place was written
  // since it last was (battery, 6 December).
  const saver = useMemo(() => createPositionSaver(async (at) => {
    await api.savePosition(bookId, at);
    if (offlineBackup && at.totalProgression != null) onBackupPosition?.(bookId, at.totalProgression);
  }), [bookId, offlineBackup, onBackupPosition]);
  const seeded = useRef(false);
  if (!seeded.current && info && usable(info.book.resumeLocator)) {
    seeded.current = true;
    saver.seed(info.book.resumeLocator);
  }
  const lastReportedLocator = useRef<ReaderLocator | undefined>(undefined);
  const reportPosition = useRef<() => void>(() => undefined);
  /** Starts or stops auto-scroll (Ctrl+Space, or three taps on the page). */
  const toggleAutoScroll = useRef<() => void>(() => undefined);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // iPhone and iPad hold a new place up to 15 minutes before sync sends it;
  // it goes sooner at a new chapter, and once the page has stayed still for
  // two minutes (the phone put down without locking), embre, 6 December;
  // a still page at most once per 15 minutes, embre, 24 December.
  const idleSend = useRef<ReturnType<typeof setTimeout>>(undefined);
  const lastSent = useRef(Date.now());
  const autoScrollingRef = useRef(false);
  /** When the place waiting to be saved first moved; a page that keeps moving is still saved now and then. */
  const pendingSince = useRef(0);
  const sentChapter = useRef<string | undefined>(undefined);
  if (sentChapter.current === undefined && info) sentChapter.current = info.book.resumeLocator?.chapter;
  const flush = useCallback(async (strict = false) => {
    clearTimeout(timer.current);
    const chapter = saver.pendingChapter();
    const saved = await saver.flush(strict);
    if (saved && isIOS) {
      clearTimeout(idleSend.current);
      const send = (why: string) => {
        if (!saver.takeUnsent()) return;
        lastSent.current = Date.now();
        void api.syncSoon(why).catch(() => undefined);
      };
      if (chapter !== undefined && chapter !== sentChapter.current) {
        sentChapter.current = chapter;
        send("new chapter");
      } else if (autoScrollingRef.current && Date.now() - lastSent.current >= AUTO_SCROLL_SEND_MS) {
        // Auto-scroll never leaves the page still, so it sends every five minutes instead.
        send("auto-scroll");
      } else {
        // Still for two minutes, and nothing sent for 15: chapters, locking and closing still send at once.
        idleSend.current = setTimeout(() => send("still page"), Math.max(IDLE_SEND_MS, lastSent.current + STILL_SEND_GAP_MS - Date.now()));
      }
    }
    return saved;
  }, [saver]);
  useEffect(() => () => clearTimeout(idleSend.current), [saver]);
  useEffect(() => {
    const unregister = onBeforeQuit(() => {
      reportPosition.current();
      return flush();
    });
    // Saved here at once; sent on only when there's a new place to send.
    const flushAndSend = () => void flush().then(() => (saver.takeUnsent() ? api.syncSoon("leaving the book") : undefined)).catch(() => undefined);
    // Leaving TBV (another app, the Home Screen, a locked phone) saves the
    // place at once and sends it, rather than waiting for the next sync.
    const hidden = () => {
      if (document.visibilityState !== "hidden") return;
      reportPosition.current();
      flushAndSend();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      unregister();
      document.removeEventListener("visibilitychange", hidden);
      flushAndSend();
    };
  }, [flush, saver]);

  const theme = resolveTheme(settings.theme, prefersDark);
  const colors = PAGE_COLORS[theme];
  useReaderStatusBar(colors.background);
  // Match reader theme: the window and the reader's controls take the page's colours while the book is open.
  const matchTheme = settings.matchReaderTheme && !compact && (!overlay || touch);
  useLayoutEffect(() => {
    if (!matchTheme) return;
    // Light or dark follows the page, so the app's theme (and Adaptive's
    // cover colour) gives the accents for it; the page gives the base colours.
    setReaderLook({ dark: isDarkPage(colors), vars: matchedReaderColors(colors) });
    return () => setReaderLook(null);
  }, [matchTheme, colors, setReaderLook]);

  // Set below; the page engine reports zooming before that's defined.
  const changeSettingsRef = useRef<(change: Partial<ReaderSettings>) => void>(() => {});
  // Time read counts while the book is open on screen and being read.
  useEffect(() => recordReading(), []);

  // This book's reading direction, when chosen; otherwise the book's own.
  const [direction, setDirectionChoice] = useState<ReadingDirection | null>(() => savedDirection(bookId));
  const [picture, setPicture] = useState<{ src: string; alt: string } | null>(null);
  // Whole-book Translate: highlights step aside while a translation is shown.
  const [translationShown, setTranslationShown] = useState(false);
  const translatedRef = useRef<(index: number) => string[] | null>(() => null);
  const translated = useCallback((index: number) => translatedRef.current(index), []);
  const acrossRef = useRef(false);
  const across = useCallback(() => acrossRef.current, []);
  const [endRequest, setEndRequest] = useState<string | null>(null);
  // iPhones and iPads: a double tap goes in and out of Focus Mode, and a
  // single tap does nothing, so a swipe taken for a tap never changes it
  // (embre, 29 December). A third tap starts auto-scroll instead.
  const countTap = (p: { src: string; alt: string } | null) => {
    const at = performance.now();
    const t = taps.current;
    t.n = at - t.at <= DOUBLE_TAP_GAP_MS ? t.n + 1 : 1;
    t.at = at;
    if (t.n === 1 && p) tapTimer.current = setTimeout(() => setPicture(p), TAP_WAIT_MS);
    if (t.n !== 2) return;
    tapTimer.current = setTimeout(() => {
      taps.current.n = 0;
      // The phone may have picked out the word under a double tap: that isn't a selection.
      if (now.current.selecting) {
        engineRef.current.deselect();
        setSelection(null);
      }
      if (now.current.busyOther) return;
      setPhoneMenu(false);
      setFocus((f) => !f);
    }, TAP_WAIT_MS);
  };
  const engine = useReaderEngine({
    direction,
    translated,
    across,
    host,
    file,
    startCfi: usable(info?.book.resumeLocator) ? info!.book.resumeLocator!.cfi! : null,
    settings: viewSettings,
    colors,
    annotations: translationShown ? NO_ANNOTATIONS : drawn,
    events: {
      onPastEnd: () => setEndRequest(bookId),
      // With a keyboard (a computer, or an iPad with one), Ctrl+Space starts and stops
      // auto-scroll and three taps do nothing (embre, 28 November); phones keep the taps.
      onTripleTap: () => {
        clearTimeout(tapTimer.current);
        if (!keysRef.current) toggleAutoScroll.current();
      },
      // One tap or click goes in or out of focus (on a phone, hides or shows
      // the bars), waiting a moment in case it's three.
      // On a computer the click that brings TBV back from another app landed
      // here too, so a click on the page no longer does it there; F, Esc and
      // the focus button do (embre, 12 December). A narrow pane, whose bars
      // slide away, keeps it.
      onTap: () => {
        clearTimeout(tapTimer.current);
        if (isComputer() && !overlayRef.current) return;
        if (touchRef.current) return countTap(null);
        tapTimer.current = setTimeout(() => {
          if (now.current.busy) return;
          setFocus((f) => !f);
        }, TAP_WAIT_MS);
      },
      // A picture in the text: shown closer, and focus mode stays as it was.
      // iPhones and iPads wait a moment, in case it's the first of a double tap.
      onPicture: (p) => {
        clearTimeout(tapTimer.current);
        if (touchRef.current) return countTap(p);
        setPicture(p);
      },
      onRelocate: (r) => {
        noteReading();
        // On iPhones and iPads, reading on (scrolling, or swiping to the next
        // page) goes into focus mode, unless turned off in Aa; a tap leaves it.
        const n = now.current;
        if (n.toFocus && !n.focus && !n.panels && !n.busy && performance.now() > quietUntil.current) setFocus(true);
        const page = pageOf(r.location);
        const locator: ReaderLocator = {
          cfi: r.cfi,
          totalProgression: r.fraction,
          pageIndex: page ? page.page - 1 : undefined,
          chapter: r.tocItem?.label?.trim() || undefined,
          format: fileFormat ?? undefined,
        };
        lastReportedLocator.current = locator;
        const moved = saver.note(locator);
        if (!moved || leaving.current) return;
        clearTimeout(timer.current);
        // Saved once it stops moving; while it keeps moving (auto-scroll,
        // a voice reading on), at least every half a minute.
        const stamp = Date.now();
        if (!pendingSince.current) pendingSince.current = stamp;
        if (isIOS && stamp - pendingSince.current >= SAVE_AT_MOST_MS) {
          pendingSince.current = 0;
          void flush();
        } else {
          timer.current = setTimeout(() => {
            pendingSince.current = 0;
            void flush();
          }, SAVE_DELAY_MS);
        }
      },
      onSelect: (s) => {
        setSelection(s);
        if (s) setActive(null);
      },
      onAnnotationClick: (cfi, rect) => {
        const a = annotations.find((x) => x.locator.cfi === cfi);
        if (a) {
          setSelection(null);
          setActive({ a, rect });
        }
      },
      onKey: (e) => onKeyRef.current(e, true),
      onKeyUp: (e) => keyScrollRef.current(e),
      onZoom: (pageZoom) => changeSettingsRef.current({ pageZoom }),
    },
  });

  const bookLang = info?.language ?? null;
  const engineRef = useRef(engine);
  engineRef.current = engine;
  const translation = useBookTranslation({ bookId, fileId: openedFile?.id ?? null, bookLang, engineRef, ready: engine.ready && !engine.fixed });
  translatedRef.current = translation.translated;
  acrossRef.current = translation.showing && writesAcross(translation.into);
  useEffect(() => setTranslationShown(translation.showing), [translation.showing]);
  const [translateOpen, setTranslateOpen] = useState(false);
  const canTranslate = settings.wholeBookTranslate && !engine.fixed && !!api.translatedSections && translation.sides.length > 1;
  // Translated overlays are produced live inside WebKit; don't silently read
  // the original book's off-screen text when a translated page is open.
  const nativeNarration = isIOS && !translation.showing;
  const browserReadAloud = useReadAloud({
    getView: engine.getView,
    ready: engine.ready && !nativeNarration,
    enabled: !nativeNarration,
    lang: bookLang,
    voices: settings.voices,
    rate: settings.rate,
    dark: theme === "dark" || theme === "vesper",
    glide: settings.followVoice && !engine.fixed && viewSettings.flow === "scrolled",
  });
  const nativeReadAloud = useNativeReadAloud({
    enabled: nativeNarration,
    bookKey: `${bookId}/${openedFile?.id ?? ""}`,
    getView: engine.getView,
    ready: engine.ready,
    lang: bookLang,
    voices: settings.voices,
    rate: settings.rate,
    dark: theme === "dark" || theme === "vesper",
    timer: listenTimer,
    recover: !openAt,
  });
  const readAloud = nativeNarration ? nativeReadAloud : browserReadAloud;
  const readAlong = useReadAlong({
    getView: engine.getView,
    ready: engine.ready,
    bookId,
    dark: theme === "dark" || theme === "vesper",
    manual: !!info && isDocument(info.book.format),
    format: info?.book.format,
    onStart: nativeNarration ? nativeReadAloud.yieldAudio : readAloud.stop,
  });

  const listenMode: ListenMode = listenChoice ?? (readAlong.audiobookId ? "immersion" : "narration");
  // Reading aloud stops the audiobook, as starting the audiobook stops reading aloud.
  const narrate = useMemo(
    () => ({
      ...readAloud,
      play: () => {
        if (readAlong.playing) readAlong.playPause();
        readAloud.play();
      },
      toggle: () => {
        if (readAloud.status !== "playing" && readAlong.playing) readAlong.playPause();
        readAloud.toggle();
      },
    }),
    [readAloud, readAlong],
  );

  const r = engine.relocation;
  const position = pageOf(r?.location);
  // Two columns side by side: where each one's foot is, and its page.
  const [columnPages, setColumnPages] = useState<ColumnPage[]>([]);
  const measureColumns = useCallback(() => {
    const feet = (engine.getView()?.renderer as { feet?: HTMLElement[] | null } | undefined)?.feet;
    const root = readerRoot.current;
    const loc = engine.relocation?.location as { current: number; next?: number; total: number } | undefined;
    const next: ColumnPage[] = [];
    if (root && feet && feet.length >= 2 && loc && loc.total > 0) {
      const box = root.getBoundingClientRect();
      const rects = feet.map((f) => f.getBoundingClientRect()).filter((b) => b.width > 0);
      // Reading order runs right to left in a right-to-left book.
      const ordered = [...rects].sort((a, b) => (engine.direction === "rtl" ? b.left - a.left : a.left - b.left));
      const span = Math.max(0, (loc.next ?? loc.current) - loc.current);
      // Where the words on screen are: a column with none of them (the last
      // page of a chapter that ends on the left) gets no page number.
      const range = engine.relocation?.range;
      const frame = range?.startContainer?.ownerDocument?.defaultView?.frameElement?.getBoundingClientRect();
      const found = range && frame
        ? [...range.getClientRects()].filter((w) => w.width > 0).map((w) => frame.left + w.left + w.width / 2)
        : [];
      // No boxes at all (a page that is one picture gives a collapsed range):
      // unknown, so every column keeps its number.
      const words = found.length ? found : null;
      ordered.forEach((b, i) => {
        const empty = !!words && !words.some((x) => x >= b.left - 40 && x <= b.right + 40);
        next.push({
          page: Math.min(loc.total, loc.current + 1 + Math.ceil((i * span) / ordered.length)),
          x: b.left + b.width / 2 - box.left,
          y: b.top + b.height / 2 - box.top,
          ...(empty ? { empty } : {}),
        });
      });
    }
    setColumnPages((was) => (JSON.stringify(was) === JSON.stringify(next.length >= 2 ? next : []) ? was : next.length >= 2 ? next : []));
  }, [engine]);
  useLayoutEffect(() => {
    // After the page has laid itself out for the change.
    const frame = requestAnimationFrame(measureColumns);
    return () => cancelAnimationFrame(frame);
  }, [measureColumns, engine.relocation, engine.ready, focus, panels.left, panels.right, viewSettings]);
  useEffect(() => {
    const root = readerRoot.current;
    if (!root || typeof ResizeObserver === "undefined") return;
    let frame = 0;
    const observer = new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(measureColumns);
    });
    observer.observe(root);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, [measureColumns]);
  const totalPages = position?.total ?? 0;
  const here = useCallback(
    (cfi: string): ReaderLocator => ({
      cfi,
      totalProgression: r?.fraction,
      pageIndex: position ? position.page - 1 : undefined,
      chapter: r?.tocItem?.label?.trim() || undefined,
      format: fileFormat ?? undefined,
    }),
    [r, position, fileFormat],
  );

  const entries = useMemo(
    () => contentsEntries(engine.toc as TocItem[], engine.sectionOf, engine.sectionStarts, totalPages),
    [engine.toc, engine.sectionOf, engine.sectionStarts, totalPages],
  );
  const current = currentEntry(entries, r?.tocItem?.href);

  // An omnibus (covers.rs): where each book inside starts, found from the
  // contents, and the books ticked off as reading goes on into the next one,
  // so its cover follows the book being read.
  const isOmnibus = !!info?.book.seriesPlaces?.some((p) => p.number != null && p.end != null);
  const [omnibusParts, setOmnibusParts] = useState<OmnibusPart[]>([]);
  useEffect(() => {
    if (!isOmnibus || !engine.ready || !engine.sectionStarts.length) return;
    let cancelled = false;
    // Only where a file of the book begins is a place known exactly. A heading
    // partway into a file is left out, so a book starting there is never
    // given the file's start (which would tick the book before it too soon).
    const seen = new Set<number>();
    const contents = entries.flatMap((e) => {
      const index = engine.sectionOf(e.href);
      if (index === null || seen.has(index) || engine.sectionStarts[index] == null) return [];
      seen.add(index);
      return [{ label: e.label, fraction: engine.sectionStarts[index] }];
    });
    api.omnibusContents(bookId, contents).then(
      (parts) => !cancelled && setOmnibusParts(parts),
      () => undefined,
    );
    return () => {
      cancelled = true;
    };
    // Once the book's contents are known; not again at every page.
  }, [isOmnibus, engine.ready, engine.sectionStarts, bookId]);
  const omnibusFraction = r?.fraction;
  const reachedOnce = useRef(false);
  useEffect(() => {
    if (!omnibusParts.length || omnibusFraction == null) return;
    const due = omnibusParts.some((p, i) => !p.done && omnibusParts[i + 1]?.start != null && omnibusFraction + 1e-4 >= omnibusParts[i + 1].start!);
    // The first time too, so the cover turns to the book being read as soon as reading starts.
    if (!due && reachedOnce.current) return;
    reachedOnce.current = true;
    api.omnibusReached(bookId, omnibusFraction).then(
      (ticked) =>
        ticked &&
        setOmnibusParts((parts) => parts.map((p, i) => (parts[i + 1]?.start != null && omnibusFraction + 1e-4 >= parts[i + 1].start! ? { ...p, done: true } : p))),
      () => undefined,
    );
  }, [omnibusParts, omnibusFraction, bookId]);
  /** The book inside the omnibus at the reader's place, or "" for any other book. */
  const partHere = omnibusFraction == null ? "" : ([...omnibusParts].reverse().find((p) => p.start != null && omnibusFraction + 1e-4 >= p.start)?.part ?? "");
  const pageAsCover = async () => {
    const doc = engine.getView()?.renderer.getContents()[0]?.doc;
    const canvas = doc?.querySelector("canvas");
    const img = doc?.querySelector("img");
    if (canvas) {
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.92));
      if (blob) return keepAsCover(URL.createObjectURL(blob));
    }
    if (img?.src) return keepAsCover(img.src);
    toast("This page has no picture to use as a cover.");
  };
  const keepAsCover = (src: string) =>
    fetch(src)
      .then((res) => res.arrayBuffer())
      .then((bytes) => api.addBookCoverPicture(bookId, partHere, "From the book", new Uint8Array(bytes)))
      .then(
        () => toast(partHere ? `Added to book ${partHere}'s covers, and showing.` : "Added to this book's covers, and showing."),
        (e: unknown) => toast(`Couldn't use it as a cover: ${String(e)}`),
      );

  // Narration's estimated place: the chapter's pages, at about a page a minute.
  const narration = useMemo<NarrationPlace>(() => {
    const at = current ? entries.indexOf(current) : -1;
    const start = current?.page ?? 1;
    const next = entries.slice(at + 1).find((e) => e.page !== null && e.page > start);
    const end = Math.max(start + 1, next?.page ?? totalPages + 1);
    const page = Math.min(end - 1, Math.max(start, position?.page ?? start));
    return {
      chapters: entries.map((e) => ({ label: "\u00a0\u00a0".repeat(e.depth) + e.label, href: e.href, page: e.page })),
      current: Math.max(0, at),
      elapsedMs: (page - start) * MS_PER_PAGE,
      totalMs: (end - start) * MS_PER_PAGE,
      seek: (f) => {
        if (!totalPages) return;
        quietUntil.current = performance.now() + QUIET_MS;
        const move = () => engine.goToFraction(Math.min(1, (start - 1 + f * (end - start)) / totalPages));
        if (nativeNarration) nativeReadAloud.moveReader(move);
        else void move();
      },
      goChapter: (href) => {
        quietUntil.current = performance.now() + QUIET_MS;
        if (nativeNarration) nativeReadAloud.moveReader(() => engine.goTo(href));
        else void engine.goTo(href);
      },
    };
  }, [entries, current, position?.page, totalPages, engine, nativeNarration, nativeReadAloud.moveReader]);

  // Jumps remember where you were, for "Return to previous location".
  const remember = useCallback(() => {
    if (r?.cfi) setJumps((j) => pushJump(j, { cfi: r.cfi, page: position?.page ?? null }));
  }, [r, position]);
  const jumpTo = useCallback(
    (target: string) => {
      quietUntil.current = performance.now() + QUIET_MS;
      remember();
      setSelection(null);
      setActive(null);
      void engine.goTo(target);
    },
    [remember, engine],
  );
  // Opening at a highlight still remembers where you were reading, so
  // "Return to previous location" takes you back there.
  const openedAt = useRef(false);
  useEffect(() => {
    if (!openAt || openedAt.current || !engine.ready || !r?.cfi) return;
    openedAt.current = true;
    // A chapter of the Bible, from Browse › Bible.
    const chapter = parseBibleTarget(openAt);
    if (chapter) {
      const view = engine.getView();
      remember();
      if (view)
        void openChapter(view, engine.toc as TocItem[], chapter.book, chapter.chapter).then(
          (found) => !found && toast(`${chapter.book.name} ${chapter.chapter} couldn't be found in this copy, so it opened where you were.`),
          () => undefined,
        );
      return;
    }
    const mark = annotations.find((a) => a.locator.cfi === openAt);
    if (mark && !usable(mark.locator)) handlers.onGo(mark);
    else jumpTo(openAt);
  }, [openAt, engine.ready, r, jumpTo]);

  // A place from another of the book's files (an EPUB's in this PDF, say)
  // opens by how far through it was.
  const startedFar = useRef(false);
  useEffect(() => {
    const at = info?.book.resumeLocator;
    if (startedFar.current || !engine.ready || openAt || !at || usable(at) || !at.totalProgression) return;
    startedFar.current = true;
    void engine.goToFraction(at.totalProgression);
  }, [engine, info, openAt, usable]);

  const goBack = () => {
    const last = jumps.at(-1);
    if (!last) return;
    setJumps((j) => j.slice(0, -1));
    quietUntil.current = performance.now() + QUIET_MS;
    void engine.goTo(last.cfi);
  };

  /** One page on or back in reading order (Page Down, Page Up, Space). */
  const turn = useCallback(
    (forward: boolean) => {
      setSelection(null);
      setActive(null);
      void (forward ? engine.next() : engine.prev());
    },
    [engine],
  );
  /** One page to the left or right on screen (arrow keys and buttons): back or on by the reading direction. */
  const turnSide = useCallback(
    (side: "left" | "right") => {
      setSelection(null);
      setActive(null);
      void (side === "left" ? engine.left() : engine.right());
    },
    [engine],
  );
  /** A chapter to the left or right on screen (arrow keys while scrolling): back or on by the reading direction. */
  const chapterSide = (side: "left" | "right") => {
    const forward = (side === "right") !== (engine.direction === "rtl");
    const at = current ? entries.indexOf(current) : -1;
    const target = forward ? entries.slice(at + 1).find((e) => e.href !== current?.href) : at > 0 ? entries[at - 1] : undefined;
    if (!target) return;
    jumpTo(target.href);
  };
  const directionControl = {
    value: engine.direction,
    own: engine.ownDirection,
    onChange: (d: ReadingDirection) => {
      const choice = d === engine.ownDirection ? null : d;
      saveDirection(bookId, choice);
      setDirectionChoice(choice);
    },
  };

  const pagePanels = (change: Partial<typeof panels>) =>
    setPanels((p) => {
      if (narrow) {
        const next = { ...p, ...change };
        return { left: change.right ? false : next.left, right: change.left ? false : next.right };
      }
      // A computer opens and closes each panel on its own.
      const next = { ...p, ...change };
      try {
        localStorage.setItem(PANELS_KEY, JSON.stringify(next));
      } catch {
        /* not remembered */
      }
      return next;
    });

  const changeSettings = (change: Partial<ReaderSettings>) =>
    setSettings((s) => {
      const next = { ...s, ...change };
      void api.setSetting(SETTINGS_KEY, JSON.stringify(next)).catch(() => undefined);
      return next;
    });
  changeSettingsRef.current = changeSettings;

  // Highlights, notes and bookmarks.
  const store = async (work: Promise<Annotation>) => {
    try {
      const saved = await work;
      setAnnotations((list) => [...list.filter((a) => a.id !== saved.id), saved]);
      return saved;
    } catch (e) {
      toast(`That wasn't saved: ${String(e)}`);
      return null;
    }
  };
  const highlight = async (s: TextSelection, color: HighlightColor, note?: string) => {
    setLastColor(color);
    setSelection(null);
    engine.deselect();
    await store(api.saveAnnotation({ bookId: info!.book.id, kind: "highlight", excerpt: s.text, color, note, locator: here(s.cfi) }));
  };
  const update = (a: Annotation, change: Partial<Pick<Annotation, "color" | "note">>) =>
    store(
      api.saveAnnotation({
        id: a.id,
        bookId: a.bookId,
        kind: a.kind,
        excerpt: a.excerpt,
        color: change.color !== undefined ? change.color : a.color,
        note: change.note !== undefined ? change.note : a.note,
        locator: a.locator,
      }),
    );
  const remove = async (a: Annotation) => {
    try {
      await api.deleteAnnotation(a.id);
      setAnnotations((list) => list.filter((x) => x.id !== a.id));
      setActive(null);
    } catch (e) {
      toast(`That wasn't deleted: ${String(e)}`);
    }
  };
  const copy = (text: string) =>
    void navigator.clipboard?.writeText(text).then(
      () => toast("Copied."),
      () => toast("Copying isn't available here."),
    );

  // Define, Search and Translate, for selected words or a highlight's words.
  const spotOf = (rect: DOMRect) => {
    // In the second pane of a split, the pane's own place in TBV's window is added.
    const pane = window.frameElement?.getBoundingClientRect();
    return { x: rect.left + (pane?.left ?? 0), y: rect.top + (pane?.top ?? 0), width: rect.width, height: rect.height };
  };
  const define = (text: string, rect: DOMRect) => {
    setSelection(null);
    setActive(null);
    api.lookUpWord(text, spotOf(rect)).then(
      (found) => !found.shown && setDefining({ text: text.trim(), rect, definitions: found.definitions }),
      (e: unknown) => toast(`The dictionary couldn't be opened: ${String(e)}`),
    );
  };
  const searchWeb = (text: string) => {
    const url = addressFor(text.trim().replace(/\s+/g, " "), readBrowserPrefs().search);
    if (!url || !shell.onOpenWeb) return;
    setDefining(null);
    shell.onOpenWeb(url);
  };
  const translate = (text: string, rect: DOMRect) => {
    setSelection(null);
    setActive(null);
    const words = text.trim().replace(/\s+/g, " ");
    const inDiscover = () => (canTranslateInReader() ? setTranslating(words) : shell.onOpenWeb?.(googleTranslate(words)));
    api.translateText(words, spotOf(rect)).then((shown) => !shown && inDiscover(), inDiscover);
  };
  const lookUps = (text: string, rect: DOMRect) => ({
    onDefine: () => define(text, rect),
    onSearch: shell.onOpenWeb ? () => searchWeb(text) : undefined,
    onTranslate: shell.onOpenWeb || isApple || canTranslateInReader() ? () => translate(text, rect) : undefined,
  });

  const handlers: AnnotationHandlers = {
    onGo: (a) => {
      if (usable(a.locator)) return jumpTo(a.locator.cfi!);
      // Marked in another of the book's files: found by how far through it is.
      if (a.locator.totalProgression != null) {
        remember();
        void engine.goToFraction(a.locator.totalProgression);
      }
    },
    onEditNote: (a) => setNoteEdit({ a }),
    onRecolor: (a, color) => void update(a, { color }),
    onDelete: (a) => void remove(a),
    onCopy: (a) => copy(a.excerpt),
  };

  const bookmarkHere = annotations.find((a) => isBookmark(a) && position && a.locator.pageIndex === position.page - 1);
  const toggleBookmark = useCallback(() => {
    if (!info || !r?.cfi) return;
    if (bookmarkHere) {
      void remove(bookmarkHere);
      return;
    }
    const words = r.range ? pageWords(r.range) : "";
    void store(
      api.saveAnnotation({
        bookId: info.book.id,
        kind: "bookmark",
        excerpt: words.length > 90 ? `${words.slice(0, 90).trimEnd()}…` : words,
        locator: here(r.cfi),
      }),
    );
  }, [info, r, bookmarkHere, here]);

  const toggleFullscreen = useCallback(() => {
    const next = !fullscreen;
    setFullscreen(next);
    void setWindowFullscreen(next).catch(() => setFullscreen(!next));
  }, [fullscreen]);

  // A book marked read or dropped while open offers to remove its download
  // once you leave it, not while you're still reading.
  const [endDismissed, setEndDismissed] = useState(false);
  /** The end panel stays up after "Mark as read" to ask about the download. */
  const [endOpen, setEndOpen] = useState(false);
  const finishedOnLeave = useRef<{ book: ReaderBook["book"]; status: ReadStatus } | null>(null);
  const requestLeave = useCallback((enter: () => void) => {
    if (leaving.current) return;
    leaving.current = true;
    setExitSaving(true);
    reportPosition.current();
    const finished = finishedOnLeave.current;
    void (async () => {
      try {
        await prepareReaderExit(() => flush(true), fullscreen ? () => setWindowFullscreen(false) : undefined);
        if (!exitAlive.current) return;
        enter();
        if (finished) offerFinishedDownloadRemoval(finished.book, finished.status);
      } catch {
        if (exitAlive.current) {
          leaving.current = false;
          setExitSaving(false);
          toast("Couldn't save your reading place. Try leaving again.");
        }
      }
    })();
  }, [flush, fullscreen, toast]);
  const leave = useCallback(() => requestLeave(() => onClose(mainFormat)), [requestLeave, onClose, mainFormat]);
  useLayoutEffect(() => {
    if (!exitRequest) return;
    exitRequest.current = requestLeave;
    return () => {
      if (exitRequest.current === requestLeave) exitRequest.current = null;
    };
  }, [exitRequest, requestLeave]);

  const backupInFlight = useRef(false);
  const backupAlive = useRef(false);
  const [mobileBackup, setMobileBackup] = useState(false);
  const [backupSaving, setBackupSaving] = useState(false);
  const backupMasked = backupSaving || ((!!offlineBackup || !!returningFromBackup) && !engine.ready && !engine.error && !loadError);
  useEffect(() => {
    backupAlive.current = true;
    if (isMobile && onSwitchToBackup) {
      void api.backupBook?.().then((id) => {
        if (backupAlive.current) setMobileBackup(!!id && id !== bookId);
      }, () => undefined);
    }
    return () => { backupAlive.current = false; };
  }, [bookId, onSwitchToBackup]);
  useEffect(() => {
    if (!isMobile && (offlineBackup || returningFromBackup) && engine.ready && !backupMasked) {
      readerRoot.current?.focus({ preventScroll: true });
    }
  }, [offlineBackup, returningFromBackup, engine.ready, backupMasked]);
  const openBackup = (allowReturn = false) => {
    if (!api.backupBook || !onSwitchToBackup || backupInFlight.current || !engine.ready) return;
    backupInFlight.current = true;
    void (async () => {
      try {
        const returning = allowReturn && canReturnFromBackup;
        const backup = returning ? null : await api.backupBook!();
        if (!backupAlive.current || (!returning && (!backup || backup === bookId))) return;
        setBackupSaving(true);
        const replacement = backup ? (await api.readerBook(backup)).book : null;
        if (!backupAlive.current) return;
        readAloud.stop();
        readAlong.leaveBook?.();
        reportPosition.current();
        const location = lastReportedLocator.current ?? info?.book.resumeLocator ?? undefined;
        await flush(true);
        if (backupAlive.current) onSwitchToBackup(bookId, replacement, openedFile?.id, location);
      } catch {
        // If saving fails, restore the original view without naming it.
        if (backupAlive.current) {
          setBackupSaving(false);
          if (!isMobile) requestAnimationFrame(() => readerRoot.current?.focus({ preventScroll: true }));
        }
      } finally {
        backupInFlight.current = false;
      }
    })();
  };

  const [autoScrolling, setAutoScrolling] = useState(false);
  autoScrollingRef.current = autoScrolling;
  const scrolling = engine.fixed ? viewSettings.pageFlow !== "paginated" : viewSettings.flow === "scrolled";
  // The edge fade: on computers in focus mode; on phones while the bars are away and the book scrolls
  // (turned pages would lose their first and last lines to it).
  const fading = settings.fadeStrength > 0 && (flowing || (overlay && focus && scrolling));
  const { scrollByPixels } = engine;
  reportPosition.current = () => engine.getView()?.renderer.reportPosition?.();
  toggleAutoScroll.current = () => {
    if (!engine.ready) return;
    if (!autoScrolling && !scrolling) changeSettings(engine.fixed ? { pageFlow: "scrolled" } : { flow: "scrolled" });
    setAutoScrolling(!autoScrolling);
    if (autoScrolling) {
      reportPosition.current();
      void flush();
    }
  };
  // While a voice is being followed (a paired audiobook or Read aloud), the
  // voice moves the page; auto-scroll waits and carries on when it stops.
  const voiceLeads = (readAlong.following && readAlong.playing) || readAloud.status === "playing";
  useEffect(() => {
    if (!autoScrolling || backupMasked || !scrolling || !engine.ready || expandedContent || noteEdit || voiceLeads) return;
    let frame = 0;
    let previous = performance.now();
    let remainder = 0;
    const tick = (now: number) => {
      if (!document.hidden && !leaving.current) {
        remainder += Math.min(50, Math.max(0, now - previous)) * settings.autoScrollSpeed * 0.004;
        const pixels = Math.floor(remainder);
        if (pixels) scrollByPixels(pixels);
        remainder -= pixels;
      }
      previous = now;
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [autoScrolling, backupMasked, scrolling, engine.ready, scrollByPixels, expandedContent, noteEdit, settings.autoScrollSpeed, voiceLeads]);
  const keyboardScroll = useKeyboardScroll(scrollByPixels, settings.keyboardScrollSpeed, engine.ready && scrolling && !expandedContent && !noteEdit);
  const keyScrollRef = useRef(keyboardScroll.release);
  keyScrollRef.current = keyboardScroll.release;

  // Keyboard: the window's keys, plus keys pressed inside the book's pages.
  const onKeyRef = useRef<(e: KeyboardEvent, fromBook?: boolean) => void>(() => {});
  onKeyRef.current = (e, fromBook = false) => {
    if (e.defaultPrevented || backupMasked || leaving.current) return;
    if (!isMobile && onSwitchToBackup && api.backupBook && isBackupShortcut(e)) {
      if (!ownsBackupKey(readerRoot.current, e.target, fromBook)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) openBackup(true);
      return;
    }
    if (noteEdit || expandedContent || e.defaultPrevented) return;
    const backKey = navigationDirection(e) === "back";
    if (isTyping(e.target) && e.key !== "Escape" && !backKey) return;
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && (e.code === "Space" || key === " ") && !e.altKey && !e.shiftKey) {
      if (!e.repeat) toggleAutoScroll.current();
    } else if (ctrl && engine.fixed && (key === "=" || key === "+" || key === "-" || key === "0")) {
      // Zoom for PDFs and comics, in place of the window's own zoom.
      changeSettings({ pageZoom: key === "0" ? "fit-page" : zoomStep(engine.scale, key === "-" ? -1 : 1) });
    } else if (ctrl && (key === "l" || key === "f")) {
      setFocus(false);
      setPhoneSearch(true);
      setTimeout(() => searchInput.current?.focus(), 0);
    } else if (ctrl && key === "b") toggleBookmark();
    else if (e.key === "F11") toggleFullscreen();
    else if (e.key === "Escape") {
      if (selection || active) {
        setSelection(null);
        setActive(null);
        engine.deselect();
      } else if (fullscreen) toggleFullscreen();
      else if (moreOpen) setMoreOpen(false);
      else if (focus) setFocus(false);
      else return;
    } else if (backKey) {
      // Back: to where a link jumped from, else out of the book.
      if (jumps.length) goBack();
      else leave();
    } else if (ctrl || e.altKey) return;
    else if (key === "f") setFocus((f) => !f);
    else if (key === "r") {
      if (readAloud.unavailable) toast(readAloud.unavailable);
      else narrate.toggle();
    }
    // Scrolling a flowing book: the arrows move a chapter, remembered so "Return to previous
    // location" can undo a slip (embre, 27 November).
    else if ((e.key === "ArrowLeft" || e.key === "ArrowRight") && !engine.fixed && viewSettings.flow === "scrolled") chapterSide(e.key === "ArrowLeft" ? "left" : "right");
    else if (e.key === "ArrowLeft") turnSide("left");
    else if (e.key === "ArrowRight") turnSide("right");
    else if (!e.shiftKey && (engine.fixed || viewSettings.flow === "scrolled") && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const direction = e.key === "ArrowUp" ? -1 : 1;
      if (engine.fixed && !scrolling) engine.scrollStep(direction);
      else keyboardScroll.press(direction, e.repeat);
    }
    // In scroll mode these move the long page on by a screen.
    else if (e.key === "PageUp" || (e.key === " " && e.shiftKey)) turn(false);
    else if (e.key === "PageDown" || e.key === " ") turn(true);
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    const on = (e: KeyboardEvent) => onKeyRef.current(e);
    window.addEventListener("keydown", on);
    const up = (e: KeyboardEvent) => keyScrollRef.current(e);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", on);
      window.removeEventListener("keyup", up);
    };
  }, []);

  if (loadError) {
    return (
      <div className={`reader reader-message${backupMasked ? " is-backup-masked" : ""}`} ref={readerRoot} inert={backupMasked || exitSaving} aria-hidden={backupMasked || undefined} style={backupMasked ? { visibility: "hidden" } : undefined}>
        {backupMasked && <div className="reader-backup-veil" aria-hidden="true" />}
        <ReaderTopBarFallback onHome={leave} />
        <div className="reader-message-body">
          <Icon name="warning" size={28} />
          {/* A copy locked by Adobe says so (embre, 30 November). */}
          <h1>{loadError.startsWith(ADOBE_LOCKED) ? "Locked by Adobe" : "This book couldn't be opened"}</h1>
          <p>{loadError.startsWith(ADOBE_LOCKED) ? loadError.slice(ADOBE_LOCKED.length + 1).trim().replace(/^./, (c) => c.toUpperCase()) : loadError}</p>
          <button type="button" className="btn btn-primary" onClick={leave}>
            Close reader
          </button>
          {fileCheck ? (
            <>
              <pre className="reader-file-check">{fileCheck}</pre>
              <button
                type="button"
                className="btn"
                onClick={() => void navigator.clipboard?.writeText(fileCheck).then(() => toast("Copied"), () => toast("Couldn't copy"))}
              >
                Copy what was found
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn"
              disabled={checkingFile}
              onClick={() => {
                setCheckingFile(true);
                api.checkBookFile(bookId).then(setFileCheck, (e: unknown) => setFileCheck(String(e))).finally(() => setCheckingFile(false));
              }}
            >
              {checkingFile ? "Checking… (up to a minute)" : "Check this book's file"}
            </button>
          )}
        </div>
      </div>
    );
  }

  // Keeps the menu in step with the book's status after a change.
  const markStatus = (status: ReadStatus, done: string) =>
    info &&
    api.setBookStatus(info.book.id, status).then(
      () => {
        setInfo((i) => (i ? { ...i, book: { ...i.book, status } } : i));
        const finished = status !== info.book.status && (status === "read" || status === "dropped");
        const notify = () => toast(done, finished ? {
          label: "Undo",
          run: () => void api.setBookStatus(info.book.id, info.book.status).then(() => {
            finishedOnLeave.current = null;
            setInfo((i) => (i ? { ...i, book: { ...i.book, status: info.book.status } } : i));
          }, (error: unknown) => toast(String(error))),
        } : undefined);
        const before = finishedOnLeave.current?.book ?? info.book;
        finishedOnLeave.current = status === "read" || status === "dropped" ? { book: before, status } : null;
        notify();
      },
      (e: unknown) => toast(String(e)),
    );

  // Computers and sideways iPads: a side panel's tab from •••; choosing the tab that's showing closes its panel.
  const panelTab = (side: "left" | "right", tab: LeftTab | WideRightTab) => {
    const showing = !focus && panels[side] && wideTabs[side] === tab;
    if (showing) return pagePanels({ [side]: false });
    setFocus(false);
    setWideTabs({ [side]: tab });
    if (tab === "contents") setContentsRequest((n) => n + 1);
    pagePanels({ [side]: true });
  };
  const tabShowing = (side: "left" | "right", tab: LeftTab | WideRightTab) => !focus && panels[side] && wideTabs[side] === tab;
  const wideMenu: MenuEntry[] = [
    { label: "Contents", icon: "listBullet", ticked: tabShowing("left", "contents"), onSelect: () => panelTab("left", "contents") },
    { label: "Bookmarks", icon: "bookmark", ticked: tabShowing("left", "bookmarks"), onSelect: () => panelTab("left", "bookmarks") },
    { label: "Appearance", icon: "sliders", ticked: tabShowing("right", "appearance"), onSelect: () => panelTab("right", "appearance") },
    { label: "Info", icon: "info", ticked: tabShowing("right", "info"), onSelect: () => panelTab("right", "info") },
    "divider",
    { label: "Search This Book", icon: "search", hint: keys ? "Ctrl+F" : undefined, onSelect: () => (setFocus(false), setPhoneSearch(true)) },
    ...(canTranslate ? [{ label: "Translate", icon: "translate" as const, ticked: translation.showing, onSelect: () => setTranslateOpen(true) }] : []),
    "divider",
    info?.book.status === "read"
      ? { label: "Mark as Not Finished", icon: "circle", onSelect: () => void markStatus("in_progress", "Marked as in progress.") }
      : { label: "Mark as Finished", icon: "checkCircle", onSelect: () => void markStatus("read", "Marked as finished.") },
    info?.book.status === "dropped"
      ? { label: "Not Dropped After All", icon: "circle", onSelect: () => void markStatus("in_progress", "Marked as in progress.") }
      : { label: "Mark as Dropped", icon: "xCircle", onSelect: () => void markStatus("dropped", "Marked as dropped.") },
    ...(openedFile && engine.ready ? [{
      label: "Share (Save a Copy)",
      icon: "share" as const,
      onSelect: () => void api.saveCopies([openedFile.id]).then(
        (done) => done && toast(`Saved a copy to ${done.folder}.`),
        (e: unknown) => toast(`Couldn't save a copy: ${String(e)}`),
      ),
    }] : []),
    ...(isApp && engine.ready && engine.fixed ? [{
      label: "Use This Page as a Cover",
      icon: "image" as const,
      onSelect: () => void pageAsCover(),
    }] : []),
    "divider",
    { label: focus ? "Exit Focus Mode" : "Enter Focus Mode", icon: "fullscreen", hint: keyHint(keys, "F"), onSelect: () => setFocus((f) => !f) },
    ...(isMobile ? [] : [{ label: fullscreen ? "Leave Full Screen" : "Full Screen", icon: "fullscreen" as const, hint: keyHint(keys, "F11"), onSelect: toggleFullscreen }]),
  ];

  // Computers: the cards are always there out of Focus Mode, so More leaves them out.
  const cardMenu = wideMenu.slice(wideMenu.indexOf("divider") + 1);
  const menu: MenuEntry[] = cards ? cardMenu : !overlay ? wideMenu : [
    { label: "Search this book", icon: "search", hint: narrow || !keys ? undefined : "Ctrl+F", onSelect: () => (setFocus(false), setPhoneSearch(true)) },
    {
      label: "Book Info",
      icon: "info",
      onSelect: () => {
        setFocus(false);
        setRightTab("info");
        pagePanels({ right: true });
      },
    },
    info?.book.status === "read"
      ? { label: "Mark as not finished", icon: "circle", onSelect: () => void markStatus("in_progress", "Marked as in progress.") }
      : { label: "Mark as finished", icon: "checkCircle", onSelect: () => void markStatus("read", "Marked as finished.") },
    info?.book.status === "dropped"
      ? { label: "Not dropped after all", icon: "circle", onSelect: () => void markStatus("in_progress", "Marked as in progress.") }
      : { label: "Mark as dropped", icon: "close", onSelect: () => void markStatus("dropped", "Marked as dropped.") },
    ...(openedFile && engine.ready ? [{
      label: "Share (save a copy)",
      hint: formatLabel(openedFile.format),
      icon: "share" as const,
      onSelect: () => void api.saveCopies([openedFile.id]).then(
        (done) => done && toast(`Saved a copy to ${done.folder}.`),
        (e: unknown) => toast(`Couldn't save a copy: ${String(e)}`),
      ),
    }] : []),
    // Comics and other books of pictures: the page showing joins the book's covers (a variant cover inside, say).
    ...(isApp && engine.ready && engine.fixed ? [{
      label: "Use this page as a cover",
      icon: "image" as const,
      onSelect: () => void pageAsCover(),
    }] : []),
    ...(narrow ? [] : [
      "divider" as const,
      { label: focus ? "Exit Focus Mode" : "Enter Focus Mode", icon: "focus" as const, hint: "F", onSelect: () => setFocus((f) => !f) },
      { label: fullscreen ? "Leave full screen" : "Full screen", icon: (fullscreen ? "exitFullscreen" : "fullscreen") as "fullscreen", hint: keyHint(keys, "F11"), onSelect: toggleFullscreen },
    ]),
  ];

  // Keep the last page clear until the reader tries to go past it.
  const showEnd = !!info && engine.ready && endRequest === bookId && !endDismissed && (info.book.status !== "read" || endOpen);
  const markReadAtEnd = async () => {
    if (!info) return;
    await api.setBookStatus(info.book.id, "read").then(
      () => {
        setInfo((i) => (i ? { ...i, book: { ...i.book, status: "read" } } : i));
        setEndOpen(true);
        void api.syncSoon("book finished");
      },
      (e: unknown) => toast(String(e)),
    );
  };
  const removeAtEnd = () => {
    if (!info) return;
    const id = info.book.id;
    requestLeave(() => {
      onClose(mainFormat);
      void api.removeDownload(id).then(
        () => toast("Removed the download from this device."),
        (e: unknown) => toast(String(e)),
      );
    });
  };

  const showLeft = !focus && (cards || panels.left) && !!info;
  const showRight = !focus && (cards || panels.right) && !!info;
  // How far the text sits from the middle of the book's area, so it stays
  // centred on the whole window beside the side panels (as the room in
  // reader.css gives turned pages: half of it).
  const textShift = overlay || compact || tablet ? 0 : showLeft && showRight ? 20 : showLeft ? -160 : showRight ? 180 : 0;
  // A scrolling page keeps the book's full width, so its scroll bar stays at
  // the edge; the text is moved inside it instead.
  const scrolledText = scrolling && !engine.fixed;
  useEffect(() => {
    const renderer = engine.getView()?.renderer;
    if (!renderer || !engine.ready) return;
    const value = String(scrolledText ? textShift : 0);
    if (renderer.getAttribute("shift") !== value) renderer.setAttribute("shift", value);
  }, [engine, engine.ready, scrolledText, textShift, viewSettings]);
  // iPhones and iPads: going into Focus Mode closes the cards, so a double
  // tap out of it brings only the controls back.
  useEffect(() => {
    if (touch && focus) setPanels((p) => (p.left || p.right ? { left: false, right: false } : p));
  }, [touch, focus, setPanels]);
  // Computers: Focus Mode puts away Listening and More with the cards.
  useEffect(() => {
    if (cards && focus) {
      setMoreOpen(false);
      setListenOpen(false);
    }
  }, [cards, focus]);
  // An iPad card opening or closing moves the text, which isn't reading on.
  useLayoutEffect(() => {
    quietUntil.current = performance.now() + QUIET_MS;
  }, [panels.left, panels.right]);
  // Leaving focus mode resizes the page, which moves the reading place a
  // little; that must not count as reading on and turn focus back on.
  useLayoutEffect(() => {
    if (!focus) quietUntil.current = performance.now() + QUIET_MS;
  }, [focus]);
  const noteCount = annotations.filter((a) => !isBookmark(a)).length;
  now.current = {
    busy: !!(selection || active || noteEdit || lookOpen || translateOpen || listenOpen || expandedContent || phoneSearch || infoSheet),
    busyOther: !!(active || noteEdit || lookOpen || translateOpen || listenOpen || expandedContent || phoneSearch || infoSheet),
    selecting: !!selection,
    overlay,
    focus,
    panels: showLeft || showRight,
    // A landscape iPad lays out as a computer, where focus means one scrolling page: only when the book already scrolls.
    toFocus: isMobile ? settings.scrollFocus : overlay,
  };
  const openContents = () => {
    setFocus(false);
    setContentsRequest((n) => n + 1);
    pagePanels({ left: true, ...(narrow ? { right: false } : {}) });
  };

  // Listening: a sheet from the bottom on phones, a drop-down under its button on computers.
  const listening = (docked: boolean, card = false) => (
        <ListeningSheet
          docked={docked}
          card={card}
          mobile={isMobile}
          mode={listenMode}
          onMode={setListenChoice}
          onClose={closeListening}
          readAloud={narrate}
          readAlong={readAlong}
          ebookId={bookId}
          narration={narration}
          settings={settings}
          onSettings={changeSettings}
          lang={bookLang}
          timer={listenTimer}
          onTimer={setListenTimer}
          canGlide={!engine.fixed && viewSettings.flow === "scrolled"}
        />
  );

  const listenButton = (
    <div className="menu-root">
      <button
        type="button"
        className={`icon-btn${listenOpen || readAloud.status !== "stopped" || readAlong.playing ? " is-on" : ""}`}
        aria-label="Listening"
        title={keys ? (readAlong.audiobookId ? "Listening: read aloud, or the audiobook (R reads aloud)" : "Listening: read aloud (R)") : "Listening"}
        aria-haspopup="dialog"
        aria-expanded={listenOpen}
        onClick={() => {
          if (!cards) return setListenOpen((o) => !o);
          // Computers: a card in Appearance | Info's place, out of Focus Mode.
          if (listenOpen && !focus) return setListenOpen(false);
          setFocus(false);
          setMoreOpen(false);
          setListenOpen(true);
        }}
      >
        <Icon name={cards || readAlong.audiobookId ? "headphones" : "readAloud"} size={20} />
      </button>
      {listenOpen && !overlay && !cards && listening(true)}
    </div>
  );
  // iPhone menu: the things done less often sit under More (embre, 29 December).
  const phoneMore = wideMenu.filter((m): m is MenuItem => typeof m === "object" && "label" in m && PHONE_MORE.test(m.label));
  const phoneRows = [
    {
      label: "Appearance",
      icon: <span className="aa" aria-hidden>Aa</span>,
      onSelect: () => {
        setFocus(false);
        setLookOpen(true);
      },
    },
    { label: "Listening", icon: <Icon name={readAlong.audiobookId ? "headphones" : "readAloud"} size={20} />, onSelect: () => setListenOpen(true) },
    ...(canTranslate ? [{ label: "Translate", icon: <Icon name="translate" size={20} />, note: translation.showing ? "On" : undefined, onSelect: () => setTranslateOpen(true) }] : []),
    { label: "Info", icon: <Icon name="info" size={20} />, onSelect: () => setInfoSheet(true) },
  ];
  // A spread of two columns: each page's number under its own column.
  const spread = columnPages.length >= 2;

  return (
    <MenusSuspended.Provider value={backupMasked}>
    <div
      ref={readerRoot}
      tabIndex={-1}
      inert={backupMasked || exitSaving}
      aria-busy={exitSaving || undefined}
      aria-hidden={backupMasked || undefined}
      className={`reader${backupMasked ? " is-backup-masked" : ""} theme-${theme}${overlay ? " is-overlay" : ""}${compact ? " is-compact" : ""}${focus ? " is-focus" : ""}${flowing ? " is-flowing" : ""}${fading ? " has-fade" : ""}${showLeft ? " has-left" : ""}${showRight ? " has-right" : ""}${scrolledText ? " is-scrolled" : ""}${isMobile ? "" : " on-computer"}${touch ? " is-touch" : ""}${tablet ? " is-tablet" : ""}${phone ? " is-phone" : ""}`}
      style={{ visibility: backupMasked ? "hidden" : undefined, ["--text-shift" as string]: `${textShift}px`, ["--fade" as string]: `${settings.fadeStrength}%`, ["--page-bg" as string]: colors.background, ["--page-text" as string]: colors.text, ["--page-muted" as string]: colors.muted }}
    >
      {backupMasked && <div className="reader-backup-veil" aria-hidden="true" />}
      {touch ? (
        <TouchTopControls
          tablet={tablet}
          // Home stays until the book shows, so a book that fails to open can still be left.
          focus={focus && engine.ready && !engine.error}
          onHome={leave}
          onBackupHome={mobileBackup ? () => openBackup() : undefined}
          contentsOn={showLeft}
          onContents={() => (showLeft ? pagePanels({ left: false }) : openContents())}
          appearanceOn={showRight && wideTabs.right === "appearance"}
          onAppearance={() => panelTab("right", "appearance")}
          readAloud={listenButton}
          bookmarked={!!bookmarkHere}
          onToggleBookmark={toggleBookmark}
          menu={menu}
          translateOn={canTranslate && translation.showing}
        />
      ) : <ReaderTopBar
        title={info?.book.title ?? ""}
        focus={focus}
        overlay={overlay}
        mobile={isMobile}
        onHome={leave}
        onBackupHome={mobileBackup ? () => openBackup() : undefined}
        contentsOpen={showLeft}
        onToggleContents={() => (showLeft ? pagePanels({ left: false }) : openContents())}
        onToggleFocus={() => setFocus((f) => !f)}
        textSettings={
          // Computers and sideways iPads: these are in the Appearance panel instead.
          !overlay ? null : engine.fixed ? (
            <Popover label="Page settings" trigger={<Icon name="sliders" size={20} />} className="text-settings-popover">
              <PageSettings settings={settings} scale={engine.scale} onChange={changeSettings} direction={directionControl} />
            </Popover>
          ) : (
            <button type="button" className={`icon-btn${lookOpen ? " is-on" : ""}`} aria-label="Reading Appearance" title="Reading Appearance" aria-haspopup="dialog" aria-expanded={lookOpen} onClick={() => setLookOpen((o) => !o)}>
              <span className="aa">Aa</span>
            </button>
          )
        }
        translate={
          // Computers and sideways iPads: Translate is in •••.
          !canTranslate || !overlay ? null : (
            <button type="button" className={`icon-btn${translateOpen || translation.showing ? " is-on" : ""}`} aria-label="Translate" title="Translate" aria-haspopup="dialog" aria-expanded={translateOpen} onClick={() => setTranslateOpen((o) => !o)}>
              <Icon name="translate" size={20} />
            </button>
          )
        }
        translateOn={canTranslate && translation.showing}
        readAloud={listenButton}
        bookmarked={!!bookmarkHere}
        onToggleBookmark={toggleBookmark}
        notesOpen={showRight && rightTab === "notes"}
        noteCount={noteCount}
        onToggleNotes={() => {
          const open = panels.right && rightTab === "notes" && !focus;
          if (!open) setFocus(false);
          setRightTab("notes");
          pagePanels({ right: !open });
        }}
        menu={menu}
        moreOpen={cards ? moreOpen : undefined}
        onToggleMore={cards ? () => {
          setListenOpen(false);
          setMoreOpen((o) => !o);
        } : undefined}
        avatar={narrow ? undefined : <SyncMenu {...shell} />}
      />}
      <div className="reader-body">
        {showLeft && info && (
          <LeftPanel
            key={info.book.id}
            wide={overlay && !touch ? undefined : { tab: wideTabs.left, onTab: (left) => setWideTabs({ left }), annotations, totalPages, handlers }}
            onClose={tablet ? () => pagePanels({ left: false }) : cards ? () => setFocus(true) : undefined}
            book={info.book}
            fraction={r?.fraction ?? info.book.totalProgression}
            position={position}
            previouslyOpenedAt={info.previouslyOpenedAt}
            entries={entries}
            currentId={current?.id ?? null}
            revealRequest={contentsRequest}
            onGoHref={(href) => {
              void jumpTo(href);
              if (narrow) pagePanels({ left: false });
            }}
          />
        )}
        <main className="reader-main">
          {phoneSearch && !(overlay && focus) && (
            <div className="reader-phone-search">
              <ReaderSearch run={engine.search} clear={engine.clearSearch} onGo={jumpTo} autoFocus />
              <button type="button" className="icon-btn" aria-label="Close search" onClick={() => { engine.clearSearch(); setPhoneSearch(false); }}>
                <Icon name="close" size={18} />
              </button>
            </div>
          )}
          {jumps.length > 0 && !focus && <ReturnPill jump={jumps.at(-1)!} onReturn={goBack} onDismiss={() => setJumps([])} />}
          <div className="reader-host" ref={host} aria-busy={!engine.ready} />
          {engine.ready && !selection && !active && engine.structuredTargets.length > 0 &&
            <div className="structured-reader-tools" aria-label="Expandable content on this page">
              {engine.structuredTargets.map(({ id, content }) =>
                <button key={id} type="button" className="btn btn-quiet" title={content.label}
                  onClick={() => setExpandedContent({ content, cfi: r?.cfi, width: host.current?.clientWidth ?? 0, height: host.current?.clientHeight ?? 0 })}>Expand {content.label}</button>)}
            </div>}
          {expandedContent && <StructuredViewer content={expandedContent.content} onClose={() => {
            const { cfi, width, height } = expandedContent;
            setExpandedContent(null);
            if (cfi && host.current && (width !== host.current.clientWidth || height !== host.current.clientHeight)) {
              void engine.goTo(cfi);
            }
          }} />}
          {!engine.ready && !engine.error && <p className="reader-loading">Opening the book…</p>}
          {engine.error && (
            <div className="reader-message-body">
              <Icon name="warning" size={28} />
              <h1>This book couldn't be shown</h1>
              <p>{engine.error}</p>
            </div>
          )}
          <ListeningDock
            mobile={isMobile}
            sheetOpen={listenOpen}
            onOpen={() => {
              // On a computer it drops down from the top bar, which focus mode hides.
              if (!overlay) setFocus(false);
              setListenOpen(true);
            }}
            title={info?.book.title ?? ""}
            readAloud={narrate}
            readAlong={readAlong}
            narration={narration}
            bookLeftMs={Math.max(0, totalPages - (position?.page ?? 1)) * MS_PER_PAGE}
            settings={settings}
            timer={listenTimer}
            onTimer={setListenTimer}
            raised={(overlay || touch) && !focus}
          />
          {touch ? (
            <TouchBottom
              tablet={tablet}
              focus={focus}
              position={position}
              fraction={r?.fraction ?? 0}
              onSeek={(f) => {
                quietUntil.current = performance.now() + QUIET_MS;
                remember();
                void engine.goToFraction(f);
              }}
              onLeft={() => ((quietUntil.current = performance.now() + QUIET_MS), turnSide("left"))}
              onRight={() => ((quietUntil.current = performance.now() + QUIET_MS), turnSide("right"))}
              rtl={engine.direction === "rtl"}
              arrows={tablet && !scrolling}
              spread={spread}
              menuButton={phone ? (
                <PhoneReaderMenu
                  open={phoneMenu}
                  onOpenChange={setPhoneMenu}
                  bookmarked={!!bookmarkHere}
                  onContents={openContents}
                  onSearch={() => (setFocus(false), setPhoneSearch(true))}
                  onToggleBookmark={toggleBookmark}
                  rows={phoneRows}
                  more={phoneMore}
                />
              ) : undefined}
            />
          ) : <ReaderBottomBar
            spread={spread}
            position={position}
            fraction={r?.fraction ?? 0}
            chapter={r?.tocItem?.label?.trim() || null}
            slider={isMobile}
            title={info?.book.title ?? ""}
            onSeek={(f) => {
              quietUntil.current = performance.now() + QUIET_MS;
              remember();
              void engine.goToFraction(f);
            }}
            onLeft={() => ((quietUntil.current = performance.now() + QUIET_MS), turnSide("left"))}
            onRight={() => ((quietUntil.current = performance.now() + QUIET_MS), turnSide("right"))}
            rtl={engine.direction === "rtl"}
            focus={focus}
            overlay={overlay}
            arrows={overlay && !scrolling}
            zoom={
              engine.fixed && engine.ready ? (
                <ZoomControls compact zoom={settings.pageZoom} scale={engine.scale} onChange={(pageZoom) => changeSettings({ pageZoom })} />
              ) : null
            }
          />}
        </main>
        {narrow && !tablet && (showLeft || showRight) && (
          <div className="reader-scrim" aria-hidden onClick={() => pagePanels({ left: false, right: false })} />
        )}
        {showRight && info && cards && listenOpen && listening(false, true)}
        {showRight && info && cards && moreOpen && !listenOpen && <MoreCard items={menu} onClose={() => setMoreOpen(false)} />}
        {showRight && info && !overlay && !(cards && (listenOpen || moreOpen)) && (
          <WideRightPanel
            tab={wideTabs.right}
            onTab={(right) => setWideTabs({ right })}
            info={info}
            totalPages={totalPages}
            fraction={r?.fraction ?? info.book.totalProgression}
            position={position}
            appearance={<AppearancePanel settings={settings} onChange={changeSettings} direction={directionControl} fixed={engine.fixed} scale={engine.scale} split={cards} />}
            onClose={tablet ? () => pagePanels({ right: false }) : cards ? () => setFocus(true) : undefined}
          />
        )}
        {showRight && info && overlay && (
          <RightPanel
            tab={rightTab}
            onTab={setRightTab}
            annotations={annotations}
            totalPages={totalPages}
            handlers={handlers}
            info={info}
          />
        )}
      </div>
      {selection && (
        <SelectionToolbar
          rect={selection.rect}
          docked={isIPhone}
          onColor={(c) => void highlight(selection, c)}
          onNote={() => setNoteEdit({ selection })}
          onCopy={() => copy(selection.text)}
          {...lookUps(selection.text, selection.rect)}
        />
      )}
      {active && (
        <SelectionToolbar
          rect={active.rect}
          docked={isIPhone}
          activeColor={active.a.color}
          hasNote={isNote(active.a)}
          onColor={(c) => {
            void update(active.a, { color: c });
            setActive(null);
          }}
          onNote={() => {
            setNoteEdit({ a: active.a });
            setActive(null);
          }}
          onCopy={() => copy(active.a.excerpt)}
          onDelete={() => void remove(active.a)}
          {...lookUps(active.a.excerpt, active.rect)}
        />
      )}
      {defining && (
        <DefineCard
          rect={defining.rect}
          text={defining.text}
          definitions={defining.definitions}
          onSearch={() => searchWeb(defining.text)}
          onClose={closeDefining}
        />
      )}
      {translating && <TranslatePanel words={translating} url={googleTranslate(translating)} onClose={closeTranslating} />}
      {showEnd && info && (
        <EndOfBook
          book={info.book}
          onRated={(rating) => setInfo((i) => (i ? { ...i, book: { ...i.book, rating } } : i))}
          onMarkRead={markReadAtEnd}
          onRemove={removeAtEnd}
          onDismiss={() => setEndDismissed(true)}
        />
      )}
{listenOpen && overlay && listening(false)}
      {translateOpen && canTranslate && <TranslateSheet t={translation} onClose={() => setTranslateOpen(false)} />}
      {lookOpen && !engine.fixed && <ReadingAppearance settings={settings} onChange={changeSettings} onClose={() => setLookOpen(false)} direction={directionControl} />}
      {lookOpen && engine.fixed && (
        <ReaderSheet title="Page settings" icon={<Icon name="sliders" size={22} />} onClose={() => setLookOpen(false)}>
          <PageSettings settings={settings} scale={engine.scale} onChange={changeSettings} direction={directionControl} />
        </ReaderSheet>
      )}
      {infoSheet && info && (
        <ReaderSheet title="Info" icon={<Icon name="info" size={22} />} onClose={() => setInfoSheet(false)} className="reader-info-sheet">
          <BookInfoBody info={info} totalPages={totalPages} fraction={r?.fraction ?? info.book.totalProgression} position={position} />
        </ReaderSheet>
      )}
      <ColumnPageNumbers columns={columnPages} total={position?.total ?? 0} lifted={touch && !focus} />
      {picture && <PictureViewer picture={picture} onClose={() => setPicture(null)} onUseAsCover={isApp ? () => void keepAsCover(picture.src) : undefined} />}
      {noteEdit && (
        <NoteDialog
          excerpt={noteEdit.a?.excerpt ?? noteEdit.selection?.text ?? ""}
          initial={noteEdit.a?.note ?? ""}
          onCancel={() => setNoteEdit(null)}
          onSave={(note) => {
            if (noteEdit.a) void update(noteEdit.a, { note });
            else if (noteEdit.selection) void highlight(noteEdit.selection, lastColor, note);
            setNoteEdit(null);
          }}
        />
      )}
    </div>
    </MenusSuspended.Provider>
  );
}

function ReaderTopBarFallback({ onHome }: { onHome: () => void }) {
  return (
    <header className="reader-top" data-tauri-drag-region>
      <div className="reader-top-row" data-tauri-drag-region>
        <button type="button" className="icon-btn reader-home" aria-label="Close reader" title="Back to Sanctum" onClick={onHome}>
          <Icon name="home" size={22} filled />
        </button>
        <span className="reader-top-spacer" data-tauri-drag-region />
      </div>
    </header>
  );
}

/** The words a page starts with, skipping headings so a bookmark reads like the text. */
function pageWords(range: Range): string {
  const root = range.commonAncestorContainer;
  const doc = root.ownerDocument ?? (root as Document);
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let text = "";
  for (let n = walker.currentNode; n && text.length < 200; n = walker.nextNode()!) {
    if (n.nodeType !== Node.TEXT_NODE || !range.intersectsNode(n)) continue;
    if (n.parentElement?.closest("h1,h2,h3,h4,h5,h6,.part,.sub,header")) continue;
    let value = n.nodeValue ?? "";
    if (n === range.startContainer) value = value.slice(range.startOffset);
    text += ` ${value}`;
  }
  const words = text.replace(/\s+/g, " ").trim();
  return words || range.toString().replace(/\s+/g, " ").trim();
}
