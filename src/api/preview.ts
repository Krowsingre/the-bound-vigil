// Sample data for looking at screens in an ordinary browser while designing.
// It is never used inside the desktop app (see api/index.ts), and the shell
// shows a "Preview" badge whenever it is active.

import { PIN_LIMIT, PIN_LIMIT_MESSAGE, TOP_FIVE, TOP_FIVE_FULL, upNextChanges } from "../library/shelfLimits";
import type { Api } from "./index";
import type { AuthorName } from "./types";
import { firstLast, lastFirst } from "../lib/authorNames";
import { previewCollections } from "../preview/collections";
import { previewNotes, sampleAnnotations } from "../preview/notes";
import { sampleEpub } from "../preview/sampleEpub";
import { previewMove } from "../preview/move";
import { previewServers } from "../preview/servers";
import { cleanTag, isAudio, isDocument, queryBooks, tagCounts } from "../lib/queryBooks";
import { sampleTime } from "../lib/timeSpent";
import { duplicateGroups } from "../lib/duplicates";
import { cleanValue, DETAIL_FIELDS, previewFields, suggestionsFrom } from "../lib/details";
import { DESKTOP_ONLY } from "../ereaders/ereaders";
import { importsViewOf } from "../imports/view";
import { previewWriting } from "../preview/writing";
import { previewKindle } from "../preview/kindle";
import { browseStub } from "../preview/browse";
import type {

  ReadingGoal,
  Suggestion,
  AiShown,
  AlikeIgnored,
  ItemKind,
  DeviceUnlockKind,
  HiddenLock,
  BookLocation,
  StoredFile,
  Audiobook,
  AudioChapter,
  DetailField,
  DetailFieldName,
  ProviderView,
  Annotation,
  BookPreview,
  StatusMark,
  Ereader,
  HardcoverStatus,
  KoboLockedBook,
  KoboView,
  LicenseView,
  HomeViewModel,
  KindleEmailView,
  ImportItem,
  Profile,
  Friend,
  SeriesEntry,
  SeriesReview,
  HomeStatus,
  SyncOverview,
  SyncActivity,
  TimeSpent,
  DeletedBook,
} from "./types";

/** Which person each book means by an author's name, in the preview: "bookId|name" to tag. */
const previewPeople = new Map<string, string>();
// Authors' names as Edit author keeps them (author_names.rs), for this visit.
const previewNames = new Map<string, { sortAs: string | null; sameAs: string | null }>();
function previewAuthorName(name: string): AuthorName {
  const key = name.trim().toLowerCase();
  const saved = previewNames.get(key);
  const alsoAs = [...previewNames]
    .filter(([, v]) => v.sameAs?.toLowerCase() === key)
    .map(([k]) => k.replace(/\b\w/g, (c) => c.toUpperCase()))
    .sort();
  return { name: name.trim(), sortAs: saved?.sortAs ?? lastFirst(firstLast(name)), sortFrom: saved?.sortAs ? "set" : "guess", sameAs: saved?.sameAs ?? null, alsoAs };
}

const day = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * day).toISOString();

let next = 1;
/** Attunement › Accessibility › Start with Windows, in the preview. */
let previewStartsWithWindows = false;

const activityListeners = new Set<(activity: SyncActivity) => void>();
// `?activity` shows a sync underway in both places, for reviewing the Sync activity page.
const secondsAgo = (s: number) => new Date(Date.now() - s * 1000).toISOString();
let previewActivity: SyncActivity = new URLSearchParams(location.search).has("activity")
  ? {
      running: true,
      startedAt: secondsAgo(40),
      finishedAt: null,
      places: [
        {
          lane: "main",
          provider: { kind: "supabase", service: null, location: null, username: null },
          step: "files",
          received: 12,
          sent: 3,
          toSend: 3,
          filesTotal: 6,
          filesDone: 2,
          bytesTotal: 18_400_000,
          bytesDone: 4_100_000,
          current: { lane: "main", direction: "up", what: "The Left Hand of Darkness", bytes: 2_300_000, at: secondsAgo(2), problem: null },
          finished: false,
          problem: null,
        },
        {
          lane: "also",
          provider: { kind: "folder", service: "icloud", location: "C:\\Users\\embre\\iCloudDrive\\The Bound Vigil", username: null },
          step: null,
          received: 0,
          sent: 15,
          toSend: 15,
          filesTotal: 9,
          filesDone: 9,
          bytesTotal: 412_000_000,
          bytesDone: 412_000_000,
          current: null,
          finished: true,
          problem: null,
        },
      ],
      recent: [
        { lane: "main", direction: "up", what: "The cover of Piranesi", bytes: 180_000, at: secondsAgo(6), problem: null },
        { lane: "main", direction: "up", what: "Piranesi", bytes: 3_900_000, at: secondsAgo(9), problem: null },
        { lane: "also", direction: "up", what: "Project Hail Mary (audiobook)", bytes: 398_000_000, at: secondsAgo(14), problem: null },
        { lane: "main", direction: "down", what: "A collection picture", bytes: 420_000, at: secondsAgo(20), problem: null },
        { lane: "main", direction: "down", what: "The Name of the Wind", bytes: 0, at: secondsAgo(25), problem: "It isn't in the cloud yet." },
        { lane: null, direction: "down", what: "Dune", bytes: 1_200_000, at: secondsAgo(3600), problem: null },
      ],
      changes: [
        { lane: "main", direction: "down", what: "Reading place: Warlock", at: secondsAgo(4) },
        { lane: "main", direction: "down", what: "Highlight: Warlock", at: secondsAgo(4) },
        { lane: "main", direction: "down", what: "Queue Shelf, favourite or rating: Piranesi", at: secondsAgo(5) },
        { lane: "main", direction: "up", what: "Reading place: The Left Hand of Darkness", at: secondsAgo(11) },
        { lane: "also", direction: "up", what: "Compendium: Winter reading", at: secondsAgo(16) },
      ],
      sharing: [
        { what: "Looked for Grimoire from 192.168.1.23: 1 listening (192.168.1.40), 1 found", at: secondsAgo(30), problem: null },
        { what: "Bringing in books from Oathkin", at: secondsAgo(90), problem: "The shared book couldn't be opened." },
      ],
      background: [{ what: "Synced while TBV was away", at: secondsAgo(1800), problem: null }],
    }
  : { running: false, startedAt: null, finishedAt: null, places: [], recent: [], changes: [], sharing: [], background: [] };

// `?imports` shows an import underway, for reviewing the Imports page.
const MB = 1024 * 1024;
let imports: ImportItem[] = new URLSearchParams(location.search).has("imports")
  ? [
      ["Carmilla.epub", 0.4, "imported", "Carmilla"],
      ["The Monk.epub", 0.9, "imported", "The Monk"],
      ["Wuthering Heights.epub", 0.6, "alreadyInLibrary", "Wuthering Heights"],
      ["Notes from a scan.pdf", 2.2, "failed", ""],
      ["Melmoth the Wanderer.pdf", 38, "reading", ""],
      ["Uncle Silas.epub", 1.1, "waiting", ""],
      ["The Castle of Otranto.epub", 0.3, "waiting", ""],
      ["Vathek.mobi", 0.7, "waiting", ""],
      ["The Italian.azw3", 1.4, "waiting", ""],
    ].map(([name, size, state, title], i): ImportItem => {
      const path = `C:\\Users\\you\\iCloudDrive\\Books\\${name}`;
      const bytes = Math.round((size as number) * MB);
      const done = state !== "waiting" && state !== "reading";
      return {
        id: i + 1,
        path,
        name: name as string,
        bytes,
        bytesRead: state === "reading" ? Math.round(bytes * 0.42) : done ? bytes : 0,
        stage: done ? "done" : (state as "waiting" | "reading"),
        result: !done
          ? null
          : state === "failed"
            ? { outcome: "failed", path, reason: "the file is damaged or not a PDF" }
            : { outcome: state as "imported" | "alreadyInLibrary", path, bookId: `sha256:${i}`, title: title as string },
      };
    })
  : [];
// `?license=expired` (or `=ending`, `=owned`) shows that state of the trial;
// `=welcome` is an iPhone copy not yet bought (no trial there);
// `=lifetime` (or `=yearly`) an iPhone copy bought on that plan, for the
// App Store review pictures of each Publisher purchase.
// `=android` is the Android test version before its activation key is in.
const licenseParam = new URLSearchParams(location.search).get("license");
const lifetimeIPhone = licenseParam === "lifetime" || licenseParam === "yearly";
let previewLicense: LicenseView = {
  state: licenseParam === "expired" || licenseParam === "welcome" || licenseParam === "android" ? "expired" : licenseParam === "owned" || lifetimeIPhone ? "owned" : "trial",
  daysLeft: licenseParam === "expired" || licenseParam === "welcome" || licenseParam === "owned" ? 0 : licenseParam === "ending" ? 2 : 21,
  trialEnds: Math.floor(Date.now() / 1000) + (licenseParam === "ending" ? 2 : 21) * 86_400,
  trialDays: licenseParam === "welcome" || licenseParam === "android" ? 0 : 30,
  shop: licenseParam === "android" ? "android" : licenseParam === "welcome" || lifetimeIPhone ? "apple" : "microsoft",
  ...(licenseParam === "android" ? { deviceCode: "K7QFM-2XHRA" } : {}),
  ...(lifetimeIPhone ? { plan: licenseParam as "lifetime" | "yearly" } : {}),
  price: "$59.99",
  yearlyPrice: "$19.99",
  monthlyPrice: "$2.99",
  freeMonth: licenseParam === "welcome",
  publisher: false,
  publisherPrice: "$119.99",
  publisherYearlyPrice: "$39.99",
  publisherMonthlyPrice: "$9.99",
  upgradePrice: "$60.00",
};
// `?kobo` shows Kobo signed in, and `?kobo=downloading` part-way through bringing books in.
const KOBO_OUT: KoboView = { account: null, books: 0, audiobooks: 0, locked: 0, checked: null, checking: false, downloading: null, problem: null };
const KOBO_IN: KoboView = { account: "reader@example.com", books: 312, audiobooks: 6, locked: 3, checked: new Date().toISOString(), checking: false, downloading: null, problem: null, inArchive: 14 };
const koboParam = new URLSearchParams(location.search).get("kobo");
let kobo: KoboView =
  koboParam === null ? { ...KOBO_OUT } : koboParam === "downloading" ? { ...KOBO_IN, checking: true, downloading: [121, 318] } : { ...KOBO_IN };
const PREVIEW_KOBO_LOCKED: KoboLockedBook[] = [
  { id: "k1", title: "The Glass Orchard", author: "Mara Ellison", coverUrl: null, audiobook: false, link: "https://www.kobo.com/" },
  { id: "k2", title: "A Lantern for Winter", author: "Tobias Wren", coverUrl: null, audiobook: false, link: "https://www.kobo.com/" },
  { id: "k3", title: "Salt Roads", author: "Ines Calder", coverUrl: null, audiobook: true, link: "https://www.kobo.com/" },
];

// `?hardcover` shows Hardcover signed in, for reviewing Settings.
let hardcover: HardcoverStatus = new URLSearchParams(location.search).has("hardcover")
  ? { available: true, username: "wrenhale", sendRatings: true }
  : { available: true, username: null, sendRatings: false };
// `?canva` shows Canva connected. Designs "made" here bring back a plain picture.
let canva = { available: true, name: new URLSearchParams(location.search).has("canva") ? "Wren Hale" : (null as string | null) };
const canvaDesigns = new Map<string, { width: number; height: number; title: string }>();
async function previewCanvaPicture(id: string, format: "png" | "jpg" | "pdf"): Promise<Uint8Array> {
  const d = canvaDesigns.get(id) ?? { width: 1600, height: 2560, title: "Design" };
  const c = document.createElement("canvas");
  c.width = Math.min(d.width, 1600);
  c.height = Math.round((c.width * d.height) / d.width);
  const ctx = c.getContext("2d")!;
  const g = ctx.createLinearGradient(0, 0, c.width, c.height);
  g.addColorStop(0, "#7d2ae8");
  g.addColorStop(1, "#00c4cc");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = "#fff";
  ctx.font = `600 ${Math.round(c.width / 12)}px Georgia, serif`;
  ctx.textAlign = "center";
  ctx.fillText("Made in Canva", c.width / 2, c.height / 2);
  const blob = await new Promise<Blob>((done) => c.toBlob((b) => done(b!), format === "jpg" ? "image/jpeg" : "image/png", 0.92));
  return new Uint8Array(await blob.arrayBuffer());
}
// `?ereaders` shows a Kindle and a Kobo plugged in, and Kindle by email set
// up, for reviewing the Send dialog and Attune › E-readers. Sending itself
// only works in the desktop app.
const showReaders = new URLSearchParams(location.search).has("ereaders");
const sampleReaders: Ereader[] = showReaders
  ? [
      { kind: "kindle", name: "Kindle", root: "E:\\", booksFolder: "E:\\documents", formats: ["mobi", "azw", "azw3", "pdf", "txt"] },
      { kind: "kobo", name: "Kobo", root: "F:\\", booksFolder: "F:\\", formats: ["epub", "pdf", "mobi", "txt", "cbz"] },
      { kind: "other", name: "G:\\", root: "G:\\", booksFolder: "G:\\Books", formats: [] },
    ]
  : [];
