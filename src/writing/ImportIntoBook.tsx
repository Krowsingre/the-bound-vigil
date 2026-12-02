// Import into this book (embre, 2 December): an outside document (EPUB, Word, text
// and the like; never PDF) comes in whole, as one new page of the body, at the
// place picked. Split page cuts it up afterwards if it should be several.

import { useRef, useState } from "react";
import type { WritingChapter } from "../api/types";
import { Icon } from "../components/Icon";
import { bookOrder } from "./epub";
import { IMPORT_ACCEPT, readDocument, splitChapters } from "./importDoc";

/** Where the new page goes: just after `after`, in this role and section. */
export interface ImportPlace {
  after: string | null;
  part: string | null;
}

export interface ImportedPage {
  title: string;
  body: string;
}

export function ImportIntoBook({
  chapters,
  freeOrder,
  labels,
  current,
  onImport,
  onClose,
}: {
  chapters: WritingChapter[];
  freeOrder: boolean;
  labels: Map<string, string>;
  /** The page open now: the new one goes after it to start with. */
  current: string | null;
  onImport: (page: ImportedPage, place: ImportPlace) => Promise<void>;
  onClose: () => void;
}) {
  const partIds = new Set(chapters.filter((c) => c.role === "part").map((c) => c.id));
  const partOf = (c: WritingChapter) => (c.part && partIds.has(c.part) ? c.part : null);
  const name = (c: WritingChapter) => c.title || labels.get(c.id) || "Untitled";
  // Only the body: after any of its pages, or at the start of one of its sections.
  const places = bookOrder(chapters, freeOrder).flatMap((c): { key: string; label: string; place: ImportPlace }[] =>
    c.role === "part"
      ? [{ key: `start:${c.id}`, label: `At the start of ${name(c)}`, place: { after: c.id, part: c.id } }]
      : (c.role ?? "chapter") === "chapter"
        ? [{ key: c.id, label: `After ${name(c)}`, place: { after: c.id, part: partOf(c) } }]
        : [],
  );
  const options = places.length ? places : [{ key: "body", label: "In the body", place: { after: null, part: null } }];
  const [where, setWhere] = useState(() => (options.some((o) => o.key === current) ? current! : options[options.length - 1].key));
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);

  const run = async () => {
    if (!file) return;
    setBusy(true);
    setError(null);
    try {
      const doc = await readDocument(file);
      // The whole text as one page.
      const [page] = splitChapters(doc.html, "none", doc.title);
      if (!page.words && !/<img/i.test(page.body)) throw new Error("There's no text in this file to bring in.");
      await onImport({ title: doc.title, body: page.body }, (options.find((o) => o.key === where) ?? options[0]).place);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  };

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div className="dialog writing-dialog" role="dialog" aria-label="Import into this book" onKeyDown={(e) => e.key === "Escape" && !busy && onClose()}>
        <h2>Import into this book</h2>
        <p className="muted">The whole document comes in as one new page. Split page cuts it into more afterwards. EPUB, Word, OpenDocument, RTF, text and Markdown.</p>
        <input ref={picker} type="file" hidden accept={IMPORT_ACCEPT} onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        <div className="field">
          <span>Document</span>
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => picker.current?.click()}>
            <Icon name="importFile" size={16} /> {file ? file.name : "Choose a file…"}
          </button>
        </div>
        <label className="field">
          <span>Where it goes</span>
          <select className="settings-select" value={where} disabled={busy} onChange={(e) => setWhere(e.target.value)}>
            {options.map((o) => (
              <option key={o.key} value={o.key}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className="btn btn-primary" disabled={busy || !file} onClick={() => void run()}>
            {busy ? "Importing…" : "Import"}
          </button>
        </div>
      </div>
    </div>
  );
}
