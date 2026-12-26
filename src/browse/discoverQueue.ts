// Pages asked for from elsewhere in TBV (the reader's Search, Sanctum's
// watched books), opened as new tabs when Discover shows. Kept apart from
// Browser.tsx so asking doesn't load the whole browser.

export const waiting: string[] = [];
export const WAITING = "tbv:browser-waiting";

export function openInDiscover(url: string) {
  waiting.push(url);
  window.dispatchEvent(new Event(WAITING));
}

/** A tab to bring to the front when Discover shows (a popped-out video brought back). */
export const tabWaiting: { id: string | null } = { id: null };
export const TAB_WAITING = "tbv:browser-tab-waiting";

export function showTabInDiscover(id: string) {
  tabWaiting.id = id;
  window.dispatchEvent(new Event(TAB_WAITING));
}

/** Sent to show Nexus with a page opened from somewhere with no way there of its own (a series' missing book). */
export const OPEN_IN_NEXUS = "tbv:open-in-nexus";

/** The book a tab was opened for (Find info online's Search on…), for Extract metadata. */
export interface TabBook {
  /** The library book's id, or for a watched book its watch key. */
  id: string;
  title: string;
  /** A watched book (embre, 26 December): Extract metadata fills in its release date. */
  watch?: true;
}

/** Books for pages waiting to open, by address; taken when the tab opens. */
const waitingBooks = new Map<string, TabBook>();
export function takeWaitingBook(url: string): TabBook | undefined {
  const book = waitingBooks.get(url);
  waitingBooks.delete(url);
  return book;
}

/** Pages waiting to open behind the one in front (Open online's second and later sources). */
const behind = new Set<string>();
export function takeBehind(url: string): boolean {
  return behind.delete(url);
}

/** Opens a page in a new Nexus tab and goes to Nexus; `book`: the book that tab is for. */
export function openInNexus(url: string, book?: TabBook) {
  openAllInNexus([url], book);
}

/**
 * Opens pages in new Nexus tabs, one each, and goes to Nexus with the first
 * in front (Open online, embre 26 December). Every tab is for `book`.
 */
export function openAllInNexus(urls: string[], book?: TabBook) {
  const list = urls.filter((u, i) => u && urls.indexOf(u) === i);
  if (!list.length) return;
  list.forEach((url, i) => {
    if (book) waitingBooks.set(url, book);
    if (i > 0) behind.add(url);
  });
  window.dispatchEvent(new CustomEvent<string[]>(OPEN_IN_NEXUS, { detail: list }));
}
