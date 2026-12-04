// A watched book's ••• menu, the same in every list of watched books (embre, 3 December):
// Attunement on a computer and on a phone.

import { openExternal } from "../api";
import type { MenuEntry } from "../components/Menu";
import { searchItem } from "./missingMenu";
import { checkWatched, markOut, unwatch, type WatchedTitle } from "./watchList";

/** `onEdit`: an Edit item, for books watched by hand (embre, 4 December). */
export function watchedBookMenu(book: WatchedTitle, followed?: boolean, onEdit?: () => void): MenuEntry[] {
  const search = searchItem({ title: book.title, authors: book.author ? [book.author] : [] });
  return [
    ...(onEdit && !followed ? [{ label: "Edit", icon: "edit" as const, onSelect: onEdit }] : []),
    ...(search ? [search] : []),
    ...(book.link ? [{ label: "Open its page", icon: "external" as const, onSelect: () => void openExternal(book.link!) }] : []),
    { label: "Check now", icon: "sync", onSelect: () => void checkWatched() },
    // For a book out already that no source has dated yet.
    ...(book.released ? [] : [{ label: "It's out", icon: "check" as const, onSelect: () => markOut(book) }]),
    ...(followed ? [] : ["divider" as const, { label: "Stop watching", icon: "close" as const, danger: true, onSelect: () => unwatch(book) }]),
  ];
}
