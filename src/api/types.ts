// Mirrors crates/tbv-core/src/model.rs. Keep the two in step.

export type BookId = `sha256:${string}`;
export type IsoUtc = string;

export type ReadStatus = "unread" | "in_progress" | "read" | "dropped";
export type Availability = "local" | "cloud" | "missing";

/** One file of a book: its own, or a copy kept with it. */
export interface BookFile {
  id: string;
  format: string;
  size: number;
  downloaded: boolean;
}

/** A place a book's file is: this device, another device, or a sync place. */
export interface BookLocation {
  /** "Embre's iPhone", "iCloud Drive". */
  name: string;
  kind: "computer" | "phone" | "place";
  /** This device. */
  here: boolean;
  /** Fetched on this phone just to open, so removed again after a while unless kept. */
  temporary: boolean;
}

export interface ReaderLocator {
  href?: string;
  cfi?: string;
  pageIndex?: number;
  normalizedY?: number;
  totalProgression?: number;
  textBefore?: string;
  textHighlight?: string;
  textAfter?: string;
  /** The chapter title at this position. */
  chapter?: string;
  /** For an audiobook: how far in, from the start of the whole book. */
  audioMs?: number;
  /** Marked in another copy of the book, in this format: found by page and fraction, not `cfi`. */
  format?: string;
}

export interface RemotePosition {
  deviceName: string;
  totalProgression: number;
  at: IsoUtc;
}

export type AudioType = "audiobook" | "podcast" | "music" | "other";

/** A deleted book waiting in the bin (15 days, embre 28 November). */
export interface DeletedBook {
  id: string;
  title: string;
  authors: string[];
  format: string;
  deletedAt: string;
  /** Whole days left before it's deleted for good. */
  daysLeft: number;
}

/** The Hidden collection's password, kept only as a salted PBKDF2-SHA256 hash (hex). */
export interface HiddenLock {
  salt: string;
  hash: string;
  rounds: number;
}

/** What opens the Hidden collection besides its password, where the device has it. */
export type DeviceUnlockKind = "faceId" | "touchId" | "opticId" | "windowsHello";

export interface BookPreview {
  audioType?: AudioType | null;
  id: BookId;
  title: string;
  authors: string[];
  coverPath: string | null;
  format: string;
  synopsis: string | null;
  series: string | null;
  seriesIndex: number | null;
  /** Its places in every series it's in, main first, when it's in more than
   *  one or is an omnibus or side story. Missing otherwise. */
  seriesPlaces?: SeriesPlace[];
  addedAt: IsoUtc;
  lastOpenedAt: IsoUtc | null;
  status: ReadStatus;
  totalProgression: number | null;
  resumeLocator: ReaderLocator | null;
  availability: Availability;
  remotePositions: RemotePosition[];
  favorite: boolean;
  wantToRead: boolean;
  /** Your own rating, in quarter stars from 0.25 to 5. */
  rating: number | null;
  /** When you finished it. */
  finishedAt: IsoUtc | null;
  /** Your own tags, A to Z. */
  tags: string[];
  /** Whether the book's file is in the cloud, so the copy here can be removed. */
  inCloud: boolean;
  /** Its genres: your edit, else fetched online or from the file. */
  genres: string[];
  /** Its language as a short code ("en"), when known. */
  language?: string | null;
  /** Phone version: its file isn't in the cloud, so it can't be opened or downloaded here. */
  fileUnavailable?: boolean;
  /** An audiobook's length. */
  durationMs?: number | null;
  /** An audiobook's narrators. */
  narrators?: string[];
  /** An ebook linked to an audiobook in the library, or an audiobook linked to an ebook. */
  paired?: boolean;
  /** A paired book with both sides started: true when the ebook and the audiobook are at the same place, false when they aren't. */
  pairInStep?: boolean | null;
  /** Chosen to go to the phone (when only chosen books do), or asked for from the phone. */
  phoneWanted?: boolean;
  /** Downloaded on a phone, so tidying Supabase keeps it. */
  phoneHas?: boolean;
  /** When it was pinned to the top of the Archive; null when it isn't. */
  pinnedAt?: IsoUtc | null;
}

export interface CollectionPreview {
  id: string;
  name: string;
  count: number;
  coverPaths: string[];
}

export interface AnnotationPreview {
  id: string;
  bookId: BookId;
  bookTitle: string;
  kind: AnnotationKind;
  excerpt: string;
  note: string | null;
  locator: ReaderLocator;
  updatedAt: IsoUtc;
}

export interface LibraryCounts {
  total: number;
  unread: number;
  inProgress: number;
  read: number;
}

export type SyncState = "disabled" | "idle" | "syncing" | "offline" | "attention" | "error";

export interface SyncStatus {
  state: SyncState;
  lastSuccessAt: IsoUtc | null;
  /** Other devices whose changes haven't all reached this one yet. */
  behind?: SyncBehind[];
  /** Book files copied to each place that it isn't confirmed to have yet. */
  uploads?: SyncUploads[];
  /** Places whose uploads are paused for a while (full, or asked TBV to slow down). */
  uploadPauses?: SyncUploadPause[];
  /** The last sync couldn't tell whether other devices have more (0.251.45 on). */
  unchecked?: boolean;
}

/** Uploads to a place stopped until a time (sync plan step 4). */
export interface SyncUploadPause {
  place: string;
  /** "your Dropbox is full", "it asked TBV to slow down (…)". */
  reason: string;
  until: IsoUtc;
}

/** A sync place's book files still to be confirmed (sync plan step 2). */
export interface SyncUploads {
  /** "iCloud Drive", "Dropbox", "Your synced folder". */
  place: string;
  /** A folder a cloud app keeps, rather than a service TBV talks to. */
  syncedFolder: boolean;
  /** A folder no cloud app keeps: books are copied there, not to a cloud. */
  plainFolder: boolean;
  /** Copied there and not confirmed yet. */
  waiting: number;
  /** Of those, copied over a day ago. */
  stuck: number;
  /** False where this device can't ask the folder's cloud app. */
  canCheck: boolean;
}

/** Another device with changes this one hasn't received. */
export interface SyncBehind {
  /** "iPhone", "Windows PC". */
  label: string;
  /** Its change files received here, and how many it has made. */
  read: number;
  written: number;
  books: number;
  /** Since when nothing more has come through from it (0.251.44 on). */
  since?: string;
  /** Its change files that arrived empty or broken here, waiting to be put right (0.251.45 on). */
  repair?: number;
}


export interface SupabaseProject {
  url: string;
  anonKey: string;
}

/** Both devices changed the same thing; the user picks which to keep. */
export interface SyncConflict {
  kind: string;
  key: string;
  /** What it is, in words: "Reading progress in Dracula". */
  what: string;
  here: string;
  cloud: string;
  cloudChangedAt: IsoUtc;
}

/** Where the library is kept, as Settings shows it (never a password). */
export interface ProviderView {
  kind: "supabase" | "folder" | "webdav" | "cloud" | "off";
  /** For a folder: which cloud app's ("icloud", "dropbox", "mega", "custom"…). Signed in to directly: "dropbox", "google" or "onedrive". */
  service: string | null;
  /** The folder, or the WebDAV address. */
  location: string | null;
  /** The WebDAV username, or the account signed in to. */
  username: string | null;
}

/** A service TBV can sign in to directly. */
export type CloudService = "dropbox" | "google" | "onedrive";

/** Whether there's a newer version of TBV (Attune › About). */
export interface UpdateInfo {
  /** False where updates come from an app store. */
  canUpdate: boolean;
  current: string;
  version: string | null;
  notes: string | null;
  /** This same update was tried and didn't install, so it isn't installed by itself at opening. */
  failedBefore?: boolean;
}

export interface UpdateProgress {
  downloaded: number;
  total: number | null;
}

