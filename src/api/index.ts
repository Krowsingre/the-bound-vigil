// The one place the UI talks to the app core. Inside the desktop app this
// calls Rust commands; in a plain browser (design previews only) it serves a
// clearly labelled sample library so screens can be looked at without the app.

import { homeAudioUrl, homeCore, homeEvents } from "./homeCore";
import { timedInvoke } from "../lib/timingLog";
import { DETAILS_EDITED } from "../lib/detailsEditedEvent";
import type { Found } from "../lib/onlineDetails";
import type {
  BookCovers,
  ContentsEntry,
  OmnibusPart,
  GoalPeriod,
  ReadingGoal,
  Suggestion,
  AiProvider,
  AiSetup,
  AiShown,
  TranslateEngine,
  TranslationState,
  WatchedBook,
  WatchProbe,
  PageVideo,
  HistoryEntry,
  OpenTab,
  BrowserSession,
  DeviceTabs,
  BookFile,
  DeletedBook,
  DeviceUnlockKind,
  ItemKind,
  AudioType,
  AlikeGroup,
  AlikeIgnored,
  AlikeOptions,
  SeriesEntry,
  BookPreview,
  HiddenLock,
  BookLocation,
  Bookmark,
  BookmarkFolder,
  BookmarkUndo,
  LookedUp,
  ScreenSpot,
  QuickLink,
  SanctumLink,
  CustomTheme,
  NewWritingSection,
  ImportAcknowledgment,
  ProvenanceRecord,
  WritingProvenance,
  WritingSource,
  WritingSound,
  BrowserFrame,
  BrowserEvent,
  BrowserProtection,
  CatalogInput,
  CatalogView,
  OpdsFeed,
  OpdsFile,
  WritingChapter,
  WritingDetails,
  WritingDraft,
  CanvaDesign,
  CanvaStatus,
  CopyMatch,
  ReadingHistoryEntry,
  UndatedFinished,
  WritingProject,
  WritingProjectView,
  TidyPlan,
  StoredFile,
  PlacesView,
  RemoveReport,
  TidyProgress,
  SentFile,
  SupabaseUsage,
  DeviceSpace,
  CloudSpace,
  TidyReport,
  Audiobook,
  ReadAlongPair,
  LiningUp,
  BookWords,
  ProviderChoice,
  CloudService,
  LicensePlan,
  LicenseView,
  UpdateInfo,
  UpdateProgress,
  Annotation,
  AnnotationInput,
  CollectionDetail,
  CollectionInput,
  CollectionRules,
  CollectionPreview,
  CollectionRef,
  CollectionSummary,
  BookDetails,
  CollectionsOverview,
  DetailChange,
  DetailFieldName,
  AuthorBook,
  PersonBook,
  AuthorName,
  DuplicateGroup,
  SeriesReview,
  SeriesApproval,
  BookListing,
  TopFavourite,
  HomeStatus,
  CopiedToEreader,
  Ereader,
  GoodreadsImport,
  KindleApplied,
  KindleImport,
  KindlePurchase,
  KindleReview,
  KindleSummary,
  HardcoverSendAll,
  HardcoverStatus,
  KoboActivation,
  KoboLockedBook,
  KoboView,
  HomeViewModel,
  ImportsView,
  SyncActivity,
  KindleEmailInput,
  KindleEmailView,
  ServerChoice,
  ServerQueueView,
  LocalSendOffer,
  LocalSendSending,
  LocalSendStatus,
  NearbyDevice,
  SentWithLocalSend,
  QueuedServerFile,
  ServerInput,
  ServerListing,
  ServerView,
  MoveMode,
  MoveScope,
  MoveStatus,
  LibraryInfo,
  LibraryPage,
  LibraryQuery,
  NoteItem,
  NoteKind,
  NotesPage,
  NotesQuery,
  Profile,
  Friend,
  OathAsked,
  ReadStatus,
  ReaderBook,
  ReaderLocator,
  SupabaseProject,
  SyncOverview,
  SyncStatus,
  TimeSpent,
  TagCount,
} from "./types";

