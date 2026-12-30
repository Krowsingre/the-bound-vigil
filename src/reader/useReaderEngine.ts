// Connects the React screen to foliate-js, the page engine. The engine draws
// the book in its own frames; this hook opens the book, applies the reading
// settings, draws highlights, and reports where the reader is and what they
// select.

import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import type { Annotation } from "../api/types";
import { isAndroid, isIOS } from "../api";
import type { Relocation, SearchResult, TocItem, View } from "../vendor/foliate-js/view.js";
import { fitTextToPage, hexToRgb, luminance } from "./darkText";
import { describeStructuredContent, type StructuredContent, type StructuredTarget } from "./structuredContent";
import type { ReaderSource } from "./formats";
import { noteKey } from "../lib/shortcuts";
import { DEFAULT_SETTINGS, highlightHex, readerCss, type PageColors, type ReaderSettings } from "./settings";
import { swapText, turnAcross } from "./translation";

/** Phones and tablets, which select a word by pressing and holding it. */
/** How long a finger may stay down for it to count as a tap. */
const TAP_HOLD_MS = 350;
/** Longest wait between the taps of a triple tap, and how far apart they may land. */
const TAP_GAP_MS = 400;
const TAP_SLOP_PX = 30;
const touchOnly = typeof window !== "undefined" && (isIOS || isAndroid || window.matchMedia?.("(hover: none)").matches === true);

