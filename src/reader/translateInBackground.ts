// Translate from a book's menu (embre, 3 December): the whole book is
// translated in the background while you do other things, so it opens
// already translated. Opening it before it's done carries on as the reader's
// own Translate does: sections finished here are kept and skipped there, and
// the reader takes over the rest.

import { api } from "../api";
import type { BookPreview, TranslateEngine } from "../api/types";
import type { ShowToast } from "../components/Toast";
import { firstInto, languageName, translateBook } from "./translation";

/** Kept as the reader's Translate keeps them (TranslateBook.tsx). */
export const INTO_KEY = "tbv.translate.into";
export const showKey = (bookId: string) => `tbv.translate.show.${bookId}`;

/** Formats whose text can be translated (pictures and fixed pages can't). */
const TRANSLATABLE = new Set(["epub", "mobi", "azw", "azw3", "kf8", "fb2", "fbz", "txt", "docx", "doc", "html", "htm"]);
export const canTranslate = (book: BookPreview) => TRANSLATABLE.has((book.format ?? "").toLowerCase());

const readLocal = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const writeLocal = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Only remembered for next time.
  }
};

/** Translations under way here, by book: each has its stop switch and its end. */
const running = new Map<string, { stop: boolean; over?: Promise<void> }>();

/** Sent as each section is done here, so a reader open on the book shows it. */
export const SECTION_TRANSLATED = "tbv:section-translated";
export interface SectionTranslated {
  bookId: string;
  engine: TranslateEngine;
  into: string;
  index: number;
  blocks: string[];
}

/** Whether this book is being translated in the background now. */
export const translatingInBackground = (bookId: string) => running.has(bookId);

/**
 * The reader opened the book and carries on from here. The background stops
 * after the section it's on, which is kept; this answers once it has, so the
 * reader never translates that section a second time.
 */
export async function handOverToReader(bookId: string): Promise<void> {
  const job = running.get(bookId);
  if (!job) return;
  job.stop = true;
  await job.over?.catch(() => undefined);
}

/** Apple where this device has it, else the reader's own AI, else nothing set up. */
async function engineHere(): Promise<{ engine: TranslateEngine; name: string } | null> {
  if (await api.appleTranslateReady?.().catch(() => false)) return { engine: "apple", name: "Apple" };
  const ai = await api.aiSetup?.().catch(() => null);
  return ai ? { engine: "ai", name: ai.name } : null;
}

/**
 * Translates the whole book in the background into the language last chosen
 * in Translate, and sets the book to open translated. Says when it starts,
 * when it's done and what went wrong.
 */
export async function translateInBackground(book: BookPreview, toast: ShowToast): Promise<void> {
  if (running.has(book.id)) {
    toast(`“${book.title}” is already being translated.`);
    return;
  }
  if (!api.translatedSections || !api.saveTranslation) {
    toast("Translating works in the TBV app.");
    return;
  }
  const flag: { stop: boolean; over?: Promise<void> } = { stop: false };
  running.set(book.id, flag);
  let ended = () => {};
  flag.over = new Promise<void>((resolve) => (ended = resolve));
  try {
    const found = await engineHere();
    if (!found) {
      toast("Translating needs Apple's translation or an AI set up in Attunement › Reading.");
      return;
    }
    const { engine, name } = found;
    const [opened, blob] = await Promise.all([api.readerBook(book.id), api.readBookFile(book.id)]);
    const lang = opened.language ?? book.language ?? null;
    const into = readLocal(INTO_KEY) || firstInto(lang);
    const format = (opened.book.format ?? book.format).toLowerCase();
    const { readerSource } = await import("./formats");
    const { makeBook } = await import("../vendor/foliate-js/view.js");
    const file = new File([blob], `book.${format === "cbr" ? "cbz" : format}`, { type: blob.type });
    const source = await readerSource(file, format, book.id, { title: book.title, author: book.authors.join(", "), language: lang });
    // Word and text files arrive already made into a book.
    const parsed: { sections: { createDocument?(): Promise<Document> | Document }[]; rendition?: { layout?: string }; destroy?(): void } =
      source instanceof File ? await makeBook(source) : source;
    if (parsed.rendition?.layout === "pre-paginated") {
      toast(`“${book.title}” is made of fixed pages, so it can't be translated.`);
      return;
    }
    // It opens translated from now on, showing each part as it's done.
    writeLocal(showKey(book.id), engine);
    const intoName = languageName(into) ?? into;
    toast(`Translating “${book.title}” into ${intoName}. It'll be ready when you open it.`);
    await translateBook({
      sections: parsed.sections,
      bookId: book.id,
      engine,
      from: lang ?? "",
      into,
      name,
      stopped: () => flag.stop,
      onSection: (index, blocks) =>
        window.dispatchEvent(new CustomEvent<SectionTranslated>(SECTION_TRANSLATED, { detail: { bookId: book.id, engine, into, index, blocks } })),
    });
    parsed.destroy?.();
    if (!flag.stop) toast(`“${book.title}” is translated into ${intoName}.`);
  } catch (e) {
    if (!flag.stop) toast(`Couldn't translate “${book.title}”: ${String(e instanceof Error ? e.message : e).replace(/^Error: /, "")}`);
  } finally {
    if (running.get(book.id) === flag) running.delete(book.id);
    ended();
  }
}
