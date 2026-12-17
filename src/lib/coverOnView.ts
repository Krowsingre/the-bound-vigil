// The iPhone app fetches a cover from the cloud only when it's shown, rather
// than every cover at each sync. A computer does too for any cover it hasn't
// got yet, so a new one shows what's on screen first while its sync brings
// the rest (sync step 6, 17 December). A few come down at a time, each
// book's is asked for once while TBV is open, and one the cloud hasn't got
// isn't asked for again for a couple of minutes.

import { useEffect, useState } from "react";
import { api } from "../api";

/** The app itself (iPhone or computer), worked out here so pages tested with a stand-in api are left alone. */
const inApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
/** Audiobookshelf books ("abs~…") have their own covers. */
const fromServer = (bookId: string) => bookId.startsWith("abs~");

const AT_ONCE = 3;
/** How long a cover the cloud didn't have waits before it's asked for again. */
const RETRY_MS = 2 * 60 * 1000;
const asked = new Map<string, Promise<string | null>>();
const waiting: (() => void)[] = [];
let running = 0;

function next() {
  while (running < AT_ONCE && waiting.length) {
    running++;
    waiting.shift()!();
  }
}

/** The cover's file, fetched once. Null if the cloud has none or it couldn't come down. */
export function coverOnView(bookId: string): Promise<string | null> {
  let found = asked.get(bookId);
  if (!found) {
    found = new Promise<string | null>((resolve) => {
      waiting.push(() =>
        api.coverOnView(bookId).then(
          (path) => resolve(path),
          () => resolve(null),
        ).then(() => found!.then((path) => {
          // Not there yet (iCloud may not have brought it): ask again when
          // the book is next shown, a little later.
          if (path === null) setTimeout(() => asked.get(bookId) === found && asked.delete(bookId), RETRY_MS);
        })).finally(() => {
          running--;
          next();
        }),
      );
      next();
    });
    asked.set(bookId, found);
  }
  return found;
}

/**
 * A cover to show for a book that has none on this device: fetched once
 * `element` comes into view. Null until then, or if there's none.
 */
export function useCoverOnView(bookId: string, has: boolean, element: Element | null): string | null {
  const [path, setPath] = useState<string | null>(null);
  useEffect(() => {
    setPath(null);
    if (!inApp || has || !element || fromServer(bookId)) return;
    let current = true;
    const seen = new IntersectionObserver(
      (entries) => {
        if (!entries.some((e) => e.isIntersecting)) return;
        seen.disconnect();
        void coverOnView(bookId).then((p) => current && setPath(p));
      },
      { rootMargin: "200px" },
    );
    seen.observe(element);
    return () => {
      current = false;
      seen.disconnect();
    };
  }, [bookId, has, element]);
  return path;
}
