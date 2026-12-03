// View info edits in place (embre, 3 December): a click on a detail turns it into
// its box, Enter or clicking away keeps it, Escape leaves it as it was. Book files
// never change: each edit is kept beside the book, as Edit details keeps them.

import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "../api";
import type { DetailChange, DetailField, DetailFieldName } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { cleanValue, effective, isList, listOf, placesFromFields } from "../lib/details";
import { ChipInput } from "./ChipInput";
import { emptyRow, placeChanges, placesFromRows, rowsOf, SeriesEditor, type PlaceRow } from "./SeriesEditor";
import { SuggestInput, useSuggestions } from "./Suggest";

const blank = (field: DetailFieldName): DetailField => ({ field, own: null, fetched: null, fetchedFrom: null, edited: null });

/** The change that shows `value` in a detail: none when it shows already, the edit taken away when it's what shows beneath. */
export function changeFor(f: DetailField, value: string): DetailChange | null {
  const shown = effective(f) ?? (isList(f.field) ? "[]" : "");
  if (value === shown || (isList(f.field) && JSON.stringify(listOf(value)) === JSON.stringify(listOf(shown)))) return null;
  const beneath = f.fetched ?? f.own;
  return { field: f.field, value: beneath !== null && value === beneath ? null : value };
}

/** Undo my edit: shows what was there before the edit again. */
function UndoEdit({ bookId, fields, onSaved }: { bookId: string; fields: DetailField[]; onSaved: () => void }) {
  const toast = useToast();
  const edited = fields.filter((f) => f.edited !== null);
  if (!edited.length) return null;
  return (
    <button
      type="button"
      className="view-all details-undo"
      onClick={(e) => {
        e.stopPropagation();
        api.editDetails([bookId], edited.map((f) => ({ field: f.field, value: null }))).then(onSaved, (err: unknown) => toast(String(err)));
      }}
    >
      Undo my edit
    </button>
  );
}

/** Clicked or Enter: starts editing. */
function editProps(start: () => void, label: string) {
  return {
    role: "button",
    tabIndex: 0,
    title: `Edit ${label.toLowerCase()}`,
    onClick: (e: React.MouseEvent) => {
      // A link or button inside (a genre, Undo my edit) does its own thing.
      if ((e.target as HTMLElement).closest("a, button")) return;
      start();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.target === e.currentTarget && (e.key === "Enter" || e.key === " ")) {
        e.preventDefault();
        start();
      }
    },
  };
}

/** Focuses the first box once editing starts. */
function useFocusFirst(on: boolean) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!on) return;
    const first = box.current?.querySelector<HTMLInputElement | HTMLTextAreaElement>("input, textarea");
    first?.focus();
    if (first && "select" in first && first.tagName === "INPUT") first.select();
  }, [on]);
  return box;
}

/**
 * One detail: shown as `children` (or `empty` when it has none), edited in place.
 * Lists are chips, Description a text box; the others a line that suggests what the library has.
 */
export function EditableDetail({
  bookId,
  fields,
  field,
  label,
  long = false,
  onSaved,
  children,
  empty = "—",
  className = "",
  as: Tag = "div",
  inputClass,
  undo = true,
}: {
  bookId: string;
  fields: DetailField[];
  field: DetailFieldName;
  label: string;
  long?: boolean;
  onSaved: () => void;
  children?: ReactNode;
  empty?: ReactNode;
  className?: string;
  as?: "div" | "span" | "p" | "dd";
  /** The box's own class (the title's is as large as the title). */
  inputClass?: string;
  undo?: boolean;
}) {
  const toast = useToast();
  const f = fields.find((x) => x.field === field) ?? blank(field);
  const list = isList(field);
  const [draft, setDraftState] = useState<string | string[] | null>(null);
  // The draft as typed last: a chip committed as the box loses focus is saved with it.
  const latest = useRef<string | string[] | null>(null);
  const setDraft = (value: string | string[] | null) => {
    latest.current = value;
    setDraftState(value);
  };
  const saving = useRef(false);
  const all = useSuggestions(field === "series" || list || field === "publisher" || field === "language" ? field : null);
  const box = useFocusFirst(draft !== null);
  const start = () => setDraft(list ? listOf(effective(f)) : (effective(f) ?? ""));
  const save = () => {
    const now = latest.current;
    if (now === null || saving.current) return;
    let value: string;
    try {
      value = cleanValue(field, Array.isArray(now) ? JSON.stringify(now) : now);
    } catch (e) {
      return toast(e instanceof Error ? e.message : String(e));
    }
    const change = changeFor(f, value);
    if (!change) return setDraft(null);
    saving.current = true;
    api.editDetails([bookId], [change]).then(
      () => {
        saving.current = false;
        setDraft(null);
        onSaved();
      },
      (e: unknown) => {
        saving.current = false;
        toast(`Couldn't change ${label.toLowerCase()}: ${String(e).replace(/^Error: /, "")}`);
      },
    );
  };

  if (draft === null) {
    const has = list ? listOf(effective(f)).length > 0 : !!effective(f)?.trim();
    return (
      <Tag className={`details-editable ${className}`} {...editProps(start, label)}>
        {has ? children : <span className="details-empty">{empty}</span>}
        {undo && <UndoEdit bookId={bookId} fields={[f]} onSaved={onSaved} />}
      </Tag>
    );
  }
  return (
    <Tag className={`details-editing ${className}`}>
      <div
        ref={box}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) save();
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            setDraft(null);
          } else if (e.key === "Enter" && !e.defaultPrevented && !list && (!long || e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            save();
          }
        }}
      >
        {Array.isArray(draft) ? (
          <ChipInput value={draft} onChange={setDraft} suggestions={all} label={label} placeholder="Type a name and press Enter" />
        ) : long ? (
          <textarea className={inputClass} rows={6} aria-label={label} value={draft} onChange={(e) => setDraft(e.target.value)} />
        ) : all.length ? (
          <SuggestInput className={inputClass} value={draft} onChange={setDraft} all={all} label={label} />
        ) : (
          <input className={inputClass} aria-label={label} autoComplete="off" value={draft} onChange={(e) => setDraft(e.target.value)} />
        )}
      </div>
    </Tag>
  );
}