/** Paying for TBV: a 30-day trial, then a one-time unlock from a store. */
export interface LicenseView {
  state: "trial" | "expired" | "owned";
  daysLeft: number;
  /** Seconds since 1970. */
  trialEnds: number;
  /** How long the trial is here (0: none, bought before use). */
  trialDays: number;
  /** Where it's bought: "none" for a copy from outside a store; "android" for the Android test version, opened with an activation key. */
  shop: "microsoft" | "apple" | "android" | "none";
  /** On Android, this phone's code for its activation key, like "K7QFM-2XHRA". */
  deviceCode?: string | null;
  /** The lifetime unlock's price as the store shows it, like "$59.99". */
  price: string | null;
  /** The yearly plan's price, like "$19.99". */
  yearlyPrice?: string | null;
  /** The monthly plan's price, like "$2.99". */
  monthlyPrice?: string | null;
  /** The App Store gives this person the yearly plan's first month free. */
  freeMonth?: boolean;
  /** Their subscription comes through Family Sharing, so someone else pays for it. */
  subscriptionShared?: boolean;
  /** Their TBV for life came through Family Sharing, so the Publisher upgrade isn't theirs to buy. */
  lifetimeShared?: boolean;
  /** Publisher is theirs for good (Publisher for life, or TBV for life plus the upgrade), not only while a subscription runs. */
  publisherForLife?: boolean;
  /** The Publisher subscription's period, when Publisher comes from one. */
  publisherPlan?: "monthly" | "yearly" | null;
  /** Bought on this plan; none when not bought or unlocked by code. */
  plan?: "monthly" | "yearly" | "lifetime" | null;
  /** The Publisher level is owned (or unlocked by the owner's code). */
  publisher?: boolean;
  /** This device was unlocked with the owner's code. */
  ownerCode?: boolean;
  /** Publisher for life, like "$119.99". */
  publisherPrice?: string | null;
  /** Publisher yearly, like "$39.99". */
  publisherYearlyPrice?: string | null;
  /** Publisher monthly, like "$9.99". */
  publisherMonthlyPrice?: string | null;
  /** Publisher for someone who owns TBV for life: the difference. */
  upgradePrice?: string | null;
}

/** The ways to buy TBV: two levels, TBV and Publisher, each monthly, yearly or for life, and the upgrade to Publisher for lifetime owners. */
export type LicensePlan = "monthly" | "yearly" | "lifetime" | "publisherMonthly" | "publisherYearly" | "publisherLifetime" | "publisherUpgrade";

/** A choice of where to keep the library, as sent to the core. */
export type ProviderChoice =
  | { kind: "supabase" }
  | { kind: "off" }
  | { kind: "folder"; service: string; path: string }
  | { kind: "webdav"; url: string; username: string; password: string }
  /** From `cloudSignIn`, passed on as it came. */
  | { kind: "cloud"; service: CloudService; accountId: string; name: string; refreshToken: string };

export interface SyncOverview {
  status: SyncStatus;
  provider: ProviderView;
  project: SupabaseProject | null;
  signedInAs: string | null;
  lastError: string | null;
  /** Changes on this device the cloud doesn't have yet. */
  waitingToSend: number;
  conflicts: SyncConflict[];
  /** The second place the library syncs with, if there is one. */
  also: AlsoOverview | null;
  /** Each time sync started over, and why, newest first. */
  restarts?: SyncRestart[];
}

/** Sync started over with a place: everything was sent and read again. */
export interface SyncRestart {
  at: IsoUtc;
  place: "main" | "also";
  reason: string;
}

/** How the second place stands. */
export interface AlsoOverview {
  provider: ProviderView;
  lastSuccessAt: IsoUtc | null;
  lastError: string | null;
  waitingToSend: number;
}

/** What tidying up Supabase would do: paths like `books/<hash>.epub`. */
export interface TidyPlan {
  /** Copies of books on this computer, which stay. */
  keep: number;
  /** Copies the other sync place already has: simply removed. */
  remove: string[];
  /** Copies the other place hasn't got: sent there, then removed. */
  copyFirst: string[];
  /** Copies with nowhere else to go, because there's no other place. */
  lose: string[];
  /** Covers of books whose file isn't kept in Supabase: simply removed. */
  covers: string[];
  /** Bytes freed, where Supabase says its files' sizes. */
  bytes: number;
}

/** One file TBV keeps in Supabase (Attune › Sync › What's in Supabase). */
export interface StoredFile {
  /** Like `books/<hash>.epub`. */
  path: string;
  kind: "ebook" | "document" | "audiobook" | "cover" | "picture" | "other";
  /** The book it belongs to, if it's one in the library. */
  bookId: string | null;
  title: string | null;
  bytes: number | null;
  /** This computer or the other sync place keeps a copy, so removing it loses nothing. */
  elsewhere: boolean;
}

/** One book and where its file is (the "Where your books are" page). */
export interface BookPlaces {
  bookId: string;
  title: string;
  authors: string[];
  format: string;
  /** Its file is on this computer. */
  here: boolean;
  /** In the main sync place; null when that place isn't set up or couldn't be checked. */
  main: boolean | null;
  /** In the second sync place, likewise. */
  also: boolean | null;
}

/** A sync place as the page names it, and why it couldn't be checked. */
export interface PlaceCheck {
  provider: ProviderView;
  problem: string | null;
}

export interface PlacesView {
  main: PlaceCheck | null;
  also: PlaceCheck | null;
  books: BookPlaces[];
}

export interface RemoveReport {
  removed: number;
  failed: number;
  stopped: boolean;
}

/** How much of a Supabase project TBV is using. */
export interface SupabaseUsage {
  fileBytes: number;
  files: number;
  bookBytes: number;
  audioBytes: number;
  pictureBytes: number;
  /** Unknown until the setup script is run again. */
  databaseBytes: number | null;
}

/** How much room content takes, by type (Attunement › Storage & Backup, embre 28 November). */
export interface Space {
  ebooks: number;
  documents: number;
  audiobooks: number;
  /** Covers, pictures, the library's own data, and anything else. */
  other: number;
}

/** What TBV takes on this device: the app itself and its content. */
export interface DeviceSpace extends Space {
  app: number;
}

/** One sync place's content by type, or why it couldn't be read. */
export interface CloudSpace {
  provider: ProviderView;
  space: Space | null;
  problem: string | null;
}

export interface TidyReport {
  removed: number;
  /** Of those, sent to the other place first. */
  copied: number;
  /** Left where they were, because they couldn't be sent on. */
  failed: number;
  stopped: boolean;
}

export interface TidyProgress {
  done: number;
  total: number;
}

/** Migrate: copy everything, then sync through the new place. Backup: copy everything, keep syncing where you are. */
export type MoveMode = "migrate" | "backup";
/** Which books go: all, books and documents, or audiobooks. */
export type MoveScope = "all" | "text" | "audio";
export type MoveStage = "looking" | "records" | "files" | "checking";

/** The check at the end of a move: is everything that should be there, there? */
export interface MoveCheck {
  records: number;
  recordsFound: number;
  files: number;
  filesFound: number;
  /** What isn't there, in words. */
  missing: string[];
  moreMissing: number;
  /** What didn't go but wasn't in the old place either. Doesn't fail the check. */
  notes: string[];
}

export interface MoveReport {
  recordsCopied: number;
  filesCopied: number;
  /** Already there from an earlier backup or try. */
  alreadyThere: number;
  cancelled: boolean;
  check: MoveCheck | null;
}

export interface MoveStatus {
  running: boolean;
  mode: MoveMode | null;
  scope: MoveScope;
  from: ProviderView | null;
  to: ProviderView | null;
  progress: { stage: MoveStage; done: number; total: number };
  report: MoveReport | null;
  /** A migration that passed its check now syncs through the new place. */
  switched: boolean;
  error: string | null;
  /** Whether "Audio only" can be chosen yet. */
  audioReady: boolean;
  /** Signed in to the Supabase project being moved to, as this email. */
  supabaseAccount: string | null;
}

export interface ReadingActivity {
  completedBooks: number;
  pagesRead: number | null;
  secondsRead: number;
  weeklySeconds: number[];
}

/** Seconds spent on one day (`YYYY-MM-DD`), added up across devices. */
export interface TimeSpent {
  day: string;
  read: number;
  listen: number;
}

export interface HomeViewModel {
  resumeBook: BookPreview | null;
  recentlyAdded: BookPreview[];
  inProgress: BookPreview[];
  collections: CollectionPreview[];
  annotations: AnnotationPreview[];
  libraryCounts: LibraryCounts;
  activity: ReadingActivity | null;
  /** When each book was finished, over the last year or so, newest first. */
  finishedDates?: IsoUtc[];
  /** Books you own and haven't started, for Suggested reading. */
  suggested?: BookPreview[];
  /** The authors you read most, for suggestions of their other books. */
  readAuthors?: string[];
  /** Personal Activity: the Archive's books and Resonance's audiobooks, as their pages count them. */
  archiveCounts?: ShelfCounts;
  resonanceCounts?: ShelfCounts;
  readingGoal?: ReadingGoal | null;
  sync: SyncStatus;
}

export type GoalPeriod = "day" | "week" | "month" | "year";
/** How many books and audiobooks to finish in a day, week, month or year. */
export interface ReadingGoal {
  books: number;
  period: GoalPeriod;
}

export type ImportResult =
  | { outcome: "imported"; path: string; bookId: BookId; title: string; /** Deleted before, now in Previously deleted. */ returned?: boolean }
  | { outcome: "alreadyInLibrary"; path: string; bookId: BookId; title: string }
  | { outcome: "skippedDeleted"; path: string; bookId: BookId; title: string }
  /** By an author on the Blocked authors list. */
  | { outcome: "skippedBlocked"; path: string; bookId: BookId; title: string; author: string }
  /** Looks like a book already in the Archive (another copy or format, cloud-only too). */
  | { outcome: "skippedInArchive"; path: string; bookId: BookId; title: string; format: string; archiveId: BookId; archiveTitle: string; how: string }
  | { outcome: "unsupported"; path: string }
  | { outcome: "failed"; path: string; reason: string };