export interface Api {
  readonly kind: "app" | "preview" | "web";
  getHome(): Promise<HomeViewModel>;
  /** Queues book files, folders and archives (.zip, .rar, .7z) on the Imports page, the new books optionally all in one series. Returns how many books were found. */
  /** `own`: a book made in Scribe, never held back as a copy of one already in the Archive. */
  queueImports(paths: string[], series?: string, collection?: string, own?: boolean): Promise<number>;
  /** Find alike: groups of alike books of one kind (the app only). */
  findAlike?(kind: ItemKind, options?: AlikeOptions): Promise<AlikeGroup[]>;
  /** Keeps books out of one Find alike group (by its keys), or lets them back. */
  keepOutOfAlike?(bookIds: string[], keys: string[], out: boolean): Promise<void>;
  keptOutOfAlike?(bookId: string): Promise<boolean>;
  /** The books of one kind kept out of a Find alike group. */
  keptOutBooks?(kind: ItemKind): Promise<BookPreview[]>;
  /** Book details' "Include in Find alike": back into every group. */
  includeInAlike?(bookId: string): Promise<void>;
  /** Hides a Find alike group for some hours, or for good (`hours` null). */
  ignoreAlike?(kind: ItemKind, name: string, author: string, keys: string[], hours: number | null): Promise<AlikeIgnored>;
  /** The groups of one kind ignored now. */
  alikeIgnored?(kind: ItemKind): Promise<AlikeIgnored[]>;
  /** Brings an ignored group back. */
  unignoreAlike?(id: string): Promise<void>;
  /** Sorting suggestions (no AI): waiting ones, how many, answering (Undo = "open"), and looking again now. */
  suggestions?(): Promise<Suggestion[]>;
  suggestionCount?(): Promise<number>;
  answerSuggestions?(ids: string[], answer: "approved" | "denied" | "open"): Promise<void>;
  lookForSuggestions?(): Promise<void>;
  /** Whole-book Translate (reader): Apple Translate here (iOS 18, macOS 15 and newer). */
  appleTranslateReady?(): Promise<boolean>;
  appleTranslate?(texts: string[], from: string, into: string): Promise<string[]>;
  aiProviders?(): Promise<AiProvider[]>;
  aiSetup?(): Promise<AiShown | null>;
  saveAiSetup?(setup: AiSetup): Promise<AiShown>;
  forgetAiSetup?(): Promise<void>;
  /** The models a service offers; also tests the key. */
  aiModels?(setup: AiSetup): Promise<string[]>;
  aiTranslate?(texts: string[], from: string, into: string): Promise<string[]>;
  saveTranslation?(bookId: string, engine: TranslateEngine, lang: string, section: number, blocks: string[], sections: number, name: string): Promise<void>;
  translationSection?(bookId: string, engine: TranslateEngine, lang: string, section: number): Promise<string[] | null>;
  translatedSections?(bookId: string, engine: TranslateEngine, lang: string): Promise<number[]>;
  bookTranslations?(bookId: string): Promise<TranslationState[]>;
  /** A series' books as listed online, for suggestions only (nothing is kept). */
  seriesListOnline?(name: string, author: string): Promise<SeriesEntry[]>;
  /** "Add anyway" for a book the import skipped as deleted before: the same file, queued again. */
  importAgain?(id: number): Promise<boolean>;
  /** "Add anyway" for a book left out for its blocked author: its next import lets it in, once. */
  allowBlockedOnce?(bookId: string): Promise<void>;
  importQueue(): Promise<ImportsView>;
  /** Added PDFs still needing a cover drawn, handed over once. */
  takePdfCovers(): Promise<string[]>;
  /** Takes the books still waiting off the queue. */
  cancelImports(): Promise<void>;
  clearFinishedImports(): Promise<void>;
  onImports(listener: (view: ImportsView) => void): () => void;
  onBookImported?(listener: (bookId: string) => void): () => void;
  setBookStatus(bookId: string, status: ReadStatus): Promise<void>;
  getLibrary(query: LibraryQuery, foreground?: boolean): Promise<LibraryPage>;
  getCollections(): Promise<CollectionPreview[]>;
  setFavorite(bookId: string, favorite: boolean): Promise<void>;
  /** Pins a book to the top of the Archive, or unpins it. */
  backupBook?(): Promise<string | null>;
  setBackupBook?(bookId: string | null): Promise<void>;
  archiveSeriesPins(): Promise<string[]>;
  setArchiveSeriesPin(name: string, pinned: boolean): Promise<void>;
  /** Resonance's pinned series, apart from the Archive's (embre, 28 December). */
  resonanceSeriesPins?(): Promise<string[]>;
  setResonanceSeriesPin?(name: string, pinned: boolean): Promise<void>;
  /** Favourite series (the stack, not each book), as named. */
  favouriteSeries(): Promise<string[]>;
  setSeriesFavourite(name: string, favourite: boolean): Promise<void>;
  /** The Top five favourites, oldest first. */
  topFavourites(): Promise<TopFavourite[]>;
  /** Adds a favourite book ("book:<id>") or series ("series:<name>") to the Top five, or takes it out. A sixth is refused. */
  setTopFavourite(key: string, label: string, top: boolean): Promise<void>;
  setAudioType(bookId: string, kind: import("./types").AudioType | null): Promise<void>;
  setPinned(bookId: string, pinned: boolean): Promise<void>;
  setWantToRead(bookId: string, want: boolean, replace?: string): Promise<void>;
  /** Chooses books to go to the phone (when only chosen ones do), or stops. On the phone: asks a computer to send them. */
  setPhoneWanted(bookIds: string[], wanted: boolean): Promise<void>;
  /** 1 to 5 stars, or null to clear. */
  setRating(bookId: string, rating: number | null): Promise<void>;
  /** Asks for a Goodreads export file and brings it in. Null if cancelled. */
  importGoodreads(): Promise<GoodreadsImport | null>;
  /** Writes a Goodreads-format file of rated and shelved books. Null if cancelled, else how many. */
  exportGoodreads(): Promise<number | null>;
  /** Keeps the purchases in a list of Kindle books (a .json chosen in Import books), matched for review. */
  importKindle(path: string): Promise<KindleImport>;
  kindleReview(): Promise<KindleReview>;
  /** Accepts the matched books and the probable ones listed; tags them Kindle. */
  applyKindle(confirmed: string[], markRead: boolean): Promise<KindleApplied>;
  kindleSummary(): Promise<KindleSummary>;
  matchKindleManually(asin: string, bookIds: string[], markRead: boolean): Promise<KindleApplied>;
  /** Kindle books not in the library, or (removed) the ones taken off that list. */
  kindleMissing(removed: boolean): Promise<KindlePurchase[]>;
  setKindleRemoved(asins: string[], removed: boolean): Promise<void>;
  hardcoverStatus(): Promise<HardcoverStatus>;
  /** Opens Hardcover in the browser and waits for the person to approve. */
  hardcoverSignIn(): Promise<HardcoverStatus>;
  hardcoverSignOut(): Promise<HardcoverStatus>;
  hardcoverSetSending(on: boolean): Promise<HardcoverStatus>;
  hardcoverSendAll(): Promise<HardcoverSendAll>;
  /** Kobo on this device: signed in or not, the counts, and what's coming down. */
  koboStatus(): Promise<KoboView>;
  /** Asks Kobo for a sign-in code. */
  koboBeginSignIn(): Promise<KoboActivation>;
  /** Opens kobo.com/activate (over TBV on iPhone). */
  koboOpenActivate(): Promise<void>;
  /** Waits for the code to be typed, finishes signing in, and starts bringing books in. */
  koboFinishSignIn(): Promise<KoboView>;
  koboCancelSignIn(): Promise<void>;
  /** Forgets this device's Kobo sign-in; books already here stay. */
  koboSignOut(): Promise<KoboView>;
  /** Looks at the Kobo library now and brings in what's new. */
  koboCheckNow(): Promise<void>;
  koboStop(): Promise<void>;
  /** The copy-protected Kobo books, for their list in Compendium. */
  koboLockedBooks(): Promise<KoboLockedBook[]>;
  /** Kobo's state as it changes. */
  onKoboChanged(listener: (view: KoboView) => void): () => void;
  /** Books whose file carries Adobe's lock, so they can't be opened (embre, 30 November). */
  adobeLockedBooks(): Promise<BookPreview[]>;
  onLockedBooksChanged(listener: () => void): () => void;
  canvaStatus(): Promise<CanvaStatus>;
  /** Opens Canva in the browser and waits for the person to allow TBV. */
  canvaSignIn(): Promise<CanvaStatus>;
  canvaSignOut(): Promise<CanvaStatus>;
  /** A new, empty design of exactly this size in pixels. */
  canvaNewDesign(title: string, width: number, height: number): Promise<CanvaDesign>;
  /** A design made before, with a fresh link; null when it was deleted in Canva. */
  canvaDesign(id: string): Promise<CanvaDesign | null>;
  /** Sends a file (a PDF of the book's pages, or a picture) to Canva as a new design. */
  canvaImport(title: string, mime: string, bytes: Uint8Array): Promise<CanvaDesign>;
  /** Sends a PDF saved at `path` (the book's printed pages) to Canva as a new design. Computer only. */
  canvaImportFile(path: string, title: string): Promise<CanvaDesign>;
  /** Brings a design back: a picture of its first page, or every page as a PDF. */
  canvaExport(id: string, format: "png" | "jpg" | "pdf"): Promise<Uint8Array>;
  /** Opens a design in Canva, in the browser. */
  canvaOpen(url: string): Promise<void>;
  /** Problems sending a rating to Hardcover in the background. */
  onHardcoverNotice(listener: (message: string) => void): () => void;
  /** Books shared to TBV from another app (iPhone and iPad): what's being added. */
  onSharedBooks(listener: (message: string) => void): () => void;
  /** The plain text of an old Word (DOC) book. */
  bookText(bookId: string): Promise<string>;
  /** Gives a book a cover drawn here (a PDF's first page) if it has none. */
  fillCover(bookId: string, picture: Uint8Array): Promise<boolean>;
  /** Downloads a cover found online, for a book that has none. */
  fetchCover(bookId: string, url: string): Promise<boolean>;
  /** A picture a web page shows (Extract metadata, Set as book cover), fetched and checked by TBV's core. Only in the app. */
  pagePicture?(url: string, page: string): Promise<Uint8Array>;
  /** An audiobook's chapters, parts and your place in it. */
  audiobook(bookId: string): Promise<Audiobook>;
  /** Remembers where you are in an audiobook. */
  saveListening(bookId: string, positionMs: number, chapter: string | null): Promise<void>;
  /** Adds time spent reading or listening on `day` (`YYYY-MM-DD`, this device's date). */
  addTime(day: string, kind: "read" | "listen", seconds: number): Promise<void>;
  /** Every day with time spent reading or listening, oldest first. */
  timeSpent(): Promise<TimeSpent[]>;
  /** Links an audiobook to its ebook for reading along, or unlinks it with null. */
  linkEbook(audiobookId: string, ebookId: string | null): Promise<void>;
  /** The audiobook linked to an ebook, for reading along. */
  audiobookForEbook(ebookId: string): Promise<string | null>;
  /** Read-along timing for an ebook and its audiobook (JSON, see readAlong/lineUp.ts), or null. */
  readAlongTiming(ebookId: string, audiobookId: string): Promise<string | null>;
  saveReadAlongTiming(ebookId: string, audiobookId: string, timing: string): Promise<void>;
  /** The pieces of a pair lined up so far, by any device: [piece, anchors JSON], in order. */
  readAlongPieces(ebookId: string, audiobookId: string): Promise<[number, string][]>;
  /** Keeps one lined-up piece; it syncs on its own. */
  saveReadAlongPiece(ebookId: string, audiobookId: string, piece: number, anchors: string): Promise<void>;
  /** Throws away a pair's pieces, to line it up again from the start. */
  clearReadAlongPieces(ebookId: string, audiobookId: string): Promise<void>;
  /** Every ebook paired with an audiobook, for lining up in the background. */
  readAlongPairs(): Promise<ReadAlongPair[]>;
  /** Puts a pair in the read-along queue (at the back) or leaves it out. */
  setReadAlongQueued(ebookId: string, audiobookId: string, queued: boolean): Promise<void>;
  /** The read-along queue in the person's order, as [ebook, audiobook] pairs. The first lines up next. */
  orderReadAlongQueue(order: [string, string][]): Promise<void>;
  /** The pair being lined up now, as it changes (null when nothing is). App only. */
  onLiningUp(listener: (l: LiningUp | null) => void): () => void;
  /** A pair finished lining up (or couldn't be), so what shows it looks again. */
  onLinedUp(listener: (ebookId: string, audiobookId: string) => void): () => void;
  /** Lining up needs an ebook's words, which only the reader in the page can count. */
  onBookWordsWanted(listener: (ebookId: string) => void): () => void;
  saveBookWords(ebookId: string, words: BookWords): Promise<void>;
  /** Pauses for `hours`, or until carried on when null; the pause outlasts closing TBV. */
  pauseLiningUp(paused: boolean, hours: number | null): Promise<void>;
  /** Whether lining up is paused, and until when (null: until carried on). */
  liningUpPaused(): Promise<{ paused: boolean; until: number | null }>;
  /** Pause once the pair being lined up now is finished, or with `false` carry on after all. */
  pauseLiningUpAfter(on: boolean): Promise<void>;
  /** Told when lining up pauses by itself (after the pair it was asked to finish). */
  onLiningUpPaused(listener: (paused: boolean) => void): () => void;
  /** Looks for pairs to line up at once (one was just made, or the settings changed). */
  wakeLiningUp(): Promise<void>;
  /** The speech models downloaded for lining up, by setting name, with their sizes in bytes. */
  speechModels(): Promise<[string, number][]>;
  removeSpeechModels(): Promise<void>;
  /** Where the player streams one part of an audiobook from, or null where it can't play here. */
  audioUrl(bookId: string, part: number): string | null;
  /**
   * Gets an audiobook that isn't on this device ready to play from the cloud without downloading.
   * The links to play each part from, or null to use `audioUrl`. Throws when it can't be streamed.
   */
  prepareStream(bookId: string): Promise<string[] | null>;
  /** "Stream to your phone at home" (desktop app). */
  homeStatus(): Promise<HomeStatus>;
  setHome(on: boolean): Promise<HomeStatus>;
  /** A new pairing code, for another phone. */
  newHomeCode(): Promise<HomeStatus>;
  /** Every paired phone has to pair again. */
  forgetHomePhones(): Promise<HomeStatus>;
  /** Hears a phone pairing. Returns a way to stop. */
  onHomeChanged(listener: () => void): () => void;
  getProfile(): Promise<Profile>;
  /** Asks for a picture, copies it into TBV, and returns the new profile. Null if cancelled. */
  /** A picture from the computer, or on iPhone and iPad from Photos or Files. */
  chooseAvatar(from?: "photos" | "files"): Promise<Profile | null>;
  clearAvatar(): Promise<Profile>;
  /** The account's name, the same on every device; empty takes it away. */
  setAccountName(name: string): Promise<Profile>;
  /** What this device is called; empty goes back to the name it started with. */
  setDeviceName(name: string): Promise<Profile>;
  /** Oathkin: the friends saved by their friend codes. */
  friends(): Promise<Friend[]>;
  /** Saves a friend's code (any case, dashes optional) with what to call them; the same code again renames. */
  saveFriend(code: string, name: string): Promise<Friend[]>;
  removeFriend(code: string): Promise<Friend[]>;
  pickBooks(): Promise<string[]>;
  pickFolder(): Promise<string[]>;
  coverUrl(path: string): string;
  /** Opens a book for reading (records when, and moves Unread to In progress). */
  openBook(bookId: string): Promise<ReaderBook>;
  /** The book as the reader shows it, without recording that it was opened (openBook does, once its file has opened). */
  readerBook(bookId: string): Promise<ReaderBook>;
  /** What each sync place shows of a book's file, as text to copy and send. */
  checkBookFile(bookId: string): Promise<string>;
  /** Where a book's file is on this computer: TBV's copy and its synced folder's copy. */
  bookFilePlaces(bookId: string): Promise<{ here: string | null; cloud: string | null; service: string | null }>;
  /** The book file itself, for the reader's page engine. */
  readBookFile(bookId: string, offlineOnly?: boolean): Promise<Blob>;
  savePosition(bookId: string, locator: ReaderLocator): Promise<void>;
  getAnnotations(bookId: string): Promise<Annotation[]>;
  saveAnnotation(annotation: AnnotationInput): Promise<Annotation>;
  deleteAnnotation(id: string): Promise<void>;
  getSetting(key: string): Promise<string | null>;
  setSetting(key: string, value: string): Promise<void>;
  /** Quits the whole app. */
  quit(): Promise<void>;
  getCollectionsOverview(): Promise<CollectionsOverview>;
  /** Reads the book folder once and updates this device's list of what it holds; true when it changed. App only. */
  noteDownloads?(): Promise<boolean>;
  getCollection(collection: CollectionRef): Promise<CollectionDetail>;
  createCollection(input: CollectionInput): Promise<CollectionSummary>;
  /** How many books these rules would hold. */
  countRuleMatches(rules: CollectionRules): Promise<number>;
  updateCollection(id: string, input: CollectionInput): Promise<CollectionSummary>;
  deleteCollection(id: string): Promise<void>;
  /** A gallery picture (`gallery:<name>`), a book's cover (`cover:<book id>`), or none. */
  setCollectionPicture(id: string, picture: string | null): Promise<CollectionSummary>;
  /** Asks for a picture on the computer. Null if cancelled. */
  pickCollectionPicture(): Promise<string | null>;
  /** Uses a copy of a picture on the computer for a collection. */
  setCollectionPictureFile(id: string, path: string): Promise<CollectionSummary>;
  addToCollection(id: string, bookIds: string[]): Promise<void>;
  /** Merges `other` into `keep`: keep gets all its books, and other is deleted. Collections made by hand only. */
  mergeCollections?(keep: string, other: string): Promise<CollectionSummary>;
  removeFromCollection(id: string, bookId: string): Promise<void>;
  /** Moves one of your collections to a new place (zero-based) in "Your order". */
  moveCollection(id: string, toIndex: number): Promise<void>;
  moveInCollection(id: string, bookId: string, toIndex: number): Promise<void>;
  /** Ids of the user's collections a book is in. */
  collectionsForBook(bookId: string): Promise<string[]>;
  getNotes(query: NotesQuery): Promise<NotesPage>;
  /** Writes a note about a whole book; with an id, rewrites that one. */
  saveBookNote(bookId: string, id: string | null, text: string): Promise<NoteItem>;
  savePersonalNote(id: string | null, title: string | null, body: string, tags?: string[]): Promise<NoteItem>;
  /** Changes the words on a highlight. Empty words make it a plain highlight. */
  setAnnotationNote(id: string, note: string | null): Promise<NoteItem>;
  deleteNote(id: string, kind: NoteKind): Promise<void>;
  /** Pins a note above the rest in Scribe, or lets it go back among them. */
  setNotePinned(id: string, pinned: boolean): Promise<void>;
  /** Gives a note these tags in place of its old ones; answers them as kept. */
  setNoteTags(id: string, tags: string[]): Promise<string[]>;
  /** Makes a personal note part of a book you're writing in Scribe, or (null) a note of its own. */
  setNoteProject(id: string, projectId: string | null): Promise<NoteItem>;
  /** Where this device keeps the library, and how big it is. */
  libraryInfo(): Promise<LibraryInfo>;
  /** Asks where to save, then writes the file. False if cancelled. */
  exportLibrary(): Promise<boolean>;
  exportNotesMarkdown(): Promise<boolean>;
  /** Saves an archive (.zip) with one file per book that has notes. False when the save was cancelled. */
  exportNotesArchive(format: "markdown" | "plainText"): Promise<boolean>;
  createBackup(): Promise<boolean>;
  /** Asks for a backup file and replaces this device's library with it. False if cancelled. */
  restoreBackup(): Promise<boolean>;
  /** A colour from a book's cover, as #rrggbb, for Adaptive theming. */
  coverAccent(bookId: string): Promise<string | null>;
  /** Opens File Explorer at a file or folder. */
  showFolder(path: string): Promise<void>;
  syncOverview(): Promise<SyncOverview>;
  /** Asks for a sync now. Progress arrives through `onSync`. */
  syncNow(): Promise<void>;
  /** Sends what's waiting soon (when sync runs by itself): on closing a book or leaving TBV. */
  /** `why` names the reason for the heat note: "new chapter", "still page", "auto-scroll", "leaving the book", "book finished". */
  syncSoon(why?: string): Promise<void>;
  /** Signs in, or makes an account. False means Supabase emailed a link to confirm first. */
  syncSignIn(email: string, password: string, create: boolean): Promise<boolean>;
  syncSignOut(): Promise<void>;
  /** Saves the Supabase project to use. A different project signs out first. */
  setSupabaseProject(project: SupabaseProject | null): Promise<void>;
  /** Chooses where the library is kept. True when that folder or server already held a library to join. */
  setSyncProvider(provider: ProviderChoice): Promise<boolean>;
  /** Whether choosing this place would start sync over (everything sent and read again). */
  wouldRestartSync(provider: ProviderChoice): Promise<boolean>;
  /** Chooses a second place to sync with at the same time, or with null stops it. True when it already held a library. */
  setAlsoSync(provider: ProviderChoice | null): Promise<boolean>;
  /** Asks for a folder. Null if cancelled. */
  chooseFolder(title: string, start?: string | null): Promise<string | null>;
  /** Signs in to Dropbox, Google Drive or OneDrive in the browser, and gives the place to choose. */
  cloudSignIn(service: CloudService): Promise<ProviderChoice>;
  /** Which of those this copy of TBV can sign in to. */
  cloudServices(): Promise<CloudService[]>;
  /** Asks whether there's a newer version of TBV. */
  checkForUpdate(): Promise<UpdateInfo>;
  /** Downloads and installs the newest version, then starts TBV again. `retry`: asked for by hand, so an update that didn't install last time is tried again. */
  installUpdate(retry?: boolean): Promise<void>;
  onUpdateProgress(listener: (progress: UpdateProgress) => void): () => void;
  /** Whether TBV is being tried, is bought, or its trial is over. */
  licenseStatus(): Promise<LicenseView>;
  /** Opens the store's sheet for buying TBV. */
  buyLicense(plan: LicensePlan): Promise<LicenseView>;
  /** Looks for a purchase made before, on this or another device. */
  restoreLicense(): Promise<LicenseView>;
  /** Unlocks this device with the owner's code. Null if the code is wrong. */
  unlockLicense(code: string): Promise<LicenseView | null>;
  /** Opens the Android test version with this phone's activation key; null when it's another phone's. */
  activateLicense(key: string): Promise<LicenseView | null>;
  /** Where a cloud app usually keeps its folder on this computer, if it's there. */
  suggestSyncFolder(service: string): Promise<string | null>;
  /** True once, when TBV was installed again and picked up where it was. */
  welcomedBack(): Promise<boolean>;
  resolveSyncConflict(kind: string, key: string, keepCloud: boolean): Promise<void>;
  /** Fetches a book that's only in the cloud onto this device. `temporary` (a phone playing it): removed again after a while unless kept. */
  downloadBook(bookId: string, temporary?: boolean): Promise<void>;
  /** Stops a download part-way and deletes what came down: `book:<id>` (a
   * cloud book), `web:<id>` (Nexus's own) or `catalog:<key>`. False if it had
   * already ended. Only in the app. */
  stopDownload?(name: string): Promise<boolean>;
  /** Send to Oathkin: the books go to the person's iCloud, shared with them alone. iPhone, iPad and Mac. */
  /** With `collection`, the books go as a collection by that name. */
  sendToFriend?(bookIds: string[], to: string, collection?: string): Promise<{ shared: number; skipped: [string, string][] }>;
  /** Brings in books Oathkin sent; answers how many came and what went wrong. */
  checkDeliveries?(): Promise<{ count: number; problems: string[] }>;
  /** Asks the holder of a Signet to bind oaths; they wait in Oathkin until accepted. iPhone, iPad and Mac. */
  swearOath?(code: string, name: string): Promise<Friend[]>;
  /** Settles answered oaths and answers the oaths still waiting for Accept or Decline. */
  checkOaths?(): Promise<OathAsked[]>;
  answerOath?(oath: OathAsked, accept: boolean): Promise<Friend[]>;
  /** Scan QR code with the camera: what it says, or null when cancelled. iPhone and iPad. */
  scanCode?(): Promise<string | null>;
  /** A watched author's books online, out or coming, less those in the library. Only in the app. */
  watchAuthorBooks?(author: string): Promise<WatchedBook[]>;
  /** An author's books on Hardcover that the library doesn't have (Suggested reading); none when it isn't connected. */
  suggestHardcoverBooks?(author: string): Promise<WatchedBook[]>;
  /** A watched book online, with its release date. Only in the app. */
  watchFindBook?(title: string, author: string): Promise<WatchedBook | null>;
  /** For each book, whether the library has it: by title and author, or by its series and number. Only in the app. */
  watchInLibrary?(books: WatchProbe[]): Promise<boolean[]>;
  /** Everywhere a book's file is: this device, other devices and sync places. */
  bookLocations(bookId: string): Promise<BookLocation[]>;
  /** A phone: keeps a downloaded book for good, or lets it go again after a while. */
  keepDownload(bookId: string, keep: boolean): Promise<void>;
  /** A phone: a book's cover, fetched from the cloud because it's being shown. Null if the cloud has none. */
  coverOnView(bookId: string): Promise<string | null>;
  /** What tidying up Supabase would remove: cloud copies of books that aren't on this computer. */
  planTidyCloud(): Promise<TidyPlan>;
  /** Tidies Supabase up, sending copies the other place lacks there first. */
  tidyCloud(onProgress: (progress: TidyProgress) => void): Promise<TidyReport>;
  supabaseUsage(): Promise<SupabaseUsage>;
  /** What TBV takes on this device, by type. */
  deviceSpace(): Promise<DeviceSpace>;
  /** What each sync place holds, by type, from its own listing. */
  cloudSpace(): Promise<CloudSpace[]>;
  /** Every file TBV keeps in Supabase, by type. */
  supabaseContents(): Promise<StoredFile[]>;
  /** Every book and where its file is: this computer and each sync place. */
  bookPlaces(): Promise<PlacesView>;
  /** Removes the chosen files from Supabase. */
  removeSupabaseFiles(paths: string[], onProgress: (progress: TidyProgress) => void): Promise<RemoveReport>;
  /** How moving or backing up the library to another service stands. */
  moveStatus(): Promise<MoveStatus>;
  /** Signs in to a Supabase project to move to, leaving sync's own sign-in alone. False: confirm the email first. */
  moveSignIn(project: SupabaseProject, email: string, password: string, create: boolean): Promise<boolean>;
  moveSignOut(): Promise<void>;
  /** Starts copying the library to another service, in the background. Progress arrives through `onMove`. */
  startMove(mode: MoveMode, scope: MoveScope, to: ProviderChoice): Promise<void>;
  /** Runs the last move again; only what's still missing is copied. */
  retryMove(): Promise<void>;
  cancelMove(): Promise<void>;
  /** Puts away a finished move's result. */
  clearMove(): Promise<void>;
  onMove(listener: (status: MoveStatus) => void): () => void;
  /** Your tags, A to Z, with how many books carry each. */
  allTags(): Promise<TagCount[]>;
  /** What the library already has for a detail, A to Z, to finish typing from. */
  detailSuggestions(field: DetailFieldName): Promise<string[]>;
  /** Every book with this author's name, and which person with it each means (two people, one name: embre, 4 December). */
  authorBooks?(name: string): Promise<AuthorBook[]>;
  /** An author's own screen: every book by the person this name means on `bookId`, with their pen names' books. */
  personBooks?(bookId: string | null, name: string): Promise<PersonBook[]>;
  /** "A different <name> wrote this": the book moves to that person (null: the first one), or someone new. */
  setBookPerson?(bookId: string, name: string, person: string | null, isNew: boolean): Promise<void>;
  /** An author's pen names, set from their own screen. */
  setPenNames?(name: string, pens: string[]): Promise<AuthorName>;
  /** The Archive filter for the person a book means by this name. */
  authorFilter?(bookId: string, name: string): Promise<string>;
  /** An author's name: how it sorts and who they're the same person as. Not on the web. */
  authorName?(name: string): Promise<AuthorName>;
  /** Edit author: empty `sortAs` is TBV's guess, empty `sameAs` is themselves. */
  setAuthorName?(name: string, sortAs: string | null, sameAs: string | null): Promise<AuthorName>;
  /** Puts a tag on books. Returns the tag as kept (an existing tag keeps its spelling). */
  addTag(bookIds: string[], tag: string): Promise<string>;
  removeTag(bookIds: string[], tag: string): Promise<void>;
  /** Gives a book exactly these tags. */
  setBookTags(bookId: string, tags: string[]): Promise<void>;
  /** Takes a book out of the library on every device, with its notes. */
  /** Deletes a book for good: its notes, and its file and cover in the cloud, go too. */
  deleteBook(bookId: string, onlyIfSingleFile?: boolean): Promise<void>;
  /** Moves your notes, highlights, place, rating, tags and collections from one copy of a book to another. */
  mergeReading(keepId: string, fromId: string): Promise<void>;
  /** Makes other copies more files of one book: their notes and places move to it and they're no longer listed apart. */
  keepTogether(mainId: string, otherIds: string[]): Promise<void>;
  /** Lists a copy kept with another book on its own again. */
  keepApart(bookId: string): Promise<void>;
  /** A book's files: its own first, then copies kept with it. */
  bookFiles(bookId: string): Promise<BookFile[]>;
  /** Takes a book out of the library, keeping its notes and cloud file for when it's imported again. */
  /** Books waiting in the bin, newest first (Attunement › Management › Deleted books). */
  deletedBooks(): Promise<DeletedBook[]>;
  /** Takes a book out of the bin, back into the library. */
  restoreDeleted(bookId: string): Promise<void>;
  /** Deletes a book in the bin for good now. */
  deleteNow(bookId: string): Promise<void>;
  /** Deletes every book in the bin for good now (Delete all). How many went. */
  deleteBinAll(): Promise<number>;
  /** Forgets a deletion on every device: importing the file again is a plain import. */
  forgetDeleted(bookId: string): Promise<void>;
  /** Forgets several deletions at once. How many were forgotten. */
  forgetDeletedMany(bookIds: string[]): Promise<number>;
  /** Hides books from every list and count, on every device, or brings them back. How many changed. */
  setHidden(bookIds: string[], hidden: boolean): Promise<number>;
  /** How many books are hidden. */
  hiddenCount(): Promise<number>;
  /** The Hidden collection's password hash, once one is set. */
  hiddenLock(): Promise<HiddenLock | null>;
  setHiddenLock(lock: HiddenLock): Promise<void>;
  /** Face ID, Touch ID or Windows Hello, where this device has it set up. */
  deviceUnlockKind(): Promise<DeviceUnlockKind | null>;
  /** Asks for the face, finger or Windows Hello PIN; true when the person passed. */
  deviceUnlock(reason: string): Promise<boolean>;
  /** Which series (lower-cased) have books to download here, and which have books here, in one quick look. */
  seriesHere?(kind: ItemKind, audioType: AudioType | null): Promise<{ toGet: string[]; here: string[] }>;
  /** Saves copies of the books, named "Title - Author", into a folder chosen now. Null if none was chosen. */
  saveCopies(bookIds: string[]): Promise<{ saved: number; folder: string } | null>;
  /** iPhone and iPad: the Share sheet with these books' files (AirDrop, Messages, Mail…). */
  shareBookFiles?(bookIds: string[]): Promise<{ shared: number; /** Book id, and why it wasn't shared. */ skipped: [string, string][] }>;
  /** Removes the copy on this device, keeping the one in the cloud. */
  removeDownload(bookId: string): Promise<void>;
  /** Offload inactive: idle downloads of these kinds (or, with no days, every one) leave this device. `dryRun` only counts them. */
  offloadInactive?(days: number | null, kinds: ItemKind[], dryRun: boolean): Promise<{ count: number; bytes: number }>;
  /** What removing each book's download would free here, in bytes (0 when nothing would go). */
  downloadSizes?(bookIds: string[]): Promise<Record<string, number>>;
  findDuplicates(): Promise<DuplicateGroup[]>;
  /** A book's details in their layers, for the Book details page. */
  bookDetails(bookId: string): Promise<BookDetails>;
  /** A book's covers in their groups, and the books inside it if it's an omnibus. */
  bookCovers(bookId: string): Promise<BookCovers>;
  /** Asks for a picture (the computer's files, or Photos on iPhone and iPad) and adds it as a cover, shown straight away. False if cancelled. */
  addBookCoverFromDevice(bookId: string, part: string): Promise<boolean>;
  /** Adds a picture (a page of the book, say) as a cover, shown straight away. */
  addBookCoverPicture(bookId: string, part: string, label: string, picture: Uint8Array): Promise<string>;
  addOnlineBookCover?(bookId: string, part: string, label: string, url: string): Promise<string>;
  matchImportedSeriesListings?(bookId: string, candidates: Pick<import("../library/seriesCheck").SeriesNews, "series" | "key" | "title" | "authors" | "position">[]): Promise<number[]>;
  chooseBookCover(bookId: string, coverId: string): Promise<void>;
  renameBookCover(coverId: string, label: string): Promise<void>;
  removeBookCover(bookId: string, coverId: string): Promise<void>;
  /** Keeps another copy's cover among a book's covers, without showing it: the new cover's id. */
  /** Copies another book's shown cover in as a variant (into an omnibus book's group with `part`). */
  keepCoverFrom(toId: string, fromId: string, label: string, part?: string): Promise<string>;
  /** Ticks a book inside an omnibus as read, or takes the tick off. */
  setOmnibusPartDone(bookId: string, part: string, done: boolean): Promise<void>;
  /** Rates a book inside an omnibus independently of the parent book. */
  setOmnibusPartRating(bookId: string, part: string, rating: number | null): Promise<void>;
  /** Where a book inside an omnibus starts; null lets TBV find it again. */
  setOmnibusPartStart(bookId: string, part: string, start: number | null, label: string): Promise<void>;
  /** The reader opened an omnibus: its chapters, for finding where each book inside starts. */
  omnibusContents(bookId: string, contents: ContentsEntry[]): Promise<OmnibusPart[]>;
  /** The reader reached a place in an omnibus: the books before it are ticked off. */
  omnibusReached(bookId: string, fraction: number): Promise<boolean>;
  /** Copies covers in for the books inside an omnibus (own copies, then online). Gives how many. */
  fillOmnibusCovers(bookId: string): Promise<number>;
  /** Applies the same changes to each book. */
  editDetails(bookIds: string[], changes: DetailChange[]): Promise<void>;
  /** Takes away your edits, and with `fetched` what was fetched online too. */
  resetDetails(bookId: string, fetched: boolean): Promise<void>;
  /** Keeps details found online. Lists (authors, genres) as JSON arrays. */
  saveFetched(bookId: string, source: import("../lib/onlineDetails").Source, values: Record<string, string>): Promise<void>;
  /** Looks a book up in Audible's catalogue, or on Hardcover when it's connected (desktop app). */
  searchDetailsMore(source: "audible" | "apple" | "hardcover" | "musicbrainz" | "applemusic", title: string, author: string): Promise<Found[]>;
  /** Looks a series' books up online (Hardcover when connected, Wikidata, the ISFDB, Audible, Google Books) and keeps the list. Desktop app. */
  findSeriesBooks(name: string, author: string): Promise<SeriesReview>;
  /** What's missing from a series, and books that probably belong to it. */
  seriesReview(name: string): Promise<SeriesReview>;
  /** Which listed books are still missing, for several series at once, each reading only its own books (New in your series). */
  seriesNewsReview?(names: string[]): Promise<(SeriesReview | null)[]>;
  /** Every series' books in the library that may belong to it, though their details don't say so (Might be in your series). */
  seriesSuggestions?(): Promise<import("./types").SeriesSuggestion[]>;
  hideSeriesBook(name: string, key: string, hidden: boolean): Promise<SeriesReview>;
  /** Says a missing book isn't in the series at all (a wrong match online), or puts it back. */
  removeListedSeriesBook(name: string, key: string, removed: boolean): Promise<SeriesReview>;
  /** Marks a missing book as read somewhere else, or not. */
  markSeriesBookRead(name: string, key: string, read: boolean): Promise<SeriesReview>;
  /** Says a listed book is one already in the library (a book id), or takes that back (null). */
  linkSeriesBook?(name: string, key: string, bookId: string | null): Promise<SeriesReview>;
  /** Adds a book no source knows to the series' list. */
  addSeriesBook(name: string, title: string, position: number | null, authors: string[]): Promise<SeriesReview>;
  /** Takes a book added by hand off the list. */
  removeSeriesBook(name: string, key: string): Promise<SeriesReview>;
  /** Puts the books in the series with their numbers, as details edits. */
  approveSeriesMatches(name: string, approvals: SeriesApproval[]): Promise<SeriesReview>;
  /** Approve with nothing read back afterwards, for a page of many books (the app). */
  placeInSeries?(name: string, approvals: SeriesApproval[]): Promise<void>;
  /** Deny with nothing read back afterwards (the app). */
  denyInSeries?(name: string, bookIds: string[]): Promise<void>;
  /** A few unfinished books at random, in one quick read (the app). */
  randomBooks?(count: number, exclude: string[]): Promise<BookPreview[]>;
  /** What the book's saved series lists say about it (Find details). */
  seriesListingsOf?(bookId: string): Promise<BookListing[]>;
  /** Remembers the books aren't in the series. */
  denySeriesMatches(name: string, bookIds: string[]): Promise<SeriesReview>;
  /** Remembers that a group isn't duplicates, so it isn't shown again. */
  dismissDuplicates(key: string): Promise<void>;
  /** Gives each of these books the largest cover any of them has; resolves to how many changed. */
  shareBestCover(bookIds: string[]): Promise<number>;
  /** E-readers plugged in by cable now. */
  listEreaders(): Promise<Ereader[]>;
  /** Lets go of a reader's drive so it can be unplugged safely. */
  ejectEreader(reader: Ereader): Promise<void>;
  /** Closing the window hides TBV in the system tray (a computer). */
  setCloseToTray(on: boolean): Promise<void>;
  /** TBV starts, minimized, when you sign in to Windows. */
  setStartWithWindows(on: boolean): Promise<void>;
  startWithWindows(): Promise<boolean>;
  /** Copies a book onto the reader plugged in at `root`. The library's copy is never changed. */
  copyToEreader(bookId: string, root: string): Promise<CopiedToEreader>;
  /** Kindle by email, if it's set up on this device. */
  kindleEmailSettings(): Promise<KindleEmailView | null>;
  saveKindleEmail(settings: KindleEmailInput): Promise<KindleEmailView>;
  forgetKindleEmail(): Promise<void>;
  /** Emails a book to the person's Kindle. */
  sendToKindle(bookId: string): Promise<void>;
  /** Emails a small test document to the Kindle with the saved settings. */
  sendKindleTest(): Promise<void>;
  /** Servers to import from (FTP, FTPS, SFTP), saved on this device. */
  listServers(): Promise<ServerView[]>;
  saveServer(server: ServerInput): Promise<ServerView>;
  removeServer(id: string): Promise<void>;
  /** Remembers an SFTP server's key once the person has said it's theirs. */
  trustServerKey(id: string, fingerprint: string): Promise<ServerView>;
  /** Connects and says what's there. A new SFTP server fails with `new-host-key:<fingerprint>`. */
  testServer(id: string): Promise<string>;
  /** A folder on the server; null is where browsing starts. */
  browseServer(id: string, path: string | null): Promise<ServerListing>;
  /** Lists every file in what was ticked and starts bringing them down; each joins the import queue as it arrives. */
  /** `anyway`: bring files down even when they're in the Archive already. */
  downloadFromServer(id: string, chosen: ServerChoice[], anyway?: boolean): Promise<void>;
  serverQueue(): Promise<ServerQueueView>;
  /** Rows of the server list, in the order they were chosen. */
  serverQueuePage(offset: number, limit: number): Promise<QueuedServerFile[]>;
  retryServerFile(id: number): Promise<void>;
  /** Takes a book's files off the list together. */
  removeServerFiles(ids: number[]): Promise<void>;
  /** Takes everything not yet down off the list. */
  cancelServerQueue(): Promise<void>;
  clearServerFinished(): Promise<void>;
  /** How many files come down at once, 1 to 5. */
  setServerConnections(count: number): Promise<void>;
  onServerQueue(listener: () => void): () => void;
  localSendStatus(): Promise<LocalSendStatus>;
  /** Switches receiving from LocalSend on or off. */
  setLocalSend(on: boolean): Promise<LocalSendStatus>;
  answerLocalSend(session: string, accept: boolean): Promise<void>;
  /** Someone nearby wants to send files; answer with `answerLocalSend`. */
  onLocalSendOffer(listener: (offer: LocalSendOffer) => void): () => void;
  /** Every file sent with LocalSend this run, newest delivery first. */
  localSendFiles(): Promise<SentFile[]>;
  clearLocalSendFinished(): Promise<void>;
  /** A sent file's state or progress changed. */
  onLocalSendChanged(listener: () => void): () => void;
  /** Devices nearby with LocalSend open. Takes a few seconds to listen. */
  localSendNearby(): Promise<NearbyDevice[]>;
  /** The device at an address LocalSend shows, typed in by hand. */
  localSendDeviceAt(address: string): Promise<NearbyDevice>;
  /** Sends books to a device nearby, once its person accepts them. */
  /** `collection`: the name they're sent as, which another TBV makes into a collection. */
  sendWithLocalSend(device: NearbyDevice, bookIds: string[], collection?: string): Promise<SentWithLocalSend>;
  stopSendingWithLocalSend(): Promise<void>;
  onLocalSendSending(listener: (sending: LocalSendSending) => void): () => void;
  /** A private key file, for SFTP. */
  pickKeyFile(): Promise<string | null>;
  /** What sync is doing now, file by file, and what it did lately. */
  syncActivity(): Promise<SyncActivity>;
  /** Empties Sync activity's list of recent changes. */
  clearSyncChanges(): Promise<void>;
  /** Try again on a file sync couldn't move: tried at once, in a new sync. */
  retrySyncFile(path: string): Promise<void>;
  /** Hears the activity now, then each change to it. Returns a way to stop. */
  onSyncActivity(listener: (activity: SyncActivity) => void): () => void;
  /** Hears sync starting and finishing, and library changes it brings. Returns a way to stop. */
  onSync(listener: { status?: (status: SyncStatus) => void; libraryChanged?: () => void }): () => void;
  /** OPDS catalogs saved on this device (desktop only). */
  catalogs(): Promise<CatalogView[]>;
  saveCatalog(catalog: CatalogInput): Promise<CatalogView>;
  /** Signs in to an Audiobookshelf server and saves it as a catalogue. No password keeps an existing sign-in. */
  saveAbsServer(server: { id: string | null; name: string; url: string; username: string; password: string | null }): Promise<CatalogView>;
  /** Forgets an Audiobookshelf sign-in but keeps the server. */
  signOutAbsServer(id: string): Promise<void>;
  removeCatalog(id: string): Promise<void>;
  /** A page of a catalog; its start when `url` is null. Fails with "needs-login" when it wants a sign-in. */
  catalogFeed(id: string, url: string | null): Promise<OpdsFeed>;
  catalogSearch(id: string, search: string, words: string): Promise<OpdsFeed>;
  /** Brings a book down and adds it through the import queue. */
  /** `key` names it for its Stop button (`stopDownload("catalog:" + key)`). */
  downloadFromCatalog(id: string, file: OpdsFile, title: string, key?: string): Promise<void>;
  /** Brings a book down from a web address (a Bible, or a browser page's file) and adds it through the import queue. */
  /** `again`: the download asked for again (Retry, or cut off), which carries on from what came before. */
  /** `tab`: the Nexus tab it came from, whose sign-in (cookies, browser) the download uses. */
  downloadWebBook(url: string, title: string, sourceUrl?: string, again?: string, tab?: string): Promise<void>;
  /** Websites saved in the browser, in order. */
  bookmarks(): Promise<Bookmark[]>;
  /** Saves a page at the end of a folder (none = the top level); one saved already is renamed and moved there. */
  addBookmark(title: string, url: string, folderId?: string | null): Promise<Bookmark>;
  editBookmark(id: string, title: string, url: string, folderId: string | null): Promise<void>;
  moveBookmark(id: string, direction: -1 | 1): Promise<void>;
  renameBookmark(id: string, title: string): Promise<void>;
  removeBookmark(id: string): Promise<void>;
  bookmarkFolders(): Promise<BookmarkFolder[]>;
  createBookmarkFolder(name: string, parentId: string | null): Promise<BookmarkFolder>;
  renameBookmarkFolder(id: string, name: string): Promise<void>;
  /** Takes a folder away with its contents, or moves them up a level. */
  deleteBookmarkFolder(id: string, keepContents: boolean): Promise<BookmarkUndo>;
  /** Moves bookmarks into a folder, before another bookmark there or at the end. */
  moveBookmarks(ids: string[], folderId: string | null, before: string | null): Promise<BookmarkUndo>;
  moveBookmarkFolder(id: string, parentId: string | null, before: string | null): Promise<BookmarkUndo>;
  /** One-off: by name, or newest first. */
  sortBookmarkFolder(folderId: string | null, by: "name" | "added"): Promise<BookmarkUndo>;
  removeBookmarks(ids: string[]): Promise<BookmarkUndo>;
  undoBookmarks(undo: BookmarkUndo): Promise<void>;
  /** Quick Links on Discover's start page, synced like bookmarks. */
  quickLinks(): Promise<QuickLink[]>;
  addQuickLink(title: string, url: string, picture: string): Promise<QuickLink>;
  updateQuickLink(id: string, title: string, url: string, picture: string): Promise<void>;
  removeQuickLink(id: string): Promise<void>;
  /** Moves one to a new place (zero-based). */
  moveQuickLink(id: string, to: number): Promise<void>;
  /** Custom themes, in the order they were made. */
  customThemes(): Promise<CustomTheme[]>;
  /** Saves a theme: a new one when it has no id. */
  saveCustomTheme(theme: CustomTheme): Promise<CustomTheme>;
  removeCustomTheme(id: string): Promise<void>;
  /** Sets the reading goal, on every device; 0 books takes it away. */
  setReadingGoal?(books: number, period: GoalPeriod): Promise<ReadingGoal | null>;
  /** The kept lists (watch list, New in your series and the rest), by name, as their items' JSON. */
  keptLists?(): Promise<[string, string][]>;
  /** Merges this device's latest items into a kept list; synced only when something really changed. */
  /** Syncs run since TBV started and how warm the device is (the heat note, src/lib/heatLog.ts). */
  heatCounters?(): Promise<import("../lib/heatLog").HeatCounters>;
  /** `canWait`: kept up to date by TBV itself, so it goes with the next sync rather than setting one off. */
  setKeptList?(name: string, items: string, canWait?: boolean): Promise<void>;
  /** Sanctum's own Quick Links, apart from Discover's. */
  sanctumLinks(): Promise<SanctumLink[]>;
  addSanctumLink(title: string, target: string, icon: string, picture: string): Promise<SanctumLink>;
  updateSanctumLink(id: string, title: string, target: string, icon: string, picture: string): Promise<void>;
  /** Puts a copy of a picture on the computer on a Sanctum link. */
  setSanctumLinkPictureFile(id: string, path: string): Promise<void>;
  removeSanctumLink(id: string): Promise<void>;
  moveSanctumLink(id: string, to: number): Promise<void>;
  /** For each title, whether a book of that name is in the library. */
  ownedTitles(titles: string[]): Promise<boolean[]>;
  /** Which titles Sanctum's Suggested reading leaves out: owned, or of a series you have a book of. */
  ownedOrOwnedSeries?(titles: string[]): Promise<boolean[]>;
  /** A website's own small icon, as a data address. */
  siteIcon(url: string): Promise<string>;
  /** Shows tab `tab` over `frame` (made at `url` if it's new), with the others hidden. App only. */
  /** Shows a tab, making it at `url` first if it's new; a new `privately` tab keeps nothing. */
  browserShow(tab: string, url: string | null, frame: BrowserFrame, protection?: BrowserProtection, privately?: boolean, background?: boolean): Promise<void>;
  browserPlace(frame: BrowserFrame): Promise<void>;
  browserLayout(panes: import("./types").BrowserPane[], active: string): Promise<void>;
  /** Hides every tab; they keep their pages. */
  browserHide(): Promise<void>;
  /** `referrer`: with "go", the page the address came from (a redirect allowed by hand). */
  browserAct(tab: string, action: "go" | "back" | "forward" | "reload" | "reloadFresh" | "stop" | "close" | "mute" | "unmute", url?: string, referrer?: string): Promise<void>;
  /** Clears every site's cookies, saved logins and data. */
  browserClear(): Promise<void>;
  /** The reader's Define: Apple's dictionary shown over TBV on iPhone, iPad and Mac; the offline dictionary's meanings elsewhere. */
  lookUpWord(text: string, spot: ScreenSpot): Promise<LookedUp>;
  /** The reader's Translate: true when Apple's translation was shown (iOS 17.4 and macOS 14.4 or newer). */
  translateText(text: string, spot: ScreenSpot): Promise<boolean>;
  browserFind(tab: string, text: string, backwards: boolean): Promise<void>;
  browserProtect(protection: BrowserProtection): Promise<void>;
  /** The search engine's name, for the page menu's "Search <engine> for" (Windows). */
  browserSearchName(name: string, ai?: string | null): Promise<void>;
  /** Runs reader mode's article finder in the tab; null when the page has no article. */
  browserRead(tab: string, script: string): Promise<unknown>;
  /** Writes why Nexus's pages are being made again, and what each tab did lately, to TBV's log. */
  browserLogStuck?(reason: string): Promise<void>;
  /** Discover's Picture in picture button: pops out the playing video, even in an embedded player. */
  browserKeepPlaying(on: boolean): Promise<void>;
  /** Keeps Tab out of sites' text boxes, so their suggestions don't take it. */
  browserTabKeys(on: boolean): Promise<void>;
  /** Attune › Discover: tabs remember what's typed in forms (Windows). */
  browserFormMemory(on: boolean): Promise<void>;
  /** Attune › Discover: forgets what was typed in forms. Saved passwords stay. */
  browserClearForms(): Promise<void>;
  browserPip(tab: string): Promise<"popped" | "exited" | "refused" | "none">;
  /** Video reader view: the video on the tab's page (paused there), or null. */
  browserVideo(tab: string): Promise<PageVideo | null>;
  /** What TBV saw a tab's page do lately, for "Copy page report". */
  browserReport(tab: string): Promise<string[]>;
  browserCancelDownload(id: string): Promise<void>;
  /** How far downloads under way have come: bytes so far, and the whole size when the site gave it. */
  browserDownloadProgress?(ids: string[]): Promise<{ id: string; received: number; total: number | null; waiting?: boolean }[]>;
  browserDownloadStatus?(ids: string[]): Promise<{ active: string[]; finished: Extract<BrowserEvent, { kind: "download" | "downloadImport" }>[] }>;
  /** A picture from the web, for an article saved to the library. */
  browserFetchPicture(url: string): Promise<Uint8Array>;
  onBrowserEvent(listener: (event: BrowserEvent) => void): () => void;
  /** Nexus's Downloads, kept in the library database (from 0.217). */
  downloadsList?(): Promise<unknown[]>;
  downloadUpdate?(id: string, change: Record<string, unknown>): Promise<unknown>;
  downloadsRemove?(ids: string[]): Promise<void>;
  downloadsAdopt?(rows: unknown[]): Promise<number>;
  onDownloadsChanged?(listener: () => void): () => void;
  /** Adds a file the browser brought down to the library; resolves to the id the book will have. */
  browserAddDownload(path: string, id: string): Promise<void>;
  /** How large the tab's page is drawn (1 is the site's own size). */
  browserZoom(tab: string, zoom: number): Promise<void>;
  /** iPhone and iPad: the sites shown in their computer version. */
  browserDesktopSites(hosts: string[]): Promise<void>;
  /** Clears one site's cookies and stored data. */
  browserClearSite(site: string): Promise<void>;
  /** The system's Share panel for a page; `anchor` is the button it opens from. */
  browserShare(url: string, title: string, anchor: BrowserFrame | null): Promise<void>;
  /** The system's Share panel for a few words, like a Signet. Only where the system has one (Windows). */
  shareText?(text: string, title: string): Promise<void>;
  /** Opens a link for another app (mail, a phone number). */
  browserOpenApp(url: string): Promise<void>;
  /** The pages behind and ahead of a tab's page, nearest first. */
  browserTravelled(tab: string): Promise<{ back: { title: string; url: string; step?: number }[]; forward: { title: string; url: string; step?: number }[]; known?: boolean }>;
  /** Discover's history as the library keeps it, newest first. */
  browserHistory(): Promise<HistoryEntry[]>;
  putBrowserHistory(entries: HistoryEntry[]): Promise<void>;
  removeBrowserHistory(ids: string[]): Promise<void>;
  /** Clears what's from `since` (milliseconds since 1970) on, or everything. */
  clearBrowserHistory(since: number | null, kind?: HistoryEntry["kind"]): Promise<void>;
  /** Lets go of what's older than `before` on this device only. */
  trimBrowserHistory(before: number): Promise<void>;
  /** The tabs open in Discover here (never private ones), for the other devices. */
  setBrowserOpenTabs(tabs: OpenTab[]): Promise<void>;
  /** The tabs open in Discover on the other devices. */
  browserOtherTabs(): Promise<DeviceTabs[]>;
  browserSessions(): Promise<BrowserSession[]>;
  putBrowserSession(session: BrowserSession): Promise<void>;
  /** Keeps an open session's tabs as they change; false once it's been deleted. */
  updateLiveSession?(session: BrowserSession): Promise<boolean>;
  removeBrowserSession(id: string): Promise<void>;
  /** Moves a download to the Downloads folder; resolves to where it went. */
  browserKeepDownload(path: string, folder: string | null): Promise<string>;
  browserDownloadKind(path: string): Promise<"ebook" | "audio" | "document" | "other">;
  browserTemporaryDownloads(active: string[], remove: boolean): Promise<{ files: number; bytes: number; removed: string[]; failed: number }>;
  browserDiscardDownload(path: string): Promise<void>;
  /** Books being written, most recently changed first. */
  writingProjects(): Promise<WritingProject[]>;
  writingProject(id: string): Promise<WritingProjectView>;
  createWritingProject(title: string, author: string | null): Promise<WritingProjectView>;
  updateWritingDetails(id: string, details: WritingDetails): Promise<WritingProject>;
  setWritingExport(id: string, exportSettings: string): Promise<void>;
  /** A picture from the computer as the cover, or none (desktop only for a new picture). */
  setWritingCover(id: string, path: string | null): Promise<WritingProject>;
  deleteWritingProject(id: string): Promise<void>;
  addWritingChapter(projectId: string, title: string, after: string | null): Promise<WritingChapter>;
  saveWritingChapter(id: string, title: string, body: string): Promise<WritingChapter>;
  orderWritingChapters(projectId: string, order: string[]): Promise<WritingChapter[]>;
  deleteWritingChapter(id: string): Promise<void>;
  /** Brings a deleted page or section back where it was (Scribe's Undo). */
  restoreWritingChapter(id: string): Promise<void>;
  /** Makes a section front matter, back matter, or a chapter. */
  setWritingChapterRole(id: string, role: WritingChapter["role"]): Promise<WritingChapter>;
  /** A cover made in TBV (the cover maker), as a PNG or JPEG. Desktop only. */
  setWritingCoverPicture(id: string, bytes: Uint8Array, extension: "png" | "jpg"): Promise<WritingProject>;
  /** The cover picture's bytes, for the EPUB; empty when there's none. */
  writingCover(id: string): Promise<Uint8Array>;
  /** A cover picture for a book being written; null when none was picked. */
  pickWritingCover(): Promise<string | null>;
  /** Where to save an EPUB; null when cancelled (or on the phone, which downloads instead). */
  pickEpubSavePath(fileName: string): Promise<string | null>;
  /** Saves a finished EPUB at `path` (desktop), downloads it (phone), and/or adds it to the library. */
  saveWritingEpub(bytes: Uint8Array, fileName: string, path: string | null, addToLibrary: boolean): Promise<void>;
  /** Where to save a PDF, Word file or text file made from a book; null when cancelled. */
  pickExportPath(fileName: string, format: "pdf" | "docx" | "txt" | "tbv" | "html"): Promise<string | null>;
  /** Saves a file made from a book at `path` (desktop), or downloads it (web). */
  saveExportFile(bytes: Uint8Array, fileName: string, path: string | null): Promise<void>;
  /**
   * Lays a book's print HTML (src/writing/printBook.ts) out as pages and makes
   * a PDF: saved at `path` on Windows, through the print dialog elsewhere.
   * Answers with the number of pages.
   */
  printBook(html: string, path: string | null): Promise<number>;
  /**
   * Looks for the book's passages, word for word, in the library's books on
   * this device (twelve words or more). Answers with the books sharing any.
   */
  copyCheck(sections: { title: string; text: string }[], leaveOutTitle: string): Promise<CopyMatch[]>;
  /** Stops a copy check part-way; what was found so far comes back. */
  copyCheckStop(): Promise<void>;
  /** How far a copy check has got. */
  onCopyCheckProgress(listener: (progress: { done: number; total: number }) => void): () => void;
  /** Keeps the book as it stands (made into an EPUB) as its next draft. */
  saveWritingDraft(projectId: string, bytes: Uint8Array): Promise<WritingDraft>;
  /** A book's drafts, oldest first. */
  writingDrafts(projectId: string): Promise<WritingDraft[]>;
  deleteWritingDraft(id: string): Promise<void>;
  restoreWritingDraft(projectId: string, draftId: string, revision: string, sections: { section: NewWritingSection; partIndex?: number }[]): Promise<void>;
  setWritingCoverPage(id: string, page: WritingProject["coverPage"]): Promise<WritingProject>;
  /** Puts a section into a part of an anthology, or back into the book's own (null). */
  setWritingChapterPart(id: string, part: string | null): Promise<WritingChapter>;
  /** Adds a section with its kind, place and words in one go. */
  addWritingSection(projectId: string, section: NewWritingSection): Promise<WritingChapter>;
  /** Changes what kind of page a section is, or how it's set out (JSON). */
  setWritingChapterPage(id: string, page: string): Promise<WritingChapter>;
  /** Signs the record of the person confirming they may import and publish a manuscript into this book. */
  recordWritingImport(projectId: string, acknowledgment: ImportAcknowledgment): Promise<ProvenanceRecord>;
  /** Keeps an import's original file on this device. */
  keepWritingSource(projectId: string, fileName: string, bytes: Uint8Array): Promise<WritingSource>;
  /** Keeps a sound for a poem; the page names the file it returns. */
  keepWritingSound(fileName: string, bytes: Uint8Array): Promise<WritingSound>;
  /** A poem's sound, or null when this device hasn't got it (yet). */
  writingSound(file: string): Promise<Uint8Array | null>;
  /** Where a book came from: its signed records, checked, its kept original, this device's history. */
  writingProvenance(projectId: string): Promise<WritingProvenance>;
  /** Deletes a kept original; its fingerprint stays in the signed record. */
  deleteWritingSource(projectId: string, sha256: string): Promise<void>;
  /** A copy of a book with its own identity, and a record pointing back at the original. */
  duplicateWritingProject(id: string): Promise<WritingProjectView>;
  /** Books finished, dropped or rated, most recently finished first. */
  readingHistory(): Promise<ReadingHistoryEntry[]>;
  /** Takes a book off Reading history for good. */
  forgetReading(bookId: string): Promise<void>;
  /** Books marked Finished with no finished date (Attunement › Management). */
  undatedFinished(): Promise<UndatedFinished[]>;
  /** Takes the Finished mark off these books; returns how many changed. */
  unmarkUndatedFinished(bookIds: string[]): Promise<number>;
  /** Rates a book from the reading history: the book itself while it's in the library, else its entry. */
  rateInHistory(bookId: string, stars: number | null): Promise<void>;
  /** Marks a book from Suggested reading read or dropped, and rates it, in Reading history. Neither takes it off. */
  markSuggestion(key: string, title: string, authors: string[], status: "read" | "dropped" | null, stars: number | null): Promise<void>;
}

