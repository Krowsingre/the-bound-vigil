// Whole-book Translate (embre, 28 November): a book read in another language
// inside the same book, swapped at will. The book file is never touched: each
// section's text blocks are translated in reading order and kept in the
// library, and the reader puts them in place of the original's while that
// translation is shown, then puts the original back.

import { api } from "../api";
import type { TranslateEngine } from "../api/types";
import { languageCode } from "../lib/language";

/** The blocks of text a section is made of, translated one for one. */
const BLOCK = "p, h1, h2, h3, h4, h5, h6, li, blockquote, dt, dd, figcaption, td, th, caption, pre";

/** The innermost blocks of a page that hold text, in reading order. */
export function textBlocks(doc: Document): Element[] {
  const body = doc.body ?? doc.documentElement;
  if (!body) return [];
  return [...body.querySelectorAll(BLOCK)].filter((el) => !el.querySelector(BLOCK) && !!el.textContent?.trim());
}

export const blockText = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();

/** The blocks of each page as the book has them, found before any is swapped. */
const pageBlocks = new WeakMap<Document, Element[]>();
/** What a block held before its translation went in. */
const originals = new WeakMap<Element, Node[]>();

/** Puts a translation's blocks in place on a page, or the book's own text back (null). */
export function swapText(doc: Document, blocks: string[] | null | undefined): boolean {
  let list = pageBlocks.get(doc);
  if (!list) {
    list = textBlocks(doc);
    pageBlocks.set(doc, list);
  }
  let changed = false;
  list.forEach((el, i) => {
    const text = blocks?.[i];
    if (text != null && text !== "") {
      if (!originals.has(el)) originals.set(el, [...el.childNodes]);
      if (el.textContent !== text) {
        el.textContent = text;
        changed = true;
      }
    } else {
      const own = originals.get(el);
      if (own) {
        el.replaceChildren(...own);
        originals.delete(el);
        changed = true;
      }
    }
  });
  return changed;
}

/** Whether a language reads across the page: everything but Japanese and Chinese,
 *  which books also print in columns down the page. */
export const writesAcross = (into: string) => !/^(ja|zh)\b/i.test(into);

const ACROSS_ID = "tbv-across";
/**
 * A translation out of a book printed in columns down the page (Japanese,
 * Chinese) reads across, left to right, as its own language does (embre,
 * 3 December); the book's own text keeps its columns. Answers whether the
 * page changed, so it's laid out again.
 */
export function turnAcross(doc: Document, on: boolean): boolean {
  const had = doc.getElementById(ACROSS_ID);
  if (on === !!had) return false;
  if (!on) {
    had?.remove();
    return true;
  }
  const style = doc.createElement("style");
  style.id = ACROSS_ID;
  style.textContent =
    "html, body, body * { writing-mode: horizontal-tb !important; -webkit-writing-mode: horizontal-tb !important; -epub-writing-mode: horizontal-tb !important; text-orientation: mixed !important; text-combine-upright: none !important; }";
  (doc.head ?? doc.documentElement).append(style);
  return true;
}

/** Languages a book can be translated into, by code. */
export const INTO_LANGUAGES = [
  "en", "es", "fr", "de", "it", "pt", "nl", "sv", "da", "nb", "fi", "pl", "cs", "uk", "ru", "tr", "el", "ar", "he", "hi", "id", "vi", "th", "ja", "ko", "zh-Hans", "zh-Hant",
];

/** A language's own name in English ("German"), or null when the code isn't one. */
export function languageName(code: string | null | undefined): string | null {
  if (!code) return null;
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    return name && name.toLowerCase() !== code.toLowerCase() ? name : null;
  } catch {
    return null;
  }
}

/** Just the language of a code ("de-AT" → "de"). */
export const baseLanguage = (code: string | null | undefined) => (code ?? "").split(/[-_]/)[0].toLowerCase();

