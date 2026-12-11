// The side filter of the Archive and Resonance on a computer (embre, 5 December):
// like Calibre's, a list down the right of the books' own details (authors,
// series, tags, genres, format, language, rating, and narrators for audio), each
// name with how many books carry it. A name takes three clicks: only books with
// it, then books without it, then off. The search bar stays the quick filter.

import { Fragment, useEffect, useState } from "react";
import { api } from "../api";
import type { FacetCount, FacetCounts, ItemKind } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { openContextMenu } from "../components/ContextMenu";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import type { MenuEntry } from "../components/Menu";
import { SearchBox } from "../components/SearchBox";
import { useToast } from "../components/Toast";
import { AuthorScreen, canEditAuthor } from "../details/AuthorScreen";
import { firstLast, lastFirst, personName } from "../lib/authorNames";
import { booksWith, canRemove, renameOn, RENAMABLE, type NamedList } from "./renameName";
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
const LETTERS_KEY = "tbv.sideFilter.letters";
/** Lists folded under the first letter of their names (embre, 5 December); authors by surname. */
const LETTERED: readonly SideList[] = ["authors", "series", "tags", "genres"];
const NO_COUNTS: FacetCounts = { authors: [], series: [], tags: [], genres: [], formats: [], languages: [], ratings: [], narrators: [] };

function readOpen(): Set<SideList> {
  try {
    return new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? '["authors"]') as SideList[]);
  } catch {
    return new Set(["authors"]);
  }
}

