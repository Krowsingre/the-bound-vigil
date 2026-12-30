import { authorName } from "../lib/authorNames";
import { SortIcon, sortEntries } from "../components/SortIcon";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { groupPlaces, placesOf, placesWords } from "../lib/details";
import { useAppSettings } from "../settings/appSettings";
import type { Annotation, BookPreview, HighlightColor, ReaderBook, StatusMark } from "../api/types";
import { api } from "../api";
import { BookCover } from "../components/BookCover";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { ProgressBar } from "../components/ProgressBar";
import { StarRating } from "../components/StarRating";
import { authorLine, percent, relativeTime } from "../lib/format";
import { finishedByWords } from "../lib/statusMark";
import {
  annotationPage,
  counts,
  filterAnnotations,
  isBookmark,
  type AnnotationFilter,
  type AnnotationSort,
} from "./annotations";
import { formatNumber, formatPage, type ContentsEntry, type PagePosition } from "./pages";
import { HIGHLIGHT_COLORS, highlightHex } from "./settings";
import { SearchBox } from "../components/SearchBox";

export interface AnnotationHandlers {
  onGo: (a: Annotation) => void;
  onEditNote: (a: Annotation) => void;
  onRecolor: (a: Annotation, color: HighlightColor) => void;
  onDelete: (a: Annotation) => void;
  onCopy: (a: Annotation) => void;
}

function annotationMenu(a: Annotation, h: AnnotationHandlers): MenuEntry[] {
  const entries: MenuEntry[] = [{ label: "Go to", icon: "arrowRight", onSelect: () => h.onGo(a) }];
  if (!isBookmark(a)) {
    entries.push(
      { label: a.note ? "Edit note" : "Add a note", icon: "edit", onSelect: () => h.onEditNote(a) },
      "divider",
      ...HIGHLIGHT_COLORS.map((c) => ({
        label: c.label,
        checked: (a.color ?? "rose") === c.value,
        onSelect: () => h.onRecolor(a, c.value),
      })),
      "divider",
      { label: "Copy text", icon: "copy", onSelect: () => h.onCopy(a) },
    );
  }
  entries.push({ label: "Delete", icon: "trash", danger: true, onSelect: () => h.onDelete(a) });
  return entries;
}

function Where({ a, totalPages }: { a: Annotation; totalPages: number }) {
  const page = annotationPage(a, totalPages);
  return (
    <p className="ann-where">
      {page !== null && <span>Page {formatNumber(page)}</span>}
      {a.locator.chapter && <span>{a.locator.chapter}</span>}
      {a.locator.format && <span>Marked in the {a.locator.format.toUpperCase()}</span>}
    </p>
  );
}

/** One highlight, note or bookmark in a list. */
export function AnnotationItem({
  a,
  totalPages,
  handlers,
  compact = false,
}: {
  a: Annotation;
  totalPages: number;
  handlers: AnnotationHandlers;
  compact?: boolean;
}) {
  const bookmark = isBookmark(a);
  return (
    <li className={`ann${compact ? " ann-compact" : ""}`} style={{ ["--ann-color" as string]: bookmark ? "var(--text-muted)" : highlightHex(a.color) }}>
      <div className="ann-row">
        <button type="button" className="ann-open" onClick={() => handlers.onGo(a)}>
          {bookmark ? (
            <span className="ann-bookmark">
              <Icon name="bookmark" size={14} filled /> {a.excerpt || "Bookmark"}
            </span>
          ) : (
            <q className="ann-quote">{a.excerpt}</q>
          )}
        </button>
        {!compact && (
          <Menu label={bookmark ? "Bookmark options" : "Highlight options"} trigger={<Icon name="more" size={16} />} items={annotationMenu(a, handlers)} className="icon-btn icon-btn-s" />
        )}
      </div>
      <Where a={a} totalPages={totalPages} />
      {a.note && (
        <div className="ann-note">
          <p className="ann-note-head">
            <Icon name="note" size={14} /> My note <span>{relativeTime(a.updatedAt)}</span>
          </p>
          <p className="ann-note-body">{a.note}</p>
          {!compact && (
            <button type="button" className="btn btn-quiet btn-s" onClick={() => handlers.onEditNote(a)}>
              Edit note
            </button>
          )}
        </div>
      )}
    </li>
  );
}

function EmptyList({ children }: { children: React.ReactNode }) {
  return <p className="panel-empty">{children}</p>;
}

