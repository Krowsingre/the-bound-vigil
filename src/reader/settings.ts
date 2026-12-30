// How the book text looks: font, size, spacing, width, page turns or scrolling,
// and the page colour, plus the voice and speed for reading aloud. Saved on
// this device only.

import gelasio400 from "@fontsource/gelasio/files/gelasio-latin-400-normal.woff2?url";
import gelasio400i from "@fontsource/gelasio/files/gelasio-latin-400-italic.woff2?url";
import lora400 from "@fontsource/lora/files/lora-latin-400-normal.woff2?url";
import lora400i from "@fontsource/lora/files/lora-latin-400-italic.woff2?url";
import lora700 from "@fontsource/lora/files/lora-latin-700-normal.woff2?url";
import lora700i from "@fontsource/lora/files/lora-latin-700-italic.woff2?url";
import loraExt400 from "@fontsource/lora/files/lora-latin-ext-400-normal.woff2?url";
import loraExt400i from "@fontsource/lora/files/lora-latin-ext-400-italic.woff2?url";
import loraExt700 from "@fontsource/lora/files/lora-latin-ext-700-normal.woff2?url";
import loraExt700i from "@fontsource/lora/files/lora-latin-ext-700-italic.woff2?url";
import echolume from "../assets/fonts/echolume-variable.woff2?url";
import echolumeItalic from "../assets/fonts/echolume-italic-variable.woff2?url";
import type { HighlightColor } from "../api/types";
import { RATE_RANGE } from "./readAloud";

export type ReadingFont = "lora" | "georgia" | "sans" | "echolume" | "publisher";
export type ReadingFlow = "paginated" | "scrolled";
export type ReadingTheme = "auto" | "light" | "paper" | "dark" | "vesper";
/** PDFs and comics: fit to the screen, or a set size (1 = the page's own size). */
export type PageZoom = "fit-page" | "fit-width" | number;
/** PDFs and comics: one page at a time, two side by side, or two when the window is wide. */
export type PageSpread = "one" | "two" | "auto";
/** PDFs and comics: turn pages, scroll with room between them, or one unbroken strip (webtoons). */
export type PageFlow = ReadingFlow | "strip";
/** PDFs and comics, two pages side by side: the cover on its own, or paired with the next page. */
export type PageCover = "alone" | "paired";
/** Books of flowing text: one page at a time, or two side by side when there's room (a phone held sideways, a wide window). */
export type TextSpread = "one" | "auto";

export interface ReaderSettings {
  font: ReadingFont;
  /** Text size in CSS pixels. */
  size: number;
  lineHeight: number;
  /** How wide the text may be, in CSS pixels; the column stays in the middle of the window. */
  width: number;
  flow: ReadingFlow;
  keyboardScrollSpeed: number;
  autoScrollSpeed: number;
  /** With `flow` "paginated": two pages side by side when there's room. */
  textSpread: TextSpread;
  theme: ReadingTheme;
  justify: boolean;
  /** Focus mode: the text fades out at the top and bottom edges. */
  edgeFade: boolean;
  /** iPhones and iPads: reading on (scrolling or turning pages) goes into focus mode; a tap leaves it. */
  scrollFocus: boolean;
  /** Computers and sideways iPads: the whole reader (panels, menus, bars) takes the page's colours; the rest of TBV doesn't change. */
  matchReaderTheme: boolean;
  /** The reader's Translate button, for reading a whole book in another language. */
  wholeBookTranslate: boolean;
  /** How much of the page height each fade covers, in percent. */
  fadeStrength: number;
  /** Read aloud: the voice chosen for each language ("en" → voiceURI). */
  voices: Record<string, string>;
  /** Read aloud, reading by scrolling: the page glides at the voice's pace, keeping the words being read in view. */
  followVoice: boolean;
  /** Read aloud speed, 1 being the voice's normal pace. */
  rate: number;
  /** PDFs, comics and other books made of fixed pages. */
  pageZoom: PageZoom;
  pageSpread: PageSpread;
  pageFlow: PageFlow;
  pageCover: PageCover;
}

export const SETTINGS_KEY = "reader.settings";

export const DEFAULT_SETTINGS: ReaderSettings = {
  font: "lora",
  size: 19,
  lineHeight: 1.6,
  width: 680,
  flow: "paginated",
  keyboardScrollSpeed: 420,
  autoScrollSpeed: 10,
  textSpread: "one",
  theme: "auto",
  justify: false,
  edgeFade: true,
  scrollFocus: true,
  matchReaderTheme: false,
  wholeBookTranslate: true,
  fadeStrength: 16,
  followVoice: false,
  voices: {},
  rate: 1,
  pageZoom: "fit-page",
  pageSpread: "one",
  pageFlow: "paginated",
  pageCover: "alone",
};

