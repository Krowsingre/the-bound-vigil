import { useEffect, useRef, useState } from "react";
import { phoneChoiceShown } from "../home/bookActions";
import type { Shelf, ShelfCounts, SortOrder } from "../api/types";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { formatLabel } from "../lib/queryBooks";
import { languageName } from "../lib/language";
import { PHONE_LIST, useNarrow } from "../lib/useNarrow";
import { createPortal } from "react-dom";
import { PageNumbers } from "./Pagination";
import { personName } from "../lib/authorNames";
import { excludeCount, NO_FILTERS, SHELVES, SORTS, TABS, type Layout, type SeriesGrouping, type LibraryTab, type LibraryView } from "./libraryView";
import { SearchBox } from "../components/SearchBox";
import { BottomSheet } from "../components/BottomSheet";
import { ViewButton } from "./ViewSheet";

type FilterList = "formats" | "tags" | "genres" | "languages" | "authors" | "series" | "narrators";

const COUNT_OF: Record<LibraryTab, keyof ShelfCounts> = {
  all: "all",
  favorites: "favorites",
  want_to_read: "wantToRead",
  send_to_device: "sendToDevice",
  in_progress: "inProgress",
  read: "read",
  unread: "unread",
  collections: "collections",
};

const LAYOUTS: { layout: Layout; label: string; icon: "grid" | "list" | "rows" }[] = [
  // "Grid" (embre, 11 December; it was Covers).
  { layout: "grid", label: "Grid", icon: "grid" },
  { layout: "list", label: "List", icon: "list" },
  { layout: "compact", label: "Compact list", icon: "rows" },
];


// A phone shows Grid or a plain List (the compact rows).
const PHONE_LAYOUTS: { value: Layout; label: string; icon: "grid" | "rows" }[] = [
  { value: "grid", label: "Grid", icon: "grid" },
  { value: "compact", label: "List", icon: "rows" },
];

const OPENED_KEY = "tbv.filters.opened";

function readOpened(): Set<string> {
  try {
    const names = JSON.parse(localStorage.getItem(OPENED_KEY) ?? "[]") as string[];
    return new Set(names.map((name) => name === "Collections" ? "Shelf" : name));
  } catch {
    return new Set();
  }
}

