import type { ImportsView } from "../api/types";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

type Tally = Pick<ImportsView, "done" | "added" | "already" | "returned" | "skippedDeleted" | "skippedBlocked" | "unsupported" | "failed" | "onlyAdded" | "onlyFailure"> & Partial<Pick<ImportsView, "skippedInArchive">>;

/** One plain sentence describing what an import did. */
export function importSummary(t: Tally): string {
  if (t.done === 0) return "No book files were found there.";
  const parts: string[] = [];
  if (t.added === 1) parts.push(`Added “${t.onlyAdded ?? "1 book"}”.`);
  else if (t.added > 1) parts.push(`Added ${plural(t.added, "book")}.`);
  if (t.returned) parts.push(`${plural(t.returned, "of them was", "of them were")} deleted before, so ${t.returned === 1 ? "it's" : "they're"} in Previously deleted.`);
  if (t.already) parts.push(`${plural(t.already, "book was", "books were")} already in your library.`);
  if (t.skippedDeleted) parts.push(`${plural(t.skippedDeleted, "book was", "books were")} skipped because you'd deleted ${t.skippedDeleted === 1 ? "it" : "them"}.`);
  if (t.skippedBlocked) parts.push(`${plural(t.skippedBlocked, "book was", "books were")} skipped because ${t.skippedBlocked === 1 ? "its author is" : "their authors are"} blocked.`);
  if (t.skippedInArchive) parts.push(`${plural(t.skippedInArchive, "book looks", "books look")} like ${t.skippedInArchive === 1 ? "one" : "ones"} already in your Archive, so ${t.skippedInArchive === 1 ? "it was" : "they were"} skipped. Add anyway on the Imports page brings ${t.skippedInArchive === 1 ? "it" : "them"} in.`);
  if (t.unsupported) parts.push(`${plural(t.unsupported, "file isn't a", "files aren't")} supported book format${t.unsupported === 1 ? "" : "s"}.`);
  if (t.failed === 1) parts.push(`One file couldn't be read: ${t.onlyFailure}.`);
  else if (t.failed > 1) parts.push(`${t.failed} files couldn't be read.`);
  return parts.join(" ");
}
