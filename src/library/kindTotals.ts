import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { LibraryQuery } from "../api/types";
import type { LibraryView } from "./libraryView";

/**
 * The filters a page of books applies, as a query: the shelf (phones), the
 * Downloaded and Finished buttons, the side filter's names, and the search.
 * The Archive's list and the counts beside its switches both use this, so a
 * count is always the number of items the list would show (embre, 26 December:
 * "i don't have 12000 books downloaded").
 */
export function filterQuery(view: LibraryView, search: string, narrow: boolean) {
  // On a computer the side filter and the Downloaded / Finished buttons are the
  // only filters, so a shelf, shelf exclusion or Downloadable kept from before
  // 0.243 (which nothing there shows) doesn't apply.
  return {
    shelf: view.tab === "collections" || !narrow ? "all" as const : view.tab,
    search: search.trim() || null,
    formats: view.formats,
    location: view.location,
    tags: view.tags,
    genres: view.genres,
    languages: view.languages,
    downloadable: narrow && view.downloadable,
    authors: view.authors,
    series: view.series,
    narrators: view.narrators,
    hideRead: view.hideRead,
    onlyRead: view.onlyRead,
    ratings: view.ratings,
    exclude: narrow ? view.exclude : { ...view.exclude, shelves: [] },
  };
}

/** A count's query: everything but the sort and the page. */
export type CountQuery = Omit<LibraryQuery, "page" | "pageSize" | "sort">;

/**
 * Counts items for each query: one number per key, each how many items (not
 * series stacks) match. Counted again when a filter changes or the library
 * does; while a search is being typed, only once the typing stops.
 */
export function useFilteredCounts<K extends string>(queries: Record<K, CountQuery> | null, refreshKey: number): Record<K, number> | null {
  const [counts, setCounts] = useState<Record<K, number> | null>(null);
  const key = queries ? JSON.stringify(queries) : null;
  const searchOf = (qs: typeof queries) => (qs ? Object.values<{ search?: string | null }>(qs).map((q) => q.search ?? "").join("\n") : "");
  const lastSearch = useRef(searchOf(queries));
  useEffect(() => {
    if (!queries) return;
    let current = true;
    const search = searchOf(queries);
    const typing = search !== lastSearch.current;
    lastSearch.current = search;
    const count = () => {
      const entries = Object.entries(queries) as [K, CountQuery][];
      Promise.all(entries.map(([k, q]) =>
        api.getLibrary({ ...q, sort: "recently_added", groupSeries: false, page: 0, pageSize: 1, omitFacets: true }).then((p) => [k, p.total] as const),
      )).then(
        (pairs) => current && setCounts(Object.fromEntries(pairs) as Record<K, number>),
        () => undefined,
      );
    };
    const timer = window.setTimeout(count, typing ? 300 : 0);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [key, refreshKey]); // eslint-disable-line react-hooks/exhaustive-deps
  return counts;
}

/** How many books and how many documents each side of the Archive's switch would show, under its own filters. */
export function useKindTotals(
  books: LibraryView,
  documents: LibraryView,
  search: string,
  narrow: boolean,
  refreshKey: number,
): Record<"books" | "documents", number> | null {
  return useFilteredCounts({
    books: { kind: "books", ...filterQuery(books, search, narrow) },
    documents: { kind: "documents", ...filterQuery(documents, search, narrow) },
  }, refreshKey);
}
