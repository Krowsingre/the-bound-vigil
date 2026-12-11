// Editing a book's details, or the same details on many books at once. Book
// files never change: an edit is kept beside the book and shows over its own
// details, and taking the edit away shows them again.

import { useEffect, useRef, useState } from "react";
import { useTickRange, withShift } from "../lib/rangePick";
import { counted } from "../lib/counted";
import { useShortcuts } from "../lib/shortcuts";
import { Icon } from "../components/Icon";
import { api } from "../api";
import type { BookPreview, DetailChange, DetailField, DetailFieldName, SeriesPlace } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";
import {
  AUDIO_ONLY, cleanValue, DETAIL_FIELDS, detailsKindOf, effective, isList, labelFor, LISTENING_ONLY, listOf, MUSIC_FIELDS, MUSIC_MASS,
  SPOKEN_FIELDS, SPOKEN_MASS,
} from "../lib/details";
import { isAudio } from "../lib/queryBooks";
import { ChipInput } from "./ChipInput";
import { bulkPlaces, emptyRow, placeChanges, placesFromFields, placesFromRows, rowsOf, SeriesEditor, withOmnibus, type PlaceRow } from "./SeriesEditor";
import type { OmnibusStart } from "./openDetails";
import { SuggestInput, useSuggestions } from "./Suggest";
import { AddOrReplace, joined, type ListMode } from "../components/AddOrReplace";
import { Dialog } from "../components/Dialog";
import { AuthorScreen, canEditAuthor } from "./AuthorScreen";

/** The details that make sense to set on many books at once. */
const MASS_FIELDS: DetailFieldName[] = ["authors", "series", "genres", "publisher", "published", "language"];

type EditGroup = { ids: string[]; list: DetailChange[] };

type Values = Partial<Record<DetailFieldName, string | string[]>>;

/** Shown when the books chosen differ in a detail (embre, 30 November). */
export const MULTIPLE = "Multiple";

/** What every chosen book has in a detail: the value they share, or null where they differ. */
export function sharedValues(all: DetailField[][], names: DetailFieldName[]): Partial<Record<DetailFieldName, string | null>> {
  const out: Partial<Record<DetailFieldName, string | null>> = {};
  for (const name of names) {
    const each = all.map((fields) => {
      const f = fields.find((x) => x.field === name);
      const value = f ? effective(f) : null;
      // Lists compare by their names, so [] and nothing are the same.
      return isList(name) ? JSON.stringify(listOf(value)) : (value ?? "").trim();
    });
    out[name] = each.every((v) => v === each[0]) ? (each[0] ?? "") : null;
  }
  return out;
}

/** Loads many books' details a few at a time. */
async function detailsOf(ids: string[]): Promise<Map<string, DetailField[]>> {
  const out = new Map<string, DetailField[]>();
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      out.set(id, (await api.bookDetails(id)).fields);
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, ids.length) }, worker));
  return out;
}

/** Places as text that's the same whenever they mean the same. */
const samePlaces = (json: string | null | undefined) => {
  try {
    const list = JSON.parse(json ?? "[]") as SeriesPlace[] | null;
    return JSON.stringify((list ?? []).map((p) => [p.name, p.number ?? null, p.end ?? null, p.after ?? null]));
  } catch {
    return json ?? "";
  }
};

const toForm = (field: DetailFieldName, value: string | null) => (isList(field) ? listOf(value) : (value ?? ""));
const fromForm = (value: string | string[]) => (Array.isArray(value) ? JSON.stringify(value) : value);

/** How a starting number counts the chosen books (embre, 2 December). */
export type NumberOrder = "title" | "inTitle" | "number" | "published" | "chosen" | "hand";

const NUMBER_ORDERS: { value: NumberOrder; label: string }[] = [
  { value: "title", label: "By title" },
  { value: "inTitle", label: "By number in the title" },
  { value: "number", label: "By the number each has now" },
  { value: "published", label: "By publication date" },
  { value: "chosen", label: "In the order you chose them" },
  { value: "hand", label: "Your own order" },
];

const formatNumber = (n: number) => String(Number(n.toFixed(2)));

const WORD_NUMBERS = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten", "eleven", "twelve", "thirteen", "fourteen", "fifteen", "sixteen", "seventeen", "eighteen", "nineteen", "twenty"];

/**
 * The number a title gives itself (embre, 3 December: "Harpy … Series Book 4"
 * came 11th by title): "Book 4", "Volume 3", "Vol. 2", "Part 5", "#6",
 * "Book Four". The last one in the title counts, since a series' own name
 * can hold a number ("Get to Know Monster Girls 2: … Book 4").
 */
