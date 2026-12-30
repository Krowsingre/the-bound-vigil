// The Book details page: everything about one book, with its details in their
// layers (your edits, fetched online, the book's own) and ways to change them.

import { authorName } from "../lib/authorNames";
import { useDownloadsChanging } from "../library/cloudDownloads";
import { useEffect, useMemo, useState } from "react";
import { api, isAndroid, isApp, isIOS } from "../api";
import type { BookCovers, BookDetails, BookFile, DetailField, DetailFieldName } from "../api/types";
import { askAddToCollection } from "../collections/AddToCollection";
import { useAppSettings } from "../settings/appSettings";
import { compactBookMenu, openContextMenuAt, type BookMenuContent } from "../components/ContextMenu";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry, type MenuItem } from "../components/Menu";
import { ProgressBar } from "../components/ProgressBar";
import { StarRating } from "../components/StarRating";
import { useToast } from "../components/Toast";
import { bookMenu, bookMenuParts, makeBookActions } from "../home/bookActions";
import { menuCase } from "../components/menuCase";
import { detailsKindOf, effective, groupPlaces, isList, labelFor, listOf, placesOf, placesWords } from "../lib/details";
import { formatLength, formatLabel, isAudio, isDocument, kindOf } from "../lib/queryBooks";
import { formatBytes } from "../settings/controls";
import { askFetchDetails, askOpenOnline, showInLibrary, type AroundList } from "./openDetails";
import { canOpenOnline } from "./OpenOnline";
import { EditableDetail, EditableSeries, EditableTags } from "./InlineEdit";
import { FormatsRow } from "./FormatsRow";
import { LocationsRow } from "./LocationsRow";
import { PairRow } from "./PairRow";
import { FindAlikeRow } from "./FindAlikeRow";
import { SeriesRow } from "./SeriesRow";
import { BookSeriesMatches } from "../library/SeriesMatchesAll";
import { BooksInside, CoverWithArrows, CoversSection } from "./BookCovers";
import { finishedByWords } from "../lib/statusMark";
import { useIPhone } from "../lib/useNarrow";
import { NO_FILTERS } from "../library/libraryView";
import { PhoneFold } from "./PhoneFold";

type Load = { state: "loading" } | { state: "error"; message: string } | { state: "ready"; data: BookDetails };

const SOURCE = { google: "Google Books", openlibrary: "Open Library", audible: "Audible", apple: "Apple Books", hardcover: "Hardcover", musicbrainz: "MusicBrainz", applemusic: "Apple Music", series: "your series list", page: "a web page", file: "the file" } as const;

/** Where a detail's value comes from, when it isn't the book's own. */
function origin(f: DetailField | undefined): string | null {
  if (!f) return null;
  if (f.edited !== null) return "Your edit";
  if (f.fetched !== null && f.fetchedFrom) return `From ${SOURCE[f.fetchedFrom]}`;
  return null;
}

