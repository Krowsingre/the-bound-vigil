// Open online (embre, 26 December): from a book's info (and a watched book's
// ••• menu), tick one, several or all of the sources on Attunement › Nexus ›
// Metadata / services providers; each opens in its own Nexus tab, and every
// tab remembers the book, so Extract metadata goes straight to it.
//
// Extract metadata on a watched book's tab: the release date the page gives,
// shown to be checked or changed before it's kept.

import { useState } from "react";
import { isAndroid, isApp } from "../api";
import { Dialog } from "../components/Dialog";
import { openAllInNexus } from "../browse/discoverQueue";
import { authorLine } from "../lib/format";
import { openAttunement } from "../lib/openAttunement";
import { bookAddress, isAmazon, kindOf, PROVIDER_NAME, searchSite } from "../lib/providers";
import type { Found } from "../lib/onlineDetails";
import { useProviders } from "../settings/ProvidersList";
import { dateWords, fillWatched, titleKey, watchStatus, type WatchedTitle } from "../library/watchList";
import type { OnlineTarget } from "./openDetails";

/** The sources ticked last time, on this device. */
const PICKED_KEY = "tbv.openOnline.picked";

/** Whether this device can open books online: Nexus is in the app on computers, iPhone and iPad. */
export const canOpenOnline = () => isApp && !isAndroid;

/** A source's name on the list: the service's own name where TBV knows it, else its site. */
export function sourceName(address: string): string {
  const kind = kindOf(address);
  if (kind) return PROVIDER_NAME[kind];
  if (isAmazon(address)) return "Amazon";
  return searchSite(address) ?? address;
}

function lastPicked(): string[] | null {
  try {
    const saved = JSON.parse(localStorage.getItem(PICKED_KEY) ?? "null") as unknown;
    return Array.isArray(saved) ? saved.filter((a): a is string => typeof a === "string") : null;
  } catch {
    return null;
  }
}

/** The pages to open: one per ticked source, in the list's order. */
export function onlineAddresses(entries: string[], ticked: Set<string>, target: Pick<OnlineTarget, "title" | "authors" | "asin">): string[] {
  const by = authorLine(target.authors);
  const words = by ? `${target.title} ${by}` : target.title;
  return entries.filter((e) => ticked.has(e)).map((e) => bookAddress(e, { words, asin: target.asin }));
}

export function OpenOnlineDialog({ target, onClose }: { target: OnlineTarget; onClose: () => void }) {
  const { entries } = useProviders();
  // Last time's ticks where they're still on the list; the first time, all of them.
  const [ticked, setTicked] = useState<Set<string>>(() => {
    const last = lastPicked()?.filter((a) => entries.includes(a));
    return new Set(last?.length ? last : entries);
  });
  const all = entries.length > 0 && entries.every((e) => ticked.has(e));
  const toggle = (address: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(address);
    else next.delete(address);
    setTicked(next);
  };
  const open = () => {
    const chosen = entries.filter((e) => ticked.has(e));
    if (!chosen.length) return;
    try {
      localStorage.setItem(PICKED_KEY, JSON.stringify(chosen));
    } catch {
      // Ticked afresh next time.
    }
    openAllInNexus(onlineAddresses(entries, ticked, target), target.book);
    onClose();
  };
  const count = entries.filter((e) => ticked.has(e)).length;
  const by = authorLine(target.authors);
  return (
    <Dialog className="dialog open-online-dialog" aria-label="Open online" onClose={onClose}>
      <h2>Open online</h2>
      <p className="muted">
        {target.title}
        {by ? ` by ${by}` : ""}. Each source opens in its own Nexus tab, and the tab remembers this book for Extract metadata.
      </p>
      <label className="open-online-row open-online-all">
        <input type="checkbox" checked={all} onChange={(e) => setTicked(new Set(e.target.checked ? entries : []))} />
        <span>All sources</span>
      </label>
      <div className="open-online-list" role="group" aria-label="Sources">
        {entries.map((address) => (
          <label key={address} className="open-online-row">
            <input type="checkbox" checked={ticked.has(address)} onChange={(e) => toggle(address, e.target.checked)} />
            <span>{sourceName(address)}</span>
            <span className="muted open-online-site">{searchSite(address)}</span>
          </label>
        ))}
      </div>
      <div className="dialog-actions">
        <button
          type="button"
          className="btn btn-quiet open-online-change"
          onClick={() => {
            onClose();
            openAttunement("browser");
          }}
        >
          Add or change sources
        </button>
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" disabled={!count} onClick={open}>
          {count > 1 ? `Open ${count} tabs` : "Open"}
        </button>
      </div>
    </Dialog>
  );
}

const DATE = /^(\d{4})(?:-(\d{2})(?:-(\d{2}))?)?$/;

/** A real date as the details keep it: "2027-03-04", "2027-03" or "2027" (never 2026-02-31). */
export function realCalendarDate(typed: string): boolean {
  const m = typed.match(DATE);
  if (!m) return false;
  const [y, mo, d] = [Number(m[1]), m[2] ? Number(m[2]) : 1, m[3] ? Number(m[3]) : 1];
  if (mo < 1 || mo > 12 || d < 1) return false;
  const at = new Date(Date.UTC(y, mo - 1, d));
  return at.getUTCMonth() === mo - 1 && at.getUTCDate() === d;
}

/** Extract metadata for a watched book: the page's release date, checked or changed, and the page kept as its link. */
export function WatchFromPage({ book, found, onClose }: { book: WatchedTitle; found: Found; onClose: () => void }) {
  const [date, setDate] = useState(found.published ?? "");
  const [keepLink, setKeepLink] = useState(!!found.page);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // The page may be for another book of the same author: said, not stopped.
  const other = titleKey(found.title) !== titleKey(book.title) && !titleKey(found.title).includes(titleKey(book.title));
  const save = async () => {
    const typed = date.trim();
    if (typed && !realCalendarDate(typed)) return setError("Type the date as 2027-03-04, 2027-03 or 2027.");
    setSaving(true);
    const kept = await fillWatched(book.key, { date: typed || null, link: keepLink ? found.page ?? null : null });
    setSaving(false);
    if (!kept) return setError("This book isn't watched any more.");
    onClose();
  };
  return (
    <Dialog as="form" className="dialog watch-page-dialog" aria-label="Extract metadata" onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}>
      <h2>Extract metadata</h2>
      <p className="muted">
        {book.title}
        {book.author ? ` by ${book.author}` : ""}, a watched book. Now: {watchStatus(book)}.
      </p>
      {other && <p className="watch-page-other">This page is for “{found.title}”. Check it's the right book before saving.</p>}
      <label className="watch-page-field">
        <span>Release date</span>
        <input
          value={date}
          autoFocus
          placeholder="2027-03-04"
          inputMode="numeric"
          onChange={(e) => {
            setDate(e.target.value);
            setError(null);
          }}
        />
        <span className="muted">
          {found.published ? `${found.site} says ${dateWords(found.published)}.` : `${found.site} gives no date. Type one, or leave it empty.`} A date kept here stays,
          whatever a later check finds.
        </span>
      </label>
      {found.page && (
        <label className="open-online-row">
          <input type="checkbox" checked={keepLink} onChange={(e) => setKeepLink(e.target.checked)} />
          <span>Keep this page as its link</span>
        </label>
      )}
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving}>
          Save
        </button>
      </div>
    </Dialog>
  );
}
