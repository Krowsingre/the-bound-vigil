// The heat note (embre, 23 December: "just reading a book normally runs the
// phone hot"). While a book is open, a line goes in the error log every ten
// minutes, and when it's closed: how warm the phone is, the syncs that ran
// (light or full, and why), records sent and taken in, series looked up
// online, and "Might be in your series" looks with their time. Never any
// book text, notes or names. It lets a reading session be compared before
// and after a change, on the phone itself.
//
// Since 24 December (warm with no more sync than when cool) each line also
// says: battery and charging, Low Power Mode, brightness, TBV's own processor
// time, animations running in the page, read aloud or audiobook playing, why
// each light sync ran; the opening line gives the version and whether TBV had
// just started; and a line goes in the moment the warmth changes.

import { api } from "../api";
import { logTiming } from "./timingLog";
import { onReadingChange, readingNow } from "./readingNow";

const EVERY_MS = 10 * 60_000;
/** How often the warmth is looked at between lines. */
const WARMTH_EVERY_MS = 60_000;
/** TBV started this recently: the page was loaded fresh (iOS had ended it, or a first open). */
const FRESH_MS = 2 * 60_000;
const POWER = ["", "on battery", "charging", "full, plugged in"];
const WARMTH = ["normal", "fair", "serious", "critical"];

