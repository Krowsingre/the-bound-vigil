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
  id: string;
  title: string;
}

/** Books for pages waiting to open, by address; taken when the tab opens. */
const waitingBooks = new Map<string, TabBook>();
export function takeWaitingBook(url: string): TabBook | undefined {
  const book = waitingBooks.get(url);
  waitingBooks.delete(url);
  return book;
}

/** Opens a page in a new Nexus tab and goes to Nexus; `book`: the book that tab is for. */
export function openInNexus(url: string, book?: TabBook) {
  if (book) waitingBooks.set(url, book);
  window.dispatchEvent(new CustomEvent<string>(OPEN_IN_NEXUS, { detail: url }));
}
