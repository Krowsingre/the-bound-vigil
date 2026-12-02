// A half-filled box that waits while you look at another page (embre, 2
// December: start adding a watched author, check it in Nexus, come back and
// carry on). Kept in memory only, so closing TBV clears it.

import { useCallback, useState } from "react";

const held = new Map<string, unknown>();

/** Like useState, but the value is still there when the page comes back, until TBV closes. */
export function useHeldDraft<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (held.has(key) ? (held.get(key) as T) : initial));
  const set = useCallback(
    (next: T) => {
      held.set(key, next);
      setValue(next);
    },
    [key],
  );
  return [value, set];
}
