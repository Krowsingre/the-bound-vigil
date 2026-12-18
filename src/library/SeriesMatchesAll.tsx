// Might be in your series (embre, 10 December): every book in the library
// that TBV thinks belongs to a series its details don't name (or don't give
// its number in), for all series at once, so they can be approved without
// opening each series. Shown on Missing from your library's For review; a
// book's own page shows its own (BookSeriesMatches).

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { BookPreview, SeriesMatch } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { bookCount } from "../collections/collectionInfo";
import { placesOf } from "../lib/details";
import type { BookActions } from "../home/bookActions";
import { markOmnibus, SeriesMatches } from "./SeriesPanel";
import {
  approveQuietly,
  approveSeriesMatches,
  bySeriesName,
  denyQuietly,
  denySeriesMatches,
  lookForSeriesMatches,
  matchCount,
  seriesMatches,
  useSeriesMatches,
} from "./seriesCheck";
import { searchTerms } from "../lib/searchWords";

const said = (e: unknown) => String(e).replace(/^Error: /, "");

/**
 * Approve and Deny for a list of many books: the book leaves the list at
 * once and is saved behind it, so the rest of the page never waits (embre,
 * 10 December: every button froze after one Approve). A save that fails puts
 * the book back and says why.
 */
function useMatchActions(onDone?: () => void, quiet = true) {
  const toast = useToast();
  const [bulk, setBulk] = useState(false);
  const approve = (series: string) => (matches: SeriesMatch[], replace?: string | null) => {
    if (!matches.length) return;
    void (quiet ? approveQuietly : approveSeriesMatches)(series, matches, replace).then(
      () => {
        toast(`${matches.length === 1 ? matches[0].book.title : bookCount(matches.length)} added to ${series}${replace ? ` instead of ${replace}` : ""}.`);
        onDone?.();
      },
      (e: unknown) => toast(said(e)),
    );
  };
  const deny = (series: string) => (matches: SeriesMatch[]) => {
    if (!matches.length) return;
    void (quiet ? denyQuietly : denySeriesMatches)(series, matches).then(
      () => toast(matches.length === 1 ? `${matches[0].book.title} won't be offered for ${series} again.` : `${bookCount(matches.length)} won't be offered for ${series} again.`),
      (e: unknown) => toast(said(e)),
    );
  };
  return { bulk, setBulk, approve, deny, toast };
}