let kindleEmail: KindleEmailView | null = showReaders
  ? {
      server: "smtp.gmail.com",
      port: 587,
      security: "starttls",
      username: "wren.hale@gmail.com",
      hasPassword: true,
      from: "wren.hale@gmail.com",
      kindle: "wren_hale@kindle.com",
    }
  : null;
function book(title: string, author: string, extra: Partial<BookPreview> = {}): BookPreview {
  const n = next++;
  return {
    id: `sha256:${n.toString(16).padStart(64, "0")}`,
    title,
    authors: [author],
    coverPath: null,
    format: "epub",
    synopsis: null,
    series: null,
    seriesIndex: null,
    addedAt: ago(n * 1.7),
    lastOpenedAt: null,
    status: "unread",
    totalProgression: null,
    resumeLocator: null,
    availability: "local",
    remotePositions: [],
    favorite: false,
    wantToRead: false,
    rating: null,
    finishedAt: extra.status === "read" ? ago(n * 3) : null,
    tags: [],
    inCloud: n % 3 !== 0,
    genres: [],
    // The French classics are in French, so the language filter has something to show.
    language: ["Alexandre Dumas", "Émile Zola", "Gustave Flaubert", "Victor Hugo"].includes(author) ? "fr" : "en",
    ...extra,
  };
}

const reading = (p: number, daysAgo: number): Partial<BookPreview> => ({
  status: "in_progress",
  totalProgression: p,
  lastOpenedAt: ago(daysAgo),
});

/** Preview: books remembered as deleted. */
let deletedSample: DeletedBook[] = [
  { id: "sha256:deleted-1", title: "La Peste", authors: ["Albert Camus"], format: "epub", deletedAt: "2026-11-20T23:58:00Z", daysLeft: 15 },
  { id: "sha256:deleted-2", title: "The Moonstone", authors: ["Wilkie Collins"], format: "epub", deletedAt: "2026-11-02T10:15:00Z", daysLeft: 13 },
  { id: "sha256:deleted-3", title: "The Woman in White", authors: ["Wilkie Collins"], format: "epub", deletedAt: "2026-10-28T09:00:00Z", daysLeft: 12 },
  { id: "sha256:deleted-4", title: "Bleak House", authors: ["Charles Dickens"], format: "epub", deletedAt: "2026-10-26T09:00:00Z", daysLeft: 10 },
  { id: "sha256:deleted-5", title: "Middlemarch", authors: ["George Eliot"], format: "epub", deletedAt: "2026-10-24T09:00:00Z", daysLeft: 9 },
  { id: "sha256:deleted-6", title: "Vanity Fair", authors: ["William Makepeace Thackeray"], format: "epub", deletedAt: "2026-10-22T09:00:00Z", daysLeft: 7 },
  { id: "sha256:deleted-7", title: "North and South", authors: ["Elizabeth Gaskell"], format: "epub", deletedAt: "2026-10-20T09:00:00Z", daysLeft: 6 },
  { id: "sha256:deleted-8", title: "The Turn of the Screw", authors: ["Henry James"], format: "epub", deletedAt: "2026-10-18T09:00:00Z", daysLeft: 4 },
  { id: "sha256:deleted-9", title: "Silas Marner", authors: ["George Eliot"], format: "epub", deletedAt: "2026-10-16T09:00:00Z", daysLeft: 3 },
  { id: "sha256:deleted-10", title: "Cranford", authors: ["Elizabeth Gaskell"], format: "epub", deletedAt: "2026-10-14T09:00:00Z", daysLeft: 2 },
  { id: "sha256:deleted-11", title: "Ivanhoe", authors: ["Walter Scott"], format: "epub", deletedAt: "2026-10-12T09:00:00Z", daysLeft: 1 },
  { id: "sha256:deleted-12", title: "Lorna Doone", authors: ["R. D. Blackmore"], format: "epub", deletedAt: "2026-10-10T09:00:00Z", daysLeft: 1 },
];

let books: BookPreview[] = [
  book("The Count of Monte Cristo", "Alexandre Dumas", {
    ...reading(0.42, 0.1),
    favorite: true,
    synopsis:
      "Wrongly imprisoned on the eve of his wedding, Edmond Dantès escapes after fourteen years and returns as the wealthy Count, set on repaying every debt.",
    remotePositions: [{ deviceName: "Phone", totalProgression: 0.47, at: ago(0.5) }],
  }),
  book("Middlemarch", "George Eliot", { ...reading(0.18, 2), genres: ["Literary fiction"] }),
  book("The Moonstone", "Wilkie Collins", reading(0.71, 5)),
  book("Frankenstein", "Mary Shelley", { availability: "cloud", wantToRead: true }),
  book("Jane Eyre", "Charlotte Brontë", { favorite: true, rating: 4, tags: ["Gothic"], genres: ["Romance", "Gothic fiction"] }),
  book("Moby-Dick", "Herman Melville", { status: "read", totalProgression: 1, lastOpenedAt: ago(30), rating: 4 }),
  book("The Picture of Dorian Gray", "Oscar Wilde", { wantToRead: true }),
  book("A Study in Scarlet", "Arthur Conan Doyle", { series: "Sherlock Holmes", seriesIndex: 1, status: "read", totalProgression: 1, rating: 5 }),
  book("The Sign of the Four", "Arthur Conan Doyle", { series: "Sherlock Holmes", seriesIndex: 2, ...reading(0.33, 9) }),
  book("The Hound of the Baskervilles", "Arthur Conan Doyle", { series: "Sherlock Holmes", seriesIndex: 5 }),
  book("The Valley of Fear", "Arthur Conan Doyle"),
  book("The Warden", "Anthony Trollope", { series: "Chronicles of Barsetshire", seriesIndex: 1 }),
  book("Barchester Towers", "Anthony Trollope", { series: "Chronicles of Barsetshire", seriesIndex: 2, wantToRead: true }),
  book("Dracula", "Bram Stoker", { favorite: true, status: "read", totalProgression: 1, rating: 5, tags: ["Gothic", "Horror"], genres: ["Horror", "Gothic fiction"] }),
  book("Wuthering Heights", "Emily Brontë", { tags: ["Gothic", "Book club"] }),
  book("Persuasion", "Jane Austen", { favorite: true }),
  book("Emma", "Jane Austen"),
  book("Great Expectations", "Charles Dickens", { status: "read", totalProgression: 1, rating: 3 }),
  book("Bleak House", "Charles Dickens", { wantToRead: true }),
  book("The Woman in White", "Wilkie Collins"),
  book("North and South", "Elizabeth Gaskell"),
  book("The Turn of the Screw", "Henry James", { format: "pdf" }),
  book("Little Women", "Louisa May Alcott"),
  book("The Time Machine", "H. G. Wells", { status: "read", totalProgression: 1, genres: ["Science fiction"] }),
  book("The War of the Worlds", "H. G. Wells", { format: "txt", genres: ["Science fiction"] }),
  book("Twenty Thousand Leagues Under the Seas", "Jules Verne", { availability: "cloud" }),
  book("Around the World in Eighty Days", "Jules Verne"),
  book("Little Nemo in Slumberland", "Winsor McCay", { format: "cbz" }),
  book("The Secret Garden", "Frances Hodgson Burnett", { format: "docx" }),
  book("Anna Karenina", "Leo Tolstoy", { wantToRead: true }),
  book("The Brothers Karamazov", "Fyodor Dostoevsky", { format: "doc" }),
  book("Crime and Punishment", "Fyodor Dostoevsky", { status: "read", totalProgression: 1, format: "fb2" }),
  book("A Tale of Two Cities", "Charles Dickens"),
  book("Dracula", "Bram Stoker", { format: "pdf" }),
  book("Persuasion", "Jane Austen", {
    format: "tbvaudio",
    narrators: ["Juliet Stevenson"],
    genres: ["Romance", "Classics"],
    ...reading(0.38, 0.05),
  }),
  book("The Hound of the Baskervilles", "Arthur Conan Doyle", {
    format: "m4b",
    narrators: ["Stephen Fry"],
    series: "Sherlock Holmes",
    seriesIndex: 5,
    genres: ["Mystery"],
    ...reading(0.12, 1),
  }),
  book("Carmilla", "Sheridan Le Fanu", { format: "mp3", narrators: ["Rosamund Pike"], genres: ["Gothic fiction", "Horror"] }),
  book("The Time Machine", "H. G. Wells", { format: "m4b", narrators: ["Derek Jacobi"], genres: ["Science fiction"], status: "read", totalProgression: 1 }),
  book("Northanger Abbey", "Jane Austen", { format: "m4b", narrators: ["Juliet Stevenson"], genres: ["Romance", "Gothic fiction"], availability: "cloud" }),
  // Resonance's Music and Other tabs: songs kept together as an album.
  book("Lantern Hymn", "The Ash Choir", { format: "mp3", audioType: "music", series: "Winter Songs", seriesIndex: 1, genres: ["Folk"] }),
  book("Snow on the Bell", "The Ash Choir", { format: "mp3", audioType: "music", series: "Winter Songs", seriesIndex: 2, genres: ["Folk"] }),
  book("The Long Night", "The Ash Choir", { format: "mp3", audioType: "music", series: "Winter Songs", seriesIndex: 3, genres: ["Folk"] }),
  book("Voice memo, 3 March", "Unknown", { format: "m4a", audioType: "other" }),
  // An omnibus of books 1 to 4, to look at its books inside and their covers.
  book("The Sherlock Holmes Omnibus", "Arthur Conan Doyle", {
    series: "Sherlock Holmes",
    seriesIndex: 1,
    seriesPlaces: [{ name: "Sherlock Holmes", number: 1, end: 4 }],
    ...reading(0.38, 1),
  }),
];

// `?imports`: two books left out as copies of ones already in the Archive
// (one only in the cloud), for reviewing those rows.
if (imports.length) {
  const yours = (title: string) => books.find((b) => b.title === title)!;
  const skipped: [string, string, string, string][] = [
    ["Frankenstein (Gutenberg).epub", "Frankenstein", "azw3", "Same title and author"],
    ["Jane Eyre - Penguin.mobi", "Jane Eyre", "mobi", "Same ISBN"],
  ];
  skipped.forEach(([name, title, format, how], i) => {
    const path = `C:\\Users\\you\\Downloads\\${name}`;
    const archive = yours(title);
    imports.splice(3 + i, 0, {
      id: 100 + i, path, name, bytes: 600_000, bytesRead: 600_000, stage: "done",
      result: { outcome: "skippedInArchive", path, bookId: `sha256:new-${i}`, title, format, archiveId: archive.id, archiveTitle: archive.title, how },
    });
  });
}

/** Preview: each book's covers and the books inside an omnibus, kept while the page is open. */
type PreviewCoverRow = { id: string; part: string; label: string; path: string; chosenAt: number };
const coverStore = new Map<string, { rows: PreviewCoverRow[]; parts: Map<string, { done?: boolean; start?: number | null; startLabel?: string; rating?: number | null }> }>();
function previewCovers(bookId: string) {
  let kept = coverStore.get(bookId);
  if (!kept) coverStore.set(bookId, (kept = { rows: [], parts: new Map() }));
  return kept;
}

