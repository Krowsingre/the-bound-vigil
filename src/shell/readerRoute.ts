import { isDocument } from "../lib/queryBooks";
import type { Route } from "./routes";

export type ReaderEntry = "ordinary" | "external" | "read-along" | "note-passage";

export function archiveOrigin(route: Route, detailsFrom?: Route): "library" | "documents" | null {
  const page = route === "book" ? detailsFrom : route;
  return page === "library" || page === "documents" ? page : null;
}

export function archiveRootFor(format?: string): "library" | "documents" {
  return format && isDocument(format) ? "documents" : "library";
}

/** Metadata links aren't origin exceptions. Only these explicit actions are. */
export function readerReturn(entry: ReaderEntry, route: Route, detailsFrom?: Route): "archive" | "origin" {
  if (entry === "external") return "archive";
  if (archiveOrigin(route, detailsFrom)) return "origin";
  if (entry === "read-along" && (route === "audiobooks" || (route === "book" && detailsFrom === "audiobooks"))) return "origin";
  if (entry === "note-passage" && (route === "writing" || route === "notes")) return "origin";
  return "archive";
}
