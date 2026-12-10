// Finding a book's details online: search Google Books and Open Library,
// choose the match, then tick which details to keep. Several chosen books
// come one after another (`step`), each kept or skipped in turn. What's kept is saved as
// fetched details, under your own edits and over the book's own. The series is the
// exception: it's set with the same rows as Edit details (numbers like 3, 1–3 or
// 10, 12, 14, and more than one series), and kept as your own edit.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTickRange, withShift } from "../lib/rangePick";
import { api, isApp } from "../api";
import type { BookDetails, BookListing, BookPreview, DetailFieldName } from "../api/types";
import { CoverZoom, ZoomCover } from "../components/CoverZoom";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { useShortcuts } from "../lib/shortcuts";
import { AUDIO_ONLY, DETAIL_FIELDS, cleanValue, detailsKindOf, effective, groupPlaces, isList, labelFor, LISTENING_ONLY, listOf, MUSIC_FIELDS, numbersText } from "../lib/details";
import { foundValues, openLibraryDescription, searchMusic, searchOnline, SOURCE_NAME, type Found } from "../lib/onlineDetails";
import { isAudio } from "../lib/queryBooks";
import { placeChanges, placesFromFields, placesFromRows, rowsOf, SeriesEditor, type PlaceRow } from "./SeriesEditor";
import { useSuggestions } from "./Suggest";
import type { SeriesPlace } from "../api/types";
import { Dialog } from "../components/Dialog";

/** A book's series as one line: "Discworld 3; Witches 1–3". */
function placesText(places: SeriesPlace[]): string {
  return groupPlaces(places)
    .map(({ name, places: here }) => [name, numbersText(here)].filter(Boolean).join(" "))
    .join("; ");
}

function shown(field: DetailFieldName, value: string | null): string {
  if (!value) return "";
  return isList(field) ? listOf(value).join(", ") : value;
}

/** Where this book is in a run through several chosen books. */
export interface FetchStep {
  /** Counted from 0. */
  at: number;
  of: number;
  onSkip: () => void;
  /** Previous and Next, as in Edit details: keeps what's ticked (if a match is open), then goes on. */
  onMove?: (dir: 1 | -1, changed: boolean) => void;
}

/** A saved series list's entry as a result to choose, like one found online. */
function listingResult({ series, entry }: BookListing): Found {
  return {
    id: `series:${series}:${entry.position ?? entry.title}`,
    source: "series",
    title: entry.title,
    authors: entry.authors,
    series,
    seriesIndex: entry.position === null ? null : String(entry.position),
    synopsis: null,
    genres: [],
    publisher: null,
    published: entry.published ?? null,
    language: null,
    isbn: null,
    coverUrl: entry.coverUrl,
  };
}

const plain = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Whether a search found this very book: its whole title, or the same series
 * and number. When it didn't, a second, shorter search looks for more to
 * choose from (embre, 10 December: Villain for Hire 6 found other volumes).
 */
export function foundTheBook(book: Pick<BookPreview, "title" | "series" | "seriesIndex">, found: Found[]): boolean {
  const title = plain(book.title);
  return found.some((f) =>
    plain(f.title) === title ||
    (!!book.series && book.seriesIndex != null && !!f.series && plain(f.series) === plain(book.series) && Number(f.seriesIndex) === book.seriesIndex));
}

