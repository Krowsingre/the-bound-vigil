import { usePageBack } from "../shell/pageBack";
import type { BackupSwap } from "../reader/backupBook";
import { collectionGrimoireEntries } from "../localsend/SendWithLocalSend";
import { libraryReadTicket } from "../lib/libraryRevision";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { sanctumEntry, useSanctumPicks } from "../home/sanctumCompendiums";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { api } from "../api";
import type {
  CollectionDetail,
  CollectionRef,
  CompendiumRef,
  CollectionSummary,
  CollectionsOverview,
  CoverRef,
  KindleSummary,
  SmartSummary,
} from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { CollectionCard, SeriesCard, SmartCard, SmartRow } from "./CollectionCards";
import { BookCover } from "../components/BookCover";
import { CollectionEditor } from "./CollectionEditor";
import { bookCount, deviceInfo, sameRef, SMART_INFO } from "./collectionInfo";
import { Badge } from "./badges";
import { CollectionPanel } from "./CollectionPanel";
import { CollectionView } from "./CollectionView";
import { openInDiscover } from "../browse/discoverQueue";
import { collectionDownloadEntries } from "./CollectionDownloads";
import { SERIES_NEWS_INFO, SeriesNewsView } from "./SeriesNewsView";
import { WATCH_NEWS_INFO, WatchNewsView } from "./WatchNewsView";
import { useWatch } from "../library/watchList";
import { matchCount, useLiveSeriesNews, useSeriesMatches } from "../library/seriesCheck";
import { KindleCard, KindleView, KINDLE_NAME } from "./KindleList";
import { KoboCard, KoboView, KOBO_NAME, useKoboLocked } from "./KoboList";
import { AdobeCard, AdobeView, ADOBE_NAME, useAdobeLocked } from "./AdobeList";
import { HiddenCard, HiddenView, useHiddenCount } from "../library/hidden";
import { KINDLE_CHANGED } from "../imports/KindleReview";
import { moved, useReorder } from "./useReorder";
import { useAppSettings } from "../settings/appSettings";
import { Stat } from "../home/Stat";
import { PageSwitch } from "../library/Library";
import { askOathkin } from "../library/SendToOathkin";
import { PHONE_SIDEWAYS, useIPhone, useNarrow } from "../lib/useNarrow";
import { ListCard } from "./CollectionCards";
import { coverKey, readCoverPicks, setCoverPick } from "./coverPicks";
import { matchesTerms, searchTerms } from "../lib/searchWords";

type Tab = "all" | "collections" | "reading_lists";
/** Compendium's two sides (embre, 2026-10-23): your compendiums, or series alone. */
type Side = "compendiums" | "series";
type Sort = "custom" | "name" | "size" | "rating" | "created" | "changed";
type SmartSort = "custom" | "name" | "size" | "rating";

const SORTS: { sort: Sort; label: string }[] = [
  { sort: "custom", label: "Your order" },
  { sort: "name", label: "Name, A to Z" },
  { sort: "size", label: "Most books" },
  { sort: "rating", label: "Highest rated" },
  { sort: "created", label: "Recently created" },
  { sort: "changed", label: "Recently changed" },
];

const SMART_SORTS: { sort: SmartSort; label: string }[] = [
  { sort: "custom", label: "Your order" },
  { sort: "name", label: "Name, A to Z" },
  { sort: "size", label: "Most books" },
  { sort: "rating", label: "Highest rated" },
];

/** Highest average rating first; collections with no rated books last. */
const byRating = (a: { rating: number | null }, b: { rating: number | null }) =>
  (b.rating ?? -1) - (a.rating ?? -1);

const PREFS_KEY = "tbv.collections.view";
/** Your order for the smart compendiums, kept with this device's settings. A
 * new name since the set changed in 1.23, so it starts in the usual order. */
const SMART_ORDER_KEY = "compendium.smartOrder";
const SIDE_KEY = "tbv.compendium.side";
const SMART_FOLDED_KEY = "tbv.compendium.smartFolded";
const DESK_TAB_KEY = "tbv.compendium.deskTab";
const PANEL_KEY = "tbv.compendium.panel";
type DeskTab = "smart" | "collections";

function readStored(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function store(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* just not remembered */
  }
}

interface Prefs {
  sort: Sort;
  /** Each sort turned round, by choosing it a second time (embre, 4 December). */
  reverse: boolean;
  smartSort: SmartSort;
  smartReverse: boolean;
  layout: "grid" | "list";
}

function readPrefs(): Prefs {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}");
    return {
      sort: SORTS.some((s) => s.sort === p.sort) ? p.sort : "custom",
      smartSort: SMART_SORTS.some((s) => s.sort === p.smartSort) ? p.smartSort : "custom",
      reverse: p.reverse === true,
      smartReverse: p.smartReverse === true,
      layout: p.layout === "list" ? "list" : "grid",
    };
  } catch {
    return { sort: "custom", reverse: false, smartSort: "custom", smartReverse: false, layout: "grid" };
  }
}

/** Your order for the smart collections, with any new kinds at the end. */
function orderSmart(list: SmartSummary[], saved: string[]): SmartSummary[] {
  const rank = (k: string) => {
    const i = saved.indexOf(k);
    return i < 0 ? saved.length + list.findIndex((s) => s.kind === k) : i;
  };
  return [...list].sort((a, b) => rank(a.kind) - rank(b.kind));
}

type Editing = { collection?: CollectionSummary; books: CoverRef[]; byRules?: boolean } | null;

/**
 * A smart list's covers, from its menu (embre, 11 December): its first books,
 * a random draw, or none. Choosing books is done from a book inside it.
 */
function coverMenu(ref: CollectionRef): MenuEntry[] {
  const key = coverKey(ref);
  if (!key) return [];
  const now = readCoverPicks()[key];
  const set = (pick: "none" | "random" | null) => setCoverPick(ref, pick);
  return [
    {
      label: "Covers",
      submenu: [
        { label: "Its first books", checked: now === undefined, onSelect: () => set(null) },
        { label: "Random", checked: now === "random", onSelect: () => set("random") },
        { label: "None", checked: now === "none", onSelect: () => set("none") },
        ...(Array.isArray(now) ? [{ label: "Chosen books", checked: true, disabled: true, onSelect: () => undefined }] : []),
      ],
    },
  ];
}