export const isApp = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

/** Starts the id of an audiobook played straight from an Audiobookshelf server (it isn't in the library). */
export const SERVER_BOOK = "abs~";
export const isServerBook = (bookId: string) => bookId.startsWith(SERVER_BOOK);
/** The player's id for an audiobook on a saved Audiobookshelf catalogue. */
export const serverBookId = (catalogId: string, itemId: string) => `${SERVER_BOOK}${catalogId}~${itemId}`;
/** The pages TBV on the computer serves to a phone at home (Attune › Sync › Stream to your phone at home). */
export const isHome = !isApp && typeof document !== "undefined" && !!document.querySelector('meta[name="tbv-home"]');
/** The iPhone app: the full app, laid out for a phone. iPads say they're Macs. */
export const isIOS =
  isApp &&
  typeof navigator !== "undefined" &&
  (/iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1));
/** An iPhone (not an iPad): Scribe shows only Reading notes there for now (embre, 19 November). */
export const isIPhone = isIOS && typeof navigator !== "undefined" && /iPhone|iPod/.test(navigator.userAgent);
/** The Android test version: the phone layout, without iCloud, the browser or saving files to the phone. */
export const isAndroid = isApp && typeof navigator !== "undefined" && /Android/.test(navigator.userAgent);
/** The Mac app: the computer's layout, with the Mac's own window buttons. */
export const isMac = isApp && !isIOS && !isAndroid && typeof navigator !== "undefined" && /Macintosh/.test(navigator.userAgent);
/** The web version, for phones: built with `npm run build:web`, syncing through Supabase. */
/** The Windows app, where a PDF can be saved straight to a file. */
export const isWindows = isApp && !isIOS && !isAndroid && typeof navigator !== "undefined" && /Windows/.test(navigator.userAgent);
export const isWeb = !isApp && import.meta.env.VITE_TBV_WEB === "1";