/** Shorter searches to try: the title before its subtitle, then the series and number. */
export function shorterLookups(book: Pick<BookPreview, "title" | "series" | "seriesIndex">, q: { title: string; author: string; isbn: string }) {
  const out: { title: string; author: string; isbn: string }[] = [];
  const before = q.title.split(/[:(]/)[0].trim();
  if (before && before !== q.title.trim()) out.push({ ...q, title: before, isbn: "" });
  if (book.series && book.seriesIndex != null) out.push({ ...q, title: `${book.series} ${book.seriesIndex}`, isbn: "" });
  return out;
}

export function FetchDetails({ book, onClose, step }: { book: BookPreview; onClose: (changed: boolean) => void; step?: FetchStep }) {
  const toast = useToast();
  // A song is looked up in MusicBrainz and Apple Music instead (embre, 19 November).
  const kind = detailsKindOf([book]);
  const music = kind === "music";
  const detailLabel = (field: DetailFieldName) => labelFor(field, kind);
  const [details, setDetails] = useState<BookDetails | null>(null);
  const [query, setQuery] = useState({ title: book.title, author: book.authors[0] ?? "", isbn: "" });
  const [results, setResults] = useState<Found[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [chosen, setChosen] = useState<Found | null>(null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [edits, setEdits] = useState<Partial<Record<DetailFieldName, string>>>({});
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const [cover, setCover] = useState(false);
  const [saving, setSaving] = useState(false);
  // The series found, as rows to change before keeping (not for songs: an album stays plain).
  const [seriesRows, setSeriesRows] = useState<PlaceRow[]>([]);
  const seriesNames = useSuggestions("series");
  // The book's own saved series listing, shown first (embre, 10 December).
  const [listed, setListed] = useState<Found[]>([]);
  useEffect(() => {
    let current = true;
    if (!music) api.seriesListingsOf?.(book.id).then((l) => current && setListed(l.map(listingResult)), () => undefined);
    return () => { current = false; };
  }, [book.id, music]);
  const running = useRef<AbortController | null>(null);

  const search = useCallback((q: typeof query, retry = false) => {
    running.current?.abort();
    const stop = new AbortController();
    running.current = stop;
    setSearching(true);
    setError(null);
    const more = isApp ? (source: Parameters<typeof api.searchDetailsMore>[0], lookup: typeof q) => api.searchDetailsMore(source, lookup.title, lookup.author) : undefined;
    const searching = music
      ? more ? searchMusic(q, more) : Promise.reject(new Error("Songs are looked up in the TBV app."))
      : searchOnline(q, stop.signal, more);
    // The first search, when it misses the book: shorter searches add more to choose from.
    // Choosing stays yours; a shorter search never picks anything by itself.
    const widened = retry && !music
      ? searching.then(async (found) => {
          if (foundTheBook(book, found)) return found;
          const all = [...found];
          for (const lookup of shorterLookups(book, q)) {
            if (stop.signal.aborted) break;
            const more = await searchOnline(lookup, stop.signal, isApp ? (source, l) => api.searchDetailsMore(source, l.title, l.author) : undefined).catch(() => [] as Found[]);
            for (const f of more) if (!all.some((a) => a.id === f.id || (plain(a.title) === plain(f.title) && a.source === f.source))) all.push(f);
            if (foundTheBook(book, more)) break;
          }
          return all;
        })
      : searching;
    widened.then(
      (found) => {
        if (stop.signal.aborted) return;
        setResults(found);
        setSearching(false);
      },
      (e: unknown) => {
        if (stop.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        setResults([]);
        setSearching(false);
      },
    );
  }, [music, book]);

  // Search straight away with what the book already says.
  useEffect(() => {
    api.bookDetails(book.id).then(
      (d) => {
        setDetails(d);
        const isbn = d.fields.find((f) => f.field === "isbn");
        const q = { title: book.title, author: book.authors[0] ?? "", isbn: (isbn && effective(isbn)) ?? "" };
        setQuery(q);
        search(q, true);
      },
      () => search({ title: book.title, author: book.authors[0] ?? "", isbn: "" }, true),
    );
    return () => running.current?.abort();
  }, [book, search]);

  const choose = async (f: Found) => {
    setChosen(f);
    setEdits({});
    setError(null);
    let found = f;
    // Open Library keeps descriptions on the work's own page.
    if (f.source === "openlibrary" && f.workKey && !f.synopsis) {
      const stop = new AbortController();
      running.current = stop;
      try {
        const synopsis = await openLibraryDescription(f.workKey, stop.signal);
        found = { ...f, synopsis };
      } catch {
        /* the rest is still worth keeping */
      }
    }
    const v = foundValues(found);
    setValues(v);
    // Ticked to start with: what the book is missing, or differs from what it shows.
    const fields = details?.fields ?? [];
    const ticked = new Set(
      Object.keys(v).filter((field) => {
        const current = fields.find((x) => x.field === field);
        const now = current ? effective(current) : null;
        return field !== "title" && (!now || now === "[]" || now !== v[field]) && !(current && current.edited !== null);
      }),
    );
    if (!music) {
      // The series and its number are one row here, set like in Edit details.
      // A series you set yourself (name, number or list) stays unticked: replacing it is your choice.
      const edited = fields.some((x) => (x.field === "series" || x.field === "series_index" || x.field === "series_list") && x.edited !== null);
      if (ticked.has("series_index")) ticked.add("series");
      ticked.delete("series_index");
      if (edited) ticked.delete("series");
      setSeriesRows(v.series ? rowsOf([{ name: v.series, number: v.series_index ? Number(v.series_index) : null }]) : []);
    }
    setKeep(ticked);
    // Offered for every book; ticked to start with only where there's none.
    setCover(Boolean(found.coverUrl && !book.coverPath && isApp));
  };

  /** Keeps the ticked details; `then` goes on somewhere else instead of closing. */
  const save = async (then?: (changed: boolean) => void) => {
    if (!chosen) return;
    setSaving(true);
    setError(null);
    try {
      const seriesKept = !music && keep.has("series") && values.series !== undefined;
      const places = seriesKept ? placesFromRows(seriesRows) : [];
      if (seriesKept && !places.length) throw new Error(`Enter a series or uncheck ${detailLabel("series")}.`);
      const picked = Object.fromEntries(DETAIL_FIELDS.filter(({ field }) => keep.has(field) && values[field] !== undefined && (music || (field !== "series" && field !== "series_index"))).map(({ field }) => {
        const edit = edits[field];
        const value = edit === undefined ? values[field] : isList(field) ? JSON.stringify(edit.split("\n")) : edit;
        const cleaned = cleanValue(field, value);
        if (!cleaned || cleaned === "[]") throw new Error(`Enter a value for ${detailLabel(field)} or uncheck it.`);
        return [field, cleaned];
      }));
      if (Object.keys(picked).length) await api.saveFetched(book.id, chosen.source, picked);
      // Kept as your own edit, like a series set in Edit details.
      if (seriesKept) await api.editDetails([book.id], placeChanges(places));
      if (cover && chosen.coverUrl) await api.fetchCover(book.id, chosen.coverUrl);
      toast(`Kept ${Object.keys(picked).length + (seriesKept ? 1 : 0) + (cover ? 1 : 0)} details from ${SOURCE_NAME[chosen.source]}.`);
      (then ?? onClose)(true);
    } catch (e) {
      setSaving(false);
      setError(`Couldn't save: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  // Shift: every detail from the one ticked last takes the same tick.
  const tickRange = useTickRange();
  const toggle = (field: string, shift = false) => {
    const on = !keep.has(field);
    const order = DETAIL_FIELDS.map((f) => f.field).filter((f) => values[f]);
    const next = new Set(keep);
    for (const f of tickRange(order, field, shift)) {
      if (on) next.add(f);
      else next.delete(f);
    }
    setKeep(next);
  };

  const keys = useShortcuts();
  const canMove = (dir: 1 | -1) => !!step?.onMove && !saving && step.at + dir >= 0 && step.at + dir < step.of;
  /** The book before or after, as in Edit details (embre, 2 December). With a match open, its ticked details are kept first. */
  const move = (dir: 1 | -1) => {
    if (!step?.onMove || !canMove(dir)) return;
    const go = step.onMove;
    if (chosen && (keep.size || cover)) void save((changed) => go(dir, changed));
    else go(dir, false);
  };

  return (
    <Dialog
      className="dialog fetch-dialog"
      aria-label="Find details online"
      onKeyDown={(e) => {
          if (e.key === "Escape") return onClose(false);
          // Ctrl+← and Ctrl+→ (⌘ on a Mac), as in Edit details.
          if (step?.onMove && (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && (e.key === "ArrowLeft" || e.key === "ArrowRight")) {
            e.preventDefault();
            move(e.key === "ArrowLeft" ? -1 : 1);
          }
        }}
      closeOnEscape={false}
      onClose={() => onClose(false)}
    >
      <div className="details-head">
        <h2>Find details online</h2>
        {step?.onMove && (
          <span className="details-step" role="group" aria-label="Books being looked up">
            <button type="button" className="icon-btn" aria-label="Previous book" title={keys ? "Previous book (Ctrl+←)" : "Previous book"} disabled={!canMove(-1)} onClick={() => move(-1)}>
              <Icon name="chevronLeft" size={16} />
            </button>
            <span className="details-step-count">
              {(step.at + 1).toLocaleString()} of {step.of.toLocaleString()}
            </span>
            <button type="button" className="icon-btn" aria-label="Next book" title={keys ? "Next book (Ctrl+→)" : "Next book"} disabled={!canMove(1)} onClick={() => move(1)}>
              <Icon name="chevronRight" size={16} />
            </button>
          </span>
        )}
      </div>
      {step && !step.onMove && (
        <p className="fetch-step">
          Book {step.at + 1} of {step.of}
        </p>
      )}
      <p className="muted add-dialog-book">
        {music
          ? `${book.title}. Searches MusicBrainz and Apple Music. Your file isn't changed.`
          : <>{book.title}. Searches Google Books, Open Library{isApp ? ", Audible, Apple Books and Hardcover (when it's connected)" : ""}. Your book file
        isn't changed.</>}
      </p>

      {!chosen ? (
        <>
          <form
            className="fetch-search"
            onSubmit={(e) => {
              e.preventDefault();
              search(query);
            }}
          >
            <label className="field">
              <span>Title</span>
              <input value={query.title} onChange={(e) => setQuery({ ...query, title: e.target.value })} />
            </label>
            <label className="field">
              <span>{music ? "Artist" : "Author"}</span>
              <input value={query.author} onChange={(e) => setQuery({ ...query, author: e.target.value })} />
            </label>
            {!music && (
              <label className="field">
                <span>ISBN</span>
                <input value={query.isbn} placeholder="Optional" onChange={(e) => setQuery({ ...query, isbn: e.target.value })} />
              </label>
            )}
            <button type="submit" className="btn btn-quiet" disabled={searching}>
              <Icon name="search" size={16} /> Search
            </button>
          </form>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="fetch-results" aria-busy={searching}>
            {searching ? (
              <div className="library-loading" aria-label="Searching" />
            ) : results && results.length === 0 && listed.length === 0 ? (
              !error && <p className="muted">{music ? "Nothing found. Try fewer words." : "Nothing found. Try fewer words, or just the ISBN."}</p>
            ) : (
              (results ? [...listed, ...results] : []).map((r) => (
                <button key={r.id} type="button" className="fetch-result" onClick={() => void choose(r)}>
                  <span className="fetch-thumb">
                    {r.coverUrl ? <img className="private-picture" src={r.coverUrl} alt="" loading="lazy" /> : <Icon name="image" size={18} />}
                  </span>
                  <span className="fetch-result-text">
                    <strong>{r.title}</strong>
                    <span className="muted">
                      {[r.authors.join(", "), r.published?.slice(0, 4), r.publisher].filter(Boolean).join(" · ")}
                    </span>
                    {(r.series || r.narrators?.length) && (
                      <span className="muted">
                        {[r.series && (music ? `${r.series}${r.seriesIndex ? `, track ${r.seriesIndex}` : ""}` : `${r.series}${r.seriesIndex ? ` #${r.seriesIndex}` : ""}`), r.narrators?.length && `Read by ${r.narrators.join(", ")}`]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    )}
                    <span className="fetch-source">{SOURCE_NAME[r.source]}</span>
                  </span>
                </button>
              ))
            )}
          </div>
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => onClose(false)}>
              {step ? "Stop" : "Cancel"}
            </button>
            {step?.onMove ? (
              <>
                <button type="button" className="btn btn-quiet" disabled={!canMove(-1)} onClick={() => move(-1)}>
                  Previous
                </button>
                <button type="button" className="btn btn-quiet" disabled={!canMove(1)} onClick={() => move(1)}>
                  Next
                </button>
              </>
            ) : step && (
              <button type="button" className="btn btn-quiet" onClick={step.onSkip}>
                {step.at + 1 < step.of ? "Skip this book" : "Skip and finish"}
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <p className="fetch-chosen">
            From {SOURCE_NAME[chosen.source]}. Tick what to keep.
            {details?.fields.some((f) => f.edited !== null && values[f.field]) &&
              " A checked value replaces your manual edit for that field."}
          </p>
          <div className="fetch-compare" role="table" aria-label="Details found">
            <div className="fetch-row fetch-row-head" role="row">
              <span role="columnheader" />
              <span role="columnheader">Now</span>
              <span role="columnheader">Found</span>
            </div>
            {DETAIL_FIELDS.filter((f) => values[f.field] && (music ? MUSIC_FIELDS.includes(f.field) : !LISTENING_ONLY.includes(f.field) && f.field !== "series_index" && (isAudio(book.format) || !AUDIO_ONLY.includes(f.field)))).map(({ field, long }) => {
              const current = details?.fields.find((x) => x.field === field);
              if (field === "series" && !music) {
                const now = placesText(details ? placesFromFields(details.fields) : []);
                return (
                  <div key={field} className="fetch-row fetch-row-series" role="row">
                    <label role="cell" className="fetch-field">
                      <input type="checkbox" checked={keep.has(field)} onChange={(e) => toggle(field, withShift(e))} />
                      {detailLabel(field)}
                    </label>
                    <span role="cell" className="fetch-now">
                      <span className="muted">Now: </span>
                      {now || <em className="muted">Empty</em>}
                    </span>
                    <span role="cell" className="fetch-found fetch-series">
                      <SeriesEditor rows={seriesRows} onChange={setSeriesRows} all={seriesNames} />
                    </span>
                  </div>
                );
              }
              return (
                <div key={field} className="fetch-row" role="row">
                  <label role="cell" className="fetch-field">
                    <input type="checkbox" checked={keep.has(field)} onChange={(e) => toggle(field, withShift(e))} />
                    {detailLabel(field)}
                  </label>
                  <span role="cell" className="fetch-now">
                    {shown(field, current ? effective(current) : null) || <em className="muted">Empty</em>}
                  </span>
                  <span role="cell" className="fetch-found">
                    {long || isList(field) ? (
                      <textarea aria-label={`Found ${detailLabel(field)}`} rows={long ? 4 : 2}
                        value={edits[field] ?? (isList(field) ? listOf(values[field]).join("\n") : values[field])}
                        onChange={(event) => setEdits({ ...edits, [field]: event.target.value })} />
                    ) : (
                      <input aria-label={`Found ${detailLabel(field)}`} value={edits[field] ?? values[field]}
                        onChange={(event) => setEdits({ ...edits, [field]: event.target.value })} />
                    )}
                  </span>
                </div>
              );
            })}
            {chosen.coverUrl && isApp && (
              <label className="fetch-row" role="row">
                <span role="cell" className="fetch-field">
                  <input type="checkbox" checked={cover} onChange={(e) => setCover(e.target.checked)} />
                  Cover
                </span>
                <span role="cell" className="fetch-now">
                  {book.coverPath ? <ZoomCover book={book} size="s" /> : <em className="muted">None</em>}
                </span>
                <span role="cell" className="fetch-found has-cover-zoom">
                  <img className="fetch-cover" src={chosen.coverUrl} alt="" />
                  <CoverZoom book={{ title: chosen.title ?? book.title }} src={chosen.coverUrl} />
                </span>
              </label>
            )}
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setChosen(null)}>
              Back to results
            </button>
            {step?.onMove ? (
              <>
                <button type="button" className="btn btn-quiet" disabled={!canMove(-1)} onClick={() => move(-1)}>
                  Previous
                </button>
                <button type="button" className="btn btn-quiet" disabled={!canMove(1)} onClick={() => move(1)}>
                  Next
                </button>
              </>
            ) : step && (
              <button type="button" className="btn btn-quiet" disabled={saving} onClick={step.onSkip}>
                {step.at + 1 < step.of ? "Skip this book" : "Skip and finish"}
              </button>
            )}
            {/* Save and close saves and closes; Previous and Next save and move (embre, 4 December). */}
            <button
              type="button"
              className="btn btn-primary"
              disabled={saving || (!keep.size && !cover)}
              onClick={() => void save()}
            >
              Save and close
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}
