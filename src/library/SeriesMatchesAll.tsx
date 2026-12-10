// Might be in your series (embre, 10 December): every book in the library
// that TBV thinks belongs to a series its details don't name (or don't give
// its number in), for all series at once, so they can be approved without
// opening each series. Shown on Missing from your library; a book's own page
// shows its own (BookSeriesMatches).

import { useEffect, useState } from "react";
import type { BookPreview, SeriesMatch } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { bookCount } from "../collections/collectionInfo";
import { placesOf } from "../lib/details";
import type { BookActions } from "../home/bookActions";
import { SeriesMatches } from "./SeriesPanel";
import { approveSeriesMatches, denySeriesMatches, lookForSeriesMatches, matchCount, useSeriesMatches } from "./seriesCheck";

function useMatchActions(onDone?: () => void) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const act = async (work: () => Promise<string>) => {
    setBusy(true);
    try {
      toast(await work());
      onDone?.();
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const approve = (series: string) => (matches: SeriesMatch[]) =>
    void act(async () => {
      await approveSeriesMatches(series, matches);
      return `${matches.length === 1 ? matches[0].book.title : bookCount(matches.length)} added to ${series}.`;
    });
  const deny = (series: string) => (matches: SeriesMatch[]) =>
    void act(async () => {
      await denySeriesMatches(series, matches);
      return matches.length === 1 ? `${matches[0].book.title} won't be offered for ${series} again.` : `${bookCount(matches.length)} won't be offered for ${series} again.`;
    });
  return { busy, setBusy, act, approve, deny };
}

export function SeriesMatchesAll({ onOpenSeries, onChanged, actions }: { onOpenSeries: (name: string) => void; onChanged?: () => void; actions?: BookActions }) {
  const all = useSeriesMatches();
  // Approving changes books' series, so the Compendium's series and counts load again.
  const { busy, act, approve, deny } = useMatchActions(onChanged);
  const [looking, setLooking] = useState(false);
  const look = () => {
    setLooking(true);
    void lookForSeriesMatches({ quiet: true }).finally(() => setLooking(false));
  };
  // Opening the page looks again, on this device only (no internet), so it's never out of date.
  useEffect(look, []);
  const count = matchCount(all);
  // Approve all: each book goes into the first series it's offered for.
  const approveAll = () =>
    void act(async () => {
      const done = new Set<string>();
      for (const s of all) {
        const these = s.matches.filter((m) => !done.has(m.book.id));
        these.forEach((m) => done.add(m.book.id));
        if (these.length) await approveSeriesMatches(s.series, these);
      }
      return `${bookCount(done.size)} added to their series.`;
    });

  return (
    <section className="series-news-group series-matches-all" aria-labelledby="series-matches-all">
      <div className="section-head">
        <h2 id="series-matches-all">Might be in your series</h2>
        <span className="muted">{count ? `${bookCount(count)} in your library` : ""}</span>
        <span className="series-sub-actions">
          <button type="button" className="btn btn-quiet btn-small" disabled={looking || busy} onClick={look}>
            <Icon name="search" size={14} /> {looking ? "Looking…" : "Look again"}
          </button>
          {count > 1 && (
            <button type="button" className="btn btn-primary btn-small" disabled={busy} onClick={approveAll}>
              Approve all {count}
            </button>
          )}
        </span>
      </div>
      {all.length === 0 ? (
        <p className="muted series-matches-empty">{looking ? "Looking through your library…" : "No books in your library to approve right now."}</p>
      ) : (
        all.map((s) => (
          <SeriesMatches
            key={s.series}
            matches={s.matches}
            busy={busy}
            onApprove={approve(s.series)}
            onDeny={deny(s.series)}
            actions={actions}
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
  const { busy, approve, deny } = useMatchActions(onChanged);
  // A series it's already in shows these on its own strip (SeriesRow).
  const own = new Set(placesOf(book).map((p) => p.name.trim().toLowerCase()));
  const mine = all.flatMap((s) => (own.has(s.series.trim().toLowerCase()) ? [] : s.matches.filter((m) => m.book.id === book.id).map((m) => ({ series: s.series, m }))));
  if (!mine.length) return null;
  return (
    <section className="details-section book-series-matches">
      <h2>Might be in a series</h2>
      {mine.map(({ series, m }) => (
        <SeriesMatches key={series} matches={[m]} busy={busy} onApprove={approve(series)} onDeny={deny(series)} actions={actions} title={series} />
      ))}
    </section>
  );
}