export function BookDetailsPage({
  bookId,
  around,
  refreshKey,
  onBack,
  onOpenBook,
  onOpenCollection,
  onOpenLibrary,
}: {
  bookId: string;
  around?: AroundList;
  refreshKey: number;
  onBack: () => void;
  /** Opens the book; `fileId` picks one of its files when copies are kept together. */
  onOpenBook: (bookId: string, at?: string, fileId?: string) => void;
  onOpenCollection: (id: string) => void;
  /** Shows the Library (or Documents) filtered to one genre. */
  onOpenLibrary: (genre: string, documents: boolean) => void;
}) {
  useDownloadsChanging();
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [reload, setReload] = useState(0);
  const [expandedCover, setExpandedCover] = useState<string | null>(null);
  const { privacy } = useAppSettings().settings;
  useEffect(() => { setExpandedCover(null); }, [bookId, privacy.on]);
  const [resetting, setResetting] = useState(false);
  const iphone = useIPhone();
  const toast = useToast();
  const refresh = () => setReload((n) => n + 1);
  const actions = useMemo(() => makeBookActions(api, toast, () => setReload((n) => n + 1), onOpenBook), [toast, onOpenBook]);

  // "Find on device" (computers only): where this book's file is here.
  const onComputer = !isIOS && !isAndroid;
  const [places, setPlaces] = useState<{ here: string | null; cloud: string | null; service: string | null } | null>(null);
  useEffect(() => {
    if (!onComputer) return;
    let current = true;
    setPlaces(null);
    api.bookFilePlaces(bookId).then((p) => current && setPlaces(p), () => current && setPlaces(null));
    return () => {
      current = false;
    };
  }, [bookId, reload, onComputer]);
  const reveal = (path: string) =>
    isApp ? api.showFolder(path).catch((e: unknown) => toast(String(e))) : toast("This opens File Explorer in the desktop app.");
  const serviceName = (service: string | null) =>
    ({ icloud: "iCloud Drive", dropbox: "Dropbox", onedrive: "OneDrive", gdrive: "Google Drive", mega: "MEGA" } as Record<string, string>)[service ?? ""] ?? "the synced folder";
  const findItems: MenuEntry[] = [
    ...(places?.here ? [{ label: "Find on device", icon: "folder" as const, onSelect: () => void reveal(places.here!) }] : []),
    ...(places?.cloud ? [{ label: `Find in ${serviceName(places.service)}`, icon: "folder" as const, onSelect: () => void reveal(places.cloud!) }] : []),
  ];

  const [files, setFiles] = useState<BookFile[]>([]);
  useEffect(() => {
    let current = true;
    api.bookDetails(bookId).then(
      (data) => current && setLoad({ state: "ready", data }),
      (e: unknown) => current && setLoad({ state: "error", message: String(e) }),
    );
    return () => {
      current = false;
    };
  }, [bookId, refreshKey, reload]);
  useEffect(() => {
    let current = true;
    api.bookFiles(bookId).then(
      (list) => current && setFiles(list),
      () => current && setFiles([]),
    );
    return () => {
      current = false;
    };
  }, [bookId, refreshKey, reload]);

  // Its covers (variants, and the books inside an omnibus).
  const [covers, setCovers] = useState<BookCovers | null>(null);
  useEffect(() => {
    let current = true;
    api.bookCovers(bookId).then(
      (c) => current && setCovers(c),
      () => current && setCovers(null),
    );
    return () => {
      current = false;
    };
  }, [bookId, refreshKey, reload]);

  useEffect(() => {
    document.querySelector(".content")?.scrollTo({ top: 0 });
  }, [bookId]);

  const back = (
    <button type="button" className="details-back view-all" onClick={onBack}>
      <Icon name="arrowLeft" size={16} /> Back
    </button>
  );

  if (load.state === "loading") return <div className="library-loading" aria-busy="true" aria-label="Loading the book" />;
  if (load.state === "error")
    return (
      <div className="book-details">
        {back}
        <div className="library-empty" role="alert">
          <h2>This book couldn't be shown</h2>
          <p className="muted">{load.message}</p>
        </div>
      </div>
    );

  const { book, fields, fileSize, collections, annotations, finishedBy } = load.data;
  const field = (name: DetailFieldName) => fields.find((f) => f.field === name);
  const value = (name: DetailFieldName) => {
    const f = field(name);
    return f ? effective(f) : null;
  };
  const genres = listOf(value("genres"));
  const synopsis = value("synopsis");
  // Any change to the book's information shows the reset (embre, 2 December): its details, and a
  // cover other than its own showing (or its own removed). Translations are kept apart and don't count.
  const coverChanged = !!covers?.groups[0]?.covers.some((c) => c.chosen && !c.original);
  const changed = coverChanged || fields.some((f) => f.edited !== null || (f.fetched !== null && f.fetchedFrom !== "file"));
  const started = book.status === "in_progress" && book.totalProgression;
  // Songs, podcasts and other audio show details of their own (embre, 19 November).
  const kind = detailsKindOf([book]);
  // Every detail Edit details has shows here, empty or not, and edits in place (embre, 3 December).
  const editable: DetailFieldName[] =
    kind === "music"
      ? ["series", "series_index", "disc", "album_artist", "published", "composer"]
      : kind === "spoken"
        ? ["episode", "published"]
        : ["publisher", "published", "language", "isbn", "asin", ...(isAudio(book.format) ? (["narrators"] as const) : [])];
  const facts: [string, string | null, DetailFieldName | null][] = [
    ...(isAudio(book.format) ? ([["Length", formatLength(book.durationMs), null]] as [string, string | null, DetailFieldName | null][]) : []),
    // Several files are listed under Formats instead.
    ["Format", files.length > 1 ? null : formatLabel(book.format), null],
    ["File size", fileSize && files.length <= 1 ? formatBytes(fileSize) : null, null],
    ["Added", new Date(book.addedAt).toLocaleDateString(), null],
    ["Finished", book.finishedAt ? new Date(book.finishedAt).toLocaleDateString() : null, null],
    ["Marked finished by", finishedByWords(finishedBy, book.status === "read"), null],
  ];
  // Said this way when no device or place has noted the book yet.
  const where = book.fileUnavailable
    ? "Upload pending"
    : book.availability === "cloud"
      ? "Cloud only"
      : book.availability === "missing"
        ? "File missing"
        : book.inCloud
          ? "On this device and in the cloud"
          : "On this device";

  const useMobileActions = compactBookMenu();
  const menu = bookMenuParts(book, actions, around);
  const download = menu.download;
  const option = (entry: MenuEntry | null, reloadAfter = false) => {
    if (!entry || typeof entry !== "object" || !("label" in entry)) return null;
    const label = entry.label;
    const contents = <>{entry.icon && <Icon name={entry.icon} size={16} />} {label}</>;
    const run = (item: MenuItem) => {
      item.onSelect?.();
      if (reloadAfter) refresh();
    };
    return entry.submenu ? (
      <Menu key={label} label={label} className="btn btn-quiet" trigger={contents}
        items={entry.submenu.map((sub) => typeof sub === "object" && "label" in sub ? { ...sub, onSelect: () => run(sub) } : sub)} />
    ) : (
      <button key={label} type="button" className={`btn btn-quiet${entry.danger ? " btn-danger-text" : ""}`} disabled={entry.disabled}
        title={entry.hint} onClick={() => run(entry)}>{contents}</button>
    );
  };
  const fileMenu: MenuEntry[] = [...(menu.sharing ? [menu.sharing] : []), ...findItems];
  // The menu's items are capitalised (menuCase), so the page's are too before comparing.
  const onPage = new Set(["Read", "Listen", "View info", "Find info online…", "Open online…", download.label].map(menuCase));
  // More options opens the same menu as right-click (embre, 11 December), without what the page
  // already has a button for; Find on device / in the cloud ride along in its Book tab.
  const offPage = (entry: MenuEntry) => typeof entry !== "object" || !("label" in entry) || !onPage.has(entry.label);
  const pageMenu = (): BookMenuContent => {
    const content = bookMenu(book, actions, around, iphone ? [] : findItems);
    // The page has its own stars, so the menu's Rate Book row stays off it.
    const noStars = (entry: MenuEntry) => typeof entry !== "object" || !("heading" in entry);
    // The iPhone page has no Reset button: it sits in the menu's Book tab (embre, 30 December).
    const reset: MenuEntry[] = iphone && changed ? [{ label: "Reset to the File's Details", icon: "restore", onSelect: () => setResetting(true) }] : [];
    const notOnIPhone = (entry: MenuEntry) => !iphone || typeof entry !== "object" || !("label" in entry) || entry.label !== menuCase("Split screen");
    const bookTab = [...content.book.filter(offPage).filter(notOnIPhone), ...reset];
    const library = content.library.filter(noStars);
    return { ...content, book: bookTab, library, mobileBook: bookTab, mobileLibrary: library,
      desktopFooter: content.desktopFooter.filter(offPage).filter(noStars), footer: content.footer.filter(offPage).filter(noStars) };
  };
  const moreLabel = `More options for ${book.title}`;
  const openMenu = (e: React.MouseEvent<HTMLButtonElement>) => {
    const trigger = e.currentTarget;
    const box = trigger.getBoundingClientRect();
    openContextMenuAt(box.left, box.bottom, moreLabel, [], pageMenu, trigger);
  };
  const readLabel = isAudio(book.format)
    ? started ? "Continue Listening" : book.status === "read" ? "Listen again" : "Listen"
    : started ? "Continue Reading" : book.status === "read" ? "Read again" : "Read";
  const statusWords =
    (book.status === "read" ? "Finished" : book.status === "dropped" ? "Dropped" : book.status === "in_progress" ? "Reading" : "Not started") +
    (book.favorite ? " · Favourite" : "") + (book.wantToRead ? " · Queue Shelf" : "");
  const coverPreview = expandedCover && !privacy.on && (
    <div className="dialog-backdrop book-cover-preview" role="dialog" aria-modal="true" aria-label={"Cover for " + book.title}
      onPointerDown={(event) => { if (event.target === event.currentTarget) setExpandedCover(null); }}
      onKeyDown={(event) => { if (event.key === "Escape") setExpandedCover(null); }}>
      <button type="button" autoFocus aria-label="Close cover preview" onClick={() => setExpandedCover(null)}>
        <img src={expandedCover} alt={book.title} />
      </button>
    </div>
  );
  const openSeriesPage = (name: string) =>
    showInLibrary(kindOf(book.format), {
      ...NO_FILTERS,
      ...(isAudio(book.format) ? { audioType: book.audioType ?? "audiobook" } : {}),
      tab: "all",
      series: [name],
      sort: "series",
    });
  const resetDialog = resetting && (
    <ConfirmDialog
      title="Reset to the file's details?"
      body={`This takes away your edits and the details found online for this ${kind === "music" ? "song" : kind === "spoken" ? "recording" : "book"}, on every device, and brings back the cover it came with. Covers you added stay under Covers, and translations are kept. The file was never changed, so its details come back as they were.`}
      confirm="Reset"
      onCancel={() => setResetting(false)}
      onConfirm={() => {
        setResetting(false);
        api.resetDetails(book.id, true).then(
          () => {
            toast(`“${book.title}” shows the file's details again.`);
            refresh();
          },
          (e: unknown) => toast(`Couldn't reset the details: ${String(e)}`),
        );
      }}
    />
  );

  // The iPhone page (embre's pictures, 30 December): cover beside the title, one
  // big button with ••• beside it, a row of text links, and folding sections.
  if (iphone) {
    const seriesGroups = kind === "music" ? [] : groupPlaces(placesOf(book));
    const shownFiles = files.length ? files : [{ id: book.id, format: book.format, size: fileSize ?? 0, downloaded: true }];
    const formats = [...new Set(shownFiles.map((f) => formatLabel(f.format)))].join(", ");
    return (
      <div className="book-details is-iphone">
        <div className="iphone-book-head" data-item-menu>
          <CoverWithArrows book={book} covers={privacy.on ? null : covers} onExpand={privacy.on ? undefined : setExpandedCover} onChanged={refresh} />
          {coverPreview}
          <div className="iphone-book-info">
            <h1 className="details-title" title={origin(field("title")) ?? undefined}>
              <EditableDetail as="span" bookId={book.id} fields={fields} field="title" label={labelFor("title", kind)} onSaved={refresh} inputClass="details-title-input">
                {book.title}
              </EditableDetail>
            </h1>
            {kind === "book" && value("subtitle") && <p className="details-subtitle">{value("subtitle")}</p>}
            <EditableDetail as="p" className="details-authors" bookId={book.id} fields={fields} field="authors" label={labelFor("authors", kind)} onSaved={refresh} empty="Unknown author">
              {book.authors.map((a) => authorName(a, book.audioType)).join(", ")}
            </EditableDetail>
            {kind === "music" && book.series && (
              <p className="muted">{book.series}{book.seriesIndex != null ? `, track ${book.seriesIndex}` : ""}</p>
            )}
            {seriesGroups.map(({ name, places }) => (
              <button key={name} type="button" className="iphone-book-series" onClick={() => openSeriesPage(name)}>
                {name}
                {places.some((p) => p.number != null || p.after != null) ? ` · ${placesWords(places)}` : ""}
              </button>
            ))}
            <StarRating value={book.rating} size={22} onChange={(r) => actions.setRating(book, r)} />
            <p className="iphone-book-status">{statusWords}</p>
            {started ? (
              <div className="iphone-book-progress">
                <ProgressBar value={book.totalProgression} label={`${Math.round((book.totalProgression ?? 0) * 100)}% read`} />
                <span>{Math.round((book.totalProgression ?? 0) * 100)}% read</span>
              </div>
            ) : null}
          </div>
        </div>
        <div className="iphone-book-actions">
          <button type="button" className="btn btn-primary" onClick={() => actions.open(book)}>{readLabel}</button>
          <button type="button" className="iphone-book-more" aria-label={moreLabel} title={moreLabel} aria-haspopup="dialog" onClick={openMenu}>
            <Icon name="more" size={22} />
          </button>
        </div>
        <div className="iphone-book-links">
          <button type="button" onClick={() => askFetchDetails(book, undefined, around)}>Find info online</button>
          {canOpenOnline() && kind !== "music" && (
            <button type="button" onClick={() => askOpenOnline({ title: book.title, authors: book.authors, asin: value("asin"), book: { id: book.id, title: book.title } })}>
              Open online
            </button>
          )}
          <button type="button" disabled={download.disabled} title={download.hint} onClick={download.onSelect}>{download.label}</button>
        </div>

        {kind !== "music" && (
          <section className="details-section iphone-description">
            <h2>Description</h2>
            <EditableDetail className="details-synopsis" bookId={book.id} fields={fields} field="synopsis" label="Description" long onSaved={refresh}
              empty={<>Add a description, or{" "}<button type="button" className="view-all" onClick={() => askFetchDetails(book, undefined, around)}>find one online</button></>}>
              {(synopsis ?? "").split(/\n{2,}/).map((p, i) => <p key={i}>{p}</p>)}
            </EditableDetail>
          </section>
        )}

        {seriesGroups.length > 0 && (
          <PhoneFold title="Series" summary={seriesGroups.map((g) => g.name).join(", ")}>
            {seriesGroups.map(({ name }) => (
              <SeriesRow key={name} name={name} author={book.authors[0] ?? ""} bookId={book.id} refreshKey={refreshKey + reload} titled phone actions={actions} />
            ))}
          </PhoneFold>
        )}
        {/* Series it might be in, whether or not it has one already. */}
        {kind !== "music" && <BookSeriesMatches book={book} onChanged={refresh} actions={actions} />}

        <PhoneFold title="Details">
          <dl className="details-facts phone-facts">
            {kind !== "spoken" && (
              <div>
                <dt>{labelFor("genres", kind)}</dt>
                <EditableDetail as="dd" bookId={book.id} fields={fields} field="genres" label={labelFor("genres", kind)} onSaved={refresh}>
                  {genres.join(", ")}
                  {origin(field("genres")) && <span className="details-origin">{origin(field("genres"))}</span>}
                </EditableDetail>
              </div>
            )}
            {editable.map((name) => (
              <div key={name}>
                <dt>{labelFor(name, kind)}</dt>
                <EditableDetail as="dd" bookId={book.id} fields={fields} field={name} label={labelFor(name, kind)} onSaved={refresh}>
                  {isList(name) ? listOf(value(name)).join(", ") : value(name)}
                  {origin(field(name)) && <span className="details-origin">{origin(field(name))}</span>}
                </EditableDetail>
              </div>
            ))}
            {facts
              .filter(([label, v]) => v && label !== "Format" && label !== "File size")
              .map(([label, v]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{v}</dd>
                </div>
              ))}
            {kind !== "music" && <PairRow book={book} refreshKey={refreshKey + reload} />}
            {menu.audioType && <div><dt>Audio format</dt><dd>{option(menu.audioType)}{option(menu.ungroup)}</dd></div>}
            <FindAlikeRow bookId={book.id} refreshKey={refreshKey + reload} />
          </dl>
        </PhoneFold>

        <PhoneFold title="Files & locations" summary={formats}>
          <h3 className="phone-fold-sub">Files</h3>
          <ul className="phone-files">
            {shownFiles.map((f) => (
              <li key={f.id}>
                <span className="phone-file-badge">{formatLabel(f.format)}</span>
                <span className="phone-file-name">{book.title}</span>
                {f.size ? <span className="muted">{formatBytes(f.size)}</span> : null}
              </li>
            ))}
          </ul>
          <dl className="phone-locations">
            <LocationsRow bookId={book.id} refreshKey={refreshKey + reload} fallback={where} />
            {files.length > 1 && <FormatsRow bookId={book.id} files={files} onOpen={(fileId) => onOpenBook(book.id, undefined, fileId)} onChanged={refresh} />}
          </dl>
          <p className="muted">{where}</p>
        </PhoneFold>

        {covers && !privacy.on && (
          <PhoneFold title="Covers">
            <CoversSection book={book} covers={covers} onChanged={refresh} />
          </PhoneFold>
        )}
        {covers?.omnibus && (
          <PhoneFold title="Books inside">
            <BooksInside book={book} covers={covers} onChanged={refresh} hidePictures={privacy.on} />
          </PhoneFold>
        )}

        <PhoneFold title="Tags and collections">
          <h3 className="phone-fold-sub">Tags</h3>
          <EditableTags bookId={book.id} tags={book.tags} onSaved={refresh} />
          <h3 className="phone-fold-sub">Collections</h3>
          <div className="details-chips">
            {collections.map((c) => (
              <button key={c.id} type="button" className="tag-chip phone-collection-chip" onClick={() => onOpenCollection(c.id)}>{c.name}</button>
            ))}
          </div>
          <button type="button" className="view-all" onClick={() => askAddToCollection(book)}>+ Add to a collection</button>
          <p className="muted phone-annotations">
            {annotations ? `${annotations} ${annotations === 1 ? "highlight or note" : "highlights and notes"}` : "No highlights or notes yet."}
          </p>
        </PhoneFold>
        {resetDialog}
      </div>
    );
  }

  return (
    <div className="book-details">
      {back}
      <div className="details-layout">
        <aside className="details-side" data-item-menu>
          <CoverWithArrows book={book} covers={privacy.on ? null : covers} onExpand={privacy.on ? undefined : setExpandedCover} onChanged={refresh} />
          {expandedCover && !privacy.on && (
            <div className="dialog-backdrop book-cover-preview" role="dialog" aria-modal="true" aria-label={"Cover for " + book.title}
              onPointerDown={(event) => { if (event.target === event.currentTarget) setExpandedCover(null); }}
              onKeyDown={(event) => { if (event.key === "Escape") setExpandedCover(null); }}>
              <button type="button" autoFocus aria-label="Close cover preview" onClick={() => setExpandedCover(null)}>
                <img src={expandedCover} alt={book.title} />
              </button>
            </div>
          )}
          <button type="button" className="btn btn-primary btn-wide" onClick={() => actions.open(book)}>
            <Icon name="play" size={16} />{" "}
            {isAudio(book.format)
              ? started
                ? "Continue Listening"
                : book.status === "read"
                  ? "Listen again"
                  : "Listen"
              : started
                ? "Continue Reading"
                : book.status === "read"
                  ? "Read again"
                  : "Read"}
          </button>
          {started ? (
            <ProgressBar value={book.totalProgression} label={`${Math.round((book.totalProgression ?? 0) * 100)}% read`} />
          ) : null}
          <div className="details-side-actions">
            <button type="button" className="btn btn-quiet" onClick={() => askFetchDetails(book, undefined, around)}>
              <Icon name="search" size={16} /> Find info online
            </button>
            {/* Open online (embre, 26 December): tick sources, each opens in a Nexus tab for this book. */}
            {canOpenOnline() && kind !== "music" && (
              <button type="button" className="btn btn-quiet" onClick={() => askOpenOnline({ title: book.title, authors: book.authors, asin: value("asin"), book: { id: book.id, title: book.title } })}>
                <Icon name="globe" size={16} /> Open online
              </button>
            )}
            {changed && (
              <button type="button" className="btn btn-quiet" onClick={() => setResetting(true)}>
                <Icon name="restore" size={16} /> Reset to the file's details
              </button>
            )}
            {/* Download or Remove download: always just before More options (embre, 3 December). */}
            <button type="button" className="btn btn-quiet" disabled={download.disabled} title={download.hint} onClick={download.onSelect}>
              {download.icon && <Icon name={download.icon} size={16} />} {download.label}
            </button>
            {useMobileActions ? <>{option(menu.translate)}{fileMenu.map((entry) => option(entry))}{option(menu.remove)}</> : (
              <button type="button" className="btn btn-quiet details-more" aria-label={moreLabel} title={moreLabel} aria-haspopup="dialog"
                onClick={(e) => {
                  const trigger = e.currentTarget;
                  const box = trigger.getBoundingClientRect();
                  openContextMenuAt(box.left, box.bottom, moreLabel, [], pageMenu, trigger);
                }}>
                <Icon name="more" size={16} /> More options
              </button>
            )}
          </div>
        </aside>

        <div className="details-main">
          <header className="details-head">
            <div>
              <h1 className="details-title" title={origin(field("title")) ?? undefined}>
                <EditableDetail as="span" bookId={book.id} fields={fields} field="title" label={labelFor("title", kind)} onSaved={refresh} inputClass="details-title-input">
                  {book.title}
                </EditableDetail>
              </h1>
              {kind === "book" && (
                <EditableDetail as="p" className="details-subtitle" bookId={book.id} fields={fields} field="subtitle" label={labelFor("subtitle", kind)} onSaved={refresh} empty="Add subtitle">
                  {value("subtitle")}
                  {origin(field("subtitle")) && <span className="details-origin">{origin(field("subtitle"))}</span>}
                </EditableDetail>
              )}
              <EditableDetail as="p" className="details-authors" bookId={book.id} fields={fields} field="authors" label={labelFor("authors", kind)} onSaved={refresh} empty="Unknown author">
                {book.authors.map((a) => authorName(a, book.audioType)).join(", ")}
              </EditableDetail>
              {kind === "music" && book.series && (
                <p className="muted">
                  {book.series}
                  {book.seriesIndex != null ? `, track ${book.seriesIndex}` : ""}
                </p>
              )}
              {kind !== "music" && (
                <EditableSeries bookId={book.id} fields={fields} onSaved={refresh}>
                  {groupPlaces(placesOf(book)).map(({ name, places }) => (
                    <p key={name} className="muted">
                      {name}
                      {places.some((p) => p.number != null || p.after != null) ? `, ${placesWords(places).toLowerCase()}` : ""}
                    </p>
                  ))}
                </EditableSeries>
              )}
              {useMobileActions && <div className="details-chips">
                {option(menu.edit)}
                {menu.go?.submenu?.map((entry) => {
                  if (typeof entry !== "object" || !("label" in entry)) return null;
                  return option({ ...entry, label: `Go to ${entry.label.toLowerCase()}`, icon: "arrowRight" });
                })}
              </div>}
            </div>
          </header>

          <div className="details-rating">
            <StarRating value={book.rating} size={22} onChange={(r) => actions.setRating(book, r)} />
            <span className="muted">
              {book.status === "read" ? "Finished" : book.status === "dropped" ? "Dropped" : book.status === "in_progress" ? "Reading" : "Not started"}
              {book.favorite && " · Favourite"}
              {book.wantToRead && " · Queue Shelf"}
            </span>
          </div>

          {kind !== "spoken" && (
            <EditableDetail className="details-chips" bookId={book.id} fields={fields} field="genres" label={labelFor("genres", kind)} onSaved={refresh} empty={`Add ${labelFor("genres", kind).toLowerCase()}`}>
              {genres.map((g) => (
                <button
                  key={g}
                  type="button"
                  className="tag-chip tag-chip-add"
                  title={`Show ${g} books`}
                  onClick={() => onOpenLibrary(g, isDocument(book.format))}
                >
                  {g}
                </button>
              ))}
              {origin(field("genres")) && <span className="details-origin">{origin(field("genres"))}</span>}
            </EditableDetail>
          )}

          {kind !== "music" && (
            <section className="details-section">
              <h2>
                Description
                {origin(field("synopsis")) && <span className="details-origin">{origin(field("synopsis"))}</span>}
              </h2>
              <EditableDetail
                className="details-synopsis"
                bookId={book.id}
                fields={fields}
                field="synopsis"
                label="Description"
                long
                onSaved={refresh}
                empty={
                  <>
                    Add a description, or{" "}
                    <button type="button" className="view-all" onClick={() => askFetchDetails(book, undefined, around)}>
                      find one online
                    </button>
                  </>
                }
              >
                {(synopsis ?? "").split(/\n{2,}/).map((p, i) => (
                  <p key={i}>{p}</p>
                ))}
              </EditableDetail>
            </section>
          )}

          <section className="details-section">
            <h2>Details</h2>
            <dl className="details-facts">
              {editable.map((name) => {
                const shown = value(name);
                return (
                  <div key={name}>
                    <dt>{labelFor(name, kind)}</dt>
                    <EditableDetail as="dd" bookId={book.id} fields={fields} field={name} label={labelFor(name, kind)} onSaved={refresh}>
                      {isList(name) ? listOf(shown).join(", ") : shown}
                      {origin(field(name)) && <span className="details-origin">{origin(field(name))}</span>}
                    </EditableDetail>
                  </div>
                );
              })}
              {facts
                .filter(([, v]) => v)
                .map(([label, v, name]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>
                      {v}
                      {name && origin(field(name)) && <span className="details-origin">{origin(field(name))}</span>}
                    </dd>
                  </div>
                ))}
              <LocationsRow bookId={book.id} refreshKey={refreshKey + reload} fallback={where} />
              {files.length > 1 && <FormatsRow bookId={book.id} files={files} onOpen={(fileId) => onOpenBook(book.id, undefined, fileId)} onChanged={refresh} />}
              {kind !== "music" && <PairRow book={book} refreshKey={refreshKey + reload} />}
              {useMobileActions && menu.audioType && <div><dt>Audio format</dt><dd>{option(menu.audioType)}{option(menu.ungroup)}</dd></div>}
              <FindAlikeRow bookId={book.id} refreshKey={refreshKey + reload} />
            </dl>
          </section>

          {covers?.omnibus && <BooksInside book={book} covers={covers} onChanged={refresh} hidePictures={privacy.on} />}

          {kind !== "music" && groupPlaces(placesOf(book)).map(({ name }, _, all) => (
            <SeriesRow key={name} name={name} author={book.authors[0] ?? ""} bookId={book.id} refreshKey={refreshKey + reload} titled={all.length > 1} actions={actions} />
          ))}
          {kind !== "music" && <BookSeriesMatches book={book} onChanged={refresh} actions={actions} />}

          {covers && !privacy.on && <CoversSection book={book} covers={covers} onChanged={refresh} />}

          <section className="details-section">
            <h2>Tags and collections</h2>
            <EditableTags bookId={book.id} tags={book.tags} onSaved={refresh} />
            <div className="details-chips">
              {collections.map((c) => (
                <button key={c.id} type="button" className="tag-chip tag-chip-add" onClick={() => onOpenCollection(c.id)}>
                  <Icon name="collections" size={12} /> {c.name}
                </button>
              ))}
              <button type="button" className="view-all" onClick={() => askAddToCollection(book)}>
                Add to a collection
              </button>
            </div>
            {useMobileActions && <div className="details-chips">
              {menu.organize.map((entry) => option(entry))}
              {option(menu.watch, true)}
              {option(menu.hide)}
              {option(menu.ignore, true)}
            </div>}
            <p className="muted">
              {annotations
                ? `${annotations} ${annotations === 1 ? "highlight or note" : "highlights and notes"}`
                : "No highlights or notes yet."}
            </p>
          </section>
        </div>
      </div>

      {resetting && (
        <ConfirmDialog
          title="Reset to the file's details?"
          body={`This takes away your edits and the details found online for this ${kind === "music" ? "song" : kind === "spoken" ? "recording" : "book"}, on every device, and brings back the cover it came with. Covers you added stay under Covers, and translations are kept. The file was never changed, so its details come back as they were.`}
          confirm="Reset"
          onCancel={() => setResetting(false)}
          onConfirm={() => {
            setResetting(false);
            api.resetDetails(book.id, true).then(
              () => {
                toast(`“${book.title}” shows the file's details again.`);
                refresh();
              },
              (e: unknown) => toast(`Couldn't reset the details: ${String(e)}`),
            );
          }}
        />
      )}
    </div>
  );
}