/** Zoom steps for the + and − buttons, as multiples of the page's own size. */
export const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5] as const;
export const ZOOM_RANGE = { min: ZOOM_STEPS[0], max: ZOOM_STEPS[ZOOM_STEPS.length - 1] } as const;

/** The next zoom step in or out from the scale shown now. */
export function zoomStep(scale: number, direction: 1 | -1): number {
  if (direction > 0) return ZOOM_STEPS.find((z) => z > scale * 1.01) ?? ZOOM_RANGE.max;
  return [...ZOOM_STEPS].reverse().find((z) => z < scale * 0.99) ?? ZOOM_RANGE.min;
}

export function parseZoom(raw: unknown): PageZoom {
  if (raw === "fit-page" || raw === "fit-width") return raw;
  if (typeof raw === "number" && Number.isFinite(raw)) return clamp(Math.round(raw * 100) / 100, ZOOM_RANGE.min, ZOOM_RANGE.max);
  return DEFAULT_SETTINGS.pageZoom;
}

/** The edge fade: from a faint band to a deep one, as a percent of the page height. */
/** The fade's strength in words: "Off" at the bottom of the slider. */
export const fadeShown = (strength: number) => (strength > 0 ? `${strength}%` : "Off");

/** 0 is off: no fade at all (embre, 27 November). */
export const FADE_RANGE = { min: 0, max: 32, step: 1 } as const;

export const SIZE_RANGE = { min: 14, max: 30, step: 1 } as const;
/** Line spacing: a slider from 1 to 2.5, in steps of 0.1, with notches on the whole and half steps. */
export const LINE_HEIGHT_RANGE = { min: 1, max: 2.5, step: 0.1 } as const;
export const LINE_HEIGHT_NOTCHES = [1, 1.5, 2, 2.5] as const;

export const FONTS: { value: ReadingFont; label: string }[] = [
  { value: "lora", label: "Lora" },
  { value: "georgia", label: "Georgia" },
  { value: "sans", label: "Sans serif" },
  { value: "echolume", label: "Echolume" },
  { value: "publisher", label: "Book default" },
];

/** Text width: a slider from narrow to wide, in CSS pixels. */
export const WIDTH_RANGE = { min: 440, max: 1400, step: 20 } as const;
/** The three widths offered before the slider, kept so saved choices carry over. */
const OLD_WIDTHS: Record<string, number> = { narrow: 560, medium: 680, wide: 820 };

export function parseWidth(raw: unknown): number {
  if (typeof raw === "string" && raw in OLD_WIDTHS) return OLD_WIDTHS[raw];
  if (typeof raw === "number" && Number.isFinite(raw)) return clamp(Math.round(raw / WIDTH_RANGE.step) * WIDTH_RANGE.step, WIDTH_RANGE.min, WIDTH_RANGE.max);
  return DEFAULT_SETTINGS.width;
}

const oneOf = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T =>
  allowed.includes(value as T) ? (value as T) : fallback;

const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

