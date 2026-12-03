// Any book menu can open a book's details page or its editor. App and the
// details host listen; the menus only ask.

import type { BookPreview, ItemKind } from "../api/types";
import type { LibraryView } from "../library/libraryView";

/** `onDone` runs once the action has changed something (a selection closes then), never on Cancel. */
type Ask =
  | { kind: "edit"; books: BookPreview[]; onDone?: () => void; around?: BookPreview[] }
  | { kind: "fetch"; book: BookPreview; onDone?: () => void; around?: BookPreview[] }
  | { kind: "fetchMany"; books: BookPreview[]; onDone?: () => void }
  | { kind: "album"; books: BookPreview[]; ungroup: boolean; onDone?: () => void };

let pageListener: ((bookId: string) => void) | null = null;
let besideListener: ((bookId: string) => void) | null = null;
let libraryListener: ((kind: ItemKind, change: Partial<LibraryView>) => void) | null = null;
let dialogListener: ((ask: Ask) => void) | null = null;

export function showBookDetails(bookId: string) {
  pageListener?.(bookId);
}

/**
 * Opens a book's details in the other half of a split screen, so the Archive
 * stays where it is (embre, 3 December). Only where split screen works.
 */
export function showBookDetailsBeside(bookId: string) {
  besideListener?.(bookId);
}

export function canShowBeside() {
  return besideListener !== null;
}

export function onShowBookDetailsBeside(listener: (bookId: string) => void) {
  besideListener = listener;
  return () => {
    if (besideListener === listener) besideListener = null;
  };
}

/** Opens the page for this kind of book with only these filters on (Show series, Show author). */
export function showInLibrary(kind: ItemKind, change: Partial<LibraryView>) {
  libraryListener?.(kind, change);
}

/**
 * Edits one book's details, or the same details on many books at once. `around`:
 * the books one book is edited among (a selection it's in, or its open series
 * stack), stepped through with Previous and Next (embre, 2 December).
 */
export function askEditDetails(books: BookPreview[], onDone?: () => void, around?: BookPreview[]) {
  if (books.length) dialogListener?.({ kind: "edit", books, onDone, around: books.length === 1 && around && around.length > 1 ? around : undefined });
}

/** Looks a book up online and keeps what the person picks. `around`: as for Edit details, stepped through with Previous and Next. */
export function askFetchDetails(book: BookPreview, onDone?: () => void, around?: BookPreview[]) {
  dialogListener?.({ kind: "fetch", book, onDone, around: around && around.length > 1 ? around : undefined });
}

/** Looks chosen books up online one after another, each kept or skipped in turn. */
export function askFetchManyDetails(books: BookPreview[], onDone?: () => void) {
  if (books.length === 1) askFetchDetails(books[0], onDone);
  else if (books.length) dialogListener?.({ kind: "fetchMany", books, onDone });
}

/** Keeps chosen songs together as an album, or takes them out of theirs. */
export function askAlbum(books: BookPreview[], ungroup: boolean, onDone?: () => void) {
  if (books.length) dialogListener?.({ kind: "album", books, ungroup, onDone });
}

export function onShowBookDetails(listen: (bookId: string) => void) {
  pageListener = listen;
  return () => {
    if (pageListener === listen) pageListener = null;
  };
}

export function onShowInLibrary(listen: (kind: ItemKind, change: Partial<LibraryView>) => void) {
  libraryListener = listen;
  return () => {
    if (libraryListener === listen) libraryListener = null;
  };
}

export function onDetailsDialog(listen: (ask: Ask) => void) {
  dialogListener = listen;
  return () => {
    if (dialogListener === listen) dialogListener = null;
  };
}

export type DetailsAsk = Ask;