/** The cover, title, author and how far through: atop Contents on phones, atop Info on computers. */
export function BookSummary({ book, fraction, position, previouslyOpenedAt }: {
  book: BookPreview;
  fraction: number | null;
  position: PagePosition | null;
  previouslyOpenedAt: string | null;
}) {
  return (
    <div className="reader-book">
      <ExpandableCover book={book} />
      <div className="reader-book-text">
        <h2>{book.title}</h2>
        <p className="reader-book-author">{authorLine(book.authors)}</p>
        <ProgressBar value={fraction ?? 0} />
        <p className="reader-book-meta">{percent(fraction)} complete</p>
        <p className="reader-book-meta">
          <Icon name="clock" size={15} />
          {previouslyOpenedAt ? `Last opened ${relativeTime(previouslyOpenedAt)}` : "First time reading"}
        </p>
        {position && (
          <p className="reader-book-meta">
            <Icon name="bookmark" size={15} />
            {formatPage(position)}
          </p>
        )}
      </div>
    </div>
  );
}

/** The computer's left panel: Contents or Bookmarks. */
export type LeftTab = "contents" | "bookmarks";
const LEFT_TABS = [["contents", "Contents"], ["bookmarks", "Bookmarks"]] as const;

/** The book's bookmarks, newest place last. */
function BookmarkList({ annotations, totalPages, handlers }: { annotations: Annotation[]; totalPages: number; handlers: AnnotationHandlers }) {
  const bookmarks = useMemo(() => filterAnnotations(annotations, "bookmarks", "position"), [annotations]);
  return bookmarks.length ? (
    <ul className="ann-list reader-right-list">
      {bookmarks.map((a) => <AnnotationItem key={a.id} a={a} totalPages={totalPages} handlers={handlers} />)}
    </ul>
  ) : <EmptyList>The bookmark button at the top marks the page you're on.</EmptyList>;
}

/**
 * Book, progress and contents, on the left (phones). On a computer (`wide`)
 * it holds Contents | Bookmarks and the list gets the panel's whole height;
 * the book's details are under Info on the right.
 */