/** Reads saved settings, falling back to the defaults for anything missing or odd. */
export function parseSettings(json: string | null): ReaderSettings {
  let raw: Partial<Record<keyof ReaderSettings, unknown>> = {};
  try {
    raw = json ? JSON.parse(json) : {};
  } catch {
    raw = {};
  }
  const d = DEFAULT_SETTINGS;
  return {
    font: oneOf(raw.font, ["lora", "georgia", "sans", "echolume", "publisher"], d.font),
    size: typeof raw.size === "number" ? clamp(Math.round(raw.size), SIZE_RANGE.min, SIZE_RANGE.max) : d.size,
    lineHeight: typeof raw.lineHeight === "number" && Number.isFinite(raw.lineHeight)
      ? clamp(Math.round(raw.lineHeight * 10) / 10, LINE_HEIGHT_RANGE.min, LINE_HEIGHT_RANGE.max) : d.lineHeight,
    width: parseWidth(raw.width),
    flow: oneOf(raw.flow, ["paginated", "scrolled"], d.flow),
    keyboardScrollSpeed: typeof raw.keyboardScrollSpeed === "number" && Number.isFinite(raw.keyboardScrollSpeed)
      ? Math.max(120, Math.min(1_200, raw.keyboardScrollSpeed)) : d.keyboardScrollSpeed,
    autoScrollSpeed: typeof raw.autoScrollSpeed === "number" && Number.isFinite(raw.autoScrollSpeed)
      ? clamp(Math.round(raw.autoScrollSpeed), 1, 100) : d.autoScrollSpeed,
    textSpread: oneOf(raw.textSpread, ["one", "auto"], d.textSpread),
    theme: oneOf(raw.theme, ["auto", "light", "paper", "dark", "vesper"], d.theme),
    justify: typeof raw.justify === "boolean" ? raw.justify : d.justify,
    edgeFade: typeof raw.edgeFade === "boolean" ? raw.edgeFade : d.edgeFade,
    scrollFocus: typeof raw.scrollFocus === "boolean" ? raw.scrollFocus : d.scrollFocus,
    matchReaderTheme: typeof raw.matchReaderTheme === "boolean" ? raw.matchReaderTheme : d.matchReaderTheme,
    wholeBookTranslate: typeof raw.wholeBookTranslate === "boolean" ? raw.wholeBookTranslate : d.wholeBookTranslate,
    // The fade's old on/off switch is the slider's bottom now: switched off reads as 0.
    fadeStrength: raw.edgeFade === false ? 0 : typeof raw.fadeStrength === "number" && Number.isFinite(raw.fadeStrength)
      ? clamp(Math.round(raw.fadeStrength), FADE_RANGE.min, FADE_RANGE.max) : d.fadeStrength,
    voices: parseVoices(raw.voices),
    followVoice: raw.followVoice === true,
    rate: typeof raw.rate === "number" && Number.isFinite(raw.rate) ? clamp(Math.round(raw.rate * 100) / 100, RATE_RANGE.min, RATE_RANGE.max) : d.rate,
    pageZoom: parseZoom(raw.pageZoom),
    pageSpread: oneOf(raw.pageSpread, ["one", "two", "auto"], d.pageSpread),
    pageFlow: oneOf(raw.pageFlow, ["paginated", "scrolled", "strip"], d.pageFlow),
    pageCover: oneOf(raw.pageCover, ["alone", "paired"], d.pageCover),
  };
}

function parseVoices(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
  return Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "string" && v));
}

export interface PageColors {
  background: string;
  text: string;
  muted: string;
  link: string;
}

/** Page colours, from the approved palette. Paper is a warmer light page. */
export const PAGE_COLORS: Record<Exclude<ReadingTheme, "auto">, PageColors> = {
  light: { background: "#faf9f6", text: "#1a1c1e", muted: "#5e6368", link: "#2f3a44" },
  paper: { background: "#f1ebdf", text: "#2a2621", muted: "#6b6358", link: "#4a3f33" },
  dark: { background: "#1a1c1e", text: "#d9d5ce", muted: "#9a9ea3", link: "#8fa3b5" },
  vesper: { background: "#141310", text: "#E2DDD3", muted: "#A59E92", link: "#BBAA8C" },
};

/** Pages that are dark, which want dark scroll bars and form controls around them. */
export const isDarkPage = (colors: PageColors) => colors.background === PAGE_COLORS.dark.background || colors.background === PAGE_COLORS.vesper.background;

/**
 * "Match reader theme": the app's colour names, remade from the page's colours,
 * so the reader's panels, menus, bars, scroll bars and listening dock all take
 * the page colour. Set on the window only while the reader is open.
 */
export function matchedReaderColors(colors: PageColors): Record<string, string> {
  const mix = (share: number) => `color-mix(in srgb, ${colors.text} ${share}%, ${colors.background})`;
  // The page colour is the base; everything else keeps the app's own theme
  // (embre, 30 December): the accent (Adaptive's cover colour too) tints the
  // cards, which sit a clearly different shade from the page.
  const dark = isDarkPage(colors);
  const card = dark
    ? `color-mix(in srgb, var(--accent) 7%, color-mix(in srgb, #fff 9%, ${colors.background}))`
    : `color-mix(in srgb, var(--accent) 5%, color-mix(in srgb, #fff 60%, ${colors.background}))`;
  return {
    "--bg": colors.background,
    "--surface": card,
    "--surface-sunk": `color-mix(in srgb, var(--accent) 8%, ${mix(dark ? 12 : 7)})`,
    "--text": colors.text,
    "--text-muted": colors.muted,
    "--border": `color-mix(in srgb, var(--accent) 22%, ${mix(14)})`,
    "--sidebar-bg": colors.background,
    "--sidebar-text": colors.text,
    "--sidebar-muted": colors.muted,
    "--sidebar-hover": mix(8),
    "--sidebar-active": mix(10),
    "color-scheme": isDarkPage(colors) ? "dark" : "light",
  };
}

export function resolveTheme(theme: ReadingTheme, prefersDark: boolean): Exclude<ReadingTheme, "auto"> {
  return theme === "auto" ? (prefersDark ? "dark" : "light") : theme;
}

