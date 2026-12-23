// The heat note (embre, 23 December: "just reading a book normally runs the
// phone hot"). While a book is open, a line goes in the error log every ten
// minutes, and when it's closed: how warm the phone is, the syncs that ran
// (light or full, and why), records sent and taken in, series looked up
// online, and "Might be in your series" looks with their time. Never any
// book text, notes or names. It lets a reading session be compared before
// and after a change, on the phone itself.

import { api } from "../api";
import { logTiming } from "./timingLog";
import { onReadingChange, readingNow } from "./readingNow";

const EVERY_MS = 10 * 60_000;
const WARMTH = ["normal", "fair", "serious", "critical"];

export interface HeatCounters {
  sync: { light: number; full: number; fullWhy: Record<string, number>; sent: number; received: number };
  thermal: number;
}

/** Work done in the page, counted for the note. */
const work = { seriesLookups: 0, matchingLooks: 0, matchingMs: 0 };

/** Counts a series looked up online. */
export function noteSeriesLookup() {
  work.seriesLookups += 1;
}

/** Counts one "Might be in your series" look and how long it took. */
export function noteMatchingLook(ms: number) {
  work.matchingLooks += 1;
  work.matchingMs += ms;
}

type Snapshot = { at: number; counters: HeatCounters; work: typeof work };

async function snapshot(): Promise<Snapshot | null> {
  if (!api.heatCounters) return null;
  const counters = await api.heatCounters().catch(() => null);
  return counters ? { at: Date.now(), counters, work: { ...work } } : null;
}

/** The line for what changed between two snapshots. */
export function heatLine(from: Snapshot, to: Snapshot, closing: boolean): string {
  const minutes = Math.max(1, Math.round((to.at - from.at) / 60_000));
  const a = from.counters.sync;
  const b = to.counters.sync;
  const why = Object.entries(b.fullWhy)
    .map(([k, n]) => [k, n - (a.fullWhy[k] ?? 0)] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
  const full = b.full - a.full;
  const looks = to.work.matchingLooks - from.work.matchingLooks;
  const lookSecs = ((to.work.matchingMs - from.work.matchingMs) / 1000).toFixed(1);
  return [
    `${closing ? "book closed after" : "reading,"} ${minutes} min`,
    `warmth ${WARMTH[to.counters.thermal] ?? to.counters.thermal}`,
    `syncs ${b.light - a.light} light, ${full} full${full && why ? ` (${why})` : ""}`,
    `records ${b.sent - a.sent} sent, ${b.received - a.received} taken in`,
    `series looked up ${to.work.seriesLookups - from.work.seriesLookups}`,
    `Might be in your series ${looks}${looks ? ` (${lookSecs} s)` : ""}`,
  ].join("; ");
}

let started = false;

/** Writes the heat note while a book is open (App, once). */
export function keepHeatNotes() {
  if (started || !api.heatCounters) return;
  started = true;
  let timer = 0;
  let last: Snapshot | null = null;
  const write = async (closing: boolean) => {
    const now = await snapshot();
    if (last && now) logTiming("heat", heatLine(last, now, closing));
    last = closing ? null : now;
  };
  const begin = async () => {
    window.clearInterval(timer);
    last = await snapshot();
    if (last) logTiming("heat", `book opened; warmth ${WARMTH[last.counters.thermal] ?? last.counters.thermal}`);
    timer = window.setInterval(() => void write(false), EVERY_MS);
  };
  onReadingChange((reading) => {
    if (reading) void begin();
    else {
      window.clearInterval(timer);
      void write(true);
    }
  });
  if (readingNow()) void begin();
}
