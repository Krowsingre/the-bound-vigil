// Timing notes for TBV's error log (embre, 11 December): a library of about
// 11,200 books froze on Windows and two test machines couldn't make it
// happen, so TBV writes down, on the person's own computer, what is slow:
// requests to the app that take long or never come back, and moments when
// the page itself stops responding. Nothing here changes what TBV does.
// Kept apart from errorLog.ts, which the api module can't import.

const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** One line in the error log, under `kind` ("slow", "stuck", "screen", "series check"…). */
export function logTiming(kind: string, message: string) {
  if (!inApp) return;
  void import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("log_error", { kind, message }))
    .catch(() => undefined);
}

/** Where the page is, for a note: the screen showing. */
const where = () => (typeof location === "undefined" ? "" : `${location.pathname}${location.hash}`);

const SLOW_MS = 2_000;
const STILL_WAITING_MS = 10_000;
/** Requests that wait on the internet, which are slow on their own: noted only when very slow. */
const ONLINE = /sign_in|download|server|localsend|catalog_search|search_details|list_online|find_series_books|^watch_|translate|sync_now|^update_(check|install)|online|^fetch_|^send_|^kobo_|^canva_|^hardcover_|_picture$/;
const ONLINE_SLOW_MS = 30_000;

/** Times a request to the app: a note when it takes long, another if it hasn't come back. */
export function timedInvoke<T extends (cmd: string, ...rest: never[]) => Promise<unknown>>(invoke: T): T {
  if (!inApp) return invoke;
  return ((cmd: string, ...rest: never[]) => {
    if (cmd === "log_error") return invoke(cmd, ...rest);
    const started = performance.now();
    const slow = ONLINE.test(cmd) ? ONLINE_SLOW_MS : SLOW_MS;
    const waiting = window.setTimeout(
      () => logTiming("stuck", `${cmd} hasn't come back after ${(Math.max(slow, STILL_WAITING_MS) / 1000).toFixed(0)} s (showing ${where()})`),
      Math.max(slow, STILL_WAITING_MS),
    );
    const done = (ok: boolean) => {
      window.clearTimeout(waiting);
      const took = performance.now() - started;
      if (took >= slow) logTiming("slow", `${cmd} took ${(took / 1000).toFixed(1)} s${ok ? "" : " and failed"} (showing ${where()})`);
    };
    return invoke(cmd, ...rest).then(
      (value) => {
        done(true);
        return value;
      },
      (error: unknown) => {
        done(false);
        throw error;
      },
    );
  }) as T;
}

/**
 * Notes when the page itself stops responding: a tick every half second
 * that arrives late means the page was busy (drawing, sorting) for that long.
 */
export function watchScreen() {
  if (!inApp) return;
  let last = performance.now();
  // A hidden window's ticks are slowed on purpose: a gap that began or ended
  // hidden isn't the page being stuck, so the count starts again.
  let hiddenSince = false;
  document.addEventListener("visibilitychange", () => {
    hiddenSince = true;
    last = performance.now();
  });
  window.setInterval(() => {
    const now = performance.now();
    const late = now - last - 500;
    last = now;
    const wasHidden = hiddenSince || document.visibilityState !== "visible";
    hiddenSince = false;
    if (late < 1_500 || wasHidden) return;
    // The computer sleeping stops every timer without hiding the window
    // (embre's log, 11 December: "6788 s"); a page stuck that long would
    // have been closed, so a gap over ten minutes is called what it likely was.
    if (late >= 10 * 60_000) logTiming("screen", `TBV was paused for ${(late / 60_000).toFixed(0)} min (the computer was likely asleep)`);
    else logTiming("screen", `the page didn't respond for ${(late / 1000).toFixed(1)} s (showing ${where()})`);
  }, 500);
}
