// What marked a book Finished, in words (embre, 12 December: books marked
// Finished that they never marked). Shown in View info, the reader's book
// info and Attunement › Management › Finished with no date.

import type { StatusMark } from "../api/types";

/** "Goodreads import (matched “Dune by Frank Herbert”)". None for a book that isn't Finished. */
export function finishedByWords(mark: StatusMark | null | undefined, finished: boolean): string | null {
  if (!finished) return null;
  if (!mark) return "Not recorded (marked before 0.251.1)";
  const quoted = mark.detail ? ` “${mark.detail}”` : "";
  switch (mark.source) {
    case "you":
      return "You";
    case "omnibus":
      return `The omnibus${quoted}`;
    case "goodreads":
      return mark.detail ? `Goodreads import (matched${quoted})` : "Goodreads import";
    case "kindle":
      return mark.detail ? `Kindle list (matched${quoted})` : "Kindle list";
    case "merge":
      return mark.detail ? `Merging duplicates (from${quoted})` : "Merging duplicates";
    case "sync":
      return "Another device, by sync";
    default:
      return "Not recorded";
  }
}
