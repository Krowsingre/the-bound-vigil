// Saving the reading position (battery, 6 December): a place is written once,
// not again each time the page reports where it is without having moved, and
// the cloud is asked to sync on leaving only when a new place was written.

import type { ReaderLocator } from "../api/types";

/** What makes two places the same: where in the text, which file, how far through. */
export function positionKey(at: ReaderLocator): string {
  const fraction = typeof at.totalProgression === "number" && Number.isFinite(at.totalProgression) ? at.totalProgression.toFixed(5) : "";
  return `${at.format ?? ""}|${at.cfi ?? ""}|${at.pageIndex ?? ""}|${fraction}`;
}

export interface PositionSaver {
  /** The place the book opened at, already saved. */
  seed(at: ReaderLocator | null | undefined): void;
  /** The page moved here. False when it's where it already was (nothing to save). */
  note(at: ReaderLocator): boolean;
  /** Writes the latest place, if it's new. True when something was written. */
  flush(strict?: boolean): Promise<boolean>;
  /** Whether a place was written since this was last asked (then forgets it). */
  takeUnsent(): boolean;
  /** The chapter of the place waiting to be written, if any. */
  pendingChapter(): string | undefined;
}

export function createPositionSaver(save: (at: ReaderLocator) => Promise<unknown>): PositionSaver {
  let pending: ReaderLocator | null = null;
  let saved: string | null = null;
  let unsent = false;
  let writing: Promise<unknown> | null = null;
  let writingKey: string | null = null;
  return {
    seed(at) {
      if (at?.cfi) saved = positionKey(at);
    },
    note(at) {
      const key = positionKey(at);
      if (key === (writingKey ?? saved)) {
        // Back to the newest write (including one still in flight).
        pending = null;
        return false;
      }
      if (pending && positionKey(pending) === key) return false;
      pending = at;
      return true;
    },
    async flush(strict = false) {
      // Serialize even ordinary timer writes. Otherwise an older local
      // write can finish after the newer one, including just before exit.
      while (writing) await writing.catch(() => undefined);
      const at = pending;
      pending = null;
      if (!at) return false;
      const key = positionKey(at);
      if (key === saved) return false;
      writingKey = key;
      writing = Promise.resolve().then(() => save(at));
      try {
        await writing;
        saved = key;
        unsent = true;
        return true;
      } catch (error) {
        // Not written: tried again with the next move or on leaving.
        pending ??= at;
        if (strict) throw error;
        return false;
      } finally {
        writing = null;
        writingKey = null;
      }
    },
    pendingChapter() {
      return pending?.chapter;
    },
    takeUnsent() {
      const was = unsent;
      unsent = false;
      return was;
    },
  };
}
