// Attunement › Library › Watching, on a computer and on a phone (and the older
// Library tab): authors, books and series watched for news. Every box finishes
// what's typed from the library, as Edit details does, and everything watched
// can be changed afterwards (embre, 4 December).

import { useState, type FormEvent, type ReactNode } from "react";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { SuggestInput, useSuggestions } from "../details/Suggest";
import { relativeTime } from "../lib/format";
import { useHeldDraft } from "../lib/heldDraft";
import { watchedBookMenu } from "../library/watchedBookMenu";
import {
  canWatch,
  checkWatched,
  editWatched,
  RECENT_DAYS,
  seriesNumber,
  setRecentDays,
  unignoreWatchResult,
  unwatch,
  useWatch,
  watchAuthor,
  watchBook,
  watchSeries,
  watchStatus,
  type IgnoredBook,
  type Watched,
  type WatchedAuthor,
  type WatchedSeries,
  type WatchedTitle,
} from "../library/watchList";
import { SearchBox } from "../components/SearchBox";
import { AtPageHead, AtRow, AtRows, AtSection, usePhone } from "./attune";

/** An author's (or series') line: when it was last looked up and how many books are coming. */
export function authorLine(a: WatchedAuthor | WatchedSeries, list: Watched[]): string {
  if (a.failed) return "Couldn't check";
  if (!a.primed) return "Not checked yet";
  const checked = a.checkedAt ? `Checked ${relativeTime(a.checkedAt)}` : "Checked";
  const coming =
    a.kind === "series"
      ? list.filter((w) => w.kind === "book" && w.auto && w.series?.toLowerCase() === a.name.toLowerCase() && !w.released).length
      : list.filter((w) => w.kind === "book" && w.auto && !w.series && w.author.toLowerCase() === a.name.toLowerCase() && !w.released).length;
  // The same words as a book's line when nothing dated is found (embre, 5 December).
  return coming ? `${checked} · ${coming} coming` : `${checked} · No date found`;
}

/** "The Land of Chaos #7", for a book watched by its number in a series. */
export const seriesPlace = (b: WatchedTitle) => (b.inSeries ? (b.number !== undefined ? `${b.inSeries} #${b.number}` : b.inSeries) : null);

/**
 * A watched book's line (embre, 4 December: books say when they were checked,
 * as authors and series do): its author, its place in a series, when it was
 * last looked up, and where it stands.
 */
export function bookLine(b: WatchedTitle, followed = false): string {
  const checked = b.checkedAt && !b.failed ? `Checked ${relativeTime(b.checkedAt)}` : null;
  return [followed ? null : b.author, seriesPlace(b), checked, watchStatus(b)].filter(Boolean).join(" · ");
}

/** What the library has, to finish typing from. */
function useWatchSuggestions() {
  return { titles: useSuggestions("title"), authors: useSuggestions("authors"), series: useSuggestions("series") };
}

type Suggestions = ReturnType<typeof useWatchSuggestions>;

/** A box that finishes what's typed from the library. */
function Box({ value, onChange, all, label, placeholder, inputMode }: { value: string; onChange: (v: string) => void; all: string[]; label: string; placeholder: string; inputMode?: "decimal" }) {
  if (inputMode)
    return <input className="attune-input watch-number" inputMode={inputMode} aria-label={label} placeholder={placeholder} value={value} onChange={(e) => onChange(e.target.value)} />;
  return <SuggestInput className="watch-suggest" inputClassName="attune-input" value={value} onChange={onChange} all={all} label={label} placeholder={placeholder} />;
}

/** A book's boxes: title, author, and (optionally) its series and number there. */
function BookBoxes({ s, title, setTitle, by, setBy, series, setSeries, number, setNumber }: {
  s: Suggestions;
  title: string;
  setTitle: (v: string) => void;
  by: string;
  setBy: (v: string) => void;
  series: string;
  setSeries: (v: string) => void;
  number: string;
  setNumber: (v: string) => void;
}) {
  return (
    <>
      <Box value={title} onChange={setTitle} all={s.titles} label="Title of the book to watch" placeholder="Title" />
      <Box value={by} onChange={setBy} all={s.authors} label="Its author" placeholder="Author" />
      <Box value={series} onChange={setSeries} all={s.series} label="Its series" placeholder="Series (optional)" />
      <Box value={number} onChange={setNumber} all={[]} label="Its number in the series" placeholder="Number" inputMode="decimal" />
    </>
  );
}

