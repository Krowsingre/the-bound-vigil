import type { BookPreview } from "../api/types";
import { isAudio, kindOf } from "./queryBooks";

/**
 * What one item is called in a message: a song isn't a book (embre, 1 December).
 * Messages after an action count only what really changed, in short plain words.
 */
export function itemWord(book: Pick<BookPreview, "format" | "audioType">): string {
  if (isAudio(book.format)) {
    if (book.audioType === "music") return "song";
    if (book.audioType === "podcast") return "episode";
    if (book.audioType === "other") return "item";
    return "audiobook";
  }
  return kindOf(book.format) === "documents" ? "document" : "book";
}

/** "1 book", "10 songs", or "3 items" when the kinds are mixed. */
export function counted(books: Pick<BookPreview, "format" | "audioType">[], n = books.length): string {
  const words = new Set(books.map(itemWord));
  const word = words.size === 1 ? [...words][0] : "item";
  return `${n.toLocaleString()} ${n === 1 ? word : `${word}s`}`;
}

/** " 2 failed." after a message, when some didn't change. */
export const failedNote = (failed: number) => (failed ? ` ${failed.toLocaleString()} failed.` : "");