export type ImportStage = "waiting" | "reading" | "adding" | "done";

/** One book file on the Imports page. */
export interface ImportItem {
  id: number;
  path: string;
  name: string;
  bytes: number;
  bytesRead: number;
  stage: ImportStage;
  result: ImportResult | null;
  /** Came down from a server: listed on the server's rows instead. */
  fromServer?: boolean;
}

/**
 * What the Imports page shows: counts, plus a window of the list. A big
 * import can hold tens of thousands of books, far too many to send whole.
 */
export interface ImportsView {
  total: number;
  done: number;
  added: number;
  already: number;
  /** Deleted before and left out. */
  skippedDeleted: number;
  /** Left out because their author is blocked. */
  skippedBlocked: number;
  /** Left out because they look like a book already in the Archive. */
  skippedInArchive?: number;
  /** Deleted before and brought back into Previously deleted. */
  returned: number;
  unsupported: number;
  failed: number;
  /** The title when exactly one book was added. */
  onlyAdded: string | null;
  /** The reason when exactly one file couldn't be read. */
  onlyFailure: string | null;
  waitingCount: number;
  current: ImportItem[];
  /** The first few waiting. */
  waiting: ImportItem[];
  /** The latest few finished, newest first. */
  finished: ImportItem[];
  currentRead: number;
  currentBytes: number;
  /** Added PDFs whose covers are still to be drawn. */
  pdfCovers: number;
  /** Of total, books that came down from a server (listed on the server's rows). */
  fromServers?: number;
}

export type Shelf = "all" | "favorites" | "want_to_read" | "send_to_device" | "in_progress" | "read" | "unread";
export type SortOrder = "recently_added" | "recently_opened" | "title" | "author" | "series" | "progress" | "rating" | "genre" | "language" | "listed";
/** Ebooks live in the Library; PDF, DOC, DOCX and TXT on the Documents page. */
export type ItemKind = "books" | "documents" | "audiobooks";
export type Location = "on_device" | "cloud_only";

export interface LibraryQuery {
  omitFacets?: boolean;
  seriesCoverChoices?: Record<string, string>;
  audioType?: AudioType | null;
  shelf: Shelf;
  sort: SortOrder;
  /** The sort turned round (embre, 4 December). */
  reverse?: boolean;
  search: string | null;
  formats: string[];
  location: Location | null;
  /** Books with any of these tags. */
  tags?: string[];
  /** Books with any of these genres. */
  genres?: string[];
  /** Books in any of these languages (codes, as `languages` lists them). */
  languages?: string[];
  /** Phone version only: books whose file can be downloaded here. */
  downloadable?: boolean;
  /** Books by any of these authors. */
  authors?: string[];
  /** Audiobooks read by any of these narrators. */
  narrators?: string[];
  /** Books in any of these series. */
  series?: string[];
  /** Leaves out books marked read. */
  hideRead?: boolean;
  /** Only books marked finished (the Finished button's first state). */
  onlyRead?: boolean;
  /** Leaves out books marked Dropped (the Last read and Last listened cards). */
  skipDropped?: boolean;
  /** Books rated in any of these whole stars ("1" to "5"), or "none" for unrated. */
  ratings?: string[];
  /** Ask for the side filter's names with their book counts. */
  facetCounts?: boolean;
  /** Books with any of these are left out. */
  exclude?: LibraryExclude;
  /** Only books, documents or audiobooks. Left out: all of them. */
  kind?: ItemKind | null;
  /** Audiobooks with their ebook paired (true), or with none (false). Null or missing: both. */
  paired?: boolean | null;
  /** Only these books (of those that match). */
  ids?: string[];
  /** Pinned books first: the Archive's own list. */
  pinnedFirst?: boolean;
  groupSeries?: boolean;
  /** One by one, but holding what the series stacks hold: books and documents of a series they share. */
  stackMembers?: boolean;
  mixSeries?: boolean;
  pinned?: boolean;
  /** Zero-based. */
  page: number;
  pageSize: number;
  /** Places on the first page taken by cards that aren't books (Pinned, Last read):
   *  the first page holds that many fewer books, and later pages start that much earlier. */
  leadSlots?: number;
  /** Only hidden books: the Hidden collection, once it's open. */
  hidden?: boolean;
}

/** The Library filters turned round: books with any of these are left out. */
export interface LibraryExclude {
  formats: string[];
  tags: string[];
  genres: string[];
  authors: string[];
  narrators: string[];
  series: string[];
  languages: string[];
  /** Whole stars ("1" to "5", or "none") whose books are left out. */
  ratings?: string[];
  /** Shelves whose books are left out (a shelf's second click in Filter). */
  shelves?: Shelf[];
}

/** One name in the side filter, with how many books carry it. */
export interface FacetCount {
  name: string;
  count: number;
  /** Authors only: surname first, for folding under the surname's letter. */
  sort?: string;
}

/** The side filter's lists (Archive and Resonance on a computer). */
export interface FacetCounts {
  authors: FacetCount[];
  series: FacetCount[];
  tags: FacetCount[];
  genres: FacetCount[];
  formats: FacetCount[];
  languages: FacetCount[];
  /** "5" to "1", then "none". */
  ratings: FacetCount[];
  narrators: FacetCount[];
}

export interface ShelfCounts {
  all: number;
  favorites: number;
  wantToRead: number;
  sendToDevice: number;
  inProgress: number;
  read: number;
  unread: number;
  collections: number;
}

/** A book's place in one series: a number, a range (an omnibus of books 1 to
 *  3), or no number, as a side story read after book `after`. */
export interface SeriesPlace {
  name: string;
  number?: number | null;
  end?: number | null;
  after?: number | null;
  /** An omnibus's own number: "Omnibus 2" (holding books 4–6, say). */
  omnibus?: number | null;
}

export interface LibraryPage {
  books: BookPreview[];
  seriesCounts?: Record<string, number>;
  seriesPublished?: Record<string, number>;
  /** Each stack's main author. */
  seriesAuthors?: Record<string, string>;
  seriesCovers?: Record<string, BookPreview>;
  seriesNames?: string[];
  total: number;
  page: number;
  pageSize: number;
  counts: ShelfCounts;
  formats: string[];
  /** Your tags, A to Z. */
  tags: string[];
  /** Genres on books of this kind, A to Z. */
  genres: string[];
  /** Languages books of this kind are in, as short codes, A to Z. */
  languages: string[];
  /** For audiobooks: their authors and narrators, A to Z. */
  authors: string[];
  narrators: string[];
  /** Asked for with `facetCounts`. */
  facetCounts?: FacetCounts;
}

export type DetailFieldName =
  | "title"
  | "subtitle"
  | "authors"
  | "series"
  | "series_index"
  | "synopsis"
  | "genres"
  | "publisher"
  | "published"
  | "language"
  | "isbn"
  | "asin"
  | "narrators"
  | "series_list"
  // Music and other audio: a song's album is its series, its track the number.
  | "album_artist"
  | "disc"
  | "composer"
  | "episode";

/** One detail in its layers. Lists (authors, genres) are JSON arrays. */
export interface DetailField {
  field: DetailFieldName;
  /** From the book file. */
  own: string | null;
  /** Fetched online, or read from the file beyond the basics. */
  fetched: string | null;
  fetchedFrom: "google" | "openlibrary" | "audible" | "apple" | "hardcover" | "musicbrainz" | "applemusic" | "series" | "page" | "file" | null;
  /** Your own edit. */
  edited: string | null;
}

/** One book of a Find alike group. */
export interface AlikeBook {
  book: BookPreview;
  /** The number its title gives it ("Book 3", "#2"). */
  guess: number | null;
  /** Another book of the group that is the same book. */
  sameAs: string | null;
  /** The audiobook paired with this ebook. */
  pairedAudio: string | null;
}

/** The details Find alike can match by, or look only at. */
export type AlikeField = "author" | "title" | "series" | "publisher" | "genre" | "tag" | "narrator" | "language" | "year";

/** How Find alike searches (embre, 21 November). */
export interface AlikeOptions {
  /** The details books must share to be grouped; author and title start when empty. */
  matchBy: AlikeField[];
  /** Only books with these values are looked at (any of a list's values). */
  only: { field: AlikeField; value: string }[];
}

/** A Find alike group set aside, until a time or for good (`until` null). */
export interface AlikeIgnored {
  id: string;
  name: string;
  author: string;
  keys: string[];
  until: string | null;
}

