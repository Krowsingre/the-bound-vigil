import { useEffect, useState } from "react";
import { api } from "../api";

/** How many books and how many documents the library holds, for the Archive's switch. */
export function useKindTotals(refreshKey: number): Record<"books" | "documents", number> | null {
  const [totals, setTotals] = useState<Record<"books" | "documents", number> | null>(null);
  useEffect(() => {
    let current = true;
    const total = (kind: "books" | "documents") =>
      api.getLibrary({ kind, shelf: "all", sort: "recently_added", search: null, formats: [], location: null, page: 0, pageSize: 1, omitFacets: true }).then((p) => p.total);
    Promise.all([total("books"), total("documents")]).then(
      ([books, documents]) => current && setTotals({ books, documents }),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [refreshKey]);
  return totals;
}