/** Languages books name in their own words, as codes Apple Translate takes. */
const OWN_NAMES: Record<string, string> = {
  "简体中文": "zh-Hans", "简体": "zh-Hans", "中文（简体）": "zh-Hans", "中文(简体)": "zh-Hans", "汉语": "zh-Hans", "中文": "zh-Hans",
  "繁體中文": "zh-Hant", "繁体中文": "zh-Hant", "繁體": "zh-Hant", "中文（繁體）": "zh-Hant", "中文(繁體)": "zh-Hant",
  "simplified chinese": "zh-Hans", "chinese (simplified)": "zh-Hans", "traditional chinese": "zh-Hant", "chinese (traditional)": "zh-Hant",
  "日本語": "ja", "한국어": "ko", "русский": "ru", "українська": "uk", "ελληνικά": "el", "עברית": "he",
  "العربية": "ar", "हिन्दी": "hi", "ไทย": "th", "tiếng việt": "vi", "bahasa indonesia": "id", "türkçe": "tr",
};

/**
 * The book's language as Apple Translate wants it (embre, 1 December: a
 * book whose language read "简体中文" made Apple answer "Unable to
 * Translate"). Codes, English names and languages' own names all become a
 * code; Chinese keeps its script (zh-Hans or zh-Hant). Empty when it can't
 * be told, and Apple then works the language out from the text.
 */
export function appleLanguage(raw: string | null | undefined): string {
  const text = (raw ?? "").trim();
  if (!text) return "";
  const own = OWN_NAMES[text.toLowerCase()];
  if (own) return own;
  const parts = text.toLowerCase().split(/[-_]/);
  const code = /^[a-z]{2,3}([-_][a-z0-9]{2,8})*$/i.test(text) ? languageCode(parts[0]) : languageCode(text);
  if (!code || !/^[a-z]{2,3}$/.test(code) || !languageName(code)) return "";
  if (code === "zh") return parts.some((p) => ["hant", "tw", "hk", "mo"].includes(p)) || /tradition/i.test(text) ? "zh-Hant" : "zh-Hans";
  return code;
}

/** The language picked first for Into: this device's own, unless the book is in it. */
export function firstInto(bookLang: string | null): string {
  const own = typeof navigator === "undefined" ? "en" : baseLanguage(navigator.language) || "en";
  const pick = INTO_LANGUAGES.includes(own) ? own : "en";
  if (pick !== baseLanguage(bookLang)) return pick;
  return pick === "en" ? "es" : "en";
}

/** Splits texts into batches the translator takes at once. */
export function batches(texts: string[], engine: TranslateEngine): string[][] {
  const most = engine === "ai" ? 6000 : 20000;
  const count = engine === "ai" ? 80 : 50;
  const out: string[][] = [];
  let now: string[] = [];
  let size = 0;
  for (const text of texts) {
    if (now.length && (size + text.length > most || now.length >= count)) {
      out.push(now);
      now = [];
      size = 0;
    }
    now.push(text);
    size += text.length;
  }
  if (now.length) out.push(now);
  return out;
}

/** Longest piece of text sent to Apple Translate at once, in characters. */
export const APPLE_PIECE = 200;

/**
 * Cuts a long block into pieces at sentence ends (then at commas, then
 * anywhere), each no longer than `most`. Apple Translate leaves out the end
 * of a very long paragraph (embre, 2 December: a 560-character Chinese
 * paragraph came back missing its last lines), so long blocks go a few
 * sentences at a time and are put back together.
 */
export function splitText(text: string, most = APPLE_PIECE): string[] {
  if (text.length <= most) return [text];
  // Sentence ends, then commas and the like, then between words, then anywhere.
  let parts = cutAfter([text], most, SENTENCE_END);
  parts = cutAfter(parts, most, PAUSE);
  parts = cutAfter(parts, most, SPACE);
  parts = parts.flatMap((part) => {
    const chars = Array.from(part);
    const out: string[] = [];
    for (let at = 0; at < chars.length; at += most) out.push(chars.slice(at, at + most).join(""));
    return out;
  });
  // Small pieces back together, up to the most.
  const out: string[] = [];
  for (const part of parts) {
    if (out.length && out[out.length - 1].length + part.length <= most) out[out.length - 1] += part;
    else out.push(part);
  }
  return out;
}