/** A sorting suggestion found without AI, waiting for Approve or Deny. */
export interface Suggestion {
  id: string;
  bookId: string;
  title: string;
  reason: string;
  was: string;
  now: string;
  state: "open" | "approved" | "denied";
}

/** A service the reader's own AI can be (Attunement). */
export interface AiProvider {
  id: string;
  name: string;
  base: string;
  model: string;
  key: boolean;
}

/** The AI set up on this device; the key stays hidden. */
export interface AiShown {
  provider: string;
  name: string;
  base: string;
  model: string;
  hasKey: boolean;
}

/** What Attunement saves; an empty key keeps the one already kept. */
export interface AiSetup {
  provider: string;
  name: string;
  base: string;
  model: string;
  key: string;
}

export type TranslateEngine = "apple" | "ai";

/** How far one whole-book translation has got. */
export interface TranslationState {
  engine: TranslateEngine;
  lang: string;
  name: string;
  done: number;
  sections: number;
}

/** Find alike: books by one author with alike titles, and the series they're in. */
export interface AlikeGroup {
  /** Every key the group was found by; keeping a book out stores them. */
  keys: string[];
  /** The series most of its books are in, or the words their titles share. */
  name: string;
  author: string;
  books: AlikeBook[];
}

/** One of a book's covers (covers.rs). */
export interface BookCoverChoice {
  id: string;
  label: string;
  /** The picture on this device; null while it's still on its way. */
  path: string | null;
  /** The one showing for its group. */
  chosen: boolean;
  /** The book's own cover, which can't be removed. */
  original: boolean;
}

/** The covers of the book itself (`part` "") or of one book inside an omnibus (`part` "4"). */
export interface BookCoverGroup {
  part: string;
  label: string;
  covers: BookCoverChoice[];
}

/** One book inside an omnibus. */
export interface OmnibusPart {
  part: string;
  number: number;
  title: string;
  /** Where it starts, as a fraction of the omnibus, and the chapter there. */
  start: number | null;
  startLabel: string;
  done: boolean;
  /** Why it counts as read. */
  doneBy: "ticked" | "own copy" | "whole book" | null;
  /** Your rating for this part only, in quarter stars. */
  rating: number | null;
  /** The person's own copy of it, if the library has one. */
  ownBookId: string | null;
}

/** A chapter of an omnibus, for choosing where a book inside starts. */
export interface ContentsEntry {
  label: string;
  fraction: number;
}

export interface BookCovers {
  groups: BookCoverGroup[];
  /** The group showing now: the book inside the omnibus being read, or "". */
  current: string;
  omnibus: { series: string; parts: OmnibusPart[]; contents: ContentsEntry[] } | null;
}

export interface BookDetails {
  book: BookPreview;
  fields: DetailField[];
  fileSize: number;
  filePath: string | null;
  collections: { id: string; name: string }[];
  annotations: number;
  /** What marked it Finished, when it's Finished and TBV knows (from 0.251.1). */
  finishedBy?: StatusMark | null;
}

/** What marked a book Finished: you, an omnibus, Goodreads, Kindle, a duplicate merge, sync, or unknown. */
export interface StatusMark {
  source: "you" | "omnibus" | "goodreads" | "kindle" | "merge" | "sync" | "unknown" | string;
  /** The Goodreads row or Kindle title matched, the omnibus or merged copy. */
  detail: string;
  at: string;
}

/** A book marked Finished with no finished date. */
export interface UndatedFinished {
  bookId: string;
  title: string;
  authors: string[];
  mark: StatusMark | null;
}

/** A value for a detail, or null to take your edit away. */
export interface DetailChange {
  field: DetailFieldName;
  value: string | null;
}

export interface TagCount {
  name: string;
  count: number;
}

/** Books that look like the same book. */
export interface DuplicateGroup {
  key: string;
  /** Why they look alike, in words. */
  reason: string;
  books: (BookPreview & { fileSize: number; notes: number; collections: number; coverSize: [number, number] | null })[];
}

/** One book of a series, as an online source lists it. */
export interface SeriesEntry {
  title: string;
  /** Its number in the series. Novellas can be 2.5. */
  position: number | null;
  authors: string[];
  coverUrl: string | null;
  source: string;
  /** When it's out: "2027-03-04", "2027-03" or "2027". */
  published?: string | null;
  /** The pages the book was found on, one per source. */
  links?: SourceLink[];
}

/** A saved series list's entry for one book (Find details). */
export interface BookListing {
  series: string;
  entry: SeriesEntry;
}

/** A page a source has for a book. */
export interface SourceLink {
  /** The source's name in words ("Audible"). */
  site: string;
  url: string;
}

/** A book found online for a watched author or book (watch.rs). */
export interface WatchedBook {
  key: string;
  title: string;
  authors: string[];
  /** "2027-03-04", "2027-03" or "2027". */
  date: string | null;
  coverUrl: string | null;
  link: string | null;
}

/** A book found online, as the library is asked whether it has it (embre, 4 December). */
export interface WatchProbe {
  title: string;
  authors: string[];
  series?: string | null;
  number?: number | null;
}

/** A book of the series the library doesn't have. */
export interface MissingBook extends SeriesEntry {
  key: string;
  /** Hidden by the person. */
  hidden: boolean;
  /** Read somewhere else, as the person marked it. */
  read: boolean;
  /** Not in this series at all, as the person said: off the list and its count. */
  removed?: boolean;
}

/** One of the Top five favourites: `key` is "book:<id>" or "series:<name>". */
export interface TopFavourite {
  key: string;
  label: string;
}

/** A book of the series in the library, with its number (its own, or the list's). */
export interface OwnedBook {
  book: BookPreview;
  position: number | null;
  /** Its place in this series: a range or a side story. Older cores leave it out. */
  place?: SeriesPlace;
}

/** A book in the library that is probably in the series. */
export interface SeriesMatch {
  book: BookPreview;
  /** The number it would get. */
  position: number | null;
  /** What TBV has to go on, in a few words ("The same title and author"). */
  reason: string;
  /** What it changes, for its short label (embre, 11 December). */
  kind?: "noSeries" | "noNumber" | "otherSeries" | "omnibus";
  /** The series its details name now ("Yours"). */
  yours?: string[];
  /** The missing book of the list it stands for, when matched by title. */
  forKey?: string | null;
  /** The last number it holds, when it's an omnibus ("Books 1–3"). */
  end?: number | null;
  /** Its title says it holds several books without saying which: Mark as omnibus. */
  omnibus?: boolean;
  /** The series its details name, none of whose lists have it: approving asks which it replaces. */
  replace?: string[];
}

/** An approved match: the book, its number, and (for an omnibus) the last number it holds. */
export interface SeriesApproval {
  bookId: string;
  position: number | null;
  end?: number | null;
  /** The series in its details this one takes the place of; the others stay. */
  replace?: string | null;
}

/** One series' books in the library that may belong to it, for approving them all in one place. */
export interface SeriesSuggestion {
  series: string;
  matches: SeriesMatch[];
  /** Series named in books' details that must be looked up before more can be offered here. */
  unchecked?: string[];
}

export interface SeriesReview {
  name: string;
  /** When the list was last looked up online. Null: never. */
  checkedAt: string | null;
  /** How many books the online list has. */
  listed: number;
  /** How many books of the series the library has. */
  owned: number;
  missing: MissingBook[];
  matches: SeriesMatch[];
  /** The books here, in series order. */
  ownedBooks: OwnedBook[];
}

/** "Stream to your phone at home": the computer serving TBV to a phone on the same Wi-Fi. */
export interface HomeStatus {
  on: boolean;
  /** Addresses to open on the phone, best first. */
  addresses: string[];
  /** The pairing code, while one is offered. */
  code: string | null;
  /** A QR code (SVG) that opens the first address and pairs. */
  qr: string | null;
  phones: number;
  /** Why it couldn't start, in words. */
  problem: string | null;
}

/** A friend saved in Oathkin by their friend code. */
export interface Friend {
  code: string;
  name: string | null;
  addedAt: string;
  /** Asked to bind oaths on this device, not yet accepted. */
  pending?: boolean;
}

export interface Profile {
  avatarPath: string | null;
  /** The account's own name, the same on every device. */
  name?: string | null;
  /** What this device is called: in Grimoire's list and in sync's notes. */
  deviceName?: string;
  /** The library's friend code, like TBV-7K3Q-9F2M: the same on every device. */
  friendCode?: string | null;
}

export type HighlightColor = "rose" | "amber" | "sage" | "slate";
export type AnnotationKind = "note" | "highlight" | "bookmark";

export interface ReaderBook {
  book: BookPreview;
  publisher: string | null;
  language: string | null;
  fileSize: number;
  previouslyOpenedAt: IsoUtc | null;
}

