// Copying a book's details from the page open in Nexus (embre, 26 December):
// for sites TBV has no code for. The person goes to the book's own page and
// presses the button; TBV reads what the page publishes for other programs
// (schema.org book data, then OpenGraph and book meta tags) and shows it in
// Find info online's "Tick what to keep" screen. Nothing is read until the
// button is pressed, and nothing is kept until the person saves.

import type { Found } from "../lib/onlineDetails";

/** The ••• menu item's name (embre, 26 December), in one place. */
export const PAGE_DETAILS_LABEL = "Extract metadata";

/** Read in the page: its JSON-LD blocks, meta tags and title, capped so a huge page can't flood TBV. */
export const READ_PAGE_DETAILS = `(() => {
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
    .slice(0, 20).map(s => (s.textContent || '').slice(0, 200000));
  const meta = {};
  for (const m of Array.from(document.querySelectorAll('meta[property], meta[name], meta[itemprop]')).slice(0, 400)) {
    const key = (m.getAttribute('property') || m.getAttribute('name') || m.getAttribute('itemprop') || '').toLowerCase().slice(0, 80);
    const value = (m.getAttribute('content') || '').slice(0, 20000);
    if (key && value && !(key in meta)) meta[key] = value;
  }
  return JSON.stringify({ ld, meta, title: document.title.slice(0, 300), url: location.href });
})()`;

export interface PageRead {
  ld: string[];
  meta: Record<string, string>;
  title: string;
  url: string;
}

type Node = Record<string, unknown>;

const isNode = (v: unknown): v is Node => !!v && typeof v === "object" && !Array.isArray(v);
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === undefined || v === null ? [] : [v]);

/** Every object in a JSON-LD block, @graph and nesting included. */
function nodesOf(value: unknown, out: Node[] = [], depth = 0): Node[] {
  if (depth > 8 || out.length > 500) return out;
  for (const item of asArray(value)) {
    if (!isNode(item)) continue;
    out.push(item);
    for (const key of ["@graph", "mainEntity", "itemOffered", "workExample", "about"]) nodesOf(item[key], out, depth + 1);
  }
  return out;
}

