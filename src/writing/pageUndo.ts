// Undo for deleted Scribe pages (embre, 3 December): the Format panel's Undo
// and Ctrl+Z bring back a page or section deleted since TBV opened, newest
// first, when nothing has been typed since; otherwise they undo typing as
// before, and once there's no typing left to undo, the deletions come next.
// Kept in memory only, so it ends when TBV closes.

import { useSyncExternalStore } from "react";

export interface DeletedPage {
  id: string;
  projectId: string;
  /** A section's chapters, put back in it. */
  members: string[];
  at: number;
}

let deleted: DeletedPage[] = [];
let lastEdit = 0;
let restore: ((page: DeletedPage) => Promise<boolean>) | null = null;
/** A page on its way back: Undo waits for it rather than starting another. */
let restoring: DeletedPage | null = null;
const listeners = new Set<() => void>();
const tell = () => listeners.forEach((l) => l());

export function notePageDeleted(page: Omit<DeletedPage, "at">) {
  deleted = [...deleted, { ...page, at: Date.now() }];
  tell();
}

/** Typing in a page: Undo undoes that before any deletion made earlier. */
export function noteEdited() {
  lastEdit = Date.now();
}

/** Scribe's book page says how a page comes back (load it again, show it). */
/** The restorer answers whether the page came back. */
export function setPageRestorer(fn: ((page: DeletedPage) => Promise<boolean>) | null) {
  restore = fn;
}

const newest = (projectId: string | undefined) => (projectId ? [...deleted].reverse().find((d) => d.projectId === projectId) : undefined);

/** Whether Undo now brings back a deleted page rather than undoing typing. */
export function pageUndoFirst(projectId: string | undefined, canUndoTyping: boolean): boolean {
  const page = newest(projectId);
  return !!page && !!restore && (page.at > lastEdit || !canUndoTyping);
}

/** Brings back this book's most recently deleted page. False when there's none. */
export function undoPageDelete(projectId: string | undefined): boolean {
  const page = newest(projectId);
  if (!page || !restore) return false;
  if (restoring) return true;
  restoring = page;
  // It leaves the list only once it's back, so a failed try can be tried again.
  void restore(page)
    .then((back) => {
      if (back) deleted = deleted.filter((d) => d !== page);
    })
    .finally(() => {
      restoring = null;
      tell();
    });
  return true;
}

/** Whether this book has a deleted page to bring back, kept up to date. */
export function useHasDeletedPage(projectId: string | undefined): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => !!newest(projectId),
  );
}