export interface Annotation {
  id: string;
  bookId: BookId;
  kind: AnnotationKind;
  excerpt: string;
  note: string | null;
  color: HighlightColor | null;
  locator: ReaderLocator;
  createdAt: IsoUtc;
  updatedAt: IsoUtc;
}

export interface AnnotationInput {
  id?: string;
  bookId: BookId;
  kind: AnnotationKind;
  excerpt: string;
  note?: string | null;
  color?: HighlightColor | null;
  locator: ReaderLocator;
}

export type CollectionKind = "shelf" | "collection" | "reading_list";

export interface CollectionSummary {
  id: string;
  name: string;
  description: string | null;
  kind: CollectionKind;
  /** One of the badges in `collections/badges.tsx`, by name. */
  badge: string | null;
  /** `gallery:<name>`, `picture:<file>` or `cover:<book id>`. */
  picture: string | null;
  /** The picture's file on this device, for `picture:` and `cover:`. */
  picturePath: string | null;
  pinned: boolean;
  /** Set when it fills itself from rules instead of by hand. */
  rules: CollectionRules | null;
  count: number;
  /** The average of your ratings of its books, if you've rated any. */
  rating: number | null;
  /** Its first three books, for the strip of covers. */
  covers: CoverRef[];
  createdAt: IsoUtc;
  updatedAt: IsoUtc;
}

export type SmartKind = "recently_added" | "unread" | "in_progress" | "read" | "favorites" | "up_next" | "send_to_device";

export interface SmartSummary {
  kind: SmartKind;
  count: number;
  rating: number | null;
  /** Its first covers, for its card. */
  covers?: CoverRef[];
}

/** What an import of a Goodreads export did. */
export interface HardcoverStatus {
  /** False until this version of TBV is registered with Hardcover. */
  available: boolean;
  username: string | null;
  sendRatings: boolean;
}

/** Kobo on this device (Discover › Commune). */
export interface KoboView {
  /** The signed-in account's email; null when signed out here. */
  account: string | null;
  books: number;
  audiobooks: number;
  locked: number;
  /** When this device last looked at the Kobo library (ISO). */
  checked: string | null;
  /** Looking at the Kobo library right now. */
  checking: boolean;
  /** Books brought down so far, of how many, while downloading. */
  downloading: [number, number] | null;
  problem: string | null;
  /** Books the last look left on Kobo because they're in the Archive already. */
  inArchive?: number;
}

/** A sign-in waiting for the code to be typed at kobo.com/activate. */
export interface KoboActivation {
  code: string;
  url: string;
}

/** A Kobo book that's copy-protected: listed, never brought in. */
export interface KoboLockedBook {
  id: string;
  title: string;
  author: string;
  coverUrl: string | null;
  audiobook: boolean;
  link: string | null;
}

/** Whether Canva is connected on this device. */
export interface CanvaStatus {
  /** False in a copy of TBV built without Canva's key, and away from a computer. */
  available: boolean;
  /** The Canva account's name, when connected. */
  name: string | null;
}

/** A design in Canva. Its link to edit lasts 30 days, so a fresh one is asked for each time. */
export interface CanvaDesign {
  id: string;
  editUrl: string;
  pageCount: number | null;
}

export interface HardcoverSendAll {
  sent: number;
  /** "Title by Author" for books Hardcover doesn't have. */
  notFound: string[];
}

// Mirrors crates/tbv-core/src/ereaders.

export type EreaderKind = "kindle" | "kobo" | "pocketBook" | "nook" | "sony" | "other";

/** An e-reader (or a drive that might be one) plugged in by cable. */
export interface Ereader {
  kind: EreaderKind;
  /** "Kindle", or for a drive TBV isn't sure about, its name. */
  name: string;
  /** Where the drive is, e.g. `E:\`. Names the reader when sending. */
  root: string;
  booksFolder: string;
  /** Formats it opens when copied by cable. Empty when TBV can't know. */
  formats: string[];
}

export interface CopiedToEreader {
  path: string;
  /** The same book was there already. */
  alreadyThere: boolean;
}

export type MailSecurity = "starttls" | "ssl";

/** Kindle by email, as Settings shows it: everything but the password. */
export interface KindleEmailView {
  server: string;
  port: number;
  security: MailSecurity;
  username: string;
  hasPassword: boolean;
  /** The address Amazon must have on its approved list. */
  from: string;
  /** The person's @kindle.com address. */
  kindle: string;
}

export interface KindleEmailInput {
  server: string;
  port: number;
  security: MailSecurity;
  username: string;
  /** Null keeps the password saved before. */
  password: string | null;
  from: string;
  kindle: string;
}

export interface GoodreadsImport {
  rows: number;
  matched: number;
  ratings: number;
  statuses: number;
  upNext: number;
  upNextSkipped?: number;
  favourites: number;
  collectionsCreated: string[];
  collectionBooks: number;
  /** "Title by Author" for each book that isn't in the library. */
  notFound: string[];
}

/** A book bought on Kindle, matched (or nearly) to one in the library. */
export interface KindleMatch {
  asin: string;
  title: string;
  author: string;
  coverUrl: string;
  read: boolean;
  borrowed: boolean;
  bookId: string;
  bookTitle: string;
  bookAuthors: string[];
}

/** What's waiting to be confirmed after a Kindle import. */
export interface KindleReview {
  matched: KindleMatch[];
  /** Close but not the same: each needs a yes. */
  probable: KindleMatch[];
  /** Bought, but not in the library. */
  missing: number;
  /** Read on Kindle but not Read in TBV. */
  readToMark: number;
  /** The last choice for marking them Read. */
  markRead: boolean;
}

export interface KindleImport {
  total: number;
  newPurchases: number;
  /** Borrowed, not bought: never tagged or listed. */
  borrowed: number;
  review: KindleReview;
}

export interface KindleApplied {
  tagged: number;
  markedRead: number;
  missing: number;
}

/** A book bought on Kindle that isn't in the library. */
export interface KindlePurchase {
  bookIds?: string[];
  asin: string;
  title: string;
  author: string;
  acquiredAt: string | null;
  read: boolean;
  link: string;
  coverUrl: string;
  removed: boolean;
}

export interface KindleSummary {
  total: number;
  inLibrary: number;
  missing: number;
  removed: number;
  waiting: number;
  lastAdded: string | null;
  /** The newest few on the list, for its card. */
  covers: MissingCover[];
}

export interface SeriesSummary {
  name: string;
  count: number;
  authors: string[];
  covers: CoverRef[];
  /** Books the library lacks, from the series' list online, after the covers here. Drawn greyed out. */
  missing?: MissingCover[];
}

export interface MissingCover {
  title: string;
  coverUrl: string | null;
}

/** Enough of a book to draw its cover. */
export interface CoverRef {
  id: BookId;
  title: string;
  authors: string[];
  coverPath: string | null;
}

export interface CollectionsOverview {
  pinned: CollectionSummary[];
  smart: SmartSummary[];
  collections: CollectionSummary[];
  series: SeriesSummary[];
  /** One smart compendium for each other computer or phone, of the books it holds. */
  devices?: DeviceSummary[];
}

/** Another device's "Downloaded on" smart compendium. */
export interface DeviceSummary {
  id: string;
  name: string;
  /** "computer" or "phone". */
  kind: string;
  count: number;
  rating: number | null;
  /** Its first covers, for its card. */
  covers?: CoverRef[];
}

export type CollectionRef =
  | { kind: "collection"; id: string }
  | { kind: "series"; name: string }
  | { kind: "smart"; smart: SmartKind }
  /** `name` and `device` are for showing it; the core reads only the id. */
  | { kind: "device"; id: string; name: string; device: string };

/** What the Compendium page can open: a collection, or New in your series (books
 *  found online that aren't in the library, seriesCheck.ts), which lives in the app. */
export type CompendiumRef =
  | CollectionRef
  // Missing from your library: which half, and a book to go straight to (embre, 10 December).
  | { kind: "series_news"; tab?: "missing" | "approve"; focus?: { series: string; bookId: string } }
  | { kind: "watch_news" };

export interface CollectionDetail {
  collection: CollectionSummary | null;
  books: BookPreview[];
}

export interface CollectionInput {
  name: string;
  description?: string | null;
  kind: CollectionKind;
  badge?: string | null;
  pinned: boolean;
  /** Rules that fill it by themselves. Null or left out: books are added by hand. */
  rules?: CollectionRules | null;
}

export type RuleField =
  | "title"
  | "author"
  | "series"
  | "publisher"
  | "language"
  | "format"
  | "rating"
  | "status"
  | "favorite"
  | "upNext"
  | "added"
  | "location"
  | "tag"
  | "genre";

export type RuleOp =
  | "contains"
  | "notContains"
  | "is"
  | "isNot"
  | "startsWith"
  | "isEmpty"
  | "atLeast"
  | "atMost"
  | "withinDays"
  | "olderThanDays";

