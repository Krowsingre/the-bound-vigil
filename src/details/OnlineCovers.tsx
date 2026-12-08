import { useEffect, useRef, useState } from "react";
import { api, isApp } from "../api";
import type { BookPreview, BookCovers } from "../api/types";
import { Icon } from "../components/Icon";
import { previewCover } from "../components/CoverPreview";
import { useToast } from "../components/Toast";
import { SOURCE_NAME, searchOnline } from "../lib/onlineDetails";
import { savedOnlineCover } from "../lib/onlineCover";
import { recoveredSeriesArt, useSeriesNews } from "../library/seriesCheck";
import { isSameOmnibus } from "../library/seriesIdentity";

interface Artwork {
  url: string;
  title: string;
  label: string;
  authors: string[];
}

const coverUrl = (url: string | null) => url?.startsWith("https://") ? url : null;

/** Search only upon request. Saving artwork is separate from choosing a cover or applying metadata. */
export function OnlineCovers({ book, covers, onChanged }: { book: BookPreview; covers: BookCovers; onChanged: () => void }) {
  const toast = useToast();
  useSeriesNews();
  const originals = recoveredSeriesArt(book.id);
  const [results, setResults] = useState<Artwork[] | null>(null);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState<string | null>(null);
  const [saved, setSaved] = useState<Set<string>>(new Set());
  const [error, setError] = useState("");
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  if (!api.addOnlineBookCover) return null;
  const volume = covers.omnibus?.parts.find((p) => p.part === target);
  const title = volume?.title || originals.find((n) => volume && n.position != null && String(n.position) === volume.part)?.title || (target ? "" : book.title);
  const existing: Artwork[] = originals.flatMap((n) => {
    const whole = isSameOmnibus(book, n);
    const part = whole ? undefined : covers.omnibus?.parts.find((p) => n.position != null && String(n.position) === p.part &&
      covers.omnibus?.series.trim().toLowerCase() === n.series.trim().toLowerCase());
    if ((part?.part ?? "") !== target || (covers.omnibus && !whole && !part && n.title !== book.title)) return [];
    const url = coverUrl(n.coverUrl ?? savedOnlineCover(n.title, n.authors));
    return url ? [{ url, title: n.title, label: n.links?.[0]?.site || "Series listing", authors: n.authors }] : [];
  });
  const items = [...new Map([...existing, ...results ?? []].map((r) => [r.url, r])).values()];
  const search = async () => {
    if (!title || busy) return;
    controller.current?.abort();
    const stop = new AbortController();
    controller.current = stop;
    setBusy(true);
    setError("");
    const more = isApp ? (source: Parameters<typeof api.searchDetailsMore>[0], q: { title: string; author: string }) => api.searchDetailsMore(source, q.title, q.author) : undefined;
    try {
      const found = await searchOnline({ title, author: book.authors[0] ?? "", isbn: "" }, stop.signal, more);
      if (!stop.signal.aborted) setResults(found.flatMap((f) => {
        const url = coverUrl(f.coverUrl);
        return url ? [{ url, title: f.title, label: SOURCE_NAME[f.source], authors: f.authors }] : [];
      }));
    } catch (e) {
      if (!stop.signal.aborted) setError(String(e).replace(/^Error: /, ""));
    } finally {
      if (!stop.signal.aborted) setBusy(false);
    }
  };
  const keep = async (item: Artwork) => {
    if (!api.addOnlineBookCover || saving) return;
    const key = `${target}|${item.url}`;
    setSaving(key);
    try {
      await api.addOnlineBookCover(book.id, target, `${item.label} · ${item.title}`, item.url);
      setSaved((previous) => new Set([...previous, key]));
      toast("Added as an alternate cover.");
      onChanged();
    } catch (e) {
      toast(`Couldn't save the alternate cover: ${String(e).replace(/^Error: /, "")}`);
    } finally {
      setSaving(null);
    }
  };
  return <div className="online-covers">
    {covers.omnibus && <label>Look for a cover for <select className="settings-select" value={target} disabled={!!saving}
      onChange={(e) => { controller.current?.abort(); setBusy(false); setError(""); setResults(null); setTarget(e.target.value); }}>
      <option value="">Whole omnibus</option>
      {covers.omnibus.parts.map((part) => <option value={part.part} key={part.part}>Book {part.part}{part.title ? ` · ${part.title}` : ""}</option>)}
    </select></label>}
    <button type="button" className="btn btn-quiet covers-fill" disabled={busy || !title} onClick={() => void search()}>
      <Icon name="search" size={16} /> {busy ? "Looking online…" : "Find covers online"}
    </button>
    {!title && <p className="muted">Name this volume before searching for its cover.</p>}
    {error && <p role="status">{error}</p>}
    {!items.length && results && !busy && <p role="status">No cover artwork found.</p>}
    {items.length > 0 && <ul className="online-cover-list" aria-label="Online cover results">
      {items.map((item) => {
        const key = `${target}|${item.url}`;
        return <li key={item.url}>
          <button type="button" className="online-cover-preview" aria-label={`View cover for ${item.title}`} onClick={() => previewCover(item.url, item.title)}>
            <img src={item.url} loading="lazy" referrerPolicy="no-referrer" alt="" />
          </button>
          <div>
            <strong>{item.title}</strong>
            <span className="muted">{[item.authors.join(", "), item.label].filter(Boolean).join(" · ")}</span>
            <button type="button" className="btn btn-quiet" disabled={!!saving || saved.has(key)} onClick={() => void keep(item)}>
              {saved.has(key) ? "Saved" : saving === key ? "Saving…" : "Save as alternate"}
            </button>
          </div>
        </li>;
      })}
    </ul>}
  </div>;
}
