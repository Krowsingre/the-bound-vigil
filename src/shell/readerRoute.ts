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

/**
 * Where closing the reader goes: back to where you were (embre, 30 December),
 * the page or book page it was opened from. Only a book opened from outside
 * TBV (a widget, a shared link) has nothing behind it, and closes onto the Archive.
 * Nexus also still closes onto the Archive: its web pages are drawn over TBV's
 * window, so it can't be kept open underneath the reader.
 */
export function readerReturn(entry: ReaderEntry, route: Route, detailsFrom?: Route): "archive" | "origin" {
  if (entry === "external") return "archive";
  return (route === "book" ? detailsFrom : route) === "catalogs" ? "archive" : "origin";
}
