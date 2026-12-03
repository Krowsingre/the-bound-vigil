// A watched book's ••• menu, the same in every list of watched books (embre, 3 December):
// Attunement on a computer and on a phone.

import { openExternal } from "../api";
import type { MenuEntry } from "../components/Menu";
import { searchItem } from "./missingMenu";
import { checkWatched, unwatch, type WatchedTitle } from "./watchList";

export function watchedBookMenu(book: WatchedTitle, followed?: boolean): MenuEntry[] {
  const search = searchItem({ title: book.title, authors: book.author ? [book.author] : [] });
  return [
    ...(search ? [search] : []),
    ...(book.link ? [{ label: "Open its page", icon: "external" as const, onSelect: () => void openExternal(book.link!) }] : []),
    { label: "Check now", icon: "sync", onSelect: () => void checkWatched() },
    ...(followed ? [] : ["divider" as const, { label: "Stop watching", icon: "close" as const, danger: true, onSelect: () => unwatch(book) }]),
  ];
}
