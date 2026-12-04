// Edit author (embre, 4 December): how an author's name sorts ("Sorted as",
// surname first) and who they're the same person as (pen names and other
// spellings). Both are kept per name, synced, and used wherever TBV sorts or
// compares authors (author_names.rs). Nothing is written into book files.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { AuthorName } from "../api/types";
import { Dialog } from "../components/Dialog";
import { useToast } from "../components/Toast";
import { SuggestInput, useSuggestions } from "../details/Suggest";

let listener: ((name: string) => void) | null = null;

/** Offered where the core keeps authors' names (not the web version). */
export const canEditAuthor = () => !!api.authorName && !!api.setAuthorName;

/** Opens Edit author for this name. */
export function askEditAuthor(name: string) {
  listener?.(name);
}

const SORT_FROM: Record<AuthorName["sortFrom"], string> = {
  set: "Set by you.",
  book: "From the book's own details.",
  guess: "TBV's guess. Change it if it's wrong.",
};

function EditAuthor({ name, onClose, onChanged }: { name: string; onClose: () => void; onChanged: () => void }) {
  const toast = useToast();
  const authors = useSuggestions("authors");
  const [saved, setSaved] = useState<AuthorName | null>(null);
  const [sortAs, setSortAs] = useState("");
  const [sameAs, setSameAs] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.authorName!(name).then(
      (found) => {
        if (!current) return;
        setSaved(found);
        setSortAs(found.sortAs);
        setSameAs(found.sameAs ?? "");
      },
      (e: unknown) => current && setProblem(String(e)),
    );
    return () => {
      current = false;
    };
  }, [name]);
  const save = async () => {
    if (!saved) return;
    setSaving(true);
    try {
      // Unchanged from the guess: left as a guess, so it follows the name.
      const sort = sortAs.trim() && !(saved.sortFrom === "guess" && sortAs.trim() === saved.sortAs) ? sortAs.trim() : null;
      const after = await api.setAuthorName!(name, sort, sameAs.trim() || null);
      toast(after.sameAs ? `${name} is now the same person as ${after.sameAs}.` : `Saved ${name}.`);
      onChanged();
      onClose();
    } catch (e) {
      setProblem(String(e));
      setSaving(false);
    }
  };
  const others = authors.filter((a) => a.trim().toLowerCase() !== name.trim().toLowerCase());
  return (
    <Dialog
      as="form"
      className="dialog edit-author-dialog"
      aria-label="Edit author"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onClose={() => !saving && onClose()}
    >
      <h2>Edit author</h2>
      <p className="edit-author-name">{name}</p>
      {saved === null && !problem && <p className="muted">Reading…</p>}
      {saved && (
        <>
          <label className="field">
            <span>Sorted as</span>
            <input
              value={sortAs}
              placeholder="Surname, First names"
              onChange={(e) => {
                setSortAs(e.target.value);
                setProblem(null);
              }}
            />
            <small className="muted">{sortAs.trim() === saved.sortAs ? SORT_FROM[saved.sortFrom] : "Surname first, like “Le Guin, Ursula K.”. Leave it empty for TBV's guess."}</small>
          </label>
          <label className="field">
            <span>Same person as</span>
            <SuggestInput
              value={sameAs}
              onChange={(v) => {
                setSameAs(v);
                setProblem(null);
              }}
              all={others}
              placeholder="Nobody else"
              label="Same person as"
            />
            <small className="muted">For a pen name or another spelling: their books count as that author's everywhere, and sort with them.</small>
          </label>
          {saved.alsoAs.length > 0 && (
            <div className="field">
              <span>Also writes as</span>
              <p className="edit-author-also">{saved.alsoAs.join(", ")}</p>
            </div>
          )}
        </>
      )}
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose} disabled={saving}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={saving || !saved}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </Dialog>
  );
}

/** Shows Edit author wherever it's asked for. Mounted once, in App. */
export function EditAuthorHost({ onChanged }: { onChanged: () => void }) {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    listener = setName;
    return () => {
      listener = null;
    };
  }, []);
  return name ? <EditAuthor key={name} name={name} onClose={() => setName(null)} onChanged={onChanged} /> : null;
}
