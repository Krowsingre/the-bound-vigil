import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

// One watcher for every title on the page, rather than one each: the Archive
// can show hundreds of covers at once.
const measures = new WeakMap<Element, () => void>();
let watcher: ResizeObserver | null = null;
const watch = (el: Element, measure: () => void) => {
  if (typeof ResizeObserver === "undefined") return () => undefined;
  watcher ??= new ResizeObserver((entries) => entries.forEach((e) => measures.get(e.target)?.()));
  measures.set(el, measure);
  watcher.observe(el);
  return () => {
    measures.delete(el);
    watcher?.unobserve(el);
  };
};

/**
 * Text kept to one line and cut with an ellipsis. When it's cut, it scrolls
 * slowly to show the rest and back, but only while a mouse or trackpad pointer
 * is over its book (the nearest list item), never every title at once, and
 * never for Reduce motion (embre, 28 November; 6 December). A title nobody is
 * pointing at runs no animation or timer, so idle covers cost nothing, and a
 * touch never starts one.
 */
export function Marquee({ className = "", title, children }: { className?: string; title?: string; children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(0);
  const [moving, setMoving] = useState(false);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const inner = el.firstElementChild as HTMLElement | null;
      const pad = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(pad.paddingLeft || "0") - parseFloat(pad.paddingRight || "0");
      // offsetWidth: the text's whole laid-out width, cut or not, and unchanged by the slide.
      setOver(inner ? Math.max(0, Math.ceil(inner.offsetWidth - room)) : 0);
    };
    measure();
    return watch(el, measure);
  }, [children]);
  // Listen for the pointer only on titles that are cut; a touch is not a hover.
  useEffect(() => {
    const el = box.current;
    if (!el || over <= 0) return;
    const host: HTMLElement = el.closest("li") ?? el;
    const enter = (e: PointerEvent) => {
      if (e.pointerType === "mouse") setMoving(true);
    };
    const leave = () => setMoving(false);
    host.addEventListener("pointerenter", enter);
    host.addEventListener("pointerleave", leave);
    return () => {
      host.removeEventListener("pointerenter", enter);
      host.removeEventListener("pointerleave", leave);
      setMoving(false);
    };
  }, [over]);
  // About 18 pixels a second, with pauses at each end.
  const style = over > 0 ? ({ "--marquee-shift": `-${over}px`, "--marquee-time": `${Math.round(Math.max(6, over / 18 + 4))}s` } as CSSProperties) : undefined;
  const classes = `${className} marquee${over > 0 ? " is-over" : ""}${over > 0 && moving ? " is-moving" : ""}`.trim();
  return (
    <span ref={box} className={classes} title={title} style={style}>
      <span className="marquee-text">{children}</span>
    </span>
  );
}
