// Covers for books that aren't in the library: Missing from your library,
// Coming soon and Suggested reading (embre, 4 December: "the book covers ...
// if available, should be visible"). Their sources often list a book with no
// picture (Wikidata and the ISFDB never have one), so one is looked for on
// Hardcover, then Open Library, then Google Books (those of them on the
// providers list in Attunement › Nexus), by title and author only. What's found
// is kept on this device; a book with none is asked about again after a week.

import { useEffect, useState } from "react";
import { api, isApp } from "../api";
import { readProviders, uses } from "./providers";

const KEY = "tbv.covers.online";
const NONE_AGAIN_MS = 7 * 24 * 60 * 60 * 1000;
const REST_MS = 250;

type Kept = Record<string, { url: string | null; at: number }>;

let kept: Kept | null = null;
function load(): Kept {
  if (kept) return kept;
  try {
    kept = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Kept;
  } catch {
    kept = {};
  }
  return kept;
}
function save() {
  try {
    localStorage.setItem(KEY, JSON.stringify(kept ?? {}));
  } catch {
    // A full store only means looking again next time.
  }
}

const fold = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** "Dune: Deluxe Edition" is Dune, for asking. */
const mainTitle = (title: string) => title.split(/\s*[:(]/)[0].trim() || title;
export const coverKey = (title: string, authors: string[]) => `${fold(title)}|${fold(authors[0] ?? "")}`;

/** The same title, near enough: one holds the other once punctuation is gone. */
const sameTitle = (a: string, b: string) => {
  const [x, y] = [fold(mainTitle(a)), fold(mainTitle(b))];
  return !!x && !!y && (x === y || x.startsWith(y) || y.startsWith(x));
};

async function fromOpenLibrary(title: string, author: string): Promise<string | null> {
  const params = new URLSearchParams({ title: mainTitle(title), limit: "5", fields: "title,cover_i" });
  if (author) params.set("author", author);
  const res = await fetch(`https://openlibrary.org/search.json?${params}`);
  if (!res.ok) throw new Error(String(res.status));
  const data = (await res.json()) as { docs?: { title?: string; cover_i?: number }[] };
  const doc = (data.docs ?? []).find((d) => d.cover_i && d.title && sameTitle(d.title, title));
  return doc ? `https://covers.openlibrary.org/b/id/${doc.cover_i}-M.jpg` : null;
}

/** Undefined when Hardcover wasn't asked (not connected), so a miss there isn't kept. */
async function fromHardcover(title: string, author: string): Promise<string | null | undefined> {
  if (!isApp || !(await api.hardcoverStatus()).username) return undefined;
  const found = await api.searchDetailsMore("hardcover", mainTitle(title), author);
  return found.find((f) => f.coverUrl && sameTitle(f.title, title))?.coverUrl ?? null;
}

async function fromGoogle(title: string, author: string): Promise<string | null> {
  const key = readProviders().googleKey;
  const q = `intitle:"${mainTitle(title)}"${author ? ` inauthor:"${author}"` : ""}`;
  const res = await fetch(`https://www.googleapis.com/books/v1/volumes?${new URLSearchParams({ q, maxResults: "5", ...(key ? { key } : {}) })}`);
  if (!res.ok) throw new Error(String(res.status));
  const data = (await res.json()) as { items?: { volumeInfo?: { title?: string; imageLinks?: { thumbnail?: string } } }[] };
  const item = (data.items ?? []).find((i) => i.volumeInfo?.imageLinks?.thumbnail && i.volumeInfo.title && sameTitle(i.volumeInfo.title, title));
  return item?.volumeInfo?.imageLinks?.thumbnail?.replace("http://", "https://") ?? null;
}

// One look at a time, so a long row doesn't send dozens at once.
const asked = new Map<string, Promise<string | null>>();
let queue: Promise<unknown> = Promise.resolve();

function look(title: string, authors: string[]): Promise<string | null> {
  const key = coverKey(title, authors);
  const had = asked.get(key);
  if (had) return had;
  const author = authors[0] ?? "";
  const found = (queue = queue
    .catch(() => undefined)
    .then(async () => {
      let url: string | null = null;
      let reached = false;
      const providers = readProviders();
      const sources = [
        fromHardcover,
        ...(uses("openlibrary", providers) ? [fromOpenLibrary] : []),
        ...(uses("google", providers) ? [fromGoogle] : []),
      ];
      for (const source of sources) {
        try {
          const answer = await source(title, author);
          if (answer === undefined) continue;
          url = answer;
          reached = true;
          if (url) break;
        } catch {
          // Offline or refused: the next source, and nothing kept unless one answered.
        }
      }
      if (reached) {
        load()[key] = { url, at: Date.now() };
        save();
      }
      await new Promise((r) => setTimeout(r, REST_MS));
      return url;
    })) as Promise<string | null>;
  // Only while it's being asked: after that the kept answer decides when to ask again.
  asked.set(key, found);
  void found.finally(() => asked.delete(key));
  return found;
}

/** What's kept for this book: a cover, "none" when no source had one lately, or nothing yet. */
function keptCover(key: string): string | null | undefined {
  const k = load()[key];
  if (!k) return undefined;
  if (!k.url && Date.now() - k.at > NONE_AGAIN_MS) return undefined;
  return k.url;
}

/** Previously discovered artwork, without starting a provider lookup. */
export const savedOnlineCover = (title: string, authors: string[]): string | null => keptCover(coverKey(title, authors)) ?? null;

/**
 * The book's own cover when it has one, else one found online (null while
 * looking, or when there's none). `skip` leaves it alone, as for a book in
 * the library, which has its own.
 */
export function useOnlineCover(title: string, authors: string[], own: string | null | undefined, skip = false): string | null {
  const key = coverKey(title, authors);
  const [found, setFound] = useState<string | null>(() => (own ? null : keptCover(key) ?? null));
  useEffect(() => {
    if (own || skip || !title.trim()) return;
    const had = keptCover(key);
    if (had !== undefined) {
      setFound(had);
      return;
    }
    let live = true;
    void look(title, authors).then((url) => live && setFound(url));
    return () => {
      live = false;
    };
    // authors[0] is all that's asked about.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, own, skip]);
  return own || found;
}