const typesOf = (n: Node) => asArray(n["@type"]).filter((t): t is string => typeof t === "string").map((t) => t.replace(/^.*[/#]/, "").toLowerCase());

/** Plain text: tags and entities a site left in, and runs of spaces. */
export function plainText(value: unknown): string | null {
  if (typeof value === "number") return String(value);
  if (typeof value !== "string") return null;
  const text = value
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p[^>]*>/gi, "\n\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  return text || null;
}

/** A name, from "Jane Doe", { name: "Jane Doe" } or a list of either. */
function names(value: unknown): string[] {
  const out: string[] = [];
  for (const item of asArray(value)) {
    const name = typeof item === "string" ? item : isNode(item) ? plainText(item.name) : null;
    if (!name) continue;
    for (const one of typeof item === "string" ? name.split(/\s*(?:;|\band\b|&)\s*/) : [name]) {
      const clean = plainText(one);
      if (clean && !out.includes(clean)) out.push(clean);
    }
  }
  return out.slice(0, 20);
}

function firstText(...values: unknown[]): string | null {
  for (const v of values) {
    for (const item of asArray(v)) {
      const text = plainText(isNode(item) ? item.name ?? item["@value"] : item);
      if (text) return text;
    }
  }
  return null;
}

function imagesOf(value: unknown): string[] {
  const out: string[] = [];
  for (const item of asArray(value)) {
    const url = typeof item === "string" ? item : isNode(item) ? (item.url ?? item.contentUrl ?? item["@id"]) : null;
    if (typeof url === "string" && url.trim()) out.push(url.trim());
  }
  return out;
}

/**
 * A picture's address made whole against the page: a website over https, any
 * site (shops often keep pictures on an address of their own, embre 26
 * December), never a plain address or this network. TBV's core checks again.
 */
export function coverUrl(raw: string | null, page: string): string | null {
  if (!raw) return null;
  try {
    const url = new URL(raw, page);
    const host = url.hostname.replace(/^\[|\]$/g, "");
    const plain = /^[\d.]+$/.test(host) || host.includes(":") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || !host.includes(".");
    return url.protocol === "https:" && !url.port && !url.username && !plain ? url.href : null;
  } catch {
    return null;
  }
}

const isbnOf = (value: string | null) => {
  const digits = (value ?? "").replace(/[^0-9Xx]/g, "").toUpperCase();
  return digits.length === 10 || digits.length === 13 ? digits : null;
};

/** A date as the details keep it: "2025-09-16", or just the year. */
function dateOf(value: string | null): string | null {
  if (!value) return null;
  const iso = value.match(/^(\d{4})(-\d{2}(-\d{2})?)?/);
  if (iso) return iso[0];
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10);
}

const BOOKISH = ["book", "audiobook", "comicstory", "comicissue", "comicseries", "publicationvolume"];

/** The page's site, as TBV names it ("inkwell-ember.example"). */
export function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

/**
 * The book a page describes, or null when it publishes nothing TBV can read.
 * schema.org book data comes first; a Product with an ISBN or author counts
 * too (shops); OpenGraph and book meta tags fill what's left.
 */
export function foundFromPage(read: PageRead): Found | null {
  const nodes: Node[] = [];
  for (const block of read.ld) {
    try {
      nodesOf(JSON.parse(block), nodes);
    } catch {
      // A broken block: the rest may still be fine.
    }
  }
  const book = nodes.find((n) => typesOf(n).some((t) => BOOKISH.includes(t)))
    ?? nodes.find((n) => typesOf(n).includes("product") && (n.isbn || n.gtin13 || n.author))
    ?? null;
  const meta = read.meta;
  const m = (...keys: string[]) => keys.map((k) => meta[k]).find((v) => v && v.trim()) ?? null;
  const ogType = (m("og:type") ?? "").toLowerCase();
  // Only a page that says it's about a book: a shop's front page isn't one.
  if (!book && ogType !== "book" && !m("book:isbn", "books:isbn") && !m("book:author", "books:author")) return null;

  // An edition inside the work (workExample) often holds the ISBN and format.
  const editions = book ? asArray(book.workExample).filter(isNode) : [];
  const series = book ? asArray(book.isPartOf ?? book.partOfSeries).find(isNode) : undefined;
  const title = firstText(book?.name, book?.headline, m("og:title"), read.title);
  if (!title) return null;
  const authors = names(book?.author ?? book?.creator);
  const narrators = names(book?.readBy ?? editions.flatMap((e) => asArray(e.readBy)));
  const position = firstText(book?.position, series?.position, book?.volumeNumber);
  const isbn = isbnOf(firstText(book?.isbn, book?.gtin13, ...editions.map((e) => e.isbn), m("book:isbn", "books:isbn")));
  const genres = names(book?.genre).slice(0, 10);
  // Every picture the page names, the book's own first, then its sharing picture:
  // the person picks among them, and wide ones (banners, logos) are left out.
  const covers = [...imagesOf(book?.image), ...["og:image", "og:image:secure_url", "twitter:image"].map((k) => meta[k] ?? null)]
    .map((raw) => coverUrl(raw, read.url))
    .filter((u, i, all): u is string => !!u && all.indexOf(u) === i)
    .slice(0, 8);
  return {
    id: `page:${read.url}`,
    source: "page",
    site: siteName(read.url),
    page: read.url,
    title,
    subtitle: firstText(book?.alternativeHeadline, book?.alternateName),
    authors: authors.length ? authors : names(m("book:author", "books:author", "author")),
    narrators: narrators.length ? narrators : undefined,
    series: series ? firstText(series.name) : null,
    seriesIndex: position && /^\d+(\.\d+)?$/.test(position) ? position : null,
    synopsis: firstText(book?.description, book?.abstract, m("og:description", "description")),
    genres,
    publisher: firstText(book?.publisher, ...editions.map((e) => e.publisher)),
    published: dateOf(firstText(book?.datePublished, ...editions.map((e) => e.datePublished), m("book:release_date", "books:release_date"))),
    language: firstText(book?.inLanguage, ...editions.map((e) => e.inLanguage)),
    isbn,
    asin: null,
    coverUrl: covers[0] ?? null,
    covers,
  };
}

/** The page's answer as TBV's core hands it back, checked. */
export function pageReadOf(raw: unknown): PageRead | null {
  const value = typeof raw === "string" ? (() => { try { return JSON.parse(raw) as unknown; } catch { return null; } })() : raw;
  if (!isNode(value)) return null;
  const ld = Array.isArray(value.ld) ? value.ld.filter((s): s is string => typeof s === "string") : [];
  const meta: Record<string, string> = {};
  if (isNode(value.meta)) for (const [k, v] of Object.entries(value.meta)) if (typeof v === "string") meta[k] = v;
  const url = typeof value.url === "string" ? value.url : "";
  if (!/^https?:\/\//i.test(url)) return null;
  return { ld, meta, title: typeof value.title === "string" ? value.title : "", url };
}