export function LibraryToolbar({
  view,
  counts,
  formats,
  tags,
  genres,
  languages = [],
  authors = [],
  narrators = [],
  allLabel,
  allowSeries = false,
  seriesNames = [],
  paired = null,
  onPairing,
  continuous = false,
  onContinuous,
  pages = null,
  onFindAlike,
  selecting,
  onSelecting,
  onChange,
  listedLabel,
}: {
  /** A compendium's own order, first among the sorts ("Your order"). */
  listedLabel?: string;
  view: LibraryView;
  counts: ShelfCounts | null;
  formats: string[];
  tags: string[];
  genres: string[];
  /** Languages the books are in, as short codes. */
  languages?: string[];
  /** Audiobooks only: who wrote and who reads them. */
  authors?: string[];
  narrators?: string[];
  /** The first tab's name, when it isn't "All books". */
  allLabel?: string;
  allowSeries?: boolean;
  seriesNames?: string[];
  paired?: boolean | null;
  onPairing?: (value: boolean | null) => void;
  continuous?: boolean;
  onContinuous?: (enabled: boolean) => void;
  /** Paged browsing: the page numbers that slide out beside the page mode button. */
  pages?: { page: number; count: number; onPage: (page: number) => void } | null;
  /** Computer only: opens Find alike from its own button (embre, 21 November). */
  onFindAlike?: () => void;
  selecting: boolean;
  onSelecting: (on: boolean) => void;
  onChange: (change: Partial<LibraryView>) => void;
}) {
  const sorts = listedLabel ? [{ sort: "listed" as const, label: listedLabel }, ...SORTS] : SORTS;
  const sortLabel = sorts.find((s) => s.sort === view.sort)?.label;
  // The shelves are chosen in Filter, under Collections, leaving one row of icons.
  const tabName = (tab: LibraryTab) => (tab === "all" && allLabel ? allLabel : (TABS.find((t) => t.tab === tab)?.label ?? ""));
  // Filter's groups start folded; the ones opened stay open next time.
  const [opened, setOpened] = useState(readOpened);
  // Filter opens a panel at the right, like Compendium's, and the books beside it change as you choose (embre, 2 December).
  const [panel, setPanel] = useState(false);
  // On a phone the Filter sheet changes nothing until Apply; dismissed, the
  // filters stay as they were (12 December update plan).
  const [draft, setDraft] = useState<Partial<LibraryView>>({});
  const [draftPaired, setDraftPaired] = useState<boolean | null | undefined>(undefined);
  // iPhone, portrait iPad and a Duo that's closed or upright: Covers is one on/off button.
  const phoneList = useNarrow(PHONE_LIST);
  const narrow = useNarrow();
  // The top row's place at the left of the search bar, on a computer.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("header-page-start")), []);
  const headerSlot = narrow ? null : slot;
  const [find, setFind] = useState({ series: "", tags: "" });
  const fold = (name: string) => {
    const next = new Set(opened);
    if (next.has(name)) next.delete(name);
    else next.add(name);
    setOpened(next);
    try {
      localStorage.setItem(OPENED_KEY, JSON.stringify([...next]));
    } catch {
      // Remembering is only a convenience.
    }
  };
  /** A group of the filter menu, under a heading that folds it away. */
  const group = (name: string, on: number, entries: MenuEntry[], value?: string): MenuEntry[] =>
    entries.length
      ? [
          "divider",
          {
            heading: (
              <button type="button" className="menu-fold" aria-expanded={opened.has(name)} onClick={() => fold(name)}>
                <strong>{name}</strong>
                {on > 0 && !value && <span className="tab-count num">{on}</span>}
                {value && <span className="menu-fold-value">{value}</span>}
                <Icon name={opened.has(name) ? "chevronUp" : "chevronDown"} size={14} />
              </button>
            ),
          },
          ...(opened.has(name) ? entries : []),
        ]
      : [];
  // While the phone's Filter sheet is open, its choices are a draft.
  const staging = narrow && panel;
  const fv: LibraryView = staging ? { ...view, ...draft, exclude: { ...view.exclude, ...(draft.exclude ?? {}) } } : view;
  const change = (next: Partial<LibraryView>) => (staging ? setDraft((d) => ({ ...d, ...next })) : onChange(next));
  const fPaired = staging && draftPaired !== undefined ? draftPaired : paired;
  const changePairing = (next: boolean | null) => (staging ? setDraftPaired(next) : onPairing?.(next));
  const onIn = (list: FilterList) => fv[list].length + fv.exclude[list].length;
  const filterCount =
    fv.formats.length +
    (fv.location ? 1 : 0) +
    fv.tags.length +
    fv.genres.length +
    fv.languages.length +
    fv.authors.length +
    fv.series.length +
    fv.narrators.length +
    (fv.hideRead ? 1 : 0) +
    (fPaired === null ? 0 : 1) +
    excludeCount(fv.exclude);
  // Each option takes three clicks (embre, 2 December): only books with it, then books
  // without it, then off again.
  const toggleValue = (list: FilterList, value: string) => {
    const included = fv[list];
    const excluded = fv.exclude[list];
    const without = (values: string[]) => values.filter((item) => item !== value);
    const on = included.includes(value);
    const off = excluded.includes(value);
    change({
      [list]: on ? without(included) : off ? included : [...included, value],
      exclude: { ...fv.exclude, [list]: on ? [...without(excluded), value] : without(excluded) },
      page: 0,
    });
  };
  const item = (list: FilterList, value: string, label: string): MenuEntry => ({
    label,
    checked: fv[list].includes(value),
    excluded: fv.exclude[list].includes(value),
    onSelect: () => toggleValue(list, value),
  });
  const leftOut = fv.exclude.shelves ?? [];
  const cycleShelf = (shelf: Shelf) => {
    const others = leftOut.filter((s) => s !== shelf);
    if (fv.tab === shelf) change({ tab: "all", exclude: { ...fv.exclude, shelves: [...others, shelf] }, page: 0 });
    else if (leftOut.includes(shelf)) change({ exclude: { ...fv.exclude, shelves: others }, page: 0 });
    else change({ tab: shelf, exclude: { ...fv.exclude, shelves: others }, page: 0 });
  };
  const all = (list: FilterList, known: string[]) => [...new Set([...known, ...fv[list], ...fv.exclude[list]])];
  const names = (list: "authors" | "narrators", heading: string, known: string[]): MenuEntry[] =>
    group(heading, onIn(list), all(list, known).map((name) => item(list, name, personName(name))));
  const searchable = (list: "series" | "tags", heading: string, known: string[], value?: string): MenuEntry[] => {
    const values = all(list, known);
    if (!values.length) return [];
    return group(heading, onIn(list), [
      { heading: <SearchBox aria-label={`Find ${heading.toLowerCase()}`} placeholder={`Find ${heading.toLowerCase()}…`}
        value={find[list]} onValue={(value) => setFind({ ...find, [list]: value })} /> },
      ...values.filter((value) => value.toLowerCase().includes(find[list].trim().toLowerCase()))
        .map((value) => item(list, value, value)),
    ], value);
  };
  // A shelf is chosen in Filter, so it counts there too.
  const filterBadge = filterCount + (fv.tab !== "all" ? 1 : 0);


  const applyDraft = () => {
    if (Object.keys(draft).length) onChange({ ...draft, page: 0 });
    if (draftPaired !== undefined) onPairing?.(draftPaired);
    setPanel(false);
  };
  const clearFilters = () => {
    changePairing(null);
    change({ ...NO_FILTERS, audioType: fv.audioType, tab: "all", page: 0 });
  };

  // The phone's Filter sheet, as in the approved picture (12 December): two
  // switches, then Shelf, Series and More filters, each showing what's chosen.
  const shelfValue = fv.tab === "all"
    ? leftOut.length ? leftOut.map((shelf) => `Not ${tabName(shelf)}`).join(", ") : "All shelves"
    : [tabName(fv.tab), ...leftOut.map((shelf) => `Not ${tabName(shelf)}`)].join(", ");
  const seriesOn = onIn("series");
  const seriesValue = !seriesOn ? "Any series"
    : seriesOn === 1 ? (fv.series[0] ?? `Not ${fv.exclude.series[0]}`) : `${seriesOn} series`;
  const filterItems: MenuEntry[] = [
    // Resonance only: paired books, not paired, or either (three clicks).
    ...(onPairing ? ([
      { label: "Paired", checked: fPaired === true, excluded: fPaired === false,
        onSelect: () => changePairing(fPaired === null ? true : fPaired ? false : null) },
    ] as MenuEntry[]) : []),
    ...group(
      "Shelf",
      (fv.tab === "all" ? 0 : 1) + leftOut.length,
      TABS.filter(({ tab }) => tab !== "send_to_device" || phoneChoiceShown()).map(({ tab }): MenuEntry => {
        const hint = counts?.[COUNT_OF[tab]] !== undefined ? String(counts[COUNT_OF[tab]]) : undefined;
        const shelf = SHELVES.find((s) => s === tab);
        // All books and Collections are places to go; each shelf takes three clicks like the rest.
        if (!shelf) return { label: tabName(tab), hint, checked: fv.tab === tab && (tab !== "all" || !leftOut.length),
          onSelect: () => change({ tab, exclude: { ...fv.exclude, shelves: [] }, page: 0 }) };
        return { label: tabName(tab), hint, checked: fv.tab === tab, excluded: leftOut.includes(shelf), onSelect: () => cycleShelf(shelf) };
      }),
      shelfValue,
    ),
    ...searchable("series", "Series", seriesNames, seriesValue),
    ...group("More filters", onIn("tags") + onIn("genres") + onIn("languages") + onIn("formats") + onIn("authors") + onIn("narrators"), [
      ...searchable("tags", "Tags", tags),
      ...group("Genres", onIn("genres"), all("genres", genres).map((g) => item("genres", g, g))),
      ...group("Language", onIn("languages"), all("languages", languages)
        .map((code) => ({ code, name: languageName(code) })).sort((a, b) => a.name.localeCompare(b.name))
        .map(({ code, name }) => item("languages", code, name))),
      ...group("Format", onIn("formats"), all("formats", formats).map((f) => item("formats", f, formatLabel(f)))),
      ...names("authors", "Authors", authors),
      ...names("narrators", "Narrators", narrators),
    ]),
  ];

  // Sort, and on a computer Downloaded and Finished: when the toolbar scrolls out of
  // view they move up beside Find alike, and come back with it (embre, 5 December).
  const sortMenu = (className: string, named = false) => (
          <Menu
            label={`Sort by ${sortLabel}${view.reverse ? ", reversed" : ""}`}
            className={className}
            trigger={
              <>
                <SortIcon reversed={view.reverse} className="toolbar-icon" />
                <Icon name="chevronDown" size={12} className="toolbar-chevron" />
                {/* A phone names the sort beside it (approved toolbar picture, 12 December). */}
                {named && <span className="toolbar-sort-name">{sortLabel}</span>}
              </>
            }
            items={() => {
              // Choosing the sort that's on turns it round (embre, 4 December).
              const options = sorts.map((entry) => ({ value: entry.sort, label: entry.label }));
              const pick = (sort: SortOrder, reverse: boolean) => onChange({ sort, reverse });
              const first = listedLabel ? 6 : 5;
              const more = sorts.slice(first).some((entry) => entry.sort === view.sort);
              return [
                ...sortEntries(options.slice(0, first), view.sort, view.reverse, pick),
                { label: "More sort options", hint: more ? `${sortLabel}${view.reverse ? ", reversed" : ""}` : undefined,
                  submenu: sortEntries(options.slice(first), view.sort, view.reverse, pick) },
              ];
            }}
          />
  );
  const stateButtons = (base: string) => (
              <>
                <StateButton
                  base={base}
                  state={view.location === "on_device" ? "only" : view.location === "cloud_only" ? "hide" : "off"}
                  icons={{ only: "computer", hide: "cloud", off: "computer" }}
                  titles={{ only: "Only downloaded", hide: "Only on the cloud", off: "Downloaded: no filter" }}
                  onNext={(next) => onChange({ location: next === "only" ? "on_device" : next === "hide" ? "cloud_only" : null, page: 0 })}
                />
                <StateButton
                  base={base}
                  state={view.onlyRead ? "only" : view.hideRead ? "hide" : "off"}
                  icons={{ only: "bookClosed", hide: "bookOpen", off: "bookClosed" }}
                  titles={{ only: "Only finished", hide: "Finished hidden", off: "Finished: no filter" }}
                  onNext={(next) => onChange({ onlyRead: next === "only", hideRead: next === "hide", page: 0 })}
                />
              </>
  );
  const controls = useRef<HTMLDivElement>(null);
  const [tucked, setTucked] = useState(false);
  const canTuck = !!headerSlot && !narrow && view.tab !== "collections";
  useEffect(() => {
    const element = controls.current;
    if (!canTuck || !element || typeof IntersectionObserver === "undefined") {
      setTucked(false);
      return;
    }
    const watch = new IntersectionObserver(([entry]) => setTucked(!entry.isIntersecting));
    watch.observe(element);
    return () => watch.disconnect();
  }, [canTuck]);

  // Select goes straight into choosing, lit while on; pressing it again ends it.
  const selectButton = (className: string) => (
    <button
      type="button"
      className={`${className} select-button${selecting ? " is-lit" : ""}`}
      aria-label="Select"
      aria-pressed={selecting}
      title="Select"
      onClick={() => onSelecting(!selecting)}
    >
      <Icon name="check" size={16} />
    </button>
  );

  return (
    <div className={`library-toolbar is-compact${narrow ? " is-phone" : ""}`}>
      {/* On a computer, Select and then Find alike (words only) sit at the left of the
          search bar in the top row (embre, 21 November). */}
      {headerSlot && view.tab !== "collections" && createPortal(
        <div className="header-library-tools">
          {selectButton("header-tool")}
          {onFindAlike && (
            <button type="button" className="header-tool find-alike-button" title="Group books with similar names by the same author" onClick={onFindAlike}>
              Find alike
            </button>
          )}
          {tucked && (
            <div className="header-tucked">
              {sortMenu("header-tool")}
              {stateButtons("header-tool")}
            </div>
          )}
        </div>,
        headerSlot,
      )}
      <div className="toolbar-controls" ref={controls}>
        {/* Sort, Filter and Select are one joined group, like the layout buttons; on a phone or a
            portrait iPad, Covers joins it as a fourth button (embre, 20 November). */}
        {/* On a computer Downloaded and Finished join Sort in the one bar, as the layout
            buttons are joined (embre, 5 December). */}
        {(narrow || (view.tab !== "collections" && !tucked) || !headerSlot) && <div className="toolbar-group" role="group" aria-label="Sort, filter and select">
        {view.tab !== "collections" && !tucked && sortMenu(narrow ? "toolbar-button phone-sort" : "toolbar-button", narrow)}
        {view.tab !== "collections" && !narrow && !tucked && stateButtons("toolbar-button")}
        {/* On a computer the side filter replaces Filter (embre, 5 December); the phone keeps it. */}
        {narrow && <button
          type="button"
          className={`toolbar-button${filterBadge ? " is-on" : ""}${panel ? " is-lit" : ""}`}
          aria-label="Filter"
          title="Filter"
          aria-pressed={panel}
          onClick={() => { setDraft({}); setDraftPaired(undefined); setPanel(!panel); }}
        >
          <Icon name="filter" size={16} />
          {filterBadge > 0 && <span className="tab-count num">{filterBadge}</span>}
        </button>}
        {panel && narrow && (
          <BottomSheet
            title="Filters"
            className="filter-sheet"
            onClose={() => setPanel(false)}
            footer={<>
              <button type="button" className="btn btn-quiet" disabled={!filterBadge} onClick={clearFilters}>Reset filters</button>
              <button type="button" className="btn btn-primary" onClick={applyDraft}>Apply filters</button>
            </>}
          >
            <div className="filter-sheet-switches">
              <SwitchRow label="Hide finished books" on={fv.hideRead} onToggle={() => change({ hideRead: !fv.hideRead, page: 0 })} />
              <SwitchRow label="On this device only" on={fv.location === "on_device"}
                onToggle={() => change({ location: fv.location === "on_device" ? null : "on_device", page: 0 })} />
            </div>
            <MenuRows entries={filterItems[0] === "divider" ? filterItems.slice(1) : filterItems} />
          </BottomSheet>
        )}
        {view.tab !== "collections" && !headerSlot && selectButton("toolbar-button")}
        </div>}
        {view.tab === "collections" && <span className="tabs-menu">{tabName(view.tab)}</span>}
        {view.tab !== "collections" && (
          <>

            <span className="toolbar-divider" aria-hidden />
            {/* A shelf other than everything is named here on a phone; it's chosen in Filter. */}
            {narrow && (view.tab !== "all" || view.location === "on_device") && (
              <span className="tabs-menu">
                {tabName(view.tab)}
                {view.location === "on_device" && " · Downloaded"}
              </span>
            )}
            {/* Series stacks each series into one card; Series first, joined to it, puts the stacks
                ahead of single books and only works while Series is on (embre, 20 November). */}
            {allowSeries && !narrow && <SeriesSwitch grouping={view.seriesGrouping} onChange={(seriesGrouping) => onChange({ seriesGrouping, page: 0 })} />}
            {/* Phones: layout and series grouping live in the View sheet, opened from the
                lower right (12 December update plan, toolbar option 2). */}
            {narrow && (
              <ViewButton
                layouts={phoneList ? PHONE_LAYOUTS : LAYOUTS.map((l) => ({ value: l.layout, label: l.label, icon: l.icon }))}
                layout={phoneList && view.layout !== "grid" ? "compact" : view.layout}
                onLayout={(layout) => onChange({ layout, page: 0 })}
                grouping={allowSeries ? view.seriesGrouping : undefined}
                onGrouping={allowSeries ? (seriesGrouping) => onChange({ seriesGrouping, page: 0 }) : undefined}
              />
            )}
            {!phoneList && (!narrow || onContinuous) && <div className="layout-pages">
            <div className="layout-switch" role="radiogroup" aria-label="Layout">
              {!narrow && LAYOUTS.map((l) => (
                <button
                  key={l.layout}
                  type="button"
                  data-layout={l.layout}
                  role="radio"
                  aria-checked={view.layout === l.layout}
                  aria-label={l.label}
                  title={l.label}
                  className={view.layout === l.layout ? "is-active" : undefined}
                  onClick={() => onChange({ layout: l.layout, page: 0 })}
                >
                  <Icon name={l.icon} size={18} />
                </button>
              ))}
              {/* Page mode: lit is Paged, off is Continuous scroll. The page numbers slide out to
                  its right while it's lit, and fold back into it when it's turned off. */}
              {onContinuous && (
                <button
                  type="button"
                  className={`page-mode${continuous ? "" : " is-active"}`}
                  aria-pressed={!continuous}
                  aria-label="Paged"
                  title={continuous ? "Continuous scroll: press for pages" : "Paged: press for continuous scroll"}
                  onClick={() => onContinuous(!continuous)}
                >
                  <Icon name="hash" size={18} />
                </button>
              )}
            </div>
            {onContinuous && <PageSlide pages={continuous ? null : pages} />}
            </div>}
          </>
        )}
      </div>
    </div>
  );
}

