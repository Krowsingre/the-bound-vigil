// Nexus › Extract metadata on a tab that wasn't opened for a book: which book
// in the Archive the page's details are for (embre, 26 December). The same
// book finder as a series' Add book from Archive.

import type { BookPreview } from "../api/types";
import { Dialog } from "../components/Dialog";
import { BookFinder } from "../library/BookFinder";

export function WhichBook({ start, onPick, onClose }: { start: string; onPick: (book: BookPreview) => void; onClose: () => void }) {
  return (
    <Dialog className="dialog which-book" aria-label="Which book is this for?" onClose={onClose}>
      <div className="details-head">
        <h2>Which book is this for?</h2>
      </div>
      <p className="muted add-dialog-book">This tab wasn't opened from a book. Pick the book these details belong to.</p>
      <BookFinder start={start} titleFor={(b) => `Use these details for ${b.title}`} onPick={onPick} />
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
      </div>
    </Dialog>
  );
}