/** Preview: a drawn cover, as a picture the cover shows. */
function drawnCover(title: string, note: string, hue: number): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="450"><rect width="300" height="450" fill="hsl(${hue} 32% 26%)"/><rect x="18" y="18" width="264" height="414" fill="none" stroke="hsl(${hue} 40% 70%)" stroke-width="2"/><text x="150" y="190" fill="hsl(${hue} 50% 88%)" font-family="Georgia" font-size="26" text-anchor="middle">${title}</text><text x="150" y="250" fill="hsl(${hue} 30% 75%)" font-family="Georgia" font-size="18" text-anchor="middle">${note}</text></svg>`;
  return "data:image/svg+xml," + encodeURIComponent(svg);
}

// Sample audiobooks are short, so the preview plays them as silence of the right length.
const audioParts = new Map<string, { chapters: string[]; parts: number[] }>([
  ["Persuasion", { chapters: ["Chapter 1", "Chapter 2", "Chapter 3", "Chapter 4"], parts: [50, 45, 55, 40] }],
  ["The Hound of the Baskervilles", { chapters: ["Mr. Sherlock Holmes", "The Curse of the Baskervilles", "The Problem", "Sir Henry Baskerville", "Three Broken Threads"], parts: [210] }],
  ["Carmilla", { chapters: ["An Early Fright", "A Guest", "We Compare Notes"], parts: [40, 40, 40] }],
  ["The Time Machine", { chapters: ["Introduction", "The Machine", "The Time Traveller Returns"], parts: [120] }],
  ["Northanger Abbey", { chapters: ["Chapter 1", "Chapter 2"], parts: [90] }],
]);
for (const b of books)
  if (isAudio(b.format)) {
    const info = audioParts.get(b.title);
    b.durationMs = (info?.parts ?? [60]).reduce((a, s) => a + s, 0) * 1000;
    if (b.totalProgression) b.resumeLocator = { audioMs: Math.round(b.durationMs * b.totalProgression), totalProgression: b.totalProgression };
  }

function previewAudiobook(b: BookPreview, ebooks: BookPreview[], linked: Map<string, string>): Audiobook {
  const info = audioParts.get(b.title) ?? { chapters: ["Chapter 1"], parts: [60] };
  const durationMs = info.parts.reduce((a, s) => a + s, 0) * 1000;
  let at = 0;
  const parts = info.parts.map((s, i) => {
    const part = { name: `${String(i + 1).padStart(2, "0")} ${b.title}.mp3`, startMs: at, durationMs: s * 1000 };
    at += s * 1000;
    return part;
  });
  // One chapter per part, or evenly through a single file.
  const chapters: AudioChapter[] =
    parts.length > 1
      ? parts.map((p, i) => ({ title: info.chapters[i] ?? `Chapter ${i + 1}`, startMs: p.startMs }))
      : info.chapters.map((title, i) => ({ title, startMs: Math.round((durationMs / info.chapters.length) * i) }));
  const ebookId = linked.get(b.id);
  const ebook = ebookId ? ebooks.find((e) => e.id === ebookId) : undefined;
  return {
    book: b,
    narrators: b.narrators ?? [],
    durationMs,
    chapters,
    parts,
    positionMs: b.resumeLocator?.audioMs ?? 0,
    ebook: ebook ? { id: ebook.id, name: ebook.title } : null,
  };
}

/** A silent WAV of this length: 8 kHz, 8-bit mono. */
function silence(seconds: number): string {
  const samples = Math.round(seconds * 8000);
  const buffer = new ArrayBuffer(44 + samples);
  const v = new DataView(buffer);
  const text = (at: number, s: string) => [...s].forEach((c, i) => v.setUint8(at + i, c.charCodeAt(0)));
  text(0, "RIFF");
  v.setUint32(4, 36 + samples, true);
  text(8, "WAVEfmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, 8000, true);
  v.setUint32(28, 8000, true);
  v.setUint16(32, 1, true);
  v.setUint16(34, 8, true);
  text(36, "data");
  v.setUint32(40, samples, true);
  new Uint8Array(buffer, 44).fill(128);
  return URL.createObjectURL(new Blob([buffer], { type: "audio/wav" }));
}

const params = new URLSearchParams(location.search);
const empty = params.has("empty");
// `?avatar` shows a stand-in profile picture, for reviewing the sync circle.
const SAMPLE_AVATAR =
  "data:image/svg+xml," +
  encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><defs><linearGradient id="g" x2="0" y2="1"><stop offset="0" stop-color="#8fa3b5"/><stop offset="1" stop-color="#2f3a44"/></linearGradient></defs><rect width="64" height="64" fill="url(#g)"/><circle cx="32" cy="26" r="11" fill="#e6e3de"/><path d="M12 64c2-14 10-20 20-20s18 6 20 20z" fill="#e6e3de"/></svg>`,
  );
/** Hidden books, out of every list until the Hidden collection is opened. */
const hiddenIds = new Set<string>();
let hiddenLockSample: HiddenLock | null = null;
// `?unlock=faceId` (or touchId, windowsHello) tries the Hidden collection's shortcut button.
const unlockSample = params.get("unlock") as DeviceUnlockKind | null;
/** Find alike: the groups each book is kept out of. */
const alikeOut = new Map<string, Set<string>>();
let alikeIgnored: (AlikeIgnored & { kind: ItemKind })[] = [];
let previewSuggestions: Suggestion[] = [
  { id: "sg1", bookId: "b1", title: "Brew Master: A LitRPG Adventure", reason: "Name order", was: "Sentar, Bruce", now: "Bruce Sentar", state: "open" },
  { id: "sg2", bookId: "b1", title: "Brew Master: A LitRPG Adventure", reason: "Tag line", was: "Brew Master: A LitRPG Adventure", now: "Brew Master", state: "open" },
  { id: "sg3", bookId: "b2", title: "BOX - Dungeon Diving", reason: "Box label", was: "BOX - Dungeon Diving", now: "Dungeon Diving", state: "open" },
  { id: "sg4", bookId: "b3", title: "Dawn (Cradle Book 4)", reason: "Series in title", was: "Dawn (Cradle Book 4)", now: "Dawn · Cradle 4", state: "open" },
  { id: "sg5", bookId: "b4", title: "Reaper", reason: "Series list", was: "Cradle, no number", now: "Cradle 10", state: "open" },
];
// Whole-book Translate in the preview: "translations" that only mark the text.
let aiShown: AiShown | null = null;
const translated = new Map<string, { blocks: string[]; sections: number; name: string }>();
const translationKey = (bookId: string, engine: string, lang: string, section: number) => `${bookId}|${engine}|${lang}|${section}`;
const ignoredNow = (kind: ItemKind) => alikeIgnored.filter((g) => g.kind === kind && (!g.until || g.until > new Date().toISOString()));
const library = () => (empty ? [] : books.filter((b) => !hiddenIds.has(b.id)));
const collections = previewCollections(library, empty);
/** What marked a sample book Finished: you when it has a date, otherwise a Goodreads import. */
function previewMark(b: BookPreview): StatusMark | null {
  if (b.status !== "read") return null;
  return b.finishedAt
    ? { source: "you", detail: "", at: b.finishedAt }
    : { source: "goodreads", detail: `${b.title}${b.authors[0] ? ` by ${b.authors[0]}` : ""}`, at: "2026-12-10T12:00:00.000Z" };
}

let annotations: Annotation[] = empty ? [] : sampleAnnotations(books);
const notes = previewNotes(library, { get: () => annotations, set: (list) => (annotations = list) }, empty);

let previewGoal: ReadingGoal | null = { books: 24, period: "year" };

function home(): HomeViewModel {
  const all = library();
  // Home is for reading; audiobooks have their own page.
  const reading = all.filter((b) => !isAudio(b.format));
  const inProgress = reading
    .filter((b) => b.status === "in_progress")
    .sort((a, b) => (b.lastOpenedAt ?? "").localeCompare(a.lastOpenedAt ?? ""));
  return {
    resumeBook: inProgress[0] ?? null,
    recentlyAdded: reading.filter((b) => Date.now() - Date.parse(b.addedAt) < 7 * 86_400_000).sort((a, b) => b.addedAt.localeCompare(a.addedAt)).slice(0, 5),
    inProgress: inProgress.slice(0, 4),
    collections: collections.previews().slice(0, 4),
    annotations: empty
      ? []
      : [
          {
            id: "a1",
            bookId: books[0].id,
            bookTitle: books[0].title,
            kind: "highlight",
            excerpt: "All human wisdom is contained in these two words: wait and hope.",
            note: null,
            locator: {},
            updatedAt: ago(0.2),
          },
          {
            id: "a2",
            bookId: books[1].id,
            bookTitle: books[1].title,
            kind: "note",
            excerpt: "the growing good of the world is partly dependent on unhistoric acts",
            note: "Use as the epigraph?",
            locator: {},
            updatedAt: ago(3),
          },
        ],
    libraryCounts: {
      total: all.length,
      unread: all.filter((b) => b.status === "unread").length,
      inProgress: inProgress.length,
      read: all.filter((b) => b.status === "read").length,
    },
    activity: null,
    finishedDates: [ago(1), ago(4), ago(12), ago(40)],
    suggested: reading.filter((b) => b.status === "unread" && !b.lastOpenedAt).sort((a, b) => Number(b.wantToRead) - Number(a.wantToRead)).slice(0, 6),
    readAuthors: [...new Set(reading.filter((b) => b.status !== "unread").map((b) => b.authors[0]).filter(Boolean))].slice(0, 4),
    archiveCounts: queryBooks(all, { kind: "books", shelf: "all", sort: "title", search: null, formats: [], location: null, page: 0, pageSize: 1 }, 0).counts,
    resonanceCounts: queryBooks(all, { kind: "audiobooks", shelf: "all", sort: "title", search: null, formats: [], location: null, page: 0, pageSize: 1 }, 0).counts,
    readingGoal: previewGoal,
    sync: previewSync().status,
  };
}

const seriesPins = new Map<string, string>();
const resonancePins = new Map<string, string>();
const seriesFavourites = new Map<string, string>([["sherlock holmes", "Sherlock Holmes"]]);
const topFavourites = new Map<string, string>();

const update = (bookId: string, change: Partial<BookPreview>) => {
  books = books.map((b) => (b.id === bookId ? { ...b, ...change } : b));
};

function previewSync(): SyncOverview {
  const mode = params.get("sync");
  const supabase: ProviderView = { kind: "supabase", service: null, location: null, username: null };
  if (!mode)
    return { status: { state: "disabled", lastSuccessAt: null }, provider: supabase, project: null, signedInAs: null, lastError: null, waitingToSend: 0, conflicts: [], also: null };
  if (mode === "folder")
    return {
      status: { state: "idle", lastSuccessAt: ago(0.002) },
      provider: { kind: "folder", service: "icloud", location: "C:\\Users\\you\\iCloudDrive", username: null },
      project: null,
      signedInAs: null,
      lastError: null,
      waitingToSend: 0,
      conflicts: [],
      also: null,
      restarts: [{ at: ago(0.06), place: "main", reason: "You chose iCloud Drive" }],
    };
  return {
    status: { state: mode === "ask" ? "attention" : "idle", lastSuccessAt: ago(0.002) },
    provider: supabase,
    project: { url: "https://abcdefghijklmnop.supabase.co", anonKey: "sb_publishable_sample" },
    signedInAs: "reader@example.com",
    lastError: null,
    waitingToSend: 2,
    also: null,
    conflicts:
      mode === "ask"
        ? [
            {
              kind: "book_progress",
              key: '["x"]',
              what: "Reading progress in Dracula",
              here: "in progress, 42% through",
              cloud: "in progress, 61% through",
              cloudChangedAt: ago(0.1),
            },
          ]
        : [],
  };
}

