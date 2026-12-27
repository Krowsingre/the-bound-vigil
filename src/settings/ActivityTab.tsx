// Attunement › Activity: what TBV is doing in the background, one switch
// apart: books being imported, what sync is sending and fetching, and pairs
// of books and audiobooks being lined up for read-along.

import { useEffect, useState } from "react";
import { api, isApp } from "../api";
import type { ReadAlongPair } from "../api/types";
import { moved, useReorder, type ReorderProps } from "../collections/useReorder";
import { Icon } from "../components/Icon";
import { ProgressBar } from "../components/ProgressBar";
import { showBookDetails } from "../details/openDetails";
import { TranslateActivity } from "../sync/SyncActivity";
import { PageSwitch } from "../library/Library";
import { PauseLiningUpButton, pausedUntilText } from "../readAlong/PauseLiningUp";
import {
  liningUp,
  liningUpPaused,
  liningUpPausedUntil,
  linesUp,
  onLinedUp,
  onLiningUp,
  onPauseChange,
  pauseAfterThis,
  pausingAfterThis,
  readLineUp,
  type LiningUp,
} from "../readAlong/lineUp";

export type ActivitySide = "sync" | "imports" | "translate" | "lining";

export function ActivityTab({
  side,
  onSide,
  imports,
  sync,
}: {
  side: ActivitySide;
  onSide: (side: ActivitySide) => void;
  /** The Imports and Sync activity panes, made by the app (they need its import queue and sync state). */
  imports: React.ReactNode;
  sync: React.ReactNode;
}) {
  return (
    <div className="activity-tab">
      <PageSwitch<ActivitySide>
        label="Which activity"
        value={side}
        options={[
          ...(api.kind === "web" ? [] : [{ value: "sync" as const, label: "Sync" }]),
          { value: "imports", label: "Imports" },
          ...(isApp || api.kind === "preview" ? [{ value: "translate" as const, label: "Translate" }, { value: "lining" as const, label: "Confluence" }] : []),
        ]}
        onChange={onSide}
      />
      {side === "imports" ? imports : side === "sync" ? sync : side === "translate" ? <TranslateActivity /> : <LiningUpPane />}
    </div>
  );
}

interface Row {
  pair: ReadAlongPair;
  ebook: string;
  audiobook: string;
}

