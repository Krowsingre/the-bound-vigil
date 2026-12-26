// Copying a book's details from the page open in Nexus (embre, 26 December):
// for sites TBV has no code for. The person goes to the book's own page and
// presses the button; TBV reads what the page publishes for other programs
// (schema.org book data, then OpenGraph and book meta tags) and shows it in
// Find info online's "Tick what to keep" screen. Nothing is read until the
// button is pressed, and nothing is kept until the person saves.

import type { Found } from "../lib/onlineDetails";

/** The ••• menu item's name (embre, 26 December), in one place. */
export const PAGE_DETAILS_LABEL = "Extract metadata";

/** Read in the page: its JSON-LD blocks, meta tags and title (and an Amazon page's own parts), capped so a huge page can't flood TBV. */
export const READ_PAGE_DETAILS = `(() => {
  const ld = Array.from(document.querySelectorAll('script[type="application/ld+json"]'))
    .slice(0, 20).map(s => (s.textContent || '').slice(0, 200000));
  const meta = {};
  for (const m of Array.from(document.querySelectorAll('meta[property], meta[name], meta[itemprop]')).slice(0, 400)) {
    const key = (m.getAttribute('property') || m.getAttribute('name') || m.getAttribute('itemprop') || '').toLowerCase().slice(0, 80);
    const value = (m.getAttribute('content') || '').slice(0, 20000);
    if (key && value && !(key in meta)) meta[key] = value;
  }
  const text = (el) => (el && el.textContent || '').replace(/[\\u200e\\u200f\\u00a0]/g, ' ').replace(/\\s+/g, ' ').trim().slice(0, 20000);
  let amazon = null;
  if (/(^|\\.)amazon\\.[a-z.]+$/i.test(location.hostname)) {
    const facts = {};
    for (const li of Array.from(document.querySelectorAll('#detailBullets_feature_div li, #detailBulletsWrapper_feature_div li')).slice(0, 60)) {
      const label = text(li.querySelector('.a-text-bold')).replace(/[:\\s]+$/, '');
      const value = text(li.querySelector('.a-text-bold + span'));
      if (label && value && !(label in facts)) facts[label] = value;
    }
    for (const card of Array.from(document.querySelectorAll('[id^="rpi-attribute-"]')).slice(0, 40)) {
      const key = card.id.replace(/^rpi-attribute-/, '');
      facts['rpi:' + key] = text(card.querySelector('.rpi-attribute-value'));
      facts['rpi-label:' + key] = text(card.querySelector('.rpi-attribute-label'));
    }
    const people = Array.from(document.querySelectorAll('#bylineInfo .author')).slice(0, 20).map((a) => ({
      name: text(a.querySelector('a')),
      role: text(a.querySelector('.contribution')),
    }));
    const picture = document.querySelector('#landingImage, #ebooksImgBlkFront, #imgBlkFront, #main-image');
    let pictures = [];
    try {
      pictures = Object.keys(JSON.parse(picture && picture.getAttribute('data-a-dynamic-image') || '{}'));
    } catch (e) {}
    const big = picture && (picture.getAttribute('data-old-hires') || picture.getAttribute('src'));
    if (big) pictures.unshift(big);
    amazon = {
      title: text(document.querySelector('#productTitle, #ebooksProductTitle')),
      subtitle: text(document.querySelector('#productSubtitle')),
      people,
      series: text(document.querySelector('#seriesBulletWidget_feature_div a, #seriesTitle_feature_div a')),
      description: text(document.querySelector('#bookDescription_feature_div .a-expander-content, #bookDescription_feature_div noscript, #productDescription')),
      pictures: pictures.slice(0, 8),
      facts,
    };
  }
  return JSON.stringify({ ld, meta, title: document.title.slice(0, 300), url: location.href, amazon });
})()`;

export interface PageRead {
  ld: string[];
  meta: Record<string, string>;
  title: string;
  url: string;
  /** An Amazon book page's own parts (it publishes no book data for programs), read only when the person presses Extract metadata. */
  amazon?: AmazonPage | null;
}

