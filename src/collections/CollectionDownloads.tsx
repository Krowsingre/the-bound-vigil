import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview, CollectionRef } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import type { MenuEntry } from "../components/Menu";
import { useToast } from "../components/Toast";
import { useBatchDownloads } from "../library/BatchDownloads";
import { counted } from "../lib/counted";
import { downloadBody, nothingToRemove, removeDownloadsTitle } from "../library/downloadWords";

// A whole collection downloaded or taken off this device from its menu,
// wherever the menu appears (embre, 12 December): Compendium, Sanctum, the
// side panel and the collection's own page all send it here.

type Ask = { ref: CollectionRef; name: string; mode: "download" | "remove" };
const EVENT = "tbv:collection-downloads";
/** Sent when books came down or were taken off, so an open collection shows it. */
export const COLLECTION_DOWNLOADS_DONE = "tbv:collection-downloads-done";
const done = () => window.dispatchEvent(new CustomEvent(COLLECTION_DOWNLOADS_DONE));

const ask = (detail: Ask) => window.dispatchEvent(new CustomEvent<Ask>(EVENT, { detail }));

/** "Download all" and "Remove downloads" for any collection's menu. */
export function collectionDownloadEntries(ref: CollectionRef, name: string): MenuEntry[] {
  return [
    { label: "Download all", icon: "download", onSelect: () => ask({ ref, name, mode: "download" }) },
    { label: "Remove downloads", icon: "cloudOff", onSelect: () => ask({ ref, name, mode: "remove" }) },
  ];
}

type Plan = { name: string; books: BookPreview[]; kept: number; backupKept: boolean; sizes: Record<string, number> };

/** Mounted once; does what the menus ask. */
export function CollectionDownloads() {
  const toast = useToast();
  const downloads = useBatchDownloads(done);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const receive = (e: Event) => {
      const { ref, name, mode } = (e as CustomEvent<Ask>).detail;
      const books = () => api.getCollection(ref).then((detail) => detail.books);
      if (mode === "download") {
        void downloads.download(books);
        return;
      }
      void (async () => {
        try {
          const all = await books();
          const here = all.filter((book) => book.availability === "local");
          const protectedId = await api.backupBook?.().catch(() => null);
          // Only books the cloud also has, so nothing is lost; the protected copy stays.
          const list = here.filter((book) => book.inCloud && book.id !== protectedId);
          const locked = here.some((book) => book.id === protectedId);
          if (!list.length) {
            toast(nothingToRemove(here.length - (locked ? 1 : 0), locked));
            return;
          }
          const sizes = await (api.downloadSizes?.(list.map((b) => b.id)) ?? Promise.resolve({})).catch(() => ({}));
          setPlan({ name, books: list, kept: here.length - list.length - (locked ? 1 : 0), backupKept: locked, sizes });
        } catch (error) {
          toast(String(error).replace(/^Error: /, ""));
        }
      })();
    };
    window.addEventListener(EVENT, receive);
    return () => window.removeEventListener(EVENT, receive);
  }, [downloads, toast]);

  const remove = async (current: Plan) => {
    setBusy(true);
    let removed = 0;
    for (const book of current.books) {
      try {
        await api.removeDownload(book.id);
        removed++;
      } catch {
        // Counted below.
      }
    }
    setBusy(false);
    setPlan(null);
    done();
    const failed = current.books.length - removed;
    toast(`Removed ${counted(current.books, removed)} from this device.${failed ? ` ${failed} couldn’t be removed.` : ""}`);
  };

  return (
    <>
      {/* While downloading, and after, when some failed (their titles and Retry failed stay). */}
      {(downloads.progress || downloads.failed > 0) && (
        <div className="collection-download-status">
          {downloads.feedback}
          {!downloads.progress && (
            <button type="button" className="btn btn-quiet btn-small" onClick={downloads.clearFailed}>Close</button>
          )}
        </div>
      )}
      {plan && (
        <ConfirmDialog
          title={removeDownloadsTitle(plan.books.length)}
          body={downloadBody(plan)}
          confirm="Remove downloads"
          cancel="Keep"
          confirmDisabled={busy}
          onCancel={() => { if (!busy) setPlan(null); }}
          onConfirm={() => { if (!busy) void remove(plan); }}
        />
      )}
    </>
  );
}