const NOT_ON_ANDROID = "Saving to a file on the phone isn't in the Android test version yet.";

/** Files chosen in the web view's own picker (empty if cancelled). */
function pickInPage(multiple: boolean): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = multiple;
    input.style.display = "none";
    const done = (files: File[]) => {
      input.remove();
      resolve(files);
    };
    input.addEventListener("change", () => done(Array.from(input.files ?? [])), { once: true });
    input.addEventListener("cancel", () => done([]), { once: true });
    document.body.appendChild(input);
    input.click();
  });
}

const BOOK_EXTENSIONS = ["epub", "pdf", "mobi", "azw", "azw3", "fb2", "fbz", "cbz", "cbr", "txt", "docx", "doc"];
/** Archives of books, opened on import (embre, 30 November). */
export const ARCHIVE_EXTENSIONS = ["zip", "rar", "7z"];

// At home on the phone there's no app window to hear events from.
const tauriEvents = () => (isHome ? Promise.resolve(homeEvents) : import("@tauri-apps/api/event")) as Promise<typeof import("@tauri-apps/api/event")>;

/** Listens for an event from the app, until the returned function is called. */
function listenFor<T>(name: string, listener: (payload: T) => void): () => void {
  let stop: (() => void) | null = null;
  let stopped = false;
  void tauriEvents().then(async ({ listen }) => {
    const unlisten = await listen<T>(name, (e) => listener(e.payload));
    if (stopped) unlisten();
    else stop = unlisten;
  });
  return () => {
    stopped = true;
    stop?.();
  };
}