export function LeftPanel({
  book,
  fraction,
  position,
  previouslyOpenedAt,
  entries,
  currentId,
  revealRequest,
  onGoHref,
  wide,
  onClose,
}: {
  /** iPads: an X that closes the card. */
  onClose?: () => void;
  book: BookPreview;
  fraction: number | null;
  position: PagePosition | null;
  previouslyOpenedAt: string | null;
  entries: ContentsEntry[];
  currentId: string | null;
  /** Repeated requests to show Contents reveal its current entry again. */
  revealRequest: number;
  onGoHref: (href: string) => void;
  /** Computers and sideways iPads: tabs for Contents and Bookmarks. */
  wide?: { tab: LeftTab; onTab: (tab: LeftTab) => void; annotations: Annotation[]; totalPages: number; handlers: AnnotationHandlers };
}) {
  const current = entries.find((e) => e.id === currentId);
  const disclosureKey = `tbv.contents.expanded.${book.id}`;
  const [remembered, setRemembered] = useState<Set<string>>(() => {
    try {
      const saved: unknown = JSON.parse(localStorage.getItem(disclosureKey) ?? "[]");
      return new Set(Array.isArray(saved) ? saved.filter((id): id is string => typeof id === "string") : []);
    } catch { return new Set(); }
  });
  const [open, setOpen] = useState<Set<string>>(() => new Set([...remembered, ...(current?.parents ?? [])]));
  const body = useRef<HTMLDivElement>(null);
  const activeRow = useRef<HTMLLIElement>(null);
  const pendingReveal = useRef(false);
  const parentsKey = JSON.stringify(current?.parents ?? []);
  // Computers: coming back to Contents from Bookmarks shows a fresh list, which reveals the current entry again.
  const contentsShowing = !wide || wide.tab === "contents";
  const reveal = useCallback(() => {
    const container = body.current;
    const row = activeRow.current;
    if (!container || !row) return false;
    // Move only this list. scrollIntoView can also move the book/window.
    const bounds = container.getBoundingClientRect();
    const item = row.getBoundingClientRect();
    const top = bounds.top + container.clientTop;
    const bottom = top + container.clientHeight;
    if (item.top < top) container.scrollTop += item.top - top;
    else if (item.bottom > bottom) container.scrollTop += item.bottom - bottom;
    return true;
  }, []);
  // Opening Contents or entering another chapter follows the reader. Ordinary
  // progress updates and manually browsing the list don't pull it back.
  useLayoutEffect(() => {
    pendingReveal.current = true;
    const parents = current?.parents ?? [];
    setOpen((o) => parents.every((p) => o.has(p)) ? o : new Set([...o, ...parents]));
  }, [currentId, parentsKey, revealRequest, contentsShowing]);
  useLayoutEffect(() => {
    if (pendingReveal.current && reveal()) pendingReveal.current = false;
  }, [currentId, parentsKey, revealRequest, open, reveal, contentsShowing]);
  useEffect(() => {
    if (!contentsShowing || !body.current || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => reveal());
    observer.observe(body.current);
    return () => observer.disconnect();
  }, [reveal, contentsShowing]);

  const visible = entries.filter((e) => e.parents.every((p) => open.has(p)));
  const toggle = (id: string) => {
    const next = new Set(open);
    const saved = new Set(remembered);
    if (next.delete(id)) saved.delete(id);
    else { next.add(id); saved.add(id); }
    setOpen(next);
    setRemembered(saved);
    try { localStorage.setItem(disclosureKey, JSON.stringify([...saved])); } catch { /* Keep the current view. */ }
  };

  return (
    <aside className={`reader-left${wide ? " is-wide" : ""}`} aria-label={wide ? "Contents and bookmarks" : "Book and contents"}>
      {wide ? (
        <div className="tabs reader-tabs" role="tablist">
          {LEFT_TABS.map(([value, label]) => (
            <button key={value} type="button" role="tab" className={`tab${wide.tab === value ? " is-active" : ""}`} aria-selected={wide.tab === value} onClick={() => wide.onTab(value)}>
              {label}
            </button>
          ))}
          {onClose && <CardClose onClose={onClose} />}
        </div>
      ) : (
        <>
          <BookSummary book={book} fraction={fraction} position={position} previouslyOpenedAt={previouslyOpenedAt} />
          <div className="tabs reader-tabs"><span className="tab is-active">Contents</span></div>
        </>
      )}
      {wide?.tab === "bookmarks" ? (
        <div className="reader-left-body reader-left-bookmarks">
          <BookmarkList annotations={wide.annotations} totalPages={wide.totalPages} handlers={wide.handlers} />
        </div>
      ) : (
      <div className="reader-left-body" ref={body}>
        {visible.length ? (
          <ul className="toc">
            {visible.map((e) => (
              <li key={e.id} ref={e.id === currentId ? activeRow : undefined} className={e.id === currentId ? "toc-current" : undefined} style={{ ["--depth" as string]: e.depth }}>
                {e.hasChildren ? (
                  <button
                    type="button"
                    className="toc-toggle"
                    aria-label={open.has(e.id) ? `Fold ${e.label}` : `Unfold ${e.label}`}
                    aria-expanded={open.has(e.id)}
                    onClick={() => toggle(e.id)}
                  >
                    <Icon name={open.has(e.id) ? "chevronDown" : "chevronRight"} size={16} />
                  </button>
                ) : (
                  <span className="toc-toggle" />
                )}
                <button type="button" className="toc-link" aria-current={e.id === currentId ? "location" : undefined} onClick={() => onGoHref(e.href)}>
                  <span className="toc-label">{e.label}</span>
                  {e.page !== null && <span className="toc-page">{formatNumber(e.page)}</span>}
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <EmptyList>This book has no table of contents.</EmptyList>
        )}
      </div>
      )}
    </aside>
  );
}

const FILTERS: { value: AnnotationFilter; label: string }[] = [
  { value: "highlights", label: "Highlights" },
  { value: "notes", label: "Notes" },
];

export type RightTab = "info" | "bookmarks" | "notes";
const RIGHT_TABS = [["info", "Book Info"], ["bookmarks", "Bookmarks"], ["notes", "Highlights & Notes"]] as const;

/** Book info, bookmarks, and highlights and notes, on the right. */
export function RightPanel({
  tab,
  onTab,
  annotations,
  totalPages,
  handlers,
  info,
}: {
  tab: RightTab;
  onTab: (tab: RightTab) => void;
  annotations: Annotation[];
  totalPages: number;
  handlers: AnnotationHandlers;
  info: ReaderBook;
}) {
  const [filter, setFilter] = useState<AnnotationFilter>("highlights");
  const [sort, setSort] = useState<AnnotationSort>("position");
  // Chosen a second time, the sort turns round (embre, 4 December).
  const [reverse, setReverse] = useState(false);
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const marks = useMemo(() => annotations.filter((a) => !isBookmark(a)), [annotations]);
  const n = counts(marks);
  const list = useMemo(() => {
    const found = filterAnnotations(marks, filter, sort, query);
    return reverse ? [...found].reverse() : found;
  }, [marks, filter, sort, query, reverse]);

  return (
    <aside className="reader-right" aria-label="Book Info, Bookmarks, Highlights & Notes">
      <div className="reader-right-head">
        <div className="tabs" role="tablist">
          {RIGHT_TABS.map(([value, label]) => (
            <button key={value} type="button" role="tab" className={`tab${tab === value ? " is-active" : ""}`} aria-selected={tab === value} onClick={() => onTab(value)}>
              {label}
            </button>
          ))}
        </div>
      </div>
      {tab === "notes" ? (
        <>
          <div className="segmented" role="radiogroup" aria-label="Show">
            {FILTERS.map((f) => (
              <button key={f.value} type="button" role="radio" aria-checked={filter === f.value} onClick={() => setFilter(f.value)}>
                {f.label} ({n[f.value]})
              </button>
            ))}
          </div>
          <div className="reader-right-tools">
            <Menu
              label="Sort"
              align="start"
              className="link-btn"
              trigger={
                <>
                  <SortIcon reversed={reverse} size={14} /> Sort: {sort === "position" ? "Position in book" : "Recently added"} <Icon name="chevronDown" size={14} />
                </>
              }
              items={() =>
                sortEntries(
                  [
                    { value: "position" as AnnotationSort, label: "Position in book" },
                    { value: "recent" as AnnotationSort, label: "Recently added" },
                  ],
                  sort,
                  reverse,
                  (next, turned) => {
                    setSort(next);
                    setReverse(turned);
                  },
                )
              }
            />
            <button
              type="button"
              className="icon-btn icon-btn-s"
              aria-label="Search highlights and notes"
              aria-pressed={searching}
              onClick={() => {
                setSearching((s) => !s);
                setQuery("");
              }}
            >
              <Icon name="search" size={16} />
            </button>
          </div>
          {searching && (
            <SearchBox
              className="input reader-right-search"
              placeholder="Search highlights and notes…"
              value={query}
              onValue={setQuery}
              autoFocus
            />
          )}
          {list.length ? (
            <ul className="ann-list reader-right-list">
              {list.map((a) => (
                <AnnotationItem key={a.id} a={a} totalPages={totalPages} handlers={handlers} />
              ))}
            </ul>
          ) : (
            <EmptyList>
              {marks.length === 0
                ? "Nothing here yet. Select words in the book to highlight them or add a note."
                : "Nothing matches."}
            </EmptyList>
          )}
        </>
      ) : tab === "bookmarks" ? (
        <BookmarkList annotations={annotations} totalPages={totalPages} handlers={handlers} />
      ) : (
        <BookInfo info={info} totalPages={totalPages} />
      )}
    </aside>
  );
}

/** The computer's right panel: Appearance or Info. */
export type WideRightTab = "appearance" | "info";
const WIDE_RIGHT_TABS = [["appearance", "Appearance"], ["info", "Info"]] as const;

/** Computers and sideways iPads: Appearance (the reading settings) and Info (the book), on the right. */
export function WideRightPanel({ tab, onTab, appearance, info, totalPages, fraction, position, onClose }: {
  /** iPads: an X that closes the card. */
  onClose?: () => void;
  tab: WideRightTab;
  onTab: (tab: WideRightTab) => void;
  appearance: React.ReactNode;
  info: ReaderBook;
  totalPages: number;
  fraction: number | null;
  position: PagePosition | null;
}) {
  return (
    <aside className="reader-right is-wide" aria-label="Appearance and Info">
      <div className="reader-right-head">
        <div className="tabs" role="tablist">
          {WIDE_RIGHT_TABS.map(([value, label]) => (
            <button key={value} type="button" role="tab" className={`tab${tab === value ? " is-active" : ""}`} aria-selected={tab === value} onClick={() => onTab(value)}>
              {label}
            </button>
          ))}
          {onClose && <CardClose onClose={onClose} />}
        </div>
      </div>
      <div className="reader-right-body">
        {tab === "appearance" ? appearance : <BookInfoBody info={info} totalPages={totalPages} fraction={fraction} position={position} />}
      </div>
    </aside>
  );
}

/** The book, its progress and its details: Info on computers and iPads, the Info sheet on iPhones. */
export function BookInfoBody({ info, totalPages, fraction, position }: { info: ReaderBook; totalPages: number; fraction: number | null; position: PagePosition | null }) {
  return (
    <>
      <BookSummary book={info.book} fraction={fraction} position={position} previouslyOpenedAt={info.previouslyOpenedAt} />
      <BookInfo info={info} totalPages={totalPages} />
    </>
  );
}

/**
 * Computers: ••• opens this card where Appearance | Info is (embre, 30
 * December). Choosing a row does it and brings Appearance | Info back.
 */
export function MoreCard({ items, onClose }: { items: MenuEntry[]; onClose: () => void }) {
  return (
    <aside className="reader-right reader-card reader-more-card" aria-label="More">
      <div className="reader-card-head">
        <h2>More</h2>
        <CardClose onClose={onClose} />
      </div>
      <div className="reader-more-list" role="menu" aria-label="More">
        {items.map((m, i) => {
          if (m === "divider") return <hr key={i} className="reader-more-rule" />;
          if (!("label" in m)) return null;
          return (
            <button key={m.label} type="button" role="menuitem" className="reader-more-row" disabled={m.disabled}
              onClick={() => {
                onClose();
                m.onSelect?.();
              }}>
              {m.icon && <Icon name={m.icon} size={20} />}
              <span className="reader-more-label">{m.label}</span>
              {m.ticked && <Icon name="check" size={16} />}
              {m.hint && <span className="reader-more-hint">{m.hint}</span>}
            </button>
          );
        })}
      </div>
    </aside>
  );
}

/** The X at the end of a card's tabs. */
export function CardClose({ onClose }: { onClose: () => void }) {
  return (
    <button type="button" className="icon-btn reader-card-close" aria-label="Close" title="Close" onClick={onClose}>
      <Icon name="close" size={18} />
    </button>
  );
}

function BookInfo({ info, totalPages }: { info: ReaderBook; totalPages: number }) {
  const b = info.book;
  const [rating, setRating] = useState(b.rating);
  useEffect(() => setRating(b.rating), [b.id, b.rating]);
  // What marked it Finished, as View info shows it.
  const [finishedBy, setFinishedBy] = useState<StatusMark | null | undefined>(undefined);
  useEffect(() => {
    if (b.status !== "read") return;
    let live = true;
    api.bookDetails(b.id).then((d) => live && setFinishedBy(d.finishedBy ?? null), () => undefined);
    return () => {
      live = false;
    };
  }, [b.id, b.status]);
  const rate = (next: number | null) => {
    const before = rating;
    setRating(next);
    api.setRating(b.id, next).catch(() => setRating(before));
  };
  const rows: [string, string | null][] = [
    ["Title", b.title],
    ["Author", b.authors.length ? b.authors.map((a) => authorName(a, b.audioType)).join(", ") : null],
    ["Series", groupPlaces(placesOf(b)).map(({ name, places }) => (places.some((p) => p.number != null || p.after != null) ? `${name}, ${placesWords(places).toLowerCase()}` : name)).join("; ") || null],
    ["Publisher", info.publisher],
    ["Language", info.language],
    ["Format", b.format.toUpperCase()],
    ["Pages", totalPages > 0 ? formatNumber(totalPages) : null],
    ["File size", info.fileSize > 0 ? `${(info.fileSize / 1_048_576).toFixed(1)} MB` : null],
    ["Added", new Date(b.addedAt).toLocaleDateString()],
    ["Finished", b.finishedAt ? new Date(b.finishedAt).toLocaleDateString() : null],
    ["Marked finished by", finishedBy === undefined ? null : finishedByWords(finishedBy, b.status === "read")],
  ];
  return (
    <div className="book-info">
      <div className="book-info-rating">
        <span>Your rating</span>
        <StarRating value={rating} onChange={rate} />
      </div>
      <dl>
        {rows
          .filter(([, v]) => v)
          .map(([k, v]) => (
            <div key={k}>
              <dt>{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
      </dl>
      {b.synopsis && (
        <>
          <h3>Description</h3>
          <p className="book-info-synopsis">{b.synopsis}</p>
        </>
      )}
      <p className="book-info-note">
        Pages are counted the same way on every device and at every text size, so a page number always means the same place.
      </p>
    </div>
  );
}

/** The book's cover; clicking it shows it large, as on the book's page (not while covers are hidden for privacy). */
function ExpandableCover({ book }: { book: BookPreview }) {
  const { privacy } = useAppSettings().settings;
  const [expanded, setExpanded] = useState<string | null>(null);
  useEffect(() => setExpanded(null), [book.id, privacy.on]);
  return (
    <>
      <BookCover book={book} size="s" onExpand={privacy.on ? undefined : setExpanded} />
      {expanded && !privacy.on && (
        <div className="dialog-backdrop book-cover-preview" role="dialog" aria-modal="true" aria-label={"Cover for " + book.title}
          onPointerDown={(event) => { if (event.target === event.currentTarget) setExpanded(null); }}
          onKeyDown={(event) => { if (event.key === "Escape") setExpanded(null); }}>
          <button type="button" autoFocus aria-label="Close cover preview" onClick={() => setExpanded(null)}>
            <img src={expanded} alt={book.title} />
          </button>
        </div>
      )}
    </>
  );
}