export function SeriesMatchesAll({
  onOpenSeries,
  onChanged,
  actions,
  focus,
  search = "",
}: {
  /** The top bar's search: only series, books or authors with every word typed. */
  search?: string;
  onOpenSeries: (name: string) => void;
  onChanged?: () => void;
  actions?: BookActions;
  /** A book to go straight to (Review in a notice, embre 10 December). */
  focus?: { series: string; bookId: string };
}) {
  // Series A to Z, without a leading "The" (embre, 10 December).
  const words = searchTerms(search);
  const all = [...useSeriesMatches()]
    .map((s) => {
      if (!words.length) return s;
      const fits = (text: string) => words.every((w) => text.toLowerCase().includes(w));
      return fits(s.series) ? s : { ...s, matches: s.matches.filter((m) => fits(`${s.series} ${m.book.title} ${m.book.authors.join(" ")}`)) };
    })
    .filter((s) => s.matches.length)
    .sort((a, b) => bySeriesName(a.series, b.series));
  // Approving changes books' series, so the Compendium's series and counts load again.
  const { bulk, setBulk, approve, deny, toast } = useMatchActions(onChanged);
  const [looking, setLooking] = useState(false);
  const look = () => {
    setLooking(true);
    void lookForSeriesMatches({ quiet: true }).finally(() => setLooking(false));
  };
  // Opening the page looks again, on this device only (no internet), so it's never out of date.
  useEffect(look, []);
  const count = matchCount(all);
  // Approve all: each book goes into the first series it's offered for. Books
  // that need a choice (which series to replace, which books an omnibus
  // holds) are left for the person. The list is read afresh for each series,
  // so a book approved on its own meanwhile isn't sent twice.
  const approveAll = () => {
    setBulk(true);
    void (async () => {
      const done = new Set<string>();
      let left = 0;
      // Only the books shown: with a search on, the ones it leaves out stay as they are.
      const shownPairs = new Set(all.flatMap((s) => s.matches.map((m) => `${s.series}|${m.book.id}`)));
      try {
        const names = seriesMatches().map((s) => s.series);
        for (const name of names) {
          const s = seriesMatches().find((x) => x.series === name);
          if (!s) continue;
          const these = s.matches.filter((m) => shownPairs.has(`${name}|${m.book.id}`) && !done.has(m.book.id) && !m.replace?.length && !(m.omnibus && m.position === null));
          left += s.matches.filter((m) => shownPairs.has(`${name}|${m.book.id}`)).length - these.length;
          these.forEach((m) => done.add(m.book.id));
          if (these.length) await approveQuietly(name, these);
        }
        toast(`${bookCount(done.size)} added to their series.${left ? ` ${bookCount(left)} need you to choose.` : ""}`);
        onChanged?.();
      } catch (e) {
        toast(said(e));
      } finally {
        setBulk(false);
      }
    })();
  };

  // Straight to the book, highlighted for a moment.
  const list = useRef<HTMLElement | null>(null);
  const [focusId, setFocusId] = useState(focus?.bookId);
  const [gone, setGone] = useState(false);
  useLayoutEffect(() => {
    if (!focus) return;
    const row = list.current?.querySelector<HTMLElement>(`[data-match="${CSS.escape(focus.bookId)}"]`);
    if (row) {
      row.scrollIntoView({ block: "center" });
      const done = window.setTimeout(() => setFocusId(undefined), 2500);
      return () => window.clearTimeout(done);
    }
    // Already approved or denied somewhere else.
    if (!looking) setGone(true);
  }, [focus, looking]);

  return (
    <section ref={list} className="series-news-group series-matches-all" aria-labelledby="series-matches-all">
      <div className="section-head">
        <h2 id="series-matches-all">Might be in your series</h2>
        <span className="muted">{count ? `${bookCount(count)} in your library` : ""}</span>
        <span className="series-sub-actions">
          <button type="button" className="btn btn-quiet btn-small" disabled={looking} onClick={look}>
            <Icon name="search" size={14} /> {looking ? "Looking…" : "Look again"}
          </button>
          {count > 1 && (
            <button type="button" className="btn btn-primary btn-small" disabled={bulk} onClick={approveAll}>
              Approve all {count}
            </button>
          )}
        </span>
      </div>
      {gone && <p className="muted" role="status">That book was already approved or denied.</p>}
      {all.length === 0 ? (
        <p className="muted series-matches-empty">{looking ? "Looking through your library…" : "Nothing for review right now."}</p>
      ) : (
        all.map((s) => (
          <SeriesMatches
            key={s.series}
            series={s.series}
            matches={s.matches}
            busy={bulk}
            onApprove={approve(s.series)}
            onDeny={deny(s.series)}
            onMarkOmnibus={(match) => markOmnibus(s.series, match, () => { onChanged?.(); void lookForSeriesMatches({ quiet: true }); })}
            actions={actions}
            focusId={focus?.series === s.series ? focusId : undefined}
            title={
              <button type="button" className="series-matches-name" title={`Open the ${s.series} series`} onClick={() => onOpenSeries(s.series)}>
                {s.series}
              </button>
            }
          />
        ))
      )}
    </section>
  );
}

/** On a book's page: the series TBV thinks it's in, though its details don't say so, to approve there. */
export function BookSeriesMatches({ book, onChanged, actions }: { book: BookPreview; onChanged: () => void; actions?: BookActions }) {
  const all = useSeriesMatches();
  const { bulk, approve, deny } = useMatchActions(onChanged, false);
  // A series it's already in shows these on its own strip (SeriesRow).
  const own = new Set(placesOf(book).map((p) => p.name.trim().toLowerCase()));
  const mine = all.flatMap((s) => (own.has(s.series.trim().toLowerCase()) ? [] : s.matches.filter((m) => m.book.id === book.id).map((m) => ({ series: s.series, m }))));
  if (!mine.length) return null;
  return (
    <section className="details-section book-series-matches">
      <h2>Might be in a series</h2>
      {mine.map(({ series, m }) => (
        <SeriesMatches
          key={series}
          series={series}
          matches={[m]}
          busy={bulk}
          onApprove={approve(series)}
          onDeny={deny(series)}
          onMarkOmnibus={(match) => markOmnibus(series, match, () => { onChanged(); void lookForSeriesMatches({ quiet: true }); })}
          actions={actions}
          title={series}
        />
      ))}
    </section>
  );
}