/** Selects the word at a point in the page, if there's one there. */
export function selectWordAt(doc: Document, x: number, y: number): boolean {
  const caret = (doc as Document & { caretRangeFromPoint?: (x: number, y: number) => Range | null }).caretRangeFromPoint?.(x, y) ?? null;
  const node = caret?.startContainer;
  if (!caret || !node || node.nodeType !== Node.TEXT_NODE) return false;
  const text = node.textContent ?? "";
  const isWord = (c: string | undefined) => !!c && /[\p{L}\p{N}'’-]/u.test(c);
  let start = caret.startOffset;
  let end = caret.startOffset;
  while (start > 0 && isWord(text[start - 1])) start--;
  while (end < text.length && isWord(text[end])) end++;
  // Quotes and dashes at the edges aren't part of the word.
  while (start < end && /['’-]/.test(text[start])) start++;
  while (end > start && /['’-]/.test(text[end - 1])) end--;
  if (start === end) return false;
  const range = doc.createRange();
  range.setStart(node, start);
  range.setEnd(node, end);
  const selection = doc.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
  return true;
}

export interface TextSelection {
  cfi: string;
  text: string;
  /** Where the selection is on screen, in window coordinates. */
  rect: DOMRect;
}

export interface EngineEvents {
  onRelocate?: (relocation: Relocation) => void;
  /** An explicit attempt to turn or scroll beyond the final page. */
  onPastEnd?: () => void;
  onSelect?: (selection: TextSelection | null) => void;
  onAnnotationClick?: (cfi: string, rect: DOMRect) => void;
  /** Key presses inside the book's frames, which the window never sees. */
  onKey?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  /** PDFs and comics: zoomed with Ctrl+wheel or two fingers, to this scale. */
  onZoom?: (zoom: number) => void;
  /** Three quick taps (or clicks) in one spot on the page. */
  onTripleTap?: () => void;
  /** A quick tap (or click) that isn't on a link, with what made it. */
  onTap?: (pointerType: string) => void;
  /** A quick tap (or click) on a picture in a book of flowing text, to look at it closer. */
  onPicture?: (picture: { src: string; alt: string }) => void;
}

/** Which way pages turn: left to right, or right to left (manga, Japanese and Arabic books). */
export type ReadingDirection = "ltr" | "rtl";

export interface ReaderEngine {
  ready: boolean;
  error: string | null;
  relocation: Relocation | null;
  structuredTargets: StructuredTarget[];
  toc: TocItem[];
  /** Where each section (file) of the book starts, as a fraction of the whole. */
  sectionStarts: number[];
  sectionOf: (href: string) => number | null;
  goTo: (target: string) => Promise<void>;
  goToFraction: (fraction: number) => Promise<void>;
  /** One page back or on, in reading order (Page Up and Page Down). */
  prev: () => Promise<void>;
  next: () => Promise<void>;
  /** One page to the left or right on screen (arrow keys, the arrow buttons): on or back by the reading direction. */
  left: () => Promise<void>;
  right: () => Promise<void>;
  /** The way pages turn now, and the way the book itself says. */
  direction: ReadingDirection;
  ownDirection: ReadingDirection;
  search: (query: string) => AsyncGenerator<SearchResult> | null;
  clearSearch: () => void;
  deselect: () => void;
  /** The engine itself, for reading aloud. Null until a book is open. */
  getView: () => View | null;
  /** PDFs, comics and other books of fixed pages, which zoom rather than reflow. */
  fixed: boolean;
  /** Fixed pages: the scale they're shown at now, 1 being their own size. */
  scale: number;
  /** Fixed pages: scrolls a little up or down (arrow keys). */
  scrollStep: (direction: 1 | -1) => void;
  scrollByPixels: (distance: number) => void;
  /** Whole-book Translate: puts the shown translation (or the book's own text) on the pages laid out now. */
  retranslate: () => void;
}

const drawable = (a: Annotation) => a.kind !== "bookmark" && !!a.locator.cfi;

/** Rectangle of a range inside a book frame, moved into window coordinates. */
function windowRect(doc: Document, range: Range): DOMRect {
  const r = range.getBoundingClientRect();
  const frame = (doc.defaultView?.frameElement as HTMLElement | null)?.getBoundingClientRect();
  return new DOMRect(r.left + (frame?.left ?? 0), r.top + (frame?.top ?? 0), r.width, r.height);
}

const isDarkPage = (colors: PageColors) => luminance(hexToRgb(colors.background)) < 0.2;

/** A book's own size in pixels for an absolute font size ("12pt", "18px"), or null. */
export function absoluteSize(value: string): number | null {
  const m = /^\s*(\d*\.?\d+)\s*(px|pt)\s*$/i.exec(value);
  if (!m) return null;
  const n = Number(m[1]);
  return m[2].toLowerCase() === "pt" ? (n * 4) / 3 : n;
}

/**
 * Lets the reader's own choices win over what the book fixed in place, in
 * this open copy only (the book file is never changed): the size follows the
 * reader's (a book's 18px heading stays larger than its text, in proportion),
 * and the book can't lock its line spacing or font with "!important".
 */
export function applyReaderOverrides(doc: Document) {
  const apply = (style: CSSStyleDeclaration) => {
    const size = style.getPropertyValue("font-size").trim().toLowerCase();
    if (size === "medium") {
      style.setProperty("font-size", "var(--tbv-reading-size)", style.getPropertyPriority("font-size"));
    } else {
      const px = absoluteSize(size);
      if (px !== null) style.setProperty("font-size", `calc(var(--tbv-reading-size) * ${+(px / 16).toFixed(4)})`, "");
    }
    for (const name of ["line-height", "font-family", "font-size"]) {
      if (style.getPropertyPriority(name)) style.setProperty(name, style.getPropertyValue(name), "");
    }
  };
  const visit = (rules: CSSRuleList) => {
    for (const rule of Array.from(rules)) {
      if ("style" in rule) apply((rule as CSSStyleRule).style);
      if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
      if ("styleSheet" in rule) read((rule as CSSImportRule).styleSheet);
    }
  };
  const read = (sheet: CSSStyleSheet | null) => {
    try {
      if (sheet) visit(sheet.cssRules);
    } catch {
      // A cross-origin sheet can be applied by the browser but cannot be edited.
    }
  };
  for (const sheet of Array.from(doc.styleSheets)) {
    // TBV's own sheet stays as it is.
    if ((sheet.ownerNode as Element | null)?.id?.startsWith("tbv-reader-style")) continue;
    read(sheet);
  }
  for (const element of doc.querySelectorAll<HTMLElement>("[style]")) apply(element.style);
  keepPicturesInShape(doc);
}

/**
 * Covers made as a picture inside an SVG (as Calibre makes them) often say
 * to stretch the picture to fill the page; the reader shows it whole and in
 * its own shape instead.
 */
export function keepPicturesInShape(doc: Document) {
  for (const svg of Array.from(doc.querySelectorAll("svg"))) {
    if (!svg.querySelector("image")) continue;
    if ((svg.getAttribute("preserveAspectRatio") ?? "").trim().toLowerCase().startsWith("none")) {
      svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
    }
    for (const image of Array.from(svg.querySelectorAll("image"))) {
      if ((image.getAttribute("preserveAspectRatio") ?? "").trim().toLowerCase().startsWith("none")) {
        image.setAttribute("preserveAspectRatio", "xMidYMid meet");
      }
    }
  }
}

/** The picture under a tap in a book's page: an <img>, or an SVG <image> (as covers often are). */
function pictureAt(target: Element | null, doc: Document): { src: string; alt: string } | null {
  const img = target?.closest?.("img") as HTMLImageElement | null;
  if (img?.currentSrc || img?.src) return { src: img.currentSrc || img.src, alt: img.alt ?? "" };
  const svg = target?.closest?.("svg");
  const image = (target?.localName === "image" ? target : svg?.querySelector("image")) as SVGImageElement | null;
  const href = image?.href?.baseVal || image?.getAttribute("xlink:href") || image?.getAttribute("href");
  if (!href) return null;
  try {
    return { src: new URL(href, doc.baseURI).href, alt: svg?.getAttribute("aria-label") ?? "" };
  } catch {
    return null;
  }
}

/** Styles inside the pages, and page layout around them. */
async function applyLayout(view: View, settings: ReaderSettings, colors: PageColors) {
  // Scrolling shows chapters one after another on a single long page, which
  // is a different renderer from turning pages: swapped here, at the same place.
  await view.setFlow(view.isFixedLayout ? (settings.pageFlow === "paginated" ? "paginated" : "scrolled") : settings.flow);
  const r = view.renderer;
  if (view.isFixedLayout) {
    // Pages keep their own look; only their size and arrangement change.
    const set = (name: string, value: string) => r.getAttribute(name) !== value && r.setAttribute(name, value);
    // A strip: one page under another with nothing between (webtoons).
    if (r.hasAttribute("strip") !== (settings.pageFlow === "strip")) r.toggleAttribute("strip", settings.pageFlow === "strip");
    set("cover", settings.pageCover);
    set("zoom", String(settings.pageZoom));
    set("spread", settings.pageSpread === "one" ? "none" : settings.pageSpread === "two" ? "both" : "auto");
    for (const { doc } of r.getContents?.() ?? []) fitTextToPage(doc, colors, isDarkPage(colors));
    return;
  }
  // Read when the pages are laid out, which setting their width does next.
  r.setAttribute("max-column-count", settings.textSpread === "auto" ? "2" : "1");
  r.setAttribute("max-inline-size", `${settings.width}px`);
  r.setAttribute("gap", "6%");
  r.setAttribute("margin", "32px");
  // Fixed-layout books (comics, pre-paginated EPUBs) keep their own styles.
  r.setStyles?.(readerCss(settings, colors));
  for (const { doc } of r.getContents?.() ?? []) fitTextToPage(doc, colors, isDarkPage(colors));
}

export function useReaderEngine({
  host,
  file,
  startCfi,
  settings,
  colors,
  annotations,
  events,
  direction = null,
  translated,
  across,
}: {
  /** Whether the translation shown reads across the page (turnAcross). */
  across?: () => boolean;
  /** Whole-book Translate: a section's translated blocks while a translation is shown, else null. */
  translated?: (index: number) => string[] | null;
  /** The reader's own choice of direction for this book; null keeps the book's. */
  direction?: ReadingDirection | null;
  host: RefObject<HTMLDivElement | null>;
  file: ReaderSource | null;
  startCfi: string | null;
  settings: ReaderSettings;
  colors: PageColors;
  annotations: Annotation[];
  events: EngineEvents;
}): ReaderEngine {
  const viewRef = useRef<View | null>(null);
  const [ready, setReady] = useState(false);
  const [structuredTargets, setStructuredTargets] = useState<StructuredTarget[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [relocation, setRelocation] = useState<Relocation | null>(null);
  const [toc, setToc] = useState<TocItem[]>([]);
  const [sectionStarts, setSectionStarts] = useState<number[]>([]);
  const [fixed, setFixed] = useState(false);
  const [scale, setScale] = useState(1);
  const [ownDirection, setOwnDirection] = useState<ReadingDirection>("ltr");
  const directionRef = useRef(direction);
  directionRef.current = direction;

  // Latest values, read from inside the engine's event handlers.
  const eventsRef = useRef(events);
  eventsRef.current = events;
  const annotationsRef = useRef(annotations);
  annotationsRef.current = annotations;
  const startRef = useRef(startCfi);
  startRef.current = startCfi;
  const styleRef = useRef({ settings, colors });
  styleRef.current = { settings, colors };
  const translatedRef = useRef(translated);
  translatedRef.current = translated;
  const acrossRef = useRef(across);
  acrossRef.current = across;

  useEffect(() => {
    const container = host.current;
    if (!file || !container) return;
    let cancelled = false;
    let view: View | null = null;
    setReady(false);
    setStructuredTargets([]);
    setError(null);

    void (async () => {
      try {
        await import("../vendor/foliate-js/view.js");
        if (cancelled) return;
        view = document.createElement("foliate-view") as View;
        view.className = "reader-view";
        container.append(view);
        // The room around the pages (between a comic's pages, say) isn't inside
        // any page, so a tap there never reaches the pages' own listeners. On a
        // touch screen it still counts as a tap on the page, so a double tap
        // anywhere goes in or out of focus. Taps inside a page don't come here.
        let roomDown: { at: number; x: number; y: number } | null = null;
        view.addEventListener("pointerdown", (p) => {
          roomDown = p.pointerType === "touch" ? { at: p.timeStamp, x: p.clientX, y: p.clientY } : null;
        });
        view.addEventListener("pointerup", (p) => {
          const d = roomDown;
          roomDown = null;
          if (!d || p.pointerType !== "touch") return;
          if (p.timeStamp - d.at >= TAP_HOLD_MS || Math.hypot(p.clientX - d.x, p.clientY - d.y) > TAP_SLOP_PX) return;
          eventsRef.current.onTap?.(p.pointerType);
        });
        if (directionRef.current) view.directionOverride = directionRef.current;
        await view.open(file);
        setOwnDirection(view.ownDirection ?? "ltr");
        if (cancelled) return;
        viewRef.current = view;
        const v = view;
        const supportsStructuredContent = file instanceof File && /\.(epub|kepub|mobi|azw3)$/i.test(file.name);
        const snapshots = new WeakMap<Element, StructuredContent | null>();
        let inspectFrame = 0;
        const inspect = () => {
          if (!supportsStructuredContent) return;
          cancelAnimationFrame(inspectFrame);
          inspectFrame = requestAnimationFrame(() => {
            if (cancelled || v.isFixedLayout || !host.current) return;
            const area = host.current.getBoundingClientRect();
            const visible: StructuredTarget[] = [];
            for (const { doc, index } of v.renderer.getContents()) {
              const frame = doc.defaultView?.frameElement?.getBoundingClientRect();
              if (!frame) continue;
              const elements = doc.querySelectorAll("table, pre, figure");
              for (let i = 0; i < Math.min(elements.length, 200); i++) {
                const element = elements[i];
                if (element.parentElement?.closest("table, pre, figure")) continue;
                const intersects = Array.from(element.getClientRects()).some((rect) =>
                  rect.width > 0 && rect.height > 0 &&
                  rect.left + frame.left < Math.min(area.right, frame.right) &&
                  rect.right + frame.left > Math.max(area.left, frame.left) &&
                  rect.top + frame.top < Math.min(area.bottom, frame.bottom) &&
                  rect.bottom + frame.top > Math.max(area.top, frame.top));
                if (!intersects) continue;
                if (!snapshots.has(element)) {
                  const snapshot = describeStructuredContent(element);
                  if (snapshot || element.localName !== "figure") snapshots.set(element, snapshot);
                }
                const content = snapshots.get(element);
                if (content) visible.push({ id: `${index}:${i}`, content });
                if (visible.length >= 8) break;
              }
              if (visible.length >= 8) break;
            }
            setStructuredTargets((before) => before.length === visible.length &&
              before.every((item, i) => item.id === visible[i].id && item.content === visible[i].content) ? before : visible);
          });
        };

        v.addEventListener("past-end", () => {
          if (!cancelled && viewRef.current === v) eventsRef.current.onPastEnd?.();
        });
        let lastAt = "";
        v.addEventListener("relocate", (e) => {
          const detail = (e as CustomEvent<Relocation>).detail;
          // A page can report before it has been laid out, with no position yet.
          if (!Number.isFinite(detail.fraction)) return;
          // PDFs and comics have real pages, so their page numbers are those
          // pages rather than the engine's measure of text length.
          if (v.isFixedLayout) {
            const { current, total } = detail.section;
            detail.location = { current, next: current, total };
            detail.fraction = total ? (current + 1) / total : 0;
          }
          // The page can say where it is again without having moved (bars
          // showing or hiding, a layout pass): nothing is redrawn or saved then.
          const at = `${detail.cfi ?? ""}|${detail.fraction}|${detail.location?.current ?? ""}|${detail.location?.next ?? ""}|${detail.location?.total ?? ""}|${detail.section?.current ?? ""}`;
          if (at === lastAt) return;
          lastAt = at;
          setRelocation(detail);
          inspect();
          eventsRef.current.onRelocate?.(detail);
        });

        v.addEventListener("load", (e) => {
          const { doc, index } = (e as CustomEvent<{ doc: Document; index: number }>).detail;
          // A page made anew reports its place afresh, even an unchanged one.
          lastAt = "";
          // iOS zooms in on a double tap (above all on a picture), which takes the
          // second tap before TBV sees it. Double taps go in and out of focus,
          // so that zoom is off; pinching still zooms.
          doc.documentElement.style.touchAction = "manipulation";
          if (!v.isFixedLayout) {
            applyReaderOverrides(doc);
            const blocks = translatedRef.current?.(index);
            if (blocks) swapText(doc, blocks);
            // Before the page is laid out, so it's laid out across.
            turnAcross(doc, !!blocks && !!acrossRef.current?.());
          }
          if (supportsStructuredContent) doc.addEventListener("load", inspect, true);
          inspect();
          // After the book's own styles have applied, so their colours are what's read.
          requestAnimationFrame(() => {
            const { colors } = styleRef.current;
            fitTextToPage(doc, colors, isDarkPage(colors));
          });
          const check = () => {
            const selection = doc.getSelection();
            const text = selection?.toString().trim() ?? "";
            if (!selection || selection.isCollapsed || !selection.rangeCount || !text) return;
            const range = selection.getRangeAt(0);
            eventsRef.current.onSelect?.({ cfi: v.getCFI(index, range), text, rect: windowRect(doc, range) });
          };
          let down: { at: number; x: number; y: number } | null = null;
          doc.addEventListener("pointerdown", (p) => {
            down = { at: p.timeStamp, x: p.clientX, y: p.clientY };
            eventsRef.current.onSelect?.(null);
            // The page is in a frame of its own, so a tap on it never reaches the
            // reader's menus. Passed on, it closes whichever is open.
            document.dispatchEvent(new Event("pointerdown"));
          });
          // Three quick taps in one spot (auto-scroll on and off). The browser's own
          // triple tap selects a paragraph, so that selection is let go.
          const taps: { at: number; x: number; y: number }[] = [];
          doc.addEventListener("pointerup", (p) => {
            const tap = { at: p.timeStamp, x: p.clientX, y: p.clientY };
            // A quick tap, not a press, a drag or a swipe, and not on a link.
            const quick = down && tap.at - down.at < TAP_HOLD_MS && Math.hypot(tap.x - down.x, tap.y - down.y) <= TAP_SLOP_PX;
            down = null;
            const target = p.target as Element | null;
            // A picture in flowing text opens to be looked at closer, without
            // the tap also going in or out of focus mode.
            const picture = quick && !v.isFixedLayout && !target?.closest?.("a[href]") ? pictureAt(target, doc) : null;
            if (picture) eventsRef.current.onPicture?.(picture);
            else if (quick && !target?.closest?.("a[href]")) eventsRef.current.onTap?.(p.pointerType);
            const last = taps[taps.length - 1];
            if (last && (tap.at - last.at > TAP_GAP_MS || Math.hypot(tap.x - last.x, tap.y - last.y) > TAP_SLOP_PX)) taps.length = 0;
            taps.push(tap);
            if (taps.length < 3) return;
            taps.length = 0;
            doc.getSelection()?.removeAllRanges();
            eventsRef.current.onSelect?.(null);
            eventsRef.current.onTripleTap?.();
          });
          doc.addEventListener("pointerup", () => setTimeout(check, 0));
          // Right-click (computers): the word under the pointer is selected, and its
          // menu (highlight, note, Define, Search, Translate) shows in place of the
          // system's. Phones press and hold instead, which selects the word already.
          if (!touchOnly) {
            doc.addEventListener("contextmenu", (e) => {
              const selection = doc.getSelection();
              if (!selection) return;
              const inside = selection.rangeCount > 0 && !selection.isCollapsed &&
                [...selection.getRangeAt(0).getClientRects()].some((r) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom);
              if (!inside && !selectWordAt(doc, e.clientX, e.clientY)) return;
              e.preventDefault();
              check();
            });
          }
          doc.addEventListener("keyup", (k) => k.shiftKey && check());
          doc.addEventListener("keydown", (k) => {
            noteKey(k);
            eventsRef.current.onKey?.(k);
          });
          doc.addEventListener("keyup", (k) => eventsRef.current.onKeyUp?.(k));
        });

        v.addEventListener("create-overlay", (e) => {
          const { index } = (e as CustomEvent<{ index: number }>).detail;
          for (const a of annotationsRef.current.filter(drawable)) {
            if (v.resolveNavigation(a.locator.cfi!)?.index === index) {
              void v.addAnnotation({ value: a.locator.cfi!, color: a.color });
            }
          }
        });

        v.addEventListener("draw-annotation", async (e) => {
          const { draw, annotation } = (e as CustomEvent<{
            draw: (f: unknown, o: unknown) => void;
            annotation: { color?: string };
          }>).detail;
          const { Overlayer } = await import("../vendor/foliate-js/overlayer.js");
          draw(Overlayer.highlight, { color: highlightHex(annotation.color as Annotation["color"]) });
        });

        v.addEventListener("show-annotation", (e) => {
          const { value, index, range } = (e as CustomEvent<{ value: string; index: number; range: Range }>).detail;
          const doc = v.renderer.getContents().find((c) => c.index === index)?.doc;
          if (doc) eventsRef.current.onAnnotationClick?.(value, windowRect(doc, range));
        });

        if (v.isFixedLayout) {
          v.renderer.addEventListener("scale", (e) => setScale((e as CustomEvent<{ scale: number }>).detail.scale));
          v.renderer.addEventListener("zoom-change", (e) => eventsRef.current.onZoom?.((e as CustomEvent<{ zoom: number }>).detail.zoom));
        }
        setFixed(v.isFixedLayout);

        v.addEventListener("external-link", (e) => {
          // Links to websites open in the browser, never inside the reader.
          e.preventDefault();
          const { href_ } = (e as CustomEvent<{ href_: string }>).detail;
          void import("../api").then(({ openExternal }) => openExternal(href_));
        });

        // Comics list their picture files as contents; show page numbers instead.
        const pictureName = /\.(jpe?g|png|gif|webp|avif|bmp)$/i;
        setToc((v.book.toc ?? []).map((item, i) => (pictureName.test(item.label) ? { ...item, label: `Page ${i + 1}` } : item)));
        setSectionStarts(v.getSectionFractions());
        await applyLayout(v, styleRef.current.settings, styleRef.current.colors);
        if (cancelled) return;
        await v.init({ lastLocation: startRef.current, showTextStart: true });
        if (!cancelled) setReady(true);
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : String(e));
      }
    })();

    return () => {
      cancelled = true;
      viewRef.current = null;
      // The engine's close leaves the book itself open: PDF.js workers and
      // laid-out chapters are let go here.
      const book = view?.book;
      // A book that never finished opening mustn't take the page down with it.
      try {
        view?.close();
      } catch {
        // Nothing was shown, so nothing is left to let go.
      }
      view?.remove();
      Promise.resolve(book?.destroy?.()).catch(() => {});
    };
  }, [file, host]);

  // The direction chosen for this book changed while it's open.
  useEffect(() => {
    const view = viewRef.current;
    if (ready && view) view.setDirection(direction ?? ownDirection);
  }, [ready, direction, ownDirection]);

  // Reading settings changed while the book is open. The read aloud voice
  // and speed don't change the page, so they don't lay it out again.
  const { font, size, lineHeight, width, flow, textSpread, theme, justify, pageZoom, pageSpread, pageFlow, pageCover } = settings;
  const look = useMemo(
    () => ({ ...DEFAULT_SETTINGS, font, size, lineHeight, width, flow, textSpread, theme, justify, pageZoom, pageSpread, pageFlow, pageCover }),
    [font, size, lineHeight, width, flow, textSpread, theme, justify, pageZoom, pageSpread, pageFlow, pageCover],
  );
  useEffect(() => {
    const view = viewRef.current;
    if (ready && view) void applyLayout(view, look, colors);
  }, [ready, look, colors]);

  // Redraw highlights when they change (added, recoloured or deleted).
  const drawn = useRef(new Map<string, string>());
  useEffect(() => {
    const view = viewRef.current;
    if (!ready || !view) return;
    const want = new Map(annotations.filter(drawable).map((a) => [a.locator.cfi!, a.color ?? "rose"]));
    for (const [cfi] of drawn.current) if (!want.has(cfi)) void view.deleteAnnotation({ value: cfi });
    for (const [cfi, color] of want) {
      if (drawn.current.get(cfi) !== color) void view.addAnnotation({ value: cfi, color });
    }
    drawn.current = want;
  }, [ready, annotations]);

  const sectionOf = useCallback((href: string) => {
    try {
      return viewRef.current?.book.resolveHref(href)?.index ?? null;
    } catch {
      return null;
    }
  }, []);

  return {
    ready,
    error,
    relocation,
    structuredTargets,
    toc,
    sectionStarts,
    sectionOf,
    goTo: useCallback(async (target: string) => {
      await viewRef.current?.goTo(target);
    }, []),
    goToFraction: useCallback(async (fraction: number) => {
      await viewRef.current?.goToFraction(fraction);
    }, []),
    prev: useCallback(async () => {
      await viewRef.current?.prev();
    }, []),
    next: useCallback(async () => {
      await viewRef.current?.next();
    }, []),
    left: useCallback(async () => {
      await viewRef.current?.goLeft();
    }, []),
    right: useCallback(async () => {
      await viewRef.current?.goRight();
    }, []),
    direction: direction ?? ownDirection,
    ownDirection,
    search: useCallback((query: string) => {
      const view = viewRef.current;
      if (!view) return null;
      // Matches get a quiet slate outline rather than foliate's default red.
      return (async function* () {
        const { Overlayer } = await import("../vendor/foliate-js/overlayer.js");
        for await (const result of view.search({ query, draw: Overlayer.outline, drawOptions: { color: "#5f84ad", width: 2 } })) {
          // PDF and comic matches are grouped by page, which is what readers look for there.
          if (view.isFixedLayout && typeof result === "object" && "subitems" in result && result.subitems[0]) {
            const index = view.resolveNavigation(result.subitems[0].cfi)?.index;
            if (index != null) {
              const page = `Page ${index + 1}`;
              yield { ...result, label: result.label && result.label !== page ? `${page} · ${result.label}` : page };
              continue;
            }
          }
          yield result;
        }
      })();
    }, []),
    clearSearch: useCallback(() => viewRef.current?.clearSearch(), []),
    deselect: useCallback(() => viewRef.current?.deselect(), []),
    getView: useCallback(() => viewRef.current, []),
    fixed,
    scale,
    scrollByPixels: useCallback((distance: number) => viewRef.current?.renderer.scrollByPixels?.(distance), []),
    retranslate: useCallback(() => {
      const view = viewRef.current;
      if (!view || view.isFixedLayout) return;
      let changed = false;
      let turned = false;
      for (const { doc, index } of view.renderer.getContents?.() ?? []) {
        const blocks = translatedRef.current?.(index) ?? null;
        if (swapText(doc, blocks)) changed = true;
        if (turnAcross(doc, !!blocks && !!acrossRef.current?.())) turned = true;
      }
      // Laid out again for the new text's length, or the other way round.
      if (turned) view.renderer.refreshDirection?.();
      if (changed || turned) view.renderer.setStyles?.(readerCss(styleRef.current.settings, styleRef.current.colors));
    }, []),
    scrollStep: useCallback((direction: 1 | -1) => {
      viewRef.current?.renderer.scrollStep?.(direction);
    }, []),
  };
}