/** Listens for one of the app's events until the returned function is called. */
function onEvent<T>(name: string, listener: (payload: T) => void): () => void {
  let stop: (() => void) | null = null;
  let stopped = false;
  void tauriEvents().then(async ({ listen }) => {
    const unlisten = await listen<T>(name, (e) => listener(e.payload));
    if (stopped) unlisten();
    else stop = unlisten;
  });
  return () => {
    stopped = true;
    stop?.();
  };
}

function appApi(): Api {
  // Loaded lazily so the browser preview never touches Tauri internals.
  // Every request is timed for the error log (timingLog.ts): slow or stuck ones are noted.
  const core = (isHome ? Promise.resolve(homeCore) : import("@tauri-apps/api/core")).then((m) => ({ ...m, invoke: timedInvoke(m.invoke) })) as Promise<typeof import("@tauri-apps/api/core")>;
  const dialog = import("@tauri-apps/plugin-dialog");
  // The Mac App Store's sandbox lets TBV into a folder the person chose only
  // until it quits, unless TBV keeps a bookmark to it.
  const keepAccess = async (paths: string[]) => {
    if (isMac) await Promise.all(paths.map((path) => core.then((c) => c.invoke("keep_folder_access", { path })).catch(() => undefined)));
    return paths;
  };
  let convert: ((path: string) => string) | null = null;
  void core.then((c) => (convert = c.convertFileSrc));

  const asList = (picked: string | string[] | null) =>
    picked === null ? [] : Array.isArray(picked) ? picked : [picked];
  // On iPhone the dialog answers with addresses the core can't open, and
  // iCloud files may not be on the phone yet, so TBV's own picker copies
  // them in first.
  // `keep` is for a file read again later (a key file), not just imported.
  // On Android the dialog answers with addresses the core can't open
  // either, so the page's own picker hands the files over and TBV keeps them.
  const pickOnAndroid = async (multiple: boolean, keep: boolean) => {
    const files = await pickInPage(multiple);
    const paths: string[] = [];
    for (const file of files)
      paths.push(
        await (await core).invoke<string>("keep_picked_file", new Uint8Array(await file.arrayBuffer()), {
          headers: { "file-name": encodeURIComponent(file.name), keep: keep ? "1" : "0" },
        }),
      );
    return paths;
  };
  const openFiles = async ({ keep, ...options }: { multiple: boolean; title: string; filters?: { name: string; extensions: string[] }[]; keep?: boolean }) =>
    isIOS
      ? (await (await core).invoke<string[]>("ios_pick_files", { keep: !!keep })).slice(0, options.multiple ? undefined : 1)
      : isAndroid
        ? pickOnAndroid(options.multiple, !!keep)
        : asList(await (await dialog).open(options));
  // Android's test version can't save to a file or open a folder on the phone yet.
  const savePicker = async (options: Parameters<typeof import("@tauri-apps/plugin-dialog").save>[0]) => {
    if (isAndroid) throw new Error(NOT_ON_ANDROID);
    return (await dialog).save(options);
  };
  const folderPicker = async (options: Parameters<typeof import("@tauri-apps/plugin-dialog").open>[0]) => {
    if (isAndroid) throw new Error("Choosing a folder isn't in the Android test version yet.");
    return (await dialog).open(options);
  };
  const today = () => new Date().toISOString().slice(0, 10);
  const saveTo = async (command: string, title: string, defaultPath: string, name: string, extensions: string[]) => {
    const path = await savePicker({ title, defaultPath, filters: [{ name, extensions }] });
    if (!path) return false;
    await (await core).invoke(command, { path });
    return true;
  };

  return {
    kind: "app",
    getHome: async () => (await core).invoke<HomeViewModel>("get_home"),
    queueImports: async (paths, series, collection, own) =>
      (await core).invoke<number>("queue_imports", { paths, series: series?.trim() || null, collection: collection?.trim() || null, own: own ?? null }),
    findAlike: async (kind, options) => (await core).invoke<AlikeGroup[]>("find_alike", { kind, options: options ?? null }),
    keepOutOfAlike: async (bookIds, keys, out) => (await core).invoke("keep_out_of_alike", { bookIds, keys, out }),
    keptOutOfAlike: async (bookId) => (await core).invoke<boolean>("kept_out_of_alike", { bookId }),
    keptOutBooks: async (kind) => (await core).invoke<BookPreview[]>("kept_out_books", { kind }),
    includeInAlike: async (bookId) => (await core).invoke("include_in_alike", { bookId }),
    ignoreAlike: async (kind, name, author, keys, hours) => (await core).invoke<AlikeIgnored>("ignore_alike", { kind, name, author, keys, hours }),
    alikeIgnored: async (kind) => (await core).invoke<AlikeIgnored[]>("alike_ignored", { kind }),
    unignoreAlike: async (id) => (await core).invoke("unignore_alike", { id }),
    suggestions: async () => (await core).invoke<Suggestion[]>("suggestions"),
    suggestionCount: async () => (await core).invoke<number>("suggestion_count"),
    answerSuggestions: async (ids, answer) => (await core).invoke("answer_suggestions", { ids, answer }),
    lookForSuggestions: async () => (await core).invoke("look_for_suggestions"),
    appleTranslateReady: async () => (await core).invoke<boolean>("apple_translate_ready"),
    appleTranslate: async (texts, from, into) => (await core).invoke<string[]>("apple_translate", { texts, from, into }),
    aiProviders: async () => (await core).invoke<AiProvider[]>("ai_providers"),
    aiSetup: async () => (await core).invoke<AiShown | null>("ai_setup"),
    saveAiSetup: async (setup) => (await core).invoke<AiShown>("save_ai_setup", { setup }),
    forgetAiSetup: async () => (await core).invoke("forget_ai_setup"),
    aiModels: async (setup) => (await core).invoke<string[]>("ai_models", { setup }),
    aiTranslate: async (texts, from, into) => (await core).invoke<string[]>("ai_translate", { texts, from, into }),
    saveTranslation: async (bookId, engine, lang, section, blocks, sections, name) =>
      (await core).invoke("save_translation", { bookId, engine, lang, section, blocks, sections, name }),
    translationSection: async (bookId, engine, lang, section) => (await core).invoke<string[] | null>("translation_section", { bookId, engine, lang, section }),
    translatedSections: async (bookId, engine, lang) => (await core).invoke<number[]>("translated_sections", { bookId, engine, lang }),
    bookTranslations: async (bookId) => (await core).invoke<TranslationState[]>("book_translations", { bookId }),
    seriesListOnline: async (name, author) => (await core).invoke<SeriesEntry[]>("series_list_online", { name, author }),
    importAgain: async (id) => (await core).invoke<boolean>("import_again", { id }),
    allowBlockedOnce: async (bookId) => (await core).invoke("allow_blocked_once", { bookId }),
    importQueue: async () => (await core).invoke<ImportsView>("import_queue"),
    takePdfCovers: async () => (await core).invoke<string[]>("take_pdf_covers"),
    cancelImports: async () => (await core).invoke<void>("cancel_imports"),
    clearFinishedImports: async () => (await core).invoke<void>("clear_finished_imports"),
    syncActivity: async () => (await core).invoke<SyncActivity>("sync_activity"),
    clearSyncChanges: async () => (await core).invoke("clear_sync_changes"),
    retrySyncFile: async (path) => (await core).invoke("retry_sync_file", { path }),
    onSyncActivity: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        let heard = false;
        const unlisten = await listen<SyncActivity>("sync-activity", (e) => {
          heard = true;
          listener(e.payload);
        });
        if (stopped) return unlisten();
        stop = unlisten;
        // The snapshot is asked for only once updates are heard, so none slips between
        // the two, and it's dropped if an update has already arrived.
        const snapshot = await (await core).invoke<SyncActivity>("sync_activity").catch(() => null);
        if (snapshot && !heard && !stopped) listener(snapshot);
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    onBookImported: (listener) => {
      let stop: (() => void) | undefined;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const unlisten = await listen<string>("library-book-imported", (e) => listener(e.payload));
        if (stopped) unlisten();
        else stop = unlisten;
      }).catch(() => undefined);
      return () => { stopped = true; stop?.(); };
    },
    onImports: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const unlisten = await listen<ImportsView>("imports-changed", (e) => listener(e.payload));
        if (stopped) unlisten();
        else stop = unlisten;
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    setBookStatus: async (bookId, status) => {
      if (!isServerBook(bookId)) await (await core).invoke("set_book_status", { bookId, status });
    },
    getLibrary: async (query, foreground = false) => (await core).invoke<LibraryPage>("get_library", { query, foreground }),
    getCollections: async () => (await core).invoke<CollectionPreview[]>("get_collections"),
    setFavorite: async (bookId, favorite) => (await core).invoke("set_favorite", { bookId, favorite }),
    backupBook: isApp ? async () => (await core).invoke<string | null>("backup_book") : undefined,
    setBackupBook: isApp ? async (bookId) => (await core).invoke("set_backup_book", { bookId }) : undefined,
    archiveSeriesPins: async () => (await core).invoke<string[]>("archive_series_pins"),
    setArchiveSeriesPin: async (name, pinned) => (await core).invoke("set_archive_series_pin", { name, pinned }),
    resonanceSeriesPins: async () => (await core).invoke<string[]>("resonance_series_pins"),
    setResonanceSeriesPin: async (name, pinned) => (await core).invoke("set_resonance_series_pin", { name, pinned }),
    favouriteSeries: async () => (await core).invoke<string[]>("favourite_series"),
    setSeriesFavourite: async (name, favourite) => (await core).invoke("set_series_favourite", { name, favourite }),
    topFavourites: async () => (await core).invoke<TopFavourite[]>("top_favourites"),
    setTopFavourite: async (key, label, top) => (await core).invoke("set_top_favourite", { key, label, top }),
    setAudioType: async (bookId, kind) => (await core).invoke("set_audio_type", { bookId, kind }),
    setPinned: async (bookId, pinned) => (await core).invoke("set_pinned", { bookId, pinned }),
    setWantToRead: async (bookId, want, replace) => (await core).invoke("set_want_to_read", { bookId, want, replace }),
    setPhoneWanted: async (bookIds, wanted) => (await core).invoke("set_phone_wanted", { bookIds, wanted }),
    setRating: async (bookId, rating) => (await core).invoke("set_rating", { bookId, rating }),
    importGoodreads: async () => {
      const [path] = await openFiles({
        multiple: false,
        title: "Import your Goodreads export",
        filters: [{ name: "Goodreads export", extensions: ["csv"] }],
      });
      return path ? (await core).invoke<GoodreadsImport>("import_goodreads", { path }) : null;
    },
    importKindle: async (path) => (await core).invoke<KindleImport>("import_kindle", { path }),
    kindleReview: async () => (await core).invoke<KindleReview>("kindle_review"),
    applyKindle: async (confirmed, markRead) => (await core).invoke<KindleApplied>("apply_kindle", { confirmed, markRead }),
    kindleSummary: async () => (await core).invoke<KindleSummary>("kindle_summary"),
    matchKindleManually: async (asin, bookIds, markRead) => (await core).invoke<KindleApplied>("match_kindle_manually", { asin, bookIds, markRead }),
    kindleMissing: async (removed) => (await core).invoke<KindlePurchase[]>("kindle_missing", { removed }),
    setKindleRemoved: async (asins, removed) => (await core).invoke("set_kindle_removed", { asins, removed }),
    exportGoodreads: async () => {
      const path = await savePicker({
        title: "Export for Goodreads",
        defaultPath: `TBV for Goodreads ${today()}.csv`,
        filters: [{ name: "Goodreads file", extensions: ["csv"] }],
      });
      return path ? (await core).invoke<number>("export_goodreads", { path }) : null;
    },
    hardcoverStatus: async () => (await core).invoke<HardcoverStatus>("hardcover_status"),
    hardcoverSignIn: async () => (await core).invoke<HardcoverStatus>("hardcover_sign_in"),
    hardcoverSignOut: async () => (await core).invoke<HardcoverStatus>("hardcover_sign_out"),
    koboStatus: async () => (await core).invoke<KoboView>("kobo_status"),
    koboBeginSignIn: async () => (await core).invoke<KoboActivation>("kobo_begin_sign_in"),
    koboOpenActivate: async () => (await core).invoke("kobo_open_activate"),
    koboFinishSignIn: async () => (await core).invoke<KoboView>("kobo_finish_sign_in"),
    koboCancelSignIn: async () => (await core).invoke("kobo_cancel_sign_in"),
    koboSignOut: async () => (await core).invoke<KoboView>("kobo_sign_out"),
    koboCheckNow: async () => (await core).invoke("kobo_check_now"),
    koboStop: async () => (await core).invoke("kobo_stop"),
    koboLockedBooks: async () => (await core).invoke<KoboLockedBook[]>("kobo_locked_books"),
    onKoboChanged: (listener) => onEvent<KoboView>("kobo-changed", listener),
    adobeLockedBooks: async () => (await core).invoke<BookPreview[]>("adobe_locked_books"),
    onLockedBooksChanged: (listener) => onEvent<null>("locked-books-changed", () => listener()),
    canvaStatus: async () => (await core).invoke<CanvaStatus>("canva_status"),
    canvaSignIn: async () => (await core).invoke<CanvaStatus>("canva_sign_in"),
    canvaSignOut: async () => (await core).invoke<CanvaStatus>("canva_sign_out"),
    canvaNewDesign: async (title, width, height) => (await core).invoke<CanvaDesign>("canva_new_design", { title, width: Math.round(width), height: Math.round(height) }),
    canvaDesign: async (id) => (await core).invoke<CanvaDesign | null>("canva_design", { id }),
    canvaImport: async (title, mime, bytes) =>
      (await core).invoke<CanvaDesign>("canva_import", bytes, { headers: { title: encodeURIComponent(title), mime: encodeURIComponent(mime) } }),
    canvaImportFile: async (path, title) => (await core).invoke<CanvaDesign>("canva_import_file", { path, title }),
    canvaExport: async (id, format) => new Uint8Array(await (await core).invoke<ArrayBuffer>("canva_export", { id, format })),
    canvaOpen: async (url) => (await core).invoke("canva_open", { url }),
    hardcoverSetSending: async (on) => (await core).invoke<HardcoverStatus>("hardcover_set_sending", { on }),
    hardcoverSendAll: async () => (await core).invoke<HardcoverSendAll>("hardcover_send_all"),
    onHardcoverNotice: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const unlisten = await listen<{ message: string }>("hardcover-notice", (e) => listener(e.payload.message));
        if (stopped) unlisten();
        else stop = unlisten;
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    onSharedBooks: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const unlisten = await listen<{ message: string }>("shared-books", (e) => listener(e.payload.message));
        if (stopped) unlisten();
        else stop = unlisten;
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    bookText: async (bookId) => (await core).invoke<string>("book_text", { bookId }),
    fillCover: async (bookId, picture) => (await core).invoke<boolean>("fill_cover", picture, { headers: { "book-id": bookId } }),
    fetchCover: async (bookId, url) => (await core).invoke<boolean>("fetch_cover", { bookId, url }),
    pagePicture: async (url, page) => new Uint8Array(await (await core).invoke<ArrayBuffer>("page_picture", { url, page })),
    // A book played straight from an Audiobookshelf server isn't in the library: the server keeps its place.
    audiobook: async (bookId) => (await core).invoke<Audiobook>(isServerBook(bookId) ? "server_audiobook" : "audiobook", { bookId }),
    saveListening: async (bookId, positionMs, chapter) =>
      isServerBook(bookId)
        ? (await core).invoke("server_listening", { bookId, positionMs: Math.max(0, Math.round(positionMs)) })
        : (await core).invoke("save_listening", { bookId, positionMs: Math.max(0, Math.round(positionMs)), chapter }),
    addTime: async (day, kind, seconds) => (await core).invoke("add_time", { day, kind, seconds: Math.round(seconds) }),
    timeSpent: async () => (await core).invoke<TimeSpent[]>("time_spent"),
    linkEbook: async (audiobookId, ebookId) => (await core).invoke("link_ebook", { audiobookId, ebookId }),
    audiobookForEbook: async (ebookId) => (await core).invoke<string | null>("audiobook_for_ebook", { ebookId }),
    readAlongTiming: async (ebookId, audiobookId) => (await core).invoke<string | null>("read_along_timing", { ebookId, audiobookId }),
    saveReadAlongTiming: async (ebookId, audiobookId, timing) => (await core).invoke("save_read_along_timing", { ebookId, audiobookId, timing }),
    readAlongPieces: async (ebookId, audiobookId) => (await core).invoke<[number, string][]>("read_along_pieces", { ebookId, audiobookId }),
    saveReadAlongPiece: async (ebookId, audiobookId, piece, anchors) => (await core).invoke("save_read_along_piece", { ebookId, audiobookId, piece, anchors }),
    clearReadAlongPieces: async (ebookId, audiobookId) => (await core).invoke("clear_read_along_pieces", { ebookId, audiobookId }),
    readAlongPairs: async () => (await core).invoke<ReadAlongPair[]>("read_along_pairs"),
    setReadAlongQueued: async (ebookId, audiobookId, queued) => (await core).invoke("set_read_along_queued", { ebookId, audiobookId, queued }),
    orderReadAlongQueue: async (order) => (await core).invoke("order_read_along_queue", { order }),
    onLiningUp: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        let heard = false;
        const unlisten = await listen<LiningUp | null>("lining-up", (e) => {
          heard = true;
          listener(e.payload);
        });
        if (stopped) return unlisten();
        stop = unlisten;
        const now = await (await core).invoke<LiningUp | null>("lining_up_status").catch(() => null);
        if (!heard && !stopped) listener(now);
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    onLinedUp: (listener) => listenFor<[string, string]>("lined-up", ([e, a]) => listener(e, a)),
    onBookWordsWanted: (listener) => listenFor<string>("lining-up-needs-words", listener),
    saveBookWords: async (ebookId, words) => (await core).invoke("save_book_words", { ebookId, words }),
    pauseLiningUp: async (paused, hours) => (await core).invoke("lining_up_pause", { paused, hours }),
    liningUpPaused: async () => (await core).invoke<{ paused: boolean; until: number | null }>("lining_up_paused"),
    pauseLiningUpAfter: async (on) => (await core).invoke("lining_up_pause_after", { on }),
    onLiningUpPaused: (listener) => listenFor<boolean>("lining-up-paused", listener),
    wakeLiningUp: async () => (await core).invoke("lining_up_wake"),
    speechModels: async () => (await core).invoke<[string, number][]>("speech_models"),
    removeSpeechModels: async () => (await core).invoke("remove_speech_models"),
    // Windows and Android reach custom schemes through http://<scheme>.localhost.
    prepareStream: async (bookId) => {
      await (await core).invoke("prepare_stream", { bookId });
      return null;
    },
    homeStatus: async () => (await core).invoke<HomeStatus>("home_status"),
    setHome: async (on) => (await core).invoke<HomeStatus>("set_home", { on }),
    newHomeCode: async () => (await core).invoke<HomeStatus>("new_home_code"),
    forgetHomePhones: async () => (await core).invoke<HomeStatus>("forget_home_phones"),
    onHomeChanged: (listener) => onEvent<null>("home-changed", () => listener()),
    audioUrl: (bookId, part) =>
      isHome
        ? homeAudioUrl(bookId, part)
        : `${/windows|android/i.test(navigator.userAgent) ? "http://tbvaudio.localhost" : "tbvaudio://localhost"}/${encodeURIComponent(bookId)}/${part}`,
    getProfile: async () => (await core).invoke<Profile>("get_profile"),
    chooseAvatar: async (from) => {
      if (from === "photos" && isIOS) {
        const photo = await (await core).invoke<string | null>("ios_pick_photo");
        return photo ? (await core).invoke<Profile>("set_avatar", { path: photo }) : null;
      }
      const [path] = await openFiles({
        multiple: false,
        title: "Choose a profile picture",
        filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      });
      return path ? (await core).invoke<Profile>("set_avatar", { path }) : null;
    },
    clearAvatar: async () => (await core).invoke<Profile>("clear_avatar"),
    setAccountName: async (name) => (await core).invoke<Profile>("set_account_name", { name }),
    setDeviceName: async (name) => (await core).invoke<Profile>("set_device_name", { name }),
    friends: async () => (await core).invoke<Friend[]>("friends"),
    saveFriend: async (code, name) => (await core).invoke<Friend[]>("save_friend", { code, name }),
    removeFriend: async (code) => (await core).invoke<Friend[]>("remove_friend", { code }),
    pickBooks: async () =>
      openFiles({
        multiple: true,
        title: "Import books",
        // A list of books bought on Kindle (.json) can be chosen here too,
        // under All files: it's read as a list, not imported as a book.
        filters: isIOS || isAndroid ? [{ name: "Books", extensions: [...BOOK_EXTENSIONS, ...ARCHIVE_EXTENSIONS, "json"] }] : [{ name: "Books", extensions: [...BOOK_EXTENSIONS, ...ARCHIVE_EXTENSIONS] }, { name: "All files", extensions: ["*"] }],
      }),
    pickFolder: async () =>
      isIOS
        ? asList(await (await core).invoke<string | null>("ios_pick_folder"))
        : keepAccess(asList(await folderPicker({ directory: true, multiple: false, title: "Import a folder of books" }))),
    coverUrl: (path) => (convert ? convert(path) : ""),
    openBook: async (bookId) => (await core).invoke<ReaderBook>("open_book", { bookId }),
    readerBook: async (bookId) => (await core).invoke<ReaderBook>("reader_book", { bookId }),
    checkBookFile: async (bookId) => (await core).invoke<string>("check_book_file", { bookId }),
    bookFilePlaces: async (bookId) =>
      (await core).invoke<{ here: string | null; cloud: string | null; service: string | null }>("book_file_places", { bookId }),
    readBookFile: async (bookId, offlineOnly) => {
      // Raw bytes normally arrive as an ArrayBuffer, but if Tauri has to fall
      // back to its slower message channel they come as a list of numbers.
      const bytes = await (await core).invoke<ArrayBuffer | number[]>("read_book_file", { bookId, offlineOnly });
      return new Blob([Array.isArray(bytes) ? new Uint8Array(bytes) : bytes]);
    },
    savePosition: async (bookId, locator) => (await core).invoke("save_position", { bookId, locator }),
    getAnnotations: async (bookId) => (await core).invoke<Annotation[]>("get_annotations", { bookId }),
    saveAnnotation: async (annotation) => (await core).invoke<Annotation>("save_annotation", { annotation }),
    deleteAnnotation: async (id) => (await core).invoke("delete_annotation", { id }),
    getSetting: async (key) => (await core).invoke<string | null>("get_setting", { key }),
    setSetting: async (key, value) => (await core).invoke("set_setting", { key, value }),
    quit: async () => (await core).invoke("quit_app"),
    getCollectionsOverview: async () => (await core).invoke<CollectionsOverview>("get_collections_overview"),
    noteDownloads: async () => (await core).invoke<boolean>("note_downloads"),
    getCollection: async (collection) => (await core).invoke<CollectionDetail>("get_collection", { collection }),
    createCollection: async (input) => (await core).invoke<CollectionSummary>("create_collection", { input }),
    countRuleMatches: async (rules) => (await core).invoke<number>("count_rule_matches", { rules }),
    updateCollection: async (id, input) => (await core).invoke<CollectionSummary>("update_collection", { id, input }),
    deleteCollection: async (id) => (await core).invoke("delete_collection", { id }),
    setCollectionPicture: async (id, picture) =>
      (await core).invoke<CollectionSummary>("set_collection_picture", { id, picture }),
    pickCollectionPicture: async () => {
      const [path] = await openFiles({
        multiple: false,
        title: "Choose a picture for this collection",
        filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      });
      return path ?? null;
    },
    setCollectionPictureFile: async (id, path) => (await core).invoke<CollectionSummary>("set_collection_picture_file", { id, path }),
    addToCollection: async (id, bookIds) => (await core).invoke("add_to_collection", { id, bookIds }),
    mergeCollections: async (keep, other) => (await core).invoke<CollectionSummary>("merge_collections", { keep, other }),
    removeFromCollection: async (id, bookId) => (await core).invoke("remove_from_collection", { id, bookId }),
    moveCollection: async (id, toIndex) => (await core).invoke("move_collection", { id, toIndex }),
    moveInCollection: async (id, bookId, toIndex) => (await core).invoke("move_in_collection", { id, bookId, toIndex }),
    collectionsForBook: async (bookId) => (await core).invoke<string[]>("collections_for_book", { bookId }),
    getNotes: async (query) => (await core).invoke<NotesPage>("get_notes", { query }),
    saveBookNote: async (bookId, id, text) => (await core).invoke<NoteItem>("save_book_note", { bookId, id, text }),
    savePersonalNote: async (id, title, body, tags) => (await core).invoke<NoteItem>("save_personal_note", { id, title, body, tags }),
    setAnnotationNote: async (id, note) => (await core).invoke<NoteItem>("set_annotation_note", { id, note }),
    deleteNote: async (id, kind) => (await core).invoke("delete_note", { id, kind }),
    setNotePinned: async (id, pinned) => (await core).invoke("set_note_pinned", { id, pinned }),
    setNoteTags: async (id, tags) => (await core).invoke<string[]>("set_note_tags", { id, tags }),
    setNoteProject: async (id, projectId) => (await core).invoke<NoteItem>("set_note_project", { id, projectId }),
    libraryInfo: async () => (await core).invoke<LibraryInfo>("library_info"),
    exportLibrary: () => saveTo("export_library", "Export library data", `TBV library ${today()}.json`, "JSON", ["json"]),
    exportNotesMarkdown: () => saveTo("export_notes_markdown", "Export notes", `TBV notes ${today()}.md`, "Markdown", ["md"]),
    exportNotesArchive: async (format) => {
      const path = await savePicker({ title: "Export notes", defaultPath: `TBV notes ${today()}.zip`, filters: [{ name: "Archive", extensions: ["zip"] }] });
      if (!path) return false;
      await (await core).invoke("export_notes_archive", { path, format });
      return true;
    },
    createBackup: () => saveTo("create_backup", "Create a backup", `TBV backup ${today()}.tbvbackup`, "TBV backup", ["tbvbackup"]),
    restoreBackup: async () => {
      const [path] = await openFiles({
        multiple: false,
        title: "Restore from a backup",
        filters: [{ name: "TBV backup", extensions: ["tbvbackup", "db", "sqlite"] }],
      });
      if (!path) return false;
      await (await core).invoke("restore_backup", { path });
      return true;
    },
    coverAccent: async (bookId) => (await core).invoke<string | null>("cover_accent", { bookId }),
    showFolder: async (path) => (await core).invoke("show_folder", { path }),
    syncOverview: async () => (await core).invoke<SyncOverview>("sync_overview"),
    syncNow: async () => (await core).invoke("sync_now"),
    syncSoon: async (why) => (await core).invoke("sync_soon", { why: why ?? null }),
    syncSignIn: async (email, password, create) => (await core).invoke<boolean>("sync_sign_in", { email, password, create }),
    syncSignOut: async () => (await core).invoke("sync_sign_out"),
    setSupabaseProject: async (project) => (await core).invoke("set_supabase_project", { project }),
    setSyncProvider: async (provider) => (await core).invoke<boolean>("set_sync_provider", { provider }),
    wouldRestartSync: async (provider) => (await core).invoke<boolean>("would_restart_sync", { provider }),
    setAlsoSync: async (provider) => (await core).invoke<boolean>("set_also_sync", { provider }),
    chooseFolder: async (title, start) => {
      // On iPhone a folder is chosen in Files, and TBV keeps permission to open it.
      if (isIOS) return (await core).invoke<string | null>("ios_pick_folder");
      const picked = await folderPicker({ directory: true, multiple: false, title, defaultPath: start ?? undefined });
      if (typeof picked !== "string") return null;
      await keepAccess([picked]);
      return picked;
    },
    suggestSyncFolder: async (service) => (await core).invoke<string | null>("suggest_sync_folder", { service }),
    welcomedBack: async () => (await core).invoke<boolean>("welcomed_back"),
    cloudSignIn: async (service) => (await core).invoke<ProviderChoice>("cloud_sign_in", { service }),
    cloudServices: async () => (await core).invoke<CloudService[]>("cloud_services"),
    checkForUpdate: async () => (await core).invoke<UpdateInfo>("update_check"),
    installUpdate: async (retry) => (await core).invoke("update_install", { retry: retry ?? false }),
    onUpdateProgress: (listener) => onEvent<UpdateProgress>("update-progress", listener),
    licenseStatus: async () => (await core).invoke<LicenseView>("license_status"),
    buyLicense: async (plan) => (await core).invoke<LicenseView>("license_buy", { plan }),
    restoreLicense: async () => (await core).invoke<LicenseView>("license_restore"),
    unlockLicense: async (code) => (await core).invoke<LicenseView | null>("license_unlock", { code }),
    activateLicense: async (key) => (await core).invoke<LicenseView | null>("license_activate", { key }),
    resolveSyncConflict: async (kind, key, keepCloud) => (await core).invoke("resolve_sync_conflict", { kind, key, keepCloud }),
    downloadBook: async (bookId, temporary) => (await core).invoke("download_book", { bookId, temporary: temporary ?? false }),
    stopDownload: async (name) => (await core).invoke("stop_download", { name }),
    watchAuthorBooks: async (author) => (await core).invoke("watch_author_books", { author }),
    suggestHardcoverBooks: async (author) => (await core).invoke("suggest_hardcover_books", { author }),
    watchFindBook: async (title, author) => (await core).invoke("watch_find_book", { title, author }),
    watchInLibrary: async (books) => (await core).invoke<boolean[]>("watch_in_library", { books }),
    bookLocations: async (bookId) => (await core).invoke<BookLocation[]>("book_locations", { bookId }),
    keepDownload: async (bookId, keep) => (await core).invoke("keep_download", { bookId, keep }),
    coverOnView: async (bookId) => (await core).invoke<string | null>("cover_on_view", { bookId }),
    moveStatus: async () => (await core).invoke<MoveStatus>("move_status"),
    moveSignIn: async (project, email, password, create) =>
      (await core).invoke<boolean>("move_sign_in", { project, email, password, create }),
    moveSignOut: async () => (await core).invoke("move_sign_out"),
    planTidyCloud: async () => (await core).invoke("plan_tidy_cloud"),
    supabaseUsage: async () => (await core).invoke("supabase_usage"),
    deviceSpace: async () => (await core).invoke("device_space"),
    cloudSpace: async () => (await core).invoke("cloud_space"),
    supabaseContents: async () => (await core).invoke("supabase_contents"),
    bookPlaces: async () => (await core).invoke("book_places"),
    removeSupabaseFiles: async (paths, onProgress) => {
      const { listen } = await tauriEvents();
      const stop = await listen<TidyProgress>("tidy-progress", (e) => onProgress(e.payload));
      try {
        return await (await core).invoke<RemoveReport>("remove_supabase_files", { paths });
      } finally {
        stop();
      }
    },
    tidyCloud: async (onProgress) => {
      const { listen } = await tauriEvents();
      const stop = await listen<TidyProgress>("tidy-progress", (e) => onProgress(e.payload));
      try {
        return await (await core).invoke<TidyReport>("tidy_cloud");
      } finally {
        stop();
      }
    },
    startMove: async (mode, scope, to) => (await core).invoke("start_move", { mode, scope, to }),
    retryMove: async () => (await core).invoke("retry_move"),
    cancelMove: async () => (await core).invoke("cancel_move"),
    clearMove: async () => (await core).invoke("clear_move"),
    onMove: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const unlisten = await listen<MoveStatus>("move-changed", (e) => listener(e.payload));
        if (stopped) unlisten();
        else stop = unlisten;
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    allTags: async () => (await core).invoke<TagCount[]>("all_tags"),
    detailSuggestions: async (field) => (await core).invoke<string[]>("detail_suggestions", { field }),
    authorBooks: async (name) => (await core).invoke<AuthorBook[]>("author_books", { name }),
    personBooks: async (bookId, name) => (await core).invoke<PersonBook[]>("person_books", { bookId, name }),
    setBookPerson: async (bookId, name, person, isNew) => (await core).invoke<void>("set_book_person", { bookId, name, person, new: isNew }),
    setPenNames: async (name, pens) => (await core).invoke<AuthorName>("set_pen_names", { name, pens }),
    authorFilter: async (bookId, name) => (await core).invoke<string>("author_filter", { bookId, name }),
    authorName: async (name) => (await core).invoke<AuthorName>("author_name", { name }),
    setAuthorName: async (name, sortAs, sameAs) => (await core).invoke<AuthorName>("set_author_name", { name, sortAs, sameAs }),
    addTag: async (bookIds, tag) => (await core).invoke<string>("add_tag", { bookIds, tag }),
    removeTag: async (bookIds, tag) => (await core).invoke("remove_tag", { bookIds, tag }),
    setBookTags: async (bookId, tags) => (await core).invoke("set_book_tags", { bookId, tags }),
    deleteBook: async (bookId, onlyIfSingleFile) => (await core).invoke("delete_book", { bookId, onlyIfSingleFile }),
    mergeReading: async (keepId, fromId) => (await core).invoke("merge_reading", { keepId, fromId }),
    keepTogether: async (mainId, otherIds) => (await core).invoke("keep_together", { mainId, otherIds }),
    keepApart: async (bookId) => (await core).invoke("keep_apart", { bookId }),
    bookFiles: async (bookId) => (await core).invoke<BookFile[]>("book_files", { bookId }),
    deletedBooks: async () => (await core).invoke<DeletedBook[]>("deleted_books"),
    restoreDeleted: async (bookId) => (await core).invoke("restore_deleted", { bookId }),
    deleteNow: async (bookId) => (await core).invoke("delete_now", { bookId }),
    deleteBinAll: async () => (await core).invoke<number>("delete_bin_all"),
    forgetDeleted: async (bookId) => (await core).invoke("forget_deleted", { bookId }),
    forgetDeletedMany: async (bookIds) => (await core).invoke<number>("forget_deleted_many", { bookIds }),
    setHidden: async (bookIds, hidden) => (await core).invoke<number>("set_hidden", { bookIds, hidden }),
    hiddenCount: async () => (await core).invoke<number>("hidden_count"),
    hiddenLock: async () => (await core).invoke<HiddenLock | null>("hidden_lock"),
    setHiddenLock: async (lock) => (await core).invoke("set_hidden_lock", { lock }),
    deviceUnlockKind: async () => (await core).invoke<DeviceUnlockKind | null>("device_unlock_kind"),
    deviceUnlock: async (reason) => (await core).invoke<boolean>("device_unlock", { reason }),
    seriesHere: async (kind, audioType) => (await core).invoke<{ toGet: string[]; here: string[] }>("series_here", { kind, audioType }),
    saveCopies: async (bookIds) => {
      const picked = isIOS
        ? await (await core).invoke<string | null>("ios_pick_folder")
        : await folderPicker({ directory: true, multiple: false, title: "Save copies to this folder" });
      if (typeof picked !== "string") return null;
      const saved = await (await core).invoke<number>("save_copies", { bookIds, folder: picked });
      return { saved, folder: picked };
    },
    shareBookFiles: isIOS ? async (bookIds) => (await core).invoke<{ shared: number; skipped: [string, string][] }>("share_book_files", { bookIds, anchor: null }) : undefined,
    sendToFriend:
      isIOS || isMac
        ? async (bookIds, to, collection) =>
            (await core).invoke<{ shared: number; skipped: [string, string][] }>("send_to_friend", { bookIds, to, collection: collection?.trim() || null })
        : undefined,
    checkDeliveries: isIOS || isMac ? async () => (await core).invoke<{ count: number; problems: string[] }>("check_deliveries") : undefined,
    swearOath: isIOS || isMac ? async (code, name) => (await core).invoke<Friend[]>("swear_oath", { code, name }) : undefined,
    checkOaths: isIOS || isMac ? async () => (await core).invoke<OathAsked[]>("check_oaths") : undefined,
    scanCode: isIOS ? async () => (await core).invoke<string | null>("ios_scan_code") : undefined,
    answerOath: isIOS || isMac ? async (oath, accept) => (await core).invoke<Friend[]>("answer_oath", { code: oath.code, moniker: oath.moniker, key: oath.key, accept }) : undefined,
    removeDownload: async (bookId) => (await core).invoke("remove_download", { bookId }),
    offloadInactive: async (days, kinds, dryRun) => (await core).invoke("offload_inactive", { days, kinds, dryRun }),
    downloadSizes: async (bookIds) => (await core).invoke<Record<string, number>>("download_sizes", { bookIds }),
    findDuplicates: async () => (await core).invoke<DuplicateGroup[]>("find_duplicates"),
    dismissDuplicates: async (key) => (await core).invoke("dismiss_duplicates", { key }),
    shareBestCover: async (bookIds) => (await core).invoke<number>("share_best_cover", { bookIds }),
    bookDetails: async (bookId) => (await core).invoke<BookDetails>("book_details", { bookId }),
    bookCovers: async (bookId) => (await core).invoke<BookCovers>("book_covers", { bookId }),
    addBookCoverFromDevice: async (bookId, part) => {
      let path: string | null | undefined;
      if (isIOS) path = await (await core).invoke<string | null>("ios_pick_photo");
      else
        [path] = await openFiles({
          multiple: false,
          title: "Choose a picture for a cover",
          filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
        });
      if (!path) return false;
      await (await core).invoke<string>("add_book_cover_file", { bookId, part, path });
      return true;
    },
    addBookCoverPicture: async (bookId, part, label, picture) =>
      (await core).invoke<string>("add_book_cover_picture", picture, { headers: { "book-id": bookId, part, label: encodeURIComponent(label) } }),
    chooseBookCover: async (bookId, coverId) => (await core).invoke("choose_book_cover", { bookId, coverId }),
    renameBookCover: async (coverId, label) => (await core).invoke("rename_book_cover", { coverId, label }),
    removeBookCover: async (bookId, coverId) => (await core).invoke("remove_book_cover", { bookId, coverId }),
    keepCoverFrom: async (toId, fromId, label, part) => (await core).invoke<string>("keep_cover_from", { toId, fromId, label, part: part ?? null }),
    setOmnibusPartDone: async (bookId, part, done) => (await core).invoke("set_omnibus_part_done", { bookId, part, done }),
    setOmnibusPartRating: async (bookId, part, rating) => (await core).invoke("set_omnibus_part_rating", { bookId, part, rating }),
    setOmnibusPartStart: async (bookId, part, start, label) => (await core).invoke("set_omnibus_part_start", { bookId, part, start, label }),
    omnibusContents: async (bookId, contents) => (await core).invoke<OmnibusPart[]>("omnibus_contents", { bookId, contents }),
    omnibusReached: async (bookId, fraction) => (await core).invoke<boolean>("omnibus_reached", { bookId, fraction }),
    fillOmnibusCovers: async (bookId) => (await core).invoke<number>("fill_omnibus_covers", { bookId }),
    editDetails: async (bookIds, changes) => (await core).invoke("edit_details", { bookIds, changes }),
    resetDetails: async (bookId, fetched) => (await core).invoke("reset_details", { bookId, fetched }),
    saveFetched: async (bookId, source, values) => (await core).invoke("save_fetched", { bookId, source, values }),
    listEreaders: async () => (await core).invoke<Ereader[]>("list_ereaders"),
    ejectEreader: async (reader) => (await core).invoke("eject_ereader", { root: reader.root, name: reader.name }),
    setCloseToTray: async (on) => (await core).invoke("set_close_to_tray", { on }),
    setStartWithWindows: async (on) => (await core).invoke("set_start_with_windows", { on }),
    startWithWindows: async () => (await core).invoke<boolean>("start_with_windows"),
    copyToEreader: async (bookId, root) => (await core).invoke<CopiedToEreader>("copy_to_ereader", { bookId, root }),
    kindleEmailSettings: async () => (await core).invoke<KindleEmailView | null>("kindle_email_settings"),
    saveKindleEmail: async (settings) => (await core).invoke<KindleEmailView>("save_kindle_email", { settings }),
    forgetKindleEmail: async () => (await core).invoke("forget_kindle_email"),
    sendToKindle: async (bookId) => (await core).invoke("send_to_kindle", { bookId }),
    sendKindleTest: async () => (await core).invoke("send_kindle_test"),
    listServers: async () => (await core).invoke<ServerView[]>("list_servers"),
    saveServer: async (server) => (await core).invoke<ServerView>("save_server", { server }),
    removeServer: async (id) => (await core).invoke("remove_server", { id }),
    trustServerKey: async (id, fingerprint) => (await core).invoke<ServerView>("trust_server_key", { id, fingerprint }),
    testServer: async (id) => (await core).invoke<string>("test_server", { id }),
    browseServer: async (id, path) => (await core).invoke<ServerListing>("browse_server", { id, path }),
    downloadFromServer: async (id, chosen, anyway) => (await core).invoke("download_from_server", { id, chosen, anyway: anyway ?? false }),
    serverQueue: async () => (await core).invoke<ServerQueueView>("server_queue"),
    serverQueuePage: async (offset, limit) => (await core).invoke<QueuedServerFile[]>("server_queue_page", { offset, limit }),
    retryServerFile: async (id) => (await core).invoke("retry_server_file", { id }),
    removeServerFiles: async (ids) => (await core).invoke("remove_server_file", { ids }),
    cancelServerQueue: async () => (await core).invoke("cancel_server_queue"),
    clearServerFinished: async () => (await core).invoke("clear_server_finished"),
    setServerConnections: async (count) => (await core).invoke("set_server_connections", { count }),
    searchDetailsMore: async (source, title, author) => (await core).invoke<Found[]>("search_details_more", { source, title, author }),
    findSeriesBooks: async (name, author) => (await core).invoke<SeriesReview>("find_series_books", { name, author }),
    seriesReview: async (name) => (await core).invoke<SeriesReview>("series_review", { name }),
    addOnlineBookCover: async (bookId, part, label, url) =>
      (await core).invoke<string>("add_online_book_cover", { bookId, part, label, url }),
    matchImportedSeriesListings: async (bookId, candidates) =>
      (await core).invoke<number[]>("match_imported_series_listings", { bookId, candidates }),
    seriesNewsReview: async (names) => (await core).invoke<(SeriesReview | null)[]>("series_news_review", { names }),
    seriesSuggestions: async () => (await core).invoke<import("./types").SeriesSuggestion[]>("series_suggestions"),
    hideSeriesBook: async (name, key, hidden) => (await core).invoke<SeriesReview>("hide_series_book", { name, key, hidden }),
    removeListedSeriesBook: async (name, key, removed) => (await core).invoke<SeriesReview>("remove_listed_series_book", { name, key, removed }),
    markSeriesBookRead: async (name, key, read) => (await core).invoke<SeriesReview>("mark_series_book_read", { name, key, read }),
    linkSeriesBook: async (name, key, bookId) => (await core).invoke<SeriesReview>("link_series_book", { name, key, bookId }),
    addSeriesBook: async (name, title, position, authors) => (await core).invoke<SeriesReview>("add_series_book", { name, title, position, authors }),
    removeSeriesBook: async (name, key) => (await core).invoke<SeriesReview>("remove_series_book", { name, key }),
    approveSeriesMatches: async (name, approvals) => (await core).invoke<SeriesReview>("approve_series_matches", { name, approvals }),
    placeInSeries: async (name, approvals) => (await core).invoke<void>("place_in_series", { name, approvals }),
    denyInSeries: async (name, bookIds) => (await core).invoke<void>("deny_in_series", { name, bookIds }),
    randomBooks: async (count, exclude) => (await core).invoke<BookPreview[]>("random_books", { count, exclude }),
    seriesListingsOf: async (bookId) => (await core).invoke<BookListing[]>("series_listings_of", { bookId }),
    denySeriesMatches: async (name, bookIds) => (await core).invoke<SeriesReview>("deny_series_matches", { name, bookIds }),
    localSendStatus: async () => (await core).invoke<LocalSendStatus>("localsend_status"),
    setLocalSend: async (on) => (await core).invoke<LocalSendStatus>("set_localsend", { on }),
    answerLocalSend: async (session, accept) => (await core).invoke("answer_localsend", { session, accept }),
    onLocalSendOffer: (listener) => onEvent<LocalSendOffer>("localsend-offer", listener),
    localSendFiles: async () => (await core).invoke<SentFile[]>("localsend_files"),
    clearLocalSendFinished: async () => (await core).invoke("clear_localsend_finished"),
    onLocalSendChanged: (listener) => onEvent<null>("localsend-changed", () => listener()),
    localSendNearby: async () => (await core).invoke<NearbyDevice[]>("localsend_nearby"),
    localSendDeviceAt: async (address) => (await core).invoke<NearbyDevice>("localsend_device_at", { address }),
    sendWithLocalSend: async (device, bookIds, collection) => (await core).invoke<SentWithLocalSend>("localsend_send", { device, bookIds, collection: collection ?? null }),
    stopSendingWithLocalSend: async () => (await core).invoke("localsend_stop_sending"),
    onLocalSendSending: (listener) => onEvent<LocalSendSending>("localsend-sending", listener),
    onServerQueue: (listener) => {
      let stop: (() => void) | null = null;
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const unlisten = await listen("server-queue-changed", () => listener());
        if (stopped) unlisten();
        else stop = unlisten;
      });
      return () => {
        stopped = true;
        stop?.();
      };
    },
    catalogs: async () => (await core).invoke<CatalogView[]>("catalogs"),
    saveCatalog: async (catalog) => (await core).invoke<CatalogView>("save_catalog", { catalog }),
    saveAbsServer: async (server) => (await core).invoke<CatalogView>("save_abs_server", server),
    signOutAbsServer: async (id) => (await core).invoke("sign_out_abs_server", { id }),
    removeCatalog: async (id) => (await core).invoke("remove_catalog", { id }),
    catalogFeed: async (id, url) => (await core).invoke<OpdsFeed>("catalog_feed", { id, url }),
    catalogSearch: async (id, search, words) => (await core).invoke<OpdsFeed>("catalog_search", { id, search, words }),
    downloadFromCatalog: async (id, file, title, key) => (await core).invoke("download_from_catalog", { id, file, title, key: key ?? null }),
    downloadWebBook: async (url, title, sourceUrl, again, tab) => (await core).invoke("download_web_book", { url, title, sourceUrl, again, tab }),
    bookmarks: async () => (await core).invoke<Bookmark[]>("bookmarks"),
    addBookmark: async (title, url, folderId) => (await core).invoke<Bookmark>("add_bookmark", { title, url, folderId: folderId ?? null }),
    editBookmark: async (id, title, url, folderId) => (await core).invoke("edit_bookmark", { id, title, url, folderId }),
    moveBookmark: async (id, direction) => (await core).invoke("move_bookmark", { id, direction }),
    renameBookmark: async (id, title) => (await core).invoke("rename_bookmark", { id, title }),
    removeBookmark: async (id) => (await core).invoke("remove_bookmark", { id }),
    bookmarkFolders: async () => (await core).invoke<BookmarkFolder[]>("bookmark_folders"),
    createBookmarkFolder: async (name, parentId) => (await core).invoke<BookmarkFolder>("create_bookmark_folder", { name, parentId }),
    renameBookmarkFolder: async (id, name) => (await core).invoke("rename_bookmark_folder", { id, name }),
    deleteBookmarkFolder: async (id, keepContents) => (await core).invoke<BookmarkUndo>("delete_bookmark_folder", { id, keepContents }),
    moveBookmarks: async (ids, folderId, before) => (await core).invoke<BookmarkUndo>("move_bookmarks", { ids, folderId, before }),
    moveBookmarkFolder: async (id, parentId, before) => (await core).invoke<BookmarkUndo>("move_bookmark_folder", { id, parentId, before }),
    sortBookmarkFolder: async (folderId, by) => (await core).invoke<BookmarkUndo>("sort_bookmark_folder", { folderId, by }),
    removeBookmarks: async (ids) => (await core).invoke<BookmarkUndo>("remove_bookmarks", { ids }),
    undoBookmarks: async (undo) => (await core).invoke("undo_bookmarks", { undo }),
    quickLinks: async () => (await core).invoke<QuickLink[]>("quick_links"),
    addQuickLink: async (title, url, picture) => (await core).invoke<QuickLink>("add_quick_link", { title, url, picture }),
    updateQuickLink: async (id, title, url, picture) => (await core).invoke("update_quick_link", { id, title, url, picture }),
    removeQuickLink: async (id) => (await core).invoke("remove_quick_link", { id }),
    moveQuickLink: async (id, to) => (await core).invoke("move_quick_link", { id, to }),
    customThemes: async () => (await core).invoke<CustomTheme[]>("custom_themes"),
    saveCustomTheme: async (theme) => (await core).invoke<CustomTheme>("save_custom_theme", { theme }),
    removeCustomTheme: async (id) => (await core).invoke("remove_custom_theme", { id }),
    setReadingGoal: async (books, period) => (await core).invoke<ReadingGoal | null>("set_reading_goal", { books, period }),
    keptLists: async () => (await core).invoke<[string, string][]>("kept_lists"),
    heatCounters: async () => (await core).invoke("heat_counters"),
    setKeptList: async (name, items, canWait) => (await core).invoke("set_kept_list", { name, items, canWait: canWait ?? false }),
    sanctumLinks: async () => (await core).invoke<SanctumLink[]>("sanctum_links"),
    addSanctumLink: async (title, target, icon, picture) => (await core).invoke<SanctumLink>("add_sanctum_link", { title, target, icon, picture }),
    updateSanctumLink: async (id, title, target, icon, picture) => (await core).invoke("update_sanctum_link", { id, title, target, icon, picture }),
    setSanctumLinkPictureFile: async (id, path) => (await core).invoke("set_sanctum_link_picture_file", { id, path }),
    removeSanctumLink: async (id) => (await core).invoke("remove_sanctum_link", { id }),
    moveSanctumLink: async (id, to) => (await core).invoke("move_sanctum_link", { id, to }),
    ownedTitles: async (titles) => (await core).invoke<boolean[]>("owned_titles", { titles }),
    ownedOrOwnedSeries: async (titles) => (await core).invoke<boolean[]>("owned_or_owned_series", { titles }),
    siteIcon: async (url) => (await core).invoke<string>("site_icon", { url }),
    browserShow: async (tab, url, frame, protection, privately, background) => (await core).invoke("browser_show", { tab, url, frame, protection: protection ?? null, private: privately ?? false, background: background ?? false }),
    browserPlace: async (frame) => (await core).invoke("browser_place", { frame }),
    browserLayout: async (panes, active) => (await core).invoke("browser_layout", { panes, active }),
    browserHide: async () => (await core).invoke("browser_hide"),
    browserAct: async (tab, action, url, referrer) => (await core).invoke("browser_act", { tab, action, url: url ?? null, referrer: referrer ?? null }),
    browserClear: async () => (await core).invoke("browser_clear"),
    lookUpWord: async (text, spot) => (await core).invoke("look_up_word", { text, spot }),
    translateText: async (text, spot) => (await core).invoke("translate_text", { text, spot }),
    browserFind: async (tab, text, backwards) => (await core).invoke("browser_find", { tab, text, backwards }),
    browserProtect: async (protection) => (await core).invoke("browser_protect", { protection }),
    browserSearchName: async (name, ai) => (await core).invoke("browser_search_name", { name, ai: ai ?? null }),
    browserRead: async (tab, script) => (await core).invoke<unknown>("browser_read", { tab, script }),
    browserLogStuck: async (reason) => (await core).invoke<void>("browser_log_stuck", { reason }),
    browserKeepPlaying: async (on) => (await core).invoke("browser_keep_playing", { on }),
    browserTabKeys: async (on) => (await core).invoke("browser_tab_keys", { on }),
    browserFormMemory: async (on) => (await core).invoke("browser_form_memory", { on }),
    browserClearForms: async () => (await core).invoke("browser_clear_forms"),
    browserPip: async (tab) => (await core).invoke<"popped" | "exited" | "refused" | "none">("browser_pip", { tab }),
    browserVideo: async (tab) => (await core).invoke<PageVideo | null>("browser_video", { tab }),
    browserReport: async (tab) => (await core).invoke<string[]>("browser_report", { tab }),
    browserDownloadStatus: async (ids) => (await core).invoke("browser_download_status", { ids }),
    browserDownloadProgress: async (ids) => (await core).invoke("browser_download_progress", { ids }),
    browserCancelDownload: async (id) => (await core).invoke("browser_cancel_download", { id }),
    browserFetchPicture: async (url) => new Uint8Array(await (await core).invoke<ArrayBuffer>("browser_fetch_picture", { url })),
    onBrowserEvent: (listener) => onEvent<BrowserEvent>("browser-event", listener),
    downloadsList: async () => (await core).invoke<unknown[]>("downloads_list"),
    downloadUpdate: async (id, change) => (await core).invoke("download_update", { id, change }),
    downloadsRemove: async (ids) => (await core).invoke("downloads_remove", { ids }),
    downloadsAdopt: async (rows) => (await core).invoke<number>("downloads_adopt", { rows }),
    onDownloadsChanged: (listener) => onEvent<null>("downloads-changed", () => listener()),
    browserAddDownload: async (path, id) => (await core).invoke("browser_add_download", { path, id }),
    browserZoom: async (tab, zoom) => (await core).invoke("browser_zoom", { tab, zoom }),
    browserDesktopSites: async (hosts) => (await core).invoke("browser_desktop_sites", { hosts }),
    browserClearSite: async (site) => (await core).invoke("browser_clear_site", { site }),
    browserShare: async (url, title, anchor) => (await core).invoke("browser_share", { url, title, anchor }),
    shareText: isWindows || isIOS || isMac ? async (text, title) => (await core).invoke("share_text", { text, title }) : undefined,
    browserOpenApp: async (url) => (await core).invoke("browser_open_app", { url }),
    browserTravelled: async (tab) => (await core).invoke("browser_travelled", { tab }),
    browserHistory: async () => (await core).invoke<HistoryEntry[]>("browser_history"),
    putBrowserHistory: async (entries) => (await core).invoke("put_browser_history", { entries }),
    removeBrowserHistory: async (ids) => (await core).invoke("remove_browser_history", { ids }),
    clearBrowserHistory: async (since, kind) => (await core).invoke("clear_browser_history", { since, kind: kind ?? null }),
    trimBrowserHistory: async (before) => (await core).invoke("trim_browser_history", { before: Math.round(before) }),
    setBrowserOpenTabs: async (tabs) => (await core).invoke("set_browser_open_tabs", { tabs }),
    browserOtherTabs: async () => (await core).invoke<DeviceTabs[]>("browser_other_tabs"),
    browserSessions: async () => (await core).invoke<BrowserSession[]>("browser_sessions"),
    putBrowserSession: async (session) => (await core).invoke("put_browser_session", { session }),
    updateLiveSession: async (session) => (await core).invoke<boolean>("update_live_session", { session }),
    removeBrowserSession: async (id) => (await core).invoke("remove_browser_session", { id }),
    browserKeepDownload: async (path, folder) => (await core).invoke<string>("browser_keep_download", { path, folder }),
    browserDownloadKind: async (path) => (await core).invoke("browser_download_kind", { path }),
    browserTemporaryDownloads: async (active, remove) => (await core).invoke("browser_temporary_downloads", { active, remove }),
    browserDiscardDownload: async (path) => (await core).invoke("browser_discard_download", { path }),
    writingProjects: async () => (await core).invoke<WritingProject[]>("writing_projects"),
    writingProject: async (id) => (await core).invoke<WritingProjectView>("writing_project", { id }),
    createWritingProject: async (title, author) => (await core).invoke<WritingProjectView>("create_writing_project", { title, author }),
    updateWritingDetails: async (id, details) => (await core).invoke<WritingProject>("update_writing_details", { id, details }),
    setWritingExport: async (id, exportSettings) => (await core).invoke("set_writing_export", { id, export: exportSettings }),
    setWritingCover: async (id, path) => (await core).invoke<WritingProject>("set_writing_cover", { id, path }),
    deleteWritingProject: async (id) => (await core).invoke("delete_writing_project", { id }),
    addWritingChapter: async (projectId, title, after) => (await core).invoke<WritingChapter>("add_writing_chapter", { projectId, title, after }),
    saveWritingChapter: async (id, title, body) => (await core).invoke<WritingChapter>("save_writing_chapter", { id, title, body }),
    orderWritingChapters: async (projectId, order) => (await core).invoke<WritingChapter[]>("order_writing_chapters", { projectId, order }),
    deleteWritingChapter: async (id) => (await core).invoke("delete_writing_chapter", { id }),
    restoreWritingChapter: async (id) => (await core).invoke("restore_writing_chapter", { id }),
    setWritingChapterRole: async (id, role) => (await core).invoke<WritingChapter>("set_writing_chapter_role", { id, role }),
    setWritingCoverPicture: async (id, bytes, extension) =>
      (await core).invoke<WritingProject>("set_writing_cover_bytes", bytes, { headers: { "project-id": id, extension } }),
    writingCover: async (id) => {
      const bytes = await (await core).invoke<ArrayBuffer | number[]>("writing_cover", { id });
      return Array.isArray(bytes) ? new Uint8Array(bytes) : new Uint8Array(bytes);
    },
    pickWritingCover: async () => {
      const [path] = await openFiles({
        multiple: false,
        title: "Choose a cover picture",
        filters: [{ name: "Pictures", extensions: ["png", "jpg", "jpeg", "webp", "gif"] }],
      });
      return path ?? null;
    },
    pickEpubSavePath: async (fileName) =>
      (await savePicker({ title: "Save the EPUB", defaultPath: fileName, filters: [{ name: "EPUB", extensions: ["epub"] }] })) ?? null,
    saveWritingEpub: async (bytes, fileName, path, addToLibrary) =>
      (await core).invoke("save_writing_epub", bytes, {
        headers: { path: encodeURIComponent(path ?? ""), add: addToLibrary ? "1" : "0", "file-name": encodeURIComponent(fileName) },
      }),
    pickExportPath: async (fileName, format) =>
      (await savePicker({
        title: format === "html" ? "Export bookmarks" : format === "pdf" ? "Save the PDF" : format === "docx" ? "Save the Word file" : format === "tbv" ? "Save the Scribe book file" : "Save the text file",
        defaultPath: fileName,
        filters: [{ name: format === "html" ? "Bookmarks HTML" : format === "pdf" ? "PDF" : format === "docx" ? "Word document" : format === "tbv" ? "Scribe book file" : "Text", extensions: [format] }],
      })) ?? null,
    saveExportFile: async (bytes, fileName, path) =>
      (await core).invoke("save_writing_epub", bytes, { headers: { path: encodeURIComponent(path ?? ""), add: "0", "file-name": encodeURIComponent(fileName) } }),
    printBook: async (html, path) => (await core).invoke<number>("print_book", { html, path }),
    copyCheck: async (sections, leaveOutTitle) => (await core).invoke<CopyMatch[]>("copy_check", { sections, leaveOutTitle }),
    copyCheckStop: async () => (await core).invoke("copy_check_stop"),
    onCopyCheckProgress: (listener) => listenFor("copy-check-progress", listener),
    saveWritingDraft: async (projectId, bytes) => (await core).invoke<WritingDraft>("save_writing_draft", bytes, { headers: { "project-id": projectId } }),
    writingDrafts: async (projectId) => (await core).invoke<WritingDraft[]>("writing_drafts", { projectId }),
    restoreWritingDraft: async (projectId, draftId, revision, sections) => (await core).invoke("restore_writing_draft", { projectId, draftId, revision, sections }),
    deleteWritingDraft: async (id) => (await core).invoke("delete_writing_draft", { id }),
    setWritingCoverPage: async (id, page) => (await core).invoke<WritingProject>("set_writing_cover_page", { id, page }),
    setWritingChapterPart: async (id, part) => (await core).invoke<WritingChapter>("set_writing_chapter_part", { id, part }),
    addWritingSection: async (projectId, section) =>
      (await core).invoke<WritingChapter>("add_writing_section", {
        projectId,
        section: { title: section.title, body: section.body ?? "", role: section.role, part: section.part ?? null, page: section.page ?? "{}", after: section.after ?? null },
      }),
    setWritingChapterPage: async (id, page) => (await core).invoke<WritingChapter>("set_writing_chapter_page", { id, page }),
    recordWritingImport: async (projectId, acknowledgment) => (await core).invoke<ProvenanceRecord>("record_writing_import", { projectId, acknowledgment }),
    keepWritingSound: async (fileName, bytes) =>
      (await core).invoke<WritingSound>("keep_writing_sound", bytes, { headers: { "file-name": encodeURIComponent(fileName) } }),
    writingSound: async (file) => {
      const raw = await (await core).invoke<ArrayBuffer | number[]>("writing_sound", { file });
      const bytes = raw instanceof ArrayBuffer ? new Uint8Array(raw) : new Uint8Array(raw);
      return bytes.length ? bytes : null;
    },
    keepWritingSource: async (projectId, fileName, bytes) =>
      (await core).invoke<WritingSource>("keep_writing_source", bytes, { headers: { "project-id": projectId, "file-name": encodeURIComponent(fileName) } }),
    writingProvenance: async (projectId) => (await core).invoke<WritingProvenance>("writing_provenance", { projectId }),
    deleteWritingSource: async (projectId, sha256) => (await core).invoke("delete_writing_source", { projectId, sha256 }),
    duplicateWritingProject: async (id) => (await core).invoke<WritingProjectView>("duplicate_writing_project", { id }),
    readingHistory: async () => (await core).invoke<ReadingHistoryEntry[]>("reading_history"),
    forgetReading: async (bookId) => (await core).invoke("forget_reading", { bookId }),
    undatedFinished: async () => (await core).invoke<UndatedFinished[]>("undated_finished"),
    unmarkUndatedFinished: async (bookIds) => (await core).invoke<number>("unmark_undated_finished", { bookIds }),
    rateInHistory: async (bookId, stars) => (await core).invoke("rate_in_history", { bookId, stars }),
    markSuggestion: async (key, title, authors, status, stars) => (await core).invoke("mark_suggestion", { key, title, authors, status, stars }),
    pickKeyFile: async () => {
      const [picked] = await openFiles({ multiple: false, title: "Choose your private key file", keep: true });
      return picked ?? null;
    },
    onSync: ({ status, libraryChanged }) => {
      const stops: (() => void)[] = [];
      let stopped = false;
      void tauriEvents().then(async ({ listen }) => {
        const add = (stop: () => void) => (stopped ? stop() : stops.push(stop));
        if (status) add(await listen<SyncStatus>("sync-status", (e) => status(e.payload)));
        if (libraryChanged) add(await listen("library-changed", () => libraryChanged()));
      });
      return () => {
        stopped = true;
        stops.forEach((stop) => stop());
      };
    },
  };
}