/** The four highlight colours. The page engine draws them at 30% strength. */
export const HIGHLIGHT_COLORS: { value: HighlightColor; label: string; hex: string }[] = [
  { value: "rose", label: "Rose", hex: "#d26a5c" },
  { value: "amber", label: "Amber", hex: "#d9a03f" },
  { value: "sage", label: "Sage", hex: "#6f9a6a" },
  { value: "slate", label: "Slate", hex: "#5f84ad" },
];

export const highlightHex = (color: HighlightColor | null | undefined) =>
  (HIGHLIGHT_COLORS.find((c) => c.value === color) ?? HIGHLIGHT_COLORS[0]).hex;

const LATIN = "U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD";
const LATIN_EXT =
  "U+0100-02BA,U+02BD-02C5,U+02C7-02CC,U+02CE-02D7,U+02DD-02FF,U+0304,U+0308,U+0329,U+1D00-1DBF,U+1E00-1E9F,U+1EF2-1EFF,U+2020,U+20A0-20AB,U+20AD-20C0,U+2113,U+2C60-2C7F,U+A720-A7FF";

// Book pages load in their own frames, which can't see the app's fonts, so
// the fonts are declared again inside each page with absolute addresses.
function fontFaces(): string {
  const abs = (url: string) => new URL(url, location.href).href;
  const face = (family: string, url: string, weight: number | string, style: string, range?: string) =>
    `@font-face{font-family:"${family}";src:url("${abs(url)}") format("woff2");font-weight:${weight};font-style:${style};font-display:block${range ? `;unicode-range:${range}` : ""}}`;
  return [
    face("TBV Lora", lora400, 400, "normal", LATIN),
    face("TBV Lora", lora400i, 400, "italic", LATIN),
    face("TBV Lora", lora700, 700, "normal", LATIN),
    face("TBV Lora", lora700i, 700, "italic", LATIN),
    face("TBV Lora", loraExt400, 400, "normal", LATIN_EXT),
    face("TBV Lora", loraExt400i, 400, "italic", LATIN_EXT),
    face("TBV Lora", loraExt700, 700, "normal", LATIN_EXT),
    face("TBV Lora", loraExt700i, 700, "italic", LATIN_EXT),
    face("TBV Gelasio", gelasio400, 400, "normal", LATIN),
    face("TBV Gelasio", gelasio400i, 400, "italic", LATIN),
    face("TBV Echolume", echolume, "100 900", "normal"),
    face("TBV Echolume", echolumeItalic, "100 900", "italic"),
  ].join("\n");
}

const FONT_STACKS: Record<Exclude<ReadingFont, "publisher">, string> = {
  lora: `"TBV Lora", Georgia, serif`,
  georgia: `Georgia, "TBV Gelasio", serif`,
  sans: `system-ui, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif`,
  echolume: `"TBV Echolume", system-ui, "Segoe UI", sans-serif`,
};

const HEADINGS = "h1, h2, h3, h4, h5, h6";
const CODE = "pre, code, kbd, samp, tt";

/** The style sheet laid over every page of the book. */
export function readerCss(settings: ReaderSettings, colors: PageColors): string {
  const fontRule =
    settings.font === "publisher"
      ? ""
      : `html, body, body :not(${CODE}, :is(pre, code) *) { font-family: ${FONT_STACKS[settings.font]} !important; }`;
  return `
${fontFaces()}
@namespace epub "http://www.idpf.org/2007/ops";
html {
  color-scheme: ${isDarkPage(colors) ? "dark" : "light"};
  background: ${colors.background} !important;
  color: ${colors.text} !important;
  --tbv-reading-size: ${settings.size}px;
  font-size: var(--tbv-reading-size) !important;
}
body { background: transparent !important; color: inherit !important; }
${fontRule}
body, body :not(${HEADINGS}, :is(${HEADINGS}) *) { line-height: ${settings.lineHeight} !important; }
p, li, blockquote, dd {
  text-align: ${settings.justify ? "justify" : "start"};
  hyphens: ${settings.justify ? "auto" : "manual"};
  -webkit-hyphens: ${settings.justify ? "auto" : "manual"};
  widows: 2;
  orphans: 2;
}
h1, h2, h3, h4, h5, h6 { color: inherit !important; line-height: 1.25; }
a:link, a:visited { color: ${colors.link} !important; }
[align="left"] { text-align: left; }
[align="right"] { text-align: right; }
[align="center"] { text-align: center; }
[align="justify"] { text-align: justify; }
pre { white-space: pre-wrap !important; }
img, svg { max-width: 100%; height: auto; }
::selection { background: rgb(143 163 181 / 0.4); }
aside[epub|type~="endnote"], aside[epub|type~="footnote"],
aside[epub|type~="note"], aside[epub|type~="rearnote"] { display: none; }
`;
}
