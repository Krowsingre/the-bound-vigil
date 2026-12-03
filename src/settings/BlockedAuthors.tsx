// Attune › Management › Ignored authors (embre, 2 December; renamed 3 December): imports leave out
// new books by these authors; the Imports page lists each one with Add anyway.
import { useState } from "react";
import { blockAuthor, unblockAuthor, useBlockedAuthors } from "../library/blockedAuthors";
import { AtSection } from "./attune";

export function BlockedAuthorsSection() {
  const list = useBlockedAuthors();
  const [name, setName] = useState("");
  const add = () => {
    if (blockAuthor(name)) setName("");
  };
  return (
    <AtSection
      id="blocked"
      title="Ignored authors"
      info="Imports leave out new books by these authors, and the Imports page lists each one with Add anyway. Books already in your Archive stay. The list is the same on all your devices."
    >
      <form
        className="blocked-authors-add"
        onSubmit={(e) => {
          e.preventDefault();
          add();
        }}
      >
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Author's name" aria-label="Author to ignore" />
        <button type="submit" className="btn" disabled={!name.trim()}>
          Ignore
        </button>
      </form>
      {list.length === 0 ? (
        <p className="settings-row-hint">No ignored authors. You can also ignore one from a book's menu.</p>
      ) : (
        <ul className="deleted-books-list blocked-authors-list">
          {list.map((author) => (
            <li key={author} className="deleted-books-item">
              <span className="blocked-authors-name">{author}</span>
              <button type="button" className="btn btn-quiet btn-small" onClick={() => unblockAuthor(author)}>
                Stop ignoring
              </button>
            </li>
          ))}
        </ul>
      )}
    </AtSection>
  );
}