/** Why a book can't be watched as typed, or null. */
function numberProblem(series: string, number: string): string | null {
  if (number.trim() && seriesNumber(number) === undefined) return "The number should be a number, like 7 or 2.5.";
  if (number.trim() && !series.trim()) return "Type the series the number is in.";
  return null;
}

/** Adding one: the form for an author, a book or a series. */
function AddForm({ kind, phone, s, onDone }: { kind: "author" | "book" | "series"; phone: boolean; s: Suggestions; onDone: () => void }) {
  // What's half typed stays while you look elsewhere, until Watch or Cancel (or TBV closes).
  const [author, setAuthor] = useHeldDraft("watch.author", "");
  const [title, setTitle] = useHeldDraft("watch.title", "");
  const [by, setBy] = useHeldDraft("watch.by", "");
  const [series, setSeries] = useHeldDraft("watch.series", "");
  const [number, setNumber] = useHeldDraft("watch.number", "");
  const [problem, setProblem] = useState<string | null>(null);
  const done = () => {
    setAuthor("");
    setTitle("");
    setBy("");
    setSeries("");
    setNumber("");
    onDone();
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (kind === "author") watchAuthor(author);
    else if (kind === "series") watchSeries(series, by);
    else {
      const wrong = numberProblem(series, number);
      if (wrong) return setProblem(wrong);
      watchBook(title, by, { series, number: seriesNumber(number) ?? null });
    }
    done();
  };
  const ready = kind === "author" ? !!author.trim() : kind === "book" ? !!title.trim() : !!series.trim();
  const buttons = (
    <>
      <button type="button" className="btn btn-quiet" onClick={done}>
        Cancel
      </button>
      <button type="submit" className="btn btn-primary" disabled={!ready}>
        Watch
      </button>
    </>
  );
  return (
    <form className={phone ? "at-ios-form" : "at-form watch-form"} onSubmit={submit}>
      {kind === "author" && <Box value={author} onChange={setAuthor} all={s.authors} label="Author to watch" placeholder="Author's name" />}
      {kind === "book" && <BookBoxes s={s} title={title} setTitle={setTitle} by={by} setBy={setBy} series={series} setSeries={setSeries} number={number} setNumber={(v) => { setNumber(v); setProblem(null); }} />}
      {kind === "series" && (
        <>
          <Box value={series} onChange={setSeries} all={s.series} label="Series to watch" placeholder="Series name" />
          <Box value={by} onChange={setBy} all={s.authors} label="Its author" placeholder="Author (helps find it)" />
        </>
      )}
      {problem && (
        <p className="form-error watch-problem" role="alert">
          {problem}
        </p>
      )}
      {phone ? <span className="at-buttons">{buttons}</span> : buttons}
    </form>
  );
}

