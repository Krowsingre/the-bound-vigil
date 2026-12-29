// The web version's side of the Api: the same answers the desktop core
// gives, worked out in the page from the records synced through Supabase.
// It is lighter than the desktop app: no importing, backups, folder sync or
// Hardcover, and books open from the cloud.

import { PIN_LIMIT, PIN_LIMIT_MESSAGE, upNextChanges } from "../library/shelfLimits";
import { printInBrowser } from "../print/inBrowser";
import { browseStub } from "../preview/browse";
import type { Api } from "../api";
import type {
  GoalPeriod,
  ReadingGoal,
  Annotation,
  AnnotationKind,
  BookId,
  BookPreview,
  CollectionInput,
  CollectionKind,
  CollectionPreview,
  CollectionRef,
  CollectionRules,
  CollectionSummary,
  CoverRef,
  DetailField,
  HighlightColor,
  HomeViewModel,
  NoteItem,
  ReaderLocator,
  ReadStatus,
  SmartKind,
  TagCount,
  AudioChapter,
  AudioPart,
  ImportResult,
  TimeSpent,
} from "../api/types";
import { matches, usable } from "../collections/rules";
import { cleanTag, isAudio, isDocument, queryBooks, tagCounts } from "../lib/queryBooks";
import { cleanValue, DETAIL_FIELDS, listOf, suggestionsFrom } from "../lib/details";
import { copyName } from "../lib/format";
import { DESKTOP_ONLY as SENDING_DESKTOP_ONLY } from "../ereaders/ereaders";
import { cleanTags, notesPageOf } from "../notes/noteQuery";
import { WebDb } from "./db";
import { SEND_TO_DEVICE, UP_NEXT, WebLibrary, type BookRow } from "./library";
import { WebSync } from "./sync";
import { moveStub } from "../api/moveStub";
import { writingCalls } from "../writing/records";
import { serverStub } from "../api/serverStub";
import { projectFromLink } from "./link";
import { formatOf, PHONE_MAX_BYTES, PhoneImports, readDetails, sha256Hex, smallCover } from "./phoneImport";
import { languageCode } from "../lib/language";

type Row = { [column: string]: unknown };

const DESKTOP_ONLY = "This works in the desktop app.";

