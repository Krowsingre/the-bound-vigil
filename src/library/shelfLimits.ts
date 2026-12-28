import type { BookPreview } from "../api/types";

export const PIN_LIMIT = 10;
export const UP_NEXT_LIMIT = 75;
export const UP_NEXT_FULL = "The Queue Shelf is full.";
export const PIN_LIMIT_MESSAGE = "Ten pins at most, across the Archive and Resonance. Unpin a book or series first.";
/** Favourites marked Top five (embre, 18 November). Same words as TOP_FIVE_FULL in the core's browse.rs. */
export const TOP_FIVE = 5;
export const TOP_FIVE_FULL = "Your Top five is full. Take one out first.";

export function upNextChanges(books: BookPreview[], bookId: string, want: boolean, replace?: string): string[] {
  const current = books.find((book) => book.id === bookId);
  if (!current || current.wantToRead === want) return [];
  if (!want) return [bookId];
  const members = books.filter((book) => book.wantToRead);
  if (members.length > UP_NEXT_LIMIT) throw new Error(`The Queue Shelf already holds more than ${UP_NEXT_LIMIT} books. Remove books before adding another.`);
  if (replace && !members.some((book) => book.id === replace)) {
    throw new Error("That book is no longer on the Queue Shelf. Choose another book.");
  }
  if (!replace && members.length === UP_NEXT_LIMIT) throw new Error(UP_NEXT_FULL);
  return replace ? [replace, bookId] : [bookId];
}
