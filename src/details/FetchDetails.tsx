// Find info online: search the providers on the list in Attunement › Nexus
// (Hardcover, and those added there), choose the match, then tick which details
// to keep. Every detail of the book shows, found or not, and any can be typed
// into (embre, 26 December). Several chosen books come one after another
// (`step`), each kept or skipped in turn. What's kept as found is saved as
// fetched details, under your own edits and over the book's own; anything typed
// is kept as your own edit. The series is set with the same rows as Edit details
// (numbers like 3, 1–3 or 10, 12, 14, and more than one series), and kept as
// your own edit.

import { useCallback, useEffect, useRef, useState } from "react";
import { useTickRange, withShift } from "../lib/rangePick";
import { api, isAndroid, isApp, isIOS, isMac } from "../api";
import { bookStep, bookStepHint } from "./bookStepKeys";
import type { BookDetails, BookListing, BookPreview, DetailChange, DetailFieldName } from "../api/types";
import { CoverZoom, ZoomCover } from "../components/CoverZoom";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { useShortcuts } from "../lib/shortcuts";
import { cleanValue, DETAIL_FIELDS, detailsKindOf, editorFields, effective, groupPlaces, isList, labelFor, listOf, numbersText } from "../lib/details";
import { foundValues, openLibraryDescription, searchMusic, searchOnline, SOURCE_NAME, type Found } from "../lib/onlineDetails";
import { isAudio } from "../lib/queryBooks";
import { emptyRow, placeChanges, placesFromFields, placesFromRows, rowsOf, SeriesEditor, type PlaceRow } from "./SeriesEditor";
import { useSuggestions } from "./Suggest";
import { canSearch, PROVIDER_NAME, searchAddress, searchSite, uses, type ProviderKind } from "../lib/providers";
import { openInNexus } from "../browse/discoverQueue";
import { fromSite, isWide, loadPagePicture, type PagePicture } from "../browse/pagePicture";
import { authorLine } from "../lib/format";
import { useProviders } from "../settings/ProvidersList";
import { NeedsProvider, needsProvider } from "../settings/NeedsProvider";
import { useHardcover } from "../settings/useHardcover";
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

/**
 * `found`: details already read (Nexus › Extract metadata, embre 26 December):
 * no search, straight to "Tick what to keep".
 */
