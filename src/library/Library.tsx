import { libraryReadTicket } from "../lib/libraryRevision";
import { downloadBody, nothingToRemove, removeDownloadsTitle } from "./downloadWords";
import { downloadable, useBatchDownloads } from "./BatchDownloads";
import { askOathkin } from "./SendToOathkin";
import { counted, failedNote } from "../lib/counted";
import { formatBytes } from "../settings/controls";
import { filtersOn as searchOrFilterOn, kindOf, sameShelf } from "../lib/queryBooks";
import { caseMenu } from "../components/menuCase";
import { SeriesCoverPicker } from "./SeriesCoverPicker";
import { useEffect, useMemo, useRef, useState } from "react";
import { api, isHome, isWeb } from "../api";
import type { BookPreview, CollectionPreview, ItemKind, LibraryPage } from "../api/types";
import { askAddToCollection } from "../collections/AddToCollection";
import { askAlbum, askEditDetails, askFetchManyDetails, showBookDetails } from "../details/openDetails";
import { askSendToEreader } from "../ereaders/SendToEreader";
import { askSendWithLocalSend, canSendWithLocalSend } from "../localsend/SendWithLocalSend";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { usePageBack } from "../shell/pageBack";
import { type MenuEntry, type MenuItem } from "../components/Menu";
import type { MobileBookMenuContent } from "../components/MobileBookMenu";
import { FindMissingButton, SeriesPanel, useSeriesReview } from "./SeriesPanel";
import { favouritesChanged, isFavouriteSeries, isTopFive, SeriesHeart, seriesTopKey, setSeriesFavourite, setTopFive, useFavourites } from "./favourites";
import { compactBookMenu, openContextMenuAt, openMobileBookSheet, type BookMenuContent } from "../components/ContextMenu";
import { seriesWatchMenu } from "./watchList";
import { useToast } from "../components/Toast";
import { makeBookActions, phoneChoiceShown, rateHeading, withHide, type BookActions } from "../home/bookActions";
import { FindAlike } from "./FindAlike";
import { usePageSwipe } from "./pageSwipe";
import { pageScroller } from "../lib/pageScroller";
import { TagsDialog, deleteWarning } from "./BookDialogs";
import { BookGrid, BookList, BookTable, PhoneList, type LeadCard, type PinnedCard, type Selection } from "./BookViews";
import { CollectionsTab } from "./CollectionsTab";
import { LibraryToolbar } from "./LibraryToolbar";
import { excludeCount, NO_FILTERS, PAGE_SIZE, type LibraryView } from "./libraryView";
import { filterQuery } from "./kindTotals";
import { pageCount, Pagination } from "./Pagination";
import { usePageFit } from "./pageFit";
import { askHide } from "./hidden";
import { SideFilter, sideFilterCount } from "./SideFilter";
import { PHONE_LIST, PHONE_SIDEWAYS, useIPhone, useNarrow } from "../lib/useNarrow";
import { useAppSettings } from "../settings/appSettings";

/** `key` names the filters and sort the data was asked for (see `filterKey`). */
type Load<T> = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: T; key?: string };

const WORDS = {
  books: { title: "Archive", one: "book", many: "books", total: "Total" },
  documents: { title: "Archive", one: "document", many: "documents", total: "Total" },
  audiobooks: { title: "Resonance", one: "audiobook", many: "audiobooks", total: "Total" },
} as const;

/** A compendium shown on the Archive's own page. */
export interface LibraryScope {
  /** Its books, in its own order. */
  ids: string[];
  title: string;
  /** The way back, above the title. */
  back?: React.ReactNode;
  /** What its own order is called in Sort ("Your order" for a reading list). */
  listedLabel: string;
  /** Said when it holds nothing. */
  empty?: string;
  /**
   * One series' own page: its books are never stacked, whatever the page's
   * View says. A stack there would only lead back to the same page, so on a
   * phone it did nothing (embre, 30 December).
   */
  oneSeries?: boolean;
}

/** The switch at the top right of the Archive and Resonance: Books or Documents, Paired or Audiobooks only. */
export function PageSwitch<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  /** `count`: how many each side holds, shown beside its name (embre, 11 December). */
  options: { value: T; label: string; count?: number | null }[];
  onChange: (value: T) => void;
}) {
  return (
    <div className="segmented page-switch" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}>
          {o.label}
          <SwitchCount count={o.count} />
        </button>
      ))}
    </div>
  );
}

/** The number beside a switch's name: "Books 2,345". */
export function SwitchCount({ count }: { count?: number | null }) {
  return count == null ? null : <span className="page-switch-count num">{count.toLocaleString()}</span>;
}