function downloadFile(bytes: Uint8Array, fileName: string) {
  const url = URL.createObjectURL(new Blob([bytes as BlobPart], { type: "application/epub+zip" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
const SMART: SmartKind[] = ["in_progress", "up_next", "favorites", "read"];
const DAY = 86_400_000;
const MAX_NAME = 80;
const MAX_DESCRIPTION = 500;
const MAX_TITLE = 200;

const now = () => new Date().toISOString();
const clean = (text: string | null | undefined, max = 100_000) => {
  const t = text?.trim();
  return t ? [...t].slice(0, max).join("") : null;
};
const cleanBadge = (badge: string | null | undefined) => {
  const b = badge?.trim();
  return b && b.length <= 32 && /^[a-z-]+$/.test(b) ? b : null;
};
const parse = <T>(json: unknown, fallback: T): T => {
  if (typeof json !== "string") return fallback;
  try {
    return JSON.parse(json) as T;
  } catch {
    return fallback;
  }
};
const articles = /^(the|an|a) /i;
const byTitle = (a: BookPreview, b: BookPreview) =>
  a.title.replace(articles, "").localeCompare(b.title.replace(articles, ""), undefined, { sensitivity: "base" });
const newest = (a: string | null, b: string | null) => (b ?? "").localeCompare(a ?? "");
const coverOf = ({ id, title, authors, coverPath }: BookPreview): CoverRef => ({ id, title, authors, coverPath });

export async function webApi(): Promise<Api> {
  const db = await WebDb.open();
  const library = new WebLibrary(db);
  const sync = new WebSync(db, library);
  // The desktop app's "Copy phone link" carries the project in the address.
  const linked = projectFromLink(location.hash);
  if (linked) {
    if (sync.project?.url !== linked.url || sync.project.anonKey !== linked.anonKey) await sync.setProject(linked);
    history.replaceState(null, "", location.pathname + location.search);
  }
  sync.start();

  // ---- Books ----

  // Your edits, then details fetched online or from the file, by book and field.
  const layer = (table: "metadata_overrides" | "metadata_fetched") => {
    const map = new Map<string, Map<string, { value: string | null; source: string | null }>>();
    for (const o of library.rows(table)) {
      const id = String(o.book_id);
      if (!map.has(id)) map.set(id, new Map());
      map.get(id)!.set(String(o.field), { value: (o.value as string | null) ?? null, source: (o.source as string | null) ?? null });
    }
    return map;
  };
  const overrides = () => {
    const edits = layer("metadata_overrides");
    const found = layer("metadata_fetched");
    const map = new Map<string, Map<string, string | null>>();
    for (const [id, fields] of found) map.set(id, new Map([...fields].filter(([, v]) => v.value !== null).map(([f, v]) => [f, v.value])));
    for (const [id, fields] of edits) {
      if (!map.has(id)) map.set(id, new Map());
      for (const [f, v] of fields) if (v.value !== null) map.get(id)!.set(f, v.value);
    }
    return map;
  };
  const audioRow = (id: string) =>
    library.rows("audiobooks").find((a) => a.book_id === id) as
      | { book_id: string; narrators: string | null; duration_ms: number | null; chapters: string | null; parts: string | null; ebook_id: string | null }
      | undefined;
  const detailFields = (b: BookRow): DetailField[] => {
    const edits = layer("metadata_overrides").get(b.id);
    const found = layer("metadata_fetched").get(b.id);
    const own: Record<string, string | null> = {
      title: b.title,
      authors: b.authors,
      series: b.series,
      series_index: b.series_index === null || b.series_index === undefined ? null : String(b.series_index),
      synopsis: b.synopsis,
      publisher: b.publisher,
      language: b.language,
      isbn: b.isbn,
      narrators: audioRow(b.id)?.narrators ?? null,
    };
    return DETAIL_FIELDS.map(({ field }) => ({
      field,
      own: own[field] ?? null,
      fetched: found?.get(field)?.value ?? null,
      fetchedFrom: (found?.get(field)?.source as DetailField["fetchedFrom"]) ?? null,
      edited: edits?.get(field)?.value ?? null,
    }));
  };

  const downloaded = new Set<string>();
  const refreshDownloaded = async () => {
    downloaded.clear();
    for (const p of await db.filePaths()) if (p.startsWith("books/")) downloaded.add(p.slice(6).split(".")[0]);
  };
  await refreshDownloaded();

  // A book's tags, A to Z.
  const tagsByBook = () => {
    const map = new Map<string, string[]>();
    for (const t of library.rows("book_tags")) {
      if (t.removed_at) continue;
      const id = String(t.book_id);
      map.set(id, [...(map.get(id) ?? []), String(t.tag)]);
    }
    for (const list of map.values()) list.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
    return map;
  };
  let tagCache: { at: number; map: Map<string, string[]> } | null = null;
  let libraryVersion = 0;
  library.subscribe(() => libraryVersion++);
  const tagsOf = (id: string) => {
    if (tagCache?.at !== libraryVersion) tagCache = { at: libraryVersion, map: tagsByBook() };
    return tagCache.map.get(id) ?? [];
  };

  // Ebooks linked to an audiobook and audiobooks linked to an ebook, both still in the library.
  let pairCache: { at: number; ids: Set<string> } | null = null;
  const isPaired = (id: string) => {
    if (pairCache?.at !== libraryVersion) {
      const ids = new Set<string>();
      for (const a of library.rows("audiobooks")) {
        const audio = String(a.book_id);
        const ebook = a.ebook_id ? String(a.ebook_id) : null;
        if (ebook && library.book(audio) && library.book(ebook)) ids.add(audio).add(ebook);
      }
      pairCache = { at: libraryVersion, ids };
    }
    return pairCache.ids.has(id);
  };

  /** A number typed as text; blank or not a number shows what's beneath. */
  const numberOr = (text: string | null | undefined, beneath: number | null) =>
    text?.trim() && Number.isFinite(Number(text)) ? Number(text) : beneath;

  const preview = (b: BookRow, edits: Map<string, string | null> | undefined): BookPreview => {
    const hex = b.id.replace(/^sha256:/, "");
    const o = (field: string, own: string | null) => (edits?.has(field) ? edits.get(field)! : own);
    return {
      id: b.id as BookId,
      title: o("title", b.title) ?? b.title,
      authors: parse<string[]>(o("authors", b.authors), []),
      coverPath: sync.coverUrls.get(hex) ?? null,
      format: b.format,
      synopsis: o("synopsis", b.synopsis),
      series: o("series", b.series)?.trim() || null,
      seriesIndex: numberOr(edits?.get("series_index"), b.series_index ?? null),
      addedAt: b.added_at,
      lastOpenedAt: b.last_opened_at ?? null,
      status: (["unread", "in_progress", "read"].includes(b.status) ? b.status : "unread") as ReadStatus,
      totalProgression: b.total_progression ?? null,
      resumeLocator: parse<ReaderLocator | null>(b.resume_locator, null),
      availability: downloaded.has(hex) ? "local" : "cloud",
      remotePositions: [],
      favorite: !!b.favorite,
      wantToRead: !!b.want_to_read,
      rating: b.rating ?? null,
      finishedAt: b.finished_at ?? null,
      tags: tagsOf(b.id),
      // Only books whose file is in the cloud (or already here) can be opened on the phone.
      inCloud: sync.bookFiles.has(hex) || downloaded.has(hex),
      language: languageCode(o("language", b.language)),
      fileUnavailable: !sync.bookFiles.has(hex) && !downloaded.has(hex),
      genres: listOf(edits?.get("genres") ?? null),
      durationMs: audioRow(b.id)?.duration_ms ?? null,
      narrators: listOf(edits?.get("narrators") ?? audioRow(b.id)?.narrators ?? null),
      paired: isPaired(b.id),
      phoneWanted: !!b.phone_wanted,
      phoneHas: !!b.phone_has,
      pinnedAt: b.pinned_at ?? null,
      audioType: b.audio_type ?? null,
    };
  };

  const books = (): BookPreview[] => {
    const edits = overrides();
    return library.listed().map((b) => preview(b, edits.get(b.id)));
  };
  const hiddenBooks = (): BookPreview[] => {
    const edits = overrides();
    return library.hiddenListed().map((b) => preview(b, edits.get(b.id)));
  };
  const bookById = () => new Map(books().map((b) => [b.id as string, b]));
  const find = (id: string) => {
    const row = library.book(id);
    if (!row) throw new Error("This book is no longer in your library.");
    return row;
  };
  const bookPreview = (id: string) => preview(find(id), overrides().get(id));

  /** Saves the reading place. A status change also goes out on its own record (book_status), as on the
   * computer: that record wins over book_progress when the two are put together, so it must move too. */
  const writeProgress = (id: string, change: Partial<BookRow>) => {
    const before = find(id);
    const row = { ...before, ...change };
    if (change.status === undefined || change.status === before.status) return library.write("book_progress", row);
    return library.writeAll([
      ["book_progress", row],
      ["book_status", { ...row, status_changed_at: now() }],
    ]);
  };
  const writeShelves = (id: string, change: Partial<BookRow>) => library.write("book_shelves", { ...find(id), ...change });
  /** Tells the computer whether this phone holds a book, so tidying Supabase keeps it. */
  const notePhoneHas = async (id: string, has: boolean) => {
    const b = library.book(id);
    if (b && !!b.phone_has !== has) await library.write("book_phone", { ...b, phone_has: has ? 1 : 0 });
  };
  // ---- Adding books on the phone ----

  const addFromPhone = async (file: File): Promise<ImportResult> => {
    const path = file.webkitRelativePath || file.name;
    const format = formatOf(file.name);
    if (file.size > PHONE_MAX_BYTES)
      return { outcome: "failed", path, reason: "Too big to add from the phone. Add it with TBV on the computer instead." };
    const hex = await sha256Hex(await file.arrayBuffer());
    const id = `sha256:${hex}`;
    const known = library.book(id);
    if (known) {
      // On the phone already as a book only in the cloud: this copy is kept.
      if (!downloaded.has(hex) && !sync.bookFiles.has(hex)) {
        await sync.sendBook(hex, format, file, null);
        await refreshDownloaded();
      }
      if (downloaded.has(hex)) await notePhoneHas(id, true);
      return { outcome: "alreadyInLibrary", path, bookId: id as BookId, title: known.title };
    }
    const details = await readDetails(file, format);
    const cover = details.cover ? await smallCover(details.cover) : null;
    await sync.sendBook(hex, format, file, cover);
    await refreshDownloaded();
    const row: Row = {
      id,
      title: details.title,
      authors: JSON.stringify(details.authors),
      format,
      file_size: file.size,
      synopsis: null,
      publisher: null,
      language: details.language,
      series: null,
      series_index: null,
      added_at: now(),
      deleted_at: null,
      isbn: null,
      phone_wanted: 0,
      phone_has: 1,
      from_phone: 1,
    };
    // A forgotten book's highlights, notes and bookmarks, deleted with it, come back with it.
    const gone = library.rows("books").find((b) => b.id === id && b.deleted_at && b.forgotten_at);
    const restored: [string, Row][] = gone
      ? library
          .rows("annotations")
          .filter((a) => a.book_id === id && a.deleted_at === gone.deleted_at)
          .map((a) => ["annotation", { ...a, deleted_at: null, updated_at: now() }])
      : [];
    // Sent only now the file is in Supabase, so the computer never looks for a file that isn't there.
    await library.writeAll([
      ["book", { ...row, forgotten_at: null }],
      ["book_phone", row],
      ...restored,
    ]);
    return { outcome: "imported", path, bookId: id as BookId, title: details.title };
  };
  const phoneImports = new PhoneImports(addFromPhone);

  // Books downloaded before the phone told the computer about them.
  void (async () => {
    for (const hex of downloaded) await notePhoneHas(`sha256:${hex}`, true);
  })().catch(() => undefined);

  // ---- Collections ----

  const pinsInUse = () =>
    library.rows("archive_series_pins").filter((row) => row.pinned_at).length +
    library.rows("resonance_series_pins").filter((row) => row.pinned_at).length +
    books().filter((book) => book.pinnedAt).length;
  const collectionRows = () =>
    library
      .rows("collections")
      .filter((c) => !c.deleted_at)
      // The built-in shelf is always the Queue Shelf (embre, 28 December), even
      // if an older device synced its old name.
      .map((c) => (c.id === "shelf:want_to_read" ? { ...c, name: "Queue Shelf" } : c))
      .sort(
        (a, b) =>
          Number(a.position == null) - Number(b.position == null) ||
          Number(a.position ?? 0) - Number(b.position ?? 0) ||
          String(a.created_at).localeCompare(String(b.created_at)),
      );
  const collectionRow = (id: string) => {
    const c = library.row("collections", [id]);
    if (!c || c.deleted_at) throw new Error("that collection no longer exists");
    return c;
  };
  const memberRows = (id: string) => library.rows("collection_books").filter((m) => m.collection_id === id && !m.removed_at);
  const rulesOf = (c: Row) => (c.rules ? parse<CollectionRules | null>(c.rules, null) : null);

  const membersOf = (c: Row, all = bookById()): BookPreview[] => {
    const list = [...all.values()];
    if (c.kind === "shelf") {
      const on = c.id === UP_NEXT.id ? (b: BookPreview) => !!b.wantToRead : c.id === SEND_TO_DEVICE.id ? (b: BookPreview) => !!b.phoneWanted : () => false;
      return list.filter(on).sort((a, b) => newest(a.addedAt, b.addedAt) || byTitle(a, b));
    }
    const rules = rulesOf(c);
    if (rules) return list.filter((b) => matches(b, rules, extras(b.id))).sort((a, b) => newest(a.addedAt, b.addedAt) || byTitle(a, b));
    const members = memberRows(String(c.id));
    const reading = c.kind === "reading_list";
    const order = (m: Row) => (reading ? Number(m.position ?? 1e12) : -Date.parse(String(m.added_at)));
    return members
      .sort((a, b) => order(a) - order(b))
      .map((m) => all.get(String(m.book_id)))
      .filter((b): b is BookPreview => !!b);
  };
  const extras = (id: string) => {
    const b = library.book(id);
    return { publisher: b?.publisher ?? undefined, language: b?.language ?? undefined };
  };
  const averageRating = (list: BookPreview[]) => {
    const rated = list.map((b) => b.rating).filter((r): r is number => r !== null);
    return rated.length ? rated.reduce((a, b) => a + b, 0) / rated.length : null;
  };

  const summary = (c: Row, all = bookById()): CollectionSummary => {
    const members = membersOf(c, all);
    const picture = (c.picture as string | null) ?? null;
    const picturePath = picture?.startsWith("cover:")
      ? (all.get(picture.slice(6))?.coverPath ?? null)
      : picture?.startsWith("picture:")
        ? (sync.pictureUrls.get(picture.slice(8)) ?? null)
        : null;
    return {
      id: String(c.id),
      name: String(c.name),
      description: (c.description as string | null) ?? null,
      kind: (c.kind as CollectionKind) ?? "collection",
      badge: (c.badge as string | null) ?? null,
      picture,
      picturePath,
      pinned: !!c.pinned,
      rules: rulesOf(c),
      count: members.length,
      rating: averageRating(members),
      covers: members.slice(0, 3).map(coverOf),
      createdAt: String(c.created_at),
      updatedAt: String(c.updated_at ?? c.created_at),
    };
  };

  /** Each book once, keeping the first of its copies (same title and first author): what's new shows a book, not every file of it. */
  const onceEach = (list: BookPreview[]) => {
    const seen = new Set<string>();
    const key = (b: BookPreview) => `${b.title.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().trim()}\u0000${(b.authors[0] ?? "").toLowerCase()}`;
    return list.filter((b) => !seen.has(key(b)) && !!seen.add(key(b)));
  };

  const smartBooks: Record<SmartKind, (b: BookPreview) => boolean> = {
    recently_added: (b) => Date.now() - Date.parse(b.addedAt) < 7 * DAY,
    unread: (b) => b.status === "unread",
    read: (b) => b.status === "read" || b.status === "dropped",
    in_progress: (b) => b.status === "in_progress",
    favorites: (b) => b.favorite,
    up_next: (b) => b.wantToRead,
    send_to_device: (b) => !!b.phoneWanted,
  };
  const smartOrder: Record<SmartKind, (a: BookPreview, b: BookPreview) => number> = {
    recently_added: (a, b) => newest(a.addedAt, b.addedAt),
    unread: (a, b) => newest(a.addedAt, b.addedAt),
    favorites: (a, b) => newest(a.addedAt, b.addedAt),
    up_next: (a, b) => newest(a.addedAt, b.addedAt),
    send_to_device: (a, b) => newest(a.addedAt, b.addedAt),
    read: (a, b) => Number(!a.lastOpenedAt) - Number(!b.lastOpenedAt) || newest(a.lastOpenedAt, b.lastOpenedAt),
    in_progress: (a, b) => Number(!a.lastOpenedAt) - Number(!b.lastOpenedAt) || newest(a.lastOpenedAt, b.lastOpenedAt),
  };

  const booksFor = (ref: CollectionRef): BookPreview[] => {
    if (ref.kind === "collection") return membersOf(collectionRow(ref.id));
    if (ref.kind === "series")
      return books()
        .filter((b) => b.series?.trim().toLowerCase() === ref.name.trim().toLowerCase())
        .sort((a, b) => (a.seriesIndex ?? 1e9) - (b.seriesIndex ?? 1e9) || byTitle(a, b));
    // The web version has no other devices' lists.
    if (ref.kind === "device") return [];
    const members = books()
      .filter(smartBooks[ref.smart])
      .sort((a, b) => smartOrder[ref.smart](a, b) || byTitle(a, b));
    return ref.smart === "recently_added" ? onceEach(members) : members;
  };

  const previews = (): CollectionPreview[] => {
    const all = bookById();
    return collectionRows()
      .filter((c) => c.kind !== "shelf")
      .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
      .map((c) => {
        const members = membersOf(c, all);
        return { id: String(c.id), name: String(c.name), count: members.length, coverPaths: members.slice(0, 4).flatMap((b) => (b.coverPath ? [b.coverPath] : [])) };
      });
  };

  const checkRules = (input: CollectionInput): { kind: CollectionKind; rules: string | null } => {
    if (!input.rules) return { kind: input.kind, rules: null };
    const rules = { any: input.rules.any, rules: input.rules.rules.filter(usable).slice(0, 12) };
    if (!rules.rules.length) throw new Error("add at least one rule, or choose books by hand");
    return { kind: "collection", rules: JSON.stringify(rules) };
  };

  const renumber = (id: string, order: string[]) => {
    const rows = new Map(memberRows(id).map((m) => [String(m.book_id), m]));
    const stamp = now();
    const changes: [string, Row][] = [];
    order.forEach((bookId, i) => {
      const m = rows.get(bookId);
      if (m && Number(m.position) !== i + 1) changes.push(["collection_book", { ...m, position: i + 1, updated_at: stamp }]);
    });
    return library.writeAll(changes);
  };

  // ---- Notes ----

  const annotationRows = () => library.rows("annotations").filter((a) => !a.deleted_at);
  const toAnnotation = (a: Row): Annotation => ({
    id: String(a.id),
    bookId: String(a.book_id) as BookId,
    kind: String(a.kind) as AnnotationKind,
    excerpt: String(a.excerpt ?? ""),
    note: (a.note as string | null) ?? null,
    color: (a.color as HighlightColor | null) ?? null,
    locator: parse<ReaderLocator>(a.locator, {}),
    createdAt: String(a.created_at ?? a.updated_at),
    updatedAt: String(a.updated_at),
  });

  const tagList = (json: unknown): string[] => {
    try {
      const list = JSON.parse(String(json ?? "[]")) as unknown;
      return Array.isArray(list) ? list.filter((t): t is string => typeof t === "string") : [];
    } catch {
      return [];
    }
  };
  const noteItems = (): NoteItem[] => {
    const all = bookById();
    const items: NoteItem[] = [];
    for (const row of annotationRows()) {
      const a = toAnnotation(row);
      const b = all.get(a.bookId);
      if (!b || a.kind === "bookmark") continue;
      const bookNote = (a.kind as string) === "book_note";
      items.push({
        id: a.id,
        kind: bookNote ? "book_note" : a.note?.trim() || a.kind === "note" ? "annotation" : "highlight",
        book: coverOf(b),
        excerpt: a.excerpt,
        note: a.note,
        title: null,
        color: a.color,
        locator: bookNote ? null : a.locator,
        createdAt: a.createdAt,
        updatedAt: a.updatedAt,
        pinnedAt: (row.pinned_at as string | null) ?? null,
        tags: tagList(row.tags),
      });
    }
    for (const p of library.rows("personal_notes")) {
      if (p.deleted_at) continue;
      items.push({
        id: String(p.id),
        kind: "personal",
        book: null,
        excerpt: "",
        note: String(p.body ?? ""),
        title: (p.title as string | null) ?? null,
        color: null,
        locator: null,
        createdAt: String(p.created_at),
        updatedAt: String(p.updated_at),
        pinnedAt: (p.pinned_at as string | null) ?? null,
        tags: tagList(p.tags),
      });
    }
    return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  };
  const note = (id: string) => {
    const n = noteItems().find((x) => x.id === id);
    if (!n) throw new Error("that note no longer exists");
    return n;
  };
  const annotationRow = (id: string) => {
    const a = library.row("annotations", [id]);
    if (!a || a.deleted_at) throw new Error("that note no longer exists");
    return a;
  };

  // ---- Settings and profile, kept in this browser only ----

  /** Where early web versions kept a picture for this browser only. */
  const AVATAR = "profile.avatar";
  /** The library's profile picture, shared by every device; else one this browser kept before pictures synced. */
  const DEVICE_NAME = "profile.device";
  const GOAL_PERIODS: GoalPeriod[] = ["day", "week", "month", "year"];
  /** The synced reading goal, or null when there isn't one (0 books takes it away). */
  const readingGoal = (): ReadingGoal | null => {
    const row = library.row("reading_goal", ["me"]);
    const books = Number(row?.books ?? 0);
    const period = row?.period as GoalPeriod;
    return books > 0 && GOAL_PERIODS.includes(period) ? { books, period } : null;
  };
  const profile = () => {
    const row = library.row("profile", ["me"]);
    const avatar = row?.avatar;
    const named = { name: typeof row?.name === "string" && row.name.trim() ? row.name.trim() : null, deviceName: db.meta.get(DEVICE_NAME) || "This phone" };
    if (typeof avatar === "string") return { avatarPath: sync.pictureUrls.get(avatar) ?? null, ...named };
    return { avatarPath: avatar === null ? null : (db.meta.get(AVATAR) ?? null), ...named };
  };
  /** The profile row with some of it changed, keeping the rest. */
  const writeProfile = (change: Record<string, unknown>) =>
    library.write("profile", { id: "me", avatar: library.row("profile", ["me"])?.avatar ?? null, name: library.row("profile", ["me"])?.name ?? null, ...change, updated_at: now() });

  const api: Api = {
    kind: "web",
    ...moveStub(),
    ...browseStub(),
    ...writingCalls({
      rows: (table) => library.rows(table),
      write: (kind, row) => library.write(kind, row),
      pictureUrl: (picture) => (picture.startsWith("picture:") ? (sync.pictureUrls.get(picture.slice(8)) ?? null) : null),
      newId: () => crypto.randomUUID(),
    }),
    catalogs: async () => [],
    saveWritingDraft: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    writingDrafts: async () => [],
    restoreWritingDraft: async () => { throw new Error(DESKTOP_ONLY); },
    deleteWritingDraft: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    recordWritingImport: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    keepWritingSource: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    keepWritingSound: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    writingSound: async () => null,
    writingProvenance: async () => ({ records: [], sources: [], history: [] }),
    deleteWritingSource: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    duplicateWritingProject: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    readingHistory: async () => [],
    undatedFinished: async () => [],
    unmarkUndatedFinished: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    forgetReading: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    rateInHistory: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    markSuggestion: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    saveCatalog: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    saveAbsServer: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    removeCatalog: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    signOutAbsServer: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    catalogFeed: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    catalogSearch: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    downloadFromCatalog: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    setWritingCover: async (id, path) => {
      if (path) throw new Error("Choose a cover on the computer.");
      const row = library.rows("writing_projects").find((p) => p.id === id && !p.deleted_at);
      if (!row) throw new Error("That book no longer exists.");
      await library.write("writing_project", { ...row, cover: null, updated_at: new Date().toISOString() });
      return (await api.writingProjects()).find((p) => p.id === id)!;
    },
    setWritingCoverPicture: async () => {
      throw new Error("Make a cover on the computer.");
    },
    pickWritingCover: async () => null,
    pickEpubSavePath: async () => null,
    pickExportPath: async () => null,
    saveExportFile: async (bytes, fileName) => downloadFile(bytes, fileName),
    printBook: (html) => printInBrowser(html),
    copyCheck: async () => {
      throw new Error("The copy check reads the books on your device, so it works in the app.");
    },
    copyCheckStop: async () => undefined,
    onCopyCheckProgress: () => () => undefined,
    saveWritingEpub: async (bytes, fileName, _path, addToLibrary) => {
      if (addToLibrary) throw new Error("Adding it to your library works in the desktop app. It has been downloaded instead.");
      downloadFile(bytes, fileName);
    },
    // Online suggestions need the app, so nothing here asks.
    ownedTitles: async (titles) => titles.map(() => false),
    getHome: async (): Promise<HomeViewModel> => {
      const all = books();
      // Home is for reading; audiobooks have their own page.
      const reading = all.filter((b) => !isAudio(b.format));
      const inProgress = reading.filter((b) => b.status === "in_progress").sort((a, b) => newest(a.lastOpenedAt, b.lastOpenedAt));
      const titles = new Map(all.map((b) => [b.id as string, b.title]));
      return {
        resumeBook: inProgress[0] ?? null,
        recentlyAdded: onceEach(reading.filter((b) => Date.now() - Date.parse(b.addedAt) < 7 * DAY).sort((a, b) => newest(a.addedAt, b.addedAt))).slice(0, 5),
        inProgress: inProgress.slice(0, 3),
        collections: previews().slice(0, 4),
        annotations: annotationRows()
          .map(toAnnotation)
          .filter((a) => (a.kind === "note" || a.kind === "highlight") && titles.has(a.bookId))
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, 2)
          .map((a) => ({ ...a, bookTitle: titles.get(a.bookId)! })),
        libraryCounts: {
          total: all.length,
          unread: all.filter((b) => b.status === "unread").length,
          inProgress: inProgress.length,
          read: all.filter((b) => b.status === "read").length,
        },
        activity: null,
        finishedDates: all
          .filter((b) => b.status === "read" && b.finishedAt && !isDocument(b.format))
          .map((b) => b.finishedAt!)
          .sort()
          .reverse(),
        archiveCounts: queryBooks(all, { kind: "books", shelf: "all", sort: "title", search: null, formats: [], location: null, page: 0, pageSize: 1 }, 0).counts,
        resonanceCounts: queryBooks(all, { kind: "audiobooks", shelf: "all", sort: "title", search: null, formats: [], location: null, page: 0, pageSize: 1 }, 0).counts,
        readingGoal: readingGoal(),
        sync: sync.status(),
      };
    },
    setReadingGoal: async (books, period) => {
      if (!GOAL_PERIODS.includes(period)) throw new Error("Choose a day, week, month or year.");
      library.write("reading_goal", { id: "me", books: Math.max(0, Math.floor(books)), period, updated_at: now() });
      return readingGoal();
    },
    queueImports: async (paths) => phoneImports.queue(paths),
    importQueue: async () => phoneImports.view(),
    takePdfCovers: async () => [],
    cancelImports: async () => phoneImports.cancel(),
    clearFinishedImports: async () => phoneImports.clearFinished(),
    onImports: (listener) => phoneImports.subscribe(listener),
    syncActivity: async () => ({ running: false, startedAt: null, finishedAt: null, places: [], recent: [], changes: [], sharing: [], background: [] }),
    clearSyncChanges: async () => undefined,
    retrySyncFile: async () => undefined,
    onSyncActivity: (listener) => {
      let stopped = false;
      void Promise.resolve().then(() => !stopped && listener({ running: false, startedAt: null, finishedAt: null, places: [], recent: [], changes: [], sharing: [], background: [] }));
      return () => {
        stopped = true;
      };
    },
    setBookStatus: async (bookId, status) => {
      const b = find(bookId);
      const at = now();
      if (status === "unread") await writeProgress(bookId, { status, total_progression: null, resume_locator: null, finished_at: null, last_opened_at: null });
      else if (status === "in_progress") await writeProgress(bookId, { status, last_opened_at: b.last_opened_at ?? at });
      else await writeProgress(bookId, { status, finished_at: b.finished_at ?? at });
    },
    getLibrary: async (query) => queryBooks(query.hidden ? hiddenBooks() : books(), query, previews().length),
    getCollections: async () => previews(),
    setFavorite: async (bookId, favorite) => writeShelves(bookId, { favorite: favorite ? 1 : 0 }),
    favouriteSeries: async () => [],
    setSeriesFavourite: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    topFavourites: async () => [],
    setTopFavourite: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    // One ten-pin limit across pinned books, Archive series and Resonance series.
    archiveSeriesPins: async () => library.rows("archive_series_pins").filter((row) => row.pinned_at).map((row) => String(row.label)),
    setArchiveSeriesPin: async (label, pinned) => {
      const name = label.trim().toLowerCase();
      const pins = library.rows("archive_series_pins").filter((row) => row.pinned_at);
      if (pins.some((row) => row.name === name) === pinned) return;
      if (pinned && pinsInUse() >= PIN_LIMIT) throw new Error(PIN_LIMIT_MESSAGE);
      await library.write("archive_series_pin", { name, label, pinned_at: pinned ? now() : null });
    },
    resonanceSeriesPins: async () => library.rows("resonance_series_pins").filter((row) => row.pinned_at).map((row) => String(row.label)),
    setResonanceSeriesPin: async (label, pinned) => {
      const name = label.trim().toLowerCase();
      const pins = library.rows("resonance_series_pins").filter((row) => row.pinned_at);
      if (pins.some((row) => row.name === name) === pinned) return;
      if (pinned && pinsInUse() >= PIN_LIMIT) throw new Error(PIN_LIMIT_MESSAGE);
      await library.write("resonance_series_pin", { name, label, pinned_at: pinned ? now() : null });
    },
    setAudioType: async (bookId, audio_type) => library.write("book_audio_type", { ...find(bookId), audio_type }),
    setPinned: async (bookId, pinned) => {
      const b = find(bookId);
      if (!!b.pinned_at === pinned) return;
      if (pinned && pinsInUse() >= PIN_LIMIT) throw new Error(PIN_LIMIT_MESSAGE);
      await library.write("book_pin", { ...b, pinned_at: pinned ? new Date().toISOString().replace(/\.\d+Z$/, "Z") : null });
    },
    setWantToRead: async (bookId, want, replace) => {
      const ids = upNextChanges(books(), bookId, want, replace);
      if (ids.length) await library.writeAll(ids.map((id) => ["book_shelves", { ...find(id), want_to_read: id === bookId && want ? 1 : 0 }]));
    },
    setPhoneWanted: async (bookIds, wanted) => {
      const changes: [string, Row][] = [];
      for (const id of bookIds) {
        const b = library.book(id);
        if (b && !!b.phone_wanted !== wanted) changes.push(["book_phone", { ...b, phone_wanted: wanted ? 1 : 0 }]);
      }
      if (changes.length) await library.writeAll(changes);
    },
    setRating: async (bookId, rating) => writeShelves(bookId, { rating: rating === null ? null : Math.min(5, Math.max(1, Math.round(rating))) }),
    importGoodreads: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    exportGoodreads: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    importKindle: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    kindleReview: async () => ({ matched: [], probable: [], missing: 0, readToMark: 0, markRead: true }),
    applyKindle: async () => ({ tagged: 0, markedRead: 0, missing: 0 }),
    kindleSummary: async () => ({ total: 0, inLibrary: 0, missing: 0, removed: 0, waiting: 0, lastAdded: null, covers: [] }),
    kindleMissing: async () => [],
    matchKindleManually: async () => { throw new Error(DESKTOP_ONLY); },
    setKindleRemoved: async () => {},
    hardcoverStatus: async () => ({ available: false, username: null, sendRatings: false }),
    koboStatus: async () => ({ account: null, books: 0, audiobooks: 0, locked: 0, checked: null, checking: false, downloading: null, problem: null }),
    koboBeginSignIn: async () => {
      throw new Error("Kobo works in the TBV app.");
    },
    koboOpenActivate: async () => undefined,
    koboFinishSignIn: async () => {
      throw new Error("Kobo works in the TBV app.");
    },
    koboCancelSignIn: async () => undefined,
    koboSignOut: async () => ({ account: null, books: 0, audiobooks: 0, locked: 0, checked: null, checking: false, downloading: null, problem: null }),
    koboCheckNow: async () => undefined,
    koboStop: async () => undefined,
    koboLockedBooks: async () => [],
    onKoboChanged: () => () => undefined,
    adobeLockedBooks: async () => [],
    onLockedBooksChanged: () => () => undefined,
    hardcoverSignIn: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    hardcoverSignOut: async () => ({ available: false, username: null, sendRatings: false }),
    hardcoverSetSending: async () => ({ available: false, username: null, sendRatings: false }),
    hardcoverSendAll: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    canvaStatus: async () => ({ available: false, name: null }),
    canvaSignIn: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    canvaSignOut: async () => ({ available: false, name: null }),
    canvaNewDesign: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    canvaDesign: async () => null,
    canvaImport: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    canvaImportFile: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    canvaExport: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    canvaOpen: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    onHardcoverNotice: () => () => undefined,
    onSharedBooks: () => () => undefined,
    bookText: async () => {
      throw new Error("Old Word (DOC) files open in the desktop app.");
    },
    fillCover: async () => false,
    fetchCover: async () => false,
    getProfile: async () => profile(),
    chooseAvatar: async () => {
      const file = await pickFile("image/png,image/jpeg,image/webp,image/gif");
      if (!file) return null;
      if (file.size > 4 * 1024 * 1024) throw new Error("choose a picture under 4 MB");
      const extension = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" }[file.type] ?? "png";
      // The same kind of name the desktop app gives it, so every device finds it.
      const name = `avatar-${crypto.randomUUID()}.${extension}`;
      await sync.addPicture(name, file);
      await db.setMeta(AVATAR, null);
      await writeProfile({ avatar: name });
      return profile();
    },
    clearAvatar: async () => {
      await db.setMeta(AVATAR, null);
      await writeProfile({ avatar: null });
      return profile();
    },
    setAccountName: async (name) => {
      const tidy = name.split(/\s+/).filter(Boolean).join(" ").slice(0, 60);
      await writeProfile({ name: tidy || null });
      return profile();
    },
    setDeviceName: async (name) => {
      await db.setMeta(DEVICE_NAME, name.split(/\s+/).filter(Boolean).join(" ").slice(0, 60) || null);
      return profile();
    },
    friends: async () => [],
    saveFriend: async () => {
      throw new Error("Oathkin works in the TBV app.");
    },
    removeFriend: async () => [],
    pickBooks: () => phoneImports.pick(false),
    pickFolder: () => phoneImports.pick(true),
    coverUrl: (path) => (/^(blob|data|https?):/.test(path) ? path : ""),
    bookFilePlaces: async () => ({ here: "C:\\Users\\you\\The Bound Vigil\\books\\sample.epub", cloud: null, service: null }),
    checkBookFile: async () => "Looking for: books/sample.epub\nFirst sync place: a folder (icloud)\n  File here: yes",
    readerBook: async (bookId) => {
      const before = find(bookId);
      return {
        book: bookPreview(bookId),
        publisher: before.publisher,
        language: before.language,
        fileSize: before.file_size ?? 0,
        previouslyOpenedAt: before.last_opened_at,
      };
    },
    openBook: async (bookId) => {
      const before = find(bookId);
      const progress: Row = { ...before, last_opened_at: now(), status: before.status === "unread" ? "in_progress" : before.status };
      await library.writeAll(before.want_to_read && progress.status === "in_progress"
        ? [["book_progress", progress], ["book_shelves", { ...before, want_to_read: 0 }]]
        : [["book_progress", progress]]);
      return {
        book: bookPreview(bookId),
        publisher: before.publisher,
        language: before.language,
        fileSize: before.file_size ?? 0,
        previouslyOpenedAt: before.last_opened_at,
      };
    },
    readBookFile: async (bookId) => {
      const b = find(bookId);
      const blob = await sync.bookFile(b.id, b.format);
      await refreshDownloaded();
      if (downloaded.has(b.id.replace(/^sha256:/, ""))) await notePhoneHas(b.id, true);
      return blob;
    },
    savePosition: async (bookId, locator) => {
      const p = locator.totalProgression;
      await writeProgress(bookId, {
        resume_locator: JSON.stringify(locator),
        total_progression: typeof p === "number" ? Math.min(1, Math.max(0, p)) : (find(bookId).total_progression ?? null),
      });
    },
    audiobook: async (bookId) => {
      const book = bookPreview(bookId);
      const a = audioRow(bookId);
      const ebook = a?.ebook_id ? library.book(a.ebook_id) : null;
      return {
        book,
        narrators: book.narrators ?? [],
        durationMs: a?.duration_ms ?? 0,
        chapters: parse<AudioChapter[]>(a?.chapters ?? null, []),
        parts: parse<AudioPart[]>(a?.parts ?? null, []),
        positionMs: book.resumeLocator?.audioMs ?? 0,
        ebook: ebook ? { id: ebook.id, name: bookPreview(ebook.id).title } : null,
      };
    },
    saveListening: async (bookId, positionMs, chapter) => {
      const duration = audioRow(bookId)?.duration_ms ?? 0;
      const before = find(bookId);
      const totalProgression = duration > 0 ? Math.min(1, Math.max(0, positionMs / duration)) : (before.total_progression ?? null);
      await writeProgress(bookId, {
        resume_locator: JSON.stringify({ audioMs: Math.round(positionMs), totalProgression, chapter }),
        total_progression: totalProgression,
        last_opened_at: now(),
        status: before.status === "unread" && positionMs > 0 ? "in_progress" : before.status,
      });
    },
    addTime: async (day, kind, seconds) => {
      const add = Math.min(15 * 60, Math.round(seconds));
      if (add <= 0) return;
      const before = library.row("time_log", [sync.deviceId, day, kind]);
      const total = Number(before?.seconds ?? 0) + add;
      await library.write("time_log", { device_id: sync.deviceId, day, kind, seconds: total, updated_at: now() });
    },
    timeSpent: async () => {
      const days = new Map<string, TimeSpent>();
      for (const r of library.rows("time_log")) {
        const day = String(r.day);
        const spent = days.get(day) ?? { day, read: 0, listen: 0 };
        if (r.kind === "read" || r.kind === "listen") spent[r.kind] += Number(r.seconds ?? 0);
        days.set(day, spent);
      }
      return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
    },
    linkEbook: async (audiobookId, ebookId) => {
      const a = audioRow(audiobookId);
      if (!a) throw new Error("That audiobook's details haven't arrived here yet.");
      await library.write("audiobook", { ...a, ebook_id: ebookId, updated_at: now() });
    },
    audiobookForEbook: async (ebookId) =>
      (library.rows("audiobooks").find((a) => a.ebook_id === ebookId && library.book(String(a.book_id)))?.book_id as string) ?? null,
    readAlongTiming: async (ebookId, audiobookId) => {
      const timing = library.row("read_along", [ebookId, audiobookId])?.timing;
      return typeof timing === "string" ? timing : null;
    },
    saveReadAlongTiming: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    readAlongPieces: async (ebookId, audiobookId) =>
      library
        .rows("read_along_pieces")
        .filter((r) => r.ebook_id === ebookId && r.audiobook_id === audiobookId && typeof r.anchors === "string")
        .map((r): [number, string] => [Number(r.piece), r.anchors as string])
        .sort((a, b) => a[0] - b[0]),
    saveReadAlongPiece: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    clearReadAlongPieces: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    // Lining up needs the audiobook's file, which the web version never keeps.
    readAlongPairs: async () => [],
    setReadAlongQueued: async () => undefined,
    orderReadAlongQueue: async () => undefined,
    onLiningUp: () => () => undefined,
    onLinedUp: () => () => undefined,
    onBookWordsWanted: () => () => undefined,
    saveBookWords: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    pauseLiningUp: async () => undefined,
    liningUpPaused: async () => ({ paused: false, until: null }),
    pauseLiningUpAfter: async () => undefined,
    onLiningUpPaused: () => () => undefined,
    wakeLiningUp: async () => undefined,
    speechModels: async () => [],
    removeSpeechModels: async () => undefined,
    // Audiobooks stream from Supabase here; nothing is kept on the phone.
    audioUrl: () => null,
    prepareStream: async (bookId) => {
      const b = library.book(bookId);
      if (!b) throw new Error("That audiobook's details haven't arrived here yet.");
      if (b.format === "tbvaudio")
        throw new Error("This audiobook is a folder of several files, which plays in the desktop app. Single-file audiobooks (M4B, MP3) play here.");
      const url = await sync.streamUrl(bookId, String(b.format));
      // Listened to here, so tidying Supabase keeps it.
      await notePhoneHas(bookId, true);
      return [url];
    },
    getAnnotations: async (bookId) =>
      annotationRows()
        .filter((a) => a.book_id === bookId && a.kind !== "book_note")
        .map(toAnnotation)
        .sort((a, b) => (a.locator.totalProgression ?? 0) - (b.locator.totalProgression ?? 0) || a.createdAt.localeCompare(b.createdAt)),
    saveAnnotation: async (input) => {
      if (input.color && !["rose", "amber", "sage", "slate"].includes(input.color)) throw new Error(`“${input.color}” isn't a highlight colour.`);
      const id = input.id ?? crypto.randomUUID();
      const old = library.row("annotations", [id]);
      const at = now();
      const row: Row = {
        id,
        book_id: input.bookId,
        kind: input.kind,
        excerpt: input.excerpt,
        note: clean(input.note),
        locator: JSON.stringify(input.locator),
        color: input.color ?? null,
        created_at: old?.created_at ?? at,
        updated_at: at,
        deleted_at: null,
      };
      await library.write("annotation", row);
      return toAnnotation(row);
    },
    deleteAnnotation: async (id) => {
      const a = library.row("annotations", [id]);
      if (a) await library.write("annotation", { ...a, deleted_at: now(), updated_at: now() });
    },
    getSetting: async (key) => db.meta.get(`setting.${key}`) ?? null,
    setSetting: async (key, value) => db.setMeta(`setting.${key}`, value),
    quit: async () => undefined,

    getCollectionsOverview: async () => {
      const all = bookById();
      const list = [...all.values()];
      const rows = collectionRows();
      const series = new Map<string, BookPreview[]>();
      for (const b of list) if (b.series?.trim()) series.set(b.series, [...(series.get(b.series) ?? []), b]);
      return {
        pinned: rows.filter((c) => c.pinned && c.kind !== "shelf").map((c) => summary(c, all)),
        smart: SMART.map((kind) => {
          const matching = list.filter(smartBooks[kind]);
          const members = kind === "recently_added" ? onceEach(matching.sort(smartOrder[kind])) : matching;
          return { kind, count: members.length, rating: averageRating(members) };
        }),
        collections: rows.filter((c) => c.kind !== "shelf").map((c) => summary(c, all)),
        series: [...series.entries()]
          .sort(([a], [b]) => a.localeCompare(b, undefined, { sensitivity: "base" }))
          .map(([name, members]) => {
            const ordered = members.sort((a, b) => (a.seriesIndex ?? 1e9) - (b.seriesIndex ?? 1e9) || byTitle(a, b));
            return { name, count: members.length, authors: [...new Set(ordered.map((b) => b.authors[0]).filter(Boolean))], covers: ordered.slice(0, 3).map(coverOf) };
          }),
      };
    },
    getCollection: async (ref) => ({
      collection: ref.kind === "collection" ? summary(collectionRow(ref.id)) : null,
      books: booksFor(ref),
    }),
    createCollection: async (input) => {
      if (input.kind === "shelf") throw new Error("only collections and reading lists can be made");
      const name = clean(input.name, MAX_NAME);
      if (!name) throw new Error("give the collection a name");
      const { kind, rules } = checkRules(input);
      const at = now();
      const position = Math.max(0, ...library.rows("collections").map((c) => Number(c.position ?? 0))) + 1;
      const row: Row = {
        id: crypto.randomUUID(),
        name,
        description: clean(input.description, MAX_DESCRIPTION),
        kind,
        badge: cleanBadge(input.badge),
        picture: null,
        pinned: input.pinned ? 1 : 0,
        position,
        created_at: at,
        updated_at: at,
        deleted_at: null,
        rules,
      };
      await library.write("collection", row);
      return summary(row);
    },
    countRuleMatches: async (rules) => books().filter((b) => matches(b, rules, extras(b.id))).length,
    updateCollection: async (id, input) => {
      const c = collectionRow(id);
      const at = now();
      if (c.kind === "shelf") {
        await library.write("collection", { ...c, badge: cleanBadge(input.badge), pinned: input.pinned ? 1 : 0, updated_at: at });
      } else {
        if (input.kind === "shelf") throw new Error("a collection can't become a shelf");
        const name = clean(input.name, MAX_NAME);
        if (!name) throw new Error("give the collection a name");
        const { kind, rules } = checkRules(input);
        await library.write("collection", {
          ...c,
          name,
          description: clean(input.description, MAX_DESCRIPTION),
          kind,
          badge: cleanBadge(input.badge),
          pinned: input.pinned ? 1 : 0,
          updated_at: at,
          rules,
        });
        if (c.kind !== "reading_list" && kind === "reading_list") {
          const order = memberRows(id)
            .sort((a, b) => String(a.added_at).localeCompare(String(b.added_at)))
            .map((m) => String(m.book_id));
          await renumber(id, order);
        }
      }
      return summary(collectionRow(id));
    },
    deleteCollection: async (id) => {
      const c = collectionRow(id);
      if (c.kind === "shelf") throw new Error("the built-in shelves can't be deleted");
      await library.write("collection", { ...c, deleted_at: now(), updated_at: now() });
    },
    setCollectionPicture: async (id, picture) => {
      const ok = !picture || /^gallery:[a-z-]{1,32}$/.test(picture) || /^cover:sha256:/.test(picture);
      if (!ok) throw new Error("that picture can't be used");
      await library.write("collection", { ...collectionRow(id), picture, updated_at: now() });
      return summary(collectionRow(id));
    },
    pickCollectionPicture: async () => {
      throw new Error("Choosing a picture of your own works in the desktop app.");
    },
    setCollectionPictureFile: async () => {
      throw new Error("Choosing a picture of your own works in the desktop app.");
    },
    addToCollection: async (id, bookIds) => {
      const c = collectionRow(id);
      if (c.kind === "shelf") throw new Error("books join a shelf from their own menu");
      if (c.rules) throw new Error("this collection fills itself from its rules");
      const at = now();
      const live = memberRows(id);
      let position = Math.max(0, ...live.map((m) => Number(m.position ?? 0)));
      const changes: [string, Row][] = [];
      for (const bookId of bookIds) {
        if (!library.book(bookId) || live.some((m) => m.book_id === bookId)) continue;
        changes.push(["collection_book", { collection_id: id, book_id: bookId, added_at: at, position: ++position, removed_at: null, updated_at: at }]);
      }
      await library.writeAll(changes);
    },
    removeFromCollection: async (id, bookId) => {
      const m = library.row("collection_books", [id, bookId]);
      if (m && !m.removed_at) await library.write("collection_book", { ...m, removed_at: now(), updated_at: now() });
    },
    moveCollection: async (id, toIndex) => {
      const own = collectionRows().filter((c) => c.kind !== "shelf");
      const from = own.findIndex((c) => c.id === id);
      if (from < 0) throw new Error("that collection no longer exists");
      const [moved] = own.splice(from, 1);
      own.splice(Math.min(toIndex, own.length), 0, moved);
      const at = now();
      await library.writeAll(
        own.flatMap((c, i): [string, Row][] => (Number(c.position) === i + 2 ? [] : [["collection", { ...c, position: i + 2, updated_at: at }]])),
      );
    },
    moveInCollection: async (id, bookId, toIndex) => {
      const order = membersOf(collectionRow(id)).map((b) => b.id as string);
      const from = order.indexOf(bookId);
      if (from < 0) return;
      order.splice(from, 1);
      order.splice(Math.min(toIndex, order.length), 0, bookId);
      await renumber(id, order);
    },
    collectionsForBook: async (bookId) => {
      const live = new Set(collectionRows().filter((c) => c.kind !== "shelf").map((c) => String(c.id)));
      return library
        .rows("collection_books")
        .filter((m) => m.book_id === bookId && !m.removed_at && live.has(String(m.collection_id)))
        .map((m) => String(m.collection_id));
    },

    getNotes: async (q) => notesPageOf(noteItems(), q, (id) => books().find((b) => b.id === id)?.lastOpenedAt),
    setNotePinned: async (id, pinned) => {
      const p = library.row("personal_notes", [id]);
      const pinnedAt = pinned ? now() : null;
      if (p && !p.deleted_at) await library.write("personal_note_mark", { ...p, pinned_at: pinnedAt });
      else await library.write("annotation_mark", { ...annotationRow(id), pinned_at: pinnedAt });
    },
    setNoteProject: async () => {
      throw new Error("Tie notes to your books in TBV on your computer or iPhone.");
    },
    setNoteTags: async (id, tags) => {
      const kept = cleanTags(tags);
      const p = library.row("personal_notes", [id]);
      if (p && !p.deleted_at) await library.write("personal_note_mark", { ...p, tags: JSON.stringify(kept) });
      else await library.write("annotation_mark", { ...annotationRow(id), tags: JSON.stringify(kept) });
      return kept;
    },
    saveBookNote: async (bookId, id, text) => {
      const body = clean(text);
      if (!body) throw new Error("the note is empty");
      const at = now();
      if (id) {
        const a = annotationRow(id);
        if (a.kind !== "book_note") throw new Error("that note no longer exists");
        await library.write("annotation", { ...a, note: body, updated_at: at });
        return note(id);
      }
      find(bookId);
      const fresh = crypto.randomUUID();
      await library.write("annotation", {
        id: fresh,
        book_id: bookId,
        kind: "book_note",
        excerpt: "",
        note: body,
        locator: "{}",
        color: null,
        created_at: at,
        updated_at: at,
        deleted_at: null,
      });
      return note(fresh);
    },
    savePersonalNote: async (id, title, body, tags) => {
      const write = (row: Row) => library.writeAll(tags === undefined
        ? [["personal_note", row]]
        : [["personal_note", row], ["personal_note_mark", { ...row, tags: JSON.stringify(cleanTags(tags)) }]]);
      const t = clean(title, MAX_TITLE);
      const b = clean(body);
      if (!t && !b) throw new Error("the note is empty");
      const at = now();
      if (id) {
        const p = library.row("personal_notes", [id]);
        if (!p || p.deleted_at) throw new Error("that note no longer exists");
        await write({ ...p, title: t, body: b ?? "", updated_at: at });
        return note(id);
      }
      const fresh = crypto.randomUUID();
      await write({ id: fresh, title: t, body: b ?? "", created_at: at, updated_at: at, deleted_at: null });
      return note(fresh);
    },
    setAnnotationNote: async (id, text) => {
      const a = annotationRow(id);
      if (a.kind !== "highlight" && a.kind !== "note") throw new Error("that note no longer exists");
      await library.write("annotation", { ...a, note: clean(text), updated_at: now() });
      return note(id);
    },
    deleteNote: async (id, kind) => {
      if (kind === "personal") {
        const p = library.row("personal_notes", [id]);
        if (p) await library.write("personal_note", { ...p, deleted_at: now(), updated_at: now() });
      } else await api.deleteAnnotation(id);
    },

    libraryInfo: async () => {
      let bytes = 0;
      for (const p of await db.filePaths()) bytes += (await db.getFile(p))?.size ?? 0;
      return { database: "This browser", booksDir: "This browser", schemaVersion: 8, bookCount: library.listed().length, databaseBytes: 0, booksBytes: bytes };
    },
    exportLibrary: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    exportNotesArchive: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    exportNotesMarkdown: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    createBackup: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    restoreBackup: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    coverAccent: async (bookId) => {
      const url = sync.coverUrls.get(bookId.replace(/^sha256:/, ""));
      return url ? accentOf(url) : null;
    },
    showFolder: async () => undefined,
    syncOverview: async () => sync.overview(),
    syncNow: () => sync.now(true),
    syncSoon: async () => undefined,
    syncSignIn: (email, password, create) => sync.signIn(email, password, create),
    syncSignOut: () => sync.signOut(),
    setSupabaseProject: (project) => sync.setProject(project),
    setSyncProvider: async (provider) => {
      if (provider.kind !== "supabase") throw new Error("The web version syncs through Supabase only.");
      return false;
    },
    wouldRestartSync: async () => false,
    setAlsoSync: async () => {
      throw new Error("The web version syncs through Supabase only.");
    },
    chooseFolder: async () => null,
    suggestSyncFolder: async () => null,
    welcomedBack: async () => false,
    cloudSignIn: async () => {
      throw new Error("The web version syncs through Supabase only.");
    },
    cloudServices: async () => [],
    checkForUpdate: async () => ({ canUpdate: false, current: "", version: null, notes: null }),
    installUpdate: async () => {
      throw new Error("The web version is always the newest.");
    },
    onUpdateProgress: () => () => undefined,
    licenseStatus: async () => {
      throw new Error("Buying TBV happens in the app.");
    },
    buyLicense: async () => {
      throw new Error("Buying TBV happens in the app.");
    },
    restoreLicense: async () => {
      throw new Error("Buying TBV happens in the app.");
    },
    unlockLicense: async () => {
      throw new Error("Buying TBV happens in the app.");
    },
    activateLicense: async () => {
      throw new Error("Activation happens in the Android app.");
    },
    resolveSyncConflict: async () => undefined,
    downloadBook: async (bookId) => {
      await api.readBookFile(bookId);
    },
    bookLocations: async () => [],
    keepDownload: async () => undefined,
    coverOnView: async () => null,
    allTags: async (): Promise<TagCount[]> => tagCounts(books()),
    detailSuggestions: async (field) => suggestionsFrom(books(), field),
    addTag: async (bookIds, tag) => {
      const typed = cleanTag(tag);
      if (!typed) throw new Error("Type a tag first.");
      const kept = tagCounts(books()).find((t) => t.name.toLowerCase() === typed.toLowerCase())?.name ?? typed;
      const at = now();
      const changes: [string, Row][] = [];
      for (const id of bookIds) {
        if (!library.book(id)) continue;
        const has = tagsOf(id);
        if (has.length >= 50 || has.some((t) => t.toLowerCase() === kept.toLowerCase())) continue;
        changes.push(["book_tag", { book_id: id, tag: kept, added_at: at, removed_at: null, updated_at: at }]);
      }
      await library.writeAll(changes);
      return kept;
    },
    removeTag: async (bookIds, tag) => {
      const ids = new Set(bookIds);
      const at = now();
      await library.writeAll(
        library
          .rows("book_tags")
          .filter((t) => ids.has(String(t.book_id)) && !t.removed_at && String(t.tag).toLowerCase() === tag.toLowerCase())
          .map((t): [string, Row] => ["book_tag", { ...t, removed_at: at, updated_at: at }]),
      );
    },
    setBookTags: async (bookId, tags) => {
      find(bookId);
      const wanted = new Map<string, string>();
      for (const t of tags.map(cleanTag)) if (t && wanted.size < 50) wanted.set(t.toLowerCase(), t);
      const have = tagsOf(bookId);
      for (const t of have) if (!wanted.has(t.toLowerCase())) await api.removeTag([bookId], t);
      for (const t of wanted.values()) if (!have.some((h) => h.toLowerCase() === t.toLowerCase())) await api.addTag([bookId], t);
    },
    // The preview and the web version leave this to TBV on the computer, where duplicates are cleaned up.
    mergeReading: async () => undefined,
    keepTogether: async () => {
      throw new Error("Keep copies together on your computer.");
    },
    keepApart: async (bookId) => library.write("book_same", { ...find(bookId), same_as: null }),
    bookFiles: async (bookId) =>
      library
        .books()
        .filter((b) => b.id === bookId || b.same_as === bookId)
        .sort((a, b) => Number(a.id !== bookId) - Number(b.id !== bookId) || a.format.localeCompare(b.format))
        .map((b) => ({ id: b.id, format: b.format.toLowerCase(), size: b.file_size ?? 0, downloaded: downloaded.has(b.id.replace(/^sha256:/, "")) })),
    deleteBook: async (bookId) => {
      const b = find(bookId);
      const at = now();
      const changes: [string, Row][] = [["book", { ...b, deleted_at: at, forgotten_at: null }]];
      for (const a of library.rows("annotations"))
        if (a.book_id === bookId && !a.deleted_at) changes.push(["annotation", { ...a, deleted_at: at, updated_at: at }]);
      for (const m of library.rows("collection_books"))
        if (m.book_id === bookId && !m.removed_at) changes.push(["collection_book", { ...m, removed_at: at, updated_at: at }]);
      for (const t of library.rows("book_tags"))
        if (t.book_id === bookId && !t.removed_at) changes.push(["book_tag", { ...t, removed_at: at, updated_at: at }]);
      await library.writeAll(changes);
      await db.deleteFile(`books/${bookId.replace(/^sha256:/, "")}.${b.format}`).catch(() => undefined);
      await sync.eraseBook(bookId, b.format).catch(() => undefined);
      await refreshDownloaded();
    },
    // A browser saves each book to its downloads.
    saveCopies: async (bookIds) => {
      let saved = 0;
      for (const id of bookIds) {
        const b = find(id);
        const blob = await sync.bookFile(b.id, b.format);
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = copyName(b.title, listOf(b.authors), b.format);
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
        saved++;
      }
      return { saved, folder: "your downloads" };
    },
    // Out of the library everywhere; notes, tags, collections and the cloud file wait for it to come back.
    deletedBooks: async () =>
      library
        .rows("books")
        .filter((b) => b.deleted_at && !b.forgotten_at)
        .sort((a, b) => String(b.deleted_at).localeCompare(String(a.deleted_at)))
        .map((b) => ({ id: String(b.id), title: String(b.title), authors: listOf(b.authors as string | null), format: String(b.format), deletedAt: String(b.deleted_at), daysLeft: 0 })),
    // The web version deletes at once, with no bin.
    restoreDeleted: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    deleteNow: async (bookId) => {
      const b = library.rows("books").find((r) => r.id === bookId && r.deleted_at && !r.forgotten_at);
      if (b) await library.writeAll([["book", { ...b, forgotten_at: now() }]]);
    },
    deleteBinAll: async () => {
      const gone = library.rows("books").filter((r) => r.deleted_at && !r.forgotten_at);
      for (const b of gone) await library.writeAll([["book", { ...b, forgotten_at: now() }]]);
      return gone.length;
    },
    forgetDeleted: async (bookId) => {
      const b = library.rows("books").find((r) => r.id === bookId && r.deleted_at && !r.forgotten_at);
      if (b) await library.writeAll([["book", { ...b, forgotten_at: now() }]]);
    },
    forgetDeletedMany: async (bookIds) => {
      const ids = new Set(bookIds);
      const changes: [string, Row][] = library
        .rows("books")
        .filter((r) => ids.has(String(r.id)) && r.deleted_at && !r.forgotten_at)
        .map((b) => ["book", { ...b, forgotten_at: now() }]);
      if (changes.length) await library.writeAll(changes);
      return changes.length;
    },
    setHidden: async (bookIds, hidden) => {
      const changes: [string, Row][] = [];
      for (const id of bookIds) {
        const b = library.book(id);
        if (b && !!b.hidden_at !== hidden) changes.push(["book_hidden", { ...b, hidden_at: hidden ? now() : null }]);
      }
      if (changes.length) await library.writeAll(changes);
      return changes.length;
    },
    hiddenCount: async () => library.hiddenListed().length,
    hiddenLock: async () => {
      const row = library.rows("hidden_lock").find((r) => r.id === "hidden");
      return row ? { salt: String(row.salt), hash: String(row.hash), rounds: Number(row.rounds) } : null;
    },
    setHiddenLock: async (lock) => {
      await library.write("hidden_lock", { id: "hidden", salt: lock.salt, hash: lock.hash, rounds: lock.rounds, updated_at: now() });
    },
    // The web version has no face or fingerprint check: the password opens Hidden.
    deviceUnlockKind: async () => null,
    deviceUnlock: async () => false,
    removeDownload: async (bookId) => {
      const b = find(bookId);
      await db.deleteFile(`books/${bookId.replace(/^sha256:/, "")}.${b.format}`);
      await refreshDownloaded();
      await notePhoneHas(bookId, false);
      library.changed();
    },
    findDuplicates: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    bookCovers: async () => ({ groups: [{ part: "", label: "This book", covers: [] }], current: "", omnibus: null }),
    addBookCoverFromDevice: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    addBookCoverPicture: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    chooseBookCover: async () => {},
    renameBookCover: async () => {},
    removeBookCover: async () => {},
    keepCoverFrom: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    setOmnibusPartDone: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    setOmnibusPartRating: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    setOmnibusPartStart: async () => {},
    omnibusContents: async () => [],
    omnibusReached: async () => false,
    fillOmnibusCovers: async () => 0,
    bookDetails: async (bookId) => {
      const b = find(bookId);
      const own = new Set(collectionRows().filter((c) => c.kind !== "shelf").map((c) => String(c.id)));
      const names = new Map(collectionRows().map((c) => [String(c.id), String(c.name)]));
      return {
        book: bookPreview(bookId),
        fields: detailFields(b),
        fileSize: Number(b.file_size) || 0,
        filePath: null,
        collections: library
          .rows("collection_books")
          .filter((m) => m.book_id === bookId && !m.removed_at && own.has(String(m.collection_id)))
          .map((m) => ({ id: String(m.collection_id), name: names.get(String(m.collection_id)) ?? "" })),
        annotations: annotationRows().filter((a) => a.book_id === bookId).length,
      };
    },
    editDetails: async (bookIds, changes) => {
      const cleaned = changes.map((c) => ({ ...c, value: c.value === null ? null : cleanValue(c.field, c.value) }));
      const at = now();
      const writes: [string, Row][] = [];
      const removes: [string, unknown[]][] = [];
      for (const id of bookIds) {
        if (!library.book(id)) continue;
        for (const c of cleaned) {
          if (c.value === null) {
            if (library.row("metadata_overrides", [id, c.field])) removes.push(["override", [id, c.field]]);
          } else writes.push(["override", { book_id: id, field: c.field, value: c.value, updated_at: at }]);
        }
      }
      await library.writeAll(writes);
      await library.remove(removes);
    },
    resetDetails: async (bookId, alsoFetched) => {
      const mine = (table: "metadata_overrides" | "metadata_fetched", kind: string) =>
        library
          .rows(table)
          .filter((o) => o.book_id === bookId && (table === "metadata_overrides" || o.source !== "file"))
          .map((o): [string, unknown[]] => [kind, [bookId, o.field]]);
      await library.remove([...mine("metadata_overrides", "override"), ...(alsoFetched ? mine("metadata_fetched", "fetched") : [])]);
    },
    searchDetailsMore: async () => [],
    // The phone version served by the computer is turned on there.
    homeStatus: async () => ({ on: false, addresses: [], code: null, qr: null, phones: 0, problem: null }),
    setHome: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    newHomeCode: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    forgetHomePhones: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    onHomeChanged: () => () => undefined,
    // Finding a series' missing books happens in the desktop app.
    findSeriesBooks: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    seriesReview: async (name) => ({ name, checkedAt: null, listed: 0, owned: 0, missing: [], matches: [], ownedBooks: [] }),
    hideSeriesBook: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    removeListedSeriesBook: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    markSeriesBookRead: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    addSeriesBook: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    removeSeriesBook: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    approveSeriesMatches: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    denySeriesMatches: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    saveFetched: async (bookId, source, values) => {
      find(bookId);
      const at = now();
      const writes: [string, Row][] = [];
      for (const [field, value] of Object.entries(values)) {
        const v = cleanValue(field as DetailField["field"], value);
        if (v && v !== "[]") writes.push(["fetched", { book_id: bookId, field, value: v, source, updated_at: at }]);
      }
      await library.writeAll(writes, writes.flatMap(([, row]) => library.row("metadata_overrides", [bookId, row.field]) ? [["override", [bookId, row.field]]] : []));
    },
    dismissDuplicates: async () => undefined,
    shareBestCover: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    // A browser can't reach drives or send email; the desktop app does that.
    listEreaders: async () => [],
    ejectEreader: async () => {
      throw new Error(SENDING_DESKTOP_ONLY);
    },
    setCloseToTray: async () => {},
    setStartWithWindows: async () => {
      throw new Error("Starting with Windows works in the desktop app.");
    },
    startWithWindows: async () => false,
    copyToEreader: async () => {
      throw new Error(SENDING_DESKTOP_ONLY);
    },
    kindleEmailSettings: async () => null,
    saveKindleEmail: async () => {
      throw new Error(SENDING_DESKTOP_ONLY);
    },
    forgetKindleEmail: async () => undefined,
    sendToKindle: async () => {
      throw new Error(SENDING_DESKTOP_ONLY);
    },
    sendKindleTest: async () => {
      throw new Error(SENDING_DESKTOP_ONLY);
    },
    ...serverStub(),
    onSync: ({ status, libraryChanged }) => {
      const stops: (() => void)[] = [];
      if (status) stops.push(sync.onStatus(status));
      if (libraryChanged) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        stops.push(
          library.subscribe(() => {
            clearTimeout(timer);
            timer = setTimeout(libraryChanged, 150);
          }),
        );
      }
      return () => stops.forEach((s) => s());
    },
  };
  return api;
}

/** Asks for one file from the phone or computer. Null if cancelled. */
function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = accept;
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.oncancel = () => resolve(null);
    input.click();
  });
}

/** The cover's most telling colour, as #rrggbb: its average, skipping near-white and near-black. */
async function accentOf(url: string): Promise<string | null> {
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const g = canvas.getContext("2d");
    if (!g) return null;
    g.drawImage(img, 0, 0, 24, 24);
    const px = g.getImageData(0, 0, 24, 24).data;
    let r = 0,
      gr = 0,
      b = 0,
      n = 0;
    for (let i = 0; i < px.length; i += 4) {
      const sum = px[i] + px[i + 1] + px[i + 2];
      if (sum < 60 || sum > 700) continue;
      r += px[i];
      gr += px[i + 1];
      b += px[i + 2];
      n++;
    }
    if (!n) return null;
    const hex = (v: number) => Math.round(v / n).toString(16).padStart(2, "0");
    return `#${hex(r)}${hex(gr)}${hex(b)}`;
  } catch {
    return null;
  }
}