const SENTENCE_END = new Set([..."。！？!?…."]);
const PAUSE = new Set([..."，、；：,;:"]);
const SPACE = new Set([..." \t\n\u00a0"]);
const CLOSING = new Set([..."」』”’\"')）]"]);

/** Cuts the parts longer than `most` just after each mark in `marks` (and any closing quotes and spaces after it). */
function cutAfter(parts: string[], most: number, marks: Set<string>): string[] {
  return parts.flatMap((part) => {
    if (part.length <= most) return [part];
    const out: string[] = [];
    let start = 0;
    let i = 0;
    while (i < part.length) {
      if (!marks.has(part[i])) {
        i++;
        continue;
      }
      let end = i + 1;
      while (end < part.length && (marks.has(part[end]) || CLOSING.has(part[end]))) end++;
      // A full stop counts only before a space ("3.5" and "e.g." stay whole).
      if (part[i] === "." && end < part.length && !/\s/.test(part[end])) {
        i = end;
        continue;
      }
      while (end < part.length && /\s/.test(part[end])) end++;
      out.push(part.slice(start, end));
      start = i = end;
    }
    if (start < part.length) out.push(part.slice(start));
    return out;
  });
}

/** What goes between a block's translated pieces: nothing in Chinese and Japanese, else a space. */
export const pieceGap = (into: string) => (/^(zh|ja)\b/i.test(into) ? "" : " ");

/** Translates texts with Apple, long ones a few sentences at a time. */
async function appleInPieces(texts: string[], from: string, into: string): Promise<string[]> {
  const pieces = texts.map((text) => splitText(text));
  const flat = pieces.flat();
  const out: string[] = [];
  for (const batch of batches(flat, "apple")) {
    const translated = await api.appleTranslate!(batch, from, into);
    out.push(...batch.map((t, i) => translated[i] ?? t));
  }
  let at = 0;
  return pieces.map((list) => {
    const joined = out.slice(at, at + list.length).map((t) => t.trim()).filter(Boolean).join(pieceGap(into));
    at += list.length;
    return joined;
  });
}

interface Section {
  createDocument?: () => Promise<Document> | Document;
}

/**
 * Translates a book a section at a time, keeping each as it's done, so a
 * paused translation carries on where it stopped. Sections already done are
 * skipped.
 */
export async function translateBook({
  sections,
  bookId,
  engine,
  from,
  into,
  name,
  stopped,
  onSection,
}: {
  sections: Section[];
  bookId: string;
  engine: TranslateEngine;
  /** Codes ("de"); empty when the book doesn't say. */
  from: string;
  into: string;
  name: string;
  stopped: () => boolean;
  onSection: (index: number, blocks: string[], done: number) => void;
}): Promise<void> {
  const done = new Set(await api.translatedSections!(bookId, engine, into));
  const total = sections.length;
  const fromCode = appleLanguage(from);
  const fromName = languageName(fromCode) ?? "the book's language";
  const intoName = languageName(into) ?? into;
  for (let index = 0; index < total; index++) {
    if (stopped()) return;
    if (done.has(index)) continue;
    const doc = await sections[index].createDocument?.();
    const texts = doc ? textBlocks(doc).map(blockText) : [];
    const out: string[] = [];
    // A section once begun is finished and kept, so nothing paid for is lost on Pause.
    if (engine === "apple") out.push(...(await appleInPieces(texts, fromCode, into)));
    else {
      for (const batch of batches(texts, engine)) {
        const translated = await api.aiTranslate!(batch, fromName, intoName);
        out.push(...batch.map((t, i) => translated[i] ?? t));
      }
    }
    await api.saveTranslation!(bookId, engine, into, index, out, total, name);
    done.add(index);
    onSection(index, out, done.size);
  }
}
