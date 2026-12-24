// Types for the parts of foliate-js that TBV uses. Not part of upstream.
export interface TocItem {
  label: string;
  href: string;
  subitems?: TocItem[] | null;
}

export interface Relocation {
  fraction: number;
  location: { current: number; next: number; total: number };
  section: { current: number; total: number };
  tocItem?: { label: string; href: string; id?: number } | null;
  pageItem?: { label: string } | null;
  cfi: string;
  range?: Range;
}

export interface SearchExcerpt {
  pre: string;
  match: string;
  post: string;
}

export type SearchResult =
  | "done"
  | { progress: number }
  | { label: string; subitems: { cfi: string; excerpt: SearchExcerpt }[] };

export interface FoliateBook {
  metadata?: { title?: unknown; author?: unknown; language?: unknown };
  toc?: TocItem[];
  sections: { id?: string; linear?: string; createDocument?(): Promise<Document> }[];
  dir?: string;
  splitTOCHref?(href: string): [string, unknown];
  resolveHref(href: string): { index: number; anchor?: unknown } | null;
  getCover?(): Promise<Blob | null> | null;
  /** Lets go of what the book holds open (PDF.js workers, chapter URLs). */
  destroy?(): void | Promise<void>;
}

/** The paginator (paged), the scroller (one long page) or fixed-layout pages. */
export interface Paginator extends HTMLElement {
  /** Only the flowing renderers have this; fixed-layout books do not. */
  setStyles?(css: string | [string, string]): void;
  /** Reads the pages' writing direction again and lays them out for it (a translation turned across). */
  refreshDirection?(): void;
  getContents(): { doc: Document; index: number; overlayer?: import("./overlayer.js").Overlayer }[];
  next(): Promise<void>;
  prev(): Promise<void>;
  focusView?(): void;
  /** Brings a range into view, a page turn or scroll if needed. */
  scrollToAnchor?(anchor: Range | Element, select?: boolean): Promise<void>;
  nextSection?(): Promise<void>;
  /** Fixed-layout pages only: scrolls a little, for the arrow keys. */
  scrollStep?(direction: number): void;
  /** Read by scrolling (the scroller always; the paginator when its flow is "scrolled"). */
  readonly scrolled?: boolean;
  scrollByPixels?(distance: number): void;
  reportPosition?(): void;
  /** Shows a section, at a fraction of the way through it or at a range. */
  goTo(target: { index: number; anchor?: number | ((doc: Document) => Range) }): Promise<void>;
}

/** Reads a section aloud a block at a time, as SSML with a mark before each sentence or word. */
export interface TTS {
  doc: Document;
  start(): string | undefined;
  /** From the block holding this range, beginning at its first mark there. */
  from(range: Range): string | undefined;
  next(paused?: boolean): string | undefined;
  prev(paused?: boolean): string | undefined;
  /** Highlights the marked sentence through the function given to initTTS. */
  setMark(mark: string): void;
}

export interface View extends HTMLElement {
  book: FoliateBook;
  renderer: Paginator;
  /** PDFs, comics and pre-paginated EPUBs, laid out page by page. */
  isFixedLayout: boolean;
  lastLocation: Relocation | null;
  /** Which way the book itself says it reads (from its EPUB package or a comic's ComicInfo.xml). */
  ownDirection?: "ltr" | "rtl";
  /** Set before `open`: the reader's own choice of direction, over the book's. */
  directionOverride?: "ltr" | "rtl";
  /** Reads the pages left to right or right to left, whatever the book says. */
  setDirection(dir: "ltr" | "rtl"): void;
  /** A file, or a book object built by TBV (see src/reader/formats). */
  open(book: Blob | File | object): Promise<void>;
  init(options: { lastLocation?: string | null; showTextStart?: boolean }): Promise<void>;
  /** "scrolled" shows a flowing book as one long page of chapters; "paginated" turns pages. */
  setFlow(flow: "paginated" | "scrolled"): Promise<void>;
  close(): void;
  goTo(target: string | number): Promise<unknown>;
  goToFraction(fraction: number): Promise<void>;
  prev(distance?: number): Promise<void>;
  next(distance?: number): Promise<void>;
  goLeft(): Promise<void>;
  goRight(): Promise<void>;
  addAnnotation(annotation: { value: string; [key: string]: unknown }, remove?: boolean): Promise<unknown>;
  deleteAnnotation(annotation: { value: string }): Promise<unknown>;
  search(options: { query: string; matchCase?: boolean; matchDiacritics?: boolean; matchWholeWords?: boolean;
    draw?: unknown;
    drawOptions?: Record<string, unknown>;
  }): AsyncGenerator<SearchResult>;
  clearSearch(): void;
  getSectionFractions(): number[];
  getCFI(index: number, range?: Range): string;
  resolveNavigation(target: string | number | { fraction: number }): { index: number; anchor?: unknown } | undefined;
  deselect(): void;
  /** Sets up `tts` for the section on screen; kept while that section stays. */
  initTTS(granularity?: "word" | "sentence", highlight?: (range: Range) => void, lang?: string | null): Promise<void>;
  tts?: TTS | null;
}

/** Opens a book file (EPUB, Kindle, FB2, comic or PDF) without showing it. */
export function makeBook(file: File | string): Promise<FoliateBook>;
