// This file evaluates to a function. Only a desktop right workspace page calls
// it. Never change a site's direction, layout tree, or scrolling element.
(enabled) => {
  const key = "__tbvLeftScrollbar";
  if (!enabled) {
    window[key]?.();
    return;
  }
  if (window[key] || !document.scrollingElement || !document.body
      || !CSS.supports("scrollbar-width", "none")) return;

  const scroller = document.scrollingElement;
  const sheet = new CSSStyleSheet();
  try {
    sheet.replaceSync(":root:root { scrollbar-width: none !important; }");
  } catch {
    return; // Preserve the real scrollbar if this webview cannot relocate it.
  }
  const host = document.createElement("tbv-edge-scroll");
  host.style.cssText = "all:initial!important;position:fixed!important;left:0!important;top:0!important;bottom:0!important;width:13px!important;z-index:2147483647!important;";
  const shadow = host.attachShadow({ mode: "open" });
  const rail = document.createElement("div");
  rail.style.cssText = "width:100%;height:100%;overflow:hidden scroll;direction:rtl;overscroll-behavior:contain;color-scheme:light dark;";
  rail.tabIndex = 0;
  rail.setAttribute("aria-label", "Scroll page");
  const spacer = document.createElement("div");
  spacer.style.width = "1px";
  rail.append(spacer);
  const railStyle = new CSSStyleSheet();
  railStyle.replaceSync(`
    div::-webkit-scrollbar { width: 12px; }
    div::-webkit-scrollbar-track { background: Canvas; }
    div::-webkit-scrollbar-thumb { background: GrayText; border: 2px solid Canvas; border-radius: 6px; }
  `);
  shadow.adoptedStyleSheets = [railStyle];
  shadow.append(rail);

  let shown = false;
  let mirroredTop = 0;
  const sync = () => {
    const { scrollHeight, clientHeight, scrollTop, scrollWidth, clientWidth } = scroller;
    // Sites with fixed/flex inner scrollers keep those untouched. A page
    // intentionally hiding or clipping viewport overflow keeps it hidden.
    const htmlOverflow = getComputedStyle(document.documentElement).overflowY;
    const overflow = htmlOverflow === "visible" ? getComputedStyle(document.body).overflowY : htmlOverflow;
    const display = scrollHeight > clientHeight + 1 && scrollWidth <= clientWidth + 1
      && overflow !== "hidden" && overflow !== "clip";
    if (shown !== display) {
      shown = display;
      if (display) {
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
        if (getComputedStyle(document.documentElement).scrollbarWidth !== "none") {
          document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
          shown = false;
          return;
        }
        document.documentElement.append(host);
      } else {
        host.remove();
        document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
      }
    }
    if (!shown) return;
    spacer.style.height = `${rail.clientHeight + scrollHeight - clientHeight}px`;
    rail.scrollTop = scrollTop;
    mirroredTop = rail.scrollTop;
  };

  rail.addEventListener("scroll", () => {
    if (rail.scrollTop !== mirroredTop) {
      window.scrollTo({ top: rail.scrollTop, behavior: "instant" });
    }
  });
  rail.addEventListener("wheel", (event) => {
    if (event.ctrlKey || event.shiftKey || !event.deltaY) return;
    event.preventDefault();
    const units = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rail.clientHeight : 1;
    window.scrollBy({ top: event.deltaY * units, behavior: "instant" });
  }, { passive: false });
  rail.addEventListener("keydown", (event) => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const page = Math.max(40, rail.clientHeight - 40);
    const step = { ArrowUp: -40, ArrowDown: 40, PageUp: -page, PageDown: page, " ": event.shiftKey ? -page : page }[event.key];
    if (event.key !== "Home" && event.key !== "End" && typeof step !== "number") return;
    event.preventDefault();
    if (event.key === "Home" || event.key === "End") {
      window.scrollTo({ top: event.key === "Home" ? 0 : scroller.scrollHeight, behavior: "instant" });
    } else {
      window.scrollBy({ top: step, behavior: "instant" });
    }
  });
  const resize = new ResizeObserver(sync);
  resize.observe(document.documentElement);
  if (document.documentElement !== document.body) resize.observe(document.body);
  window.addEventListener("scroll", sync, { passive: true });
  window.addEventListener("resize", sync);
  window[key] = () => {
    resize.disconnect();
    window.removeEventListener("scroll", sync);
    window.removeEventListener("resize", sync);
    host.remove();
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter((item) => item !== sheet);
    delete window[key];
  };
  sync();
}
