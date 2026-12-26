// Any book menu can open a book's details page or its editor. App and the
// details host listen; the menus only ask.

import { useEffect } from "react";
import type { BookPreview, ItemKind } from "../api/types";
import type { LibraryView } from "../library/libraryView";
import type { Found } from "../lib/onlineDetails";

/**
 * The books one book is stepped through among, read again at every step
 * (embre, 4 December): a book deleted, or left out by a filter, since the
 * dialog opened is no longer among them.
 */
export type Around = () => BookPreview[];
/** A list as it stands, or one read live. */
export type AroundList = BookPreview[] | Around;
const live = (around?: AroundList): Around | undefined => (around === undefined ? undefined : Array.isArray(around) ? () => around : around);

/** `onDone` runs once the action has changed something (a selection closes then), never on Cancel. */
type Ask =
  | { kind: "edit"; books: BookPreview[]; onDone?: () => void; around?: Around; omnibus?: OmnibusStart }
  | { kind: "fetch"; book: BookPreview; onDone?: () => void; around?: Around; found?: Found }
  | { kind: "fetchMany"; books: BookPreview[]; onDone?: () => void }
  | { kind: "album"; books: BookPreview[]; ungroup: boolean; onDone?: () => void };

let pageListener: ((bookId: string, around?: AroundList) => void) | null = null;
let besideListener: ((bookId: string) => void) | null = null;
let libraryListener: ((kind: ItemKind, change: Partial<LibraryView>) => void) | null = null;
let dialogListener: ((ask: Ask) => void) | null = null;

let returnHere = 0;
/**
 * While a page that uses this is showing, a book's details opened from it
 * come back to it on Back, instead of to the Archive (embre, 11 December:
 * View info from For review, then Back, must land on For review).
 */
export function useDetailsReturnHere() {
  useEffect(() => {
    returnHere += 1;
    return () => {
      returnHere -= 1;
    };
  }, []);
}
export const detailsReturnHere = () => returnHere > 0;

export function showBookDetails(bookId: string, around?: AroundList) {
  if (around === undefined) pageListener?.(bookId);
  else pageListener?.(bookId, around);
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
export function askEditDetails(books: BookPreview[], onDone?: () => void, around?: AroundList) {
  const list = live(around);
  if (books.length) dialogListener?.({ kind: "edit", books, onDone, around: books.length === 1 && list && list().length > 1 ? list : undefined });
}

/**
 * Mark as omnibus (embre, 11 December): Edit details' own series row, set to
 * Omnibus. The name starts as the series being approved and can be changed;
 * the books it holds are filled in only when its title says.
 */
export interface OmnibusStart {
  series: string;
  /** "1–3" when the title says, else empty. */
  books: string;
}

export function askMarkOmnibus(book: BookPreview, omnibus: OmnibusStart, onDone?: () => void) {
  dialogListener?.({ kind: "edit", books: [book], onDone, omnibus });
}

/** Looks a book up online and keeps what the person picks. `around`: as for Edit details, stepped through with Previous and Next. */
export function askFetchDetails(book: BookPreview, onDone?: () => void, around?: AroundList) {
  const list = live(around);
  dialogListener?.({ kind: "fetch", book, onDone, around: list && list().length > 1 ? list : undefined });
}

/** Shows details read from a web page (Nexus › Extract metadata) in Find info online's Tick what to keep. */
export function askFetchFromPage(book: BookPreview, found: Found) {
  dialogListener?.({ kind: "fetch", book, found });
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

export function onShowBookDetails(listen: (bookId: string, around?: AroundList) => void) {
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
