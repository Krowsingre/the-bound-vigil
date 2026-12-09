import { useEffect, useRef, type ButtonHTMLAttributes } from "react";

import type { BookPreview, ReaderLocator } from "../api/types";

export const BACKUP_CHANGED = "tbv:private-reader-choice-changed";
export interface BackupSwap {
  original: { bookId: string; fileId?: string; returnLocator?: ReaderLocator };
  backup: BookPreview;
}

/** Projection only; the private role never changes either book's library record. */
export function replaceBackupSlot(books: BookPreview[], swap: BackupSwap | null | undefined): BookPreview[] {
  if (!swap) return books;
  return books.filter((book) => book.id !== swap.backup.id)
    .map((book) => book.id === swap.original.bookId ? swap.backup : book);
}

export function isBackupShortcut(event: KeyboardEvent): boolean {
  return (event.code === "Space" || (!event.code && event.key === " ")) &&
    event.ctrlKey && event.altKey && event.shiftKey && !event.metaKey &&
    !event.getModifierState?.("AltGraph");
}

/** Book frames dispatch directly to their owning Reader, never to its sibling. */
export function ownsBackupKey(reader: HTMLElement | null, target: EventTarget | null, fromBook: boolean): boolean {
  if (!reader) return false;
  if (fromBook) return true;
  const doc = reader.ownerDocument;
  if (target && "nodeType" in target && reader.contains(target as Node)) return true;
  if (target !== doc.body && target !== doc.documentElement && target !== doc.defaultView && target !== doc) return false;
  const active = doc.activeElement;
  if (active && active !== doc.body && active !== doc.documentElement) return reader.contains(active);
  // With no focused control, only an unambiguous lone Reader can act.
  return doc.querySelectorAll(".reader").length === 1;
}

const HOLD_MS = 550;
const MOVE_PX = 12;

/** A single hardware click or tap still goes Home. A stationary finger hold does not. */
export function useBackupHome(
  goHome: () => void,
  openBackup?: () => void,
): ButtonHTMLAttributes<HTMLButtonElement> {
  const gesture = useRef<{ id: number; x: number; y: number; timer: number } | null>(null);
  const held = useRef(false);
  const clear = () => {
    if (gesture.current) window.clearTimeout(gesture.current.timer);
    gesture.current = null;
  };
  useEffect(() => clear, []);
  return {
    onClick: (event) => {
      if (held.current && event.detail !== 0) {
        held.current = false;
        event.preventDefault();
      } else goHome();
    },
    ...(openBackup ? {
      onPointerDown: (event) => {
        held.current = false;
        clear();
        if (event.pointerType !== "touch" || !event.isPrimary) return;
        gesture.current = { id: event.pointerId, x: event.clientX, y: event.clientY, timer: window.setTimeout(() => {
          held.current = true;
          gesture.current = null;
          openBackup();
        }, HOLD_MS) };
      },
      onPointerMove: (event) => {
        const start = gesture.current;
        if (start?.id === event.pointerId && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= MOVE_PX) clear();
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onPointerLeave: clear,
      onContextMenu: (event) => event.preventDefault(),
      style: { touchAction: "manipulation", WebkitTouchCallout: "none" },
    } satisfies ButtonHTMLAttributes<HTMLButtonElement> : {}),
  };
}