/** Opens a web link in the person's browser, never inside TBV. */
export async function openExternal(url: string): Promise<void> {
  if (!/^https?:\/\//i.test(url)) return;
  if (isApp) await (await import("@tauri-apps/plugin-opener")).openUrl(url);
  else window.open(url, "_blank", "noopener");
}

/**
 * Every save of a book's details says so, wherever it was made, so lists
 * built from details (For review) look again on their own (embre, 11
 * December: "no Approve click, refresh, or restart").
 */
function tellDetailEdits(inner: Api): Api {
  const tell = (bookIds: string[]) => {
    if (typeof window === "undefined") return;
    // Split screen puts the other pane in a frame of its own: both panes hear it.
    const panes = new Set<Window>([window, window.top ?? window]);
    for (const at of [window, window.top ?? window])
      for (let i = 0; i < at.frames.length; i++) panes.add(at.frames[i]);
    for (const pane of panes) {
      try {
        pane.dispatchEvent(new (pane as typeof window).CustomEvent(DETAILS_EDITED, { detail: { bookIds } }));
      } catch {
        // A frame from another site (a web page in Nexus) can't be told.
      }
    }
  };
  const { editDetails, resetDetails, saveFetched } = inner;
  return Object.assign(inner, {
    editDetails: async (bookIds: string[], changes: DetailChange[]) => {
      await editDetails.call(inner, bookIds, changes);
      tell(bookIds);
    },
    resetDetails: async (bookId: string, fetched: boolean) => {
      await resetDetails.call(inner, bookId, fetched);
      tell([bookId]);
    },
    saveFetched: async (bookId: string, source: import("../lib/onlineDetails").Source, values: Record<string, string>) => {
      await saveFetched.call(inner, bookId, source, values);
      tell([bookId]);
    },
  });
}

export const api: Api = tellDetailEdits(
  isApp || isHome
    ? appApi()
    : isWeb
      ? await (await import("../web/webApi")).webApi()
      : (await import("./preview")).previewApi(),
);