export function Collections({
  open,
  refreshKey,
  onOpen,
  onOpenBook,
  onChanged,
  onDiscover,
  backupSwap,
  search, kindleOpen, setKindleOpen, insideSearch, onClearInsideSearch, onList,
}: {
  /** What's typed in the top bar's search box: the collections are filtered by it. */
  search: string;
  kindleOpen: boolean;
  setKindleOpen: (open: boolean) => void;
  /** The top bar's search while a collection, series or list is open: it searches only
   *  that one, and is cleared on leaving it (embre, 4 December). */
  insideSearch: string;
  onClearInsideSearch: () => void;
  /** The Kobo or Adobe list is open (or neither), so the top bar searches only it. */
  onList: (list: string | null) => void;
  /** The collection shown full page, or null for the overview. */
  open: CompendiumRef | null;
  refreshKey: number;
  onOpen: (collection: CompendiumRef | null) => void;
  onOpenBook: (bookId: string) => void;
  onDiscover?: () => void;
  backupSwap?: BackupSwap | null;
  /** Something changed that other pages show (counts, Home's collections). */
  onChanged: () => void;
}) {
  const [overview, setOverview] = useState<CollectionsOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<CollectionRef | null>(null);
  const { shown: seriesNews } = useLiveSeriesNews(refreshKey);
  // Books to approve into a series are shown on Missing from your library too.
  const toApprove = matchCount(useSeriesMatches());
  const { news: watchNews } = useWatch();
  const [tab, setTab] = useState<Tab>("all");
  const [side, setSide] = useState<Side>(() => (readStored(SIDE_KEY) === "series" ? "series" : "compendiums"));
  const [smartFolded, setSmartFolded] = useState(() => readStored(SMART_FOLDED_KEY) !== "0");
  const changeSide = (next: Side) => {
    setSide(next);
    store(SIDE_KEY, next);
  };
  const foldSmart = () => {
    setSmartFolded(!smartFolded);
    store(SMART_FOLDED_KEY, smartFolded ? "0" : "1");
  };
  const [prefs, setPrefs] = useState(readPrefs);
  const [smartOrder, setSmartOrder] = useState<string[]>([]);
  const filter = search;
  const wide = useWide();
  const narrow = useNarrow();
  // A phone held sideways has the computer's Compendium (Smart Lists | Collections), and once the
  // row with New, Sort and the layouts scrolls away, those move up into the top bar, as in the
  // Archive (embre, 18 December).
  const sideways = useNarrow(PHONE_SIDEWAYS) && narrow;
  // An upright iPhone: embre's Compendium of 30 December, three tabs over one list.
  const iphone = useIPhone();
  const [tabsRow, setTabsRow] = useState<HTMLElement | null>(null);
  const [toolsTucked, setToolsTucked] = useState(false);
  const [headerEnd, setHeaderEnd] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHeaderEnd(sideways ? document.getElementById("header-page-end") : null);
    if (!sideways || !tabsRow || typeof IntersectionObserver === "undefined") {
      setToolsTucked(false);
      return;
    }
    const watch = new IntersectionObserver(([entry]) => setToolsTucked(!entry.isIntersecting));
    watch.observe(tabsRow);
    return () => watch.disconnect();
  }, [sideways, tabsRow]);
  // On a computer (embre, 11 December): Smart Lists | Collections, one at a time.
  const [deskTab, setDeskTab] = useState<DeskTab>(() => (readStored(DESK_TAB_KEY) === "collections" ? "collections" : "smart"));
  const changeDeskTab = (next: DeskTab) => {
    setDeskTab(next);
    store(DESK_TAB_KEY, next);
    // The side panel follows the tab, so it never shows a list from the other one.
    const first = next === "collections" ? overview?.collections.find(handMade) : undefined;
    setSelected(first ? { kind: "collection", id: first.id } : { kind: "smart", smart: "in_progress" });
  };
  // The side panel, shown or hidden with its button (embre, 11 December).
  const [panelShown, setPanelShown] = useState(() => readStored(PANEL_KEY) !== "0");
  const togglePanel = () => {
    setPanelShown(!panelShown);
    store(PANEL_KEY, panelShown ? "0" : "1");
  };
  const [editing, setEditing] = useState<Editing>(null);
  const [deleting, setDeleting] = useState<CollectionSummary | null>(null);
  // Merge into… (embre, 30 November): the collection merged away, and the one chosen to keep.
  const [merging, setMerging] = useState<CollectionSummary | null>(null);
  const [mergeInto, setMergeInto] = useState<string | null>(null);
  const toast = useToast();
  const { settings } = useAppSettings();
  const [kindle, setKindle] = useState<KindleSummary | null>(null);

  useEffect(() => {
    let current = true;
    const load = () => api.kindleSummary().then((k) => current && setKindle(k), () => undefined);
    void load();
    window.addEventListener(KINDLE_CHANGED, load);
    return () => {
      current = false;
      window.removeEventListener(KINDLE_CHANGED, load);
    };
  }, [refreshKey, reload]);
  // Opening another collection leaves the Kindle list, and locks Hidden again.
  useEffect(() => {
    if (open) {
      setKindleOpen(false);
      setHiddenOpen(false);
      setKoboOpen(false);
      setAdobeOpen(false);
    }
  }, [open]);
  // Locked by Kobo (embre, 30 November): the copy-protected Kobo books, which open in Kobo.
  const koboLocked = useKoboLocked(refreshKey + reload);
  const [koboOpen, setKoboOpen] = useState(false);
  // Locked by Adobe (embre, 30 November): books whose file carries Adobe's DRM.
  const adobeLocked = useAdobeLocked(refreshKey + reload);
  const [adobeOpen, setAdobeOpen] = useState(false);
  // The locked Hidden collection (embre, 21 November), shown once something is hidden.
  const hiddenCount = useHiddenCount(refreshKey + reload);
  const [hiddenOpen, setHiddenOpen] = useState(false);
  // Menus say Show in or Remove from Sanctum, so they're made again when that list changes.
  const sanctumPicks = useSanctumPicks();
  // The Hidden, Kobo and Adobe lists each search only themselves while open.
  const list = open ? null : hiddenOpen ? "hidden" : adobeOpen && adobeLocked ? "adobe" : koboOpen && koboLocked ? "kobo" : null;
  useEffect(() => onList(list), [list, onList]);
  // The phone's back chevron closes them too (embre, 30 December).
  usePageBack(list ? () => { setHiddenOpen(false); setAdobeOpen(false); setKoboOpen(false); } : null);
  useEffect(() => () => onList(null), [onList]);

  useEffect(() => {
    let current = true;
    const fresh = libraryReadTicket();
    api.getCollectionsOverview().then(
      (o) => {
        if (!current || !fresh()) return;
        setOverview(o);
        setError(null);
      },
      (e: unknown) => current && fresh() && setError(String(e)),
    );
    return () => {
      current = false;
    };
  }, [refreshKey, reload]);

  useEffect(() => {
    api.getSetting(SMART_ORDER_KEY).then(
      (json) => {
        try {
          const saved: unknown = JSON.parse(json ?? "[]");
          if (Array.isArray(saved)) setSmartOrder(saved.filter((k): k is string => typeof k === "string"));
        } catch {
          /* start from the usual order */
        }
      },
      () => undefined,
    );
  }, []);

  // Something is always selected for the side panel, so it's never blank: In progress
  // to start (embre, 21 November).
  useEffect(() => {
    if (!selected) setSelected({ kind: "smart", smart: "in_progress" });
  }, [selected]);

  const changePrefs = (change: Partial<Prefs>) =>
    setPrefs((p) => {
      const next = { ...p, ...change };
      try {
        localStorage.setItem(PREFS_KEY, JSON.stringify(next));
      } catch {
        /* just not remembered */
      }
      return next;
    });

  const changed = useCallback(() => {
    setReload((n) => n + 1);
    onChanged();
  }, [onChanged]);

  const edit = useCallback(async (collection: CollectionSummary) => {
    const detail = await api.getCollection({ kind: "collection", id: collection.id }).catch(() => null);
    setEditing({
      collection,
      books: (detail?.books ?? []).map(({ id, title, authors, coverPath }) => ({ id, title, authors, coverPath })),
    });
  }, []);

  const togglePin = useCallback(
    (c: CollectionSummary) =>
      api
        .updateCollection(c.id, { name: c.name, description: c.description, kind: c.kind, badge: c.badge, pinned: !c.pinned, rules: c.rules })
        .then(changed, (e: unknown) => toast(String(e))),
    [changed, toast],
  );

  // Sends the whole collection to an Oathkin, arriving as a new collection by its name.
  const share = useCallback(
    (c: CollectionSummary) =>
      void api.getCollection({ kind: "collection", id: c.id }).then(
        ({ books }) => (books.length ? askOathkin(books, c.name) : toast(`${c.name} has no books to send.`)),
        (e: unknown) => toast(String(e)),
      ),
    [toast],
  );
  const mergeable = useMemo(() => (overview?.collections ?? []).filter(handMade), [overview]);

  const menuFor = useCallback(
    (c: CollectionSummary): MenuEntry[] => [
      { label: "Open", onSelect: () => onOpen({ kind: "collection", id: c.id }) },
      { label: c.kind === "shelf" ? "Change picture or badge…" : "Edit…", icon: "edit", onSelect: () => void edit(c) },
      c.pinned
        ? { label: "Unpin from the top", onSelect: () => void togglePin(c) }
        : { label: "Pin to the top", onSelect: () => void togglePin(c) },
      ...(api.sendToFriend && c.kind !== "shelf" ? [{ label: "Share to Oathkin…", icon: "person" as const, onSelect: () => share(c) }] : []),
      ...collectionGrimoireEntries({ kind: "collection", id: c.id }, c.name, toast),
      ...sanctumEntry({ kind: "collection", id: c.id }),
      ...collectionDownloadEntries({ kind: "collection", id: c.id }, c.name),
      ...(api.mergeCollections && handMade(c) && mergeable.some((o) => o.id !== c.id)
        ? [{ label: "Merge into…", onSelect: () => (setMerging(c), setMergeInto(null)) }]
        : []),
      ...(c.kind === "shelf"
        ? []
        : (["divider", { label: "Delete…", icon: "trash", danger: true, onSelect: () => setDeleting(c) }] as MenuEntry[])),
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [edit, togglePin, onOpen, share, mergeable, sanctumPicks, toast],
  );
  const detailMenu = useCallback(
    (detail: CollectionDetail) => (detail.collection ? menuFor(detail.collection).slice(1) : []),
    [menuFor],
  );

  const confirmDelete = (c: CollectionSummary) =>
    api.deleteCollection(c.id).then(
      () => {
        setDeleting(null);
        toast(`Deleted ${c.name}. Its books are still in your library.`);
        if (selected?.kind === "collection" && selected.id === c.id) setSelected(null);
        if (open?.kind === "collection" && open.id === c.id) onOpen(null);
        changed();
      },
      (e: unknown) => toast(String(e)),
    );

  const confirmMerge = (from: CollectionSummary, keep: string) =>
    api.mergeCollections!(keep, from.id).then(
      (kept) => {
        setMerging(null);
        toast(`Merged ${from.name} into ${kept.name}. It holds ${kept.count} ${kept.count === 1 ? "book" : "books"} now.`);
        if (selected?.kind === "collection" && selected.id === from.id) setSelected({ kind: "collection", id: kept.id });
        if (open?.kind === "collection" && open.id === from.id) onOpen({ kind: "collection", id: kept.id });
        changed();
      },
      (e: unknown) => toast(String(e)),
    );

  const dialogs = (
    <>
      {editing && (
        <CollectionEditor
          collection={editing.collection}
          books={editing.books}
          startByRules={editing.byRules}
          devices={overview?.devices ?? []}
          onCancel={() => setEditing(null)}
          onSaved={(saved) => {
            setEditing(null);
            if (!editing.collection) {
              toast(
                saved.rules
                  ? `Made ${saved.name}. It holds ${saved.count} ${saved.count === 1 ? "book" : "books"} now and keeps up by itself.`
                  : `Made ${saved.name}. Add books from any book's … menu, or from the collection.`,
              );
              setSelected({ kind: "collection", id: saved.id });
            }
            changed();
          }}
        />
      )}
      {merging && (
        <ConfirmDialog
          title={`Merge ${merging.name} into…`}
          body={
            <>
              <p className="muted">The one you choose gets all the books of {merging.name}, which is then removed on every device.</p>
              <ul className="oathkin-choices" role="radiogroup" aria-label="Collection to keep">
                {mergeable
                  .filter((o) => o.id !== merging.id)
                  .map((o) => (
                    <li key={o.id}>
                      <label>
                        <input type="radio" name="merge-into" checked={mergeInto === o.id} onChange={() => setMergeInto(o.id)} />
                        <span>{o.name}</span>
                        <span className="muted">
                          {o.count} {o.count === 1 ? "book" : "books"}
                        </span>
                      </label>
                    </li>
                  ))}
              </ul>
            </>
          }
          confirm="Merge"
          confirmDisabled={!mergeInto}
          onCancel={() => setMerging(null)}
          onConfirm={() => mergeInto && void confirmMerge(merging, mergeInto)}
        />
      )}
      {deleting && (
        <ConfirmDialog
          title={`Delete ${deleting.name}?`}
          body="The collection goes on every device. The books in it stay in your library."
          confirm="Delete collection"
          danger
          onCancel={() => setDeleting(null)}
          onConfirm={() => void confirmDelete(deleting)}
        />
      )}
    </>
  );

  const q = filter.trim().toLocaleLowerCase();
  // Every word typed must be in the name, description or authors (embre, 18 December).
  const terms = searchTerms(q);
  const matches = (...texts: (string | null | undefined)[]) => matchesTerms(terms, ...texts);

  const hiddenCard = !!hiddenCount && tab !== "reading_lists" && matches("Hidden");
  const adobeCard = !!adobeLocked && adobeLocked.length > 0 && tab !== "reading_lists" && matches(ADOBE_NAME, "adobe acsm drm");
  const koboCard = !!koboLocked && koboLocked.length > 0 && tab !== "reading_lists" && matches(KOBO_NAME, "kobo");
  const kindleCard = !!kindle && kindle.total > 0 && (kindle.missing > 0 || kindle.removed > 0 || kindle.waiting > 0) && tab !== "reading_lists" && matches(KINDLE_NAME, "kindle amazon");

  const own = useMemo(() => {
    const list = (overview?.collections ?? []).filter(
      (c) =>
        (tab === "all" || (tab === "collections" && c.kind === "collection") || (tab === "reading_lists" && c.kind === "reading_list")) &&
        matches(c.name, c.description),
    );
    const sorters: Record<Sort, (a: CollectionSummary, b: CollectionSummary) => number> = {
      custom: () => 0,
      name: (a, b) => a.name.localeCompare(b.name),
      size: (a, b) => b.count - a.count || a.name.localeCompare(b.name),
      rating: (a, b) => byRating(a, b) || a.name.localeCompare(b.name),
      created: (a, b) => b.createdAt.localeCompare(a.createdAt),
      changed: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
    };
    const sorted = [...list].sort(sorters[prefs.sort]);
    if (prefs.reverse) sorted.reverse();
    // Pinned collections sit at the top whatever the sort, with the same card
    // as the rest (embre, 27 December).
    return [...sorted.filter((c) => c.pinned), ...sorted.filter((c) => !c.pinned)];
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [overview, tab, q, prefs.sort, prefs.reverse]);
  const smart = useMemo(() => {
    // Sent to device is gone from the computer (embre, 21 November); phones keep it until the mobile update.
    const list = (overview?.smart ?? []).filter((s) => !wide || s.kind !== "send_to_device");
    const sorted =
      prefs.smartSort === "name"
        ? [...list].sort((a, b) => SMART_INFO[a.kind].name.localeCompare(SMART_INFO[b.kind].name))
        : prefs.smartSort === "size"
          ? [...list].sort((a, b) => b.count - a.count)
          : prefs.smartSort === "rating"
            ? [...list].sort(byRating)
            : orderSmart(list, smartOrder);
    return prefs.smartReverse ? sorted.reverse() : sorted;
  }, [overview, prefs.smartSort, prefs.smartReverse, smartOrder, wide]);

  const reorderSmart = useReorder(
    smart.map((s) => s.kind),
    // Dragging only while your order runs the usual way.
    prefs.smartSort === "custom" && !prefs.smartReverse,
    (kind, to) => {
      const next = moved(
        smart.map((s) => s.kind as string),
        kind,
        to,
      );
      setSmartOrder(next);
      api.setSetting(SMART_ORDER_KEY, JSON.stringify(next)).catch((e: unknown) => toast(String(e)));
    },
  );

  // Your order covers every collection, so a move within a filtered view
  // lands next to the card it was dropped on.
  const reorderOwn = useReorder(
    own.map((c) => c.id),
    prefs.sort === "custom" && !prefs.reverse && !q,
    (id, to) => {
      if (!overview) return;
      // Pinned ones stay above the rest, so a card moves only among its own group.
      const pinned = !!own.find((c) => c.id === id)?.pinned;
      const top = own.filter((c) => c.pinned).length;
      to = pinned ? Math.min(to, top - 1) : Math.max(to, top);
      const target = own[to]?.id;
      const full = overview.collections.map((c) => c.id);
      const index = target ? full.indexOf(target) : full.length - 1;
      const order = moved(full, id, index);
      setOverview({ ...overview, collections: order.map((cid) => overview.collections.find((c) => c.id === cid)!) });
      api.moveCollection(id, index).then(changed, (e: unknown) => {
        toast(String(e));
        changed();
      });
    },
  );

  const series = (settings.showSeries ? (overview?.series ?? []) : []).filter(
    (s) => side === "series" && matches(s.name, ...s.authors),
  );

  const { shown: seriesShown, more } = useShownBit(series.length, `${side}/${q}`);

  if (hiddenOpen && !open)
    return (
      <HiddenView
        refreshKey={refreshKey + reload}
        search={insideSearch}
        onBack={() => setHiddenOpen(false)}
        onOpenBook={onOpenBook}
        onChanged={() => {
          setReload((n) => n + 1);
          onChanged();
        }}
      />
    );

  if (adobeOpen && !open && adobeLocked)
    return <AdobeView books={adobeLocked} filter={insideSearch} onBack={() => setAdobeOpen(false)} onOpenBook={onOpenBook} />;

  if (koboOpen && !open && koboLocked)
    return <KoboView books={koboLocked} filter={insideSearch} onBack={() => setKoboOpen(false)} />;

  if (kindleOpen && !open)
    return (
      <KindleView
        filter={insideSearch}
        onDiscover={onDiscover}
        onBack={() => setKindleOpen(false)}
        onChanged={() => {
          setReload((n) => n + 1);
          onChanged();
        }}
      />
    );

  if (open?.kind === "series_news")
    return (
      <SeriesNewsView
        key={open.focus ? `${open.focus.series}|${open.focus.bookId}` : open.tab ?? ""}
        search={insideSearch}
        tab={open.tab}
        focus={open.focus}
        onOpenBook={onOpenBook}
        onBack={() => onOpen(null)}
        onOpenSeries={(name) => onOpen({ kind: "series", name })}
        onChanged={() => {
          setReload((n) => n + 1);
          onChanged();
        }}
      />
    );

  if (open?.kind === "watch_news")
    return (
      <WatchNewsView
        search={insideSearch}
        onBack={() => onOpen(null)}
        onOpenLink={
          onDiscover
            ? (url) => {
                onDiscover();
                openInDiscover(url);
              }
            : undefined
        }
      />
    );

  if (open)
    return (
      <>
        <CollectionView
          collection={open}
          series={overview?.series ?? []}
          refreshKey={refreshKey + reload}
          menuFor={detailMenu}
          search={insideSearch}
          onClearSearch={onClearInsideSearch}
          onBack={() => onOpen(null)}
          onOpenBook={onOpenBook}
          backupSwap={open.kind === "smart" && open.smart === "in_progress" ? backupSwap : undefined}
          onOpenSeries={(name) => onOpen({ kind: "series", name })}
          onChanged={changed}
        />
        {dialogs}
      </>
    );

  if (error)
    return (
      <div className="collections-page">
        <div className="library-empty" role="alert">
          <h2>Your collections couldn't be loaded</h2>
          <p className="muted">{error}</p>
          <button type="button" className="btn btn-primary" onClick={() => setReload((n) => n + 1)}>
            Try again
          </button>
        </div>
      </div>
    );
  if (!overview) return <div className="collections-page library-loading" aria-busy="true" aria-label="Loading your collections" />;

  const counts = {
    collections: overview.collections.filter((c) => c.kind === "collection").length,
    reading_lists: overview.collections.filter((c) => c.kind === "reading_list").length,
    series: overview.series.length,
  };
  // Without room for the side panel, a click opens the collection straight away.
  // One click opens a collection; the side panel then shows it on the way back.
  const pick = (ref: CollectionRef) => {
    setSelected(ref);
    onOpen(ref);
  };
  const isSel = (ref: CollectionRef) => sameRef(selected, ref);

  if (!narrow || sideways || iphone) {
    // Your collections that fill themselves by rules are smart lists (embre, 11 December).
    const ruled = own.filter((c) => !!c.rules);
    const handOwn = own.filter((c) => !c.rules);
    const smartCount = smart.length + (overview.devices?.length ?? 0) + (seriesNews.length > 0 || toApprove > 0 ? 1 : 0) + (watchNews.length > 0 ? 1 : 0)
      + overview.collections.filter((c) => !!c.rules).length + (kindleCard ? 1 : 0) + (adobeCard ? 1 : 0) + (koboCard ? 1 : 0) + (hiddenCard ? 1 : 0);
    const compendiumCount = smartCount + overview.collections.filter((c) => !c.rules).length;
    const panel = panelShown && wide;
    // Clicks as in the Archive: with the side panel, one click shows it there and a
    // double click opens it; without the panel, one click opens it.
    const choose = (ref: CollectionRef) => (panel ? setSelected(ref) : pick(ref));
    const missingBySeries = new Map<string, number>();
    for (const n of seriesNews) missingBySeries.set(n.series.trim().toLowerCase(), (missingBySeries.get(n.series.trim().toLowerCase()) ?? 0) + 1);
    const layoutSwitch = (
      <div className="layout-switch" role="radiogroup" aria-label="Layout">
        {(
          [
            ["grid", "Grid", "grid"],
            ["list", "List", "list"],
          ] as const
        ).map(([value, label, icon]) => (
          <button key={value} type="button" role="radio" aria-checked={prefs.layout === value} aria-label={label} title={label}
            className={prefs.layout === value ? "is-active" : undefined} onClick={() => changePrefs({ layout: value })}>
            <Icon name={icon} size={16} />
          </button>
        ))}
      </div>
    );
    const panelButton = wide && (
      <button type="button" className={`toolbar-button${panelShown ? " is-lit" : ""}`} aria-pressed={panelShown}
        aria-label={panelShown ? "Hide the side panel" : "Show the side panel"} title={panelShown ? "Hide the side panel" : "Show the side panel"} onClick={togglePanel}>
        <Icon name="panelRight" size={16} />
      </button>
    );
    const sortMenu = deskTab === "smart" ? (
      <Menu
        label="Sort smart lists"
        className="toolbar-button"
        trigger={<><SortIcon reversed={prefs.smartReverse} /> <Icon name="chevronDown" size={12} /></>}
        items={() => sortEntries(SMART_SORTS.map((x) => ({ value: x.sort, label: x.label })), prefs.smartSort, prefs.smartReverse, (smartSort, smartReverse) => changePrefs({ smartSort, smartReverse }))}
      />
    ) : (
      <Menu
        label="Sort collections"
        className="toolbar-button"
        trigger={<><SortIcon reversed={prefs.reverse} /> <Icon name="chevronDown" size={12} /></>}
        items={() => sortEntries(SORTS.map((x) => ({ value: x.sort, label: x.label })), prefs.sort, prefs.reverse, (sort, reverse) => changePrefs({ sort, reverse }))}
      />
    );
    const ownCard = (c: CollectionSummary) => {
      const ref: CollectionRef = { kind: "collection", id: c.id };
      return (
        <CollectionCard key={c.id} collection={c} layout={prefs.layout} selected={isSel(ref)} menu={menuFor(c)}
          reorder={reorderOwn(c.id)} onSelect={() => choose(ref)} onOpen={() => onOpen(ref)} />
      );
    };
    const smartMatches = (name: string) => matches(name);
    const emptyNote = (what: string) => (
      <div className="library-empty collections-empty">
        <h2>Nothing matches</h2>
        <p className="muted">No {what} match “{filter.trim()}”.</p>
      </div>
    );
    let body: React.ReactNode;
    if (side === "series" && settings.showSeries) {
      body =
        series.length === 0 ? (
          q ? emptyNote("series") : (
            <div className="library-empty collections-empty">
              <h2>No series yet</h2>
              <p className="muted">Series appear here when your books say which series they belong to.</p>
            </div>
          )
        ) : prefs.layout === "list" ? (
          // The Series list as a table (embre, 11 December): what's in the Archive, and what's missing.
          <table className="series-table">
            <thead>
              <tr>
                <th scope="col">Series</th>
                <th scope="col" className="num">In Archive</th>
                <th scope="col" className="num">Missing</th>
              </tr>
            </thead>
            <tbody>
              {series.slice(0, seriesShown).map((x) => {
                const ref: CollectionRef = { kind: "series", name: x.name };
                const missing = missingBySeries.get(x.name.trim().toLowerCase()) ?? 0;
                return (
                  <tr key={x.name} className={isSel(ref) ? "is-selected" : undefined} onClick={() => choose(ref)} onDoubleClick={() => onOpen(ref)}>
                    <td>
                      <button type="button" className="series-table-name" onClick={(e) => { e.stopPropagation(); choose(ref); }} onDoubleClick={() => onOpen(ref)}>
                        {x.covers[0] ? <BookCover book={x.covers[0]} size="s" /> : <span className="cover cover-s" aria-hidden />}
                        <span>
                          <span className="series-table-title">{x.name}</span>
                          <span className="muted">{x.authors[0] ?? ""}</span>
                        </span>
                      </button>
                    </td>
                    <td className="num">{x.count.toLocaleString()}</td>
                    <td className="num">{missing ? missing.toLocaleString() : "—"}</td>
                  </tr>
                );
              })}
              {series.length > seriesShown && <tr ref={more as unknown as React.Ref<HTMLTableRowElement>} className="collection-more" aria-hidden />}
            </tbody>
          </table>
        ) : (
          <ul className="collection-cards collection-cards-grid">
            {series.slice(0, seriesShown).map((x) => {
              const ref: CollectionRef = { kind: "series", name: x.name };
              return <SeriesCard key={x.name} series={x} layout="grid" selected={isSel(ref)} onSelect={() => choose(ref)} onOpen={() => onOpen(ref)} />;
            })}
            {series.length > seriesShown && <li ref={more} className="collection-more" aria-hidden />}
          </ul>
        );
    } else if (deskTab === "smart") {
      const cards: React.ReactNode[] = [];
      // iPhone List = rows (embre's picture, 30 December); Grid = the cards, as on Collections.
      const rows = iphone && prefs.layout === "list";
      if (settings.showSmartCollections) {
        for (const x of smart) {
          const ref: CollectionRef = { kind: "smart", smart: x.kind };
          const info = SMART_INFO[x.kind];
          if (!smartMatches(info.name)) continue;
          if (rows) {
            cards.push(
              <SmartRow key={x.kind} badge={info.badge} name={info.name} meta={bookCount(x.count)} reorder={reorderSmart(x.kind)}
                menu={() => [{ label: "Open", onSelect: () => onOpen(ref) }, ...coverMenu(ref), ...sanctumEntry(ref), ...collectionGrimoireEntries(ref, info.name, toast), ...collectionDownloadEntries(ref, info.name)]}
                onOpen={() => pick(ref)} />,
            );
            continue;
          }
          cards.push(
            <ListCard key={x.kind} cref={ref} name={info.name} meta={bookCount(x.count)} description={info.description} covers={x.covers ?? []} count={x.count}
              layout={prefs.layout} selected={isSel(ref)} reorder={reorderSmart(x.kind)}
              menu={() => [{ label: "Open", onSelect: () => onOpen(ref) }, ...coverMenu(ref), ...sanctumEntry(ref), ...collectionGrimoireEntries(ref, info.name, toast), ...collectionDownloadEntries(ref, info.name)]}
              onSelect={() => choose(ref)} onOpen={() => onOpen(ref)} />,
          );
        }
        for (const d of overview.devices ?? []) {
          const ref: CollectionRef = { kind: "device", id: d.id, name: d.name, device: d.kind };
          const info = deviceInfo(ref);
          if (!smartMatches(info.name)) continue;
          if (rows) {
            cards.push(
              <SmartRow key={`device:${d.id}`} badge={info.badge} name={info.name} meta={bookCount(d.count)}
                menu={() => [{ label: "Open", onSelect: () => onOpen(ref) }, ...coverMenu(ref), ...sanctumEntry(ref), ...collectionGrimoireEntries(ref, info.name, toast), ...collectionDownloadEntries(ref, info.name)]}
                onOpen={() => pick(ref)} />,
            );
            continue;
          }
          cards.push(
            <ListCard key={`device:${d.id}`} cref={ref} name={info.name} meta={bookCount(d.count)} covers={d.covers ?? []} count={d.count}
              layout={prefs.layout} selected={isSel(ref)}
              menu={() => [{ label: "Open", onSelect: () => onOpen(ref) }, ...coverMenu(ref), ...sanctumEntry(ref), ...collectionGrimoireEntries(ref, info.name, toast), ...collectionDownloadEntries(ref, info.name)]}
              onSelect={() => choose(ref)} onOpen={() => onOpen(ref)} />,
          );
        }
        if ((seriesNews.length > 0 || toApprove > 0) && smartMatches(SERIES_NEWS_INFO.name)) {
          const go = () => onOpen(seriesNews.length ? { kind: "series_news" } : { kind: "series_news", tab: "approve" });
          if (rows) cards.push(
            <SmartRow key="series_news" badge={SERIES_NEWS_INFO.badge} name={SERIES_NEWS_INFO.name}
              meta={[bookCount(seriesNews.length), toApprove ? `${toApprove} for review` : ""].filter(Boolean).join(" · ")} onOpen={go} />,
          );
          else cards.push(
            <ListCard key="series_news" cref={null} name={SERIES_NEWS_INFO.name}
              meta={[bookCount(seriesNews.length), toApprove ? `${toApprove} for review` : ""].filter(Boolean).join(" · ")}
              description={SERIES_NEWS_INFO.description} covers={[]} missing={seriesNews.slice(0, 3).map((n) => ({ title: n.title, coverUrl: n.coverUrl }))}
              count={seriesNews.length} layout={prefs.layout} onSelect={go} onOpen={go} />,
          );
        }
        if (watchNews.length > 0 && smartMatches(WATCH_NEWS_INFO.name)) {
          const go = () => onOpen({ kind: "watch_news" });
          if (rows) cards.push(<SmartRow key="watch_news" badge={WATCH_NEWS_INFO.badge} name={WATCH_NEWS_INFO.name} meta={bookCount(watchNews.length)} onOpen={go} />);
          else cards.push(
            <ListCard key="watch_news" cref={null} name={WATCH_NEWS_INFO.name} meta={bookCount(watchNews.length)} description={WATCH_NEWS_INFO.description}
              covers={[]} missing={watchNews.slice(0, 3).map((n) => ({ title: n.title, coverUrl: n.coverUrl }))}
              count={watchNews.length} layout={prefs.layout} onSelect={go} onOpen={go} />,
          );
        }
      }
      cards.push(...ruled.map((c) => rows
        ? <SmartRow key={c.id} badge={c.badge ?? "sparkle"} name={c.name} meta={bookCount(c.count)} reorder={reorderOwn(c.id)} menu={() => menuFor(c)}
            onOpen={() => pick({ kind: "collection", id: c.id })} />
        : ownCard(c)));
      body = (
        <ul className={rows ? "smart-rows" : `collection-cards collection-cards-${prefs.layout}`}>
          {cards}
          {kindleCard && <KindleCard summary={kindle} layout={prefs.layout} onOpen={() => setKindleOpen(true)} />}
          {adobeCard && <AdobeCard books={adobeLocked} layout={prefs.layout} onOpen={() => { setKindleOpen(false); setKoboOpen(false); setAdobeOpen(true); }} />}
          {koboCard && <KoboCard books={koboLocked} layout={prefs.layout} onOpen={() => { setKindleOpen(false); setKoboOpen(true); }} />}
          {hiddenCard && <HiddenCard layout={prefs.layout} onOpen={() => { setKindleOpen(false); setHiddenOpen(true); }} />}
          {!q && !iphone && (
            <li className="collection-card collection-card-new">
              <button type="button" className="collection-card-open" onClick={() => setEditing({ books: [], byRules: true })}>
                <span className="new-plus" aria-hidden>+</span>
                <span>
                  <span className="collection-card-name">Make a smart list</span>
                  <span className="collection-card-meta">Books that match your rules, kept up by itself.</span>
                </span>
              </button>
            </li>
          )}
        </ul>
      );
    } else {
      body = handOwn.length === 0 && q ? emptyNote("collections") : (
        <ul className={`collection-cards collection-cards-${prefs.layout}`}>
          {handOwn.map(ownCard)}
          {!q && !iphone && (
            <li className="collection-card collection-card-new">
              <button type="button" className="collection-card-open" onClick={() => setEditing({ books: [] })}>
                <span className="new-plus" aria-hidden>+</span>
                <span>
                  <span className="collection-card-name">Create a new collection</span>
                  <span className="collection-card-meta">Organize your library your way.</span>
                </span>
              </button>
            </li>
          )}
        </ul>
      );
    }
    return (
      <div className={`collections-page compendium is-desk${sideways ? " is-sideways" : ""}`}>
        <div className="collections-layout">
          <div className="collections-main">
            {iphone ? (
              <>
                <header className="library-head is-stacked compendium-head iphone-compendium-head">
                  <h1 className="library-title">Compendium</h1>
                </header>
                {/* embre's iPhone Compendium (30 December): three tabs, then Sort | View | New. */}
                <div className="tabs iphone-compendium-tabs" role="tablist" aria-label="Smart Lists, Collections or Series">
                  {(
                    [
                      ["smart", "Smart Lists"],
                      ["collections", "Collections"],
                      ...(settings.showSeries ? [["series", "Series"] as const] : []),
                    ] as const
                  ).map(([value, label]) => {
                    const on = value === "series" ? side === "series" && settings.showSeries : (side === "compendiums" || !settings.showSeries) && deskTab === value;
                    return (
                      <button key={value} type="button" role="tab" aria-selected={on} className={`tab${on ? " is-active" : ""}`}
                        onClick={() => {
                          if (value === "series") changeSide("series");
                          else {
                            changeSide("compendiums");
                            changeDeskTab(value);
                          }
                        }}>
                        {label}
                      </button>
                    );
                  })}
                </div>
                <div className={`phone-tools iphone-compendium-tools${side === "series" && settings.showSeries ? " is-series" : ""}`} role="toolbar" aria-label="Sort, view and new">
                  {!(side === "series" && settings.showSeries) && (
                    <Menu
                      label={deskTab === "smart" ? "Sort smart lists" : "Sort collections"}
                      className="phone-tool"
                      trigger={<>Sort <Icon name="chevronDown" size={14} className="phone-tool-caret" /></>}
                      items={() => deskTab === "smart"
                        ? sortEntries(SMART_SORTS.map((x) => ({ value: x.sort, label: x.label })), prefs.smartSort, prefs.smartReverse, (smartSort, smartReverse) => changePrefs({ smartSort, smartReverse }))
                        : sortEntries(SORTS.map((x) => ({ value: x.sort, label: x.label })), prefs.sort, prefs.reverse, (sort, reverse) => changePrefs({ sort, reverse }))}
                    />
                  )}
                  <Menu
                    label="View"
                    className="phone-tool"
                    trigger={<>View <Icon name="chevronDown" size={14} className="phone-tool-caret" /></>}
                    items={() => (
                      [
                        ["grid", "Grid"],
                        ["list", "List"],
                      ] as const
                    ).map(([value, label]) => ({ label, ticked: prefs.layout === value, onSelect: () => changePrefs({ layout: value }) }))}
                  />
                  {!(side === "series" && settings.showSeries) && (
                    <button type="button" className="phone-tool" onClick={() => setEditing({ books: [], byRules: deskTab === "smart" })}>New</button>
                  )}
                </div>
              </>
            ) : (
              <>
            <header className="library-head is-stacked compendium-head">
              <div className="library-title-row">
                <h1 className="library-title">Compendium</h1>
                {settings.showSeries && (
                  <PageSwitch<Side>
                    label="Compendiums or series"
                    value={side}
                    options={[
                      { value: "compendiums", label: "Compendiums", count: compendiumCount },
                      { value: "series", label: "Series", count: overview.series.length },
                    ]}
                    onChange={changeSide}
                  />
                )}
              </div>
            </header>
            <div className="compendium-tabs-row" ref={setTabsRow}>
              {side === "compendiums" || !settings.showSeries ? (
                <div className="tabs compendium-tabs" role="tablist" aria-label="Smart Lists or Collections">
                  {(
                    [
                      ["smart", "Smart Lists"],
                      ["collections", "Collections"],
                    ] as const
                  ).map(([value, label]) => (
                    <button key={value} type="button" role="tab" aria-selected={deskTab === value} className={`tab${deskTab === value ? " is-active" : ""}`} onClick={() => changeDeskTab(value)}>
                      {label}
                    </button>
                  ))}
                </div>
              ) : <span />}
              {(() => {
                const controls = (
                  <div className={`toolbar-controls${toolsTucked ? " compendium-tucked" : ""}`}>
                    {(side === "compendiums" || !settings.showSeries) && (
                      <button type="button" className="btn btn-primary btn-small" onClick={() => setEditing({ books: [], byRules: deskTab === "smart" })}>
                        <Icon name="plus" size={14} /> New
                      </button>
                    )}
                    {(side === "compendiums" || !settings.showSeries) && sortMenu}
                    {layoutSwitch}
                    {panelButton}
                  </div>
                );
                return toolsTucked && headerEnd ? createPortal(controls, headerEnd) : controls;
              })()}
            </div>
              </>
            )}
            <section className="collections-section">{body}</section>
          </div>
          {selected && panel && (
            <CollectionPanel
              selected={selected}
              series={overview.series}
              refreshKey={refreshKey + reload}
              menuFor={detailMenu}
              onOpen={() => onOpen(selected)}
              onOpenBook={onOpenBook}
            />
          )}
        </div>
        {dialogs}
      </div>
    );
  }

  return (
    <div className="collections-page compendium">
      <header className="library-head is-stacked compendium-head">
        <div className="library-title-row">
          <h1 className="library-title">Compendium</h1>
          {settings.showSeries && (
            <PageSwitch<Side>
              label="Compendiums or series"
              value={side}
              options={[
                { value: "compendiums", label: "Compendiums" },
                { value: "series", label: "Series" },
              ]}
              onChange={changeSide}
            />
          )}
        </div>
        <div className="stats stats-5 library-stats">
          <Stat icon="squares" value={counts.collections} label="Collections" />
          <Stat icon="listNumber" value={counts.reading_lists} label="Reading lists" />
          {settings.showSeries && <Stat icon="layers" value={counts.series} label="Series" />}
        </div>
      </header>

      <div className="collections-layout">
        <div className="collections-main">
          {side === "series" && settings.showSeries ? (
            <section className="collections-section">
              {series.length === 0 ? (
                <div className="library-empty collections-empty">
                  {q ? (
                    <>
                      <h2>Nothing matches</h2>
                      <p className="muted">No series match “{filter.trim()}”.</p>
                    </>
                  ) : (
                    <>
                      <h2>No series yet</h2>
                      <p className="muted">Series appear here when your books say which series they belong to.</p>
                    </>
                  )}
                </div>
              ) : (
                <ul className={`collection-cards collection-cards-${prefs.layout}`}>
                  {series.slice(0, seriesShown).map((s) => {
                    const ref: CollectionRef = { kind: "series", name: s.name };
                    return (
                      <SeriesCard key={s.name} series={s} layout={prefs.layout} selected={isSel(ref)} onSelect={() => pick(ref)} onOpen={() => onOpen(ref)} />
                    );
                  })}
                  {series.length > seriesShown && <li ref={more} className="collection-more" aria-hidden />}
                </ul>
              )}
            </section>
          ) : (
            <>
          {!q && settings.showSmartCollections && (
            <section className="collections-section">
              <div className="section-head section-head-tools">
                <button type="button" className="section-fold" aria-expanded={!smartFolded} onClick={foldSmart}>
                  <h2>Smart Lists</h2>
                  <Icon name={smartFolded ? "chevronDown" : "chevronUp"} size={18} />
                </button>
                {!smartFolded && <Menu
                  label="Sort Smart Lists"
                  className="toolbar-button"
                  trigger={
                    <>
                      <SortIcon reversed={prefs.smartReverse} /> <Icon name="chevronDown" size={12} />
                    </>
                  }
                  items={() =>
                    sortEntries(SMART_SORTS.map((s) => ({ value: s.sort, label: s.label })), prefs.smartSort, prefs.smartReverse, (smartSort, smartReverse) =>
                      changePrefs({ smartSort, smartReverse }),
                    )
                  }
                />}
              </div>
              {!smartFolded && <ul className="smart-row">
                {smart.map((s) => {
                  const ref: CollectionRef = { kind: "smart", smart: s.kind };
                  return (
                    <SmartCard
                      key={s.kind}
                      smart={s}
                      selected={isSel(ref)}
                      reorder={reorderSmart(s.kind)}
                      menu={() => [{ label: "Open", onSelect: () => onOpen(ref) }, ...sanctumEntry(ref), ...collectionGrimoireEntries(ref, SMART_INFO[s.kind].name, toast), ...collectionDownloadEntries(ref, SMART_INFO[s.kind].name)]}
                      // With the side panel, one click shows a smart compendium there and a
                      // double-click opens it; your own collections open on one click (embre, 21 November).
                      onSelect={() => (wide ? setSelected(ref) : pick(ref))}
                      onOpen={() => onOpen(ref)}
                    />
                  );
                })}
                {/* Each other computer and phone, after Read (embre, 4 December). */}
                {(overview?.devices ?? []).map((d) => {
                  const ref: CollectionRef = { kind: "device", id: d.id, name: d.name, device: d.kind };
                  return (
                    <SmartCard
                      key={`device:${d.id}`}
                      smart={d}
                      info={deviceInfo(ref)}
                      menu={() => [{ label: "Open", onSelect: () => onOpen(ref) }, ...sanctumEntry(ref), ...collectionGrimoireEntries(ref, deviceInfo(ref).name, toast), ...collectionDownloadEntries(ref, deviceInfo(ref).name)]}
                      selected={isSel(ref)}
                      onSelect={() => (wide ? setSelected(ref) : pick(ref))}
                      onOpen={() => onOpen(ref)}
                    />
                  );
                })}
                {/* Only while it holds books (embre, 2 December); it opens on one click. */}
                {(seriesNews.length > 0 || toApprove > 0) && (
                  <li>
                    <button type="button" className="smart-card" onClick={() => onOpen(seriesNews.length ? { kind: "series_news" } : { kind: "series_news", tab: "approve" })} title={SERIES_NEWS_INFO.description}>
                      <Badge name={SERIES_NEWS_INFO.badge} size={20} />
                      <span className="smart-text">
                        <span className="smart-name">{SERIES_NEWS_INFO.name}</span>
                        <span className="smart-count">{[bookCount(seriesNews.length), toApprove ? `${toApprove} for review` : ""].filter(Boolean).join(" · ")}</span>
                      </span>
                    </button>
                  </li>
                )}
                {/* Coming soon too, while it holds books (embre, 4 December). */}
                {watchNews.length > 0 && (
                  <li>
                    <button type="button" className="smart-card" onClick={() => onOpen({ kind: "watch_news" })} title={WATCH_NEWS_INFO.description}>
                      <Badge name={WATCH_NEWS_INFO.badge} size={20} />
                      <span className="smart-text">
                        <span className="smart-name">{WATCH_NEWS_INFO.name}</span>
                        <span className="smart-count">{bookCount(watchNews.length)}</span>
                      </span>
                    </button>
                  </li>
                )}
              </ul>}
            </section>
          )}

          <section className="collections-section">
            <div className="section-head section-head-tools">
              <h2>Collections</h2>
              <button type="button" className="btn btn-primary btn-small" onClick={() => setEditing({ books: [] })}>
                <Icon name="plus" size={14} /> New
              </button>
            </div>
            <div className="library-toolbar is-compact">
              <div className="scribe-chips" role="tablist" aria-label="Kinds of collection">
                {(
                  [
                    ["all", "All"],
                    ["collections", "Collections"],
                    ["reading_lists", "Reading lists"],
                  ] as const
                ).map(([value, label]) => (
                  <button
                    key={value}
                    type="button"
                    role="tab"
                    aria-selected={tab === value}
                    className={`chip${tab === value ? " is-active" : ""}`}
                    onClick={() => setTab(value)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              <div className="toolbar-controls">
                <Menu
                  label="Sort collections"
                  className="toolbar-button"
                  trigger={
                    <>
                      <SortIcon reversed={prefs.reverse} /> <Icon name="chevronDown" size={12} />
                    </>
                  }
                  items={() => sortEntries(SORTS.map((s) => ({ value: s.sort, label: s.label })), prefs.sort, prefs.reverse, (sort, reverse) => changePrefs({ sort, reverse }))}
                />
                <div className="layout-switch" role="radiogroup" aria-label="Layout">
                  {(
                    [
                      ["grid", "Cards", "grid"],
                      ["list", "List", "list"],
                    ] as const
                  ).map(([value, label, icon]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={prefs.layout === value}
                      aria-label={label}
                      title={label}
                      className={prefs.layout === value ? "is-active" : undefined}
                      onClick={() => changePrefs({ layout: value })}
                    >
                      <Icon name={icon} size={16} />
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {own.length === 0 && !kindleCard && !koboCard && !adobeCard && !hiddenCard ? (
              <div className="library-empty collections-empty">
                {q ? (
                  <>
                    <h2>Nothing matches</h2>
                    <p className="muted">No collections match “{filter.trim()}”.</p>
                  </>
                ) : (
                  <>
                    <h2>No collections yet</h2>
                    <p className="muted">Group books your way: a reading list for winter, a shelf of comfort reads, a book club.</p>
                    <button type="button" className="btn btn-primary" onClick={() => setEditing({ books: [] })}>
                      Make your first collection
                    </button>
                  </>
                )}
              </div>
            ) : (
              <ul className={`collection-cards collection-cards-${prefs.layout}`}>
                {own.map((c) => {
                  const ref: CollectionRef = { kind: "collection", id: c.id };
                  return (
                    <CollectionCard
                      key={c.id}
                      collection={c}
                      layout={prefs.layout}
                      selected={isSel(ref)}
                      menu={menuFor(c)}
                      reorder={reorderOwn(c.id)}
                      onSelect={() => pick(ref)}
                      onOpen={() => onOpen(ref)}
                    />
                  );
                })}
                {kindleCard && <KindleCard summary={kindle} layout={prefs.layout} onOpen={() => setKindleOpen(true)} />}
                {adobeCard && <AdobeCard books={adobeLocked} layout={prefs.layout} onOpen={() => { setKindleOpen(false); setKoboOpen(false); setAdobeOpen(true); }} />}
                {koboCard && <KoboCard books={koboLocked} layout={prefs.layout} onOpen={() => { setKindleOpen(false); setKoboOpen(true); }} />}
                {hiddenCard && <HiddenCard layout={prefs.layout} onOpen={() => { setKindleOpen(false); setHiddenOpen(true); }} />}
                {!q && (
                  <li className="collection-card collection-card-new">
                    <button type="button" className="collection-card-open" onClick={() => setEditing({ books: [] })}>
                      <span className="new-plus" aria-hidden>
                        +
                      </span>
                      <span>
                        <span className="collection-card-name">Create a new collection</span>
                        <span className="collection-card-meta">Organize your library your way.</span>
                      </span>
                    </button>
                  </li>
                )}
              </ul>
            )}
          </section>
            </>
          )}
        </div>

        {selected && wide && (
          <CollectionPanel
            selected={selected}
            series={overview.series}
            refreshKey={refreshKey + reload}
            menuFor={detailMenu}
            onOpen={() => onOpen(selected)}
            onOpenBook={onOpenBook}
          />
        )}
      </div>
      {dialogs}
    </div>
  );
}


/** Wide enough for the side panel beside the collections (see collections.css). */
function useWide(): boolean {
  const query = "(min-width: 1201px)";
  const [wide, setWide] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const list = matchMedia(query);
    const change = () => setWide(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, []);
  return wide;
}

const SERIES_AT_ONCE = 60;

/**
 * How many series cards to draw: a first lot, then more as the end comes
 * into view, so thousands of series (and their covers) don't all load at once.
 */
function useShownBit(total: number, resetKey: string) {
  const [shown, setShown] = useState(SERIES_AT_ONCE);
  // A callback ref, so a fresh end marker (back from a collection) is watched too.
  const [end, more] = useState<HTMLLIElement | null>(null);
  useEffect(() => setShown(SERIES_AT_ONCE), [resetKey]);
  useEffect(() => {
    if (!end || shown >= total || typeof IntersectionObserver !== "function") return;
    const watching = new IntersectionObserver((seen) => seen.some((e) => e.isIntersecting) && setShown((n) => n + SERIES_AT_ONCE), { rootMargin: "600px" });
    watching.observe(end);
    return () => watching.disconnect();
  }, [end, shown, total]);
  return { shown, more };
}

/** A collection made by hand: one that can be merged. */
const handMade = (c: CollectionSummary) => c.kind !== "shelf" && !c.rules && c.id !== "collection:previously_deleted";