export function Library({
  kind = "books",
  view,
  search,
  refreshKey,
  onChange,
  onClearSearch,
  onImportBooks,
  onImportFolder,
  onOpenBook,
  onOpenCollection,
  intro,
  switcher,
  paired = null,
  onOpenSeries,
  seriesBack,
  onShowAllSeries,
  restoreScroll,
  onScrollRestored,
  lead,
  onFirstShown,
  onLibraryChanged,
  scope,
  extraActions,
}: {
  /** Books (the Library), documents (PDF, Word and text files) or audiobooks. */
  kind?: ItemKind;
  view: LibraryView;
  search: string;
  refreshKey: number;
  onChange: (change: Partial<LibraryView>) => void;
  onClearSearch: () => void;
  onImportBooks: () => void;
  onImportFolder: () => void;
  onOpenBook: (bookId: string) => void;
  onOpenCollection: (id: string) => void;
  /** Shown above the books, like Continue listening. */
  intro?: React.ReactNode;
  /** Beside the page's name, like the Books / Documents switch. */
  switcher?: React.ReactNode;
  /** Resonance: only audiobooks with (true) or without (false) their ebook. */
  paired?: boolean | null;
  onOpenSeries?: (name: string) => void;
  seriesBack?: () => void;
  onShowAllSeries?: () => void;
  restoreScroll?: number | null;
  onScrollRestored?: () => void;
  /** Resonance: the item last listened to, always shown first whatever the sort (embre, 20 November). */
  lead?: BookPreview | null;
  /** Says which item the list shows first, so Resonance's side bar can show it. */
  onFirstShown?: (bookId: string | null) => void;
  /** Something in the library changed here (a book's type, a delete, a download…). */
  onLibraryChanged?: () => void;
  /**
   * Only these books, under this title: a compendium shown as the Archive is,
   * with its toolbar, side filter, Select and layouts (embre, 11 December).
   */
  scope?: LibraryScope;
  /** More for each book's menu here: taking it out of a collection, or making it its cover. */
  extraActions?: Partial<BookActions>;
}) {
  const [load, setLoad] = useState<Load<LibraryPage>>({ state: "loading" });
  const loadedView = useRef("");
  const [collections, setCollections] = useState<CollectionPreview[] | null>(null);
  const [reload, setReload] = useState(0);
  // Choosing books to change many at once.
  const [selected, setSelected] = useState<Map<string, BookPreview> | null>(null);
  /** Find alike is open: starting from these books, or from the whole library when empty. */
  const [findingAlike, setFindingAlike] = useState<BookPreview[] | null>(null);
  /** The book picked last, where a Shift-click range starts. */
  const lastPicked = useRef<string | null>(null);
  /** The books of each series chosen as a stack, by series name. */
  const [stackBooks, setStackBooks] = useState<Map<string, BookPreview[]>>(() => new Map());
  const [tagging, setTagging] = useState(false);
  const [asking, setAsking] = useState<"delete" | "download" | null>(null);
  const [seriesRemoval, setSeriesRemoval] = useState<{ name: string; books: BookPreview[] } | null>(null);
  /** Remove download: only the books really downloaded here and in the cloud, and what each frees. */
  const [downloadPlan, setDownloadPlan] = useState<{ books: BookPreview[]; sizes: Record<string, number>; kept: number; backupKept?: boolean } | null>(null);
  const [bulkBusy, setBusy] = useState<string | null>(null);
  const downloads = useBatchDownloads(() => setReload((n) => n + 1));
  const busy = bulkBusy || downloads.progress || null;
  const seriesBooks = async (name: string) => {
    const detail = await api.getCollection({ kind: "series", name });
    return detail.books.filter((book) => sameShelf(book, kind));
  };
  const downloadSeries = (name: string) => downloads.download(() => seriesBooks(name));
  /**
   * An open stack's books: with Downloaded (or Cloud only) on, just the ones
   * there, as its card counts them, so the stack never fans out books the
   * filter leaves out (embre, 3 December).
   */
  const fanBooks = async (name: string) => {
    // With a search or a filter on, only the books of it that match (embre, 5 December).
    if ((searchOrFilterOn(query) || !!scope)) return seriesShown(name);
    const books = await seriesBooks(name);
    // A pinned series opened among the pins keeps every book, downloaded or not.
    const where = pinnedHere(name) ? null : view.location;
    if (where === "on_device") return books.filter((book) => book.availability === "local");
    if (where === "cloud_only") return books.filter((book) => book.availability === "cloud");
    return books;
  };
  /** The search and filters everything was last chosen for. */
  const toast = useToast();
  /**
   * Remove download counts only the books really downloaded here (and in the
   * cloud, so nothing is lost), and says the space it frees (embre, 1 December).
   */
  async function planDownloads(books: BookPreview[]) {
    const here = books.filter((book) => book.availability === "local");
    const protectedId = await api.backupBook?.().catch(() => null);
    const list = here.filter((book) => book.inCloud && book.id !== protectedId);
    if (!list.length) {
      setSeriesRemoval(null);
      toast(nothingToRemove(here.filter((book) => book.id !== protectedId).length, here.some((book) => book.id === protectedId)));
      return;
    }
    const sizes = await (api.downloadSizes?.(list.map((b) => b.id)) ?? Promise.resolve({})).catch(() => ({}));
    setDownloadPlan({ books: list, sizes, kept: here.filter((book) => !book.inCloud && book.id !== protectedId).length, backupKept: here.some((book) => book.id === protectedId) });
    setAsking("download");
  }
  const askRemoveSeriesDownloads = async (name: string, from: (name: string) => Promise<BookPreview[]> = seriesBooks) => {
    setBusy("Checking downloads…");
    try {
      const books = await from(name);
      setSeriesRemoval({ name, books });
      await planDownloads(books);
    } catch (error) {
      toast(String(error));
    } finally {
      setBusy(null);
    }
  };
  const words = WORDS[kind];
  // On a phone there are no pages: more books load as the list nears its end.
  // A computer can ask for the same in Settings.
  const narrow = useNarrow();
  // Archive and Resonance on a phone held sideways: Sort, Select and View sit beside the title (embre, 18 December).
  const sideways = useNarrow(PHONE_SIDEWAYS) && narrow;
  const iphone = useIPhone();
  const [titleSlot, setTitleSlot] = useState<HTMLElement | null>(null);
  const [sideFolded, setSideFolded] = useState(readSideFolded);
  const foldSide = (folded: boolean) => {
    setSideFolded(folded);
    try {
      localStorage.setItem(SIDE_FOLDED_KEY, folded ? "1" : "0");
    } catch {
      // Remembering is only a convenience.
    }
  };
  const { settings: { scrollLibrary, privacy }, change: changeSettings } = useAppSettings();
  const [pins, setPins] = useState<BookPreview[]>([]);
  const [pinnedSeries, setPinnedSeries] = useState<string[]>([]);
  /** A pinned series, opened among the pins (not as a stack in the list). */
  const pinnedHere = (name: string) => showPinnedNow.current && pinnedSeries.some((value) => value.trim().toLowerCase() === name.trim().toLowerCase());
  const showPinnedNow = useRef(false);
  const favourites = useFavourites(refreshKey);
  const [pinnedStacks, setPinnedStacks] = useState<LibraryPage | null>(null);
  const [facets, setFacets] = useState<LibraryPage | null>(null);
  const [searching, setSearching] = useState(false);
  const [coverPicker, setCoverPicker] = useState<string | null>(null);
  const coverKey = `tbv.stackCovers.${kind}`;
  const [coverChoices, setCoverChoices] = useState<Record<string, string>>(() => {
    try {
      const value: unknown = JSON.parse(localStorage.getItem(coverKey) ?? "{}");
      return Object.fromEntries(Object.entries(value ?? {}).filter(([, id]) => typeof id === "string"));
    } catch { return {}; }
  });
  const changeCover = (name: string, id?: string) => {
    const key = name.trim().toLowerCase();
    const next = { ...coverChoices };
    if (id) next[key] = id;
    else delete next[key];
    setCoverChoices(next);
    try { localStorage.setItem(coverKey, JSON.stringify(next)); } catch { /* Keep this session's choice. */ }
  };
  /** Pinned series: the Archive's, or Resonance's own (embre, 28 December). */
  const seriesPinsHere = kind === "books" ? api.archiveSeriesPins : kind === "audiobooks" ? api.resonanceSeriesPins : undefined;
  const setSeriesPinHere = kind === "books" ? api.setArchiveSeriesPin : kind === "audiobooks" ? api.setResonanceSeriesPin : undefined;
  const toggleSeriesPin = (name: string, pinned: boolean) => {
    if (!setSeriesPinHere) return;
    void setSeriesPinHere(name, pinned).then(() => {
      setReload((n) => n + 1);
      if (!pinned) toast("Series unpinned.", { label: "Undo", run: () => toggleSeriesPin(name, true) });
    }, (error: unknown) => toast(String(error)));
  };
  const toggleSeriesFavourite = (name: string, favourite: boolean) =>
    void setSeriesFavourite(name, favourite).then(() => {
      if (!favourite) toast(`Took “${name}” out of favourites.`, { label: "Undo", run: () => toggleSeriesFavourite(name, true) });
    }, (error: unknown) => toast(String(error).replace(/^Error: /, "")));
  const toggleSeriesTop = (name: string, top: boolean) =>
    void setTopFive(seriesTopKey(name), name, top).catch((error: unknown) => toast(String(error).replace(/^Error: /, "")));
  /** The series' own page. */
  const goToSeries = (name: string) => {
    if (onOpenSeries) onOpenSeries(name);
    else {
      onClearSearch();
      onChange({ ...NO_FILTERS, tab: "all", series: [name], sort: "series", page: 0 });
    }
  };
  // On a computer, a stack fans its books out in place instead of leaving the page, so
  // nothing reloads and no other books show while it opens (embre, 27 November).
  // Each open stack's books, or null while they're being fetched.
  const [fanned, setFanned] = useState<Record<string, BookPreview[] | null>>({});
  const toggleFan = (name: string) => {
    if (name in fanned) {
      setFanned(({ [name]: _gone, ...rest }) => rest);
      return;
    }
    setFanned((f) => ({ ...f, [name]: null }));
    void fanBooks(name).then(
      (books) => setFanned((f) => (name in f ? { ...f, [name]: books } : f)),
      (e: unknown) => {
        setFanned(({ [name]: _gone, ...rest }) => rest);
        toast(String(e).replace(/^Error: /, ""));
      },
    );
  };
  const seriesActions = (name: string, mobile: boolean) => {
    const key = name.trim().toLowerCase();
    const favourite = isFavouriteSeries(name, favourites.series);
    const pinned = pinnedSeries.some((value) => value.trim().toLowerCase() === key);
    // Edit a whole series or album at once, without choosing it first (embre, 20 November).
    const withBooks = (then: (books: BookPreview[]) => void) => () =>
      void stackMembers(name).then((books) => books.length && then(books), (e: unknown) => toast(String(e)));
    // With a search or a filter on, a stack's menu acts on just its books that match, all
    // at once (embre, 5 December); otherwise on the whole series.
    const filteredStack = (searchOrFilterOn(query) || !!scope);
    // A stack's menu (embre, 3 December): no Select or Tags, and plainer names.
    const plainer: Record<string, string> = {
      "Mark as finished": "Finished", "Mark as listened": "Listened",
      "Mark as unread": "Unread", "Mark as unplayed": "Unplayed", "Mark as dropped": "Dropped",
    };
    const stackEntries = groupActions
      .filter((a) => a === "divider" || (a.label !== "Group as album" && !a.bookOnly && a.label !== "Tags"))
      // A stack's books aren't known until it's chosen, so Add to can't show a tick there:
      // its places say plainly whether they add or take out (Codex review, 27 December).
      .flatMap((a): (GroupAction | "divider")[] => (a !== "divider" && a.takeOut
        ? [{ ...a, run: a.takeOut.add }, { ...a, label: `Take out of ${a.label}`, run: a.takeOut.remove }]
        : [a]))
      .map((a) => (a === "divider" ? a : {
        ...a,
        label: plainer[a.label] ?? a.label,
        group: a.group === statusGroup ? { ...statusGroup, label: "Mark as" } : a.group,
      }))
      .map((a) => {
        if (a === "divider") return a;
        // A stack's downloads cover its matching books with a search or filter on, else the whole series.
        if (a.label === "Download") return { label: a.label, icon: a.icon, sheetGroup: a.sheetGroup, disabled: !!busy || !canGetSeries(name),
          onSelect: () => void (filteredStack ? downloads.download(() => seriesShown(name)) : downloadSeries(name)) };
        if (a.label === "Remove download") return { label: a.label, icon: a.icon, sheetGroup: a.sheetGroup, disabled: !!busy || !hasSeriesHere(name),
          onSelect: () => void askRemoveSeriesDownloads(name, filteredStack ? seriesShown : seriesBooks) };
        return {
          label: a.label, icon: a.icon, hint: a.hint, danger: a.danger, disabled: !!busy, group: a.group, sheetGroup: a.sheetGroup,
          onSelect: withBooks((books) => (a.can && !a.can(books) ? toast(`Nothing in “${name}” for that.`) : a.run(books, name))),
        };
      });
    // Albums aren't series, so they're never favourite series (embre, 20 November).
    const favouriteItems: MenuEntry[] = albums
      ? []
      : [
          favourite
            ? { label: "Remove series from favourites", icon: "heart", onSelect: () => toggleSeriesFavourite(name, false) }
            : { label: "Add series to favourites", icon: "heart", onSelect: () => toggleSeriesFavourite(name, true) },
          ...(favourite
            ? [isTopFive(seriesTopKey(name), favourites.top)
                ? { label: "Take out of Top five", icon: "star" as const, onSelect: () => toggleSeriesTop(name, false) }
                : { label: "Add to Top five", icon: "star" as const, onSelect: () => toggleSeriesTop(name, true) }]
            : []),
        ];
    // A rating for the whole stack rates each of its books (embre, 20 November), called
    // Rate Series like a book's Rate Book (embre, 30 December).
    const rating = rateHeading(
      mobile && filteredStack ? `Rate matching ${albums ? "songs" : "books"}` : albums ? "Rate Album" : "Rate Series",
      null,
      (r) => withBooks((books) => void rateAll(r)(books))(),
    );
    const stackOptions: MenuItem[] = [
      { label: "Choose stack cover", icon: "image", onSelect: () => setCoverPicker(name) },
      ...(coverChoices[key] ? [{ label: "Reset to automatic", icon: "undo" as const, onSelect: () => changeCover(name) }] : []),
    ];
    // One item, right above the series' Download, Remove download and Delete (embre, 28 December).
    const pinItem: MenuItem | null = setSeriesPinHere
      ? { label: pinned ? "Unpin Series" : "Pin Series", icon: "pin", onSelect: () => toggleSeriesPin(name, !pinned) }
      : null;
    return { filteredStack, stackEntries, favourite, favouriteItems, rating, stackOptions, pinItem };
  };
  /** A series' authors, from a book of it on the page or among the pinned; none when none of it shows. */
  const seriesAuthorsOf = (name: string): string[] => {
    const key = name.trim().toLowerCase();
    // Pinned stacks too: a pinned series may have no book on this page (Codex review).
    return [...(page?.books ?? []), ...(pinnedStacks?.books ?? [])].find((b) => b.series?.trim().toLowerCase() === key)?.authors ?? [];
  };
  /**
   * A series' computer menu takes the book menu's shape (embre, 30 December): a Series tab
   * and a Library tab, with Pin, Download, Remove download and Delete fixed at the foot.
   * Hide sits inside Watch, and Rate Series at the foot with Pin.
   */
  const seriesContent = (name: string, mobile: boolean): BookMenuContent => {
    const { stackEntries, favourite, rating, stackOptions, pinItem } = seriesActions(name, mobile);
    const items = stackEntries.flatMap((entry) => (entry === "divider" ? [] : [entry]));
    const strip = ({ sheetGroup: _, ...item }: (typeof items)[number]) => item;
    const share = items.filter((i) => i.sheetGroup === "share").map(strip);
    const file = items.filter((i) => i.sheetGroup === "file").map(strip);
    const hide = items.find((i) => i.label === "Hide");
    const organize = withSubmenus(items.filter((i) => !i.sheetGroup && i !== hide).map(strip));
    // A series' own favourite and Top five live in Add to, as a book's do.
    const places: MenuEntry[] = albums ? [] : [
      { label: "Favourites", icon: favourite ? "check" : undefined, hint: favourite ? "Take out" : undefined, onSelect: () => toggleSeriesFavourite(name, !favourite) },
      ...(favourite
        ? [{ label: "Top five", icon: isTopFive(seriesTopKey(name), favourites.top) ? "check" as const : undefined,
            hint: isTopFive(seriesTopKey(name), favourites.top) ? "Take out" : undefined,
            onSelect: () => toggleSeriesTop(name, !isTopFive(seriesTopKey(name), favourites.top)) }]
        : []),
    ];
    const library = organize.map((entry) => (entry !== "divider" && "submenu" in entry && entry.label === "Add to" && entry.submenu
      ? { ...entry, submenu: [...places, ...entry.submenu] }
      : entry));
    const at = library.findIndex((entry) => entry !== "divider" && "label" in entry && entry.label === "Audio type");
    const watching = albums ? null : seriesWatchMenu(name, seriesAuthorsOf(name));
    const hideItem: MenuItem | null = hide ? strip(hide) : null;
    const watch = withHide(watching, hideItem);
    const middle: MenuEntry[] = [...(watch ? [watch] : []), ...(watch === watching && hideItem ? [hideItem] : [])];
    library.splice(at < 0 ? library.length : at, 0, ...middle);
    const countNoun = albums ? "songs" : "books";
    // Every item capitalised (embre, 28 December).
    return {
      title: name,
      primaryTab: albums ? "Album" : "Series",
      book: caseMenu([
        { label: albums ? "Open album page" : "Open series page", icon: "chevronRight", onSelect: () => goToSeries(name) },
        ...items.filter((i) => i.sheetGroup === "series").map(strip),
        ...(share.length ? [{ label: "Share", icon: "share" as const, submenu: share }] : []),
        ...stackOptions,
      ]),
      library: caseMenu(library),
      // Rate Series sits with Pin, Download and Delete at the foot (embre, 30 December).
      desktopFooter: caseMenu([rating, ...(pinItem ? [pinItem] : []), ...file.map((i) => (i.danger ? { ...i, label: "Delete…" } : i))]),
      // Phones and iPads use seriesSheet, built from these same tabs.
      mobileBook: [], mobileLibrary: [], file: [],
      footer: caseMenu([rating, ...(pinItem ? [pinItem] : []), ...file.map((i) => (i.danger ? { ...i, label: `Delete ${countNoun}…` } : i))]),
    };
  };
  const seriesMenu = (name: string) => seriesContent(name, false);
  /** Phones and iPads: the same tabs and items as the computer's menu (embre, 30 December), in the sheet. */
  const seriesSheet = (name: string): MobileBookMenuContent => {
    const { filteredStack } = seriesActions(name, true);
    const content = seriesContent(name, true);
    const countNoun = albums ? "songs" : "books";
    const groupNoun = albums ? "album" : "series";
    // The same callbacks as the computer's, including filter-aware members
    // and confirmation for batch Delete/Remove download.
    return {
      title: name,
      primarySection: albums ? "Album" : "Series",
      scope: filteredStack
        ? `Batch actions apply to matching ${countNoun}.`
        : `Batch actions apply to all ${countNoun} in this ${groupNoun}.`,
      book: content.book,
      library: content.library,
      file: [],
      footer: content.footer,
    };
  };
  // Pinned books and series open as their own stack, the first card in the list (embre, 20 November).
  const [showPinned, setShowPinned] = useState(false);
  usePageBack(showPinned ? () => { setSelected(null); setShowPinned(false); } : null);
  showPinnedNow.current = showPinned;
  useEffect(() => {
    if (reload > 0) onLibraryChanged?.();
  }, [reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const endless = narrow || scrollLibrary;
  /** Phone: how many pages are shown, and the books of every page after the first. */
  const [pages, setPages] = useState(1);
  const [later, setLater] = useState<LibraryPage[]>([]);
  const loadingMore = useRef(false);
  const end = useRef<HTMLDivElement>(null);
  // Find alike (embre, 21 November): books and audiobooks, not documents or music.
  const canFindAlike = !!api.findAlike && !(kind === "audiobooks" && view.audioType === "music");
  // Edit details on one book among others steps through them (embre, 2 December): the
  // chosen books when it's one of them, in the order they show; else its open stack,
  // the pinned books, or the books on the page. The list is read live at every step
  // (embre, 4 December), so a book deleted or filtered out since is not among them.
  const liveNow = useRef<{ selected: Map<string, BookPreview> | null; fanned: Record<string, BookPreview[] | null>; pins: BookPreview[]; shown: BookPreview[] }>({ selected: null, fanned: {}, pins: [], shown: [] });
  const editAround = useRef<(book: BookPreview) => (() => BookPreview[]) | undefined>(() => undefined);
  editAround.current = (book) => {
    const now = liveNow.current;
    const has = (books: BookPreview[] | null | undefined) => !!books && books.length > 1 && books.some((b) => b.id === book.id);
    if (now.selected && now.selected.size > 1 && now.selected.has(book.id)) {
      return () => {
        const { selected: chosenNow, shown, fanned: open } = liveNow.current;
        if (!chosenNow) return [];
        const order = new Map<string, number>();
        for (const b of [...shown, ...Object.values(open).flatMap((books) => books ?? [])]) if (!order.has(b.id)) order.set(b.id, order.size);
        return [...chosenNow.values()]
          .map((b, i) => [b, order.get(b.id) ?? order.size + i] as const)
          .sort((a, b) => a[1] - b[1])
          .map(([b]) => b);
      };
    }
    const stack = Object.entries(now.fanned).find(([, books]) => has(books))?.[0];
    if (stack !== undefined) return () => liveNow.current.fanned[stack] ?? [];
    if (has(now.pins)) return () => liveNow.current.pins;
    if (has(now.shown)) return () => liveNow.current.shown;
    return undefined;
  };
  const actions = useMemo(
    () => ({
      ...makeBookActions(api, toast, () => setReload((n) => n + 1), onOpenBook),
      editAround: (book: BookPreview) => editAround.current(book),
      ...extraActions,
    }),
    [toast, onOpenBook, extraActions],
  );

  // On a computer the side filter and the Downloaded / Finished buttons are the
  // only filters, so a shelf, shelf exclusion or Downloadable kept from before
  // 0.243 (which nothing there shows) doesn't apply.
  const { downloadable: onlyDownloadable, exclude } = filterQuery(view, search, narrow);
  // iPhone, portrait iPad and an upright Duo: covers, or the list of names (embre, 20 November).
  const phoneList = useNarrow(PHONE_LIST);
  const Layout = phoneList && view.layout !== "grid" ? PhoneList : { grid: BookGrid, list: BookList, compact: BookTable }[view.layout];
  /** An open stack's books, under a header with the way to its own page. */
  // A stack of books and documents counts items (embre, 30 November).
  const fanWords = (books: BookPreview[]) => {
    const mixed = new Set(books.map((book) => kindOf(book.format))).size > 1;
    return books.length === 1 ? words.one : mixed ? "items" : words.many;
  };
  const fanOf = (name: string) => {
    if (!(name in fanned)) return null;
    const books = fanned[name];
    return (
      <>
        <div className="series-fan-head">
          <span className="series-fan-name">{name}</span>
          {books && <span className="muted num">{books.length.toLocaleString()} {fanWords(books)}</span>}
          <button type="button" className="btn btn-quiet btn-small series-fan-open" onClick={() => goToSeries(name)}>
            {albums ? "Open album" : "Open series"} <Icon name="chevronRight" size={14} />
          </button>
          <button type="button" className="icon-btn icon-btn-s" aria-label={`Fold ${name}`} title="Fold" onClick={() => toggleFan(name)}>
            <Icon name="chevronUp" size={16} />
          </button>
        </div>
        {books ? <Layout books={books} actions={actions} selection={selection} showStatus inSeries={name} /> : <div className="library-loading series-fan-loading" aria-busy="true" aria-label={`Opening ${name}`} />}
      </>
    );
  };
  // Series stay stacked while choosing: a stack is chosen whole.
  // In Music an album is always one stack: grouping songs as an album means
  // seeing them as one item (embre, 20 November).
  const albums = kind === "audiobooks" && view.audioType === "music";
  const groupSeries = (albums || view.seriesGrouping !== "individual") && !seriesBack && !scope?.oneSeries;
  const inSeries = !!seriesBack;
  const seriesName = inSeries ? view.series[0] : undefined;
  // Opening a pinned series leaves the Pinned view, so the series' own books show.
  useEffect(() => {
    if (seriesName) setShowPinned(false);
  }, [seriesName]);
  const [seriesTotal, setSeriesTotal] = useState<{ name: string; count: number } | null>(null);
  useEffect(() => {
    if (!seriesName) return;
    let current = true;
    void api.getLibrary({ kind, shelf: "all", sort: "series", search: null, formats: [], location: null, series: [seriesName], page: 0, pageSize: 1, omitFacets: true })
      .then((data) => { if (current) setSeriesTotal({ name: seriesName, count: data.total }); }, () => { if (current) setSeriesTotal(null); });
    return () => { current = false; };
  }, [seriesName, kind, refreshKey, reload]);
  const separatePins = (kind === "books" || kind === "audiobooks") && !inSeries && !scope;
  const pinnedFirst = !inSeries;
  const pinned = separatePins ? false : undefined;
  const query = {
    // The same filters the counts beside the page's switch use.
    ...filterQuery(view, search, narrow),
    sort: view.sort,
    reverse: view.reverse,
    // A compendium holds books, documents and audio alike.
    kind: scope ? undefined : kind,
    paired,
    audioType: scope ? undefined : view.audioType,
    pinnedFirst: scope ? false : pinnedFirst,
    pinned: scope ? undefined : pinned,
    ids: scope?.ids,
    groupSeries,
    mixSeries: groupSeries && (view.seriesGrouping === "mixed" || (albums && view.seriesGrouping === "individual")),
    omitFacets: true,
    seriesCoverChoices: coverChoices,
  };
  const queryKey = JSON.stringify(query);
  // The filters, shelf and sort without the search: books asked for under other
  // filters are never shown under these ones while the new list comes (embre,
  // 3 December: Downloaded showed the series looked at before). A new search
  // keeps the last list up while typing.
  const filterKey = JSON.stringify({ ...query, search: null });
  /** The page's filters for its pins: all but Downloaded and Downloadable. */
  const pinQuery = { ...query, location: null, downloadable: false };
  const queryNow = useRef(queryKey);
  queryNow.current = queryKey;
  // A new search, filter, sort or page folds every stack back.
  useEffect(() => setFanned({}), [queryKey, view.page]);
  // A change to the library (a book marked read, a favourite, an edit elsewhere) refreshes
  // every open stack in place, keeping its books on screen until the new list arrives.
  const fannedNow = useRef(fanned);
  fannedNow.current = fanned;
  const refreshed = useRef(false);
  useEffect(() => {
    if (!refreshed.current) {
      refreshed.current = true;
      return;
    }
    for (const name of Object.keys(fannedNow.current)) {
      void fanBooks(name).then(
        (books) => setFanned((f) => (name in f ? { ...f, [name]: books } : f)),
        () => {},
      );
    }
  }, [refreshKey, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  // Paged on a computer: each page is as many full rows as fit the window, with the
  // Pinned and Last read cards counted inside the first page (embre, 21 November).
  const libraryRoot = useRef<HTMLDivElement>(null);
  const [leadSlots, setLeadSlots] = useState(0);
  const [measured, setMeasured] = useState(0);
  const fit = usePageFit(libraryRoot, view.layout, !endless, measured);
  const pageSize = endless ? PAGE_SIZE : fit;
  const slots = endless ? 0 : leadSlots;
  const requestKey = queryKey + ":" + (endless ? 0 : `${view.page}:${pageSize}:${slots}`);
  const inFlight = useRef(false);
  const pendingRequest = useRef<(() => void) | null>(null);
  const previousSearch = useRef(query.search);
  // Which series still have books to download here, and which have books on this device:
  // a series' Download and Remove download are greyed out when there's nothing for them to do
  // (embre, 20 November). Whole series, whatever the filters show.
  const [seriesHere, setSeriesHere] = useState<{ toGet: Set<string>; here: Set<string> } | null>(null);
  useEffect(() => {
    let current = true;
    const named = async (location: "on_device" | "cloud_only") => {
      const found = new Set<string>();
      for (let p = 0; ; p++) {
        const got = await api.getLibrary({
          kind, shelf: "all", sort: "series", search: null, formats: [], location, audioType: view.audioType,
          groupSeries: true, mixSeries: true, page: p, pageSize: 200, omitFacets: true,
        });
        // A series with one book there shows as that book, so any book in a series counts.
        for (const b of got.books) if (b.series?.trim()) found.add(b.series.trim().toLowerCase());
        if (got.page < p || (got.page + 1) * got.pageSize >= got.total) break;
      }
      return found;
    };
    // The app answers in one quick look; the web version and preview look through their own lists.
    const looked = api.seriesHere
      ? api.seriesHere(kind, view.audioType ?? null).then(({ toGet, here }) => [new Set(toGet), new Set(here)] as const)
      : Promise.all([named("cloud_only"), named("on_device")]);
    void looked.then(
      ([toGet, here]) => { if (current) setSeriesHere({ toGet, here }); },
      () => { if (current) setSeriesHere(null); },
    );
    return () => { current = false; };
  }, [kind, view.audioType, refreshKey, reload]);
  const canGetSeries = (name: string) => !seriesHere || seriesHere.toGet.has(name.trim().toLowerCase());
  const hasSeriesHere = (name: string) => !seriesHere || seriesHere.here.has(name.trim().toLowerCase());

  useEffect(() => {
    let current = true;
    // Resonance's counts and filter lists are for the tab showing (Audiobooks, Podcasts…).
    void api.getLibrary({ kind: scope ? undefined : kind, shelf: "all", sort: "recently_added", search: null, formats: [], location: null, audioType: scope ? undefined : view.audioType, ids: scope?.ids, page: 0, pageSize: 1 })
      .then((data) => { if (current) setFacets(data); }, () => undefined);
    void seriesPinsHere?.().then((names) => {
      if (current) setPinnedSeries(names);
    }, () => undefined);
    return () => { current = false; };
  }, [kind, view.audioType, refreshKey, reload, scope?.ids]);

  useEffect(() => {
    let current = true;
    let scheduled = false;
    let indicator: number | undefined;
    setSearching(false);
    const wait = previousSearch.current !== query.search && !!query.search;
    previousSearch.current = query.search;
    const run = () => {
      if (!current) return;
      inFlight.current = true;
      if (query.search) indicator = window.setTimeout(() => { if (current) setSearching(true); }, 180);
      const fresh = libraryReadTicket();
      const results = api.getLibrary({ ...query, page: endless ? 0 : view.page, pageSize, leadSlots: slots }, true).then(
        (data) => {
          if (!current || !fresh()) return;
          window.clearTimeout(indicator);
          loadedView.current = requestKey;
          setLoad({ state: "ready", data, key: filterKey });
          setSearching(false);
        },
        (error: unknown) => {
          if (!current || !fresh()) return;
          setSearching(false);
          window.clearTimeout(indicator);
          setLoad({ state: "error", message: String(error) });
        },
      );
      const pinnedRequests: Promise<unknown>[] = [];
      if (separatePins && view.tab !== "collections") {
        // Pins stay pinned whether their books are downloaded or in the cloud
        // (embre, 28 December): the Downloaded and Downloadable filters pass them by.
        pinnedRequests.push(api.getLibrary({ ...pinQuery, pinned: true, groupSeries: false, page: 0, pageSize: 200 })
          .then((data) => { if (current) setPins(data.books.filter((book) => book.pinnedAt)); }, () => { if (current) setPins([]); }));
        const matching = pinnedSeries.filter((name) => !query.series.length || query.series.some((value) => value.toLowerCase() === name.toLowerCase()));
        if (matching.length) pinnedRequests.push(api.getLibrary({
          ...pinQuery, pinned: undefined, pinnedFirst: false, groupSeries: true, mixSeries: false, series: matching, page: 0, pageSize: 200,
        }).then((data) => { if (current) setPinnedStacks(data); }, () => { if (current) setPinnedStacks(null); }));
        else setPinnedStacks(null);
      }
      void Promise.all([results, ...pinnedRequests]).finally(() => {
        inFlight.current = false;
        const next = pendingRequest.current;
        pendingRequest.current = null;
        next?.();
      });
    };
    const submit = () => {
      if (scheduled) return;
      scheduled = true;
      if (inFlight.current) pendingRequest.current = run;
      else run();
    };
    const timer = wait ? window.setTimeout(submit, 150) : undefined;
    if (!wait) submit();
    window.addEventListener("tbv:submit-library-search", submit);
    return () => {
      current = false;
      window.clearTimeout(timer);
      window.clearTimeout(indicator);
      window.removeEventListener("tbv:submit-library-search", submit);
      if (pendingRequest.current === run) pendingRequest.current = null;
    };
  }, [requestKey, pinnedSeries, separatePins, refreshKey, reload]);

  // A new search, filter, shelf or sort starts the phone's list from the top.
  useEffect(() => {
    setPages(1);
    setLater([]);
    loadingMore.current = false;
  }, [queryKey, endless]);

  // The later pages come again after a change (a book moved shelf, say), so the list keeps its place.
  useEffect(() => {
    if (!endless || pages < 2) return;
    let current = true;
    loadingMore.current = true;
    const asked = queryKey;
    Promise.all(Array.from({ length: pages - 1 }, (_, i) => api.getLibrary({ ...query, page: i + 1, pageSize: PAGE_SIZE })))
      .then(
        // Pages asked for under other filters are dropped.
        (got) => current && asked === queryNow.current && setLater(got.filter((p, i) => p.page === i + 1)),
        () => {},
      )
      .finally(() => {
        if (current) loadingMore.current = false;
      });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endless, refreshKey, reload]);

  // The next page, once more of it is wanted.
  useEffect(() => {
    if (!endless || pages < 2 || later.length >= pages - 1) return;
    let current = true;
    loadingMore.current = true;
    const want = pages - 1;
    const asked = queryKey;
    api
      .getLibrary({ ...query, page: want, pageSize: PAGE_SIZE })
      .then(
        (p) => current && asked === queryNow.current && setLater((l) => (l.length === want - 1 && p.page === want ? [...l, p] : l)),
        () => {},
      )
      .finally(() => {
        loadingMore.current = false;
      });
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endless, pages, later.length]);
  useEffect(() => {
    if (view.tab !== "collections") return;
    let current = true;
    api.getCollections().then(
      (c) => current && setCollections(c),
      () => current && setCollections([]),
    );
    return () => {
      current = false;
    };
  }, [view.tab, refreshKey]);

  // Chosen books keep up with changes made to them, like a tag just added.
  useEffect(() => {
    if (load.state !== "ready") return;
    setSelected((s) => {
      if (!s || !load.data.books.some((b) => s.has(b.id))) return s;
      const next = new Map(s);
      load.data.books.forEach((b) => next.has(b.id) && next.set(b.id, b));
      return next;
    });
  }, [load]);
  // Pinned books come in their own list (the main one leaves them out), so they keep up from it.
  useEffect(() => {
    setSelected((s) => {
      if (!s || !pins.some((b) => s.has(b.id))) return s;
      const next = new Map(s);
      pins.forEach((b) => next.has(b.id) && next.set(b.id, b));
      return next;
    });
  }, [pins]);

  // Only books the search and filters show stay chosen: when they change,
  // chosen books they now leave out are let go, so changing many never
  // reaches a book you can't see.
  const chosenIds = useRef<string[]>([]);
  chosenIds.current = selected ? [...selected.keys()] : [];
  useEffect(() => {
    // A series' books are looked up again under the new search and filters.
    setStackBooks((m) => (m.size ? new Map() : m));
    const ids = chosenIds.current;
    if (!ids.length) return;
    let current = true;
    const chunks = Array.from({ length: Math.ceil(ids.length / 200) }, (_, i) => ids.slice(i * 200, i * 200 + 200));
    Promise.all(chunks.map((chunk) => api.getLibrary({ ...query, pinned: undefined, groupSeries: false, ids: chunk, page: 0, pageSize: 200 }))).then(
      (pages) => {
        if (!current) return;
        const shown = new Set<string>(pages.flatMap((p) => p.books.map((b) => b.id)));
        setSelected((s) => {
          if (!s || [...s.keys()].every((id) => shown.has(id))) return s;
          return new Map([...s].filter(([id]) => shown.has(id)));
        });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [queryKey, refreshKey, reload]); // eslint-disable-line react-hooks/exhaustive-deps

  // A new page starts at the top, like turning a page.
  useEffect(() => {
    if (!endless || inSeries) pageScroller(libraryRoot.current)?.scrollTo({ top: 0 });
  }, [view.page, endless, inSeries]);

  const first = load.state === "ready" && load.key === filterKey ? load.data : null;
  // On a phone, the first page with every later one loaded so far.
  const page = useMemo(
    () => (first && endless && later.length ? {
      ...first,
      books: [...first.books, ...later.flatMap((p) => p.books)],
      seriesCounts: Object.assign({}, first.seriesCounts, ...later.map((p) => p.seriesCounts)),
      seriesAuthors: Object.assign({}, first.seriesAuthors, ...later.map((p) => p.seriesAuthors)),
      seriesPublished: Object.assign({}, first.seriesPublished, ...later.map((p) => p.seriesPublished)),
      seriesCovers: Object.assign({}, first.seriesCovers, ...later.map((p) => p.seriesCovers)),
    } : first),
    [first, endless, later],
  );
  // Paged mode on a computer: swipes and wheel tilt turn the page (embre, 21 November).
  const pageTotal = page && !endless ? pageCount(page.total, page.pageSize, slots) : 1;
  usePageSwipe(libraryRoot, !endless && !narrow && pageTotal > 1, (step) => {
    const to = view.page + step;
    if (to >= 0 && to < pageTotal) onChange({ page: to });
  });
  // One series shown: its check for missing books (button up top, list under the books).
  // An album isn't a series: nothing is missing from it to look for.
  const checkedSeries = !isWeb && !isHome && !albums && view.tab !== "collections" && view.series.length === 1 ? view.series[0] : null;
  const seriesAuthor = page?.books[0]?.authors[0] ?? "";
  const seriesCheckState = useSeriesReview(checkedSeries, seriesAuthor, refreshKey + reload, () => setReload((n) => n + 1));
  const seriesCheck = checkedSeries ? seriesCheckState : null;
  useEffect(() => {
    if (restoreScroll == null || !first || loadedView.current !== requestKey || (endless && hasPendingScroll())) return;
    const id = requestAnimationFrame(() => {
      pageScroller(libraryRoot.current)?.scrollTo({ top: restoreScroll });
      onScrollRestored?.();
    });
    return () => cancelAnimationFrame(id);

    function hasPendingScroll() {
      const content = pageScroller(libraryRoot.current);
      if (!content || content.scrollHeight - content.clientHeight >= restoreScroll!) return false;
      if ((later.length + 1) * PAGE_SIZE >= first!.total) return false;
      if (!loadingMore.current) setPages((n) => Math.max(n, later.length + 2));
      return true;
    }
  }, [restoreScroll, first, later.length, endless, onScrollRestored, requestKey]);
  const hasMore = endless && loadedView.current === requestKey && page !== null && (later.length + 1) * PAGE_SIZE < page.total;

  // Genres, tags, formats and languages come from the books themselves: a
  // filter on one that no book has any more (its last book changed or went)
  // is dropped, so the lists never hold names the library doesn't.
  useEffect(() => {
    if (!facets) return;
    const change = gone(view, facets);
    if (change) onChange(change);
  }, [facets]); // eslint-disable-line react-hooks/exhaustive-deps

  // Near the end of the list, the next page loads.
  useEffect(() => {
    const target = end.current;
    if (!hasMore || !target || typeof IntersectionObserver !== "function") return;
    const watch = new IntersectionObserver(
      (seen) => {
        const near = seen.some((s) => s.isIntersecting);
        // The loading circle turns only while it's near enough to be seen
        // (battery, 6 December: it turned all the while below the list).
        target.classList.toggle("is-near", near);
        if (near && !loadingMore.current) setPages((n) => Math.max(n, later.length + 2));
      },
      { root: pageScroller(libraryRoot.current), rootMargin: "800px 0px" },
    );
    watch.observe(target);
    return () => watch.disconnect();
  }, [hasMore, later.length]);
  const filtered =
    view.formats.length > 0 || view.location !== null || view.tags.length > 0 || view.genres.length > 0 || view.languages.length > 0 || onlyDownloadable || view.authors.length > 0 || view.series.length > 0 || view.narrators.length > 0 || view.hideRead || view.onlyRead || view.ratings.length > 0 || excludeCount(exclude) > 0;
  /** Filters other than the Downloaded and Finished buttons. */
  const namesPicked =
    view.formats.length > 0 || view.tags.length > 0 || view.genres.length > 0 || view.languages.length > 0 || view.authors.length > 0 || view.series.length > 0 || view.narrators.length > 0 || view.ratings.length > 0 || excludeCount(exclude) > 0;
  const selection: Selection | null = selected && {
    has: (id) => selected.has(id),
    toggle: (book, range) => {
      if (pickRange(book, range)) return;
      setSelected((s) => {
        const next = new Map(s);
        if (next.has(book.id)) next.delete(book.id);
        else next.set(book.id, book);
        return next;
      });
    },
    hasSeries: (name) => {
      const books = stackBooks.get(name);
      return !!books?.length && books.every((b) => selected.has(b.id));
    },
    toggleSeries: (name, book, range) => {
      if (book && pickRange(book, range)) return;
      void chooseSeries([name], !selection?.hasSeries?.(name));
    },
  };
  /**
   * Shift: everything shown between the last book or series picked and this
   * one is chosen, series stacks whole. Says whether it was a range.
   */
  function pickRange(book: BookPreview, range?: BookPreview[]): boolean {
    const from = range?.findIndex((b) => b.id === lastPicked.current) ?? -1;
    const to = range?.findIndex((b) => b.id === book.id) ?? -1;
    lastPicked.current = book.id;
    if (!range || from < 0 || to < 0) return false;
    const between = range.slice(Math.min(from, to), Math.max(from, to) + 1);
    const names = [...new Set(between.flatMap((b) => stackOf(b) ?? []))];
    const single = between.filter((b) => !stackOf(b));
    if (names.length) void chooseSeries(names, true, single);
    else
      setSelected((s) => {
        const next = new Map(s);
        for (const b of single) next.set(b.id, b);
        return next;
      });
    return true;
  }
  /** Every book of these series (as the filters show them), chosen or let go together. */
  async function booksOfSeries(name: string): Promise<BookPreview[]> {
    return stackBooks.get(name) ?? seriesShown(name);
  }
  /** A series' books as the filters show them, asked for afresh. */
  async function seriesShown(name: string): Promise<BookPreview[]> {
    const found: BookPreview[] = [];
    for (let p = 0; ; p++) {
      // In series order, whatever the Archive is sorted by (embre, 6 December).
      const got = await api.getLibrary({ ...(pinnedHere(name) ? pinQuery : query), series: [name], sort: "series", reverse: false, pinned: undefined, pinnedFirst: false, groupSeries: false, page: p, pageSize: 200 });
      found.push(...got.books);
      if (got.page < p || (got.page + 1) * got.pageSize >= got.total) break;
    }
    return found;
  }
  /** A stack's books for its menu: those that match with a search or filter on, else the whole series. */
  function stackMembers(name: string): Promise<BookPreview[]> {
    return (searchOrFilterOn(query) || !!scope) ? seriesShown(name) : wholeSeries(name);
  }
  /** Every book of a stack, whatever search or filter is on. */
  async function wholeSeries(name: string): Promise<BookPreview[]> {
    const found: BookPreview[] = [];
    for (let p = 0; ; p++) {
      const got = await api.getLibrary({
        kind, shelf: "all", sort: "series", search: null, formats: [], location: null, audioType: query.audioType,
        series: [name], groupSeries: false, page: p, pageSize: 200, omitFacets: true,
      });
      found.push(...got.books);
      if (got.page < p || (got.page + 1) * got.pageSize >= got.total) break;
    }
    return found;
  }
  async function chooseSeries(names: string[], on: boolean, alsoBooks: BookPreview[] = []) {
    try {
      const lists = await Promise.all(names.map(async (n) => [n, await booksOfSeries(n)] as const));
      setStackBooks((m) => {
        const next = new Map(m);
        for (const [n, books] of lists) next.set(n, books);
        return next;
      });
      setSelected((s) => {
        const next = new Map(s ?? []);
        for (const b of [...lists.flatMap(([, books]) => books), ...alsoBooks]) {
          if (on) next.set(b.id, b);
          else next.delete(b.id);
        }
        return next;
      });
    } catch (e) {
      toast(`Couldn't choose that series: ${String(e)}`);
    }
  }
  /**
   * A series with one book in the library, or just one of its books on this
   * device, opens that book's page (which shows the rest of the series too);
   * any other series opens as a series.
   */
  const openStack = (name: string, openAsSeries: (name: string) => void) => {
    void seriesBooks(name).then(
      (books) => {
        const here = books.filter((b) => b.availability === "local");
        const only = books.length === 1 ? books[0] : here.length === 1 ? here[0] : null;
        if (only) showBookDetails(only.id);
        else openAsSeries(name);
      },
      () => openAsSeries(name),
    );
  };
  /** A book shown as its series' stack, or null for a book shown on its own. */
  const stackOf = (b: BookPreview) => (groupSeries && page?.seriesCounts?.[b.id] && b.series?.trim() ? b.series.trim() : null);
  // While choosing, a stack whose books are all chosen shows as chosen, such as a
  // series just made from the chosen books (embre, 28 November). Stacks are
  // looked at afresh after every change, since an edit can move books between them.
  useEffect(() => {
    if (!selected?.size || !page) return;
    const size = selected.size;
    const names = [...new Set(page.books.flatMap((b) => {
      const name = stackOf(b);
      return name && (page.seriesCounts?.[b.id] ?? 0) <= size ? [name] : [];
    }))];
    let current = true;
    void Promise.all(names.map(async (n) => [n, await seriesShown(n)] as const)).then(
      (lists) => current && setStackBooks(new Map(lists)),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [page]); // eslint-disable-line react-hooks/exhaustive-deps
  const chosen = selected ? [...selected.values()] : [];

  /** Chooses every book the current filters and search show, on every page. */
  const chooseAll = async () => {
    setBusy("Choosing…");
    try {
      const all = new Map(selected ?? []);
      for (let p = 0; ; p++) {
        const got = await api.getLibrary({ ...query, pinned: undefined, groupSeries: false, stackMembers: groupSeries, page: p, pageSize: 200 });
        got.books.forEach((b) => all.set(b.id, b));
        if (got.page < p || (got.page + 1) * got.pageSize >= got.total) break;
      }
      // The Last read card, when it shows outside the list.
      if (leadExtra) all.set(leadExtra.id, leadExtra);
      setSelected(all);
      setEverything(all.size);
      if (groupSeries) {
        // Every stack is chosen too, so its tick shows and choosing it again lets it go.
        const bySeries = new Map<string, BookPreview[]>();
        for (const b of all.values()) {
          const name = b.series?.trim();
          if (name) bySeries.set(name, [...(bySeries.get(name) ?? []), b]);
        }
        setStackBooks(bySeries);
      }
    } catch (e) {
      toast(`Couldn't choose them all: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };

  const none = !selected?.size;
  const pageAllChosen = !!page?.books.length && page.books.every((b) => {
    const name = stackOf(b);
    return name ? !!selection?.hasSeries?.(name) : selected?.has(b.id);
  });
  const [everything, setEverything] = useState<number | null>(null);
  /**
   * What can be done to several items at once. The same list is the
   * selection's Actions menu and a stack's right-click menu, so nothing is
   * only reachable by choosing first (embre, 20 November). `stack` names the
   * series or album when the books are a stack's.
   */
  type GroupAction = {
    label: string;
    icon?: MenuItem["icon"];
    hint?: string;
    danger?: boolean;
    /** Shown inside this submenu, as a book's menu has them (Add to, Reading status). */
    group?: { label: string; icon: MenuItem["icon"] };
    /** Ticked when it's true of every chosen book (Add to's places). */
    checked?: (books: BookPreview[]) => boolean;
    /** Add to's places: adding only and taking out only, for a series' menu, which can't show a tick. */
    takeOut?: { add: (books: BookPreview[]) => void; remove: (books: BookPreview[]) => void };
    /** Left out of a series' or album's own menu (a series has its own favourite). */
    bookOnly?: boolean;
    /** Uncategorized stack entries belong to Library; bulk selection ignores this. */
    sheetGroup?: "series" | "share" | "file";
    can?: (books: BookPreview[]) => boolean;
    run: (books: BookPreview[], stack?: string) => void;
  };
  /**
   * After an action on the chosen books, Select closes by itself (embre,
   * 1 December). Books it failed for stay chosen, to try again.
   */
  const finishChosen = (failed: BookPreview[] = []) =>
    setSelected((s) => (s === null ? s : failed.length ? new Map(failed.map((b) => [b.id, b])) : null));
  /**
   * Does the same to each book that isn't that way already, then closes the
   * selection and says how many really changed, in a few words (embre,
   * 1 December). Books already that way aren't written again, so they don't
   * sync for nothing. `said` gets the count, like "10 books".
   */
  const each = (needs: (book: BookPreview) => boolean, work: (book: BookPreview) => Promise<unknown>, said: (count: string) => string) =>
    async (books: BookPreview[]) => {
      const todo = books.filter(needs);
      const failed: BookPreview[] = [];
      let problem = "";
      for (const book of todo) {
        try {
          await work(book);
        } catch (e) {
          failed.push(book);
          problem ||= String(e).replace(/^Error: /, "");
        }
      }
      finishChosen(failed);
      setReload((n) => n + 1);
      favouritesChanged();
      const done = todo.length - failed.length;
      toast(!todo.length ? "Nothing to change." : done ? said(counted(todo, done)) + failedNote(failed.length) : problem);
    };
  const rateAll = (r: number | null) =>
    each((b) => (b.rating ?? null) !== r, (b) => api.setRating(b.id, r), (n) => (r ? `Rated ${n}.` : `Cleared the rating of ${n}.`));
  const listening = kind === "audiobooks";
  // The same "Add to" as a book's own menu, for many books at once (embre, 27 December).
  const addToGroup = { label: "Add to", icon: "collections" as const };
  const statusGroup = { label: "Mark as", icon: "checkCircle" as const };
  const audioGroup = { label: "Audio type", icon: "headphones" as const };
  /**
   * One of Add to's places for many books: ticked when every one is there, and
   * choosing it then takes them all out; otherwise it adds the ones not there yet.
   */
  const addToPlace = (label: string, there: (b: BookPreview) => boolean, set: (b: BookPreview, on: boolean) => Promise<unknown>, extra: Partial<GroupAction> = {}): GroupAction => {
    const add = (books: BookPreview[]) => void each((b) => !there(b), (b) => set(b, true), (n) => `Added ${n} to ${label}.`)(books);
    const remove = (books: BookPreview[]) => void each(there, (b) => set(b, false), (n) => `Took ${n} out of ${label}.`)(books);
    return {
      label, group: addToGroup, checked: (books) => books.length > 0 && books.every(there), takeOut: { add, remove }, ...extra,
      run: (books) => (books.length && books.every(there) ? remove(books) : add(books)),
    };
  };
  // Everything a book's own menu offers, for many books at once (embre, 20 November).
  const bookOptions: GroupAction[] = [
    { label: listening ? "Mark as listened" : "Mark as finished", group: statusGroup, can: (books) => books.some((b) => b.status !== "read"),
      run: each((b) => b.status !== "read", (b) => api.setBookStatus(b.id, "read"), (n) => `Marked ${n} as ${listening ? "listened" : "finished"}.`) },
    { label: listening ? "Mark as unplayed" : "Mark as unread", group: statusGroup, can: (books) => books.some((b) => b.status !== "unread"),
      run: each((b) => b.status !== "unread", (b) => api.setBookStatus(b.id, "unread"), (n) => `Marked ${n} as ${listening ? "unplayed" : "unread"}.`) },
    { label: "Mark as dropped", hint: "DNF Book", group: statusGroup, can: (books) => books.some((b) => b.status !== "dropped"),
      run: each((b) => b.status !== "dropped", (b) => api.setBookStatus(b.id, "dropped"), (n) => `Marked ${n} as dropped.`) },
    // A series has its own favourite, so Favourites stays out of a series' menu.
    addToPlace("Favourites", (b) => b.favorite, (b, on) => api.setFavorite(b.id, on), { bookOnly: true }),
    addToPlace("Queue Shelf", (b) => b.wantToRead, (b, on) => api.setWantToRead(b.id, on)),
    { label: "Collection…", group: addToGroup, run: (books) => askAddToCollection(books, finishChosen) },
    ...(listening && api.setAudioType
      ? ([["audiobook", "Audiobook"], ["podcast", "Podcast"], ["music", "Music"], ["other", "Other"]] as const).map(
          ([type, label]): GroupAction => ({
            label, group: audioGroup, can: (books) => books.some((b) => (b.audioType ?? "audiobook") !== type),
            run: each((b) => (b.audioType ?? "audiobook") !== type, (b) => api.setAudioType!(b.id, type), (n) => `Changed ${n} to ${label}.`),
          }),
        )
      : []),
  ];
  /** Puts grouped actions into their submenus, where the first of each group stood. */
  const withSubmenus = (entries: (MenuEntry & { group?: GroupAction["group"] })[]): MenuEntry[] => {
    const out: MenuEntry[] = [];
    const subs = new Map<string, MenuEntry[]>();
    for (const e of entries) {
      const group = e !== "divider" && "group" in e ? e.group : undefined;
      if (!group) { out.push(e); continue; }
      const { group: _, ...item } = e as MenuItem & { group?: unknown };
      if (!subs.has(group.label)) {
        const list: MenuEntry[] = [];
        subs.set(group.label, list);
        out.push({ label: group.label, icon: group.icon, submenu: list });
      }
      subs.get(group.label)!.push(item as MenuEntry);
    }
    return out;
  };
  const ask = (what: "delete" | "download") => (books: BookPreview[], stack?: string) => {
    setSeriesRemoval(stack ? { name: stack, books } : null);
    if (what === "download") void planDownloads(books);
    else setAsking(what);
  };
  const groupActions: (GroupAction | "divider")[] = [
    { label: "Edit info", icon: "edit", sheetGroup: "series", run: (books) => askEditDetails(books, finishChosen) },
    { label: "Find info online", icon: "search", sheetGroup: "series", run: (books) => askFetchManyDetails(books, finishChosen) },
    ...bookOptions,
    // Music albums: songs kept together, each still its own item (embre, 19 November).
    ...(kind === "audiobooks"
      ? [
          { label: "Group as album", icon: "layers", can: (books) => books.length > 1, run: (books) => askAlbum(books, false, finishChosen) } as GroupAction,
          { label: "Ungroup", icon: "close", sheetGroup: "series", can: (books) => books.some((b) => b.series), run: (books) => askAlbum(books.filter((b) => b.series), true, finishChosen) } as GroupAction,
        ]
      : []),
    { label: "Tags", icon: "tag", run: (books, stack) => { setSeriesRemoval(stack ? { name: stack, books } : null); setTagging(true); } },
    ...(kind !== "audiobooks" ? [{ label: "Send to e-reader", icon: "ereader", sheetGroup: "share", run: (books) => askSendToEreader(books, finishChosen) } as GroupAction] : []),
    ...(canSendWithLocalSend ? [{ label: "Share with Grimoire…", icon: "upload", sheetGroup: "share", run: (books) => askSendWithLocalSend(books, finishChosen) } as GroupAction] : []),
    ...(actions.sendToFriend ? [{ label: "Share to Oathkin", icon: "person", sheetGroup: "share", run: (books) => askOathkin(books, undefined, finishChosen) } as GroupAction] : []),
    ...(!isWeb && phoneChoiceShown()
      ? [
          { label: "Send to device", icon: "upload", sheetGroup: "share", run: (books) => actions.setPhoneWanted?.(books, true) } as GroupAction,
          { label: "Stop sharing", icon: "cloudOff", sheetGroup: "share", can: (books) => books.some((b) => b.phoneWanted), run: (books) => actions.setPhoneWanted?.(books.filter((b) => b.phoneWanted), false) } as GroupAction,
        ]
      : []),
    { label: "Download", icon: "download", sheetGroup: "file", can: (books) => books.some(downloadable),
      run: (books) => void downloads.download(async () => books).then((failed) => failed && finishChosen(failed)) },
    {
      label: "Remove download",
      icon: "cloudOff",
      sheetGroup: "file",
      can: (books) => books.some((b) => b.availability === "local" && b.inCloud),
      run: ask("download"),
    },
    { label: "Hide", icon: "eyeOff", run: (books) => askHide(books, () => { finishChosen(); setReload((n) => n + 1); }) },
    "divider",
    { label: "Delete", icon: "trash", sheetGroup: "file", danger: true, run: ask("delete") },
  ];
  /**
   * The chosen books' Actions, in the book menu's shape on every device (embre, 30 December):
   * a Books (Documents, Audiobooks) tab, a Library tab, and Rate, Download, Remove download
   * and Delete fixed at the foot.
   */
  const chosenMenu = (): BookMenuContent => {
    type Chosen = MenuItem & { group?: GroupAction["group"]; sheetGroup?: GroupAction["sheetGroup"] };
    const items = groupActions.flatMap((a): Chosen[] => a === "divider" ? [] : [{
      label: a.label,
      icon: a.checked?.(chosen) ? "check" : a.icon, hint: a.checked?.(chosen) ? "Take out" : a.hint, danger: a.danger,
      group: a.group, sheetGroup: a.sheetGroup,
      disabled: none || busy !== null || (a.can ? !a.can(chosen) : false),
      onSelect: () => a.run(chosen),
    }]);
    const strip = ({ sheetGroup: _, ...item }: Chosen) => item;
    const share = items.filter((i) => i.sheetGroup === "share").map(strip);
    const file = items.filter((i) => i.sheetGroup === "file").map(strip);
    const rating = rateHeading("Rate", null, (r) => void rateAll(r)(chosen));
    const first: MenuEntry[] = [
      ...items.filter((i) => i.sheetGroup === "series" || i.label === "Group as album").map(strip),
      ...(share.length ? [{ label: "Share", icon: "share" as const, submenu: share }] : []),
      // Find alike (embre, 21 November): a toolbar button on the computer; phones and iPads keep it here.
      ...(api.findAlike && narrow ? [{ label: "Find alike…", icon: "search" as const, onSelect: () => setFindingAlike(chosen) }] : []),
    ];
    const library = withSubmenus(items.filter((i) => !i.sheetGroup && i.label !== "Group as album").map(strip));
    const foot = caseMenu([...(none ? [] : [rating]), ...file.map((i) => (i.danger ? { ...i, label: "Delete…" } : i))]);
    const title = none ? `No ${words.many} selected` : `${selected?.size.toLocaleString()} selected`;
    const tab = words.many[0].toUpperCase() + words.many.slice(1);
    return {
      title, primaryTab: tab, book: caseMenu(first), library: caseMenu(library),
      desktopFooter: foot, mobileBook: [], mobileLibrary: [], file: [], footer: foot,
    };
  };
  const chosenSheet = (): MobileBookMenuContent => {
    const content = chosenMenu();
    return { title: content.title, primarySection: content.primaryTab, book: content.book, library: content.library, file: [], footer: content.footer };
  };

  /** Removes downloads or deletes, one book at a time. */
  const changeChosen = async (what: "delete" | "download") => {
    const plan = downloadPlan;
    const list = what === "download" ? plan?.books ?? [] : seriesRemoval?.books ?? chosen;
    setAsking(null);
    setSeriesRemoval(null);
    setDownloadPlan(null);
    const verb = { delete: "Deleting", download: "Removing downloads" }[what];
    const work = { delete: api.deleteBook, download: api.removeDownload }[what];
    const failed: BookPreview[] = [];
    let freed = 0;
    for (let i = 0; i < list.length; i++) {
      setBusy(`${verb}: ${i + 1} of ${list.length}…`);
      try {
        await work(list[i].id);
        freed += plan?.sizes[list[i].id] ?? 0;
      } catch {
        failed.push(list[i]);
      }
    }
    setBusy(null);
    finishChosen(failed);
    setReload((n) => n + 1);
    // Only what really changed, in a few words (embre, 1 December).
    const done = list.length - failed.length;
    const n = counted(list, done);
    toast(
      what === "download"
        ? `Removed ${done === 1 ? "1 download" : `${done.toLocaleString()} downloads`}.${freed ? ` Freed ${formatBytes(freed)}.` : ""}${failedNote(failed.length)}`
        : `Deleted ${n}.${failedNote(failed.length)}`,
    );
  };

  // The last thing read (the Archive) or listened to (Resonance, which passes its own for the tab)
  // leads the first page, marked, and stays in its own place too (embre, 20 November).
  const [ownLead, setOwnLead] = useState<BookPreview | null>(null);
  useEffect(() => {
    if (lead !== undefined) return;
    let current = true;
    // The book read last, whatever the Downloaded, Downloadable and Finished
    // filters show: an activity card, not the list's first book. A finished book
    // stays; a dropped one doesn't (embre, 28 December).
    void api.getLibrary({ kind, shelf: "all", sort: "recently_opened", search: null, formats: [], location: null, skipDropped: true, page: 0, pageSize: 1, omitFacets: true })
      .then((got) => { if (current) setOwnLead(got.books.find((b) => b.lastOpenedAt) ?? null); }, () => { if (current) setOwnLead(null); });
    return () => { current = false; };
  }, [kind, lead === undefined, refreshKey, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const leadBook = lead === undefined ? ownLead : lead;
  // Privacy mode › Hide reading activity leaves out the Last read / Last listened card.
  // Whatever the sort, its direction, or the Downloaded and Finished filters, the last
  // book read leads (embre, 5 December and 28 December); only a search or names picked
  // in the filter (a list asked for by name) leave it out.
  // A compendium has no "Last read" card of its own: its books show once, in its order.
  const leadHere = leadBook && !scope && !privacy.hideActivity && !inSeries && view.tab === "all" && !namesPicked && !search.trim() ? leadBook : null;
  // The Last read card shows whatever the filters and pins, so when its book isn't in the list
  // it's one more card: counted, and chosen by Select all (embre, 30 December).
  const [leadOutside, setLeadOutside] = useState(false);
  useEffect(() => {
    if (!leadHere) return setLeadOutside(false);
    let current = true;
    void api.getLibrary({ ...query, groupSeries: false, ids: [leadHere.id], page: 0, pageSize: 1, omitFacets: true })
      .then((got) => { if (current) setLeadOutside(!got.books.length); }, () => undefined);
    return () => { current = false; };
  }, [leadHere?.id, queryKey, refreshKey, reload]); // eslint-disable-line react-hooks/exhaustive-deps
  const leadExtra = leadHere && leadOutside ? leadHere : null;
  /** What the list counts: its own books, plus the Last read card when that's one more. */
  const shownTotal = page ? page.total + (leadExtra ? 1 : 0) : null;
  // Books a search or filter hides are let go from the choice, so this many means all of them.
  // A pinned Last read book is already among the pins.
  const matchingBooks = (page?.total ?? 0) + pins.length + (leadExtra && !pins.some((b) => b.id === leadExtra.id) ? 1 : 0);
  // Stacked series count once in the total, so "all" is the number of books "Select all" found.
  const libraryAllChosen = groupSeries
    ? everything !== null && everything > 0 && (selected?.size ?? 0) >= everything
    : matchingBooks > 0 && (selected?.size ?? 0) >= matchingBooks;
  const firstPage = endless || (page?.page ?? 0) === 0;
  const leadCard: LeadCard | undefined = leadHere && firstPage && page
    // A finished one says so instead (embre, 6 December).
    ? { book: leadHere, label: leadHere.status === "read" ? "Finished" : kind === "audiobooks" ? "Last listened" : "Last read" }
    : undefined;
  // The Last read book moves to the front instead of showing twice (embre,
  // 12 December); a series stack it's part of stays where it is.
  const shownBooks = (page?.books ?? []).filter((b) => !leadHere || b.id !== leadHere.id || (!!stackOf(b) && (page?.seriesCounts?.[b.id] ?? 0) > 1));
  // What the page shows now, for stepping through books in the details dialogs.
  liveNow.current = { selected, fanned, pins, shown: leadCard ? [leadCard.book, ...shownBooks.filter((b) => b.id !== leadCard.book.id)] : shownBooks };
  const firstShown = leadCard?.book.id ?? shownBooks[0]?.id ?? null;
  const pageReady = !!page;
  useEffect(() => {
    if (pageReady) onFirstShown?.(firstShown);
  }, [firstShown, pageReady]); // eslint-disable-line react-hooks/exhaustive-deps
  const pinCount = pins.length + (pinnedStacks?.books.length ?? 0);
  const pinnedCover = pins[0] ?? pinnedStacks?.books[0];
  const pinnedNames = (pinnedStacks?.books ?? []).flatMap((b) => (pinnedStacks?.seriesCounts?.[b.id] && b.series?.trim() ? [b.series.trim()] : []));
  // A pinned series with one book the filters keep shows as that book (Downloaded, say).
  const pinnedSingles = (pinnedStacks?.books ?? []).filter((b) => !pinnedStacks?.seriesCounts?.[b.id]);
  const pinnedAllChosen = pinCount > 0 && [...pins, ...pinnedSingles].every((b) => selected?.has(b.id)) && pinnedNames.every((n) => !!selection?.hasSeries?.(n));
  /** Every pinned book, and every book of every pinned series, as the filters show them (as choosing one stack does). */
  const choosePinned = async () => {
    setBusy("Choosing…");
    try {
      const lists = await Promise.all(pinnedNames.map(async (n) => [n, await booksOfSeries(n)] as const));
      setStackBooks((m) => {
        const next = new Map(m);
        for (const [n, books] of lists) next.set(n, books);
        return next;
      });
      setSelected((s) => {
        const next = new Map(s ?? []);
        for (const b of [...pins, ...pinnedSingles, ...lists.flatMap(([, books]) => books)]) next.set(b.id, b);
        return next;
      });
    } catch (e) {
      toast(`Couldn't choose them all: ${String(e)}`);
    } finally {
      setBusy(null);
    }
  };
  const pinnedCard: PinnedCard | undefined = separatePins && firstPage && view.tab !== "collections" && pinCount > 0 && pinnedCover
    ? { count: pinCount, cover: pinnedCover, onOpen: () => { setSelected(null); setShowPinned(true); } }
    : undefined;
  // The cards that lead the first page take its first places; every page counts them, so
  // later pages start where the first one stopped.
  const cardSlots = (separatePins && view.tab !== "collections" && pinCount > 0 && pinnedCover ? 1 : 0) + (leadHere ? 1 : 0);
  useEffect(() => setLeadSlots(cardSlots), [cardSlots]);
  // New books on screen: the page is measured again.
  useEffect(() => {
    if (load.state === "ready") setMeasured((n) => n + 1);
  }, [load, view.layout]);
  // The page size changed (a bigger window, another layout): stay with the books that were showing.
  const lastSize = useRef(pageSize);
  useEffect(() => {
    const was = lastSize.current;
    lastSize.current = pageSize;
    if (endless || was === pageSize || view.page === 0) return;
    const firstIndex = view.page * was - slots;
    onChange({ page: Math.floor((firstIndex + slots) / pageSize) });
  }, [pageSize]); // eslint-disable-line react-hooks/exhaustive-deps
  // Nothing pinned any more: back to the list.
  useEffect(() => {
    if (showPinned && pageReady && pinCount === 0) setShowPinned(false);
  }, [showPinned, pageReady, pinCount]);

  let body: React.ReactNode;
  if (load.state === "error") {
    body = (
      <div className="library-empty" role="alert">
        <h2>Your {kind === "documents" ? "documents" : "library"} couldn't be loaded</h2>
        <p className="muted">{load.message}</p>
        <button type="button" className="btn btn-primary" onClick={() => setReload((n) => n + 1)}>
          Try again
        </button>
      </div>
    );
  } else if (view.tab === "collections") {
    body = <CollectionsTab collections={collections} onOpenCollection={onOpenCollection} />;
  } else if (showPinned && !inSeries) {
    body = (
      <>
        <Layout books={pins} actions={actions} selection={selection} />
        {pinnedStacks && pinnedStacks.books.length > 0 && (
          <Layout books={pinnedStacks.books} actions={actions} selection={selection} seriesCounts={pinnedStacks.seriesCounts}
            seriesCovers={pinnedStacks.seriesCovers} seriesPublished={pinnedStacks.seriesPublished} seriesAuthors={pinnedStacks.seriesAuthors} onOpenSeries={narrow ? onOpenSeries && ((name) => openStack(name, onOpenSeries)) : toggleFan} fan={narrow ? undefined : fanOf} seriesMenu={seriesMenu} seriesSheet={seriesSheet} />
        )}
      </>
    );
  } else if (!page) {
    body = <div className="library-loading" aria-busy="true" aria-label="Loading your library" />;
  } else if (scope && page.total === 0 && !search.trim() && !filtered) {
    body = (
      <div className="library-empty">
        <h2>No books here yet</h2>
        {scope.empty && <p className="muted">{scope.empty}</p>}
      </div>
    );
  } else if (!scope && facets?.counts.all === 0) {
    body = (
      <div className="library-empty">
        <h2>No {words.many} yet</h2>
        <p className="muted">
          {kind === "documents"
            ? "PDF, Word and text files you import show up here, apart from your books. TBV keeps its own copy and never changes your files."
            : "Import the books you already have. TBV keeps its own copy and never changes your files."}
        </p>
        <div className="hero-actions">
          <button type="button" className="btn btn-primary" onClick={onImportBooks}>
            <Icon name="importFile" size={16} /> Import {words.many}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onImportFolder}>
            <Icon name="folder" size={16} /> Import a folder
          </button>
        </div>
      </div>
    );
  } else if (page.total === 0 && !pinnedCard && !leadHere) {
    body = (
      <div className="library-empty">
        <h2>Nothing matches</h2>
        <p className="muted">
          {search.trim() ? `No ${words.many} on this shelf match “${search.trim()}”.` : `No ${words.many} on this shelf yet.`}
          {filtered && " Filters are also narrowing the list."}
        </p>
        <div className="hero-actions">
          {search.trim() && (
            <button type="button" className="btn btn-quiet" onClick={onClearSearch}>
              Clear search
            </button>
          )}
          {filtered && (
            <button type="button" className="btn btn-quiet" onClick={() => onChange(NO_FILTERS)}>
              Clear filters
            </button>
          )}
          {view.tab !== "all" && (
            <button type="button" className="btn btn-quiet" onClick={() => onChange({ tab: "all" })}>
              Show all {words.many}
            </button>
          )}
        </div>
      </div>
    );
  } else {
    const noun: [string, string] = groupSeries ? ["item", "items"] : [words.one, words.many];
    const items = <Layout books={shownBooks} pinnedCard={pinnedCard} lead={leadCard} actions={actions} selection={selection} seriesCounts={groupSeries ? page.seriesCounts : undefined} seriesCovers={page.seriesCovers} seriesPublished={page.seriesPublished} seriesAuthors={page.seriesAuthors} seriesMenu={seriesMenu} seriesSheet={seriesSheet} showStatus={inSeries} inSeries={seriesName} onOpenSeries={narrow ? (name) => openStack(name, goToSeries) : toggleFan} fan={narrow ? undefined : fanOf} />;
    body = endless ? (
      <>
        {items}
        <div ref={end} className="library-end muted num">
          {hasMore ? <span className="library-more" aria-busy="true" aria-label={`Loading more ${words.many}`} /> : `${(shownTotal ?? page.total).toLocaleString()} ${(shownTotal ?? page.total) === 1 ? noun[0] : noun[1]}`}
        </div>
      </>
    ) : (
      <>
        {items}
        <Pagination noun={noun} page={page.page} pageSize={page.pageSize} lead={slots} total={page.total} onPage={(p) => onChange({ page: p })} />
      </>
    );
  }

  const page_ = (
    <div className="library" ref={libraryRoot}>
      <header className="library-head is-stacked">
        {scope?.back}
        {seriesBack && <button type="button" className="back-link" onClick={seriesBack}><Icon name="chevronLeft" size={14} /> Back to {words.title}</button>}
        {showPinned && !seriesBack && <button type="button" className="back-link" onClick={() => { setSelected(null); setShowPinned(false); }}><Icon name="chevronLeft" size={14} /> Back to {words.title}</button>}
        <div className="library-title-row">
          <h1 className="library-title">{inSeries ? view.series[0] : showPinned ? "Pinned" : (scope?.title ?? words.title)}</h1>
          {!showPinned && switcher}
          {sideways && !scope && !seriesBack && !showPinned && view.tab !== "collections" && (
            <span className="library-title-tools" ref={setTitleSlot} />
          )}
        </div>
        {showPinned && !seriesName && iphone && (
          // On an iPhone: the count with Select beside it (embre, 30 December).
          <div className="pinned-count-line">
            <span className="num">{pinCount.toLocaleString()} pinned</span>
            <button type="button" className={`pinned-select${selected ? " is-lit" : ""}`} aria-pressed={selected !== null}
              onClick={() => setSelected(selected ? null : new Map())}>
              {selected ? "Done" : "Select"} <Icon name="check" size={16} />
            </button>
          </div>
        )}
        {showPinned && !seriesName && !iphone && (
          <div className="settings-actions pinned-actions">
            {/* Choosing among the pinned books and series, as inside a series (embre, 20 November). */}
            <button type="button" className={`btn btn-quiet select-button${selected ? " is-lit" : ""}`} aria-pressed={selected !== null}
              onClick={() => setSelected(selected ? null : new Map())}>
              <Icon name="check" size={16} /> Select
            </button>
          </div>
        )}
        {seriesName && (
          <div className="settings-actions">
            {/* Choosing books inside a series, as on the main page (embre, 20 November). */}
            <button type="button" className={`btn btn-quiet select-button${selected ? " is-lit" : ""}`} aria-pressed={selected !== null}
              onClick={() => setSelected(selected ? null : new Map())}>
              <Icon name="check" size={16} /> Select
            </button>
            <button type="button" className="btn btn-quiet" disabled={!!busy || !canGetSeries(seriesName)} onClick={() => void downloadSeries(seriesName)}>Download</button>
            <button type="button" className="btn btn-quiet" disabled={!!busy || !hasSeriesHere(seriesName)} onClick={() => void askRemoveSeriesDownloads(seriesName)}>Remove download</button>
            {seriesCheck && <FindMissingButton state={seriesCheck} />}
            {!albums && <SeriesHeart name={seriesName} favourite={isFavouriteSeries(seriesName, favourites.series)} onChange={(on) => toggleSeriesFavourite(seriesName, on)} />}
          </div>
        )}
        {!seriesName && seriesCheck && (
          <div className="settings-actions">
            <FindMissingButton state={seriesCheck} />
          </div>
        )}
        {seriesName && seriesTotal?.name === seriesName && page && page.total < seriesTotal.count && (
          <div className="search-note">
            <span>{page.total} of {seriesTotal.count} {albums ? "songs" : "books"} shown</span>
            {onShowAllSeries && <button type="button" className="view-all" onClick={onShowAllSeries}>{albums ? "Show all songs in this album" : "Show all books in this series"}</button>}
          </div>
        )}
        {/* The counts live in Attunement › Account (embre, 28 November), leaving room for another row of books. */}
      </header>

      {isWeb && (
        <div className="segmented library-reach" role="radiogroup" aria-label="Which books to show">
          {[
            { on: false, label: "Full library" },
            { on: true, label: "Available to download" },
          ].map(({ on, label }) => (
            <button key={label} type="button" role="radio" aria-checked={view.downloadable === on} onClick={() => onChange({ downloadable: on, page: 0 })}>
              {label}
            </button>
          ))}
        </div>
      )}

      {!seriesBack && !showPinned && <LibraryToolbar
        view={view}
        listedLabel={scope?.listedLabel}
        allLabel={kind === "books" ? undefined : `All ${words.many}`}
        allowSeries={!albums && !scope?.oneSeries}
        continuous={scrollLibrary}
        pages={!endless && page ? { page: page.page, count: pageCount(page.total, page.pageSize, slots), onPage: (p) => onChange({ page: p }) } : null}
        onFindAlike={canFindAlike && !narrow ? () => setFindingAlike(selected ? [...selected.values()] : []) : undefined}
        onContinuous={narrow ? undefined : (enabled) => {
          changeSettings({ scrollLibrary: enabled });
          onChange({ page: 0 });
          pageScroller(libraryRoot.current)?.scrollTo({ top: 0 });
        }}
        selecting={selected !== null}
        onSelecting={(on) => setSelected(on ? new Map() : null)}
        total={shownTotal}
        noun={{ one: words.one, many: words.many }}
        onChange={onChange}
        titleSlot={titleSlot}
      />}

      {selected && view.tab !== "collections" && (
        <div className="select-bar" role="toolbar" aria-label={`Change many ${words.many}`}>
          <span className="select-count">
            {selected.size ? `${selected.size.toLocaleString()} selected` : `${narrow ? "Tap" : "Click"} ${words.many} to select them`}
          </span>
          {busy && <span className="select-count">{busy}</span>}
          <span className="select-actions">
            <button type="button" className="btn btn-quiet" aria-haspopup="dialog" aria-label={`Actions for the selected ${words.many}`}
              onClick={(e) => {
                const trigger = e.currentTarget;
                if (compactBookMenu()) return openMobileBookSheet(`Actions for the selected ${words.many}`, chosenSheet, trigger);
                const box = trigger.getBoundingClientRect();
                openContextMenuAt(box.left, box.bottom, `Actions for the selected ${words.many}`, [], chosenMenu, trigger);
              }}>
              Actions <Icon name="chevronDown" size={13} />
            </button>
            {/* The phone has no pages, so only "Select all" there. */}
            {!endless && !showPinned && (
              <label className="select-all">
                <input
                  type="checkbox"
                  checked={pageAllChosen}
                  disabled={!page?.books.length || busy !== null}
                  onChange={(e) => {
                    if (!page) return;
                    const on = e.target.checked;
                    const stacks = page.books.map(stackOf).filter((n): n is string => !!n);
                    const single = page.books.filter((b) => !stackOf(b));
                    void chooseSeries(stacks, on, single);
                  }}
                />
                Select page
              </label>
            )}
            <label className="select-all">
              <input
                type="checkbox"
                checked={showPinned ? pinnedAllChosen : libraryAllChosen}
                disabled={(showPinned ? !pinCount : !page?.total) || busy !== null}
                onChange={(e) => (e.target.checked ? void (showPinned ? choosePinned() : chooseAll()) : setSelected(new Map()))}
              />
              Select all
            </label>
            <button type="button" className="btn btn-quiet" disabled={none || busy !== null} onClick={() => setSelected(new Map())}>
              Deselect all
            </button>
          </span>
        </div>
      )}
      {findingAlike && <FindAlike kind={kind} from={findingAlike} onClose={() => setFindingAlike(null)} onChanged={() => setReload((n) => n + 1)} />}
      {asking && (
        <ConfirmDialog
          title={
            {
              // Only the downloads really here are counted (embre, 1 December).
              download: !downloadPlan ? "" : downloadPlan.books.length === 1 ? `Remove the download of “${downloadPlan.books[0].title}”?`
                : removeDownloadsTitle(downloadPlan.books.length),
              delete: seriesRemoval ? `Delete “${seriesRemoval.name}” (${counted(seriesRemoval.books)})?` :
                `Delete ${chosen.length === 1 ? `“${chosen[0].title}”` : counted(chosen)}?`,
            }[asking]
          }
          body={
            asking === "download"
              ? downloadBody(downloadPlan)
              : deleteWarning((seriesRemoval?.books ?? chosen).length > 1)
          }
          confirm={{ download: "Remove downloads", delete: "Delete" }[asking]}
          danger={asking !== "download"}
          onCancel={() => { setAsking(null); setSeriesRemoval(null); setDownloadPlan(null); }}
          onConfirm={() => void changeChosen(asking)}
        />
      )}
      {tagging && (
        <TagsDialog
          books={seriesRemoval?.books ?? chosen}
          onClose={(changed) => {
            setTagging(false);
            setSeriesRemoval(null);
            if (changed) {
              setReload((n) => n + 1);
              finishChosen();
            }
          }}
        />
      )}

      {search.trim() && view.tab !== "collections" && (
        <p className="search-note">
          Showing results for “{search.trim()}”
          <button type="button" className="view-all" onClick={onClearSearch}>
            Clear
          </button>
        </p>
      )}

      {view.tab !== "collections" && intro}


      {searching && <p className="muted library-searching" role="status">Searching…</p>}
      {coverPicker && <SeriesCoverPicker name={coverPicker} kind={kind} chosen={coverChoices[coverPicker.trim().toLowerCase()]}
        onChoose={(id) => { changeCover(coverPicker, id); setCoverPicker(null); }} onClose={() => setCoverPicker(null)} />}
      {downloads.feedback}
      <div className="library-body">
        {body}
      </div>
      {seriesCheck && checkedSeries && (
        <SeriesPanel
          name={checkedSeries}
          author={seriesAuthor}
          refreshKey={refreshKey + reload}
          onChanged={() => setReload((n) => n + 1)}
          state={seriesCheck}
          actions={actions}
        />
      )}
    </div>
  );
  // On a computer the Archive and Resonance have the side filter at the right
  // (embre, 5 December); the books scroll beside it and it folds away.
  const sided = !narrow && !seriesBack && !showPinned && view.tab !== "collections";
  if (!sided) return page_;
  const filtersOn = sideFilterCount(view);
  return (
    <div className={`side-filtered${sideFolded ? " is-folded" : ""}`}>
      <div className="side-filtered-main page-scroll">{page_}</div>
      {sideFolded ? (
        <div className="side-filter-rail">
          <button type="button" className="icon-btn" aria-label="Show the filter" title="Show the filter" onClick={() => foldSide(false)}>
            <Icon name="panelRight" size={18} />
            {filtersOn > 0 && <span className="tab-count num">{filtersOn}</span>}
          </button>
        </div>
      ) : (
        <SideFilter kind={kind} view={view} ids={scope?.ids} refreshKey={refreshKey + reload} onChange={onChange} onFold={() => foldSide(true)} onEdited={() => setReload((n) => n + 1)} />
      )}
    </div>
  );
}

const SIDE_FOLDED_KEY = "tbv.sideFilter.folded";

/** Whether the side filter was folded away on this computer. */
function readSideFolded(): boolean {
  try {
    return localStorage.getItem(SIDE_FOLDED_KEY) === "1";
  } catch {
    return false;
  }
}

/** A book that can be downloaded here: only in the cloud, or its file gone from here. */


const KNOWN_LISTS = ["formats", "tags", "genres", "languages"] as const;

/** The filters to keep when some of `view`'s names aren't in the library any more, or null when all are. */
export function gone(view: LibraryView, page: Pick<LibraryPage, (typeof KNOWN_LISTS)[number]>): Partial<LibraryView> | null {
  const change: Partial<LibraryView> = {};
  const exclude = { ...view.exclude };
  let changed = false;
  for (const list of KNOWN_LISTS) {
    const known = new Set(page[list].map((n) => n.toLowerCase()));
    const keep = (names: string[]) => names.filter((n) => known.has(n.toLowerCase()));
    const shown = keep(view[list]);
    const hidden = keep(view.exclude[list]);
    if (shown.length !== view[list].length) change[list] = shown;
    if (hidden.length !== view.exclude[list].length) exclude[list] = hidden;
    changed ||= shown.length !== view[list].length || hidden.length !== view.exclude[list].length;
  }
  if (!changed) return null;
  return { ...change, exclude, page: 0 };
}
