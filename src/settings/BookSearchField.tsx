// Attunement › Nexus: the site a missing book's "Search on …" looks it up on
// (embre, 3 December). Any site's search address, %s where the words go;
// Audible's to start, and nothing else built in.

import { useEffect, useState } from "react";
import { DEFAULT_BOOK_SEARCH, writeBrowserPrefs } from "../browse/browserPrefs";
import { useToast } from "../components/Toast";

export function BookSearchField({ value, className = "" }: { value: string; className?: string }) {
  const toast = useToast();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    const typed = text.trim();
    if (!typed) return setText(value);
    const address = /^https?:\/\//i.test(typed) ? typed : `https://${typed}`;
    try {
      new URL(address.split("%s").join("x"));
    } catch {
      toast("That isn't a web address.");
      return setText(value);
    }
    if (address !== value) {
      writeBrowserPrefs({ bookSearch: address });
      toast("Missing books are searched there now.");
    }
  };
  return (
    <span className={`book-search-field ${className}`}>
      <input
        className="attune-input"
        type="url"
        spellCheck={false}
        value={text}
        aria-label="Missing book search"
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      />
      <button
        type="button"
        className="btn btn-quiet"
        disabled={value === DEFAULT_BOOK_SEARCH}
        onClick={() => (writeBrowserPrefs({ bookSearch: DEFAULT_BOOK_SEARCH }), toast("Missing books are searched on Audible again."))}
      >
        Use Audible
      </button>
    </span>
  );
}