function readLetters(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(LETTERS_KEY) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** The letter a name folds under: the surname's for authors, # for numbers and signs. */
export function letterOf(list: SideList, entry: FacetCount): string {
  const text = list === "authors" ? (entry.sort ?? lastFirst(firstLast(personName(entry.name)))) : entry.name;
  const first = text.trim().normalize("NFD").replace(/[\u0300-\u036f]/g, "").charAt(0).toUpperCase();
  return /[A-Z]/.test(first) ? first : "#";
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
  onEdited,
  ids,
}: {
  /** Only these books are counted: a compendium's (embre, 11 December). */
  ids?: string[];
  kind: ItemKind;
  view: LibraryView;
  refreshKey: number;
  onChange: (change: Partial<LibraryView>) => void;
  onFold: () => void;
  /** Books' details were changed from here (a rename): the page reads them again. */
  onEdited: () => void;
}) {
  const toast = useToast();
  const [counts, setCounts] = useState<FacetCounts | null>(null);
  const [open, setOpen] = useState(readOpen);
  const [letters, setLetters] = useState(readLetters);
  const [find, setFind] = useState<Partial<Record<SideList, string>>>({});
  // The right-click choices: renaming or removing a name on every book, or an author's own screen.
  const [renaming, setRenaming] = useState<{ list: NamedList; entry: FacetCount; to: string } | null>(null);
  const [removing, setRemoving] = useState<{ list: NamedList; entry: FacetCount } | null>(null);
  const [author, setAuthor] = useState<{ bookId: string; name: string } | null>(null);
  const [working, setWorking] = useState(false);
  useEffect(() => {
    let current = true;
    void api
      .getLibrary({ kind: ids ? undefined : kind, shelf: "all", sort: "recently_added", search: null, formats: [], location: null, audioType: ids ? undefined : view.audioType, ids, page: 0, pageSize: 1, omitFacets: true, facetCounts: true })
      .then(
        (page) => current && setCounts(page.facetCounts ?? NO_COUNTS),
        () => current && setCounts(NO_COUNTS),
      );
    return () => {
      current = false;
    };
  }, [kind, view.audioType, refreshKey, ids]);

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
  const foldLetter = (list: SideList, letter: string) => {
    const key = `${list}:${letter}`;
    const next = new Set(letters);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    setLetters(next);
    try {
      localStorage.setItem(LETTERS_KEY, JSON.stringify([...next]));
    } catch {
      // Remembering is only a convenience.
    }
  };

  /** A chosen name renamed (or gone): the filter follows it, so it never hangs on unseen. */
  const follow = (list: SideList, from: string, to: string | null) => {
    const swap = (names: string[]) => {
      const kept = names.filter((n) => !same(n, from));
      return kept.length === names.length || to === null || kept.some((n) => same(n, to)) ? kept : [...kept, to];
    };
    const shown = view[list] ?? [];
    const hidden = view.exclude[list] ?? [];
    if (!shown.some((n) => same(n, from)) && !hidden.some((n) => same(n, from))) return;
    onChange({ [list]: swap(shown), exclude: { ...view.exclude, [list]: swap(hidden) }, page: 0 });
  };

  const rename = async () => {
    if (!renaming) return;
    const { list, entry, to } = renaming;
    setWorking(true);
    try {
      const books = await booksWith(kind, list, entry.name, view.audioType);
      const changed = await renameOn(books, list, entry.name, to.trim());
      follow(list, entry.name, to.trim());
      toast(changed ? `Renamed “${sideLabel(list, entry.name)}” to “${to.trim()}” on ${changed === 1 ? "1 book" : `${changed.toLocaleString()} books`}.` : "Nothing needed changing.");
      setRenaming(null);
      onEdited();
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    } finally {
      setWorking(false);
    }
  };

  const remove = async () => {
    if (!removing) return;
    const { list, entry } = removing;
    setWorking(true);
    try {
      const books = await booksWith(kind, list, entry.name, view.audioType);
      const changed = await renameOn(books, list, entry.name, null);
      follow(list, entry.name, null);
      toast(changed ? `Removed “${sideLabel(list, entry.name)}” from ${changed === 1 ? "1 book" : `${changed.toLocaleString()} books`}.` : "Nothing needed changing.");
      setRemoving(null);
      onEdited();
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    } finally {
      setWorking(false);
    }
  };

  const editAuthor = async (entry: FacetCount) => {
    try {
      const books = await booksWith(kind, "authors", entry.name, view.audioType);
      if (books[0]) setAuthor({ bookId: books[0].id, name: personName(entry.name) });
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    }
  };

  const nameMenu = (list: SideList, entry: FacetCount): MenuEntry[] => {
    if (!RENAMABLE.includes(list) || entry.count === 0) return [];
    const named = list as NamedList;
    return [
      { label: "Rename…", icon: "edit", onSelect: () => setRenaming({ list: named, entry, to: personName(entry.name) }) },
      ...(list === "authors" && canEditAuthor() ? [{ label: "Edit author", icon: "person" as const, onSelect: () => void editAuthor(entry) }] : []),
      ...(canRemove(named) ? [{ label: "Remove from all books", icon: "trash" as const, danger: true, onSelect: () => setRemoving({ list: named, entry }) }] : []),
    ];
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
            const listed: FacetCount[] = counts[list] ?? [];
            // A chosen name no book has any more (renamed, say) stays in the list at 0, so
            // it can be seen and turned off; it never filters on unseen (embre, 5 December).
            const chosenNames = [...(view[list] ?? []), ...(view.exclude[list] ?? [])];
            const gone = chosenNames
              .filter((c, i) => !listed.some((n) => same(n.name, c)) && chosenNames.findIndex((x) => same(x, c)) === i)
              .map((name): FacetCount => ({ name, count: 0 }));
            const names = [...listed, ...gone];
            if (!names.length) return null;
            const isOpen = open.has(list);
            const on = (view[list]?.length ?? 0) + (view.exclude[list]?.length ?? 0);
            const typed = (find[list] ?? "").trim().toLowerCase();
            const shown = typed ? names.filter((n) => sideLabel(list, n.name).toLowerCase().includes(typed)) : names;
            const isChosen = (name: string) => chosenNames.some((c) => same(c, name));
            // Typing in Find shows the matches as one list; otherwise they fold by letter.
            const lettered = LETTERED.includes(list) && !typed;
            const byLetter: [string, FacetCount[]][] = [];
            if (lettered) {
              const groups = new Map<string, FacetCount[]>();
              for (const n of names) {
                const letter = letterOf(list, n);
                groups.set(letter, [...(groups.get(letter) ?? []), n]);
              }
              byLetter.push(...[...groups].sort(([a], [b]) => (a === "#" ? -1 : b === "#" ? 1 : a.localeCompare(b))));
            }
            const nameRow = (n: FacetCount, indent: boolean) => {
              const only = (view[list] ?? []).some((x) => same(x, n.name));
              const not = (view.exclude[list] ?? []).some((x) => same(x, n.name));
              const label = sideLabel(list, n.name);
              const menu = nameMenu(list, n);
              return (
                <li key={n.name}>
                  <button
                    type="button"
                    className={`side-filter-name${only ? " is-only" : ""}${not ? " is-not" : ""}${indent ? " is-lettered" : ""}${n.count === 0 ? " is-gone" : ""}`}
                    aria-pressed={only ? true : not ? "mixed" : false}
                    title={only ? `Only ${label}: click to leave it out` : not ? `Leaving out ${label}: click to turn off` : `Only ${label}`}
                    onClick={() => cycle(list, n.name)}
                    onContextMenu={menu.length ? (e) => openContextMenu(e, label, menu) : undefined}
                  >
                    <span className="side-filter-mark" aria-hidden>
                      {only ? <Icon name="check" size={12} /> : not ? <Icon name="close" size={12} /> : null}
                    </span>
                    <span className="side-filter-label">{label}</span>
                    <span className="num muted">{n.count.toLocaleString()}</span>
                  </button>
                </li>
              );
            };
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
                      {lettered
                        ? byLetter.map(([letter, group]) => {
                            const key = `${list}:${letter}`;
                            const letterOpen = letters.has(key);
                            const chosen = group.filter((n) => isChosen(n.name)).length;
                            return (
                              <Fragment key={letter}>
                                <li>
                                  <button type="button" className="side-filter-letter" aria-expanded={letterOpen} onClick={() => foldLetter(list, letter)}>
                                    <Icon name={letterOpen ? "chevronDown" : "chevronRight"} size={12} />
                                    <span>{letter}</span>
                                    {chosen > 0 && <span className="tab-count num">{chosen}</span>}
                                    <span className="side-filter-total num muted">{group.length}</span>
                                  </button>
                                </li>
                                {letterOpen && group.map((n) => nameRow(n, true))}
                              </Fragment>
                            );
                          })
                        : shown.map((n) => nameRow(n, false))}
                    </ul>
                  </>
                )}
              </section>
            );
          })}
      </div>
      {renaming && (
        <ConfirmDialog
          title={`Rename “${sideLabel(renaming.list, renaming.entry.name)}”`}
          body={
            <>
              <p className="muted">
                Changes it on {renaming.entry.count === 1 ? "the 1 book" : `all ${renaming.entry.count.toLocaleString()} books`} that have it. The book files aren't changed.
              </p>
              <input
                className="input"
                aria-label="New name"
                autoFocus
                value={renaming.to}
                onChange={(e) => setRenaming({ ...renaming, to: e.target.value })}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && renaming.to.trim() && renaming.to.trim() !== personName(renaming.entry.name) && !working) void rename();
                }}
              />
            </>
          }
          confirm={working ? "Renaming…" : "Rename"}
          confirmDisabled={working || !renaming.to.trim() || renaming.to.trim() === personName(renaming.entry.name)}
          onConfirm={() => void rename()}
          onCancel={() => !working && setRenaming(null)}
        />
      )}
      {removing && (
        <ConfirmDialog
          title={`Remove “${sideLabel(removing.list, removing.entry.name)}”?`}
          body={`It comes off ${removing.entry.count === 1 ? "the 1 book" : `all ${removing.entry.count.toLocaleString()} books`} that have it. The book files aren't changed.`}
          confirm={working ? "Removing…" : "Remove from all books"}
          danger
          confirmDisabled={working}
          onConfirm={() => void remove()}
          onCancel={() => !working && setRemoving(null)}
        />
      )}
      {author && (
        <Dialog className="dialog details-dialog is-author-screen" aria-label={`Edit author: ${author.name}`} onClose={() => setAuthor(null)}>
          <AuthorScreen bookId={author.bookId} name={author.name} onBack={() => setAuthor(null)} onChanged={onEdited} />
        </Dialog>
      )}
    </aside>
  );
}