/** Every pair, and how far each has converged. */
export function LiningUpPane() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [now, setNow] = useState<LiningUp | null>(liningUp());
  const [paused, setPaused] = useState(liningUpPaused());
  const [after, setAfter] = useState(pausingAfterThis());
  useEffect(
    () =>
      onPauseChange(() => {
        setPaused(liningUpPaused());
        setAfter(pausingAfterThis());
      }),
    [],
  );
  const [reload, setReload] = useState(0);
  // Each pair sits in one group: queued (its turn will come), waiting (no device has both halves downloaded yet),
  // excluded (left out by hand), completed, failed, or unsupported (a document or comic, turned by hand).
  const groupOf = (p: ReadAlongPair): "queued" | "waiting" | "excluded" | "completed" | "failed" | "unsupported" => {
    if (!linesUp(p.ebookFormat)) return "unsupported";
    const l = readLineUp(p.timing);
    if (l?.done) return "completed";
    if (l?.failed) return "failed";
    if (!p.somewhere) return "waiting";
    return p.queued ? "queued" : "excluded";
  };
  const inGroup = (g: ReturnType<typeof groupOf>) => (rows ?? []).filter((r) => groupOf(r.pair) === g);
  const queued = inGroup("queued");
  const waiting = inGroup("waiting");
  const excluded = inGroup("excluded");
  const completed = inGroup("completed");
  const failed = inGroup("failed");
  const unsupported = inGroup("unsupported");
  const order = queued.map((r) => keyOf(r.pair));
  // Shown at once; the next look at the list confirms it.
  const move = (key: string, to: number) => {
    const next = moved(order, key, to);
    const byKey = new Map((rows ?? []).map((r) => [keyOf(r.pair), r]));
    const placed = next.map((k) => byKey.get(k)!);
    setRows([...placed, ...(rows ?? []).filter((r) => !next.includes(keyOf(r.pair)))]);
    void api.orderReadAlongQueue(placed.map((r) => [r.pair.ebookId, r.pair.audiobookId])).finally(() => setReload((n) => n + 1));
  };
  const reorder = useReorder(order, true, move);
  const setQueued = (row: Row, on: boolean) => {
    setRows((rows ?? []).map((r) => (r === row ? { ...r, pair: { ...r.pair, queued: on } } : r)));
    void api.setReadAlongQueued(row.pair.ebookId, row.pair.audiobookId, on).finally(() => setReload((n) => n + 1));
  };
  useEffect(() => onLiningUp(setNow), []);
  useEffect(() => onLinedUp(() => setReload((n) => n + 1)), []);
  // Another device's pieces arrive with sync, so the list looks again now and then.
  useEffect(() => {
    const t = setInterval(() => setReload((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    let current = true;
    const title = (id: string) =>
      api.bookDetails(id).then(
        (d) => d.book.title,
        () => "",
      );
    void api.readAlongPairs().then(
      async (pairs) => {
        const found = await Promise.all(
          pairs.map(async (pair) => ({
            pair,
            ebook: await title(pair.ebookId),
            audiobook: await title(pair.audiobookId),
          })),
        );
        if (current) setRows(found);
      },
      () => current && setRows([]),
    );
    return () => {
      current = false;
    };
  }, [reload]);

  const plain = (title: string, list: Row[], extra?: (r: Row) => React.ReactNode) =>
    list.length > 0 && (
      <section className="imports-group">
        <h3 className="section-label">
          {title} · {list.length}
        </h3>
        <ul className="imports-list">
          {list.map((r) => (
            <PairRow key={keyOf(r.pair)} row={r} now={now}>
              {extra?.(r)}
            </PairRow>
          ))}
        </ul>
      </section>
    );

  return (
    <div className="activity-pane">
      <header className="activity-head">
        <div>
          <p className="settings-row-hint lining-lede">Manage convergence across your paired ebooks and audiobooks.</p>
        </div>
        <div className="imports-actions">
          {now && !paused && (
            <button
              type="button"
              className={`btn btn-quiet${after ? " is-active" : ""}`}
              aria-pressed={after}
              onClick={() => pauseAfterThis(!after)}
            >
              <Icon name="pause" size={16} /> {after ? "Pause scheduled" : "Pause after current book"}
            </button>
          )}
          <PauseLiningUpButton pauseLabel="Pause Confluence" resumeLabel="Resume Confluence" />
        </div>
      </header>
      {paused && <p className="settings-row-hint activity-paused">Paused {pausedUntilText(liningUpPausedUntil())}</p>}
      {now && (
        <section className="imports-summary" aria-live="polite">
          <div className="imports-summary-text">
            <h3 className="section-label">In Progress</h3>
            <h2>
              {now.title || "A book"} · {now.stage === "cooling" ? "Paused · Device temperature" : `Converging · ${Math.floor(now.fraction * 100)}%`}
            </h2>
            {now.stage === "model" && (
              <p className="settings-row-hint">
                {now.modelTotal ? `Downloading speech model · ${mb(now.modelLoaded)} of ${mb(now.modelTotal)}` : "Preparing speech model"}
              </p>
            )}
          </div>
          <ProgressBar
            value={now.stage === "model" && now.modelTotal ? now.modelLoaded / now.modelTotal : now.fraction}
            label={`${Math.floor(now.fraction * 100)}% complete`}
          />
        </section>
      )}
      {rows === null ? null : rows.length === 0 ? (
        <div className="imports-empty">
          <Icon name="confluence" size={28} />
          <p>No paired ebooks and audiobooks yet. Pair them from a book's details.</p>
        </div>
      ) : (
        <>
          {queued.length > 0 && (
            <section className="imports-group">
              <h3 className="section-label">Queued · {queued.length}</h3>
              <ul className="imports-list">
                {queued.map((r, index) => {
                  const k = keyOf(r.pair);
                  return (
                    <PairRow key={k} row={r} now={now} place={index + 1} reorder={reorder(k)}>
                      <button type="button" className="icon-btn" title="Move to top" aria-label="Move to top" disabled={index === 0} onClick={() => move(k, 0)}>
                        <Icon name="arrowUp" size={16} />
                      </button>
                      <button type="button" className="icon-btn" title="Move up" aria-label="Move up" disabled={index === 0} onClick={() => move(k, index - 1)}>
                        <Icon name="chevronUp" size={16} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn"
                        title="Move down"
                        aria-label="Move down"
                        disabled={index === queued.length - 1}
                        onClick={() => move(k, index + 1)}
                      >
                        <Icon name="chevronDown" size={16} />
                      </button>
                      <button type="button" className="icon-btn" title="Remove from queue" aria-label="Remove from queue" onClick={() => setQueued(r, false)}>
                        <Icon name="minus" size={16} />
                      </button>
                    </PairRow>
                  );
                })}
              </ul>
              {excluded.length === 0 && <p className="settings-row-hint">All eligible pairs are queued.</p>}
            </section>
          )}
          {plain("Waiting", waiting)}
          {plain("Excluded", excluded, (r) => (
            <button type="button" className="btn btn-quiet" onClick={() => setQueued(r, true)}>
              <Icon name="plus" size={16} /> Add to queue
            </button>
          ))}
          {plain("Completed", completed)}
          {plain("Failed", failed)}
          {plain("Unsupported", unsupported)}
        </>
      )}
    </div>
  );
}

const keyOf = (p: ReadAlongPair) => `${p.ebookId}|${p.audiobookId}`;

function PairRow({
  row,
  now,
  place,
  reorder,
  children,
}: {
  row: Row;
  now: LiningUp | null;
  /** Its place in the queue, shown before it. */
  place?: number;
  reorder?: ReorderProps;
  children?: React.ReactNode;
}) {
  const live = now && now.ebookId === row.pair.ebookId && now.audiobookId === row.pair.audiobookId ? now : null;
  const { text, tone } = state(row.pair, live, place);
  return (
    <li {...reorder} tabIndex={reorder?.draggable ? 0 : undefined} className={`import-row${tone === "bad" ? " is-bad" : ""}${live ? " is-current" : ""}`}>
      {place ? <span className="lining-place">{place}</span> : <Icon name={tone === "ok" ? "checkCircle" : tone === "bad" ? "warning" : "confluence"} size={18} />}
      <button type="button" className="import-text link-like" onClick={() => showBookDetails(row.pair.ebookId)}>
        <span className="import-name">{row.ebook || "A book"}</span>
        <span className="import-detail">
          {row.audiobook ? `With ${row.audiobook} · ` : ""}
          {text}
        </span>
      </button>
      {children && <span className="lining-actions">{children}</span>}
    </li>
  );
}

const mb = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

function state(pair: ReadAlongPair, live: LiningUp | null, place: number | undefined): { text: string; tone: "ok" | "same" | "bad" } {
  if (!linesUp(pair.ebookFormat)) return { text: "Manual page navigation", tone: "same" };
  const l = readLineUp(pair.timing);
  if (l?.done) return { text: "Convergence complete", tone: "ok" };
  if (l?.failed) return { text: `Convergence failed · ${l.failed}`, tone: "bad" };
  const sofar = l ? Math.floor(Math.min(0.99, pair.pieces / l.pieces) * 100) : 0;
  const pct = sofar ? ` · ${sofar}%` : "";
  if (live) return { text: `Converging · ${Math.floor(live.fraction * 100)}%`, tone: "same" };
  if (!pair.somewhere) return { text: `Waiting for both downloads on one device${pct}`, tone: "same" };
  if (!pair.queued) return { text: `Excluded from queue${pct}`, tone: "same" };
  if (!pair.here) return { text: `Awaiting another device${pct}`, tone: "same" };
  if (place === 1) return { text: `First in queue${pct}`, tone: "same" };
  return { text: `Convergence queued${pct}`, tone: "same" };
}
