import { useState } from "react";
import { api } from "../api";
import type { BookPreview, NoteItem } from "../api/types";
import { BookCover } from "../components/BookCover";
import { authorLine } from "../lib/format";
import { Dialog } from "../components/Dialog";
import { BookPicker } from "../components/BookPicker";

/** Writing a note about a whole book. */
export function NewNoteDialog({
  book: initialBook = null,
  onSaved,
  onCancel,
}: {
  /** The book, when already known. */
  book?: Pick<BookPreview, "id" | "title" | "authors" | "coverPath"> | null;
  onSaved: (note: NoteItem) => void;
  onCancel: () => void;
}) {
  const [book, setBook] = useState(initialBook);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async () => {
    if (!text.trim()) return setError("Write something first.");
    if (!book) return setError("Pick the book this note is about.");
    setBusy(true);
    try {
      onSaved(await api.saveBookNote(book.id, null, text));
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  return (
    <Dialog
      as="form"
      className="dialog new-note-dialog"
      aria-label="New reading note"
      onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      onKeyDown={(e) => {
          if (e.key === "Escape" && !busy) onCancel();
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) void save();
        }}
      closeOnEscape={false}
      onClose={() => { if (!busy) onCancel(); }}
    >
      <h2>New reading note</h2>
      {book ? (
        <div className="picked-book">
          <BookCover book={book} size="s" />
          <span>
            <strong>{book.title}</strong>
            <span className="muted">{authorLine(book.authors)}</span>
          </span>
          {!initialBook && (
            <button type="button" className="link-btn" onClick={() => setBook(null)}>
              Change
            </button>
          )}
        </div>
      ) : (
        <BookPicker onPick={setBook} />
      )}
      {book && (
        <label className="field">
          <span>Your thoughts on the whole book</span>
          <textarea value={text} onChange={(e) => setText(e.target.value)} rows={8} autoFocus placeholder="Write freely…" />
        </label>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy}>
          Save note
        </button>
      </div>
    </Dialog>
  );
}