export interface Rule {
  field: RuleField;
  op: RuleOp;
  value: string;
}

/** `any`: a book needs to match one rule; otherwise every rule. */
export interface CollectionRules {
  any: boolean;
  rules: Rule[];
}

export type NoteKind = "highlight" | "annotation" | "book_note" | "personal";

export interface NoteItem {
  id: string;
  kind: NoteKind;
  /** The book it belongs to. Personal notes have none. */
  book: CoverRef | null;
  /** The highlighted words. */
  excerpt: string;
  /** What you wrote. */
  note: string | null;
  /** A personal note's title. */
  title: string | null;
  color: HighlightColor | null;
  locator: ReaderLocator | null;
  createdAt: IsoUtc;
  updatedAt: IsoUtc;
  /** When it was pinned above the rest in Scribe; null when it isn't. */
  pinnedAt?: IsoUtc | null;
  tags?: string[];
  /** The book you're writing in Scribe that a personal note belongs to. */
  project?: { id: string; title: string } | null;
}

export type NotesTab = "all" | "highlights" | "annotations" | "book_notes" | "personal";
export type NotesSort = "recent" | "updated" | "book";

export interface NotesQuery {
  tab: NotesTab;
  sort: NotesSort;
  search: string | null;
  bookId: BookId | null;
  colors: HighlightColor[];
  /** Only notes with this tag. */
  tag?: string | null;
  /** Only notes changed at or after this moment. */
  since?: IsoUtc | null;
  /** Only the notes that belong to this book you're writing. */
  projectId?: string | null;
}

export interface NoteCounts {
  all: number;
  highlights: number;
  annotations: number;
  bookNotes: number;
  personal: number;
}

export interface NotesPage {
  notes: NoteItem[];
  counts: NoteCounts;
  books: CoverRef[];
  /** Every tag a note has, for filtering by tag. */
  tags: string[];
}

/** Where this device keeps the library, for Settings. */
export interface LibraryInfo {
  database: string;
  booksDir: string;
  schemaVersion: number;
  bookCount: number;
  databaseBytes: number;
  booksBytes: number;
}

export interface AudioChapter {
  title: string;
  startMs: number;
}

export interface AudioPart {
  name: string;
  startMs: number;
  durationMs: number;
}

/** An audiobook as its page and the player show it. */
/** An ebook and its audiobook, paired for reading along. */
/** A pair being lined up word by word in the background, and how far it has got. */
export interface LiningUp {
  ebookId: string;
  audiobookId: string;
  /** The ebook's title, for the sidebar. */
  title: string;
  /** Getting the speech model ready (downloading it the first time), listening through the audiobook, or paused while the phone cools down. */
  stage: "model" | "listening" | "cooling";
  fraction: number;
  modelLoaded: number;
  modelTotal: number;
}

/** An ebook's words as the reader counts them, for lining it up. */
export interface BookWords {
  sections: number[];
  words: string[];
  language: string | null;
}

export interface ReadAlongPair {
  ebookId: string;
  audiobookId: string;
  ebookFormat: string;
  /** Both files are on this device, so it can line them up. */
  here: boolean;
  /** Both files are on this device or another one, so it can converge somewhere. Pairs that can't wait outside the queue. */
  somewhere: boolean;
  /** The timing kept for the pair (JSON), if any. */
  timing: string | null;
  /** How many pieces are lined up so far. */
  pieces: number;
  /** Waiting its turn to line up; the person can leave a pair out. Pairs come queued first, in queue order. */
  queued: boolean;
}

export interface Audiobook {
  book: BookPreview;
  narrators: string[];
  durationMs: number;
  chapters: AudioChapter[];
  parts: AudioPart[];
  /** Where you are, from the start. */
  positionMs: number;
  /** The ebook it's linked to, for reading along. */
  ebook: { id: string; name: string } | null;
}

export type ServerProtocol = "ftp" | "ftps" | "sftp" | "webdav" | "webdavs";
export type ServerLogin = "password" | "key";

/** A server saved on this device, as Settings shows it: never the password. */
export interface ServerView {
  id: string;
  name: string;
  protocol: ServerProtocol;
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  login: ServerLogin;
  keyFile: string | null;
  folder: string;
  /** The SFTP server's key fingerprint, once trusted. */
  hostKey: string | null;
}

export interface ServerInput {
  /** Null adds a new server. */
  id: string | null;
  name: string;
  protocol: ServerProtocol;
  host: string;
  port: number;
  username: string;
  /** Null keeps the password saved before. */
  password: string | null;
  login: ServerLogin;
  keyFile: string | null;
  folder: string;
}

export interface RemoteEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

/** A server's folder: its folders and the files TBV can import. */
export interface ServerListing {
  path: string;
  entries: RemoteEntry[];
  /** Files left out because TBV can't import them. */
  hidden: number;
  /** Files that look like books already in the Archive, by path. */
  inArchive?: Record<string, InArchiveHint>;
}

/** A file on a server that looks like a book in the Archive already. */
export interface InArchiveHint {
  bookId: string;
  title: string;
  /** Same name and size: left on the server unless chosen anyway. Otherwise only a hint. */
  sure: boolean;
  /** Why, in a few words: "Same file name and size", "Same size", "Same name". */
  how: string;
}

export interface ServerChoice {
  path: string;
  isDir: boolean;
  size: number;
}

export interface LocalSendStatus {
  enabled: boolean;
  running: boolean;
  /** How TBV shows in LocalSend's list of nearby devices. */
  alias: string;
  problem: string | null;
  /** The port it listens on while running: 53317, or a backup one when another app (often LocalSend) has that. */
  port?: number | null;
  /** Where other devices can reach it while receiving, e.g. 192.168.1.20 (with :port when not the usual one). */
  address?: string | null;
}

/** Files someone wants to send with LocalSend, waiting for an answer. */
/** One file sent with LocalSend, as the Imports page shows it. */
export interface SentFile {
  session: string;
  id: string;
  from: string;
  name: string;
  /** The size the sender gave, and how much has arrived. */
  size: number;
  bytes: number;
  state: "waiting" | "arriving" | "arrived" | "failed" | "skipped";
  /** Why it failed or was skipped. */
  reason: string | null;
}

export interface LocalSendOffer {
  session: string;
  /** The sending device's name. */
  from: string;
  files: { id: string; name: string; size: number; importable: boolean }[];
  /** The collection another TBV sent them as; they arrive in a new one by this name. */
  collection?: string | null;
}

/** A device nearby with LocalSend open, to send books to. */
export interface NearbyDevice {
  alias: string;
  fingerprint: string;
  /** "mobile", "desktop", "web", "headless" or "server", as the device says. */
  deviceType: string;
  address: string;
  port: number;
  https: boolean;
  /** The app, as the device says ("The Bound Vigil" for another TBV). */
  deviceModel?: string;
}

/** How sending with LocalSend is going. */
export interface LocalSendSending {
  /** Which book, counting from 1, of how many. */
  book: number;
  books: number;
  title: string;
  bytes: number;
  size: number;
  /** Still getting the books ready (ones not downloaded here are fetched first). */
  getting?: boolean;
}

/** What sending with LocalSend did. */
export interface SentWithLocalSend {
  sent: number;
  /** Books that couldn't go: [title, why]. */
  skipped: [string, string][];
}

/** One file from a server, from being chosen until its book is in the library. */
export interface QueuedServerFile {
  id: number;
  serverName: string;
  remote: string;
  name: string;
  size: number;
  bytesDone: number;
  state: "waiting" | "downloading" | "downloaded" | "importing" | "done" | "failed";
  error: string | null;
  startedAt: IsoUtc | null;
  finishedAt: IsoUtc | null;
  /** The "Bring in" it came from. */
  batch: string;
  /** Shared by the parts of one audiobook. */
  book?: string | null;
  /** How its import went, once it has. */
  outcome?: ServerFileOutcome | null;
  /** Chosen to come down even if it's in the Archive already. */
  anyway?: boolean;
}

/** What the import made of a file from a server. */
export type ServerFileOutcome =
  | { kind: "added"; title: string; bookId: string }
  | { kind: "already"; title: string; bookId: string }
  | { kind: "skipped"; title: string; bookId: string; path: string; import: number; blocked: boolean; reason: string; /** The book in the Archive it looks like. */ archiveId?: string }
  | { kind: "notABook" }
  | { kind: "importFailed"; reason: string }
  /** Found in the Archive before it came down, so it was left on the server. */
  | { kind: "inArchive"; title: string; bookId: string; how: string };

export interface ServerQueueCounts {
  total: number;
  waiting: number;
  downloading: number;
  /** Down and on their way into the library. */
  downloaded: number;
  done: number;
  failed: number;
  bytesTotal: number;
  bytesDone: number;
  /** Books, counting an audiobook's parts once. */
  books: number;
  /** Books whose download and import are both over. */
  booksDone: number;
  added: number;
  already: number;
  skipped: number;
  downloadFailed: number;
  importFailed: number;
}

