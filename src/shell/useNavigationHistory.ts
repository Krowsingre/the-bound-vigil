import { useCallback, useLayoutEffect, useRef } from "react";

/** Session-only app screens. Webpage and book-location histories stay separate. */
export function useNavigationHistory<T>(place: T, restore: (place: T) => void, same: (a: T, b: T) => boolean, policy?: {
  /** A logical predecessor, without rendering an intermediate page. */
  via?: (to: T) => T | undefined;
  replace?: (from: T, to: T) => boolean;
  discard?: (entry: T, from: T, to: T) => boolean;
}) {
  const history = useRef({ past: [] as T[], current: place, future: [] as T[] });
  const callbacks = useRef({ restore, same, policy });
  callbacks.current = { restore, same, policy };
  useLayoutEffect(() => {
    const h = history.current;
    if (callbacks.current.same(h.current, place)) return;
    const { policy, same } = callbacks.current;
    const previous = h.current;
    if (!policy?.replace?.(previous, place)) {
      h.past = [...h.past.slice(-49), previous];
      const via = policy?.via?.(place);
      if (via !== undefined && !same(previous, via)) {
        h.past = [...h.past.slice(-49), via];
      }
    }
    h.past = h.past.filter((entry) => !policy?.discard?.(entry, previous, place));
    while (h.past.length && same(h.past[h.past.length - 1], place)) h.past.pop();
    h.current = place;
    h.future = [];
  });

  const travel = useCallback((direction: "back" | "forward") => {
    const h = history.current;
    const from = direction === "back" ? h.past : h.future;
    if (!from.length) return false;
    const next = from.pop()!;
    const to = direction === "back" ? h.future : h.past;
    const previous = h.current;
    to.push(previous);
    const discard = callbacks.current.policy?.discard;
    if (discard) {
      h.past = h.past.filter((entry) => !discard(entry, previous, next));
      h.future = h.future.filter((entry) => !discard(entry, previous, next));
    }
    h.current = next;
    callbacks.current.restore(next);
    return true;
  }, []);
  const back = useCallback(() => travel("back"), [travel]);
  const forward = useCallback(() => travel("forward"), [travel]);
  return { back, forward };
}