/** A book's series, each with its numbers, edited as Edit details edits them. Save or Cancel, as its rows have menus. */
export function EditableSeries({ bookId, fields, onSaved, children }: { bookId: string; fields: DetailField[]; onSaved: () => void; children: ReactNode }) {
  const toast = useToast();
  const [rows, setRows] = useState<PlaceRow[] | null>(null);
  const all = useSuggestions("series");
  const box = useFocusFirst(rows !== null);
  const places = placesFromFields(fields);
  const series = fields.filter((f) => f.field === "series" || f.field === "series_index" || f.field === "series_list");
  const start = () => setRows(places.length ? rowsOf(places) : [emptyRow()]);
  const save = () => {
    if (!rows) return;
    let changes: DetailChange[];
    try {
      changes = placeChanges(placesFromRows(rows)).flatMap((c) => {
        const f = series.find((x) => x.field === c.field) ?? blank(c.field);
        const shown = effective(f);
        if ((c.value ?? "") === (shown ?? "")) return [];
        const beneath = f.fetched ?? f.own;
        return [{ field: c.field, value: c.value !== null && beneath !== null && c.value === beneath ? null : c.value }];
      });
    } catch (e) {
      return toast(e instanceof Error ? e.message : String(e));
    }
    if (!changes.length) return setRows(null);
    api.editDetails([bookId], changes).then(
      () => {
        setRows(null);
        onSaved();
      },
      (e: unknown) => toast(`Couldn't change the series: ${String(e).replace(/^Error: /, "")}`),
    );
  };
  if (!rows)
    return (
      <div className="details-editable details-series" {...editProps(start, "Series")}>
        {places.length ? children : <p className="details-empty">Add series</p>}
        <UndoEdit bookId={bookId} fields={series} onSaved={onSaved} />
      </div>
    );
  return (
    <div
      ref={box}
      className="details-editing details-series"
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setRows(null);
        } else if (e.key === "Enter" && !e.defaultPrevented && (e.target as HTMLElement).tagName === "INPUT") {
          e.preventDefault();
          save();
        }
      }}
    >
      <SeriesEditor rows={rows} onChange={setRows} all={all} />
      <div className="details-editing-actions">
        <button type="button" className="btn btn-quiet" onClick={() => setRows(null)}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={save}>
          Save
        </button>
      </div>
    </div>
  );
}

/** The book's tags, as chips, edited in place. */
export function EditableTags({ bookId, tags, onSaved }: { bookId: string; tags: string[]; onSaved: () => void }) {
  const toast = useToast();
  const [draft, setDraftState] = useState<string[] | null>(null);
  const latest = useRef<string[] | null>(null);
  const setDraft = (value: string[] | null) => {
    latest.current = value;
    setDraftState(value);
  };
  const [all, setAll] = useState<string[]>([]);
  const box = useFocusFirst(draft !== null);
  useEffect(() => {
    if (draft !== null) void api.allTags().then((list) => setAll(list.map((t) => t.name)), () => undefined);
  }, [draft !== null]); // eslint-disable-line react-hooks/exhaustive-deps
  const save = () => {
    const now = latest.current;
    if (!now) return;
    if (JSON.stringify(now) === JSON.stringify(tags)) return setDraft(null);
    api.setBookTags(bookId, now).then(
      () => {
        setDraft(null);
        onSaved();
      },
      (e: unknown) => toast(`Couldn't change the tags: ${String(e).replace(/^Error: /, "")}`),
    );
  };
  if (!draft)
    return (
      <div className="details-chips details-editable" {...editProps(() => setDraft(tags), "Tags")}>
        {tags.length ? (
          tags.map((t) => (
            <span key={t} className="tag-chip">
              <Icon name="tag" size={12} /> {t}
            </span>
          ))
        ) : (
          <span className="details-empty">Add tags</span>
        )}
      </div>
    );
  return (
    <div
      ref={box}
      className="details-editing"
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) save();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setDraft(null);
        }
      }}
    >
      <ChipInput value={draft} onChange={setDraft} suggestions={all} label="Tags" placeholder="Type a tag and press Enter" />
    </div>
  );
}