export function FetchDetails({ book, onClose, step, found: given }: { book: BookPreview; onClose: (changed: boolean) => void; step?: FetchStep; found?: Found }) {
  const toast = useToast();
  // A song is looked up in MusicBrainz and Apple Music instead (embre, 19 November).
  const kind = detailsKindOf([book]);
  const music = kind === "music";
  const detailLabel = (field: DetailFieldName) => labelFor(field, kind);
  // Every detail of this kind of book, found or not (embre, 26 December).
  const fields = editorFields(kind, isAudio(book.format));
  const providers = useProviders();
  const hardcover = useHardcover();
  const signedIn = hardcover.status === null ? undefined : !!hardcover.status.username;
  const nowhere = needsProvider(providers, signedIn) === true;
  /** The providers asked, as the dialog names them. */
  const asked = ((music ? ["musicbrainz", "apple"] : ["hardcover", "google", "openlibrary", "audible", "apple"]) as ProviderKind[])
    .filter((k) => (k === "hardcover" ? signedIn : uses(k, providers)) && (isApp || k === "google" || k === "openlibrary"))
    .map((k) => (music && k === "apple" ? "Apple Music" : PROVIDER_NAME[k]));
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
  // A web page's pictures (Extract metadata): fetched and measured, wide ones
  // left out; null while loading. Which one is picked.
  const [pictures, setPictures] = useState<PagePicture[] | null>(null);
  const [picture, setPicture] = useState<string | null>(null);
  useEffect(() => () => pictures?.forEach((p) => URL.revokeObjectURL(p.src)), [pictures]);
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

  // Search straight away with what the book already says (or show what a page gave).
  useEffect(() => {
    if (given) {
      api.bookDetails(book.id).then(
        (d) => {
          setDetails(d);
          void choose(given, d.fields);
        },
        () => void choose(given, []),
      );
      return () => running.current?.abort();
    }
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
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `given` is fixed for this dialog
  }, [book, search]);

  /** `known`: the book's details when they've only just been read (state isn't set yet). */
  const choose = async (f: Found, known?: BookDetails["fields"]) => {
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
    const fields = known ?? details?.fields ?? [];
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
      // An empty row when nothing was found, to type the series into (embre, 26 December).
      setSeriesRows(v.series ? rowsOf([{ name: v.series, number: v.series_index ? Number(v.series_index) : null }]) : [emptyRow()]);
    }
    setKeep(ticked);
    // Offered for every book; ticked to start with only where there's none.
    setCover(Boolean(found.coverUrl && !book.coverPath && isApp));
    setPictures(null);
    setPicture(null);
    if (found.source === "page" && found.page && isApp) {
      const page = found.page;
      const urls = found.covers?.length ? found.covers : found.coverUrl ? [found.coverUrl] : [];
      void Promise.allSettled(urls.map((u) => loadPagePicture(u, page))).then((all) => {
        const loaded = all.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
        // Upright or square only: a wide picture is a banner or logo, not a cover.
        const kept = loaded.filter((p) => !isWide(p));
        loaded.filter((p) => isWide(p)).forEach((p) => URL.revokeObjectURL(p.src));
        setPictures(kept);
        setPicture(kept[0]?.url ?? null);
        if (!kept.length) setCover(false);
      });
    }
  };

  /** A ticked cover from the page whose pictures haven't loaded yet. */
  const coverLoading = Boolean(cover && chosen?.source === "page" && chosen.page && isApp && pictures === null);

  /** Keeps the ticked details; `then` goes on somewhere else instead of closing. */
  const save = async (then?: (changed: boolean) => void) => {
    if (!chosen) return;
    // The page's pictures are still loading: saving now would skip the ticked cover.
    if (coverLoading) return;
    setSaving(true);
    setError(null);
    try {
      const seriesKept = !music && keep.has("series");
      const places = seriesKept ? placesFromRows(seriesRows) : [];
      if (seriesKept && !places.length) throw new Error(`Enter a series or uncheck ${detailLabel("series")}.`);
      // Kept as found: details from the source. Typed (or changed) here: your own edit.
      const picked: Record<string, string> = {};
      const typed: DetailChange[] = [];
      for (const field of fields) {
        if (!keep.has(field) || (!music && field === "series")) continue;
        const found = values[field];
        const edit = edits[field];
        const asFound = found === undefined ? "" : isList(field) ? listOf(found).join("\n") : found;
        const value = edit === undefined ? found : isList(field) ? JSON.stringify(edit.split("\n")) : edit;
        if (value === undefined) continue;
        const cleaned = cleanValue(field, value);
        if (!cleaned || cleaned === "[]") throw new Error(`Enter a value for ${detailLabel(field)} or uncheck it.`);
        if (edit !== undefined && edit !== asFound) typed.push({ field, value: cleaned });
        else picked[field] = cleaned;
      }
      if (Object.keys(picked).length) await api.saveFetched(book.id, chosen.source, picked);
      // Kept as your own edit, like a series set in Edit details.
      const own = [...typed, ...(seriesKept ? placeChanges(places) : [])];
      if (own.length) await api.editDetails([book.id], own);
      let coverKept = false;
      if (cover && chosen.source === "page") {
        // The picked picture from the page, already fetched and checked.
        const kept = pictures?.find((p) => p.url === picture);
        if (kept && chosen.page) {
          await api.addBookCoverPicture(book.id, "", fromSite(chosen.page), kept.bytes);
          coverKept = true;
        }
      } else if (cover && chosen.coverUrl) {
        await api.fetchCover(book.id, chosen.coverUrl);
        coverKept = true;
      }
      const count = Object.keys(picked).length + typed.length + (seriesKept ? 1 : 0) + (coverKept ? 1 : 0);
      toast(`Kept ${count} ${count === 1 ? "detail" : "details"}${Object.keys(picked).length || coverKept ? ` from ${chosen.site ?? SOURCE_NAME[chosen.source]}` : ""}.`);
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
    const order: string[] = fields;
    const next = new Set(keep);
    for (const f of tickRange(order, field, shift)) {
      if (on) next.add(f);
      else next.delete(f);
    }
    setKeep(next);
  };

  // The website searches on the providers list, for sites TBV can't read by itself:
  // the tab opened remembers this book, for Extract metadata (embre, 26 December).
  const sites = isApp && !isAndroid && !music ? providers.entries.filter(canSearch) : [];
  const searchOnSite = (address: string) => {
    const by = authorLine(book.authors);
    const words = query.title.trim() ? [query.title.trim(), query.author.trim()].filter(Boolean).join(" ") : by ? `${book.title} ${by}` : book.title;
    openInNexus(searchAddress(words, address), { id: book.id, title: book.title });
    onClose(false);
  };

  const keys = useShortcuts();
  const canMove = (dir: 1 | -1) => !!step?.onMove && !saving && !coverLoading && step.at + dir >= 0 && step.at + dir < step.of;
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
      aria-label="Find info online"
      onKeyDown={(e) => {
          if (e.key === "Escape") return onClose(false);
          // Alt+← / Alt+→ anywhere, Ctrl+← / Ctrl+→ outside a text box, as in Edit details (bookStepKeys.ts).
          const dir = step?.onMove ? bookStep(e, isMac || isIOS) : null;
          if (dir) {
            e.preventDefault();
            move(dir);
          }
        }}
      closeOnEscape={false}
      onClose={() => onClose(false)}
    >
      <div className="details-head">
        <h2>Find info online</h2>
        {step?.onMove && (
          <span className="details-step" role="group" aria-label="Books being looked up">
            <button type="button" className="icon-btn" aria-label="Previous book" title={keys ? bookStepHint(-1, isMac || isIOS) : "Previous book"} disabled={!canMove(-1)} onClick={() => move(-1)}>
              <Icon name="chevronLeft" size={16} />
            </button>
            <span className="details-step-count">
              {(step.at + 1).toLocaleString()} of {step.of.toLocaleString()}
            </span>
            <button type="button" className="icon-btn" aria-label="Next book" title={keys ? bookStepHint(1, isMac || isIOS) : "Next book"} disabled={!canMove(1)} onClick={() => move(1)}>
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
        {book.title}. {asked.length ? `Searches ${asked.length > 1 ? `${asked.slice(0, -1).join(", ")} and ${asked[asked.length - 1]}` : asked[0]}. ` : ""}
        {music ? "Your file isn't changed." : "Your book file isn't changed."}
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
              nowhere ? <NeedsProvider onLeave={() => onClose(false)} />
              : !error && <p className="muted">{music ? "Nothing found. Try fewer words." : "Nothing found. Try fewer words, or just the ISBN."}</p>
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
            {!searching && results !== null && sites.length > 0 && (
              <div className="fetch-sites">
                <p className="fetch-chosen">Look for it on a website. The page opens in Nexus, and the tab remembers this book.</p>
                <div className="fetch-sites-buttons">
                  {sites.map((address) => (
                    <button key={address} type="button" className="btn btn-quiet" onClick={() => searchOnSite(address)}>
                      <Icon name="globe" size={16} /> Search on {searchSite(address)}
                    </button>
                  ))}
                </div>
              </div>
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
            {chosen.source === "page" ? `From the page you're on (${chosen.site ?? "this page"}).` : `From ${SOURCE_NAME[chosen.source]}.`} Tick what to keep.
            {details?.fields.some((f) => f.edited !== null && values[f.field]) &&
              " A checked value replaces your manual edit for that field."}
          </p>
          <div className="fetch-compare" role="table" aria-label="Details found">
            <div className="fetch-row fetch-row-head" role="row">
              <span role="columnheader" />
              <span role="columnheader">Now</span>
              <span role="columnheader">Found</span>
            </div>
            {fields.map((field) => {
              const long = DETAIL_FIELDS.find((f) => f.field === field)?.long;
              const current = details?.fields.find((x) => x.field === field);
              const typeInto = (text: string) => {
                setEdits({ ...edits, [field]: text });
                if (!keep.has(field)) setKeep(new Set(keep).add(field));
              };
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
                      <SeriesEditor
                        rows={seriesRows}
                        onChange={(rows) => {
                          setSeriesRows(rows);
                          if (!keep.has("series")) setKeep(new Set(keep).add("series"));
                        }}
                        all={seriesNames}
                      />
                    </span>
                  </div>
                );
              }
              const found = values[field];
              const value = edits[field] ?? (found === undefined ? "" : isList(field) ? listOf(found).join("\n") : found);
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
                      <textarea aria-label={`Found ${detailLabel(field)}`} rows={long ? 4 : 2} value={value}
                        placeholder={found === undefined ? "Not found. Type it here" : undefined}
                        onChange={(event) => typeInto(event.target.value)} />
                    ) : (
                      <input aria-label={`Found ${detailLabel(field)}`} value={value}
                        placeholder={found === undefined ? "Not found. Type it here" : undefined}
                        onChange={(event) => typeInto(event.target.value)} />
                    )}
                  </span>
                </div>
              );
            })}
            {isApp && chosen.source === "page" && (
              <div className="fetch-row" role="row">
                <label role="cell" className="fetch-field">
                  <input type="checkbox" checked={cover && !!picture} disabled={!picture} onChange={(e) => setCover(e.target.checked)} />
                  Cover
                </label>
                <span role="cell" className="fetch-now">
                  {book.coverPath ? <ZoomCover book={book} size="s" /> : <em className="muted">None</em>}
                </span>
                <span role="cell" className="fetch-found">
                  {pictures === null ? (
                    <span className="library-loading" aria-label="Loading the page's pictures" />
                  ) : !pictures.length ? (
                    <em className="muted">None found</em>
                  ) : (
                    // More than one: click the right one (embre, 26 December).
                    <span className="fetch-cover-choices" role="radiogroup" aria-label="Pictures on the page">
                      {pictures.map((p) => (
                        <button key={p.url} type="button" role="radio" aria-checked={p.url === picture}
                          className={`fetch-cover-choice${p.url === picture ? " is-on" : ""}`}
                          title={`${p.width} × ${p.height}`}
                          onClick={() => { setPicture(p.url); setCover(true); }}>
                          <img className="fetch-cover" src={p.src} alt="" />
                        </button>
                      ))}
                    </span>
                  )}
                </span>
              </div>
            )}
            {isApp && chosen.source !== "page" && (
              <label className="fetch-row" role="row">
                <span role="cell" className="fetch-field">
                  <input type="checkbox" checked={cover} disabled={!chosen.coverUrl} onChange={(e) => setCover(e.target.checked)} />
                  Cover
                </span>
                <span role="cell" className="fetch-now">
                  {book.coverPath ? <ZoomCover book={book} size="s" /> : <em className="muted">None</em>}
                </span>
                {chosen.coverUrl ? (
                  <span role="cell" className="fetch-found has-cover-zoom">
                    <img className="fetch-cover" src={chosen.coverUrl} alt="" />
                    <CoverZoom book={{ title: chosen.title ?? book.title }} src={chosen.coverUrl} />
                  </span>
                ) : (
                  <span role="cell" className="fetch-found">
                    <em className="muted">None found</em>
                  </span>
                )}
              </label>
            )}
          </div>
          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}
          <div className="dialog-actions">
            {given ? (
              <button type="button" className="btn btn-quiet" onClick={() => onClose(false)}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn btn-quiet" onClick={() => setChosen(null)}>
                Back to results
              </button>
            )}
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
              disabled={saving || coverLoading || (!keep.size && !(cover && (chosen.source !== "page" || picture)))}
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
