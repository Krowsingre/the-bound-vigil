import { useRef, useState } from "react";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { useToast } from "../components/Toast";
import { bookDownload, tracked, wasStopped } from "./cloudDownloads";
import { counted, failedNote } from "../lib/counted";

export const downloadable = (book: BookPreview) =>
  !book.fileUnavailable && (book.availability === "cloud" || book.availability === "missing");

export function useBatchDownloads(onChanged: () => void) {
  const toast = useToast();
  const running = useRef(false);
  // Stop all: the book coming down now is stopped and the rest aren't started.
  const stopping = useRef(false);
  const current = useRef<string | null>(null);
  const [progress, setProgress] = useState("");
  const [failed, setFailed] = useState<BookPreview[]>([]);

  /** Downloads the books not here yet. Resolves with the ones not downloaded (failed, stopped or never started), or null when it didn't run. */
  const download = async (load: () => Promise<BookPreview[]>): Promise<BookPreview[] | null> => {
    if (running.current) return null;
    running.current = true;
    stopping.current = false;
    setProgress("Finding downloads…");
    try {
      const books = (await load()).filter(downloadable);
      const errors: BookPreview[] = [];
      const unfinished: BookPreview[] = [];
      let completed = 0;
      for (const [index, book] of books.entries()) {
        if (stopping.current) {
          unfinished.push(book);
          continue;
        }
        setProgress(`Downloading ${index + 1} of ${books.length}…`);
        current.current = book.id;
        try {
          await tracked(book.id, api.downloadBook(book.id));
          completed++;
        } catch (error) {
          if (!wasStopped(error)) errors.push(book);
          unfinished.push(book);
        }
      }
      current.current = null;
      setFailed(errors);
      if (books.length) onChanged();
      // Short, and only what really came down (embre, 1 December).
      toast(
        !books.length ? "There are no files to download."
          : `${stopping.current ? "Stopped. " : ""}Downloaded ${counted(books, completed)}.${failedNote(errors.length)}`,
      );
      return unfinished;
    } catch (error) {
      toast(String(error));
      return null;
    } finally {
      running.current = false;
      setProgress("");
    }
  };

  const stopAll = () => {
    stopping.current = true;
    if (current.current) void api.stopDownload?.(bookDownload(current.current));
  };

  const feedback = (
    <>
      {progress && (
        <p role="status" className="batch-download-status">
          {progress}
          {api.stopDownload && running.current && (
            <button type="button" className="btn btn-quiet btn-small btn-danger-text" onClick={stopAll}>
              Stop all
            </button>
          )}
        </p>
      )}
      {failed.length > 0 && (
        <section aria-label="Failed downloads">
          <p>These files couldn’t be downloaded.</p>
          <ul>{failed.map((book) => <li key={book.id}>{book.title}</li>)}</ul>
          <button type="button" className="btn btn-quiet" disabled={!!progress} onClick={() => void download(async () => failed)}>
            Retry failed
          </button>
        </section>
      )}
    </>
  );
  return { download, feedback, progress, failed: failed.length, clearFailed: () => setFailed([]) };
}
