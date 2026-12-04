// Two people with one name (embre, 4 December): "These are two different
// people". Opened from a book's menu, it lists every book with that author's
// name, and the ones ticked are by the same person as this book. As Kindle,
// Apple Books and Goodreads do, they're told apart by a hidden identity
// (author_people.rs): both still show as the same name, but filtering by the
// author from one of their books shows only that person's books.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { AuthorBook, BookPreview } from "../api/types";
import { Dialog } from "../components/Dialog";
import { useToast } from "../components/Toast";

interface Ask {
  book: BookPreview;
  name: string;
  after?: () => void;
}

let listener: ((ask: Ask) => void) | null = null;

/** Offered where the core can tell people apart (not the web version). */
export const canSeparateAuthors = () => !!api.authorBooks && !!api.separateAuthor;

/** Asks which books with this author's name are by the same person as `book`. */
export function askSeparateAuthor(book: BookPreview, name: string, after?: () => void) {
  listener?.({ book, name, after });
}

/** The Archive filter for the person this book means by the name: only their books. */
export async function authorFilterOf(book: BookPreview, name: string): Promise<string> {
  try {
    return (await api.authorFilter?.(book.id, name)) ?? name;
  } catch {
    return name;
  }
}

function SeparateAuthor({ ask, onClose }: { ask: Ask; onClose: () => void }) {
  const toast = useToast();
  const [books, setBooks] = useState<AuthorBook[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let current = true;
    api.authorBooks!(ask.name).then(
      (list) => {
        if (!current) return;
        setBooks(list);
        // Ticked to start: the books already said to be this book's person, when they've been told apart.
        const mine = list.find((b) => b.id === ask.book.id)?.person ?? null;
        setChosen(new Set(mine === null ? [ask.book.id] : list.filter((b) => b.person === mine).map((b) => b.id)));
      },
      (e: unknown) => current && setProblem(String(e)),
    );
    return () => {
      current = false;
    };
  }, [ask.name, ask.book.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const others = books?.filter((b) => b.id !== ask.book.id) ?? [];
  const toggle = (id: string) => {
    const next = new Set(chosen);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setChosen(next);
  };
  const save = async () => {
    if (!books) return;
    setSaving(true);
    try {
      const after = await api.separateAuthor!(ask.name, ask.book.id, [...chosen].filter((id) => id !== ask.book.id));
      const apart = new Set(after.map((b) => b.person ?? "")).size;
      toast(apart > 1 ? `${ask.name}: told apart. Their books show only with the right person now.` : `${ask.name}: one person again.`);
      ask.after?.();
      onClose();
    } catch (e) {
      setProblem(String(e));
      setSaving(false);
    }
  };
  return (
    <Dialog
      as="form"
      className="dialog author-people-dialog"
      aria-label="Different people, same name"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onClose={() => !saving && onClose()}
    >
      <h2>Different people, same name</h2>
      <p className="muted dialog-lede">
        Tick the books by the same {ask.name} as “{ask.book.title}”. The others stay with the other {ask.name}. Both still show as “{ask.name}”, but
        Go to › Author from a book shows only that person's books.
      </p>
      {books === null && !problem && <p className="muted">Finding their books…</p>}
      {books !== null && others.length === 0 && <p className="muted">“{ask.book.title}” is the only book with this name in your library.</p>}
      {others.length > 0 && (
        <ul className="author-people-list">
          <li>
            <label className="author-people-row is-this">
              <input type="checkbox" checked disabled />
              <span>{ask.book.title}</span>
              <span className="muted">This book</span>
            </label>
          </li>
          {others.map((b) => (
            <li key={b.id}>
              <label className="author-people-row">
                <input type="checkbox" checked={chosen.has(b.id)} onChange={() => toggle(b.id)} />
                <span>{b.title}</span>
              </label>
            </li>
          ))}
        </ul>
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
        <button type="submit" className="btn btn-primary" disabled={saving || !books || others.length === 0}>
          {saving ? "Saving…" : "Save"}
        </button>
      </div>
    </Dialog>
  );
}

/** Shows the dialog wherever it's asked for. Mounted once, in App. */
export function AuthorPeopleHost({ onChanged }: { onChanged: () => void }) {
  const [ask, setAsk] = useState<Ask | null>(null);
  useEffect(() => {
    listener = setAsk;
    return () => {
      listener = null;
    };
  }, []);
  return ask ? <SeparateAuthor key={`${ask.book.id}|${ask.name}`} ask={{ ...ask, after: () => { ask.after?.(); onChanged(); } }} onClose={() => setAsk(null)} /> : null;
}
