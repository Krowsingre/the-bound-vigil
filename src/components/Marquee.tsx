import { useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

// One watcher for every scrolling title on the page, rather than one each:
// the Archive can show hundreds of covers at once.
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
 * Text kept to one line and cut with an ellipsis; when it's cut, it scrolls
 * slowly to show the rest and back, on a loop, unless Reduce motion is on
 * (embre, 28 November for Preferences; 6 December for titles under covers).
 */
export function Marquee({ className = "", title, children }: { className?: string; title?: string; children: ReactNode }) {
  const box = useRef<HTMLSpanElement>(null);
  const [over, setOver] = useState(0);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const measure = () => {
      const inner = el.firstElementChild as HTMLElement | null;
      const pad = getComputedStyle(el);
      const room = el.clientWidth - parseFloat(pad.paddingLeft || "0") - parseFloat(pad.paddingRight || "0");
      setOver(inner ? Math.max(0, Math.ceil(inner.scrollWidth - room)) : 0);
    };
    measure();
    return watch(el, measure);
  }, [children]);
  // About 18 pixels a second, with pauses at each end.
  const style = over > 0 ? ({ "--marquee-shift": `-${over}px`, "--marquee-time": `${Math.round(Math.max(6, over / 18 + 4))}s` } as CSSProperties) : undefined;
  return (
    <span ref={box} className={`${className} marquee${over > 0 ? " is-over" : ""}`.trim()} title={title} style={style}>
      <span className="marquee-text">{children}</span>
    </span>
  );
}
