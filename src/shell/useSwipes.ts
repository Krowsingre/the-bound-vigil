import { useEffect, type RefObject } from "react";

/** How far down the screen a pull from the top bar must reach to go Home. */
export const PULL_HOME = 0.6;
/** How far past the top of a page a pull must go to reach Sanctum (embre, 3 December). */
export const PULL_PAST_TOP = 140;

export interface Swipes {
  /** Finger moved right to left. */
  onLeft?: () => void;
  /** Finger moved left to right. */
  onRight?: () => void;
  /** Pulled from the top bar most of the way down the screen, or past the
   *  top of a page that's already at its start. */
  onPullDown?: () => void;
  /** Pulling past the top of the page counts as a pull down too (not in Nexus, where it reloads). */
  pullPastTop?: boolean;
  /** Swipes count over the menu of pages too (for closing it). */
  overMenu?: boolean;
}

/** Whether something under the finger scrolls sideways, or takes the swipe itself. */
function takesSideways(target: Element | null, root: Element, overMenu = false): boolean {
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (el.matches("input, textarea, select, [contenteditable=true], [role=slider], [role=dialog], [data-own-swipe], .menu")) return true;
    if (!overMenu && el.matches(".sidebar")) return true;
    if (el.scrollWidth > el.clientWidth + 1) {
      const overflow = getComputedStyle(el).overflowX;
      if (overflow === "auto" || overflow === "scroll") return true;
    }
  }
  return false;
}

/** Whether everything under the finger that scrolls up and down is at its very top,
 *  so pulling down can only stretch the page past its start. */
function atTop(target: Element | null, root: Element): boolean {
  for (let el = target; el && el !== root; el = el.parentElement) {
    if (el.matches("input, textarea, select, [contenteditable=true], [role=slider], [role=dialog], [data-own-swipe], .menu, .sidebar")) return false;
    if (el.scrollTop > 0) return false;
  }
  return (document.scrollingElement?.scrollTop ?? 0) <= 0;
}

/**
 * Phone swipes on `root`. A sideways swipe counts when the finger moves
 * mostly sideways and either a third of the screen or quickly; anything
 * else is left to scroll. A pull down counts when it starts in the top bar
 * and ends 60% of the way down, or when the page under the finger is already
 * at its top and the finger pulls it PULL_PAST_TOP further (the pseudo-swipe
 * embre asked for, 3 December). `pull` is drawn while pulling.
 */
export function useSwipes(root: RefObject<HTMLElement | null>, pull: RefObject<HTMLElement | null>, enabled: boolean, swipes: Swipes) {
  const { onLeft, onRight, onPullDown, pullPastTop, overMenu } = swipes;
  useEffect(() => {
    const el = root.current;
    if (!enabled || !el) return;
    let start: { target: Element; x: number; y: number; at: number; sideways: boolean; fromTop: boolean; pastTop: boolean } | null = null;

    const showPull = (reach: number | null) => {
      const shown = pull.current;
      if (!shown) return;
      // reach: 0 to 1, where 1 is far enough.
      shown.style.opacity = reach === null ? "0" : String(Math.min(1, reach));
      shown.classList.toggle("is-ready", reach !== null && reach >= 1);
    };

    const down = (e: TouchEvent) => {
      if (e.touches.length !== 1) {
        start = null;
        showPull(null);
        return;
      }
      const t = e.touches[0];
      const target = e.target as Element;
      start = {
        target,
        x: t.clientX,
        y: t.clientY,
        at: e.timeStamp,
        sideways: (!!onLeft || !!onRight) && !takesSideways(target, el, overMenu),
        fromTop: !!onPullDown && !!target.closest(".header") && !target.closest(".menu"),
        pastTop: !!onPullDown && !!pullPastTop && !target.closest(".header") && atTop(target, el),
      };
    };

    /** How far the pull has come, 1 being far enough; null when it isn't a pull down. */
    const reachOf = (began: NonNullable<typeof start>, t: Touch): number | null => {
      const dy = t.clientY - began.y;
      if (dy <= 24 || dy <= Math.abs(t.clientX - began.x) * 1.5) return null;
      if (began.fromTop) return t.clientY / window.innerHeight / PULL_HOME;
      // Scrolled away from the top on the way: it's an ordinary scroll after all.
      if (began.pastTop && atTop(began.target, el)) return dy / PULL_PAST_TOP;
      return null;
    };

    const move = (e: TouchEvent) => {
      if (!start?.fromTop && !start?.pastTop) return;
      showPull(reachOf(start, e.touches[0]));
    };

    const up = (e: TouchEvent) => {
      const began = start;
      start = null;
      showPull(null);
      const t = e.changedTouches[0];
      if (!began || !t) return;
      const dx = t.clientX - began.x;
      const dy = t.clientY - began.y;
      const reach = reachOf(began, t);
      if (reach !== null && reach >= 1) {
        onPullDown?.();
        return;
      }
      if (!began.sideways || Math.abs(dx) < Math.abs(dy) * 2) return;
      const speed = Math.abs(dx) / Math.max(1, e.timeStamp - began.at);
      if (Math.abs(dx) < window.innerWidth / 3 && !(Math.abs(dx) > 60 && speed > 0.5)) return;
      if (dx < 0) onLeft?.();
      else onRight?.();
    };

    const cancel = () => {
      start = null;
      showPull(null);
    };

    el.addEventListener("touchstart", down, { passive: true });
    el.addEventListener("touchmove", move, { passive: true });
    el.addEventListener("touchend", up);
    el.addEventListener("touchcancel", cancel);
    return () => {
      el.removeEventListener("touchstart", down);
      el.removeEventListener("touchmove", move);
      el.removeEventListener("touchend", up);
      el.removeEventListener("touchcancel", cancel);
    };
  }, [root, pull, enabled, onLeft, onRight, onPullDown, pullPastTop, overMenu]);
}
