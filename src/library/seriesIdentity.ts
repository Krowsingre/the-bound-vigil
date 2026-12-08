import type { BookPreview } from "../api/types";
import { placesIn } from "../lib/details";
import type { SeriesNews } from "./seriesCheck";

const words = (text: string) => text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const authorKey = (name: string) => {
  const comma = name.indexOf(",");
  return words(comma < 0 ? name : `${name.slice(comma + 1)} ${name.slice(0, comma)}`);
};

function omnibusRange(title: string) {
  const match = title.match(/^(.+?)\s*[:([]\s*(?:books?|volumes?|vols?\.?)\s+(\d+)\s*[-–—]\s*(\d+)(?=\s*(?:[:)\]]|$))/i);
  if (!match) return null;
  const [, name, first, last] = match;
  const start = Number(first), end = Number(last);
  return end > start && end - start <= 100 ? { name: words(name), search: name.trim(), start, end } : null;
}

/** Search the name, not the provider-specific punctuation and range subtitle. */
export const archiveListingSearch = (listing: SeriesNews): string => omnibusRange(listing.title)?.search ?? listing.title;

/** Provider book 0 can be the whole omnibus, not a new volume 0. Its
 * explicitly named range, title, author, and local series place must agree. */
export function isSameOmnibus(book: BookPreview, listing: SeriesNews): boolean {
  const have = omnibusRange(book.title);
  const found = omnibusRange(listing.title);
  if (!have || !found || have.name !== found.name || have.start !== found.start || have.end !== found.end) return false;
  if (!listing.authors.some((a) => authorKey(a) && book.authors.some((b) => authorKey(a) === authorKey(b)))) return false;
  return placesIn(book, listing.series).some((p) => p.number === found.start && p.end === found.end);
}