export interface ServerBatch {
  batch: string;
  serverName: string;
  counts: ServerQueueCounts;
}

/** How bringing files down from servers stands. The rows come a page at a time. */
export interface ServerQueueView {
  counts: ServerQueueCounts;
  /** Each "Bring in", in order. */
  batches: ServerBatch[];
  /** How many come down at once, 1 to 5. */
  connections: number;
  /** Servers being looked through for what was chosen. */
  looking: string[];
  /** Why the last "Bring in" found nothing to bring down. */
  problem: string | null;
  /** The files coming down now. */
  active: QueuedServerFile[];
  /** Changes when rows come, go or change state. */
  version: number;
}

/** One file a sync moved (or tried to), for the Sync activity page. */
export interface FileActivity {
  /** "main" or "also"; null for a book fetched when it was opened. */
  lane: "main" | "also" | null;
  direction: "up" | "down" | "erase";
  /** Where it is in the cloud, for Try again; null for a book fetched when opened. */
  path?: string | null;
  what: string;
  bytes: number;
  at: IsoUtc;
  problem: string | null;
}

/** How one sync place is getting on in the current (or last) run. */
export interface PlaceActivity {
  lane: "main" | "also";
  provider: ProviderView;
  step: "receiving" | "sending" | "files" | null;
  received: number;
  sent: number;
  /** This device's changes waiting to be sent when sending began. */
  toSend: number;
  filesTotal: number;
  filesDone: number;
  bytesTotal: number;
  bytesDone: number;
  current: FileActivity | null;
  finished: boolean;
  problem: string | null;
}

/** What sync is doing now and did lately. Kept only while TBV is open. */
export interface SyncActivity {
  running: boolean;
  startedAt: IsoUtc | null;
  finishedAt: IsoUtc | null;
  places: PlaceActivity[];
  /** Newest first. */
  recent: FileActivity[];
  /** Changes received and sent, in words ("Reading place: Dracula"), newest first. */
  changes: ChangeActivity[];
  /** Sharing with Oathkin and Grimoire, newest first; a problem says why it failed. */
  sharing: NoteActivity[];
  /** Syncs on a phone while TBV was off the screen, newest first. */
  background: NoteActivity[];
  /** Apple Translate: what its check said, and books it couldn't translate. */
  translate?: NoteActivity[];
}

export interface NoteActivity {
  what: string;
  at: IsoUtc;
  problem: string | null;
}

export interface ChangeActivity {
  lane: "main" | "also";
  /** "down": from another device; "up": from this one. */
  direction: "up" | "down";
  what: string;
  at: IsoUtc;
}

/** An OPDS catalog saved on this device (Catalogs page). */
export interface CatalogView {
  id: string;
  name: string;
  url: string;
  username: string | null;
  hasPassword: boolean;
  /** An OPDS catalogue, or an Audiobookshelf server. */
  kind: "opds" | "audiobookshelf";
}

/** What the Catalogs page saves. No id adds one; no password keeps the saved one. */
export interface CatalogInput {
  id: string | null;
  name: string;
  url: string;
  username: string | null;
  password: string | null;
}

export interface OpdsFile {
  url: string;
  mime: string;
  /** TBV's name for the format ("epub"), when it can open it. */
  format: string | null;
  label: string | null;
}

export interface OpdsEntry {
  id: string;
  title: string;
  authors: string[];
  summary: string | null;
  language: string | null;
  published: string | null;
  cover: string | null;
  /** A shelf or list rather than a book: the page it leads to. */
  navigation: string | null;
  /** The book's files, best first. */
  files: OpdsFile[];
  /** Must be bought or borrowed, which TBV can't do. */
  notFree: boolean;
}

/** One page of a catalog. */
export interface OpdsFeed {
  url: string;
  title: string;
  entries: OpdsEntry[];
  next: string | null;
  previous: string | null;
  /** Search address with `{searchTerms}` where the words go. */
  search: string | null;
}

/** A book being written on the Writing page. */
export interface WritingProject {
  id: string;
  title: string;
  author: string | null;
  series: string | null;
  seriesIndex: number | null;
  language: string | null;
  description: string | null;
  /** `picture:<file>`. */
  cover: string | null;
  /** The cover's file here (or a picture address on the phone). */
  coverPath: string | null;
  /** A smaller copy of the cover for the shelf, where a full-size one looks jagged. */
  coverSmallPath?: string | null;
  /** What opens the book: null for the cover picture then a title page, or only one of them, or neither. */
  coverPage: "cover" | "title" | "none" | null;
  /** EPUB settings as JSON (see writing/epub.ts). */
  export: string;
  chapters: number;
  words: number;
  createdAt: IsoUtc;
  updatedAt: IsoUtc;
}

export interface WritingChapter {
  id: string;
  projectId: string;
  title: string;
  /** The editor's HTML. */
  body: string;
  position: number;
  words: number;
  updatedAt: IsoUtc;
  /** A chapter, front matter (dedication, foreword), back matter (acknowledgements, about the author),
   * or a part: one work in an anthology, holding its own sections. */
  role: "chapter" | "front" | "back" | "part";
  /** The part this section belongs to, or null for the book's own. */
  part: string | null;
  /** What kind of page it is and how it's set out, as JSON (see src/writing/pages.ts). */
  page: string;
}

/** A section added with everything about it at once. */
export interface NewWritingSection {
  title: string;
  body?: string;
  role: WritingChapter["role"];
  part?: string | null;
  page?: string;
  /** Goes after this section, or at the end. */
  after?: string | null;
}

/** A theme of the person's own: four colours, named and synced. */
export interface CustomTheme {
  /** Empty when saving a new one. */
  id: string;
  name: string;
  page: string;
  surface: string;
  accent: string;
  highlight: string;
}

/** An earlier state of a book being written: a locked EPUB that opens in the reader. */
export interface WritingDraft {
  id: string;
  projectId: string;
  number: number;
  bookId: string;
  words: number;
  createdAt: IsoUtc;
  /** Whether its file is on this device. */
  here: boolean;
}

/** A book finished, dropped or rated, kept in Reading history after it leaves the library. */
export interface ReadingHistoryEntry {
  bookId: string;
  title: string;
  authors: string[];
  status: "read" | "dropped" | null;
  stars: number | null;
  finishedAt: IsoUtc | null;
  inLibrary: boolean;
  /** The series it was in and its number there, kept after it leaves. */
  series?: string | null;
  seriesIndex?: number | null;
}

export interface WritingProjectView {
  project: WritingProject;
  chapters: WritingChapter[];
}

/** What the person agreed to when importing a manuscript into Scribe (src/writing/acknowledgment.ts). */
export interface ImportAcknowledgment {
  policyVersion: string;
  /** The warning and the confirmation, word for word. The core keeps only its SHA-256. */
  wording: string;
  sourceName: string;
  /** The original file's SHA-256, in hex. */
  sourceSha256: string;
  sourceBytes: number;
  sourceFormat: string;
  method: "checkbox";
  /** The records a Scribe book file (.tbv) brought from the book it was saved from, signed into this one so they travel on. */
  carried?: unknown[];
}

/** A signed record of where a Scribe book came from, checked when read. */
export interface ProvenanceRecord {
  id: string;
  /** This book, or the book it was duplicated from. */
  projectId: string;
  event: "import" | "duplicate";
  createdAt: IsoUtc;
  /** The record as signed: policyVersion, wordingSha256, source {name, sha256, bytes, format}, at, installation, keyId… */
  record: Record<string, unknown>;
  signature: "valid" | "invalid" | "unreadable";
  keyId: string;
  /** Apple's App Attest vouched for it too (iPhone and iPad). */
  appleStamp: boolean;
  /** Checking Apple's stamp against Apple's root certificate; null without one. */
  appleCheck: "valid" | "development" | "invalid" | "unreadable" | null;
  device: string | null;
}

/** An import's original file, kept on the device that imported it. */
/** A sound kept with a poem (writing_sounds.rs). */
export interface WritingSound {
  file: string;
  bytes: number;
  path: string;
}

export interface WritingSource {
  sha256: string;
  name: string;
  bytes: number;
  keptAt: IsoUtc;
  path: string;
}

export interface WritingProvenance {
  records: ProvenanceRecord[];
  sources: WritingSource[];
  /** This device's own history of imports, duplicates and checks. */
  history: { at: IsoUtc; event: string; detail: string }[];
}

export interface WritingDetails {
  title: string;
  author: string | null;
  series: string | null;
  seriesIndex: number | null;
  language: string | null;
  description: string | null;
}

