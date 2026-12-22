// Attunement › Nexus: the searches a missing book's "Search on …" can use
// (embre, 3 December). Each is a site's search address with %s where the
// title and author go; the radio marks the one in use. Hardcover's is there to
// start, and any of them can be edited or deleted.

import { useState } from "react";
import { bookSearchSite, writeBrowserPrefs, type BrowserPrefs } from "../browse/browserPrefs";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { NOT_AN_ADDRESS, webAddress } from "../lib/webAddress";

/** What was typed as a search address, or null when it isn't one. */
function addressFrom(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  const address = webAddress(text);
  return address && bookSearchSite(address) ? address : null;
}

export function BookSearches({ prefs }: { prefs: Pick<BrowserPrefs, "bookSearches" | "bookSearch"> }) {
  const toast = useToast();
  const { bookSearches: list, bookSearch: chosen } = prefs;
  // The row being edited (its index), or "new" for one being added.
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState("");

  const start = (which: number | "new") => {
    setEditing(which);
    setDraft(which === "new" ? "" : list[which]);
  };
  const save = () => {
    const address = addressFrom(draft);
    if (!address) return toast(NOT_AN_ADDRESS);
    if (list.some((a, i) => a === address && i !== editing)) return toast("That search is already on the list.");
    if (editing === "new") {
      // The first search added to an empty list is the one used.
      writeBrowserPrefs({ bookSearches: [...list, address], bookSearch: chosen || address });
    } else if (editing !== null) {
      const was = list[editing];
      writeBrowserPrefs({ bookSearches: list.map((a, i) => (i === editing ? address : a)), bookSearch: chosen === was ? address : chosen });
    }
    setEditing(null);
  };
  const remove = (index: number) => {
    const gone = list[index];
    const left = list.filter((_, i) => i !== index);
    writeBrowserPrefs({ bookSearches: left, bookSearch: chosen === gone ? left[0] ?? "" : chosen });
    if (editing === index) setEditing(null);
  };

  const editor = (
    <span className="book-search-edit">
      <input
        className="attune-input"
        inputMode="url"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus
        value={draft}
        aria-label="Search address"
        placeholder="https://example.com/search?q=%s"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setEditing(null);
        }}
      />
      <button type="button" className="btn btn-primary btn-small" onClick={save}>
        Save
      </button>
      <button type="button" className="btn btn-quiet btn-small" onClick={() => setEditing(null)}>
        Cancel
      </button>
    </span>
  );

  return (
    <div className="book-searches">
      {list.length === 0 && editing !== "new" && <p className="muted book-search-none">No searches, so missing books have no Search.</p>}
      <ul className="book-search-list" role="radiogroup" aria-label="Missing book search">
        {list.map((address, i) => (
          <li key={address} className="book-search-row">
            {editing === i ? (
              editor
            ) : (
              <>
                <label className="book-search-pick">
                  <input type="radio" name="book-search" checked={address === chosen} onChange={() => writeBrowserPrefs({ bookSearch: address })} />
                  <span className="book-search-text">
                    <span className="book-search-site">{bookSearchSite(address)}</span>
                    <span className="book-search-address">{address}</span>
                  </span>
                </label>
                <button type="button" className="icon-btn" aria-label={`Edit ${bookSearchSite(address)}`} title="Edit" onClick={() => start(i)}>
                  <Icon name="edit" size={16} />
                </button>
                <button type="button" className="icon-btn" aria-label={`Delete ${bookSearchSite(address)}`} title="Delete" onClick={() => remove(i)}>
                  <Icon name="trash" size={16} />
                </button>
              </>
            )}
          </li>
        ))}
        {editing === "new" && <li className="book-search-row">{editor}</li>}
      </ul>
      {editing !== "new" && (
        <button type="button" className="btn btn-quiet btn-small book-search-add" onClick={() => start("new")}>
          <Icon name="plus" size={14} /> Add a search
        </button>
      )}
    </div>
  );
}
