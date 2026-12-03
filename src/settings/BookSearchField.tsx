// Attunement › Nexus: the site a missing book's "Search on …" looks it up on
// (embre, 3 December). Any site's search address, %s where the words go.
// Nothing is built in: empty until set, and emptying it takes Search away.

import { useEffect, useState } from "react";
import { writeBrowserPrefs } from "../browse/browserPrefs";
import { useToast } from "../components/Toast";

export function BookSearchField({ value, className = "" }: { value: string; className?: string }) {
  const toast = useToast();
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  const save = () => {
    const typed = text.trim();
    if (!typed) {
      if (value) {
        writeBrowserPrefs({ bookSearch: "" });
        toast("Missing books have no Search now.");
      }
      return;
    }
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
        placeholder="https://example.com/search?q=%s"
        onChange={(e) => setText(e.target.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      />
    </span>
  );
}