export function numberInTitle(title: string): number | null {
  const found = [...title.matchAll(/\b(?:book|volume|vol\.?|part|no\.?|number|episode)\s*#?\s*(\d+(?:\.\d+)?|[a-z]+)\b|#\s*(\d+(?:\.\d+)?)/gi)];
  for (const match of found.reverse()) {
    const raw = (match[1] ?? match[2] ?? "").toLowerCase();
    const n = /^\d/.test(raw) ? Number(raw) : WORD_NUMBERS.indexOf(raw) + 1 || NaN;
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/**
 * Each book's number: the one typed for it, or one more than the book before
 * (embre, 3 December: with books missing from a series, the numbers need
 * gaps, like 1, 3, 4, 7). The first book counts from `start`.
 */
export function numbersFor(books: { id: string }[], start: number, typed: Record<string, string>): number[] {
  let last = start - 1;
  return books.map((book) => {
    const own = Number((typed[book.id] ?? "").trim().replace(",", "."));
    last = (typed[book.id] ?? "").trim() !== "" && Number.isFinite(own) && own >= 0 ? own : last + 1;
    return last;
  });
}

/**
 * The books in the order a starting number counts them. Titles compare with
 * their numbers as numbers ("Book 2" before "Book 10"); books with no number
 * or date go last, in the order chosen.
 */
export function orderForNumbering(
  books: BookPreview[],
  order: Exclude<NumberOrder, "hand">,
  detail: (book: BookPreview, field: "series_index" | "published") => string | null,
): BookPreview[] {
  const list = books.map((book, i) => ({ book, i }));
  const last = (a: number | null, b: number | null) => (a === null ? (b === null ? 0 : 1) : b === null ? -1 : a - b);
  if (order === "title") list.sort((a, b) => a.book.title.localeCompare(b.book.title, undefined, { numeric: true, sensitivity: "base" }) || a.i - b.i);
  if (order === "inTitle") list.sort((a, b) => last(numberInTitle(a.book.title), numberInTitle(b.book.title)) || a.i - b.i);
  if (order === "number") {
    const num = (book: BookPreview) => {
      const raw = detail(book, "series_index") ?? (book.seriesIndex === null ? null : String(book.seriesIndex));
      const n = raw === null || raw === "" ? NaN : Number(raw);
      return Number.isFinite(n) ? n : null;
    };
    list.sort((a, b) => last(num(a.book), num(b.book)) || a.i - b.i);
  }
  if (order === "published") {
    const when = (book: BookPreview) => {
      const raw = detail(book, "published");
      const t = raw ? Date.parse(raw.length === 4 ? `${raw}-01-01` : raw) : NaN;
      return Number.isFinite(t) ? t : null;
    };
    list.sort((a, b) => last(when(a.book), when(b.book)) || a.i - b.i);
  }
  return list.map(({ book }) => book);
}

/** Editing one book among others (a book right-clicked inside a selection, or in an open series stack): where it is, and the way on. */
export interface EditStep {
  at: number;
  of: number;
  /** Goes to the book before or after, once this one is saved; `changed` says whether it was. */
  onMove: (dir: 1 | -1, changed: boolean) => void;
}

export function DetailsEditor({ books, onClose: closeEditor, step, omnibus }: { books: BookPreview[]; onClose: (changed: boolean) => void; step?: EditStep; omnibus?: OmnibusStart }) {
  const many = books.length > 1;
  // An author's own screen, shown in this window in place of the form (embre, 4 December).
  const [authorScreen, setAuthorScreen] = useState<string | null>(null);
  // Something changed there is kept already, so the library shows it however this closes.
  const authorChanged = useRef(false);
  const onClose = (changed: boolean) => closeEditor(changed || authorChanged.current);
  // Songs, podcasts and other audio have details of their own (embre, 19 November).
  const kind = detailsKindOf(books);
  const toast = useToast();
  const [fields, setFields] = useState<DetailField[] | null>(many ? [] : null);
  const [values, setValues] = useState<Values>({});
  // Many books: only the details ticked here change.
  const [chosen, setChosen] = useState<Set<DetailFieldName>>(new Set());
  const tickRange = useTickRange();
  // Lists (authors, genres, narrators): add to what a book has, or replace it.
  // Many books start on Add; one book shows its list to change.
  const [modes, setModes] = useState<Partial<Record<DetailFieldName, ListMode>>>({});
  const modeOf = (field: DetailFieldName): ListMode => modes[field] ?? (many && !(kind === "music" && field === "series") ? "add" : "replace");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [confirmation, setConfirmation] = useState<{ groups: EditGroup[]; fields: string[]; count: number } | null>(null);
  // One book: its tags are edited here too (embre, 29 November); many books use Tags on the selection.
  const [tags, setTags] = useState<string[]>(() => (many ? [] : books[0].tags));
  // The tags as saved, read again with the details so moving back to a book shows what it has now.
  const [savedTags, setSavedTags] = useState<string[]>(() => (many ? [] : books[0].tags));
  const [allTags, setAllTags] = useState<string[]>([]);
  useEffect(() => {
    if (!many) void api.allTags().then((list) => setAllTags(list.map((t) => t.name)), () => undefined);
  }, [many]);
  const tagsChanged = !many && JSON.stringify(tags) !== JSON.stringify(savedTags);
  // Previous or Next asked: what happens once the book is saved, instead of closing.
  const afterSave = useRef<((changed: boolean) => void) | null>(null);
  const finish = (changed: boolean) => {
    const then = afterSave.current;
    afterSave.current = null;
    if (then) then(changed || authorChanged.current);
    else onClose(changed);
  };
  const failed = (message: string) => {
    afterSave.current = null;
    setSaving(false);
    setError(message);
  };
  const saveTags = () => (tagsChanged ? api.setBookTags(books[0].id, tags).then(() => undefined) : Promise.resolve());
  const close = useRef(onClose);
  close.current = onClose;
  // One book: its series as rows. Many: one series to put them all in.
  const [seriesRows, setSeriesRows] = useState<PlaceRow[] | null>(null);
  const omnibusShown = useRef(false);
  const [startedPlaces, setStartedPlaces] = useState("[]");
  const [bulkName, setBulkName] = useState("");
  const [bulkStart, setBulkStart] = useState("");
  /** Numbers typed for single books, so a series with books missing keeps its gaps. */
  const [typedNumbers, setTypedNumbers] = useState<Record<string, string>>({});
  // The order a starting number counts in (embre, 2 December): chosen from the menu, or dragged by hand.
  const [numberOrder, setNumberOrder] = useState<NumberOrder>("title");
  const [handOrder, setHandOrder] = useState<string[] | null>(null);
  const [draggingAt, setDraggingAt] = useState<number | null>(null);
  // What the library has, to finish typing from.
  const suggested = {
    series: useSuggestions("series"),
    authors: useSuggestions("authors"),
    genres: useSuggestions("genres"),
    narrators: useSuggestions("narrators"),
    publisher: useSuggestions("publisher"),
    language: useSuggestions("language"),
  } as Partial<Record<DetailFieldName, string[]>>;

  // Many books: each one's details, and what they all share, so the form shows what's there now.
  const [each, setEach] = useState<Map<string, DetailField[]> | null>(null);
  const [shared, setShared] = useState<Partial<Record<DetailFieldName, string | null>>>({});
  useEffect(() => {
    if (!many) return;
    let current = true;
    detailsOf(books.map((b) => b.id)).then(
      (found) => {
        if (!current) return;
        const common = sharedValues([...found.values()], [...MASS_FIELDS, "narrators"]);
        setEach(found);
        setShared(common);
        // A detail they all share starts filled in; nothing changes until it's ticked or typed in.
        const start: Values = {};
        for (const field of MASS_FIELDS) {
          const value = common[field];
          if (field === "series" || value == null || isList(field)) continue;
          start[field] = value;
        }
        setValues((v) => ({ ...start, ...v }));
        if (common.series) setBulkName((n) => n || common.series!);
      },
      () => current && setEach(new Map()),
    );
    return () => {
      current = false;
    };
  }, [many, books]);
  /** The list every chosen book has, or null where they differ. */
  const sharedList = (field: DetailFieldName): string[] | null => {
    const value = shared[field];
    return value == null ? null : listOf(value);
  };

  useEffect(() => {
    if (many) return;
    api.bookDetails(books[0].id).then(
      (d) => {
        setFields(d.fields);
        setTags(d.book.tags);
        setSavedTags(d.book.tags);
        setValues(Object.fromEntries(d.fields.map((f) => [f.field, toForm(f.field, effective(f))])));
        const places = placesFromFields(d.fields);
        setStartedPlaces(JSON.stringify(places));
        const rows = places.length ? rowsOf(places) : [];
        setSeriesRows(omnibus ? withOmnibus(rows, omnibus) : rows.length ? rows : [emptyRow()]);
      },
      (e: unknown) => {
        toast(`Couldn't open the details: ${String(e)}`);
        close.current(false);
      },
    );
  }, [many, books, toast]); // eslint-disable-line react-hooks/exhaustive-deps

  const set = (field: DetailFieldName, value: string | string[]) => {
    setValues((v) => ({ ...v, [field]: value }));
    if (many) setChosen((c) => new Set(c).add(field));
    setError(null);
  };

  /** A list a book has now, as it shows. */
  const listNow = (book: BookPreview, field: DetailFieldName): string[] => {
    const own = many ? each?.get(book.id) : fields;
    if (own) return listOf(effective(own.find((f) => f.field === field) ?? ({} as DetailField)) ?? null);
    return (field === "authors" ? book.authors : field === "genres" ? book.genres : (book.narrators ?? [])) ?? [];
  };
  /** What's typed, joined to what `book` has where the field adds. */
  const typedFor = (book: BookPreview, field: DetailFieldName, typed: string | string[]) =>
    Array.isArray(typed) && modeOf(field) === "add" ? joined(listNow(book, field), typed) : typed;

  /** The chosen books in the order the starting number counts them. */
  const numbered: BookPreview[] = (() => {
    if (!many) return books;
    if (numberOrder === "hand" && handOrder) {
      const byId = new Map<string, BookPreview>(books.map((b) => [b.id, b]));
      return handOrder.flatMap((id) => (byId.has(id) ? [byId.get(id)!] : []));
    }
    return orderForNumbering(books, numberOrder === "hand" ? "chosen" : numberOrder, (book, field) => {
      const f = each?.get(book.id)?.find((x) => x.field === field);
      return f ? effective(f) : null;
    });
  })();

  const startNumber = Number(bulkStart.trim().replace(",", "."));
  const numbers = Number.isFinite(startNumber) ? numbersFor(numbered, startNumber, typedNumbers) : [];

  const changes = (book: BookPreview): DetailChange[] => {
    if (many)
      return [...chosen].flatMap((field) => {
        if (field === "series") {
          const name = bulkName.split(/\s+/).filter(Boolean).join(" ");
          // An empty name takes them out of every series.
          if (!name) return modeOf("series") === "replace" ? placeChanges([]) : [];
          const typed = bulkStart.trim().replace(",", ".");
          const start = typed ? Number(typed) : null;
          if (start !== null && (!Number.isFinite(start) || start < 0 || start >= 100_000))
            throw new Error("The starting number should be a number, like 1.");
          // A number typed for one book that isn't one is asked about, never quietly counted over.
          const wrong = start === null ? undefined : numbered.find((b) => {
            const raw = (typedNumbers[b.id] ?? "").trim().replace(",", ".");
            if (!raw) return false;
            const n = Number(raw);
            return !Number.isFinite(n) || n < 0 || n >= 100_000;
          });
          if (wrong) throw new Error(`The number for “${wrong.title}” should be a number, like 3.`);
          const number = start === null ? null : numbers[numbered.findIndex((b) => b.id === book.id)] ?? null;
          return placeChanges(bulkPlaces(book, name, number, modeOf("series") === "add"));
        }
        const v = values[field] ?? (isList(field) ? [] : "");
        // Adding nothing changes nothing.
        if (Array.isArray(v) && !v.length && modeOf(field) === "add") return [];
        const value = cleanValue(field, fromForm(typedFor(book, field, v)));
        // A book that has this already is left as it is.
        const now = each?.get(book.id)?.find((f) => f.field === field);
        if (now) {
          const shown = effective(now);
          if (isList(field) ? JSON.stringify(listOf(value)) === JSON.stringify(listOf(shown)) : (value ?? "") === (shown ?? "")) return [];
        }
        return [{ field, value }];
      });
    const out: DetailChange[] = [];
    const places = placesFromRows(seriesRows ?? []);
    const placesChanged = samePlaces(JSON.stringify(places)) !== samePlaces(startedPlaces);
    for (const f of fields ?? []) {
      // A song's album and track are edited as plain details.
      if (kind === "music" && f.field === "series_list") continue;
      if (kind !== "music" && (f.field === "series" || f.field === "series_index" || f.field === "series_list")) {
        if (!placesChanged) continue;
        const value = placeChanges(places).find((c) => c.field === f.field)!.value;
        const shown = effective(f);
        if (f.field === "series_list" ? samePlaces(value) === samePlaces(shown) : (value ?? "") === (shown ?? "")) continue;
        const beneath = f.fetched ?? f.own;
        out.push({ field: f.field, value: value !== null && beneath !== null && value === beneath ? null : value });
        continue;
      }
      const typed = values[f.field];
      if (typed === undefined) continue;
      const value = cleanValue(f.field, fromForm(typedFor(book, f.field, typed)));
      const shown = effective(f);
      if (value === (shown ?? (isList(f.field) ? "[]" : ""))) continue;
      // Back to what it would show anyway: take the edit away instead of keeping a copy.
      const beneath = f.fetched ?? f.own;
      out.push({ field: f.field, value: beneath !== null && value === beneath ? null : value });
    }
    return out;
  };

  const save = async () => {
    // Books whose changes come out the same are saved together.
    const groups = new Map<string, EditGroup>();
    try {
      for (const book of books) {
        const list = changes(book);
        if (!list.length) continue;
        const key = JSON.stringify(list);
        const group = groups.get(key) ?? { ids: [], list };
        group.ids.push(book.id);
        groups.set(key, group);
      }
    } catch (e) {
      return failed(e instanceof Error ? e.message : String(e));
    }
    if (!groups.size) {
      if (!tagsChanged) return finish(false);
      setSaving(true);
      return saveTags().then(
        () => {
          if (!afterSave.current) toast(`Saved the details of “${books[0].title}”.`);
          finish(true);
        },
        (e: unknown) => failed(String(e)),
      );
    }
    setSaving(true);
    try {
      const touched = new Set<DetailFieldName>();
      let count = 0;
      for (const group of groups.values()) {
        for (const id of group.ids) {
          const current = (await api.bookDetails(id)).fields;
          const conflicts = group.list.filter((change) => current.some((field) =>
            field.field === change.field && field.fetched !== null && field.fetchedFrom && field.fetchedFrom !== "file" &&
            (field.edited === null || field.edited === field.fetched) && change.value !== null && change.value !== field.fetched
          ));
          if (conflicts.length) {
            count++;
            conflicts.forEach((change) => touched.add(change.field));
          }
        }
      }
      if (count) {
        setSaving(false);
        setConfirmation({ groups: [...groups.values()], fields: DETAIL_FIELDS.filter((entry) => touched.has(entry.field)).map((entry) => entry.label), count });
        return;
      }
      apply([...groups.values()]);
    } catch (failure) {
      failed(String(failure));
    }
  };

  /** How many of the books the ticked changes really change: only those are counted (embre, 1 December). */
  const changing = (() => {
    if (!many || !chosen.size) return books.length;
    try {
      return books.filter((book) => changes(book).length > 0).length;
    } catch {
      return books.length;
    }
  })();

  const apply = (groups: EditGroup[]) => {
    setConfirmation(null);
    setSaving(true);
    groups.reduce<Promise<void>>((done, g) => done.then(() => api.editDetails(g.ids, g.list)), Promise.resolve())
      .then(saveTags)
      .then(
        () => {
          const count = groups.reduce((n, g) => n + g.ids.length, 0);
          if (!afterSave.current) toast(many ? `Changed ${counted(books, count)}.` : `Saved the details of “${books[0].title}”.`);
          finish(true);
        },
        (e: unknown) => failed(String(e)),
      );
  };

  /** Many books that differ in this detail. */
  const differ = (field: DetailFieldName) => many && each !== null && shared[field] === null;

  // Narrators belong to audiobooks only.
  const audio = books.every((b) => isAudio(b.format));
  const listening = kind === "music" ? (many ? MUSIC_MASS : MUSIC_FIELDS) : kind === "spoken" ? (many ? SPOKEN_MASS : SPOKEN_FIELDS) : null;
  const shownFields = (listening
    ? listening.map((field) => DETAIL_FIELDS.find((f) => f.field === field)!)
    : DETAIL_FIELDS.filter(
        (f) =>
          f.field !== "series_index" &&
          f.field !== "series_list" &&
          !LISTENING_ONLY.includes(f.field) &&
          (!many || MASS_FIELDS.includes(f.field) || (audio && f.field === "narrators")) &&
          (audio || !AUDIO_ONLY.includes(f.field)),
      )
  ).map((f) => ({ ...f, label: labelFor(f.field, kind) }));
  // A song's album is one name, not a list of series.
  const plainSeries = kind === "music" && !many;
  const undoEdit = (f: DetailField) => {
    setModes((m) => ({ ...m, [f.field]: "replace" }));
    set(f.field, toForm(f.field, f.fetched ?? f.own));
  };
  const chooseMode = (field: DetailFieldName, mode: ListMode) => {
    if (mode === modeOf(field)) return;
    setModes((m) => ({ ...m, [field]: mode }));
    // Replace shows the list the book has (or all of them share), Add starts empty.
    const had = many ? sharedList(field) : listNow(books[0], field);
    if (had) {
      const typed = (values[field] as string[] | undefined) ?? [];
      set(field, mode === "replace" ? joined(had, typed) : typed.filter((t) => !had.includes(t)));
    }
  };

  // Dragging a book in the starting number's list (embre, 2 December). 0.194 only let the small
  // grip drag, by the page's drag and drop, which phones don't have. Now with pointer events: a
  // mouse drags a row from anywhere but its buttons; a finger from the grip, so the list still scrolls.
  const numberList = useRef<HTMLOListElement>(null);
  const numberDrag = useRef<{ ids: string[]; at: number; startY: number; y: number; moved: boolean; frame: number } | null>(null);
  /** Moves the dragged book to where the pointer is now. */
  const placeNumberDrag = () => {
    const drag = numberDrag.current;
    const list = numberList.current;
    if (!drag?.moved || !list) return;
    const rows = [...list.children] as HTMLElement[];
    let to = 0;
    rows.forEach((row, i) => {
      if (i === drag.at) return;
      const r = row.getBoundingClientRect();
      if (drag.y > r.top + r.height / 2) to++;
    });
    if (to === drag.at) return;
    const ids = [...drag.ids];
    const [moved] = ids.splice(drag.at, 1);
    ids.splice(to, 0, moved);
    drag.ids = ids;
    drag.at = to;
    setHandOrder(ids);
    setNumberOrder("hand");
    setDraggingAt(to);
  };
  // Held near the list's top or bottom edge, it keeps scrolling, even while the pointer stays still.
  const edgeScroll = () => {
    const drag = numberDrag.current;
    const list = numberList.current;
    if (!drag || !list) return;
    const box = list.getBoundingClientRect();
    const before = list.scrollTop;
    if (drag.y < box.top + 24) list.scrollTop -= 8;
    else if (drag.y > box.bottom - 24) list.scrollTop += 8;
    if (list.scrollTop !== before) placeNumberDrag();
    drag.frame = requestAnimationFrame(edgeScroll);
  };
  const startNumberDrag = (e: React.PointerEvent<HTMLLIElement>, i: number) => {
    const target = e.target as HTMLElement;
    if (e.button !== 0 || target.closest("button")) return;
    if (e.pointerType !== "mouse" && !target.closest("[data-drag-handle]")) return;
    e.preventDefault();
    // Held by the list, not the row: a row moved to its new place would let go of the pointer.
    numberList.current?.setPointerCapture(e.pointerId);
    numberDrag.current = { ids: numbered.map((b) => b.id), at: i, startY: e.clientY, y: e.clientY, moved: false, frame: 0 };
  };
  const moveNumberDrag = (e: React.PointerEvent<HTMLOListElement>) => {
    const drag = numberDrag.current;
    if (!drag) return;
    drag.y = e.clientY;
    if (!drag.moved) {
      if (Math.abs(e.clientY - drag.startY) < 4) return;
      drag.moved = true;
      setDraggingAt(drag.at);
      drag.frame = requestAnimationFrame(edgeScroll);
    }
    placeNumberDrag();
  };
  const endNumberDrag = () => {
    if (numberDrag.current) cancelAnimationFrame(numberDrag.current.frame);
    numberDrag.current = null;
    setDraggingAt(null);
  };
  // Closing the editor mid-drag stops the scrolling.
  useEffect(() => () => {
    if (numberDrag.current) cancelAnimationFrame(numberDrag.current.frame);
  }, []);
  const keys = useShortcuts();
  /** Saves this book, then goes on to the one before or after (embre, 2 December). */
  const move = (dir: 1 | -1) => {
    if (!step || saving || fields === null) return;
    const to = step.at + dir;
    if (to < 0 || to >= step.of) return;
    afterSave.current = (changed) => step.onMove(dir, changed);
    void save();
  };
  // Ctrl+← and Ctrl+→ (⌘ on a Mac) move too, with a keyboard.
  const keyMove = (e: React.KeyboardEvent) => {
    if (!step || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
      e.preventDefault();
      move(e.key === "ArrowLeft" ? -1 : 1);
    }
  };

  return (
    <>
    <Dialog
      className={`dialog details-dialog${authorScreen !== null ? " is-author-screen" : ""}`}
      aria-label={many ? "Edit details of many books" : "Edit details"}
      onKeyDown={(e) => {
          // A menu open (an author's book's •••): Escape shuts only the menu.
          if (!e.currentTarget.contains(e.target as Node) || document.querySelector('[role="menu"]')) return;
          if (e.key === "Escape") {
            if (authorScreen !== null) setAuthorScreen(null);
            else onClose(false);
          } else if (authorScreen === null) keyMove(e);
        }}
      closeOnEscape={false}
      onClose={() => onClose(false)}
    >
      {authorScreen !== null ? (
        <AuthorScreen
          bookId={books[0].id}
          name={authorScreen}
          onBack={() => setAuthorScreen(null)}
          onChanged={() => {
            authorChanged.current = true;
          }}
        />
      ) : (
      <>
      <div className="details-head">
        <h2>{many ? `Edit ${counted(books)}` : "Edit details"}</h2>
        {step && (
          <span className="details-step" role="group" aria-label="Books being edited">
            <button type="button" className="icon-btn" aria-label="Previous book" title={keys ? "Previous book (Ctrl+←)" : "Previous book"} disabled={step.at === 0 || saving} onClick={() => move(-1)}>
              <Icon name="chevronLeft" size={16} />
            </button>
            <span className="details-step-count">
              {(step.at + 1).toLocaleString()} of {step.of.toLocaleString()}
            </span>
            <button type="button" className="icon-btn" aria-label="Next book" title={keys ? "Next book (Ctrl+→)" : "Next book"} disabled={step.at + 1 >= step.of || saving} onClick={() => move(1)}>
              <Icon name="chevronRight" size={16} />
            </button>
          </span>
        )}
      </div>
      <p className="muted add-dialog-book">
        {many
          ? "Tick the details to change. They're set the same on every book you chose; the rest stay as they are."
          : books[0].title}
      </p>
      {fields === null || (many && each === null) ? (
        <div className="library-loading" aria-busy="true" aria-label="Loading the details" />
      ) : (
        <div className="details-form">
          {shownFields.map(({ field, label, long }) => {
            const f = fields.find((x) => x.field === field);
            const value = values[field] ?? (isList(field) ? [] : "");
            const off = many && !chosen.has(field);
            return (
              <div key={field} className={`field details-field${off ? " is-off" : ""}`}>
                <span className="details-field-head">
                  {many ? (
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={!off}
                        onChange={(e) => {
                          // Shift: every detail from the one ticked last takes the same tick.
                          const next = new Set(chosen);
                          for (const f of tickRange(shownFields.map((x) => x.field), field, withShift(e)) as DetailFieldName[]) {
                            if (e.target.checked) next.add(f);
                            else next.delete(f);
                          }
                          setChosen(next);
                        }}
                      />
                      {label}
                    </label>
                  ) : (
                    <label htmlFor={`detail-${field}`}>{label}</label>
                  )}
                  {(field !== "series" || plainSeries) && f?.edited !== null && f?.edited !== undefined && (
                    <button type="button" className="view-all" onClick={() => undoEdit(f)}>
                      Undo my edit
                    </button>
                  )}
                </span>
                {field === "series" && !plainSeries ? (
                  many ? (
                    <>
                      {kind !== "music" && (
                        <AddOrReplace mode={modeOf("series")} onChange={(m) => setModes((ms) => ({ ...ms, series: m }))} label="Add to their series or replace them" />
                      )}
                      <div className="series-bulk">
                        <SuggestInput
                          value={bulkName}
                          onChange={(v) => { set("series", v); setBulkName(v); }}
                          all={suggested.series ?? []}
                          label={kind === "music" ? "Album" : "Series"}
                          placeholder={differ("series") ? MULTIPLE : kind === "music" ? "Album name" : "Series name"}
                        />
                        <input
                          inputMode="decimal"
                          autoComplete="off"
                          value={bulkStart}
                          placeholder={kind === "music" ? "First track" : "Starting number"}
                          aria-label={kind === "music" ? "First track" : "Starting number"}
                          onChange={(e) => {
                            set("series", bulkName);
                            setBulkStart(e.target.value);
                          }}
                        />
                      </div>
                      <span className="details-origin">
                        {kind === "music"
                          ? "Becomes the album of every song you chose."
                          : modeOf("series") === "add"
                            ? "Joins the series each book is in; a book with none gets it as its main series."
                            : "Becomes each book's only series."}
                      </span>
                      {bulkStart.trim() && Number.isFinite(Number(bulkStart.trim().replace(",", "."))) && (
                        <div className="series-numbering">
                          <label className="series-numbering-order">
                            <span>Order</span>
                            <select
                              className="series-edit-kind series-numbering-select"
                              value={numberOrder}
                              onChange={(e) => {
                                setNumberOrder(e.target.value as NumberOrder);
                                set("series", bulkName);
                              }}
                            >
                              {NUMBER_ORDERS.filter((o) => o.value !== "hand" || numberOrder === "hand").map((o) => (
                                <option key={o.value} value={o.value}>
                                  {o.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <ol
                            ref={numberList}
                            className="series-numbering-list"
                            aria-label="How the books will be numbered"
                            onPointerMove={moveNumberDrag}
                            onPointerUp={endNumberDrag}
                            onPointerCancel={endNumberDrag}
                            onLostPointerCapture={endNumberDrag}
                          >
                            {numbered.map((book, i) => (
                              <li
                                key={book.id}
                                className={draggingAt === i ? "is-dragging" : undefined}
                                onPointerDown={(e) => startNumberDrag(e, i)}
                              >
                                <span className="series-drag" data-drag-handle title="Drag to change the order" aria-hidden>
                                  <Icon name="menu" size={14} />
                                </span>
                                <input
                                  className="series-numbering-number"
                                  inputMode="decimal"
                                  autoComplete="off"
                                  aria-label={`Number for “${book.title}”`}
                                  title="Type a number to skip books you don't have; the ones after count on from it"
                                  value={typedNumbers[book.id] ?? formatNumber(numbers[i] ?? 0)}
                                  onPointerDown={(e) => e.stopPropagation()}
                                  onFocus={(e) => e.currentTarget.select()}
                                  onChange={(e) => {
                                    const v = e.target.value;
                                    setTypedNumbers((t) => ({ ...t, [book.id]: v }));
                                    set("series", bulkName);
                                  }}
                                  onBlur={(e) => {
                                    // Back to counting on when emptied.
                                    if (!e.target.value.trim()) setTypedNumbers(({ [book.id]: _, ...rest }) => rest);
                                  }}
                                />
                                <span className="series-numbering-title">{book.title}</span>
                                <span className="series-numbering-moves">
                                  <button type="button" className="icon-btn" aria-label={`Move “${book.title}” up`} disabled={i === 0} onClick={() => {
                                    const ids = numbered.map((b) => b.id);
                                    [ids[i - 1], ids[i]] = [ids[i], ids[i - 1]];
                                    setHandOrder(ids);
                                    setNumberOrder("hand");
                                  }}>
                                    <Icon name="chevronUp" size={14} />
                                  </button>
                                  <button type="button" className="icon-btn" aria-label={`Move “${book.title}” down`} disabled={i + 1 === numbered.length} onClick={() => {
                                    const ids = numbered.map((b) => b.id);
                                    [ids[i + 1], ids[i]] = [ids[i], ids[i + 1]];
                                    setHandOrder(ids);
                                    setNumberOrder("hand");
                                  }}>
                                    <Icon name="chevronDown" size={14} />
                                  </button>
                                </span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </>
                  ) : (
                    <div ref={(el) => {
                      // Mark as omnibus opens here, at the series rows.
                      if (omnibus && el && seriesRows && !omnibusShown.current) {
                        omnibusShown.current = true;
                        el.scrollIntoView({ block: "center" });
                      }
                    }}>
                      <SeriesEditor rows={seriesRows ?? []} onChange={setSeriesRows} all={suggested.series ?? []} />
                    </div>
                  )
                ) : null}
                {(field !== "series" || plainSeries) && Array.isArray(value) && (
                  <AddOrReplace mode={modeOf(field)} onChange={(m) => chooseMode(field, m)} label={`Add to or replace ${label.toLowerCase()}`} />
                )}
                {Array.isArray(value) && modeOf(field) === "add" && !many && listNow(books[0], field).length > 0 && (
                  <span className="details-origin">Joins {listNow(books[0], field).join(", ")}.</span>
                )}
                {Array.isArray(value) && modeOf(field) === "add" && many && !!sharedList(field)?.length && (
                  <span className="details-origin">Joins {sharedList(field)!.join(", ")}.</span>
                )}
                {field === "series" && !plainSeries ? null : Array.isArray(value) ? (
                  <>
                    <ChipInput
                      value={value}
                      onChange={(v) => set(field, v)}
                      suggestions={suggested[field]}
                      label={label}
                      placeholder={differ(field) ? MULTIPLE : field === "genres" ? "Type a genre and press Enter" : "Type a name and press Enter"}
                    />
                    {/* Each author's own screen: how they sort, their pen names and books (embre, 4 December). */}
                    {field === "authors" && !many && canEditAuthor() && value.length > 0 && (
                      <div className="details-author-links">
                        {value.map((name) => (
                          <button key={name} type="button" className="btn btn-quiet btn-small" onClick={() => setAuthorScreen(name)}>
                            Edit author: {name} <Icon name="chevronRight" size={14} />
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                ) : long ? (
                  <textarea id={`detail-${field}`} rows={6} value={value} onChange={(e) => set(field, e.target.value)} />
                ) : suggested[field] ? (
                  <SuggestInput
                    id={`detail-${field}`}
                    value={value}
                    onChange={(v) => set(field, v)}
                    all={suggested[field] ?? []}
                    label={many ? label : undefined}
                    placeholder={differ(field) ? MULTIPLE : field === "language" ? "Like en or English" : undefined}
                  />
                ) : (
                  <input
                    id={`detail-${field}`}
                    value={value}
                    autoComplete="off"
                    inputMode={field === "series_index" || field === "disc" ? "decimal" : undefined}
                    placeholder={
                      differ(field)
                        ? MULTIPLE
                        : field === "published"
                        ? "Like 1897 or 1897-05-26"
                        : field === "language"
                          ? "Like en or English"
                          : undefined
                    }
                    aria-label={many ? label : undefined}
                    onChange={(e) => set(field, e.target.value)}
                  />
                )}
              </div>
            );
          })}
          {!many && (
            <div className="field details-field">
              <span className="details-field-head">
                <label>Tags</label>
              </span>
              <ChipInput value={tags} onChange={setTags} suggestions={allTags} label="Tags" placeholder="Type a tag and press Enter" />
            </div>
          )}
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={() => onClose(false)}>
          Cancel
        </button>
        {step && (
          <>
            <button type="button" className="btn btn-quiet" disabled={step.at === 0 || saving || fields === null} onClick={() => move(-1)}>
              Previous
            </button>
            <button type="button" className="btn btn-quiet" disabled={step.at + 1 >= step.of || saving || fields === null} onClick={() => move(1)}>
              Next
            </button>
          </>
        )}
        <button
          type="button"
          className="btn btn-primary"
          disabled={saving || fields === null || (many && (!chosen.size || !changing))}
          onClick={save}
        >
          {many ? (chosen.size && !changing ? "Nothing to change" : `Change ${counted(books, changing)}`) : "Save"}
        </button>
      </div>
      </>
      )}
    </Dialog>
    {confirmation && (
      <ConfirmDialog
        title="Replace details found online?"
        body={confirmation.fields.join(", ") + (confirmation.count === 1 ? " on one book" : " on " + confirmation.count + " books") + " will use your edits."}
        confirm="Apply my edits"
        onConfirm={() => apply(confirmation.groups)}
        onCancel={() => {
          afterSave.current = null;
          setConfirmation(null);
        }}
      />
    )}
    </>
  );
}
