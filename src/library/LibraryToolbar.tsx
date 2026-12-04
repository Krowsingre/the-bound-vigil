import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { phoneChoiceShown } from "../home/bookActions";
import type { Shelf, ShelfCounts, SortOrder } from "../api/types";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { formatLabel } from "../lib/queryBooks";
import { languageName } from "../lib/language";
import { PHONE_LIST, useNarrow } from "../lib/useNarrow";
import { pageScroller } from "../lib/pageScroller";
import { createPortal } from "react-dom";
import { PageNumbers } from "./Pagination";
import { personName } from "../lib/authorNames";
import { excludeCount, NO_FILTERS, SHELVES, SORTS, TABS, type Layout, type SeriesGrouping, type LibraryTab, type LibraryView } from "./libraryView";
import { SearchBox } from "../components/SearchBox";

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
  { layout: "grid", label: "Covers", icon: "grid" },
  { layout: "list", label: "List", icon: "list" },
  { layout: "compact", label: "Compact list", icon: "rows" },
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
}: {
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
  const sortLabel = SORTS.find((s) => s.sort === view.sort)?.label;
  // The shelves are chosen in Filter, under Collections, leaving one row of icons.
  const tabName = (tab: LibraryTab) => (tab === "all" && allLabel ? allLabel : (TABS.find((t) => t.tab === tab)?.label ?? ""));
  // Filter's groups start folded; the ones opened stay open next time.
  const [opened, setOpened] = useState(readOpened);
  // Filter opens a panel at the right, like Compendium's, and the books beside it change as you choose (embre, 2 December).
  const [panel, setPanel] = useState(false);
  // On a computer Filter shows a row of chips under the toolbar instead (embre chose the chips, 4 December).
  const [chipsShown, setChipsShown] = useState(readChipsShown);
  const showChips = (on: boolean) => {
    setChipsShown(on);
    try {
      localStorage.setItem(CHIPS_KEY, on ? "1" : "0");
    } catch {
      // Remembering is only a convenience.
    }
  };
  // iPhone, portrait iPad and a Duo that's closed or upright: Covers is one on/off button.
  const phoneList = useNarrow(PHONE_LIST);
  const narrow = useNarrow();
  // The top row's place at the left of the search bar, on a computer.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("header-page-start")), []);
  const headerSlot = narrow ? null : slot;
  const covers = view.layout === "grid";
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
  const group = (name: string, on: number, entries: MenuEntry[]): MenuEntry[] =>
    entries.length
      ? [
          "divider",
          {
            heading: (
              <button type="button" className="menu-fold" aria-expanded={opened.has(name)} onClick={() => fold(name)}>
                <strong>{name}</strong>
                {on > 0 && <span className="tab-count num">{on}</span>}
                <Icon name={opened.has(name) ? "chevronUp" : "chevronDown"} size={14} />
              </button>
            ),
          },
          ...(opened.has(name) ? entries : []),
        ]
      : [];
  const onIn = (list: FilterList) => view[list].length + view.exclude[list].length;
  const filterCount =
    view.formats.length +
    (view.location ? 1 : 0) +
    view.tags.length +
    view.genres.length +
    view.languages.length +
    view.authors.length +
    view.series.length +
    view.narrators.length +
    (view.hideRead ? 1 : 0) +
    (paired === null ? 0 : 1) +
    excludeCount(view.exclude);
  // Each option takes three clicks (embre, 2 December): only books with it, then books
  // without it, then off again.
  const toggleValue = (list: FilterList, value: string) => {
    const included = view[list];
    const excluded = view.exclude[list];
    const without = (values: string[]) => values.filter((item) => item !== value);
    const on = included.includes(value);
    const off = excluded.includes(value);
    onChange({
      [list]: on ? without(included) : off ? included : [...included, value],
      exclude: { ...view.exclude, [list]: on ? [...without(excluded), value] : without(excluded) },
      page: 0,
    });
  };
  const item = (list: FilterList, value: string, label: string): MenuEntry => ({
    label,
    checked: view[list].includes(value),
    excluded: view.exclude[list].includes(value),
    onSelect: () => toggleValue(list, value),
  });
  const leftOut = view.exclude.shelves ?? [];
  const cycleShelf = (shelf: Shelf) => {
    const others = leftOut.filter((s) => s !== shelf);
    if (view.tab === shelf) onChange({ tab: "all", exclude: { ...view.exclude, shelves: [...others, shelf] }, page: 0 });
    else if (leftOut.includes(shelf)) onChange({ exclude: { ...view.exclude, shelves: others }, page: 0 });
    else onChange({ tab: shelf, exclude: { ...view.exclude, shelves: others }, page: 0 });
  };
  const all = (list: FilterList, known: string[]) => [...new Set([...known, ...view[list], ...view.exclude[list]])];
  const names = (list: "authors" | "narrators", heading: string, known: string[]): MenuEntry[] =>
    group(heading, onIn(list), all(list, known).map((name) => item(list, name, personName(name))));
  const searchable = (list: "series" | "tags", heading: string, known: string[]): MenuEntry[] => {
    const values = all(list, known);
    if (!values.length) return [];
    return group(heading, onIn(list), [
      { heading: <SearchBox aria-label={`Find ${heading.toLowerCase()}`} placeholder={`Find ${heading.toLowerCase()}…`}
        value={find[list]} onValue={(value) => setFind({ ...find, [list]: value })} /> },
      ...values.filter((value) => value.toLowerCase().includes(find[list].trim().toLowerCase()))
        .map((value) => item(list, value, value)),
    ]);
  };
  // A shelf is chosen in Filter, so it counts there too.
  const filterBadge = filterCount + (view.tab !== "all" ? 1 : 0);


  const clearFilters = () => {
    onPairing?.(null);
    onChange({ ...NO_FILTERS, audioType: view.audioType, tab: "all", page: 0 });
  };

  // Put quick filters first, then shelves and metadata filters.
  // The two Hide options are plain on/off; every other option takes three clicks.
  const filterItems: MenuEntry[] = [
    { label: "Hide finished books", checked: view.hideRead, onSelect: () => onChange({ hideRead: !view.hideRead, page: 0 }) },
    { label: "Hide not on device", checked: view.location === "on_device", onSelect: () => onChange({ location: view.location === "on_device" ? null : "on_device", page: 0 }) },
    ...(onPairing ? ([
      { label: "Paired", checked: paired === true, excluded: paired === false,
        onSelect: () => onPairing(paired === null ? true : paired ? false : null) },
    ] as MenuEntry[]) : []),
    "divider",
    ...(filterBadge ? [{ label: "Clear filters", icon: "close", onSelect: clearFilters } as MenuEntry] : []),
    ...(filterBadge ? [{ heading: <span className="menu-tip">
      {[view.tab !== "all" ? tabName(view.tab) : "", ...leftOut.map((shelf) => `Not ${tabName(shelf)}`),
        view.hideRead ? "Hide finished" : "", view.location ? "Hide not on device" : "",
        paired !== null ? paired ? "Paired" : "Not paired" : "",
        ...(["series", "tags", "genres", "formats", "languages", "authors", "narrators"] as const)
          .flatMap((key) => [...view[key], ...view.exclude[key].map((value) => `Not ${value}`)]).map(personName)].filter(Boolean).join(" · ")}
    </span> } as MenuEntry] : []),
    ...group(
      "Shelf",
      (view.tab === "all" ? 0 : 1) + leftOut.length,
      TABS.filter(({ tab }) => tab !== "send_to_device" || phoneChoiceShown()).map(({ tab }): MenuEntry => {
        const hint = counts?.[COUNT_OF[tab]] !== undefined ? String(counts[COUNT_OF[tab]]) : undefined;
        const shelf = SHELVES.find((s) => s === tab);
        // All books and Collections are places to go; each shelf takes three clicks like the rest.
        if (!shelf) return { label: tabName(tab), hint, checked: view.tab === tab && (tab !== "all" || !leftOut.length),
          onSelect: () => onChange({ tab, exclude: { ...view.exclude, shelves: [] }, page: 0 }) };
        return { label: tabName(tab), hint, checked: view.tab === tab, excluded: leftOut.includes(shelf), onSelect: () => cycleShelf(shelf) };
      }),
    ),
    ...searchable("series", "Series", seriesNames),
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

  // The chips: one for each kind of filter, opening its own short menu, plus the on/off ones.
  const listChip = (list: FilterList, name: string, values: { value: string; label: string }[], search = false): Chip | null => {
    if (!values.length) return null;
    const chosen = [...view[list].map((v) => values.find((x) => x.value === v)?.label ?? v), ...view.exclude[list].map((v) => `Not ${values.find((x) => x.value === v)?.label ?? v}`)];
    return {
      name,
      chosen,
      search,
      entries: values.map(({ value, label }): MenuEntry => ({ id: value, label, checked: view[list].includes(value), excluded: view.exclude[list].includes(value), onSelect: () => toggleValue(list, value) })),
      clear: () => onChange({ [list]: [], exclude: { ...view.exclude, [list]: [] }, page: 0 }),
    };
  };
  const shelfEntries: MenuEntry[] = TABS.filter(({ tab }) => tab !== "send_to_device" || phoneChoiceShown()).map(({ tab }): MenuEntry => {
    const hint = counts?.[COUNT_OF[tab]] !== undefined ? String(counts[COUNT_OF[tab]]) : undefined;
    const shelf = SHELVES.find((s) => s === tab);
    if (!shelf) return { label: tabName(tab), hint, checked: view.tab === tab && (tab !== "all" || !leftOut.length),
      onSelect: () => onChange({ tab, exclude: { ...view.exclude, shelves: [] }, page: 0 }) };
    return { label: tabName(tab), hint, checked: view.tab === tab, excluded: leftOut.includes(shelf), onSelect: () => cycleShelf(shelf) };
  });
  const chips: Chip[] = [
    { name: "Shelf", chosen: [...(view.tab !== "all" ? [tabName(view.tab)] : []), ...leftOut.map((shelf) => `Not ${tabName(shelf)}`)], entries: shelfEntries,
      clear: () => onChange({ tab: "all", exclude: { ...view.exclude, shelves: [] }, page: 0 }) },
    listChip("formats", "Format", all("formats", formats).map((f) => ({ value: f, label: formatLabel(f) }))),
    listChip("series", "Series", all("series", seriesNames).map((v) => ({ value: v, label: v })), true),
    listChip("authors", "Author", all("authors", authors).map((v) => ({ value: v, label: personName(v) })), true),
    listChip("narrators", "Narrator", all("narrators", narrators).map((v) => ({ value: v, label: personName(v) })), true),
    listChip("genres", "Genre", all("genres", genres).map((v) => ({ value: v, label: v })), true),
    listChip("tags", "Tags", all("tags", tags).map((v) => ({ value: v, label: v })), true),
    listChip("languages", "Language", all("languages", languages).map((code) => ({ value: code, label: languageName(code) })).sort((a, b) => a.label.localeCompare(b.label))),
  ].filter((chip): chip is Chip => !!chip);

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
    <div className="library-toolbar is-compact">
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
        </div>,
        headerSlot,
      )}
      <div className="toolbar-controls">
        {/* Sort, Filter and Select are one joined group, like the layout buttons; on a phone or a
            portrait iPad, Covers joins it as a fourth button (embre, 20 November). */}
        <div className="toolbar-group" role="group" aria-label="Sort, filter and select">
        {view.tab !== "collections" && (
          <Menu
            label={`Sort by ${sortLabel}${view.reverse ? ", reversed" : ""}`}
            className="toolbar-button"
            trigger={
              <>
                <SortIcon reversed={view.reverse} className="toolbar-icon" />
                <Icon name="chevronDown" size={12} className="toolbar-chevron" />
              </>
            }
            items={() => {
              // Choosing the sort that's on turns it round (embre, 4 December).
              const options = SORTS.map((entry) => ({ value: entry.sort, label: entry.label }));
              const pick = (sort: SortOrder, reverse: boolean) => onChange({ sort, reverse });
              const more = SORTS.slice(5).some((entry) => entry.sort === view.sort);
              return [
                ...sortEntries(options.slice(0, 5), view.sort, view.reverse, pick),
                { label: "More sort options", hint: more ? `${sortLabel}${view.reverse ? ", reversed" : ""}` : undefined,
                  submenu: sortEntries(options.slice(5), view.sort, view.reverse, pick) },
              ];
            }}
          />
        )}
        <button
          type="button"
          className={`toolbar-button${filterBadge ? " is-on" : ""}${(narrow ? panel : chipsShown) ? " is-lit" : ""}`}
          aria-label="Filter"
          title="Filter"
          aria-pressed={narrow ? panel : chipsShown}
          onClick={() => (narrow ? setPanel(!panel) : showChips(!chipsShown))}
        >
          <Icon name="filter" size={16} />
          {filterBadge > 0 && <span className="tab-count num">{filterBadge}</span>}
        </button>
        {panel && narrow && <FilterPanel entries={filterItems} side={false} onClose={() => setPanel(false)} />}
        {view.tab !== "collections" && !headerSlot && selectButton("toolbar-button")}
        {view.tab !== "collections" && phoneList && (
          // Covers on shows the covers; off shows the plain list.
          <button
            type="button"
            className={`toolbar-button covers-button${covers ? " is-lit" : ""}`}
            aria-label="Covers"
            aria-pressed={covers}
            title="Covers"
            onClick={() => onChange({ layout: covers ? "compact" : "grid", page: 0 })}
          >
            <Icon name="grid" size={16} />
          </button>
        )}
        </div>
        {view.tab === "collections" && <span className="tabs-menu">{tabName(view.tab)}</span>}
        {view.tab !== "collections" && (
          <>

            <span className="toolbar-divider" aria-hidden />
            {/* A shelf other than everything is named here; it's chosen in Filter. */}
            {(view.tab !== "all" || view.location === "on_device") && (
              <span className="tabs-menu">
                {tabName(view.tab)}
                {view.location === "on_device" && " · Downloaded"}
              </span>
            )}
            {/* Series stacks each series into one card; Series first, joined to it, puts the stacks
                ahead of single books and only works while Series is on (embre, 20 November). */}
            {allowSeries && <SeriesSwitch grouping={view.seriesGrouping} onChange={(seriesGrouping) => onChange({ seriesGrouping, page: 0 })} />}
            {!phoneList && <div className="layout-pages">
            <div className="layout-switch" role="radiogroup" aria-label="Layout">
              {LAYOUTS.map((l) => (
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
      {!narrow && chipsShown && (
        <div className="filter-chips" role="group" aria-label="Filters">
          {chips.map((chip) => (
            <FilterChip key={chip.name} chip={chip} />
          ))}
          <span className="filter-chips-divider" aria-hidden />
          <button type="button" className={`filter-chip${view.hideRead ? " is-on" : ""}`} aria-pressed={view.hideRead}
            onClick={() => onChange({ hideRead: !view.hideRead, page: 0 })}>
            Hide finished
          </button>
          <button type="button" className={`filter-chip${view.location === "on_device" ? " is-on" : ""}`} aria-pressed={view.location === "on_device"}
            onClick={() => onChange({ location: view.location === "on_device" ? null : "on_device", page: 0 })}>
            Hide not on device
          </button>
          {onPairing && (
            // Three clicks, like the rest: paired, then not paired, then either.
            <button type="button" className={`filter-chip${paired !== null ? " is-on" : ""}`} aria-pressed={paired === null ? false : paired ? true : "mixed"}
              onClick={() => onPairing(paired === null ? true : paired ? false : null)}>
              {paired === false ? "Not paired" : "Paired"}
            </button>
          )}
          {filterBadge > 0 && (
            <button type="button" className="filter-chips-clear" onClick={clearFilters}>
              Clear all
            </button>
          )}
        </div>
      )}
    </div>
  );
}

interface Chip {
  name: string;
  /** What's chosen in it, "Not …" for the ones left out. */
  chosen: string[];
  entries: MenuEntry[];
  /** Long lists get a search box at the top of their menu. */
  search?: boolean;
  clear: () => void;
}

/** One filter chip: its menu, and while something's chosen, dark with a ✕ that clears it. */
function FilterChip({ chip }: { chip: Chip }) {
  const on = chip.chosen.length > 0;
  const text = !on ? chip.name : chip.chosen.length === 1 ? `${chip.name}: ${chip.chosen[0]}` : `${chip.name}: ${chip.chosen.length}`;
  return (
    <span className={`filter-chip-wrap${on ? " is-on" : ""}`} title={on ? chip.chosen.join(" · ") : undefined}>
      <Menu
        label={chip.name}
        align="start"
        className="filter-chip"
        menuClassName="filter-chip-menu"
        searchLabel={chip.search && chip.entries.length > 8 ? `Find ${chip.name.toLowerCase()}…` : undefined}
        trigger={
          <>
            <span className="filter-chip-text">{text}</span>
            <Icon name="chevronDown" size={12} />
          </>
        }
        items={() => chip.entries}
      />
      {on && (
        <button type="button" className="filter-chip-clear" aria-label={`Clear ${chip.name}`} title={`Clear ${chip.name}`} onClick={chip.clear}>
          <Icon name="close" size={12} />
        </button>
      )}
    </span>
  );
}

const CHIPS_KEY = "tbv.library.filterChips";
/** The chips row is shown until it's turned off with Filter. */
function readChipsShown(): boolean {
  try {
    return localStorage.getItem(CHIPS_KEY) !== "0";
  } catch {
    return true;
  }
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
function FilterPanel({ entries, side, onClose }: { entries: MenuEntry[]; side: boolean; onClose: () => void }) {
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const self = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const page = document.querySelector(".library");
    const update = () => {
      const box = pageScroller(page)?.getBoundingClientRect();
      if (!box) return setPlace({});
      setPlace({ top: box.top + 12, bottom: Math.max(12, window.innerHeight - box.bottom + 12), right: Math.max(12, window.innerWidth - box.right + 16) });
    };
    update();
    // The page makes room for the panel, so no book is hidden under it.
    if (side) page?.classList.add("has-filter-panel");
    window.addEventListener("resize", update);
    return () => {
      page?.classList.remove("has-filter-panel");
      window.removeEventListener("resize", update);
    };
  }, [side]);
  // Clicking anywhere off the panel closes it (embre, 3 December), except the Filter
  // button (it closes it itself) and menus or windows opened over the page.
  useEffect(() => {
    const away = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (!target || self.current?.contains(target)) return;
      if (target.closest('.toolbar-button[aria-label="Filter"], .menu, [role="menu"], .dialog-backdrop')) return;
      onClose();
    };
    document.addEventListener("pointerdown", away, true);
    return () => document.removeEventListener("pointerdown", away, true);
  }, [onClose]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && self.current?.contains(document.activeElement)) onClose();
    };
    document.addEventListener("keydown", key);
    return () => document.removeEventListener("keydown", key);
  }, [onClose]);
  return createPortal(
    <aside ref={self} className={`filter-panel${side ? "" : " is-over"}`} aria-label="Filters" style={place}>
      <div className="filter-panel-head">
        <h2>Filters</h2>
        <button type="button" className="icon-btn" aria-label="Close filters" title="Close" onClick={onClose}>
          <Icon name="close" size={16} />
        </button>
      </div>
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
    </aside>,
    document.body,
  );
}
