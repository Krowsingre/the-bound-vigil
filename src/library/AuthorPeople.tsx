// Two people with one name (embre, 4 December). As Kindle, Apple Books and
// Goodreads do, they're told apart by a hidden identity (author_people.rs):
// both still show as the same name, but filtering by the author from one of
// their books shows only that person's books. A book is set apart from its
// author's own screen (details/AuthorScreen.tsx).

import { api } from "../api";
import type { BookPreview } from "../api/types";

/** The Archive filter for the person this book means by the name: only their books. */
export async function authorFilterOf(book: BookPreview, name: string): Promise<string> {
  try {
    return (await api.authorFilter?.(book.id, name)) ?? name;
  } catch {
    return name;
  }
}
