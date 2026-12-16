import { COLLECTION_DOWNLOADS_DONE, collectionDownloadEntries } from "./CollectionDownloads";
import { replaceBackupSlot, type BackupSwap } from "../reader/backupBook";
import { useEffect, useMemo, useState } from "react";
import { sanctumEntry, useSanctumPicks } from "../home/sanctumCompendiums";
import { useRangePick, withShift } from "../lib/rangePick";
import { api } from "../api";
import type { BookPreview, CollectionDetail, CollectionRef, SeriesSummary } from "../api/types";
import { BookCover } from "../components/BookCover";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { ProgressBar } from "../components/ProgressBar";
import { useToast } from "../components/Toast";
import { bookContextMenu, clickBook, makeBookActions } from "../home/bookActions";
import { holdForMenu } from "../components/ContextMenu";
import { BookGrid, BookList } from "../library/BookViews";
import { PageSwitch } from "../library/Library";
import { authorLine, percent } from "../lib/format";
import { CollectionSeries } from "./CollectionSeries";
import { FavouriteRows } from "./FavouriteRows";
import { isFavouriteSeries, SeriesHeart, setSeriesFavourite, useFavourites } from "../library/favourites";
import { bookCount, smartInfo } from "./collectionInfo";
import {
  DEVICE_SORT_OPTIONS,
  KIND_OPTIONS,
  NO_FILTER,
  saveGrouping,
  saveSort,
  savedGrouping,
  savedReverse,
  savedSort,
  seriesBooks,
  SORT_OPTIONS,
  stackSeries,
  stageOptions,
  viewCompendium,
  type CompendiumFilter,
  type CompendiumSort,
} from "./compendiumView";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { SeriesSwitch } from "../library/LibraryToolbar";
import { ViewButton } from "../library/ViewSheet";
import type { SeriesGrouping } from "../library/libraryView";

const flip = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);
import { Dialog } from "../components/Dialog";
import { SearchBox } from "../components/SearchBox";
import { BookMore } from "../home/BookMore";
import { useNarrow } from "../lib/useNarrow";
import { CompendiumPage } from "./CompendiumPage";

