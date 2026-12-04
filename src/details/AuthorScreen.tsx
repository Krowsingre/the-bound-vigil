// An author's own screen (embre, 4 December), opened from Edit details with
// "Edit author: <name> ›" and shown in the same window: how the name sorts
// ("Sorted as"), their pen names, and every book of theirs, one by one or by
// series. A book's ••• menu says "A different <name> wrote this" for two
// people with one name (author_people.rs). Nothing is written into book files.

import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../api";
import type { AuthorBook, AuthorName, PersonBook } from "../api/types";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { ChipInput } from "./ChipInput";
import { useSuggestions } from "./Suggest";

/** Offered where the core keeps authors' names and people (not the web version). */
export const canEditAuthor = () =>
  !!api.authorName && !!api.setAuthorName && !!api.setPenNames && !!api.personBooks && !!api.setBookPerson && !!api.authorBooks;

type View = "books" | "series";
const VIEW_KEY = "tbv.author.view";

function savedView(): View {
  try {
    return localStorage.getItem(VIEW_KEY) === "series" ? "series" : "books";
  } catch {
    return "books";
  }
}

/** A to Z the way a shelf is: "The Hound…" under H. */
const titleOrder = (t: string) => t.replace(/^(the|a|an)\s+/i, "").toLowerCase();
const byTitle = (a: PersonBook, b: PersonBook) => titleOrder(a.title).localeCompare(titleOrder(b.title));
const numberText = (n: number | null) => (n === null ? "" : Number.isInteger(n) ? String(n) : String(Number(n.toFixed(2))));
const sameList = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x.toLowerCase() === b[i].toLowerCase());

/** Every other person with this name: their tag (null for the first one) and a book of theirs, to tell them by. */
function otherPeople(all: AuthorBook[], mine: string | null): { person: string | null; title: string; count: number }[] {
  const people = new Map<string, { person: string | null; title: string; count: number }>();
  for (const b of all) {
    if (b.person === mine) continue;
    const key = b.person ?? "";
    const had = people.get(key);
    if (had) had.count += 1;
    else people.set(key, { person: b.person, title: b.title, count: 1 });
  }
  return [...people.values()];
}