/** A website saved in Browse › Browser, synced to every device. */
export interface Bookmark {
  id: string;
  title: string;
  url: string;
  /** The folder's name, for showing. */
  folder?: string | null;
  folderId?: string | null;
  createdAt?: string;
}

/** A folder of bookmarks; folders can hold folders. */
export interface BookmarkFolder {
  id: string;
  name: string;
  /** The folder it's in; none means the top level. */
  parentId: string | null;
  createdAt?: string;
}

export interface BookmarkPlace {
  id: string;
  folder: boolean;
  parentId: string | null;
  position: number;
}

/** What a bookmark change did, so Undo can put it back. */
export interface BookmarkUndo {
  places: BookmarkPlace[];
  removedBookmarks: string[];
  removedFolders: string[];
}

/** A favourite website on Discover's start page, on one of the gallery paintings. */
export interface QuickLink {
  id: string;
  title: string;
  url: string;
  /** The gallery painting's name. */
  picture: string;
}

/** One of Sanctum's Quick Links. `target` is `tbv:<panel>` (Discover, or
 * its bookmarks, downloads, reading list or history), `page:<route>`,
 * `book:<id>`, `collection:<id>` or a website's address. */
export interface SanctumLink {
  id: string;
  title: string;
  target: string;
  /** One of TBV's icons, by name; empty for the kind's own. */
  icon: string;
  /** `gallery:<name>`, `picture:<file>`, `cover:<book id>`, or empty for a plain tile. */
  picture?: string;
  /** The picture's file on this device, for `picture:` and `cover:`. */
  picturePath?: string | null;
}

/** The space the Browser tab keeps for web pages, in the window's points. */
export interface BrowserPane { tab: string; frame: BrowserFrame; leftScrollbar?: boolean }

export interface BrowserFrame {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Discover's protection: the level chosen, and the sites (hosts) it's lowered for. */
export interface BrowserProtection {
  redirects?: "allow" | "block" | "ask";
  redirectAllowlist?: string[];
  level: "strict" | "balanced" | "off";
  lowered: string[];
}

/** Something a browser tab did. */
export type BrowserEvent =
  /** Where a tab is: sent as pages start and finish loading, and when the title is known. */
  | { kind: "page"; tab: string; url: string; title?: string | null; loading: boolean }
  /** A file started coming down. */
  | { kind: "downloadStart"; tab: string; id: string; name: string; url: string }
  | { kind: "directDownloadStart"; id: string; name: string; url: string; sourceUrl?: string | null; tab?: string | null }
  /** How adding a download went; `inArchive`: left out as a copy of this book already in the Archive. */
  | { kind: "downloadImport"; id: string; bookId: BookId | null; error: string | null; inArchive?: string | null }
  /** "Add anyway" on a download that was left out: being added again. */
  | { kind: "downloadImportAgain"; id: string }
  /** A file finished coming down (`ok`), or failed. */
  | { kind: "download"; tab: string; id: string; path: string; name: string; ok: boolean; error?: string | null; securityBlocked?: boolean }
  /** A link that wants a new window. With `tab`, the tab is made already (a pop-up on iPhone). */
  | { kind: "newTab"; url: string; from: string; tab?: string; foreground?: boolean }
  /** A page that closed itself. */
  | { kind: "closed"; tab: string }
  /** A page that couldn't open, and why, in plain words. */
  | { kind: "failed"; tab: string; url: string; reason: string }
  /** A link for another app (mail, a phone number), not opened yet. */
  | { kind: "redirect"; tab: string; from: string; url: string; ask: boolean }
  /** A page tried to open a window without a click, or to a site on the block lists (`listed`). */
  | { kind: "popupBlocked"; tab: string; url: string; listed: boolean }
  | { kind: "external"; tab: string; url: string }
  /** Chosen from a link's own menu: open it in a new tab, or bring its book into the library. */
  | { kind: "menu"; tab: string; action: "newTab" | "addBook" | "videoReader" | "search" | "translate" | "cover"; url: string }
  /** A tab shortcut pressed while a page had the keyboard (Windows). */
  /** The web engine behind a tab (or, with `whole`, every tab) stopped or stopped answering: its page is made again. */
  | { kind: "stuck"; tab: string; whole: boolean; why: string }
  | { kind: "focus"; tab: string }
  | { kind: "key"; tab: string; key: "focusAddress" | "bookmarkPage" | "newTab" | "newPrivateTab" | "closeTab" | "nextTab" | "previousTab" | "reopenTab" | "appBack" | "appForward" | "pageBack" | "pageForward" | "zoomIn" | "zoomOut" | "zoomReset" | "find" }
  /** The page was zoomed with Ctrl + mouse wheel (Windows): kept as its site's zoom. */
  | { kind: "zoom"; tab: string; zoom: number }
  /** The tab's page is playing sound, or trying to while muted (Windows, Mac and iPad). */
  | { kind: "sound"; tab: string; playing: boolean };

/** An article found on a page by reader mode (Mozilla's Readability). */
/** Eidolon: a video on a Nexus page, and where TBV's player plays it from. */
export interface PageVideo {
  /** Empty when TBV can't play it. */
  src: string;
  kind: "hls" | "file" | "dash" | "none";
  title: string;
  /** The page it's on. */
  page: string;
  /** Where the page had got to, in seconds. */
  time: number;
  /** Every video on the page still there, in the page's order (Eidolon's Previous and Next). */
  queue?: PageVideo[];
  /** Which of `queue` this one is. */
  at?: number;
}

export interface ReaderArticle {
  title: string;
  byline: string | null;
  siteName: string | null;
  /** The article's HTML, its links and pictures with full addresses. */
  content: string;
  excerpt: string | null;
  lang: string | null;
  url: string;
}

/** A page visited or words searched for in Discover. */
export interface HistoryEntry {
  id: string;
  kind: "page" | "search";
  /** The page's address, or the search's results page. */
  url: string;
  /** The page's title, or the words searched for. */
  title: string | null;
  /** When, as milliseconds since 1970. */
  at: number;
  /** The other device it was visited on; none for this device. */
  device?: string;
}

/** A tab open in Discover on a device. */
export interface OpenTab {
  url: string;
  title: string | null;
}

/** A tab in a saved Discover session. */
export interface SessionTab {
  url: string;
  title: string | null;
  pinned?: boolean;
}

/** A Discover session: tabs saved under a name, synced to every device. */
export interface BrowserSession {
  id: string;
  name: string;
  tabs: SessionTab[];
  active: number;
  /** The device it was first saved on, set by the library. */
  deviceId?: string;
  /** That device's name, when it isn't this one. */
  device?: string;
  updatedAt?: string;
}

/** The Discover tabs open on another device. */
export interface DeviceTabs {
  deviceId: string;
  name: string;
  /** "phone", "tablet", "computer" and so on. */
  kind: string;
  updatedAt: string;
  tabs: OpenTab[];
}

/** A library book that shares passages, word for word, with a book being written (see the copy check). */
export interface CopyMatch {
  bookId: string;
  title: string;
  author: string | null;
  /** Words of the writing found in this book, all passages together. */
  words: number;
  passages: { section: number; words: number; text: string }[];
}

/** One meaning of a word, from the offline dictionary (Windows and Android). */
export interface WordSense {
  part: "noun" | "verb" | "adjective" | "adverb";
  definition: string;
  example: string | null;
}

export interface WordDefinition {
  /** The dictionary's word for what was looked up ("ran" is found as "run"). */
  word: string;
  senses: WordSense[];
}

/** Where selected words are on screen, in the page's own units. */
export interface ScreenSpot {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LookedUp {
  /** Apple's own dictionary was shown (iPhone, iPad and Mac); nothing more to show. */
  shown: boolean;
  definitions: WordDefinition[];
}

/** An oath someone asked of this library, waiting for Accept or Decline. */
export interface OathAsked {
  code: string;
  moniker: string;
  key: string;
}

/** A book with an author's name, and which of the people with that name it means (author_people.rs). */
/** An author's name as Edit author shows it (embre, 4 December). */
export interface AuthorName {
  name: string;
  /** How it sorts now, surname first. */
  sortAs: string;
  /** Where that came from: set by hand, the book's own, or TBV's guess. */
  sortFrom: "set" | "book" | "guess";
  /** The person it's the same as; null for themselves. */
  sameAs: string | null;
  /** Their pen names: other names that are this person. */
  alsoAs: string[];
}

/** A book on an author's own screen (embre, 4 December). */
export interface PersonBook {
  id: string;
  title: string;
  series: string | null;
  seriesIndex: number | null;
  /** The author's name as this book writes it: theirs or a pen name. */
  written: string;
  /** Written under one of their other names, not the person's own. */
  penName: boolean;
}

export interface AuthorBook {
  id: string;
  title: string;
  /** Null: the first person with the name. */
  person: string | null;
}
