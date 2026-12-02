// TBV's error log (embre, 2 December): errors on the pages go into a small
// text file beside the library (src-tauri errlog.rs), with crashes in TBV's
// own code and every way TBV closes, so a crash that leaves nothing behind
// can be traced.
import { isApp } from "../api";

/** An error as text: its name, message and where it happened. */
export function describeError(error: unknown): string {
  if (error instanceof Error) return `${error.name}: ${error.message}${error.stack ? `\n${error.stack}` : ""}`;
  try {
    return typeof error === "string" ? error : JSON.stringify(error);
  } catch {
    return String(error);
  }
}

let last = "";
let lastAt = 0;

/** Writes one entry. The same error again within five seconds is left out. */
export function logError(kind: string, message: string) {
  if (!isApp) return;
  const now = Date.now();
  if (message === last && now - lastAt < 5_000) return;
  last = message;
  lastAt = now;
  void import("@tauri-apps/api/core")
    .then(({ invoke }) => invoke("log_error", { kind, message }))
    .catch(() => undefined);
}

/** Records the page's uncaught errors and failed promises from now on. */
export function recordErrors() {
  if (!isApp) return;
  window.addEventListener("error", (event) => {
    const where = event.filename ? `\nat ${event.filename}:${event.lineno}:${event.colno}` : "";
    logError("page error", `${describeError(event.error ?? event.message)}${where}`);
  });
  window.addEventListener("unhandledrejection", (event) => logError("unhandled", describeError(event.reason)));
}

/** For React: an error that took the screen down, with the components it happened in. */
export function logScreenError(kind: string, error: unknown, info: { componentStack?: string | null }) {
  logError(kind, `${describeError(error)}${info.componentStack ? `\nIn:${info.componentStack}` : ""}`);
}
