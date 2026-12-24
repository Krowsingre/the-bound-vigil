import { useEffect, useRef, useState } from "react";
import type { SortOrder } from "../api/types";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { PHONE_LIST, useNarrow } from "../lib/useNarrow";
import { createPortal } from "react-dom";
import { PageNumbers } from "./Pagination";
import { SORTS, TABS, type Layout, type SeriesGrouping, type LibraryTab, type LibraryView } from "./libraryView";
import { PHONE_SORTS, PhoneToolbar } from "./PhoneToolbar";

const LAYOUTS: { layout: Layout; label: string; icon: "grid" | "list" | "rows" }[] = [
  // "Grid" (embre, 11 December; it was Covers).
  { layout: "grid", label: "Grid", icon: "grid" },
  { layout: "list", label: "List", icon: "list" },
  { layout: "compact", label: "Compact list", icon: "rows" },
];

export function LibraryToolbar({
  view,
  allLabel,
  allowSeries = false,
  continuous = false,
  onContinuous,
  pages = null,
  onFindAlike,
  selecting,
  onSelecting,
  onChange,
  listedLabel,
  total = null,
  noun = { one: "book", many: "books" },
  onSelectAll,
  titleSlot = null,
}: {
  /** Archive on a phone held sideways: the place beside the title for Sort, Select and View. */
  titleSlot?: HTMLElement | null;
  /** Phones: how many the list holds, and what they're called, for the line under the buttons. */
  total?: number | null;
  noun?: { one: string; many: string };
  /** Phones: Select › Select all. */
  onSelectAll?: () => void;
  /** A compendium's own order, first among the sorts ("Your order"). */
  listedLabel?: string;
  view: LibraryView;
  /** The first tab's name, when it isn't "All books". */
  allLabel?: string;
  allowSeries?: boolean;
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
  // iPhone, portrait iPad and a Duo that's closed or upright: Grid or a plain List.
  const phoneList = useNarrow(PHONE_LIST);
  const narrow = useNarrow();
  // The top row's place at the left of the search bar, on a computer.
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  useEffect(() => setSlot(document.getElementById("header-page-start")), []);
  const headerSlot = narrow ? null : slot;
  // Sort, and on a computer Downloaded and Finished: when the toolbar scrolls out of
  // view they move up beside Find alike, and come back with it (embre, 5 December).
  const sortMenu = (className: string) => (
          <Menu
            label={`Sort by ${sortLabel}${view.reverse ? ", reversed" : ""}`}
            className={className}
            trigger={
              <>
                <SortIcon reversed={view.reverse} className="toolbar-icon" />
                <Icon name="chevronDown" size={12} className="toolbar-chevron" />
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
                  hideFirst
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

  // Phones: Sort, Select and View, from embre's concepts (16 December).
  if (narrow && view.tab !== "collections") {
    return (
      <PhoneToolbar
        view={view}
        onChange={onChange}
        sortLabel={PHONE_SORTS.find((s) => s.sort === view.sort)?.label ?? sortLabel}
        total={total}
        noun={noun}
        allowSeries={allowSeries}
        selecting={selecting}
        onSelecting={onSelecting}
        onSelectAll={() => onSelectAll?.()}
        titleSlot={titleSlot}
      />
    );
  }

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
        {view.tab !== "collections" && !tucked && sortMenu("toolbar-button")}
        {view.tab !== "collections" && !narrow && !tucked && stateButtons("toolbar-button")}
        {view.tab !== "collections" && !headerSlot && selectButton("toolbar-button")}
        </div>}
        {view.tab === "collections" && <span className="tabs-menu">{tabName(view.tab)}</span>}
        {view.tab !== "collections" && (
          <>

            <span className="toolbar-divider" aria-hidden />
            {/* Series stacks each series into one card; Series first, joined to it, puts the stacks
                ahead of single books and only works while Series is on (embre, 20 November). */}
            {allowSeries && !narrow && <SeriesSwitch grouping={view.seriesGrouping} onChange={(seriesGrouping) => onChange({ seriesGrouping, page: 0 })} />}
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

type FilterState = "only" | "hide" | "off";

/**
 * One of the toolbar's three-state buttons (embre, 5 December): each click
 * moves on, only these, then these hidden, then no filter. The icon and its
 * colour say which: the accent colour, the highlight colour, or the plain one.
 * Finished starts with hidden instead (embre, 24 December): finished hidden,
 * then only finished, then no filter.
 */
function StateButton({ base, state, icons, titles, hideFirst = false, onNext }: {
  base: string;
  state: FilterState;
  icons: Record<FilterState, "computer" | "cloud" | "bookClosed" | "bookOpen">;
  titles: Record<FilterState, string>;
  hideFirst?: boolean;
  onNext: (next: FilterState) => void;
}) {
  const order: FilterState[] = hideFirst ? ["hide", "only", "off"] : ["only", "hide", "off"];
  const next: FilterState = state === "off" ? order[0] : order[(order.indexOf(state) + 1) % order.length];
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
