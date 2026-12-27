import type { BookPreview } from "../api/types";
import { formatBytes } from "../settings/controls";
import { syncingNow } from "../lib/syncNow";

/** The removal question, the dialog's heading (embre, part 2 item 1). */
export function removeDownloadsTitle(count: number): string {
  return `Remove ${count.toLocaleString()} ${count === 1 ? "download" : "downloads"}?`;
}

/** What removing downloads does: the space it frees, and what stays (embre, part 2 item 1). */
export function downloadBody(plan: { books: BookPreview[]; sizes: Record<string, number>; kept: number; backupKept?: boolean } | null): string {
  if (!plan) return "";
  const bytes = plan.books.reduce((sum, b) => sum + (plan.sizes[b.id] ?? 0), 0);
  return [
    bytes ? `Free up ${formatBytes(bytes)}.` : "",
    "Cloud copies will remain available.",
    plan.backupKept ? "1 download locked." : "",
    plan.kept ? `${plan.kept.toLocaleString()} ${plan.kept === 1 ? "download" : "downloads"} retained pending upload.` : "",
  ].filter(Boolean).join(" ");
}

/** Said when none of the books can be removed (embre, part 2 items 3, 5 and 7). */
export function nothingToRemove(here: number, locked: boolean): string {
  if (!here) return locked ? "Download locked." : "No local downloads found.";
  return syncingNow()
    ? "Backup to cloud in progress, removal unavailable."
    : "Local copy only. Enable Sync book files and complete initial backup to cloud before removal.";
}
