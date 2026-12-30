// A page one layer deep that keeps its own place (the Pinned stack, the Kobo or
// Hidden lists inside Compendium) tells the top bar how to go back, so the
// phone's back chevron works there too (embre, 30 December).
import { useEffect, useRef, useSyncExternalStore } from "react";

let current: (() => void) | null = null;
let owner: object | null = null;
const listeners = new Set<() => void>();
const changed = () => listeners.forEach((l) => l());

/** While `back` is given, the top bar's back chevron runs it. */
export function usePageBack(back: (() => void) | null | undefined) {
  const latest = useRef(back);
  latest.current = back;
  const me = useRef({});
  const on = !!back;
  useEffect(() => {
    if (!on) return;
    owner = me.current;
    current = () => latest.current?.();
    changed();
    return () => {
      if (owner !== me.current) return;
      owner = null;
      current = null;
      changed();
    };
  }, [on]);
}

/** The page's own way back, if it has one. */
export function usePageBackHandler(): (() => void) | null {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => current,
    () => null,
  );
}