/** Changing a watched author, book or series (embre, 4 December). */
export function EditWatched({ item, onClose }: { item: Watched; onClose: () => void }) {
  const s = useWatchSuggestions();
  const [name, setName] = useState(item.kind === "book" ? "" : item.name);
  const [title, setTitle] = useState(item.kind === "book" ? item.title : "");
  const [by, setBy] = useState(item.kind === "author" ? "" : item.author);
  const [series, setSeries] = useState(item.kind === "book" ? item.inSeries ?? "" : "");
  const [number, setNumber] = useState(item.kind === "book" && item.number !== undefined ? String(item.number) : "");
  const [problem, setProblem] = useState<string | null>(null);
  const what = item.kind === "book" ? "book" : item.kind === "author" ? "author" : "series";
  const save = (e: FormEvent) => {
    e.preventDefault();
    const wrong = item.kind === "book" ? numberProblem(series, number) : null;
    const why =
      wrong ??
      (item.kind === "book"
        ? editWatched(item, { title, author: by, series, number: seriesNumber(number) ?? null })
        : item.kind === "author"
          ? editWatched(item, { name })
          : editWatched(item, { name, author: by }));
    if (why) setProblem(why);
    else onClose();
  };
  const field = (label: string, box: ReactNode) => (
    <label className="field">
      <span>{label}</span>
      {box}
    </label>
  );
  return (
    <Dialog as="form" className="dialog watch-edit-dialog" aria-label={`Edit watched ${what}`} onSubmit={save} onClose={onClose}>
      <h2>Edit watched {what}</h2>
      {item.kind === "book" && (
        <>
          {field("Title", <SuggestInput value={title} onChange={(v) => { setTitle(v); setProblem(null); }} all={s.titles} />)}
          {field("Author", <SuggestInput value={by} onChange={setBy} all={s.authors} />)}
          <div className="watch-edit-pair">
            {field("Series", <SuggestInput value={series} onChange={(v) => { setSeries(v); setProblem(null); }} all={s.series} placeholder="Optional" />)}
            {field("Number", <input value={number} inputMode="decimal" placeholder="Like 7" onChange={(e) => { setNumber(e.target.value); setProblem(null); }} />)}
          </div>
          <p className="muted dialog-lede">With a series and number, it's found by its number there, so a book of the same name with another number isn't taken for it.</p>
        </>
      )}
      {item.kind === "author" && field("Name", <SuggestInput value={name} onChange={(v) => { setName(v); setProblem(null); }} all={s.authors} />)}
      {item.kind === "series" && (
        <>
          {field("Series", <SuggestInput value={name} onChange={(v) => { setName(v); setProblem(null); }} all={s.series} />)}
          {field("Author", <SuggestInput value={by} onChange={setBy} all={s.authors} placeholder="Helps find it" />)}
        </>
      )}
      {problem && (
        <p className="form-error" role="alert">
          {problem}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={item.kind === "book" ? !title.trim() : !name.trim()}>
          Save
        </button>
      </div>
    </Dialog>
  );
}

/** An author's or series' ••• menu: Edit, Check now, Stop watching. */
function watchedMenu(item: WatchedAuthor | WatchedSeries, onEdit: () => void): MenuEntry[] {
  return [
    { label: "Edit", icon: "edit", onSelect: onEdit },
    { label: "Check now", icon: "sync", onSelect: () => void checkWatched() },
    "divider",
    { label: "Stop watching", icon: "close", danger: true, onSelect: () => unwatch(item) },
  ];
}

/** A book's small cover, or a plain stand-in. */
function WatchCover({ url }: { url: string | null }) {
  return url ? <img className="watch-cover" src={url} alt="" loading="lazy" /> : <span className="watch-cover is-blank" aria-hidden><Icon name="bookClosed" size={16} /></span>;
}

/** One watched book as a row (embre, 2 December): cover, title, author, where it stands, and a ••• menu. */
function WatchedBookRow({ book, followed, onEdit }: { book: WatchedTitle; followed?: boolean; onEdit: (item: Watched) => void }) {
  return (
    <li className={`watch-row${followed ? " is-followed" : ""}`}>
      <WatchCover url={book.coverUrl} />
      <span className="watch-text">
        <span className="watch-title">{book.title}</span>
        <span className="watch-sub">{bookLine(book, followed)}</span>
      </span>
      <Menu trigger={<Icon name="more" size={18} />} label={`${book.title}: more`} items={watchedBookMenu(book, followed, () => onEdit(book))} />
    </li>
  );
}

/** One watched author (or series) as a row, opening to the books followed for them. */
function WatchedAuthorRow({ author, books, onEdit }: { author: WatchedAuthor | WatchedSeries; books: WatchedTitle[]; onEdit: (item: Watched) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <li className="watch-author">
      <div className="watch-row">
        <span className="watch-initial" aria-hidden>
          {author.name.trim().charAt(0).toUpperCase()}
        </span>
        <span className="watch-text">
          <span className="watch-title">{author.name}</span>
          <span className="watch-sub">{authorLine(author, [...books])}</span>
        </span>
        {books.length > 0 && (
          <button type="button" className="icon-btn" aria-expanded={open} aria-label={open ? `Hide ${author.name}'s coming books` : `Show ${author.name}'s coming books`} onClick={() => setOpen(!open)}>
            <Icon name={open ? "chevronUp" : "chevronDown"} size={16} />
          </button>
        )}
        <Menu trigger={<Icon name="more" size={18} />} label={`${author.name}: more`} items={watchedMenu(author, () => onEdit(author))} />
      </div>
      {open && books.length > 0 && (
        <ul className="watch-rows is-nested">
          {books.map((b) => (
            <WatchedBookRow key={b.key} book={b} followed onEdit={onEdit} />
          ))}
        </ul>
      )}
    </li>
  );
}

/**
 * How far back a first look reports books already out (embre, 4 December:
 * 90 days unless changed). Kept when the box is left or Enter is pressed.
 */
function RecentDays({ days }: { days: number }) {
  const [typed, setTyped] = useState<string | null>(null);
  const keep = () => {
    if (typed === null) return;
    const n = Number(typed.trim());
    setRecentDays(typed.trim() && Number.isFinite(n) && n >= 0 ? n : RECENT_DAYS);
    setTyped(null);
  };
  return (
    <span className="watch-days">
      <input
        className="attune-input watch-number"
        inputMode="numeric"
        aria-label="Days back to look for books already out"
        value={typed ?? String(days)}
        onChange={(e) => setTyped(e.target.value.replace(/[^0-9]/g, ""))}
        onBlur={keep}
        onKeyDown={(e) => e.key === "Enter" && (e.currentTarget as HTMLInputElement).blur()}
      />
      <span className="muted">days</span>
    </span>
  );
}

const RECENT_HINT = "When you start watching an author or series, books out within this many days are news too.";

/** An ignored result as a row, with Show again (embre, 4 December). */
function IgnoredRow({ book }: { book: IgnoredBook }) {
  return (
    <li className="watch-row">
      <WatchCover url={null} />
      <span className="watch-text">
        <span className="watch-title">{book.title}</span>
        <span className="watch-sub">{book.authors.join(", ") || "Ignored"}</span>
      </span>
      <button type="button" className="btn btn-quiet" onClick={() => unignoreWatchResult(book.key)}>
        Show again
      </button>
    </li>
  );
}

/** Watching: authors, books and series followed for new books. */
export function Watching() {
  const phone = usePhone();
  const { list, ignored, recentDays } = useWatch();
  const s = useWatchSuggestions();
  const [adding, setAdding] = useHeldDraft<"author" | "book" | "series" | null>("watch.adding", null);
  const [editing, setEditing] = useState<Watched | null>(null);
  if (!canWatch()) return null;
  const authors = list.flatMap((w) => (w.kind === "author" ? [w] : []));
  const books = list.flatMap((w) => (w.kind === "book" && !w.auto ? [w] : []));
  const series = list.flatMap((w) => (w.kind === "series" ? [w] : []));
  const followedFor = (name: string) => list.flatMap((w) => (w.kind === "book" && w.auto && w.series?.toLowerCase() === name.toLowerCase() ? [w] : []));
  const followedBy = (name: string) => list.flatMap((w) => (w.kind === "book" && w.auto && !w.series && w.author.toLowerCase() === name.toLowerCase() ? [w] : []));
  const form = (kind: "author" | "book" | "series") => <AddForm kind={kind} phone={phone} s={s} onDone={() => setAdding(null)} />;
  const edit = editing && <EditWatched key={editing.kind === "book" ? editing.key : `${editing.kind}:${editing.name}`} item={editing} onClose={() => setEditing(null)} />;
  if (phone) {
    const addRow = (kind: "author" | "book" | "series", label: string) =>
      adding === kind ? (
        form(kind)
      ) : (
        <AtRow
          label={
            <button type="button" className="at-ios-text-btn" onClick={() => setAdding(kind)}>
              {label}
            </button>
          }
        />
      );
    return (
      <>
        <AtSection id="watching" title="Watching">
          <AtRows>
            <AtRow label="Authors">
              <span className="at-count">{authors.length}</span>
            </AtRow>
            {authors.map((a) => (
              <AtRow key={a.name} label={a.name} hint={authorLine(a, list)}>
                <Menu trigger={<Icon name="more" size={18} />} label={`${a.name}: more`} items={watchedMenu(a, () => setEditing(a))} />
              </AtRow>
            ))}
            {addRow("author", "Watch an author")}
          </AtRows>
        </AtSection>
        <AtSection id="watching-books">
          <AtRows>
            <AtRow label="Books">
              <span className="at-count">{books.length}</span>
            </AtRow>
            {books.map((b) => (
              <AtRow key={b.key} label={b.title} hint={bookLine(b)}>
                <Menu trigger={<Icon name="more" size={18} />} label={`${b.title}: more`} items={watchedBookMenu(b, false, () => setEditing(b))} />
              </AtRow>
            ))}
            {addRow("book", "Watch a book")}
          </AtRows>
        </AtSection>
        <AtSection id="watching-series">
          <AtRows>
            <AtRow label="Series">
              <span className="at-count">{series.length}</span>
            </AtRow>
            {series.map((w) => (
              <AtRow key={w.name} label={w.name} hint={authorLine(w, list)}>
                <Menu trigger={<Icon name="more" size={18} />} label={`${w.name}: more`} items={watchedMenu(w, () => setEditing(w))} />
              </AtRow>
            ))}
            {addRow("series", "Watch a series")}
          </AtRows>
        </AtSection>
        <AtSection id="watching-recent">
          <AtRows>
            <AtRow label="Recently out" hint={RECENT_HINT}>
              <RecentDays days={recentDays} />
            </AtRow>
          </AtRows>
        </AtSection>
        {ignored.length > 0 && (
          <AtSection id="watching-ignored">
            <AtRows>
              <AtRow label="Ignored books">
                <span className="at-count">{ignored.length}</span>
              </AtRow>
              {ignored.map((b) => (
                <AtRow key={b.key} label={b.title} hint={b.authors.join(", ") || undefined}>
                  <button type="button" className="at-ios-text-btn" onClick={() => unignoreWatchResult(b.key)}>
                    Show again
                  </button>
                </AtRow>
              ))}
            </AtRows>
          </AtSection>
        )}
        {edit}
      </>
    );
  }
  const addButton = (kind: "author" | "book" | "series", label: string) =>
    adding === kind ? (
      form(kind)
    ) : (
      <button type="button" className="btn btn-quiet" onClick={() => setAdding(kind)}>
        {label}
      </button>
    );
  return (
    <AtSection id="watching" title="Watching">
      <AtRows>
        <AtRow label="Authors" hint={authors.length ? undefined : "No authors yet. You can also watch one from a book's menu, under Watch."}>
          {addButton("author", "Watch author")}
        </AtRow>
        {authors.length > 0 && (
          <ul className="watch-rows">
            {authors.map((a) => (
              <WatchedAuthorRow key={a.name} author={a} books={followedBy(a.name)} onEdit={setEditing} />
            ))}
          </ul>
        )}
        <AtRow label="Books" hint={books.length ? undefined : "No books yet. You can also watch one from its series' missing books."}>
          {addButton("book", "Watch book")}
        </AtRow>
        {books.length > 0 && (
          <ul className="watch-rows">
            {books.map((b) => (
              <WatchedBookRow key={b.key} book={b} onEdit={setEditing} />
            ))}
          </ul>
        )}
        <AtRow label="Series" hint={series.length ? undefined : "No series yet. You can also watch one from a book's menu, under Watch."}>
          {addButton("series", "Watch series")}
        </AtRow>
        {series.length > 0 && (
          <ul className="watch-rows">
            {series.map((w) => (
              <WatchedAuthorRow key={w.name} author={w} books={followedFor(w.name)} onEdit={setEditing} />
            ))}
          </ul>
        )}
        <AtRow label="Recently out" hint={RECENT_HINT}>
          <RecentDays days={recentDays} />
        </AtRow>
        {ignored.length > 0 && (
          <>
            <AtRow label="Ignored books" hint="Taken off for good. They won't show again unless you show them again here." />
            <ul className="watch-rows">
              {ignored.map((b) => (
                <IgnoredRow key={b.key} book={b} />
              ))}
            </ul>
          </>
        )}
      </AtRows>
      {edit}
    </AtSection>
  );
}

type WatchTab = "author" | "book" | "series";
const TAB_NAMES: Record<WatchTab, string> = { author: "Authors", book: "Books", series: "Series" };
const ADD_NAMES: Record<WatchTab, string> = { author: "Watch author", book: "Watch book", series: "Watch series" };
const EMPTY: Record<WatchTab, string> = {
  author: "No authors yet. You can also watch one from a book's menu, under Watch.",
  book: "No books yet. You can also watch one from its series' missing books.",
  series: "No series yet. You can also watch one from a book's menu, under Watch.",
};

/** An author's or series' release status: how many books are coming, or why none are listed. */
function releaseStatus(a: WatchedAuthor | WatchedSeries, books: WatchedTitle[]): { coming: number; text: string } {
  const coming = books.filter((b) => !b.released).length;
  if (a.failed) return { coming: 0, text: "Couldn't check" };
  if (!a.primed) return { coming: 0, text: "Not checked yet" };
  return { coming, text: coming ? `${coming} coming` : "No date found" };
}

const checkedWhen = (w: { checkedAt?: string | null; failed?: boolean }) => (w.checkedAt ? relativeTime(w.checkedAt) : "Not yet");

/** An author or series as a table row; its coming books open under it. */
function WatchedNameRow({ item, books, onEdit }: { item: WatchedAuthor | WatchedSeries; books: WatchedTitle[]; onEdit: (item: Watched) => void }) {
  const [open, setOpen] = useState(false);
  const status = releaseStatus(item, books);
  return (
    <li className="wt-item">
      <div className="wt-row">
        <span className="wt-name">
          <span className="watch-initial" aria-hidden>
            {item.name.trim().charAt(0).toUpperCase()}
          </span>
          <span className="wt-title">{item.name}</span>
          {item.kind === "series" && item.author && <span className="wt-sub">{item.author}</span>}
        </span>
        <span className="wt-status">
          {/* Books found earlier stay reachable even when the latest check failed. */}
          {books.length > 0 ? (
            <button type="button" className="wt-chip" aria-expanded={open} onClick={() => setOpen(!open)}>
              {status.text} <Icon name={open ? "chevronUp" : "chevronDown"} size={12} />
            </button>
          ) : (
            status.text
          )}
        </span>
        <span className="wt-when">{item.failed ? "Couldn't check" : checkedWhen(item)}</span>
        <Menu trigger={<Icon name="more" size={18} />} label={`${item.name}: more`} items={watchedMenu(item, () => onEdit(item))} />
      </div>
      {open && (
        <ul className="watch-rows is-nested wt-nested">
          {books.map((b) => (
            <WatchedBookRow key={b.key} book={b} followed onEdit={onEdit} />
          ))}
        </ul>
      )}
    </li>
  );
}

/** A watched book as a table row. */
function WatchedTitleRow({ book, onEdit }: { book: WatchedTitle; onEdit: (item: Watched) => void }) {
  const place = seriesPlace(book);
  return (
    <li className="wt-item">
      <div className="wt-row">
        <span className="wt-name">
          <WatchCover url={book.coverUrl} />
          <span className="wt-text">
            <span className="wt-title">{book.title}</span>
            <span className="wt-sub">{[book.author, place].filter(Boolean).join(" · ")}</span>
          </span>
        </span>
        <span className="wt-status">{watchStatus(book)}</span>
        <span className="wt-when">{book.failed ? "Couldn't check" : checkedWhen(book)}</span>
        <Menu trigger={<Icon name="more" size={18} />} label={`${book.title}: more`} items={watchedBookMenu(book, false, () => onEdit(book))} />
      </div>
    </li>
  );
}

/**
 * Management › Watched on a computer (embre's picture, 10 December): a search beside the
 * page title, then one card with Authors | Books | Series, each a table with its release
 * status and when it was last checked, and Recently out and Ignored release results below.
 */
export function WatchedPage() {
  const phone = usePhone();
  const { list, ignored, recentDays } = useWatch();
  const s = useWatchSuggestions();
  const [tab, setTab] = useState<WatchTab>("author");
  const [adding, setAdding] = useHeldDraft<WatchTab | null>("watch.adding", null);
  const [editing, setEditing] = useState<Watched | null>(null);
  const [query, setQuery] = useState("");
  const [showIgnored, setShowIgnored] = useState(false);
  if (phone) return <Watching />;
  if (!canWatch()) return null;
  const term = query.trim().toLowerCase();
  const has = (...texts: (string | null | undefined)[]) => !term || texts.some((t) => t?.toLowerCase().includes(term));
  const authors = list.flatMap((w) => (w.kind === "author" ? [w] : []));
  const books = list.flatMap((w) => (w.kind === "book" && !w.auto ? [w] : []));
  const series = list.flatMap((w) => (w.kind === "series" ? [w] : []));
  const followedFor = (name: string) => list.flatMap((w) => (w.kind === "book" && w.auto && w.series?.toLowerCase() === name.toLowerCase() ? [w] : []));
  const followedBy = (name: string) => list.flatMap((w) => (w.kind === "book" && w.auto && !w.series && w.author.toLowerCase() === name.toLowerCase() ? [w] : []));
  const counts: Record<WatchTab, number> = { author: authors.length, book: books.length, series: series.length };
  const rows =
    tab === "author"
      ? authors.filter((a) => has(a.name)).map((a) => <WatchedNameRow key={a.name} item={a} books={followedBy(a.name)} onEdit={setEditing} />)
      : tab === "series"
        ? series.filter((w) => has(w.name, w.author)).map((w) => <WatchedNameRow key={w.name} item={w} books={followedFor(w.name)} onEdit={setEditing} />)
        : books.filter((b) => has(b.title, b.author, b.inSeries)).map((b) => <WatchedTitleRow key={b.key} book={b} onEdit={setEditing} />);
  return (
    <>
      <AtPageHead title="Watched">
        <span className="dup-search at-page-search">
          <Icon name="search" size={14} />
          <SearchBox className="input" value={query} onValue={setQuery} placeholder="Find in Watched…" aria-label="Find in Watched" />
        </span>
      </AtPageHead>
      <section className="wt-card" id="watching">
        <header className="wt-bar">
          <div className="wt-tabs" role="tablist" aria-label="Watched">
            {(Object.keys(TAB_NAMES) as WatchTab[]).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} className={`wt-tab${tab === t ? " is-on" : ""}`} onClick={() => setTab(t)}>
                {TAB_NAMES[t]}
                {tab === t && <span className="wt-count">{counts[t]}</span>}
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-primary wt-add-btn" onClick={() => setAdding(adding === tab ? null : tab)}>
            <Icon name="plus" size={14} /> {ADD_NAMES[tab]}
          </button>
        </header>
        {adding === tab && (
          <div className="wt-adding">
            <AddForm kind={tab} phone={false} s={s} onDone={() => setAdding(null)} />
          </div>
        )}
        <div className="wt-head" aria-hidden>
          <span>{tab === "author" ? "Author" : tab === "book" ? "Book" : "Series"}</span>
          <span>Release status</span>
          <span>Last checked</span>
          <span />
        </div>
        {rows.length ? <ul className="wt-rows">{rows}</ul> : <p className="wt-empty muted">{term ? "Nothing matches." : EMPTY[tab]}</p>}
        <footer className="wt-foot">
          <span className="wt-recent" title={RECENT_HINT}>
            <strong>Recently out</strong>
            <RecentDays days={recentDays} />
            <span className="muted">back for newly watched authors and series</span>
          </span>
          {ignored.length > 0 && (
            <button type="button" className="wt-link" onClick={() => setShowIgnored(true)}>
              Ignored release results <Icon name="chevronRight" size={12} />
            </button>
          )}
        </footer>
      </section>
      {showIgnored && (
        <Dialog className="dialog watch-ignored-dialog" aria-label="Ignored release results" onClose={() => setShowIgnored(false)}>
          <h2>Ignored release results</h2>
          <p className="muted dialog-lede">Taken off for good. They won't show again unless you show them again here.</p>
          <ul className="watch-rows">
            {ignored.map((b) => (
              <IgnoredRow key={b.key} book={b} />
            ))}
          </ul>
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setShowIgnored(false)}>
              Close
            </button>
          </div>
        </Dialog>
      )}
      {editing && <EditWatched key={editing.kind === "book" ? editing.key : `${editing.kind}:${editing.name}`} item={editing} onClose={() => setEditing(null)} />}
    </>
  );
}
