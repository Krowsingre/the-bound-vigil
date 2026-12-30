// Inside a compendium on a computer (embre, 11 December): the Archive's own
// page, limited to the compendium's books. Its toolbar, side filter, Select
// and layouts are the Archive's; the filter counts only these books.

import { useEffect, useMemo, useState } from "react";
import type { BookActions } from "../home/bookActions";
import { coverPickOf, placeCover, useCoverPicks } from "./coverPicks";
import type { BookPreview, CollectionRef, SortOrder } from "../api/types";
import { Icon } from "../components/Icon";
import { Library, PageSwitch } from "../library/Library";
import { NO_FILTERS, type LibraryView, initialView } from "../library/libraryView";

const VIEW_KEY = "tbv.compendium.view";

/** Sort, layout and series grouping, kept for every compendium; filters start clear in each. */
function readView(): LibraryView {
  const base: LibraryView = { ...initialView("books"), ...NO_FILTERS, sort: "listed" as SortOrder, reverse: false, page: 0, tab: "all" } as LibraryView;
  try {
    const saved = JSON.parse(localStorage.getItem(VIEW_KEY) ?? "{}") as Partial<LibraryView>;
    return {
      ...base,
      ...(typeof saved.sort === "string" ? { sort: saved.sort } : {}),
      ...(typeof saved.reverse === "boolean" ? { reverse: saved.reverse } : {}),
      ...(saved.layout === "grid" || saved.layout === "list" || saved.layout === "compact" ? { layout: saved.layout } : {}),
      ...(saved.seriesGrouping === "individual" || saved.seriesGrouping === "mixed" || saved.seriesGrouping === "seriesFirst" ? { seriesGrouping: saved.seriesGrouping } : {}),
    };
  } catch {
    return base;
  }
}

function keepView(view: LibraryView) {
  try {
    localStorage.setItem(VIEW_KEY, JSON.stringify({ sort: view.sort, reverse: view.reverse, layout: view.layout, seriesGrouping: view.seriesGrouping }));
  } catch {
    /* just not remembered */
  }
}

export function CompendiumPage({
  collection,
  title,
  books,
  listedLabel,
  empty,
  actions,
  intro,
  search,
  refreshKey,
  onBack,
  onClearSearch,
  onOpenBook,
  onOpenSeries,
  onChanged,
  removeFromCollection,
}: {
  /** Your own collection: Take out of it, in each book's menu. */
  removeFromCollection?: BookActions["removeFromCollection"];
  collection: CollectionRef;
  title: string;
  /** Its books, in its own order. */
  books: BookPreview[];
  listedLabel: string;
  empty?: string;
  /** Beside the title: Add books, the series heart, its menu. */
  actions?: React.ReactNode;
  /** Above the books: the Favourites rows, say. */
  intro?: React.ReactNode;
  search: string;
  refreshKey: number;
  onBack: () => void;
  onClearSearch: () => void;
  onOpenBook: (bookId: string) => void;
  onOpenSeries?: (name: string) => void;
  onChanged: () => void;
}) {
  const [view, setView] = useState<LibraryView>(readView);
  const key = JSON.stringify(collection);
  // Another compendium: its filters start clear, the sort and layout stay.
  useEffect(() => setView(readView()), [key]);
  /** The Finished compendium is two lists, one switch apart. */
  const readSwitch = collection.kind === "smart" && collection.smart === "read";
  const [ended, setEnded] = useState<"read" | "dropped">("read");
  const shown = readSwitch ? books.filter((b) => b.status === ended) : books;
  const change = (next: Partial<LibraryView>) =>
    setView((v) => {
      const made = { ...v, ...next };
      keepView(made);
      return made;
    });
  // Each book's menu: Set as compendium cover (embre, 11 December), and Take out of a collection.
  const picks = useCoverPicks();
  const extraActions = useMemo((): Partial<BookActions> => {
    const chosen = coverPickOf(collection, picks);
    return {
      removeFromCollection,
      compendiumCover: {
        place: (book, slot) => placeCover(collection, slot, book.id),
        slotOf: (book) => (Array.isArray(chosen) && chosen.includes(book.id) ? chosen.indexOf(book.id) : null),
      },
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, picks, removeFromCollection]);
  const switcher = (
    <div className="compendium-title-tools" data-item-menu>
      {readSwitch && (
        <PageSwitch
          label="Which books"
          value={ended}
          options={[
            { value: "read", label: "Finished", count: books.filter((b) => b.status === "read").length },
            { value: "dropped", label: "Dropped", count: books.filter((b) => b.status === "dropped").length },
          ]}
          onChange={setEnded}
        />
      )}
      {actions}
    </div>
  );
  return (
    <div className="collection-view compendium-page">
      <Library
        kind="books"
        view={view}
        search={search}
        refreshKey={refreshKey}
        onChange={change}
        onClearSearch={onClearSearch}
        onImportBooks={() => undefined}
        onImportFolder={() => undefined}
        onOpenBook={onOpenBook}
        onOpenCollection={() => undefined}
        onOpenSeries={onOpenSeries}
        onLibraryChanged={onChanged}
        intro={intro}
        switcher={switcher}
        extraActions={extraActions}
        scope={{
          ids: shown.map((b) => b.id),
          title,
          listedLabel,
          empty,
          oneSeries: collection.kind === "series",
          back: (
            <button type="button" className="back-link" onClick={onBack}>
              <Icon name="chevronLeft" size={14} /> Compendium
            </button>
          ),
        }}
      />
    </div>
  );
}