/** The page numbers beside the page mode button. The last numbers stay while they fold away. */
function PageSlide({ pages }: { pages: { page: number; count: number; onPage: (page: number) => void } | null }) {
  const last = useRef(pages);
  if (pages) last.current = pages;
  const shown = pages && pages.count > 1 ? pages : null;
  const kept = last.current;
  return (
    <div className={`page-slide${shown ? " is-open" : ""}`} aria-hidden={shown ? undefined : true} inert={shown ? undefined : true}>
      <div className="page-slide-inner">
        {kept && kept.count > 1 && <PageNumbers page={kept.page} count={kept.count} label="Pages (top)" onPage={kept.onPage} />}
      </div>
    </div>
  );
}

/** The Series button and the Series first toggle joined to its right. */
export function SeriesSwitch({ grouping, onChange }: { grouping: SeriesGrouping; onChange: (grouping: SeriesGrouping) => void }) {
  const stacked = grouping !== "individual";
  const first = grouping === "seriesFirst";
  // A phone leaves out the book, so the toolbar fits on one row (embre, 28 November).
  const phone = useNarrow();
  return (
    <div className="series-switch" role="group" aria-label="Series">
      <button
        type="button"
        aria-pressed={stacked}
        title={stacked ? "Series stacked: show every book on its own" : "Stack each series into one card"}
        className={stacked ? "is-active" : undefined}
        onClick={() => onChange(stacked ? "individual" : "mixed")}
      >
        {!phone && <Icon name="bookOpen" size={16} />} Series
      </button>
      <button
        type="button"
        role="switch"
        aria-checked={first}
        disabled={!stacked}
        title={stacked ? (first ? "Series first is on" : "Put series ahead of single books") : "Turn on Series to use Series first"}
        className={`series-first${first ? " is-active" : ""}`}
        onClick={() => onChange(first ? "mixed" : "seriesFirst")}
      >
        <span className="series-first-track" aria-hidden><span /></span> Series first
      </button>
    </div>
  );
}

