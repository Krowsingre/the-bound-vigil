// The side filter of the Archive and Resonance on a computer (embre, 5 December):
// like Calibre's, a list down the right of the books' own details (authors,
// series, tags, genres, format, language, rating, and narrators for audio), each
// name with how many books carry it. A name takes three clicks: only books with
// it, then books without it, then off. The search bar stays the quick filter.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { FacetCount, FacetCounts, ItemKind } from "../api/types";
import { Icon } from "../components/Icon";
import { SearchBox } from "../components/SearchBox";
import { personName } from "../lib/authorNames";
import { languageName } from "../lib/language";
import { formatLabel } from "../lib/queryBooks";
import { NO_EXCLUDE, type LibraryView } from "./libraryView";

type SideList = "authors" | "series" | "tags" | "genres" | "formats" | "languages" | "ratings" | "narrators";

const HEADINGS: { list: SideList; name: string }[] = [
  { list: "authors", name: "Authors" },
  { list: "narrators", name: "Narrators" },
  { list: "series", name: "Series" },
  { list: "tags", name: "Tags" },
  { list: "genres", name: "Genres" },
  { list: "formats", name: "Format" },
  { list: "languages", name: "Language" },
  { list: "ratings", name: "Rating" },
];

const OPEN_KEY = "tbv.sideFilter.open";
const NO_COUNTS: FacetCounts = { authors: [], series: [], tags: [], genres: [], formats: [], languages: [], ratings: [], narrators: [] };

function readOpen(): Set<SideList> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '["authors"]') as SideList[]);
  } catch {
    return new Set(["authors"]);
  }
}

/** A name as the list shows it. */
export function sideLabel(list: SideList, name: string): string {
  if (list === "formats") return formatLabel(name);
  if (list === "languages") return languageName(name);
  if (list === "authors" || list === "narrators") return personName(name);
  if (list === "ratings") return name === "none" ? "Not rated" : `${"★".repeat(Number(name))} ${name} ${name === "1" ? "star" : "stars"}`;
  return name;
}

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** How many names are on in the side filter. */
export function sideFilterCount(view: LibraryView): number {
  return HEADINGS.reduce((n, { list }) => n + (view[list]?.length ?? 0) + (view.exclude[list]?.length ?? 0), 0);
}

export function SideFilter({
  kind,
  view,
  refreshKey,
  onChange,
  onFold,
}: {
  kind: ItemKind;
  view: LibraryView;
  refreshKey: number;
  onChange: (change: Partial<LibraryView>) => void;
  onFold: () => void;
}) {
  const [counts, setCounts] = useState<FacetCounts | null>(null);
  const [open, setOpen] = useState(readOpen);
  const [find, setFind] = useState<Partial<Record<SideList, string>>>({});
  useEffect(() => {
    let current = true;
    void api
      .getLibrary({ kind, shelf: "all", sort: "recently_added", search: null, formats: [], location: null, audioType: view.audioType, page: 0, pageSize: 1, omitFacets: true, facetCounts: true })
      .then(
        (page) => current && setCounts(page.facetCounts ?? NO_COUNTS),
        () => current && setCounts(NO_COUNTS),
      );
    return () => {
      current = false;
    };
  }, [kind, view.audioType, refreshKey]);

  const fold = (list: SideList) => {
    const next = new Set(open);
    if (next.has(list)) next.delete(list);
    else next.add(list);
    setOpen(next);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...next]));
    } catch {
      // Remembering is only a convenience.
    }
  };
  // Only, then not, then off.
  const cycle = (list: SideList, name: string) => {
    const shown = view[list] ?? [];
    const hidden = view.exclude[list] ?? [];
    const without = (names: string[]) => names.filter((n) => !same(n, name));
    const on = shown.some((n) => same(n, name));
    const off = hidden.some((n) => same(n, name));
    onChange({
      [list]: on ? without(shown) : off ? shown : [...shown, name],
      exclude: { ...view.exclude, [list]: on ? [...without(hidden), name] : without(hidden) },
      page: 0,
    });
  };
  const active = sideFilterCount(view);
  const clearAll = () => {
    const change: Partial<LibraryView> = { exclude: { ...NO_EXCLUDE } };
    for (const { list } of HEADINGS) (change as Record<string, string[]>)[list] = [];
    onChange({ ...change, page: 0 });
  };

  const headings = HEADINGS.filter(({ list }) => list !== "narrators" || kind === "audiobooks");
  return (
    <aside className="side-filter" aria-label="Filter">
      <div className="side-filter-head">
        <span className="section-title">Filter</span>
        {active > 0 && (
          <button type="button" className="view-all" onClick={clearAll}>
            Clear all
          </button>
        )}
        <button type="button" className="icon-btn side-filter-fold" aria-label="Hide the side bar" title="Hide the side bar" onClick={onFold}>
          <Icon name="panelRight" size={18} />
        </button>
      </div>
      <div className="side-filter-body">
        {!counts && <p className="muted side-filter-wait">Loading…</p>}
        {counts &&
          headings.map(({ list, name }) => {
            const names: FacetCount[] = counts[list] ?? [];
            if (!names.length) return null;
            const isOpen = open.has(list);
            const on = (view[list]?.length ?? 0) + (view.exclude[list]?.length ?? 0);
            const typed = (find[list] ?? "").trim().toLowerCase();
            const shown = typed ? names.filter((n) => sideLabel(list, n.name).toLowerCase().includes(typed)) : names;
            return (
              <section key={list} className={`side-filter-group${isOpen ? " is-open" : ""}`}>
                <button type="button" className="side-filter-heading" aria-expanded={isOpen} onClick={() => fold(list)}>
                  <Icon name={isOpen ? "chevronDown" : "chevronRight"} size={14} />
                  <span>{name}</span>
                  {on > 0 && <span className="tab-count num">{on}</span>}
                  <span className="side-filter-total num muted">{names.length}</span>
                </button>
                {isOpen && (
                  <>
                    {names.length > 12 && (
                      <SearchBox
                        className="side-filter-find"
                        aria-label={`Find ${name.toLowerCase()}`}
                        placeholder={`Find ${name.toLowerCase()}…`}
                        value={find[list] ?? ""}
                        onValue={(value) => setFind({ ...find, [list]: value })}
                      />
                    )}
                    <ul className="side-filter-names">
                      {shown.map((n) => {
                        const only = (view[list] ?? []).some((x) => same(x, n.name));
                        const not = (view.exclude[list] ?? []).some((x) => same(x, n.name));
                        const label = sideLabel(list, n.name);
                        return (
                          <li key={n.name}>
                            <button
                              type="button"
                              className={`side-filter-name${only ? " is-only" : ""}${not ? " is-not" : ""}`}
                              aria-pressed={only ? true : not ? "mixed" : false}
                              title={only ? `Only ${label}: click to leave it out` : not ? `Leaving out ${label}: click to turn off` : `Only ${label}`}
                              onClick={() => cycle(list, n.name)}
                            >
                              <span className="side-filter-mark" aria-hidden>
                                {only ? <Icon name="check" size={12} /> : not ? <Icon name="close" size={12} /> : null}
                              </span>
                              <span className="side-filter-label">{label}</span>
                              <span className="num muted">{n.count.toLocaleString()}</span>
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </>
                )}
              </section>
            );
          })}
      </div>
    </aside>
  );
}