export function previewApi(): Api {
  let sync = previewSync();
  // `?activity` shows a sync underway, so the sync menu shows its progress too.
  if (params.has("activity") && sync.status.state !== "disabled") sync = { ...sync, status: { ...sync.status, state: "syncing" } };
  // `?friends` starts Oathkin with two friends saved.
  let friends: Friend[] = params.has("friends")
    ? [
        { code: "TBV-4HWK-QX8R", name: "Ash", addedAt: "2026-11-20T09:00:00Z" },
        { code: "TBV-N2PD-7TMC", name: null, addedAt: "2026-11-20T09:05:00Z" },
      ]
    : [];
  let profile: Profile = { avatarPath: params.has("avatar") ? SAMPLE_AVATAR : null, name: null, deviceName: "This computer", friendCode: "TBV-7K3Q-9F2M" };
  const settings = new Map<string, string>();
  const dismissed = new Set<string>();
  // Book details in their layers: what each book started with, your edits and what was fetched.
  const own = new Map<string, Record<string, string | null>>();
  const edited = new Map<string, Record<string, string>>();
  const fetched = new Map<string, Record<string, { value: string; source: import("../lib/onlineDetails").Source }>>();
  const ownOf = (id: string) => {
    if (!own.has(id)) {
      const b = find(id);
      own.set(id, {
        title: b.title,
        authors: JSON.stringify(b.authors),
        series: b.series,
        series_index: b.seriesIndex === null ? null : String(b.seriesIndex),
        synopsis: b.synopsis,
        publisher: "Penguin Classics",
        language: "en",
        isbn: null,
        narrators: isAudio(b.format) ? JSON.stringify(b.narrators ?? []) : null,
      });
      if (b.genres.length) fetched.set(id, { ...fetched.get(id), genres: { value: JSON.stringify(b.genres), source: "openlibrary" } });
    }
    return own.get(id)!;
  };
  const detailFields = (id: string): DetailField[] =>
    DETAIL_FIELDS.map(({ field }) => ({
      field,
      own: ownOf(id)[field] ?? null,
      fetched: fetched.get(id)?.[field]?.value ?? null,
      fetchedFrom: fetched.get(id)?.[field]?.source ?? null,
      edited: edited.get(id)?.[field] ?? null,
    }));
  const relayer = (id: string) => update(id, previewFields(detailFields(id)));
  const linked = new Map<string, string>();
  // Audiobooks with an ebook of the same title come paired, so Lining up has something to show.
  for (const audio of books.filter((b) => ["m4b", "mp3", "tbvaudio"].includes(b.format))) {
    const ebook = books.find((b) => b.title === audio.title && b.format === "epub");
    if (ebook) linked.set(audio.id, ebook.id);
  }
  const timeLog = new Map<string, TimeSpent>(sampleTime().map((t) => [t.day, t]));
  const timings = new Map<string, string>();
  const pieces = new Map<string, Map<number, string>>();
  /** The read-along queue: left out, or a place in line (Infinity = no place given yet). */
  const queue = new Map<string, { queued: boolean; place: number }>();
  const sounds = new Map<string, string>();
  /** The sample duplicate copies (ids with "~"), and those removed in the review. */
  const sampleCopies = new Map<string, BookPreview>();
  const goneCopies = new Set<string>();
  const find = (bookId: string) => {
    const b = books.find((x) => x.id === bookId) ?? (goneCopies.has(bookId) ? undefined : sampleCopies.get(bookId));
    if (!b) throw new Error("This book is no longer in your library.");
    return b;
  };
  const HOME_OFF: HomeStatus = { on: false, addresses: [], code: null, qr: null, phones: 0, problem: null };
  const HOME_ON: HomeStatus = {
    on: true,
    addresses: ["http://192.168.1.24:53318/"],
    code: "482913",
    qr: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 21 21" width="220" height="220"><rect width="21" height="21" fill="#fff"/><path d="M1 1h7v7H1zM13 1h7v7h-7zM1 13h7v7H1z" fill="none" stroke="#000"/><path d="M3 3h3v3H3zM15 3h3v3h-3zM3 15h3v3H3zM10 2h1v1h-1zM9 9h3v1H9zM12 12h2v2h-2zM16 13h2v1h-2zM14 17h3v1h-3z"/></svg>`,
    phones: 1,
    problem: null,
  };
  let homeState: HomeStatus = HOME_OFF;
  const kindle = previewKindle(
    library,
    (ids) => ids.forEach((id) => find(id).tags.includes("Kindle") || update(id, { tags: [...find(id).tags, "Kindle"].sort() })),
    (id) => update(id, { status: "read", totalProgression: 1 }),
  );

  // Find missing books: a made-up online list for each series asked about.
  const seriesLists = new Map<string, { list: SeriesEntry[]; hidden: Set<string>; denied: Set<string>; read: Set<string>; removed?: Set<string> }>();
  const seriesReviewOf = (name: string): SeriesReview => {
    const id = name.toLowerCase();
    const inside = library().filter((b) => b.series?.toLowerCase() === id);
    const saved = seriesLists.get(id);
    const ownedBooks = inside
      .map((book) => ({ book, position: book.seriesIndex ?? saved?.list.find((e) => e.title.toLowerCase() === book.title.toLowerCase())?.position ?? null }))
      .sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9));
    if (!saved) return { name, checkedAt: null, listed: 0, owned: inside.length, missing: [], matches: [], ownedBooks };
    const missing = saved.list
      .filter((e) => !inside.some((b) => b.seriesIndex === e.position || b.title.toLowerCase() === e.title.toLowerCase()))
      .map((e) => ({
        ...e,
        key: String(e.position),
        hidden: saved.hidden.has(String(e.position)),
        read: saved.read.has(String(e.position)),
        removed: !!saved.removed?.has(String(e.position)),
      }));
    const matches = missing.flatMap((m) =>
      m.hidden || m.removed
        ? []
        : library()
            .filter((b) => !saved.denied.has(b.id) && b.series?.toLowerCase() !== id && b.title.toLowerCase() === m.title.toLowerCase())
            .map((book) => ({
              book,
              position: m.position,
              reason: "The same title and author",
              kind: book.series ? ("otherSeries" as const) : ("noSeries" as const),
              ...(book.series ? { yours: [book.series] } : {}),
            })),
    );
    const listed = saved.list.filter((e) => !saved.removed?.has(String(e.position))).length;
    return { name, checkedAt: new Date().toISOString(), listed, owned: inside.length, missing, matches, ownedBooks };
  };
  const HOLMES = ["A Study in Scarlet", "The Sign of the Four", "The Adventures of Sherlock Holmes", "The Memoirs of Sherlock Holmes", "The Hound of the Baskervilles", "The Return of Sherlock Holmes", "The Valley of Fear", "His Last Bow", "The Case-Book of Sherlock Holmes"];

  const { readDraftFile, ...writing } = previewWriting();
  return {
    kind: "preview",
    ...previewMove(params),
    ...writing,
    ...browseStub(),
    watchAuthorBooks: async (author) => [
      { key: "quiet tide", title: "The Quiet Tide", authors: [author], date: "2027-03-04", coverUrl: null, link: "https://books.google.com/" },
    ],
    watchFindBook: async (title, author) => ({ key: title.toLowerCase(), title, authors: [author], date: "2026-12-01", coverUrl: null, link: "https://books.google.com/" }),
    watchInLibrary: async (books) => books.map((w) => library().some((b) => b.title.toLowerCase() === w.title.trim().toLowerCase())),
    findSeriesBooks: async (name, author) => {
      await new Promise((r) => setTimeout(r, 600));
      const titles = name.toLowerCase() === "sherlock holmes" ? HOLMES : Array.from({ length: 5 }, (_, i) => `${name}, book ${i + 1}`);
      const list = titles.map((title, i) => ({ title, position: i + 1, authors: [author], coverUrl: null, source: "audible" }));
      const old = seriesLists.get(name.toLowerCase());
      const byHand = old?.list.filter((e) => e.source === "you") ?? [];
      seriesLists.set(name.toLowerCase(), {
        list: [...list, ...byHand].sort((a, b) => (a.position ?? 1e9) - (b.position ?? 1e9)),
        hidden: old?.hidden ?? new Set(),
        denied: old?.denied ?? new Set(),
        read: old?.read ?? new Set(),
        removed: old?.removed ?? new Set(),
      });
      return seriesReviewOf(name);
    },
    seriesReview: async (name) => seriesReviewOf(name),
    seriesSuggestions: async () =>
      [...seriesLists.keys()]
        .map((id) => seriesReviewOf(library().find((b) => b.series?.toLowerCase() === id)?.series ?? id))
        .filter((r) => r.matches.length)
        .map((r) => ({ series: r.name, matches: r.matches })),
    hideSeriesBook: async (name, key, hidden) => {
      const saved = seriesLists.get(name.toLowerCase());
      if (saved) hidden ? saved.hidden.add(key) : saved.hidden.delete(key);
      return seriesReviewOf(name);
    },
    removeListedSeriesBook: async (name, key, removed) => {
      const saved = seriesLists.get(name.toLowerCase());
      if (saved) {
        saved.removed ??= new Set();
        if (removed) saved.removed.add(key);
        else saved.removed.delete(key);
      }
      return seriesReviewOf(name);
    },
    linkSeriesBook: async (name, key, bookId) => {
      const saved = seriesLists.get(name.toLowerCase());
      if (saved) bookId ? saved.hidden.add(key) : saved.hidden.delete(key);
      return seriesReviewOf(name);
    },
    markSeriesBookRead: async (name, key, read) => {
      const saved = seriesLists.get(name.toLowerCase());
      if (saved) read ? saved.read.add(key) : saved.read.delete(key);
      return seriesReviewOf(name);
    },
    addSeriesBook: async (name, title, position, authors) => {
      const id = name.toLowerCase();
      const saved = seriesLists.get(id) ?? { list: [], hidden: new Set<string>(), denied: new Set<string>(), read: new Set<string>() };
      saved.list = [...saved.list.filter((e) => e.position !== position), { title, position, authors, coverUrl: null, source: "you" }].sort(
        (a, b) => (a.position ?? 1e9) - (b.position ?? 1e9),
      );
      seriesLists.set(id, saved);
      return seriesReviewOf(name);
    },
    removeSeriesBook: async (name, key) => {
      const saved = seriesLists.get(name.toLowerCase());
      if (saved) saved.list = saved.list.filter((e) => !(e.source === "you" && String(e.position) === key));
      return seriesReviewOf(name);
    },
    approveSeriesMatches: async (name, approvals) => {
      for (const a of approvals) update(a.bookId, { series: name, seriesIndex: a.position });
      return seriesReviewOf(name);
    },
    denySeriesMatches: async (name, bookIds) => {
      bookIds.forEach((id) => seriesLists.get(name.toLowerCase())?.denied.add(id));
      return seriesReviewOf(name);
    },
    planTidyCloud: async () => ({
      keep: 1,
      remove: Array.from({ length: 1290 }, (_, i) => `books/${i}.epub`),
      copyFirst: Array.from({ length: 416 }, (_, i) => `books/c${i}.epub`),
      lose: [],
      covers: Array.from({ length: 7900 }, (_, i) => `covers/${i}.jpg`),
      bytes: 912_000_000,
    }),
    tidyCloud: async (onProgress) => {
      for (let done = 0; done <= 1706; done += 120) {
        onProgress({ done, total: 1706 });
        await new Promise((r) => setTimeout(r, 120));
      }
      onProgress({ done: 1706, total: 1706 });
      return { removed: 1706, copied: 416, failed: 0, stopped: false };
    },
    supabaseContents: async () => {
      const titles = ["Dracula", "Carmilla", "The Valley of Fear", "Frankenstein", "The Turn of the Screw", "Uncle Silas"];
      const files: StoredFile[] = titles.flatMap((title, i) => [
        { path: `books/${i}.epub`, kind: "ebook" as const, bookId: `sha256:${i}`, title, bytes: 400_000 + i * 90_000, elsewhere: i % 3 !== 2 },
        { path: `covers/${i}.jpg`, kind: "cover" as const, bookId: `sha256:${i}`, title, bytes: 92_000, elsewhere: true },
      ]);
      files.push(
        { path: "books/a.pdf", kind: "document", bookId: "sha256:a", title: "Field notes", bytes: 2_300_000, elsewhere: true },
        { path: "books/b.m4b", kind: "audiobook", bookId: "sha256:b", title: "Dracula (audiobook)", bytes: 41_000_000, elsewhere: false },
        { path: "pictures/me.webp", kind: "picture", bookId: null, title: null, bytes: 30_000, elsewhere: true },
      );
      return files;
    },
    bookPlaces: async () => {
      const titles = ["Carmilla", "Dracula", "Frankenstein", "The Turn of the Screw", "The Valley of Fear", "Uncle Silas", "Wuthering Heights"];
      return {
        main: { provider: { kind: "folder", service: "icloud", location: "C:\\Users\\embre\\iCloudDrive\\The Bound Vigil", username: null }, problem: null },
        also: { provider: { kind: "supabase", service: null, location: null, username: null }, problem: null },
        books: titles.map((title, i) => ({
          bookId: `sha256:${i}`,
          title,
          authors: ["Someone"],
          format: i === 3 ? "pdf" : "epub",
          here: i % 4 !== 1,
          main: i !== 5,
          also: i % 3 === 0,
        })),
      };
    },
    removeSupabaseFiles: async (paths, onProgress) => {
      onProgress({ done: paths.length, total: paths.length });
      return { removed: paths.length, failed: 0, stopped: false };
    },
    deviceSpace: async () => ({ app: 210_000_000, ebooks: 4_100_000_000, documents: 640_000_000, audiobooks: 2_300_000_000, other: 150_000_000 }),
    cloudSpace: async () => [
      {
        provider: { kind: "folder", service: "icloud", location: null, username: null },
        space: { ebooks: 6_200_000_000, documents: 1_100_000_000, audiobooks: 4_300_000_000, other: 200_000_000 },
        problem: null,
      },
      { provider: { kind: "supabase", service: null, location: null, username: null }, space: { ebooks: 250_000_000, documents: 40_000_000, audiobooks: 0, other: 22_000_000 }, problem: null },
    ],
    supabaseUsage: async () => ({
      fileBytes: 742_000_000,
      files: 18_412,
      bookBytes: 590_000_000,
      audioBytes: 0,
      pictureBytes: 152_000_000,
      databaseBytes: params.has("oldsetup") ? null : 61_000_000,
    }),
    getHome: async () => home(),
    setReadingGoal: async (count, period) => (previewGoal = count > 0 ? { books: count, period } : null),
    ownedTitles: async (titles) => titles.map((t) => library().some((b) => b.title.toLowerCase() === t.trim().toLowerCase())),
    ownedOrOwnedSeries: async (titles) => titles.map((t) => library().some((b) => b.title.toLowerCase() === t.trim().toLowerCase())),
    queueImports: async () => 0,
    importQueue: async () => importsViewOf(imports),
    takePdfCovers: async () => [],
    cancelImports: async () => {
      imports = imports.filter((i) => i.stage !== "waiting");
    },
    clearFinishedImports: async () => {
      imports = imports.filter((i) => i.stage !== "done");
    },
    onImports: () => () => undefined,
    syncActivity: async () => previewActivity,
    retrySyncFile: async () => undefined,
    clearSyncChanges: async () => {
      previewActivity = { ...previewActivity, changes: [] };
      activityListeners.forEach((l) => l(previewActivity));
    },
    onSyncActivity: (listener) => {
      let stopped = false;
      void Promise.resolve().then(() => !stopped && listener(previewActivity));
      activityListeners.add(listener);
      return () => {
        stopped = true;
        activityListeners.delete(listener);
      };
    },
    setBookStatus: async (bookId, status) =>
      update(bookId, status === "unread" ? { status, totalProgression: null, resumeLocator: null, finishedAt: null, lastOpenedAt: null } : { status }),
    getLibrary: async (query) =>
      queryBooks(query.hidden ? books.filter((b) => hiddenIds.has(b.id)) : library(), query, collections.previews().length),
    getCollections: async () => collections.previews(),
    setFavorite: async (bookId, favorite) => {
      if (!favorite) topFavourites.delete(`book:${bookId}`);
      return update(bookId, { favorite });
    },
    favouriteSeries: async () => [...seriesFavourites.values()],
    setSeriesFavourite: async (label, favourite) => {
      const key = label.trim().toLowerCase();
      if (favourite) seriesFavourites.set(key, label.trim());
      else {
        seriesFavourites.delete(key);
        topFavourites.delete(`series:${key}`);
      }
    },
    topFavourites: async () =>
      [...topFavourites.entries()]
        .filter(([key]) => (key.startsWith("book:") ? !!books.find((b) => b.id === key.slice(5))?.favorite : seriesFavourites.has(key.slice(7))))
        .map(([key, label]) => ({ key, label })),
    setTopFavourite: async (key, label, top) => {
      const [kind, ref] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
      const id = kind === "series" ? `series:${ref.trim().toLowerCase()}` : key;
      if (!top) {
        topFavourites.delete(id);
        return;
      }
      const favourite = kind === "series" ? seriesFavourites.has(ref.trim().toLowerCase()) : !!books.find((b) => b.id === ref)?.favorite;
      if (!favourite) throw new Error("Add it to your favourites first.");
      if (topFavourites.has(id)) return;
      if (topFavourites.size >= TOP_FIVE) throw new Error(TOP_FIVE_FULL);
      topFavourites.set(id, label.trim());
    },
    archiveSeriesPins: async () => [...seriesPins.values()],
    setArchiveSeriesPin: async (label, pinned) => {
      const key = label.trim().toLowerCase();
      if (seriesPins.has(key) === pinned) return;
      if (pinned && seriesPins.size + resonancePins.size + books.filter((book) => book.pinnedAt).length >= PIN_LIMIT) throw new Error(PIN_LIMIT_MESSAGE);
      if (pinned) seriesPins.set(key, label);
      else seriesPins.delete(key);
    },
    resonanceSeriesPins: async () => [...resonancePins.values()],
    setResonanceSeriesPin: async (label, pinned) => {
      const key = label.trim().toLowerCase();
      if (resonancePins.has(key) === pinned) return;
      if (pinned && seriesPins.size + resonancePins.size + books.filter((book) => book.pinnedAt).length >= PIN_LIMIT) throw new Error(PIN_LIMIT_MESSAGE);
      if (pinned) resonancePins.set(key, label);
      else resonancePins.delete(key);
    },
    setAudioType: async (bookId, audioType) => update(bookId, { audioType }),
    setPinned: async (bookId, pinned) => {
      if (!!find(bookId).pinnedAt === pinned) return;
      if (pinned && seriesPins.size + resonancePins.size + books.filter((book) => book.pinnedAt).length >= PIN_LIMIT) throw new Error(PIN_LIMIT_MESSAGE);
      update(bookId, { pinnedAt: pinned ? new Date().toISOString() : null });
    },
    setWantToRead: async (bookId, want, replace) => {
      for (const id of upNextChanges(books, bookId, want, replace)) update(id, { wantToRead: id === bookId && want });
    },
    setPhoneWanted: async (bookIds, phoneWanted) => bookIds.forEach((id) => update(id, { phoneWanted })),
    setRating: async (bookId, rating) => update(bookId, { rating }),
    // The preview has no files to read, so it shows what an import reports.
    importGoodreads: async () => ({
      rows: 214,
      matched: 38,
      ratings: 31,
      statuses: 26,
      upNext: 9,
      favourites: 4,
      collectionsCreated: ["Gothic", "Victorian"],
      collectionBooks: 17,
      notFound: ["Middlemarch by George Eliot", "Bleak House by Charles Dickens"],
    }),
    exportGoodreads: async () => 12,
    ...kindle,
    canvaStatus: async () => ({ ...canva }),
    canvaSignIn: async () => {
      canva = { ...canva, name: "Wren Hale" };
      return { ...canva };
    },
    canvaSignOut: async () => {
      canva = { ...canva, name: null };
      return { ...canva };
    },
    canvaNewDesign: async (title, width, height) => {
      const id = `D${Math.random().toString(36).slice(2, 12)}`;
      canvaDesigns.set(id, { width, height, title });
      return { id, editUrl: `https://www.canva.com/design/${id}/edit`, pageCount: 1 };
    },
    canvaDesign: async (id) => ({ id, editUrl: `https://www.canva.com/design/${id}/edit`, pageCount: 1 }),
    canvaImport: async (title) => {
      const id = `D${Math.random().toString(36).slice(2, 12)}`;
      canvaDesigns.set(id, { width: 1200, height: 1800, title });
      return { id, editUrl: `https://www.canva.com/design/${id}/edit`, pageCount: 3 };
    },
    canvaImportFile: async (_path, title) => {
      const id = `D${Math.random().toString(36).slice(2, 12)}`;
      canvaDesigns.set(id, { width: 1200, height: 1800, title });
      return { id, editUrl: `https://www.canva.com/design/${id}/edit`, pageCount: 212 };
    },
    canvaExport: async (id, format) => previewCanvaPicture(id, format),
    canvaOpen: async (url) => {
      window.open(url, "_blank", "noopener");
    },
    koboStatus: async () => ({ ...kobo }),
    koboBeginSignIn: async () => ({ code: "482913", url: "https://www.kobo.com/activate" }),
    koboOpenActivate: async () => undefined,
    koboFinishSignIn: async () => {
      await new Promise((r) => setTimeout(r, 2500));
      kobo = { ...KOBO_IN };
      return { ...kobo };
    },
    koboCancelSignIn: async () => undefined,
    koboSignOut: async () => {
      kobo = { ...KOBO_OUT };
      return { ...kobo };
    },
    koboCheckNow: async () => undefined,
    koboStop: async () => undefined,
    koboLockedBooks: async () => PREVIEW_KOBO_LOCKED,
    onKoboChanged: () => () => undefined,
    adobeLockedBooks: async () => (new URLSearchParams(location.search).has("adobe") ? books.slice(0, 3) : []),
    onLockedBooksChanged: () => () => undefined,
    hardcoverStatus: async () => ({ ...hardcover }),
    hardcoverSignIn: async () => {
      hardcover = { ...hardcover, username: "wrenhale", sendRatings: true };
      return { ...hardcover };
    },
    hardcoverSignOut: async () => {
      hardcover = { ...hardcover, username: null, sendRatings: false };
      return { ...hardcover };
    },
    hardcoverSetSending: async (on) => {
      hardcover = { ...hardcover, sendRatings: on };
      return { ...hardcover };
    },
    hardcoverSendAll: async () => ({ sent: 4, notFound: ["Little Nemo in Slumberland by Winsor McCay"] }),
    onHardcoverNotice: () => () => undefined,
    onSharedBooks: () => () => undefined,
    bookText: async () => "Chapter One\nThe lamps along the harbour wall were lit one by one.",
    fillCover: async () => false,
    fetchCover: async () => false,
    audiobook: async (bookId) => previewAudiobook(find(bookId), books, linked),
    saveListening: async (bookId, positionMs, chapter) => {
      const b = find(bookId);
      const total = b.durationMs ?? 0;
      const progression = total ? Math.min(1, positionMs / total) : null;
      update(bookId, {
        resumeLocator: { audioMs: Math.round(positionMs), totalProgression: progression ?? undefined, chapter: chapter ?? undefined },
        totalProgression: progression,
        lastOpenedAt: new Date().toISOString(),
        status: b.status === "unread" && positionMs > 0 ? "in_progress" : b.status,
      });
    },
    addTime: async (day, kind, seconds) => {
      const spent = timeLog.get(day) ?? { day, read: 0, listen: 0 };
      spent[kind] += Math.round(seconds);
      timeLog.set(day, spent);
    },
    timeSpent: async () => [...timeLog.values()].sort((a, b) => a.day.localeCompare(b.day)),
    linkEbook: async (audiobookId, ebookId) => {
      if (ebookId) linked.set(audiobookId, ebookId);
      else linked.delete(audiobookId);
    },
    audiobookForEbook: async (ebookId) => [...linked].find(([, e]) => e === ebookId)?.[0] ?? null,
    readAlongTiming: async (ebookId, audiobookId) => timings.get(`${ebookId}|${audiobookId}`) ?? null,
    saveReadAlongTiming: async (ebookId, audiobookId, timing) => {
      timings.set(`${ebookId}|${audiobookId}`, timing);
    },
    readAlongPieces: async (ebookId, audiobookId) =>
      [...(pieces.get(`${ebookId}|${audiobookId}`) ?? new Map<number, string>())].sort((a, b) => a[0] - b[0]),
    saveReadAlongPiece: async (ebookId, audiobookId, piece, anchors) => {
      const key = `${ebookId}|${audiobookId}`;
      const kept = pieces.get(key) ?? new Map<number, string>();
      if (!kept.has(piece)) kept.set(piece, anchors);
      pieces.set(key, kept);
    },
    clearReadAlongPieces: async (ebookId, audiobookId) => {
      pieces.delete(`${ebookId}|${audiobookId}`);
    },
    readAlongPairs: async () => {
      // The second pair isn't downloaded on any device, so Confluence shows why it waits.
      const pairs = [...linked].flatMap(([audiobookId, ebookId], index) => {
        const ebook = books.find((b) => b.id === ebookId);
        if (!ebook) return [];
        const key = `${ebookId}|${audiobookId}`;
        const q = queue.get(key);
        const here = index !== 1;
        return [
          {
            ebookId,
            audiobookId,
            ebookFormat: ebook.format,
            here,
            somewhere: here,
            timing: timings.get(key) ?? null,
            pieces: pieces.get(key)?.size ?? 0,
            queued: q?.queued ?? true,
            place: q?.place ?? Infinity,
          },
        ];
      });
      pairs.sort((a, b) => Number(b.queued) - Number(a.queued) || a.place - b.place);
      return pairs.map(({ place: _, ...p }) => p);
    },
    setReadAlongQueued: async (ebookId, audiobookId, queued) => {
      const places = [...queue.values()].filter((q) => q.queued && Number.isFinite(q.place)).map((q) => q.place);
      queue.set(`${ebookId}|${audiobookId}`, { queued, place: queued ? (places.length ? Math.max(...places) + 1 : Infinity) : Infinity });
    },
    orderReadAlongQueue: async (order) => {
      order.forEach(([e, a], place) => queue.set(`${e}|${a}`, { queued: true, place }));
    },
    // Nothing is lined up in the preview: it has no speech engine.
    onLiningUp: () => () => undefined,
    onLinedUp: () => () => undefined,
    onBookWordsWanted: () => () => undefined,
    saveBookWords: async () => undefined,
    pauseLiningUp: async () => undefined,
    liningUpPaused: async () => ({ paused: false, until: null }),
    pauseLiningUpAfter: async () => undefined,
    onLiningUpPaused: () => () => undefined,
    wakeLiningUp: async () => undefined,
    speechModels: async () => [["standard", 190_000_000]],
    removeSpeechModels: async () => undefined,
    prepareStream: async () => null,
    homeStatus: async () => homeState,
    setHome: async (on) => (homeState = on ? { ...HOME_ON, phones: homeState.phones } : { ...HOME_OFF, phones: homeState.phones }),
    newHomeCode: async () => (homeState = { ...homeState, code: String(100000 + Math.floor(Math.random() * 900000)) }),
    forgetHomePhones: async () => (homeState = { ...homeState, phones: 0 }),
    onHomeChanged: () => () => undefined,
    audioUrl: (bookId, part) => {
      const key = `${bookId}/${part}`;
      if (!sounds.has(key)) {
        const seconds = previewAudiobook(find(bookId), books, linked).parts[part]?.durationMs ?? 0;
        sounds.set(key, silence(seconds / 1000));
      }
      return sounds.get(key)!;
    },
    getProfile: async () => profile,
    chooseAvatar: async () => null,
    clearAvatar: async () => (profile = { ...profile, avatarPath: null }),
    setAccountName: async (name) => (profile = { ...profile, name: name.trim() || null }),
    setDeviceName: async (name) => (profile = { ...profile, deviceName: name.trim() || "This computer" }),
    friends: async () => friends,
    // `?friends`: Share to Oathkin can be tried (nothing is sent).
    ...(params.has("friends") ? { sendToFriend: async (bookIds: string[]) => ({ shared: bookIds.length, skipped: [] as [string, string][] }) } : {}),
    saveFriend: async (code, name) => {
      const letters = code.toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^TBV(?=.{8}$)/, "");
      if (!/^[2-9A-HJKMNP-Z]{8}$/.test(letters)) throw new Error("that isn't a Signet. They look like TBV-7K3Q-9F2M");
      const tidy = `TBV-${letters.slice(0, 4)}-${letters.slice(4)}`;
      if (tidy === profile.friendCode) throw new Error("that's your own Signet");
      friends = [...friends.filter((f) => f.code !== tidy), { code: tidy, name: name.trim() || null, addedAt: new Date().toISOString() }];
      return friends;
    },
    removeFriend: async (code) => (friends = friends.filter((f) => f.code !== code)),
    // `?kindle` picks a list of Kindle books, to review that flow.
    pickBooks: async () => (params.has("kindle") ? ["Kindle books.json"] : []),
    pickFolder: async () => [],
    coverUrl: (path) => (path.startsWith("data:") ? path : ""),
    bookFilePlaces: async () => ({ here: "C:\\Users\\you\\The Bound Vigil\\books\\sample.epub", cloud: null, service: null }),
    checkBookFile: async () => "Looking for: books/sample.epub\nFirst sync place: a folder (icloud)\n  File here: yes",
    readerBook: async (bookId) => {
      const b = find(bookId);
      return { book: b, publisher: "Sample Press", language: "en", fileSize: 48_000, previouslyOpenedAt: b.lastOpenedAt };
    },
    openBook: async (bookId) => {
      const before = find(bookId);
      update(bookId, { lastOpenedAt: new Date().toISOString(), status: before.status === "unread" ? "in_progress" : before.status, wantToRead: before.status === "unread" || before.status === "in_progress" ? false : before.wantToRead });
      return { book: find(bookId), publisher: "Sample Press", language: "en", fileSize: 48_000, previouslyOpenedAt: before.lastOpenedAt };
    },
    readBookFile: async (bookId) => {
      const draft = readDraftFile(bookId);
      if (draft) return draft;
      const b = find(bookId);
      const author = b.authors.join(", ");
      const { sampleComic, sampleDocx, sampleFb2, samplePdf, sampleText } = await import("../preview/sampleFiles");
      switch (b.format) {
        case "pdf":
          return samplePdf(b.title, author);
        case "cbz":
          return sampleComic(b.title);
        case "txt":
          return sampleText(b.title);
        case "docx":
          return sampleDocx(b.title, author);
        case "fb2":
          return sampleFb2(b.title, author);
        default:
          return sampleEpub(b.title, author);
      }
    },
    savePosition: async (bookId, locator) => update(bookId, { resumeLocator: locator, totalProgression: locator.totalProgression ?? null }),
    getAnnotations: async (bookId) => annotations.filter((a) => a.bookId === bookId && (a.kind as string) !== "book_note"),
    saveAnnotation: async (input) => {
      const now = new Date().toISOString();
      const old = annotations.find((a) => a.id === input.id);
      const saved: Annotation = {
        id: input.id ?? `preview-${Math.random().toString(36).slice(2)}`,
        bookId: input.bookId,
        kind: input.kind,
        excerpt: input.excerpt,
        note: input.note?.trim() || null,
        color: input.color ?? null,
        locator: input.locator,
        createdAt: old?.createdAt ?? now,
        updatedAt: now,
      };
      annotations = [...annotations.filter((a) => a.id !== saved.id), saved];
      return saved;
    },
    deleteAnnotation: async (id) => {
      annotations = annotations.filter((a) => a.id !== id);
    },
    getSetting: async (key) => settings.get(key) ?? null,
    setSetting: async (key, value) => void settings.set(key, value),
    quit: async () => undefined,
    libraryInfo: async () => ({
      database: "C:\\Users\\you\\AppData\\Roaming\\The Bound Vigil\\library.db",
      booksDir: "C:\\Users\\you\\AppData\\Roaming\\The Bound Vigil\\Books",
      schemaVersion: 5,
      bookCount: books.length,
      databaseBytes: 1_480_000,
      booksBytes: 186_400_000,
    }),
    exportLibrary: async () => {
      throw new Error("Exporting works in the desktop app.");
    },
    exportNotesArchive: async () => {
      throw new Error("Exporting works in the desktop app.");
    },
    exportNotesMarkdown: async () => {
      throw new Error("Exporting works in the desktop app.");
    },
    createBackup: async () => {
      throw new Error("Backups work in the desktop app.");
    },
    restoreBackup: async () => {
      throw new Error("Restoring works in the desktop app.");
    },
    // A quiet colour per sample book, standing in for its cover.
    coverAccent: async (bookId) => ["#8a5a44", "#4f6b5a", "#5b5f8a", "#8a7444", "#6a4a6e"][parseInt(bookId.slice(-2), 16) % 5],
    showFolder: async () => undefined,
    // Sync is pretend here: `?sync=on` shows a signed-in library, `?sync=ask`
    // adds a conflict to choose about.
    syncOverview: async () => sync,
    syncSoon: async () => undefined,
    syncNow: async () => {
      sync = { ...sync, status: { state: "idle", lastSuccessAt: new Date().toISOString() }, waitingToSend: 0 };
    },
    syncSignIn: async (email) => {
      sync = { ...sync, signedInAs: email, status: { state: "idle", lastSuccessAt: new Date().toISOString() } };
      return true;
    },
    syncSignOut: async () => {
      sync = { ...sync, signedInAs: null, status: { state: "disabled", lastSuccessAt: null } };
    },
    setSupabaseProject: async (project) => {
      sync = { ...sync, project, signedInAs: project?.url === sync.project?.url ? sync.signedInAs : null };
    },
    setSyncProvider: async (choice) => {
      const provider: ProviderView =
        choice.kind === "folder"
          ? { kind: "folder", service: choice.service, location: choice.path, username: null }
          : choice.kind === "webdav"
            ? { kind: "webdav", service: null, location: choice.url, username: choice.username }
            : choice.kind === "cloud"
              ? { kind: "cloud", service: choice.service, location: null, username: choice.name }
              : { kind: choice.kind, service: null, location: null, username: null };
      sync = { ...sync, provider, status: choice.kind === "off" ? { state: "disabled", lastSuccessAt: null } : { state: "idle", lastSuccessAt: new Date().toISOString() } };
      return false;
    },
    wouldRestartSync: async (choice) =>
      sync.provider.kind !== "off" && sync.status.lastSuccessAt !== null && (choice.kind !== sync.provider.kind || (choice.kind === "folder" && choice.path.toLowerCase() !== (sync.provider.location ?? "").toLowerCase())),
    setAlsoSync: async (choice) => {
      const provider: ProviderView | null = !choice || choice.kind === "off"
        ? null
        : choice.kind === "folder"
          ? { kind: "folder", service: choice.service, location: choice.path, username: null }
          : choice.kind === "webdav"
            ? { kind: "webdav", service: null, location: choice.url, username: choice.username }
            : choice.kind === "cloud"
              ? { kind: "cloud", service: choice.service, location: null, username: choice.name }
              : { kind: "supabase", service: null, location: null, username: null };
      sync = { ...sync, also: provider && { provider, lastSuccessAt: new Date().toISOString(), lastError: null, waitingToSend: 0 } };
      return false;
    },
    chooseFolder: async () => "C:\\Users\\you\\Dropbox",
    cloudSignIn: async (service) => ({ kind: "cloud", service, accountId: `${service}-1`, name: "you@example.com", refreshToken: "preview" }),
    cloudServices: async () => ["dropbox", "google", "onedrive"],
    checkForUpdate: async () => ({ canUpdate: true, current: "0.251.73", version: "0.207.0", notes: "The Bound Vigil 0.207.0" }),
    installUpdate: async () => {
      throw new Error("The preview can't install updates.");
    },
    onUpdateProgress: () => () => undefined,
    licenseStatus: async () => previewLicense,
    buyLicense: async (plan) =>
      (previewLicense = {
        ...previewLicense,
        state: "owned",
        daysLeft: 0,
        // Like the store: a subscription on top of TBV for life leaves it for life.
        plan: previewLicense.plan === "lifetime" || plan.endsWith("ifetime") || plan === "publisherUpgrade" ? "lifetime" : plan === "monthly" || plan === "publisherMonthly" ? "monthly" : "yearly",
        publisher: previewLicense.publisher || plan.startsWith("publisher"),
        publisherForLife: previewLicense.publisherForLife || plan === "publisherLifetime" || plan === "publisherUpgrade",
        publisherPlan: plan === "publisherMonthly" ? "monthly" : plan === "publisherYearly" ? "yearly" : previewLicense.publisherPlan,
      }),
    restoreLicense: async () => previewLicense,
    // Any key of the right length opens the preview.
    activateLicense: async (key) =>
      key.replace(/\s/g, "").length >= 80 ? (previewLicense = { ...previewLicense, state: "owned", daysLeft: 0, plan: "lifetime", publisher: true, publisherForLife: true }) : null,
    unlockLicense: async (code) => (code.trim() ? (previewLicense = { ...previewLicense, state: "owned", daysLeft: 0 }) : null),
    suggestSyncFolder: async (service) =>
      ({ icloud: "C:\\Users\\you\\iCloudDrive", dropbox: "C:\\Users\\you\\Dropbox", onedrive: "C:\\Users\\you\\OneDrive", gdrive: "G:\\My Drive" })[service] ?? null,
    welcomedBack: async () => new URLSearchParams(location.search).has("welcomeBack"),
    resolveSyncConflict: async (_kind, key) => {
      sync = { ...sync, conflicts: sync.conflicts.filter((c) => c.key !== key) };
      if (!sync.conflicts.length) sync.status = { ...sync.status, state: "idle" };
    },
    downloadBook: async () => {
      throw new Error("Downloading works in the desktop app.");
    },
    bookLocations: async (bookId) => {
      const b = find(bookId);
      const here: BookLocation[] = b.availability === "local" ? [{ name: "Embre's PC", kind: "computer", here: true, temporary: false }] : [];
      return [
        ...here,
        { name: "Embre's iPhone", kind: "phone", here: false, temporary: false },
        ...(b.inCloud || b.availability === "cloud" ? ([{ name: "iCloud Drive", kind: "place", here: false, temporary: false }] as BookLocation[]) : []),
      ];
    },
    keepDownload: async () => undefined,
    coverOnView: async () => null,
    allTags: async () => tagCounts(library()),
    detailSuggestions: async (field) => suggestionsFrom(library(), field),
    // Two people with one name, told apart (author_people.rs), kept for this visit.
    authorBooks: async (name) => {
      const key = name.trim().toLowerCase();
      return library()
        .filter((b) => b.authors.some((a) => a.trim().toLowerCase() === key))
        .map((b) => ({ id: b.id, title: b.title, person: previewPeople.get(`${b.id}|${key}`) ?? null }))
        .sort((a, b) => a.title.localeCompare(b.title));
    },
    personBooks: async (bookId, name) => {
      const key = name.trim().toLowerCase();
      const tag = bookId ? previewPeople.get(`${bookId}|${key}`) ?? null : null;
      const pens = [...previewNames].filter(([, v]) => v.sameAs?.toLowerCase() === key).map(([k]) => k);
      return library()
        .flatMap((b) => {
          const written = b.authors.find((a) => {
            const k = a.trim().toLowerCase();
            return k === key ? (previewPeople.get(`${b.id}|${k}`) ?? null) === tag : tag === null && pens.includes(k);
          });
          return written ? [{ id: b.id, title: b.title, series: b.series, seriesIndex: b.seriesIndex, written, penName: written.trim().toLowerCase() !== key }] : [];
        })
        .sort((a, b) => a.title.localeCompare(b.title));
    },
    setBookPerson: async (bookId, name, person, isNew) => {
      const key = `${bookId}|${name.trim().toLowerCase()}`;
      const tag = isNew ? Math.random().toString(16).slice(2, 10) : person;
      if (tag) previewPeople.set(key, tag);
      else previewPeople.delete(key);
    },
    setPenNames: async (name, pens) => {
      const key = name.trim().toLowerCase();
      for (const [k, v] of previewNames) if (v.sameAs?.toLowerCase() === key) previewNames.set(k, { ...v, sameAs: null });
      for (const pen of pens) {
        const k = pen.trim().toLowerCase();
        if (k && k !== key) previewNames.set(k, { sortAs: previewNames.get(k)?.sortAs ?? null, sameAs: name.trim() });
      }
      return previewAuthorName(name);
    },
    authorName: async (name) => previewAuthorName(name),
    setAuthorName: async (name, sortAs, sameAs) => {
      previewNames.set(name.trim().toLowerCase(), { sortAs: sortAs?.trim() || null, sameAs: sameAs?.trim() || null });
      return previewAuthorName(name);
    },
    authorFilter: async (bookId, name) => {
      const tag = previewPeople.get(`${bookId}|${name.trim().toLowerCase()}`);
      return tag ? `${name.trim()}\u001f${tag}` : name.trim();
    },
    addTag: async (bookIds, tag) => {
      const clean = cleanTag(tag);
      if (!clean) throw new Error("Type a tag first.");
      const kept = tagCounts(library()).find((t) => t.name.toLowerCase() === clean.toLowerCase())?.name ?? clean;
      for (const id of bookIds) {
        const b = find(id);
        if (!b.tags.some((t) => t.toLowerCase() === kept.toLowerCase())) update(id, { tags: [...b.tags, kept].sort() });
      }
      return kept;
    },
    removeTag: async (bookIds, tag) => {
      for (const id of bookIds) update(id, { tags: find(id).tags.filter((t) => t.toLowerCase() !== tag.toLowerCase()) });
    },
    setBookTags: async (bookId, tags) =>
      update(bookId, { tags: [...new Set(tags.map(cleanTag).filter((t): t is string => !!t))].sort() }),
    // The preview and the web version leave this to TBV on the computer, where duplicates are cleaned up.
    mergeReading: async () => undefined,
    keepTogether: async (_mainId, otherIds) => {
      books = books.filter((b) => !otherIds.includes(b.id));
    },
    keepApart: async () => undefined,
    bookFiles: async (bookId) => {
      const b = find(bookId);
      return [{ id: b.id, format: b.format, size: 48_000, downloaded: b.availability === "local" }];
    },
    deleteBook: async (bookId) => {
      find(bookId);
      books = books.filter((b) => b.id !== bookId);
      goneCopies.add(bookId);
    },
    saveCopies: async (bookIds) => ({ saved: bookIds.length, folder: "C:\\Users\\you\\Documents" }),
    deletedBooks: async () => [...deletedSample],
    restoreDeleted: async (bookId) => {
      deletedSample = deletedSample.filter((b) => b.id !== bookId);
    },
    deleteNow: async (bookId) => {
      deletedSample = deletedSample.filter((b) => b.id !== bookId);
    },
    deleteBinAll: async () => {
      const count = deletedSample.length;
      deletedSample = [];
      return count;
    },
    forgetDeleted: async (bookId) => {
      deletedSample = deletedSample.filter((b) => b.id !== bookId);
    },
    forgetDeletedMany: async (bookIds) => {
      const before = deletedSample.length;
      deletedSample = deletedSample.filter((b) => !bookIds.includes(b.id));
      return before - deletedSample.length;
    },
    setHidden: async (bookIds, hidden) => {
      let changed = 0;
      for (const id of bookIds) {
        if (hiddenIds.has(id) === hidden) continue;
        if (hidden) hiddenIds.add(id);
        else hiddenIds.delete(id);
        changed++;
      }
      return changed;
    },
    hiddenCount: async () => hiddenIds.size,
    hiddenLock: async () => hiddenLockSample,
    setHiddenLock: async (lock) => {
      hiddenLockSample = { ...lock };
    },
    deviceUnlockKind: async () => unlockSample,
    deviceUnlock: async () => !!unlockSample,
    removeDownload: async (bookId) => {
      if (!find(bookId).inCloud) throw new Error("This book isn't in the cloud yet, so this is its only copy.");
      update(bookId, { availability: "cloud" });
    },
    // Free up now in the preview: every downloaded book the cloud holds, made-up sizes.
    offloadInactive: async (days, kinds, dryRun) => {
      const kindOf = (b: BookPreview) => (isAudio(b.format) ? "audiobooks" : ["pdf", "doc", "docx", "txt"].includes(b.format) ? "documents" : "books");
      const going = days === null ? books.filter((b) => b.availability === "local" && b.inCloud && !b.pinnedAt && kinds.includes(kindOf(b))) : [];
      if (!dryRun) for (const b of going) update(b.id, { availability: "cloud" });
      return { count: going.length, bytes: going.reduce((n, b) => n + (isAudio(b.format) ? 180_000_000 : 1_400_000), 0) };
    },
    // Made-up sizes, about what an ebook or an audiobook weighs.
    downloadSizes: async (bookIds) =>
      Object.fromEntries(bookIds.map((id) => {
        const b = find(id);
        return [id, b.availability !== "local" ? 0 : isAudio(b.format) ? 180_000_000 : 1_400_000];
      })),
    // Find alike, roughly: an author's books, when some are in a series and some aren't.
    findAlike: async (kind, options) => {
      const only = (options?.only ?? []).filter((f) => f.value.trim());
      const has = (b: BookPreview, field: string, value: string) => {
        const want = value.trim().toLowerCase();
        const list = field === "author" ? b.authors : field === "tag" ? b.tags : field === "genre" ? (b.genres ?? []) : field === "series" ? [b.series ?? ""] : field === "title" ? [b.title] : [];
        return list.some((v) => (field === "title" ? v.toLowerCase().includes(want) : v.toLowerCase() === want));
      };
      const items = library()
        .filter((b) => (kind === "audiobooks" ? isAudio(b.format) : !isAudio(b.format) && !isDocument(b.format)))
        .filter((b) => only.every((f) => has(b, f.field, f.value)));
      const byAuthor = new Map<string, BookPreview[]>();
      for (const b of items) byAuthor.set(b.authors[0] ?? "", [...(byAuthor.get(b.authors[0] ?? "") ?? []), b]);
      return [...byAuthor.entries()].flatMap(([author, list]) => {
        const keys = [`${author.toLowerCase()}|alike`];
        const shown = list.filter((b) => !keys.some((k) => alikeOut.get(b.id)?.has(k)));
        if (shown.length < 2 || !shown.some((b) => !b.series) || !shown.some((b) => b.series)) return [];
        if (ignoredNow(kind).some((g) => g.keys.some((k) => keys.includes(k)))) return [];
        const seen = new Map<string, string>();
        return [{
          keys,
          name: shown.find((b) => b.series)?.series ?? shown[0].title,
          author,
          books: shown.map((book) => {
            const number = /(?:book|#|vol\.?)\s*(\d+)|\s(\d+)$/i.exec(book.title);
            const sameAs = seen.get(book.title) ?? null;
            if (!sameAs) seen.set(book.title, book.id);
            return { book, guess: number ? Number(number[1] ?? number[2]) : null, sameAs, pairedAudio: null };
          }),
        }];
      });
    },
    keepOutOfAlike: async (bookIds, keys, out) => {
      for (const id of bookIds) {
        const now = new Set(alikeOut.get(id));
        for (const k of keys) out ? now.add(k) : now.delete(k);
        if (now.size) alikeOut.set(id, now);
        else alikeOut.delete(id);
      }
    },
    keptOutOfAlike: async (bookId) => alikeOut.has(bookId),
    keptOutBooks: async () => library().filter((b) => alikeOut.has(b.id)),
    includeInAlike: async (bookId) => void alikeOut.delete(bookId),
    ignoreAlike: async (kind, name, author, keys, hours) => {
      const until = hours == null ? null : new Date(Date.now() + hours * 3_600_000).toISOString();
      const ignored = { id: `ignored-${Date.now()}`, name, author, keys, until };
      alikeIgnored = [...alikeIgnored, { ...ignored, kind }];
      return ignored;
    },
    alikeIgnored: async (kind) => ignoredNow(kind).map(({ kind: _, ...g }) => g),
    unignoreAlike: async (id) => void (alikeIgnored = alikeIgnored.filter((g) => g.id !== id)),
    suggestions: async () => previewSuggestions.filter((s) => s.state === "open"),
    suggestionCount: async () => previewSuggestions.filter((s) => s.state === "open").length,
    answerSuggestions: async (ids, answer) => {
      previewSuggestions = previewSuggestions.map((s) => (ids.includes(s.id) ? { ...s, state: answer } : s));
    },
    lookForSuggestions: async () => undefined,
    appleTranslateReady: async () => /Macintosh|iPhone|iPad/.test(navigator.userAgent) && !localStorage.getItem("tbv.preview.windows"),
    appleTranslate: async (texts, _from, into) => {
      await new Promise((r) => setTimeout(r, 400));
      return texts.map((t) => `[${into}] ${t}`);
    },
    aiProviders: async () => [
      { id: "claude", name: "Claude", base: "https://api.anthropic.com/v1", model: "claude-opus-5-5", key: true },
      { id: "openai", name: "ChatGPT", base: "https://api.openai.com/v1", model: "", key: true },
      { id: "gemini", name: "Gemini", base: "", model: "", key: true },
      { id: "custom", name: "Your own", base: "", model: "", key: false },
    ],
    aiSetup: async () => aiShown,
    saveAiSetup: async (setup) => (aiShown = { provider: setup.provider, name: setup.name || (setup.provider === "claude" ? "Claude" : setup.provider), base: setup.base, model: setup.model || "claude-opus-5-5", hasKey: !!setup.key || !!aiShown?.hasKey }),
    forgetAiSetup: async () => void (aiShown = null),
    aiModels: async (setup) => {
      if (setup.provider !== "custom" && !setup.key && !aiShown?.hasKey) throw new Error("Add your key.");
      return setup.provider === "claude" ? ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] : ["model-a", "model-b"];
    },
    aiTranslate: async (texts, _from, into) => {
      await new Promise((r) => setTimeout(r, 600));
      return texts.map((t) => `(${into}) ${t}`);
    },
    saveTranslation: async (bookId, engine, lang, section, blocks, sections, name) => void translated.set(translationKey(bookId, engine, lang, section), { blocks, sections, name }),
    translationSection: async (bookId, engine, lang, section) => translated.get(translationKey(bookId, engine, lang, section))?.blocks ?? null,
    translatedSections: async (bookId, engine, lang) =>
      [...translated.keys()].filter((k) => k.startsWith(`${bookId}|${engine}|${lang}|`)).map((k) => Number(k.split("|")[3])).sort((a, b) => a - b),
    bookTranslations: async (bookId) => {
      const groups = new Map<string, { engine: "apple" | "ai"; lang: string; name: string; done: number; sections: number }>();
      for (const [k, v] of translated) {
        const [b, engine, lang] = k.split("|");
        if (b !== bookId) continue;
        const g = groups.get(`${engine}|${lang}`) ?? { engine: engine as "apple" | "ai", lang, name: v.name, done: 0, sections: v.sections };
        g.done += 1;
        groups.set(`${engine}|${lang}`, g);
      }
      return [...groups.values()];
    },
    seriesListOnline: async (name) => {
      if (name !== "Sherlock Holmes") throw new Error(`No list of the books in ${name} was found online.`);
      const titles = ["A Study in Scarlet", "The Sign of the Four", "The Adventures of Sherlock Holmes", "The Memoirs of Sherlock Holmes", "The Hound of the Baskervilles",
        "The Return of Sherlock Holmes", "The Valley of Fear", "His Last Bow", "The Case-Book of Sherlock Holmes"];
      return titles.map((title, i) => ({ title, position: i + 1, authors: ["Arthur Conan Doyle"], coverUrl: null, source: "Sample" }));
    },
    findDuplicates: async () => {
      const found = duplicateGroups(library()).map((g) => ({
        ...g,
        books: g.books.map((b, i) => ({ ...b, fileSize: 412_000 + i * 2_300_000, notes: i ? 0 : 3, collections: 0, coverSize: (i ? [300, 450] : [600, 900]) as [number, number] })),
      }));
      // Sample sets, so the review has a queue to page through: a second copy of some books in
      // another format, now and then credited differently or a third copy.
      const others = ["mobi", "pdf", "azw3", "epub"];
      const samples = library()
        .filter((b) => !isAudio(b.format) && !isDocument(b.format) && !found.some((g) => g.books.some((x) => x.id === b.id)))
        .slice(0, 14)
        .map((b, n) => {
          const twin = others.find((f) => f !== b.format.toLowerCase())!;
          const first = { ...b, fileSize: 320_000 + n * 41_000, notes: n % 3 === 0 ? 2 : 0, collections: 0, coverSize: [316, 486] as [number, number], totalProgression: n % 3 === 0 ? 0.42 : b.totalProgression };
          const second = {
            ...b,
            id: `${b.id}~${twin}` as typeof b.id,
            format: twin,
            authors: n % 4 === 0 && b.authors.length ? [`${b.authors[0]} & Maxine Paetro`] : b.authors,
            fileSize: 352_000 + n * 37_000,
            notes: 0,
            collections: 0,
            status: "unread" as typeof b.status,
            totalProgression: null,
            rating: null,
            favorite: false,
            tags: [],
            coverSize: (n % 2 === 0 ? [323, 500] : [316, 486]) as [number, number],
          };
          const third = n % 5 === 2 ? [{ ...second, id: `${b.id}~pdf` as typeof b.id, format: "pdf", fileSize: 1_840_000, coverSize: null }] : [];
          // Each copy has artwork of its own, so the covers can be told apart and kept.
          first.coverPath = first.coverPath ?? drawnCover(b.title.slice(0, 22), b.format.toUpperCase(), 210);
          second.coverPath = drawnCover(b.title.slice(0, 22), twin.toUpperCase(), 20 + n * 23);
          const books = [first, second, ...third].filter((x) => !goneCopies.has(x.id));
          for (const x of books) sampleCopies.set(x.id, x);
          return { key: books.map((x) => x.id).sort().join("+"), reason: "Same title and lead author", books };
        })
        .filter((g) => g.books.length > 1);
      return [...found, ...samples].filter((g) => !dismissed.has(g.key));
    },
    dismissDuplicates: async (key) => void dismissed.add(key),
    shareBestCover: async (bookIds) => {
      // Sample covers are drawn, so the first copy's stands in for the largest.
      bookIds.forEach(find);
      return bookIds.length - 1;
    },
    bookCovers: async (bookId) => {
      const b = find(bookId);
      const kept = previewCovers(bookId);
      const place = b.seriesPlaces?.find((p) => p.number != null && p.end != null);
      const numbers: number[] = [];
      if (place?.number != null && place.end != null) for (let n = place.number; n <= place.end; n++) numbers.push(n);
      const titles = ["A Study in Scarlet", "The Sign of the Four", "The Adventures of Sherlock Holmes", "The Memoirs of Sherlock Holmes"];
      const parts = numbers.map((n, i) => {
        const part = String(n);
        const mine = kept.parts.get(part);
        const own = library().find((o) => o.id !== bookId && o.series === place?.name && o.seriesIndex === n);
        const doneBy = mine?.done ? ("ticked" as const) : own?.status === "read" ? ("own copy" as const) : null;
        const label = `Book ${["One", "Two", "Three", "Four"][i]}: ${titles[i]}`;
        const start = mine && "start" in mine ? (mine.start ?? null) : i / 4 + 0.01;
        return { part, number: n, title: titles[i] ?? "", start, startLabel: mine && "start" in mine ? (mine.startLabel ?? "") : label, done: !!doneBy, doneBy, rating: mine?.rating ?? null, ownBookId: own?.id ?? null };
      });
      const started = b.status === "in_progress" || parts.some((p) => p.done);
      const current = started && b.status !== "read" ? (parts.find((p) => !p.done)?.part ?? "") : "";
      const group = (part: string) => {
        const rows = kept.rows.filter((r) => r.part === part);
        const picked = rows.filter((r) => r.chosenAt).sort((x, y) => y.chosenAt - x.chosenAt)[0] ?? (part ? rows[0] : undefined);
        const list = rows.map((r) => ({ id: r.id, label: r.label, path: r.path, chosen: r === picked, original: false }));
        return part ? list : [{ id: "orig", label: "Original cover", path: drawnCover(b.title.slice(0, 22), "Original cover", 210), chosen: !picked, original: true }, ...list];
      };
      return {
        groups: [{ part: "", label: parts.length ? "The omnibus" : "This book", covers: group("") }, ...parts.map((p) => ({ part: p.part, label: `Book ${p.part}`, covers: group(p.part) }))],
        current,
        omnibus: place
          ? {
              series: place.name,
              parts,
              contents: [{ label: "Title page", fraction: 0 }, ...titles.map((t, i) => ({ label: `Book ${["One", "Two", "Three", "Four"][i]}: ${t}`, fraction: i / 4 + 0.01 }))],
            }
          : null,
      };
    },
    addBookCoverFromDevice: async (bookId, part) => {
      const kept = previewCovers(bookId);
      kept.rows.push({ id: `c${kept.rows.length + 1}`, part, label: "Your picture", path: drawnCover("Variant", `Cover ${kept.rows.length + 2}`, 20 + kept.rows.length * 70), chosenAt: Date.now() });
      return true;
    },
    addBookCoverPicture: async (bookId, part, label) => {
      const kept = previewCovers(bookId);
      const id = `c${kept.rows.length + 1}`;
      kept.rows.push({ id, part, label, path: drawnCover("From the book", label, 120), chosenAt: Date.now() });
      return id;
    },
    chooseBookCover: async (bookId, coverId) => {
      const kept = previewCovers(bookId);
      const row = kept.rows.find((r) => r.id === coverId);
      if (row) row.chosenAt = Date.now();
      else kept.rows.filter((r) => r.part === "").forEach((r) => (r.chosenAt = 0));
    },
    renameBookCover: async (coverId, label) => {
      for (const kept of coverStore.values()) kept.rows.filter((r) => r.id === coverId).forEach((r) => (r.label = label));
    },
    keepCoverFrom: async (toId, fromId, label, part = "") => {
      find(toId);
      const from = find(fromId);
      const kept = previewCovers(toId);
      const id = `c${kept.rows.length + 1}`;
      kept.rows.push({ id, part, label, path: from.coverPath ?? drawnCover(from.title.slice(0, 22), label, 300), chosenAt: 0 });
      return id;
    },
    removeBookCover: async (bookId, coverId) => {
      const kept = previewCovers(bookId);
      kept.rows = kept.rows.filter((r) => r.id !== coverId);
    },
    setOmnibusPartDone: async (bookId, part, done) => {
      const kept = previewCovers(bookId);
      kept.parts.set(part, { ...kept.parts.get(part), done });
    },
    setOmnibusPartRating: async (bookId, part, rating) => {
      const kept = previewCovers(bookId);
      kept.parts.set(part, { ...kept.parts.get(part), rating });
    },
    setOmnibusPartStart: async (bookId, part, start, startLabel) => {
      const kept = previewCovers(bookId);
      kept.parts.set(part, { ...kept.parts.get(part), start, startLabel });
    },
    omnibusContents: async () => [],
    omnibusReached: async () => false,
    fillOmnibusCovers: async (bookId) => {
      const kept = previewCovers(bookId);
      const hues = [350, 30, 150, 260];
      let added = 0;
      ["1", "2", "3", "4"].forEach((part, i) => {
        if (kept.rows.some((r) => r.part === part)) return;
        const label = i < 2 ? "From your copy" : "Found online";
        kept.rows.push({ id: `c${kept.rows.length + 1}`, part, label, path: drawnCover(`Book ${part}`, label, hues[i]), chosenAt: 0 });
        added++;
      });
      return added;
    },
    bookDetails: async (bookId) => ({
      book: find(bookId),
      fields: detailFields(bookId),
      fileSize: 1_284_000,
      filePath: find(bookId).availability === "local" ? `C:\\Users\\you\\AppData\\Roaming\\The Bound Vigil\\Books\\${find(bookId).title}.${find(bookId).format}` : null,
      collections: [],
      annotations: 0,
      finishedBy: previewMark(find(bookId)),
    }),
    undatedFinished: async () =>
      library()
        .filter((b) => b.status === "read" && !b.finishedAt)
        .map((b) => ({ bookId: b.id, title: b.title, authors: b.authors, mark: previewMark(b) })),
    unmarkUndatedFinished: async (bookIds) => {
      let changed = 0;
      for (const id of bookIds) {
        const b = find(id);
        if (b.status !== "read" || b.finishedAt) continue;
        await update(id, { status: (b.totalProgression ?? 0) > 0 ? "in_progress" : "unread" });
        changed++;
      }
      return changed;
    },
    editDetails: async (bookIds, changes) => {
      const cleaned = changes.map((c) => ({ ...c, value: c.value === null ? null : cleanValue(c.field, c.value) }));
      for (const id of bookIds) {
        ownOf(id);
        const mine = { ...edited.get(id) };
        for (const c of cleaned) {
          if (c.value === null) delete mine[c.field];
          else mine[c.field] = c.value;
        }
        edited.set(id, mine);
        relayer(id);
      }
    },
    resetDetails: async (bookId, alsoFetched) => {
      ownOf(bookId);
      edited.delete(bookId);
      if (alsoFetched) fetched.delete(bookId);
      relayer(bookId);
    },
    searchDetailsMore: async () => [],
    saveFetched: async (bookId, source, values) => {
      ownOf(bookId);
      const found = { ...fetched.get(bookId) };
      const mine = { ...edited.get(bookId) };
      for (const [field, value] of Object.entries(values)) {
        const name = field as DetailFieldName;
        const v = cleanValue(name, value);
        if (!v || v === "[]") continue;
        found[name] = { value: v, source };
        delete mine[name];
      }
      fetched.set(bookId, found);
      edited.set(bookId, mine);
      relayer(bookId);
    },
    listEreaders: async () => sampleReaders,
    ejectEreader: async () => {},
    setCloseToTray: async () => {},
    setStartWithWindows: async (on) => void (previewStartsWithWindows = on),
    startWithWindows: async () => previewStartsWithWindows,
    copyToEreader: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    kindleEmailSettings: async () => kindleEmail,
    saveKindleEmail: async ({ password, ...rest }) => {
      kindleEmail = { ...rest, hasPassword: Boolean(password) || Boolean(kindleEmail?.hasPassword) };
      return kindleEmail;
    },
    forgetKindleEmail: async () => {
      kindleEmail = null;
    },
    sendToKindle: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    sendKindleTest: async () => {
      throw new Error(DESKTOP_ONLY);
    },
    onSync: () => () => undefined,
    ...previewServers(),
    ...collections.api,
    ...notes,
  };
}
