// A watched book's ••• menu, the same in every list of watched books (embre, 3 December):
// Attunement on a computer and on a phone.

import { openExternal } from "../api";
import type { MenuEntry } from "../components/Menu";
import { askOpenOnline } from "../details/openDetails";
import { canOpenOnline } from "../details/OpenOnline";
import { searchItem } from "./missingMenu";
import { checkWatched, ignoreWatchResult, markOut, unwatch, type WatchedTitle } from "./watchList";

/** `onEdit`: an Edit item, for books watched by hand (embre, 4 December). */
export function watchedBookMenu(book: WatchedTitle, followed?: boolean, onEdit?: () => void): MenuEntry[] {
  const search = searchItem({ title: book.title, authors: book.author ? [book.author] : [] });
  return [
    ...(onEdit && !followed ? [{ label: "Edit", icon: "edit" as const, onSelect: onEdit }] : []),
    ...(search ? [search] : []),
    // Open online (embre, 26 December): each source in a tab for this watched book, so Extract metadata fills in its release date.
    ...(canOpenOnline() ? [{ label: "Open online…", icon: "globe" as const, onSelect: () => askOpenOnline({ title: book.title, authors: book.author ? [book.author] : [], book: { id: book.key, title: book.title, watch: true } }) }] : []),
    ...(book.link ? [{ label: "Open its page", icon: "external" as const, onSelect: () => void openExternal(book.link!) }] : []),
    { label: "Check now", icon: "sync", onSelect: () => void checkWatched() },
    // For a book out already that no source has dated yet.
    ...(book.released || book.inLibrary ? [] : [{ label: "It's out", icon: "check" as const, onSelect: () => markOut(book) }]),
    // A book followed for an author or series can be ignored for good (embre, 4 December).
    ...(followed ? ["divider" as const, { label: "Ignore this book", icon: "eyeOff" as const, hint: "It won't show again", onSelect: () => ignoreWatchResult({ key: book.key, title: book.title, authors: book.author ? [book.author] : [] }) }] : []),
    ...(followed ? [] : ["divider" as const, { label: "Stop watching", icon: "close" as const, danger: true, onSelect: () => unwatch(book) }]),
  ];
}