export function AuthorScreen({ bookId, name, onBack, onChanged }: { bookId: string; name: string; onBack: () => void; onChanged: () => void }) {
  const toast = useToast();
  const authors = useSuggestions("authors");
  const [saved, setSaved] = useState<AuthorName | null>(null);
  const [books, setBooks] = useState<PersonBook[] | null>(null);
  const [all, setAll] = useState<AuthorBook[]>([]);
  const [sortAs, setSortAs] = useState("");
  const [pens, setPens] = useState<string[]>([]);
  const [view, setView] = useState<View>(savedView);
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const loadBooks = useCallback(async () => {
    const [mine, every] = await Promise.all([api.personBooks!(bookId, name), api.authorBooks!(name)]);
    setBooks(mine);
    setAll(every);
  }, [bookId, name]);

  useEffect(() => {
    let current = true;
    Promise.all([api.authorName!(name), loadBooks()]).then(
      ([found]) => {
        if (!current) return;
        setSaved(found);
        setSortAs(found.sortAs);
        setPens(found.alsoAs);
      },
      (e: unknown) => current && setProblem(String(e)),
    );
    return () => {
      current = false;
    };
  }, [name, loadBooks]);

  const chooseView = (next: View) => {
    setView(next);
    try {
      localStorage.setItem(VIEW_KEY, next);
    } catch {
      // Remembered only while it's open.
    }
  };

  // Which person this book means by the name: null is the first one, who pen names belong to.
  const mine = all.find((b) => b.id === bookId)?.person ?? null;
  const others = otherPeople(all, mine);
  const showPens = !!saved && saved.sameAs === null && mine === null;

  const moveBook = async (book: PersonBook, person: string | null, isNew: boolean) => {
    try {
      await api.setBookPerson!(book.id, book.written, person, isNew);
      toast(isNew ? `“${book.title}” is by a different ${book.written} now.` : `“${book.title}” moved.`);
      onChanged();
      await loadBooks();
    } catch (e) {
      setProblem(String(e));
    }
  };

  const menuFor = (book: PersonBook): MenuEntry[] => {
    // A pen name's book is told apart under that name.
    // Moving between people with one name: only from that name's own screen.
    const theirs = !book.penName && saved?.sameAs === null;
    return [
      { label: `A different ${book.written} wrote this`, icon: "person", onSelect: () => void moveBook(book, null, true) },
      ...(theirs
        ? others.map((o): MenuEntry => ({
            label: `Same ${name} as “${o.title}”${o.count > 1 ? ` and ${o.count - 1} more` : ""}`,
            onSelect: () => void moveBook(book, o.person, false),
          }))
        : []),
    ];
  };

  const groups = useMemo(() => {
    if (!books) return [];
    if (view === "books") return [{ heading: null as string | null, list: [...books].sort(byTitle) }];
    const bySeries = new Map<string, PersonBook[]>();
    for (const b of books) {
      const key = b.series?.trim() || "";
      bySeries.set(key, [...(bySeries.get(key) ?? []), b]);
    }
    return [...bySeries]
      .sort(([a], [b]) => (a === "") === (b === "") ? a.localeCompare(b) : a === "" ? 1 : -1)
      .map(([series, list]) => ({
        heading: `${series || "Not in a series"} · ${list.length === 1 ? "1 book" : `${list.length} books`}`,
        list: series ? [...list].sort((a, b) => (a.seriesIndex ?? Infinity) - (b.seriesIndex ?? Infinity) || byTitle(a, b)) : [...list].sort(byTitle),
      }));
  }, [books, view]);

  const save = async () => {
    if (!saved) return;
    setSaving(true);
    setProblem(null);
    try {
      // Unchanged from the guess: left as a guess, so it follows the name.
      const sort = sortAs.trim() && !(saved.sortFrom === "guess" && sortAs.trim() === saved.sortAs) ? sortAs.trim() : null;
      const sortChanged = sortAs.trim() !== saved.sortAs;
      if (sortChanged) await api.setAuthorName!(name, sort, saved.sameAs);
      if (showPens && !sameList(pens, saved.alsoAs)) await api.setPenNames!(name, pens);
      if (sortChanged || (showPens && !sameList(pens, saved.alsoAs))) {
        toast(`Saved ${name}.`);
        onChanged();
      }
      onBack();
    } catch (e) {
      setProblem(String(e));
      setSaving(false);
    }
  };

  const count = books?.length ?? 0;
  return (
    <div className="author-screen">
      <div className="author-screen-top">
        <button type="button" className="btn btn-quiet btn-small" onClick={onBack} disabled={saving}>
          <Icon name="chevronLeft" size={14} /> Edit details
        </button>
      </div>
      <h2 className="author-screen-name">{name}</h2>
      {saved === null && !problem && <div className="library-loading" aria-busy="true" aria-label="Loading the author" />}
      {saved && (
        <div className="author-screen-fields">
          <label className="field author-screen-row">
            <span>Sorted as</span>
            <input value={sortAs} placeholder="Surname, First names" autoComplete="off" onChange={(e) => setSortAs(e.target.value)} />
          </label>
          {showPens ? (
            <div className="field author-screen-row">
              <span>Pen names</span>
              <ChipInput
                value={pens}
                onChange={setPens}
                suggestions={authors.filter((a) => a.trim().toLowerCase() !== name.trim().toLowerCase())}
                label="Pen names"
                placeholder="Add a pen name"
              />
            </div>
          ) : saved.sameAs ? (
            <p className="field author-screen-row muted">
              <span>Pen name of</span>
              <span>{saved.sameAs}</span>
            </p>
          ) : null}
        </div>
      )}
      {books && (
        <>
          <div className="author-screen-books-head">
            <h3>{count === 1 ? "1 book" : `${count.toLocaleString()} books`}</h3>
            <div className="segmented" role="radiogroup" aria-label="Show books">
              {(
                [
                  ["books", "Books"],
                  ["series", "By series"],
                ] as const
              ).map(([v, text]) => (
                <button key={v} type="button" role="radio" aria-checked={view === v} onClick={() => chooseView(v)}>
                  {text}
                </button>
              ))}
            </div>
          </div>
          <div className="author-screen-list" role="list" aria-label={`Books by ${name}`}>
            {groups.map((g) => (
              <div key={g.heading ?? "all"} role="presentation">
                {g.heading && <div className="author-screen-group">{g.heading}</div>}
                {g.list.map((b) => (
                  <div key={b.id} className={`author-screen-book${b.id === bookId ? " is-this" : ""}`} role="listitem">
                    <span className="author-screen-title" title={b.title}>
                      {b.title}
                    </span>
                    <span className="author-screen-place">
                      {view === "books" ? (b.series ? `${b.series} ${numberText(b.seriesIndex)}`.trim() : "") : numberText(b.seriesIndex)}
                      {b.penName && <em> as {b.written}</em>}
                    </span>
                    <Menu label={`More for “${b.title}”`} className="icon-btn author-screen-more" trigger={<Icon name="more" size={16} />} items={() => menuFor(b)} />
                  </div>
                ))}
              </div>
            ))}
          </div>
        </>
      )}
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onBack} disabled={saving}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void save()} disabled={saving || !saved}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </div>
  );
}
