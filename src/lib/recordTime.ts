// Records time spent reading and listening as it happens (see timeSpent.ts).

import { api } from "../api";
import { dayOf } from "./timeSpent";

/** How often recorded time is sent to be saved. */
const SAVE_EVERY_MS = 30_000;
/** How often the clock is checked; a longer gap (the computer slept) counts only this much. */
const CHECK_EVERY_MS = 5_000;

/** A clock started by `recordTime`. */
export interface TimeClock {
  /** Stops counting and saves what's left. */
  stop(): void;
  /** Something happened that may start counting again (a tap, a sound). */
  wake(): void;
}

/**
 * Counts time while `counting()` is true, saving it every half a minute and
 * when stopped or the page is hidden.
 *
 * The clock only ticks while there's time to count: once `counting()` turns
 * false it stops waking the page, and `wake()` (or the page showing again)
 * starts it. The time counted is the same; an idle reader or a silent player
 * just no longer wakes the phone every five seconds (battery, 20 December).
 *
 * `longestGapMs` is the most one check may add: timers slow down in the
 * background, which matters for listening, where the screen may be off.
 */
export function recordTime(kind: "read" | "listen", counting: () => boolean, longestGapMs = CHECK_EVERY_MS * 2): TimeClock {
  let last = Date.now();
  let pendingMs = 0;
  let lastSave = last;
  let timer: number | undefined;
  let stopped = false;
  const check = () => {
    const now = Date.now();
    if (counting()) pendingMs += Math.min(now - last, longestGapMs);
    last = now;
  };
  const save = () => {
    check();
    lastSave = Date.now();
    const seconds = Math.floor(pendingMs / 1000);
    if (seconds < 1) return;
    pendingMs -= seconds * 1000;
    api.addTime(dayOf(), kind, seconds).catch(() => undefined);
  };
  const rest = () => {
    window.clearInterval(timer);
    timer = undefined;
  };
  const tick = () => {
    check();
    if (Date.now() - lastSave >= SAVE_EVERY_MS) save();
    // Nothing to count now: what's counted is saved, and the clock rests
    // until something wakes it.
    if (!counting()) {
      save();
      rest();
    }
  };
  const wake = () => {
    if (stopped || timer !== undefined) return;
    // The time spent resting wasn't counted, so the count starts from now.
    last = Date.now();
    lastSave = last;
    if (counting()) timer = window.setInterval(tick, CHECK_EVERY_MS);
  };
  const shown = () => {
    if (document.visibilityState === "hidden") save();
    else wake();
  };
  document.addEventListener("visibilitychange", shown);
  window.addEventListener("pagehide", save);
  timer = window.setInterval(tick, CHECK_EVERY_MS);
  return {
    stop() {
      stopped = true;
      rest();
      document.removeEventListener("visibilitychange", shown);
      window.removeEventListener("pagehide", save);
      save();
    },
    wake,
  };
}

/** Reading counts while the reader is on screen and was used in the last ten minutes. */
const IDLE_AFTER_MS = 10 * 60_000;
let lastReading = 0;

/** The reading clock now going, woken by reader activity after it rested. */
let readingClock: TimeClock | null = null;

/** Something happened in the reader: a page turned, a key, a tap. */
export function noteReading() {
  lastReading = Date.now();
  readingClock?.wake();
}

/** Counts reading while the reader is open; returns the stop function. */
export function recordReading(): () => void {
  lastReading = Date.now();
  const seen = () => noteReading();
  const events = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
  events.forEach((e) => window.addEventListener(e, seen, { passive: true }));
  const clock = recordTime("read", () => document.visibilityState === "visible" && Date.now() - lastReading < IDLE_AFTER_MS);
  readingClock = clock;
  return () => {
    events.forEach((e) => window.removeEventListener(e, seen));
    if (readingClock === clock) readingClock = null;
    clock.stop();
  };
}
