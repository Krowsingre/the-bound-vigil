// A row of covers on the computer that scrolls sideways (embre, 3 December):
// the ‹ › arrows move it a screen at a time and grey out at the ends. Four
// whole cards fill the row, as in Suggested reading (embre, 3 December), so
// none is cut at the edge; the arrows move four at a time.

import { useCallback, useEffect, useRef, useState } from "react";

/** The gap between cards, and the room kept for a series' stacked look (home.css). */
const GAP = 16;
const STACK_ROOM = 6;

export function useSideScroll(deps: unknown[]) {
  const row = useRef<HTMLUListElement>(null);
  const [ends, setEnds] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = row.current;
    if (!el) return;
    const left = el.scrollLeft > 2;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 2;
    setEnds((was) => (was.left === left && was.right === right ? was : { left, right }));
  }, []);
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    measure();
    const seen = new ResizeObserver(measure);
    seen.observe(el);
    return () => seen.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [measure, ...deps]);
  const page = (direction: 1 | -1) => {
    const el = row.current;
    if (el) el.scrollBy({ left: direction * (el.clientWidth - STACK_ROOM + GAP), behavior: "smooth" });
  };
  return { row, ends, measure, page };
}
