// Attune › Management › Ignored (embre, 2 December; renamed 3 December; page redesigned from
// embre's picture, 10 December): imports leave out new books by these authors; the Imports
// page lists each one with Add anyway.
import { useState } from "react";
import { Icon } from "../components/Icon";
import { SearchBox } from "../components/SearchBox";
import { blockAuthor, unblockAuthor, useBlockedAuthors } from "../library/blockedAuthors";
import { AtPageHead, AtSection, usePhone } from "./attune";

/** The box to add an author, and its button. */
function AddAuthor({ className }: { className: string }) {
  const [name, setName] = useState("");
  return (
    <form
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        if (blockAuthor(name)) setName("");
      }}
    >
      <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Author's name" aria-label="Author to ignore" />
      <button type="submit" className="btn btn-primary" disabled={!name.trim()}>
        Ignore author
      </button>
    </form>
  );
}

/** The phone's section (and the older Library tab). */
export function BlockedAuthorsSection() {
  const list = useBlockedAuthors();
  return (
    <AtSection
      id="blocked"
      title="Ignored authors"
      info="Imports leave out new books by these authors, and the Imports page lists each one with Add anyway. Books already in your Archive stay. The list is the same on all your devices."
    >
      <AddAuthor className="blocked-authors-add" />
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

/** Management › Ignored on a computer (embre's picture, 10 December): search, add, and the list as a table. */
export function IgnoredPage() {
  const phone = usePhone();
  const list = useBlockedAuthors();
  const [query, setQuery] = useState("");
  if (phone) return <BlockedAuthorsSection />;
  const term = query.trim().toLowerCase();
  const shown = list.filter((a) => !term || a.toLowerCase().includes(term));
  return (
    <>
      <AtPageHead title="Ignored">
        <span className="dup-search at-page-search">
          <Icon name="search" size={14} />
          <SearchBox className="input" value={query} onValue={setQuery} placeholder="Find an ignored author…" aria-label="Find an ignored author" />
        </span>
      </AtPageHead>
      <section className="wt-card" id="blocked">
        <header className="wt-bar ig-bar">
          <span className="ig-intro">
            <h2>Ignored authors</h2>
            <span className="muted">New books by these authors are skipped during import.</span>
          </span>
          <AddAuthor className="ig-add" />
        </header>
        <div className="wt-head ig-head" aria-hidden>
          <span>Author</span>
          <span>Action</span>
        </div>
        {shown.length ? (
          <ul className="wt-rows">
            {shown.map((author) => (
              <li key={author} className="wt-item">
                <div className="wt-row ig-row">
                  <span className="wt-name">
                    <span className="watch-initial" aria-hidden>
                      {author.trim().charAt(0).toUpperCase()}
                    </span>
                    <span className="wt-title">{author}</span>
                  </span>
                  <button type="button" className="btn btn-quiet" onClick={() => unblockAuthor(author)}>
                    Stop ignoring
                  </button>
                </div>
              </li>
            ))}
          </ul>
        ) : (
          <p className="wt-empty muted">{term ? "Nothing matches." : "No ignored authors. You can also ignore one from a book's menu."}</p>
        )}
        <footer className="wt-foot">
          <span className="muted">
            Books already in Archive stay. You can still choose <strong>Add anyway</strong> from Imports.
          </span>
        </footer>
      </section>
    </>
  );
}