/** One collection, full page: its books and tools for adding or ordering them. */
export function CollectionView({
  collection,
  series,
  refreshKey,
  menuFor,
  onBack,
  onOpenBook,
  onOpenSeries,
  onChanged,
  search,
  onClearSearch,
  backupSwap,
}: {
  collection: CollectionRef;
  backupSwap?: BackupSwap | null;
  /** The top bar's search, which searches only this collection while it's open (embre, 4 December). */
  search: string;
  onClearSearch: () => void;
  series: SeriesSummary[];
  refreshKey: number;
  menuFor: (detail: CollectionDetail) => MenuEntry[];
  onBack: () => void;
  onOpenBook: (bookId: string) => void;
  /** Opens a series, from the Favourites compendium's rows. */
  onOpenSeries?: (name: string) => void;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<CollectionDetail | null>(null);
  // Its menu says Show in or Remove from Sanctum, so it is made again when that changes.
  useSanctumPicks();
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const [layout, setLayout] = useState<"grid" | "list">("grid");
  const [adding, setAdding] = useState(false);
  /** The Read compendium separates finished and dropped books. */
  const [ended, setEnded] = useState<"read" | "dropped">("read");
  const toast = useToast();
  const narrow = useNarrow();
  const favourites = useFavourites(refreshKey);
  const key = JSON.stringify(collection);
  // Narrowing and ordering what's shown, without changing the compendium.
  // Another device's books (embre, 4 December): five sorts, Recently added first, and series stacked.
  const device = collection.kind === "device";
  const sortOptions = device ? DEVICE_SORT_OPTIONS : SORT_OPTIONS;
  const firstSort = (): CompendiumSort => savedSort(key, device ? "recently_added" : "own", sortOptions);
  const [filter, setFilter] = useState<CompendiumFilter>(NO_FILTER);
  const [sort, setSort] = useState<CompendiumSort>(firstSort);
  const [reverse, setReverse] = useState(() => savedReverse(key));
  const [grouping, setGrouping] = useState<SeriesGrouping>(() => savedGrouping(key));
  const changeGrouping = (next: SeriesGrouping) => {
    setGrouping(next);
    saveGrouping(key, next);
  };
  // Series fanned open in place, by name.
  const [fanned, setFanned] = useState<string[]>([]);
  useEffect(() => {
    setFilter(NO_FILTER);
    setSort(firstSort());
    setReverse(savedReverse(key));
    setGrouping(savedGrouping(key));
    setFanned([]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  useEffect(() => {
    let current = true;
    api.getCollection(collection).then(
      (d) => current && setDetail(d),
      (e: unknown) => current && setError(String(e)),
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, refreshKey, reload]);

  const c = detail?.collection ?? null;
  // Books are added to `own` by hand; a collection with rules fills itself.
  const own = c && c.kind !== "shelf" && !c.rules ? c : null;
  const changed = () => {
    setReload((n) => n + 1);
    onChanged();
  };
  useEffect(() => {
    const again = () => setReload((n) => n + 1);
    window.addEventListener(COLLECTION_DOWNLOADS_DONE, again);
    return () => window.removeEventListener(COLLECTION_DOWNLOADS_DONE, again);
  }, []);
  const actions = useMemo(
    () => ({
      ...makeBookActions(api, toast, changed, onOpenBook),
      ...(own && {
        removeFromCollection: {
          name: own.name,
          remove: (book: BookPreview) =>
            api.removeFromCollection(own.id, book.id).then(
              () => {
                toast(`Removed “${book.title}” from ${own.name}. The book stays in your library.`);
                changed();
              },
              (e: unknown) => toast(String(e)),
            ),
        },
      }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [toast, onOpenBook, own?.id, own?.name],
  );

  if (error)
    return (
      <div className="collection-view">
        <header className="library-head collection-head">
          <div className="collection-title"><BackLink onBack={onBack} /><h1 className="library-title">Collection</h1></div>
        </header>
        <div className="library-empty" role="alert">
          <h2>This collection couldn't be opened</h2>
          <p className="muted">{error}</p>
        </div>
      </div>
    );
  if (!detail) return <div className="collection-view library-loading" aria-busy="true" />;

  const smartOne = smartInfo(collection);
  const name = smartOne ? smartOne.name : collection.kind === "series" ? collection.name : (c?.name ?? "");
  const readSwitch = collection.kind === "smart" && collection.smart === "read";
  const viewed = backupSwap
    ? (!filter.stages.length || filter.stages.includes("in_progress")
      ? viewCompendium(replaceBackupSlot(viewCompendium(detail.books, "", NO_FILTER, sort, reverse), backupSwap), search, { ...filter, stages: [] }, "own")
      : [])
    : viewCompendium(readSwitch ? detail.books.filter((b) => b.status === ended) : detail.books, search, readSwitch ? NO_FILTER : filter, sort, reverse);
  // Every collection stacks its series the same way, counting only its own books (embre, 12 December:
  // stacking was only on the device page). A series page is one series already, and a reading list is
  // numbered in its own order, so neither stacks.
  const canStack = collection.kind !== "series" && own?.kind !== "reading_list";
  const stacks = stackSeries(viewed, canStack ? grouping : "individual");
  const books = stacks.books;
  const filtered = filter.kinds.length + filter.stages.length;
  const narrowed = search.trim() !== "" || (!readSwitch && filtered > 0);
  const toggleFan = (name: string) => setFanned((open) => (open.includes(name) ? open.filter((n) => n !== name) : [...open, name]));
  const fanOf = (name: string) =>
    fanned.includes(name) ? (
      <>
        <div className="series-fan-head">
          <span className="series-fan-name">{name}</span>
          {onOpenSeries && (
            <button type="button" className="btn btn-quiet btn-small series-fan-open" onClick={() => onOpenSeries(name)}>
              Open series
            </button>
          )}
        </div>
        <BookGrid books={seriesBooks(viewed, name)} actions={actions} showStatus inSeries={name} />
      </>
    ) : null;
  const tools = own?.kind !== "reading_list" && detail.books.length > 1;
  const menu: MenuEntry[] = [
    ...menuFor(detail),
    // Your own collections have these in their menu already.
    ...(collection.kind === "collection" ? [] : [...sanctumEntry(collection), ...collectionDownloadEntries(collection, name)]),
  ];
  const move = (book: BookPreview, to: number) =>
    own && api.moveInCollection(own.id, book.id, to).then(() => setReload((n) => n + 1), (e: unknown) => toast(String(e)));

  const headActions = (
    <>
      {collection.kind === "series" && (
        <SeriesHeart
          name={collection.name}
          favourite={isFavouriteSeries(collection.name, favourites.series)}
          onChange={(on) => void setSeriesFavourite(collection.name, on).catch((e: unknown) => toast(String(e).replace(/^Error: /, "")))}
        />
      )}
      {own && (
        <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
          <span aria-hidden>+</span> Add books
        </button>
      )}
      {menu.length > 0 && <Menu label={`More for ${name}`} trigger={<Icon name="more" />} items={menu} className="icon-btn" />}
    </>
  );
  const addDialog = adding && own && (
    <AddBooksDialog
      collectionName={own.name}
      already={new Set(detail.books.map((b) => b.id))}
      onCancel={() => setAdding(false)}
      onAdd={(ids) =>
        api.addToCollection(own.id, ids).then(
          () => {
            setAdding(false);
            toast(`Added ${bookCount(ids.length)} to ${own.name}.`);
            changed();
          },
          (e: unknown) => toast(String(e)),
        )
      }
    />
  );

  // On a computer a compendium is the Archive's own page, limited to its books
  // (embre, 11 December). A reading list keeps its numbered rows, to put in order.
  if (!narrow && own?.kind !== "reading_list") {
    const listedLabel =
      collection.kind === "series" ? "Series order" : own ? "Recently added to it" : "Usual order";
    return (
      <>
        <CompendiumPage
          collection={collection}
          title={name}
          books={backupSwap ? replaceBackupSlot(detail.books, backupSwap) : detail.books}
          listedLabel={listedLabel}
          empty={own ? "Add books with the button above, or from any book's … menu." : c?.rules ? "No books match its rules yet. They appear here by themselves when one does." : "Books appear here by themselves as you read."}
          actions={headActions}
          intro={
            <>
              <CollectionSeries collection={collection} books={detail.books} refreshKey={refreshKey + reload} onChanged={changed} actions={actions} />
              {collection.kind === "smart" && collection.smart === "favorites" && !search.trim() && (
                <FavouriteRows books={detail.books} series={series} refreshKey={refreshKey + reload} actions={actions} onOpenSeries={onOpenSeries} />
              )}
            </>
          }
          search={search}
          refreshKey={refreshKey + reload}
          onBack={onBack}
          onClearSearch={onClearSearch}
          onOpenBook={onOpenBook}
          onOpenSeries={onOpenSeries}
          onChanged={changed}
          removeFromCollection={actions.removeFromCollection}
        />
        {addDialog}
      </>
    );
  }

  return (
    <div className="collection-view">
      <header className="library-head collection-head">
        <div className="library-title-row">
          <div className="collection-title">
            <BackLink onBack={onBack} />
            <h1 className="library-title" {...holdForMenu(name, () => menu)}>{name}</h1>
          </div>
        </div>
        <div className="collection-head-actions" data-item-menu>
          <span className="collection-count muted">{bookCount(detail.books.length)}</span>
          {collection.kind === "series" && (
            <SeriesHeart
              name={collection.name}
              favourite={isFavouriteSeries(collection.name, favourites.series)}
              onChange={(on) => void setSeriesFavourite(collection.name, on).catch((e: unknown) => toast(String(e).replace(/^Error: /, "")))}
            />
          )}
          {own && (
            <button type="button" className="btn btn-primary" onClick={() => setAdding(true)}>
              <span aria-hidden>+</span> Add books
            </button>
          )}
          {menu.length > 0 && <Menu label={`More for ${name}`} trigger={<Icon name="more" />} items={menu} className="icon-btn" />}
        </div>
      </header>

      {(own?.kind === "reading_list" || readSwitch || tools || detail.books.length > 0) && (
      <div className="collection-view-tools">
        {own?.kind === "reading_list" && <p className="muted">Use the arrows to change the order.</p>}
        {readSwitch && (
          <PageSwitch
            label="Which books"
            value={ended}
            options={[
              { value: "read", label: "Finished" },
              { value: "dropped", label: "Dropped" },
            ]}
            onChange={setEnded}
          />
        )}
        {tools && (
          // Sort, Filter and Series, as in the Archive. The
          // top bar's search box searches only this compendium (embre, 4 December).
          <div className="library-toolbar is-compact compendium-toolbar">
            <div className="toolbar-controls">
              <div className="toolbar-group" role="group" aria-label="Sort and filter">
                <Menu
                  label={`Sort by ${sortOptions.find((o) => o.value === sort)?.label ?? ""}${reverse ? ", reversed" : ""}`}
                  className="toolbar-button"
                  trigger={
                    <>
                      <SortIcon reversed={reverse} className="toolbar-icon" />
                      <Icon name="chevronDown" size={12} className="toolbar-chevron" />
                    </>
                  }
                  items={() =>
                    sortEntries(
                      sortOptions.map((o) => ({ value: o.value, label: o.value === "own" && collection.kind === "series" ? "Series order" : o.label })),
                      sort,
                      reverse,
                      (next, turned) => {
                        setSort(next);
                        setReverse(turned);
                        saveSort(key, next, turned);
                      },
                    )
                  }
                />
                {!readSwitch && (
                  <Menu
                    label="Filter"
                    className={`toolbar-button${filtered ? " is-on" : ""}`}
                    trigger={
                      <>
                        <Icon name="filter" size={16} />
                        {filtered > 0 && <span className="tab-count num">{filtered}</span>}
                      </>
                    }
                    items={() => [
                      { heading: "Type" },
                      ...KIND_OPTIONS.map((o) => ({ label: o.label, checked: filter.kinds.includes(o.value), onSelect: () => setFilter({ ...filter, kinds: flip(filter.kinds, o.value) }) })),
                      { heading: "Progress" },
                      ...stageOptions(device).map((o) => ({ label: o.label, checked: filter.stages.includes(o.value), onSelect: () => setFilter({ ...filter, stages: flip(filter.stages, o.value) }) })),
                      ...(filtered ? ["divider" as const, { label: "Clear filters", icon: "close" as const, onSelect: () => setFilter(NO_FILTER) }] : []),
                    ]}
                  />
                )}
              </div>
              {canStack && !narrow && <SeriesSwitch grouping={grouping} onChange={changeGrouping} />}
            </div>
          </div>
        )}
        {/* Phones: layout and series grouping in the View sheet (12 December update plan). */}
        {narrow && (own?.kind !== "reading_list" && detail.books.length > 0 || canStack) && (
          <ViewButton
            layouts={own?.kind !== "reading_list" && detail.books.length > 0
              ? [{ value: "grid" as const, label: "Grid", icon: "grid" as const }, { value: "list" as const, label: "List", icon: "list" as const }]
              : []}
            layout={layout}
            onLayout={setLayout}
            grouping={canStack ? grouping : undefined}
            onGrouping={canStack ? changeGrouping : undefined}
          />
        )}
        {!narrow && own?.kind !== "reading_list" && detail.books.length > 0 && (
          <div className="layout-switch" role="radiogroup" aria-label="Layout">
            {(
              [
                // "Grid" (embre, 11 December; it was Covers).
                ["grid", "Grid", "grid"],
                ["list", "List", "list"],
              ] as const
            ).map(([value, label, icon]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={layout === value}
                aria-label={label}
                title={label}
                className={layout === value ? "is-active" : undefined}
                onClick={() => setLayout(value)}
              >
                <Icon name={icon} size={16} />
              </button>
            ))}
          </div>
        )}
      </div>
      )}

      <CollectionSeries collection={collection} books={detail.books} refreshKey={refreshKey + reload} onChanged={changed} actions={actions} />
      {collection.kind === "smart" && collection.smart === "favorites" && !narrowed && (
        <FavouriteRows books={detail.books} series={series} refreshKey={refreshKey + reload} actions={actions} onOpenSeries={onOpenSeries} />
      )}

      {books.length === 0 && detail.books.length > 0 ? (
        <div className="library-empty">
          {narrowed ? (
            <>
              <h2>No books match</h2>
              <button type="button" className="btn" onClick={() => (onClearSearch(), setFilter(NO_FILTER))}>Show every book</button>
            </>
          ) : (
            <h2>{ended === "dropped" ? "No dropped books" : "No finished books yet"}</h2>
          )}
        </div>
      ) : detail.books.length === 0 ? (
        <div className="library-empty">
          <h2>No books here yet</h2>
          <p className="muted">
            {own
              ? "Add books with the button above, or from any book's … menu."
              : c?.rules
                ? "No books match its rules yet. They appear here by themselves when one does."
                : "Books appear here by themselves as you read."}
          </p>
        </div>
      ) : own?.kind === "reading_list" ? (
        <ol className="reading-list">
          {/* The top-bar search narrows the list; each keeps its place number and moves in the whole list. */}
          {books.map((b) => [b, detail.books.indexOf(b)] as const).map(([b, i]) => (
            <li key={b.id} className="reading-row" {...bookContextMenu(b, actions, detail.books)}>
              <span className="reading-number">{i + 1}</span>
              <button type="button" className="reading-open" onClick={() => clickBook(b, actions)}>
                <BookCover book={b} size="s" />
                <span className="reading-text">
                  <span className="reading-title">{b.title}</span>
                  <span className="reading-author">{authorLine(b.authors)}</span>
                </span>
              </button>
              <span className="reading-status">
                {b.status === "read" || b.status === "dropped" ? (
                  <span className="muted">{b.status === "read" ? "Finished" : "Dropped"}</span>
                ) : b.status === "in_progress" ? (
                  <span className="progress-line">
                    <ProgressBar value={b.totalProgression} />
                    <span className="num">{percent(b.totalProgression)}</span>
                  </span>
                ) : (
                  <span className="muted">Not started</span>
                )}
              </span>
              <span className="reading-move">
                <button type="button" className="icon-btn icon-btn-s" aria-label={`Move ${b.title} up`} disabled={i === 0} onClick={() => move(b, i - 1)}>
                  <Icon name="chevronUp" size={16} />
                </button>
                <button
                  type="button"
                  className="icon-btn icon-btn-s"
                  aria-label={`Move ${b.title} down`}
                  disabled={i === detail.books.length - 1}
                  onClick={() => move(b, i + 1)}
                >
                  <Icon name="chevronDown" size={16} />
                </button>
              </span>
              <BookMore book={b} actions={actions} around={detail.books} className="icon-btn icon-btn-s" size={16} />
              <button
                type="button"
                className="icon-btn icon-btn-s"
                aria-label={`Remove ${b.title} from ${own.name}`}
                title="Remove from this list"
                onClick={() => actions.removeFromCollection?.remove(b)}
              >
                <Icon name="close" size={16} />
              </button>
            </li>
          ))}
        </ol>
      ) : layout === "grid" ? (
        <BookGrid
          books={books}
          actions={actions}
          showStatus={collection.kind === "series"}
          inSeries={collection.kind === "series" ? collection.name : undefined}
          seriesCounts={canStack && grouping !== "individual" ? stacks.counts : undefined}
          onOpenSeries={canStack ? toggleFan : undefined}
          fan={canStack ? fanOf : undefined}
        />
      ) : (
        <BookList
          books={books}
          actions={actions}
          inSeries={collection.kind === "series" ? collection.name : undefined}
          seriesCounts={canStack && grouping !== "individual" ? stacks.counts : undefined}
          onOpenSeries={canStack ? toggleFan : undefined}
          fan={canStack ? fanOf : undefined}
        />
      )}

      {adding && own && (
        <AddBooksDialog
          collectionName={own.name}
          already={new Set(detail.books.map((b) => b.id))}
          onCancel={() => setAdding(false)}
          onAdd={(ids) =>
            api.addToCollection(own.id, ids).then(
              () => {
                setAdding(false);
                toast(`Added ${bookCount(ids.length)} to ${own.name}.`);
                changed();
              },
              (e: unknown) => toast(String(e)),
            )
          }
        />
      )}
    </div>
  );
}

function BackLink({ onBack }: { onBack: () => void }) {
  return (
    <button type="button" className="icon-btn collection-back" aria-label="Back to Compendium" title="Back to Compendium" onClick={onBack}>
      <Icon name="chevronLeft" size={20} />
    </button>
  );
}

/** Picking books from the library to add to a collection. */
function AddBooksDialog({
  collectionName,
  already,
  onAdd,
  onCancel,
}: {
  collectionName: string;
  already: Set<string>;
  onAdd: (bookIds: string[]) => void;
  onCancel: () => void;
}) {
  const [search, setSearch] = useState("");
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());

  useEffect(() => {
    let current = true;
    const t = setTimeout(() => {
      api
        .getLibrary({ shelf: "all", sort: "title", search: search.trim() || null, formats: [], location: null, page: 0, pageSize: 200 })
        .then((page) => current && setBooks(page.books), () => current && setBooks([]));
    }, 150);
    return () => {
      current = false;
      clearTimeout(t);
    };
  }, [search]);

  const pickRange = useRangePick();
  const toggle = (id: string, shift = false) =>
    // Worked out here, not in the state updater, which React may run twice.
    setPicked(pickRange(picked, (books ?? []).filter((b) => !already.has(b.id)).map((b) => b.id), id, shift));

  return (
    <Dialog className="dialog add-books-dialog" aria-label={`Add books to ${collectionName}`} onClose={onCancel}>
      <h2>Add books to {collectionName}</h2>
      <label className="search add-books-search">
        <Icon name="search" size={16} />
        <SearchBox autoFocus placeholder="Search your library…" value={search} onValue={setSearch} aria-label="Search your library" />
      </label>
      <ul className="add-books-list">
        {books === null ? (
          <li className="library-loading" aria-busy="true" />
        ) : books.length === 0 ? (
          <li className="muted">No books match.</li>
        ) : (
          books.map((b) => {
            const inIt = already.has(b.id);
            return (
              <li key={b.id}>
                <label className={`add-book${inIt ? " is-in" : ""}`}>
                  <input type="checkbox" checked={inIt || picked.has(b.id)} disabled={inIt} onChange={(e) => toggle(b.id, withShift(e))} />
                  <BookCover book={b} size="s" />
                  <span className="add-book-text">
                    <span className="add-book-title">{b.title}</span>
                    <span className="muted">{inIt ? "Already in this collection" : authorLine(b.authors)}</span>
                  </span>
                </label>
              </li>
            );
          })
        )}
      </ul>
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={picked.size === 0} onClick={() => onAdd([...picked])}>
          {picked.size ? `Add ${bookCount(picked.size)}` : "Add books"}
        </button>
      </div>
    </Dialog>
  );
}
