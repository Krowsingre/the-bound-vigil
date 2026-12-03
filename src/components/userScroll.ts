// Whether a scroll is the person's own. Open menus close when you scroll the
// page, but not when the page moves by itself: a refresh after a save or a
// sync changes the height of something above, and the browser shifts the page
// to keep your place (embre, 3 December: a book's menu kept closing for about
// five seconds after saving another book's details).

/** Keys that scroll the page. */
const SCROLL_KEYS = new Set(["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "PageUp", "PageDown", "Home", "End", " ", "Spacebar"]);
/** How long after a wheel turn, a finger moving or a scroll key the page may still be moving from it. */
const SETTLE_MS = 800;

let lastIntent = 0;
let watching = false;

function watch() {
  if (watching || typeof window === "undefined") return;
  watching = true;
  const note = () => {
    lastIntent = Date.now();
  };
  const opts = { capture: true, passive: true } as const;
  window.addEventListener("wheel", note, opts);
  window.addEventListener("touchmove", note, opts);
  // Not presses: the right-click that opens a menu mustn't count, and pressing
  // on a scroll bar outside the menu already closes it as a click elsewhere.
  window.addEventListener("keydown", (e) => SCROLL_KEYS.has(e.key) && note(), opts);
}
watch();

/** True when the person has just scrolled (or pressed), so a scroll now is theirs. */
export function scrolledByPerson(): boolean {
  return Date.now() - lastIntent < SETTLE_MS;
}

/** Notes why a menu closed, for finding what closes menus unasked (seen in the developer console). */
export function noteMenuClosed(reason: string): void {
  console.debug(`[menu] closed: ${reason}`);
}

/**
 * The window losing focus closes a menu only when focus left TBV altogether
 * (another app), not when it moved into a page inside it, such as a book's.
 */
export function onLeftApp(close: () => void): () => void {
  const blur = () => {
    window.setTimeout(() => {
      if (!document.hasFocus()) {
        noteMenuClosed("the window lost focus");
        close();
      }
    }, 0);
  };
  window.addEventListener("blur", blur);
  return () => window.removeEventListener("blur", blur);
}
