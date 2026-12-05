// Renaming or removing a name across every book that carries it, from the side
// filter's right-click menu (embre, 5 December: "instead of having to edit all
// the books individually"). Like every other edit, only TBV's own details
// change; book files are never touched.

import { api } from "../api";
import type { BookPreview, DetailFieldName, ItemKind, LibraryQuery } from "../api/types";
import { personKey, personName } from "../lib/authorNames";

/** The side filter lists whose names can be renamed or removed. */
export type NamedList = "authors" | "narrators" | "series" | "tags" | "genres";

export const RENAMABLE: readonly string[] = ["authors", "narrators", "series", "tags", "genres"];

/** Authors keep at least one name on every book, so they can only be renamed. */
export const canRemove = (list: NamedList) => list !== "authors";

const fold = (s: string) => s.trim().toLowerCase();
const sameName = (list: NamedList, a: string, b: string) =>
  list === "authors" || list === "narrators" ? personKey(a) === personKey(b) : fold(a) === fold(b);

/** Every book of this kind carrying the name (as the side filter matches it). */
export async function booksWith(kind: ItemKind, list: NamedList, name: string, audioType?: string | null): Promise<BookPreview[]> {
  const found: BookPreview[] = [];
  for (let page = 0; ; page++) {
    const query: LibraryQuery = {
      kind, shelf: "all", sort: "title", search: null, formats: [], location: null, audioType: audioType ?? undefined,
      groupSeries: false, page, pageSize: 200, omitFacets: true, [list]: [name],
    } as LibraryQuery;
    const got = await api.getLibrary(query);
    found.push(...got.books);
    if (got.page < page || (got.page + 1) * got.pageSize >= got.total) break;
  }
  return found;
}

const listOf = (book: BookPreview, list: "authors" | "narrators" | "genres"): string[] =>
  list === "authors" ? book.authors : list === "narrators" ? (book.narrators ?? []) : (book.genres ?? []);

/** A book's list with the name swapped for the new one (or taken out when `to` is null), no repeats. */
export function swapped(list: NamedList, names: string[], from: string, to: string | null): string[] {
  const out: string[] = [];
  for (const n of names) {
    const next = sameName(list, n, from) ? to : n;
    if (next !== null && next.trim() && !out.some((o) => fold(o) === fold(next))) out.push(next.trim());
  }
  return out;
}

/**
 * Renames `from` to `to` (or removes it, `to` null) on these books. Books
 * ending up with the same list are changed together. Says how many changed.
 */
export async function renameOn(books: BookPreview[], list: NamedList, from: string, to: string | null): Promise<number> {
  const ids = books.map((b) => b.id);
  if (!ids.length) return 0;
  const shown = personName(from);
  if (list === "tags") {
    // A change of capitals only: take the old one off first, or the new one would go with it.
    const caseOnly = to !== null && fold(to) === fold(shown);
    if (caseOnly) await api.removeTag(ids, shown);
    if (to !== null) await api.addTag(ids, to.trim());
    if (!caseOnly) await api.removeTag(ids, shown);
    return ids.length;
  }
  if (list === "series") {
    // Only books whose own series it is; a book with it as one of its other series keeps that.
    const own = books.filter((b) => b.series && fold(b.series) === fold(shown)).map((b) => b.id);
    if (own.length) await api.editDetails(own, [{ field: "series", value: to === null ? "" : to.trim() }]);
    return own.length;
  }
  const field: DetailFieldName = list;
  const groups = new Map<string, string[]>();
  for (const book of books) {
    const before = listOf(book, list);
    const after = swapped(list, before, shown, to);
    if (after.length === before.length && after.every((n, i) => n === before[i])) continue;
    if (list === "authors" && !after.length) continue;
    const value = JSON.stringify(after);
    groups.set(value, [...(groups.get(value) ?? []), book.id]);
  }
  let changed = 0;
  for (const [value, group] of groups) {
    await api.editDetails(group, [{ field, value }]);
    changed += group.length;
  }
  return changed;
}