export interface AmazonPage {
  title: string;
  subtitle: string;
  people: { name: string; role: string }[];
  series: string;
  description: string;
  pictures: string[];
  /** "Publication date" -> "December 3, 2025" from the details list; "rpi:<key>" and "rpi-label:<key>" from the cards above it. */
  facts: Record<string, string>;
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
  // "December 3, 2025", "3 Dec. 2025": read as the day it says, not shifted by the time zone.
  const parsed = new Date(value.replace(/(\p{L})\./gu, "$1").replace(/(\d)(st|nd|rd|th)\b/g, "$1"));
  if (Number.isNaN(parsed.getTime())) return null;
  const two = (n: number) => String(n).padStart(2, "0");
  return `${parsed.getFullYear()}-${two(parsed.getMonth() + 1)}-${two(parsed.getDate())}`;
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
  if (read.amazon?.title) return foundOnAmazon(read, read.amazon);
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

/** The first fact under any of these names, in the cards or the details list ("Publication date", "Erscheinungstermin"). */
function fact(facts: Record<string, string>, rpi: string[], labels: RegExp): string | null {
  for (const key of rpi) {
    const value = facts[`rpi:${key}`];
    if (value) return value;
  }
  for (const [label, value] of Object.entries(facts)) if (!label.startsWith("rpi") && labels.test(label) && value) return value;
  return null;
}

/**
 * An Amazon book page (embre, 26 December): read only when the person presses
 * Extract metadata on the page they opened. Amazon publishes no book data for
 * programs, so its own parts are read: title, byline, the details list and
 * the cards above it, series line, description and main picture.
 */
export function foundOnAmazon(read: PageRead, page: AmazonPage): Found {
  const authors: string[] = [];
  const narrators: string[] = [];
  for (const person of page.people) {
    const name = plainText(person.name);
    if (!name) continue;
    const role = person.role.toLowerCase();
    const list = /narrat|sprecher|lecteur|reader/.test(role) ? narrators : /author|autor|auteur|autore|writer/.test(role) || !role ? authors : null;
    if (list && !list.includes(name)) list.push(name);
  }
  // "Book 3 of 7: The Wandering Inn", from the series line or its card.
  const seriesLine = page.series || [page.facts["rpi-label:book_details-series"], page.facts["rpi:book_details-series"]].filter(Boolean).join(": ");
  const seriesMatch = seriesLine.match(/^\D*?(\d+(?:\.\d+)?)\D+\d+\s*:\s*(.+)$/) ?? seriesLine.match(/^\D*?(\d+(?:\.\d+)?)\s*:\s*(.+)$/);
  const series = seriesMatch ? plainText(seriesMatch[2]) : plainText(page.facts["rpi:book_details-series"]);
  const published = dateOf(fact(page.facts, ["book_details-publication_date", "book_details-ebook_publication_date"], /^(publication date|release date|erscheinungstermin|date de publication|data di pubblicazione)/i))
    ?? dateOf(page.subtitle.split(/\s[–—-]\s/).pop() ?? null)
    ?? dateOf(fact(page.facts, [], /^(publisher|verlag|éditeur|editore)/i)?.match(/\(([^)]*\d{4})\)\s*$/)?.[1] ?? null);
  const publisher = fact(page.facts, ["book_details-publisher"], /^(publisher|verlag|éditeur|editore)/i)?.replace(/\s*\([^)]*\)\s*$/, "").replace(/;.*$/, "") ?? null;
  const asin = fact(page.facts, [], /^asin$/i);
  const covers = page.pictures
    .map((raw) => coverUrl(raw, read.url))
    .filter((u, i, all): u is string => !!u && all.indexOf(u) === i)
    .slice(0, 8);
  return {
    id: `page:${read.url}`,
    source: "page",
    site: siteName(read.url),
    page: read.url,
    title: page.title,
    subtitle: null,
    authors,
    narrators: narrators.length ? narrators : undefined,
    series,
    seriesIndex: seriesMatch ? seriesMatch[1] : null,
    synopsis: plainText(page.description),
    genres: [],
    publisher: plainText(publisher),
    published,
    language: plainText(fact(page.facts, ["language"], /^(language|sprache|langue|lingua)/i)),
    isbn: isbnOf(fact(page.facts, ["book_details-isbn13", "book_details-isbn10"], /^isbn/i)),
    asin: asin && /^[A-Z0-9]{10}$/i.test(asin.trim()) ? asin.trim().toUpperCase() : null,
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
  return { ld, meta, title: typeof value.title === "string" ? value.title : "", url, ...(isNode(value.amazon) ? { amazon: amazonOf(value.amazon) } : {}) };
}

function amazonOf(value: unknown): AmazonPage | null {
  if (!isNode(value)) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const facts: Record<string, string> = {};
  if (isNode(value.facts)) for (const [k, v] of Object.entries(value.facts)) if (typeof v === "string") facts[k] = v;
  return {
    title: str(value.title),
    subtitle: str(value.subtitle),
    people: Array.isArray(value.people) ? value.people.filter(isNode).map((p) => ({ name: str(p.name), role: str(p.role) })) : [],
    series: str(value.series),
    description: str(value.description),
    pictures: Array.isArray(value.pictures) ? value.pictures.filter((p): p is string => typeof p === "string") : [],
    facts,
  };
}
