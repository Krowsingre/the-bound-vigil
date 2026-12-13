import { useState } from "react";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { useToast } from "../components/Toast";
import { askDeleteBook } from "../library/BookDialogs";

/** "Add anyway" and Delete for imported books, shared by the import rows and the server rows. */
export function useImportActions() {
  const toast = useToast();
  // Skipped because it was deleted before: "Add anyway" forgets that deletion and
  // imports the same file again (embre, 21 November).
  const [overridden, setOverridden] = useState<Set<number>>(new Set());
  // By a blocked author: lets that one book in, and the author stays blocked (embre, 2 December).
  const addAnyway = async (id: number, bookId: string, path: string, blocked = false) => {
    setOverridden((s) => new Set(s).add(id));
    try {
      if (blocked) await api.allowBlockedOnce?.(bookId);
      else await api.forgetDeleted(bookId);
      const queued = api.importAgain ? await api.importAgain(id) : (await api.queueImports([path])) > 0;
      if (!queued) throw new Error("the file is no longer there");
    } catch (e) {
      toast(`Couldn't add it: ${e instanceof Error ? e.message : String(e)}`);
      setOverridden((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
    }
  };
  const deleteImported = async (book: BookPreview, onDeleted?: () => void) => {
    try {
      // The regular bin action includes attached formats. This row represents
      // only one import, so don't risk deleting another linked file from here.
      if ((await api.bookFiles(book.id)).length !== 1) {
        toast("Can't delete this file from Imports. Review the book's linked files in Book details.");
        return;
      }
      askDeleteBook(book, () => onDeleted?.());
    } catch {
      toast("Couldn't check the book's files. Nothing was deleted.");
    }
  };
  return { overridden, addAnyway, deleteImported };
}
