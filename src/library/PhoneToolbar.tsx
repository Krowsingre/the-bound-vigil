// The phone's toolbar, from embre's concepts (16 December): three labelled
// buttons, Sort, Select and View, each opening a small panel hanging from it,
// and a line under them with how many books there are and the sort in use.
// Phones only; the computer keeps its own toolbar.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { personName } from "../lib/authorNames";
import type { SortOrder } from "../api/types";
import { Icon } from "../components/Icon";
import { excludeCount, NO_FILTERS, TABS, type Layout, type LibraryView, type SeriesGrouping } from "./libraryView";

/** The sorts a phone offers (embre: Recent split into Last read and Recently added; no Custom). */
export const PHONE_SORTS: { sort: SortOrder; label: string }[] = [
  { sort: "recently_opened", label: "Last read" },
  { sort: "recently_added", label: "Recently added" },
  { sort: "title", label: "Title" },
  { sort: "author", label: "Author" },
  { sort: "series", label: "Series" },
];

type Open = "sort" | "select" | "view" | null;

export function PhoneToolbar({
  view,
  onChange,
  sortLabel,
  total,
  noun,
  allowSeries,
  selecting,
  onSelecting,
  onSelectAll,
  titleSlot = null,
}: {
  /** Archive on a phone held sideways (embre, 18 December): the buttons sit beside the title, and
   *  once that scrolls away they move up into the top bar, as the computer's do. */
  titleSlot?: HTMLElement | null;
  view: LibraryView;
  onChange: (change: Partial<LibraryView>) => void;
  /** The name of the sort in use, for the line under the buttons. */
  sortLabel?: string;
  /** How many books the list holds, once known. */
  total?: number | null;
  /** "book"/"books" and the like. */
  noun: { one: string; many: string };
  /** Group series: left out where series can't stack. */
  allowSeries: boolean;
  /** While choosing, Select reads Done and ends it. */
  selecting: boolean;
  onSelecting: (on: boolean) => void;
  onSelectAll: () => void;
}) {
  const [open, setOpen] = useState<Open>(null);
  const root = useRef<HTMLDivElement>(null);
  const tools = useRef<HTMLDivElement>(null);
  // Held sideways: watch the buttons' place beside the title, and move them to the top bar
  // while it's scrolled out of sight.
  const [tucked, setTucked] = useState(false);
  const [headerSlot, setHeaderSlot] = useState<HTMLElement | null>(null);
  useEffect(() => {
    setHeaderSlot(titleSlot ? document.getElementById("header-page-end") : null);
    if (!titleSlot || typeof IntersectionObserver === "undefined") {
      setTucked(false);
      return;
    }
    const watch = new IntersectionObserver(([entry]) => setTucked(!entry.isIntersecting));
    watch.observe(titleSlot);
    return () => watch.disconnect();
  }, [titleSlot]);
  // A tap anywhere else, or Escape, closes the panel.
  useEffect(() => {
    if (!open) return;
    const away = (event: PointerEvent) => {
      const target = event.target as Node;
      if (!root.current?.contains(target) && !tools.current?.contains(target)) setOpen(null);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(null);
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const button = (which: Exclude<Open, null>, label: string) => (
    <button
      type="button"
      className={`phone-tool${open === which ? " is-open" : ""}`}
      aria-expanded={open === which}
      aria-haspopup="true"
      onClick={() => setOpen(open === which ? null : which)}
    >
      {label}
    </button>
  );
  // Filters a phone has no buttons for (an author tapped in a book's menu, or ones left
  // from a computer-sized screen) are named under the buttons with a way to clear them,
  // so books never go missing without a word. Hide finished and Downloaded only stay.
  const hidden = [
    ...(view.tab !== "all" ? [TABS.find((t) => t.tab === view.tab)?.label ?? ""] : []),
    ...(view.onlyRead ? ["Finished only"] : []),
    ...(view.location === "cloud_only" ? ["Only on the cloud"] : []),
    ...[view.authors, view.narrators].flat().map(personName),
    ...[view.series, view.tags, view.genres, view.formats, view.languages].flat(),
    ...view.ratings.map((r) => `${r}★`),
    ...(excludeCount(view.exclude) > 0 ? [`${excludeCount(view.exclude)} left out`] : []),
  ].filter(Boolean);
  const clearHidden = () =>
    onChange({ ...NO_FILTERS, downloadable: view.downloadable, hideRead: view.hideRead, location: view.location === "on_device" ? "on_device" : null, tab: "all", page: 0 });
  const grouped = view.seriesGrouping !== "individual";
  const layout: Layout = view.layout === "grid" ? "grid" : "compact";

  let panel: ReactNode = null;
  if (open === "sort") {
    panel = (
      <div className="phone-panel-list" role="menu" aria-label="Sort">
        {PHONE_SORTS.map(({ sort, label }) => {
          const on = view.sort === sort;
          return (
            <button
              key={sort}
              type="button"
              role="menuitemradio"
              aria-checked={on}
              className="phone-panel-row"
              // The sort in use, chosen again, turns round.
              onClick={() => {
                onChange(on ? { reverse: !view.reverse, page: 0 } : { sort, reverse: false, page: 0 });
                setOpen(null);
              }}
            >
              <span>{label}</span>
              {on && (
                <span className="phone-panel-mark">
                  {view.reverse && <span className="phone-panel-reversed">Reversed</span>}
                  <Icon name="check" size={18} />
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  } else if (open === "select") {
    panel = (
      <div className="phone-panel-list" role="menu" aria-label="Select">
        <button type="button" role="menuitem" className="phone-panel-row" onClick={() => { onSelecting(true); setOpen(null); }}>
          Select items
        </button>
        <button type="button" role="menuitem" className="phone-panel-row" disabled={!total} onClick={() => { onSelectAll(); setOpen(null); }}>
          Select all
        </button>
      </div>
    );
  } else if (open === "view") {
    // Everything here takes effect straight away (embre: no Apply or Reset).
    panel = (
      <div className="phone-panel-view" aria-label="View">
        <div className="phone-segmented" role="radiogroup" aria-label="Layout">
          {(["grid", "compact"] as const).map((value) => (
            <button key={value} type="button" role="radio" aria-checked={layout === value} onClick={() => onChange({ layout: value, page: 0 })}>
              {value === "grid" ? "Grid" : "List"}
            </button>
          ))}
        </div>
        {allowSeries && (
          <Switch label="Group series" on={grouped}
            onToggle={() => onChange({ seriesGrouping: (grouped ? "individual" : "mixed") as SeriesGrouping, page: 0 })} />
        )}
        <div className="phone-panel-rule" />
        <Switch label="Hide finished books" on={view.hideRead} onToggle={() => onChange({ hideRead: !view.hideRead, onlyRead: false, page: 0 })} />
        <Switch label="Downloaded only" on={view.location === "on_device"}
          onToggle={() => onChange({ location: view.location === "on_device" ? null : "on_device", page: 0 })} />
      </div>
    );
  }

  const buttons = (
    <div className="phone-tools" role="toolbar" aria-label="Sort, select and view">
      {button("sort", "Sort")}
      {selecting ? (
        <button type="button" className="phone-tool is-open" aria-pressed onClick={() => { setOpen(null); onSelecting(false); }}>
          Done
        </button>
      ) : button("select", "Select")}
      {button("view", "View")}
    </div>
  );
  const shownPanel = open && <div className={`phone-panel is-${open}`} role="dialog" aria-label={open[0].toUpperCase() + open.slice(1)}>{panel}</div>;
  const place = titleSlot && (tucked ? headerSlot : titleSlot);

  return (
    <div className="phone-toolbar" ref={root}>
      {place ? createPortal(
        <div className={`phone-tools-beside${tucked ? " is-tucked" : ""}`} ref={tools}>
          {buttons}
          {shownPanel}
        </div>,
        place,
      ) : (
        <>
          {buttons}
          {shownPanel}
        </>
      )}
      {hidden.length > 0 && (
        <div className="phone-hidden-filters">
          <span>Showing only: {hidden.join(", ")}</span>
          <button type="button" className="phone-hidden-clear" onClick={clearHidden}>Show all</button>
        </div>
      )}
      <div className="phone-count-line">
        <span className="phone-count num">
          {total == null ? "" : `${total.toLocaleString()} ${total === 1 ? noun.one : noun.many}`}
        </span>
        <span className="phone-sort-name">{sortLabel}{view.reverse ? ", reversed" : ""}</span>
      </div>
    </div>
  );
}

function Switch({ label, on, onToggle }: { label: string; on: boolean; onToggle: () => void }) {
  return (
    <button type="button" role="switch" aria-checked={on} className="phone-switch-row" onClick={onToggle}>
      <span>{label}</span>
      <span className="switch" aria-hidden><span className="switch-knob" /></span>
    </button>
  );
}
