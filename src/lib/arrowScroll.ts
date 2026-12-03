// ↑ and ↓ scroll the Archive and Resonance (embre, 3 December), wherever focus is,
// unless something else uses them: a box being typed in, an open menu or window.
import { useEffect } from "react";
import { pageScroller } from "./pageScroller";

const STEP = 48;

/** Whether an arrow key here belongs to something else. */
function taken(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return true;
  const el = document.activeElement as HTMLElement | null;
  if (el?.closest('input, textarea, select, [contenteditable="true"], [role="menu"], [role="listbox"], [role="slider"], [role="radiogroup"], .menu')) return true;
  return !!document.querySelector(".dialog-backdrop, [role='menu']");
}

export function useArrowScroll(on: boolean) {
  useEffect(() => {
    if (!on) return;
    const key = (event: KeyboardEvent) => {
      if ((event.key !== "ArrowDown" && event.key !== "ArrowUp") || taken(event)) return;
      // The page's own scroller: Resonance scrolls a panel inside the page.
      const page = pageScroller();
      if (!page) return;
      event.preventDefault();
      page.scrollBy({ top: event.key === "ArrowDown" ? STEP : -STEP });
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [on]);
}