export interface HeatCounters {
  sync: { light: number; full: number; fullWhy: Record<string, number>; lightWhy?: Record<string, number>; sent: number; received: number };
  thermal: number;
  battery?: number;
  power?: number;
  lowPower?: boolean;
  brightness?: number;
  cpuMs?: number;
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

/** Sounds playing now, and every one heard since the last line. */
const playing = new Set<string>();
let heard = new Set<string>();

/** Read aloud or an audiobook started or stopped. */
export function noteSound(kind: string, on: boolean) {
  if (on) {
    playing.add(kind);
    heard.add(kind);
  } else playing.delete(kind);
}

/** Takes the sounds heard since the last line, starting afresh with what still plays. */
function takeHeard(): string[] {
  const out = [...heard];
  heard = new Set(playing);
  return out;
}

/** Animations running now in the page and the book's own pages (they live in frames). */
export function runningAnimations(root: Document = document): number {
  const docs = new Set<Document>([root]);
  const walk = (node: Document | ShadowRoot) => {
    for (const el of node.querySelectorAll("*")) {
      if (el.shadowRoot) walk(el.shadowRoot);
      if (el instanceof HTMLIFrameElement) {
        try {
          const inner = el.contentDocument;
          if (inner && !docs.has(inner)) {
            docs.add(inner);
            walk(inner);
          }
        } catch {
          // Another site's frame: not ours to look in.
        }
      }
    }
  };
  walk(root);
  let n = 0;
  for (const doc of docs) {
    try {
      n += doc.getAnimations?.().filter((a) => a.playState === "running").length ?? 0;
    } catch {
      // A document going away.
    }
  }
  return n;
}

type Snapshot = { at: number; counters: HeatCounters; work: typeof work; animations?: number; sounds?: string[] };

async function snapshot(): Promise<Snapshot | null> {
  if (!api.heatCounters) return null;
  const counters = await api.heatCounters().catch(() => null);
  return counters ? { at: Date.now(), counters, work: { ...work } } : null;
}

const warmth = (n: number) => WARMTH[n] ?? String(n);

/** Battery, charging, Low Power Mode and brightness, as one part of a line. */
export function phoneParts(c: HeatCounters): string[] {
  const parts: string[] = [];
  if (typeof c.battery === "number" && c.battery >= 0) parts.push(`battery ${c.battery}%${c.power ? `, ${POWER[c.power] ?? ""}` : ""}`.replace(/, $/, ""));
  if (typeof c.lowPower === "boolean") parts.push(`Low Power Mode ${c.lowPower ? "on" : "off"}`);
  if (typeof c.brightness === "number" && c.brightness >= 0) parts.push(`brightness ${c.brightness}%`);
  return parts;
}

/** What went up between two counts, as "2 new chapter, 1 still page". */
function grew(before: Record<string, number> | undefined, after: Record<string, number> | undefined): string {
  return Object.entries(after ?? {})
    .map(([k, n]) => [k, n - (before?.[k] ?? 0)] as const)
    .filter(([, n]) => n > 0)
    .map(([k, n]) => `${n} ${k}`)
    .join(", ");
}

/** The line for what changed between two snapshots. */
export function heatLine(from: Snapshot, to: Snapshot, closing: boolean): string {
  const minutes = Math.max(1, Math.round((to.at - from.at) / 60_000));
  const a = from.counters.sync;
  const b = to.counters.sync;
  const why = grew(a.fullWhy, b.fullWhy);
  const lightWhy = grew(a.lightWhy, b.lightWhy);
  const light = b.light - a.light;
  const full = b.full - a.full;
  const cpu = typeof to.counters.cpuMs === "number" && typeof from.counters.cpuMs === "number" && to.counters.cpuMs > 0 ? ((to.counters.cpuMs - from.counters.cpuMs) / 1000).toFixed(1) : null;
  const looks = to.work.matchingLooks - from.work.matchingLooks;
  const lookSecs = ((to.work.matchingMs - from.work.matchingMs) / 1000).toFixed(1);
  return [
    `${closing ? "book closed after" : "reading,"} ${minutes} min`,
    `warmth ${warmth(to.counters.thermal)}`,
    ...phoneParts(to.counters),
    `syncs ${light} light${light && lightWhy ? ` (${lightWhy})` : ""}, ${full} full${full && why ? ` (${why})` : ""}`,
    `records ${b.sent - a.sent} sent, ${b.received - a.received} taken in`,
    `series looked up ${to.work.seriesLookups - from.work.seriesLookups}`,
    `Might be in your series ${looks}${looks ? ` (${lookSecs} s)` : ""}`,
    ...(cpu !== null ? [`TBV processor time ${cpu} s`] : []),
    ...(typeof to.animations === "number" ? [`animations running ${to.animations}`] : []),
    ...(to.sounds ? [`sound ${to.sounds.length ? to.sounds.join(" and ") : "none"}`] : []),
  ].join("; ");
}

let started = false;

/** Writes the heat note while a book is open (App, once). */
export function keepHeatNotes() {
  if (started || !api.heatCounters) return;
  started = true;
  let timer = 0;
  let watch = 0;
  let last: Snapshot | null = null;
  let opened = 0;
  let lastWarmth = 0;
  const full = async () => {
    const now = await snapshot();
    if (!now) return null;
    let animations: number | undefined;
    try {
      animations = runningAnimations();
    } catch {
      // Left out of the line.
    }
    return { ...now, animations, sounds: takeHeard() };
  };
  const write = async (closing: boolean) => {
    const now = await full();
    if (last && now) {
      logTiming("heat", heatLine(last, now, closing));
      lastWarmth = now.counters.thermal;
    }
    last = closing ? null : now;
  };
  // The moment the warmth changes, a line of its own, with what the phone is doing.
  const checkWarmth = async () => {
    if (!last || !api.heatCounters) return;
    const c = await api.heatCounters().catch(() => null);
    if (!c || c.thermal === lastWarmth) return;
    const minutes = Math.round((Date.now() - opened) / 60_000);
    logTiming("heat", [`warmth now ${warmth(c.thermal)} (was ${warmth(lastWarmth)}), ${minutes} min into the book`, ...phoneParts(c), `sound ${playing.size ? [...playing].join(" and ") : "none"}`].join("; "));
    lastWarmth = c.thermal;
  };
  const begin = async () => {
    window.clearInterval(timer);
    window.clearInterval(watch);
    const fresh = performance.now() < FRESH_MS;
    takeHeard();
    last = await full();
    opened = Date.now();
    if (last) {
      lastWarmth = last.counters.thermal;
      const version = await import("@tauri-apps/api/app").then(({ getVersion }) => getVersion()).catch(() => "");
      logTiming("heat", [`book opened${fresh ? " (TBV had just started)" : ""}`, ...(version ? [`version ${version}`] : []), `warmth ${warmth(lastWarmth)}`, ...phoneParts(last.counters)].join("; "));
    }
    timer = window.setInterval(() => void write(false), EVERY_MS);
    watch = window.setInterval(() => void checkWarmth(), WARMTH_EVERY_MS);
  };
  onReadingChange((reading) => {
    if (reading) void begin();
    else {
      window.clearInterval(timer);
      window.clearInterval(watch);
      void write(true);
    }
  });
  if (readingNow()) void begin();
}