/**
 * Filter, as a panel down the right of the page like Compendium's (embre, 2
 * December). The books stay in view beside it and change with each click; ✕
 * closes it. On a computer the page makes room for it; on a phone it lies over
 * the books.
 */
/** An on/off row at the top of the phone's Filter sheet. */
function SwitchRow({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="filter-switch-row" onClick={onToggle}>
      <span>{label}</span>
      <span className="switch" aria-hidden><span className="switch-knob" /></span>
    </button>
  );
}

/** The filter choices as rows, in the phone's Filter sheet. */
function MenuRows({ entries }: { entries: MenuEntry[] }) {
  return (
    <div className="filter-panel-body">
      {entries.map((entry, i) => {
          if (entry === "divider") return <div key={i} className="menu-divider" role="separator" />;
          if (!("label" in entry)) return <div key={i} className="menu-heading">{entry.heading}</div>;
          const three = entry.checked !== undefined;
          return (
            <button
              key={i}
              type="button"
              className={`menu-item${entry.excluded ? " menu-item-excluded" : ""}`}
              aria-pressed={three ? (entry.excluded ? "mixed" : entry.checked) : undefined}
              disabled={entry.disabled}
              onClick={() => entry.onSelect?.()}
            >
              {three ? (
                <span className="menu-check">
                  {entry.excluded ? <Icon name="close" size={16} /> : entry.checked && <Icon name="check" size={16} />}
                </span>
              ) : (
                entry.icon && <Icon name={entry.icon} size={16} />
              )}
              <span className="menu-label">{entry.label}</span>
              {(entry.excluded ? "Hidden" : entry.hint) && <span className="menu-hint">{entry.excluded ? "Hidden" : entry.hint}</span>}
            </button>
          );
        })}
    </div>
  );
}

type FilterState = "only" | "hide" | "off";

/**
 * One of the toolbar's three-state buttons (embre, 5 December): each click
 * moves on, only these, then these hidden, then no filter. The icon and its
 * colour say which: the accent colour, the highlight colour, or the plain one.
 */
function StateButton({ base, state, icons, titles, onNext }: {
  base: string;
  state: FilterState;
  icons: Record<FilterState, "computer" | "cloud" | "bookClosed" | "bookOpen">;
  titles: Record<FilterState, string>;
  onNext: (next: FilterState) => void;
}) {
  const next: FilterState = state === "only" ? "hide" : state === "hide" ? "off" : "only";
  return (
    <button
      type="button"
      className={`${base} state-button is-${state}`}
      aria-label={titles[state]}
      title={titles[state]}
      aria-pressed={state === "only" ? true : state === "hide" ? "mixed" : false}
      onClick={() => onNext(next)}
    >
      <Icon name={icons[state]} size={17} />
    </button>
  );
}
