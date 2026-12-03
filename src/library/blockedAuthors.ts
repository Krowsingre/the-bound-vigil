// Blocked authors (embre, 2 December): imports leave out new books by them.
// A synced kept list (src/lib/keptStore.ts); the import itself reads it from
// the library (tbv-core library.rs blocked_authors), so a change is sent
// there straight away.
import { useEffect, useState } from "react";
import { keptNow } from "../lib/keptStore";
import type { MenuEntry } from "../components/Menu";

const KEY = "tbv.blocked.authors";
const EVENT = "tbv:blocked-authors";

/** Case, punctuation and word order don't matter: "Stoker, Bram" is "bram stoker". */
export function authorBlockKey(name: string): string {
  return name
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
    .sort()
    .join(" ");
}

export function blockedAuthors(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(raw) ? raw.filter((a): a is string => typeof a === "string") : [];
  } catch {
    return [];
  }
}

function save(list: string[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Unavailable: nothing kept.
  }
  window.dispatchEvent(new Event(EVENT));
  void keptNow().catch(() => undefined);
}

/** The blocked list as keys, read again only when the saved list changes (book menus ask per card). */
let blockedKeys: { raw: string | null; keys: Set<string> } | null = null;
export function isAuthorBlocked(name: string): boolean {
  const key = authorBlockKey(name);
  if (!key) return false;
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Unavailable: nothing blocked.
  }
  if (blockedKeys?.raw !== raw) blockedKeys = { raw, keys: new Set(blockedAuthors().map(authorBlockKey)) };
  return blockedKeys.keys.has(key);
}

/** Adds an author; false when the name is empty or already there. */
export function blockAuthor(name: string): boolean {
  const clean = name.trim().replace(/\s+/g, " ");
  if (!authorBlockKey(clean) || isAuthorBlocked(clean)) return false;
  save([...blockedAuthors(), clean].sort((a, b) => a.localeCompare(b)));
  return true;
}

export function unblockAuthor(name: string) {
  const key = authorBlockKey(name);
  save(blockedAuthors().filter((a) => authorBlockKey(a) !== key));
}

export function useBlockedAuthors(): string[] {
  const [list, setList] = useState(blockedAuthors);
  useEffect(() => {
    const again = () => setList(blockedAuthors());
    window.addEventListener(EVENT, again);
    window.addEventListener("storage", again);
    return () => {
      window.removeEventListener(EVENT, again);
      window.removeEventListener("storage", again);
    };
  }, []);
  return list;
}

/**
 * A book's menu: Ignore author (embre, 3 December), so imports leave out new books by
 * them, or Stop ignoring. With several authors, each of the first three. `ignored` runs
 * after an author is ignored, to ask about the book itself.
 */
export function blockMenu(book: { authors: string[] }, ignored: (name: string) => void): MenuEntry | null {
  const authors = book.authors.filter((a) => authorBlockKey(a)).slice(0, 3);
  if (!authors.length) return null;
  const entry = (name: string, many: boolean): MenuEntry =>
    isAuthorBlocked(name)
      ? { label: many ? `Stop ignoring ${name}` : "Stop ignoring author", icon: "shield", hint: many ? undefined : name, onSelect: () => unblockAuthor(name) }
      : { label: many ? name : "Ignore author", icon: "shield", hint: many ? undefined : name, onSelect: () => void (blockAuthor(name) && ignored(name)) };
  return authors.length === 1 ? entry(authors[0], false) : { label: "Ignore author", icon: "shield", submenu: authors.map((a) => entry(a, true)) };
}
