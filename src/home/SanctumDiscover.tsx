import { useId, useState, type KeyboardEvent, type ReactNode } from "react";
import { useToast } from "../components/Toast";
import { holdForMenu } from "../components/ContextMenu";
import { authorLine } from "../lib/format";
import { useWatch, whenLine, type WatchNews } from "../library/watchList";
import { watchNewsMenu } from "./WatchNewsRow";
import { EmptyNote } from "./Section";
import "../styles/sanctum-discover.css";

/** The Sanctum row's name, kept apart from Discover in the sidebar (embre, 10 December). */
export const SANCTUM_DISCOVER_NAME = "Bookshelf";

// A third choice, Compendium: your five Sanctum compendiums by their first cover (embre, 11 December).
const TABS = [["random", "Random"], ["suggested", "Suggested Reading"], ["coming", "Coming Soon"], ["compendium", "Compendium"]] as const;
type Tab = typeof TABS[number][0];

export function SanctumDiscover({ random, suggested, compendium, mobileSigils, onOpenLink, onViewAll }: {
  random: (toolbar: HTMLElement | null) => ReactNode;
  suggested?: ReactNode;
  /** The Compendium tab's covers; without it there's no such tab (phones, for now). */
  compendium?: ReactNode;
  mobileSigils?: ReactNode;
  onOpenLink: (url: string) => void;
  onViewAll?: () => void;
}) {
  const tabs = TABS.filter(([tab]) => (tab !== "suggested" || suggested) && (tab !== "compendium" || compendium));
  const [selected, setActive] = useState<Tab>("random");
  const active = tabs.some(([tab]) => tab === selected) ? selected : "random";
  const [toolbar, setToolbar] = useState<HTMLDivElement | null>(null);
  const id = useId();
  const keyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 :
      event.key === "ArrowRight" ? (index + 1) % tabs.length :
      event.key === "ArrowLeft" ? (index + tabs.length - 1) % tabs.length : null;
    if (next === null) return;
    event.preventDefault();
    setActive(tabs[next][0]);
    event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>("button")[next]?.focus();
  };
  return (
    <section className="section room-discover" aria-labelledby={`${id}-discover`}>
      <div className="section-head room-discover-head">
        <h2 id={`${id}-discover`} className="section-title">{SANCTUM_DISCOVER_NAME}</h2>
        {mobileSigils}
        <div className="room-discover-tabs" role="tablist" aria-label={SANCTUM_DISCOVER_NAME}>
          {tabs.map(([tab, label], index) => (
            <button key={tab} id={`${id}-${tab}`} type="button" role="tab" tabIndex={active === tab ? 0 : -1}
              aria-controls={`${id}-panel-${tab}`} aria-selected={active === tab} onClick={() => setActive(tab)}
              onKeyDown={(event) => keyDown(event, index)}>{label}</button>
          ))}
        </div>
        {!mobileSigils && active === "random" && <div className="room-discover-action" ref={setToolbar} />}
      </div>
      {tabs.map(([tab]) => (
        <div key={tab} className="room-discover-panel" id={`${id}-panel-${tab}`} role="tabpanel" tabIndex={active === tab ? 0 : -1}
          aria-labelledby={`${id}-${tab}`} hidden={active !== tab}>
          {active === tab && (tab === "random"
            ? random(!mobileSigils ? toolbar : null)
            : tab === "suggested" ? suggested
            : tab === "compendium" ? compendium
            : <ComingSoon onOpenLink={onOpenLink} onViewAll={onViewAll} />)}
        </div>
      ))}
    </section>
  );
}

/** Full dates give a compact day and month; partial dates never invent a day. */
function releaseDate(book: WatchNews) {
  if (book.kind === "released") return "Out now";
  if (!book.date) return "No date";
  const date = /^(\d{4})-(\d{2})-(\d{2})$/.exec(book.date);
  if (!date) return whenLine(book).replace(/^Coming /, "");
  const value = new Date(`${book.date}T00:00:00Z`);
  if (Number.isNaN(value.getTime())) return "No date";
  return <time dateTime={book.date}><b>{date[3]}</b> {new Intl.DateTimeFormat(undefined, { month: "short", timeZone: "UTC" }).format(value)}</time>;
}

/** Watch news doesn't carry format for every result; label only explicit storefront formats. */
function releaseFormat(link: string | null): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    if (!/^https?:$/.test(url.protocol)) return null;
    if (/^(?:www\.)?audible\.(?:com(?:\.au)?|co\.(?:uk|jp|in)|ca|de|fr|it|es)$/.test(url.hostname)) return "Audiobook";
    if (url.hostname === "books.apple.com" && /^\/[a-z]{2}\/book\//i.test(url.pathname)) return "Ebook";
  } catch {
    return null;
  }
  return null;
}

function ComingSoon({ onOpenLink, onViewAll }: { onOpenLink: (url: string) => void; onViewAll?: () => void }) {
  const { news } = useWatch();
  const toast = useToast();
  const current = [...news].filter((book) => book.kind === "announced")
    .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
  const shown = current.slice(0, 3);
  return (
    <div className="room-coming">
      {shown.length === 0 ? <EmptyNote>No upcoming books right now.</EmptyNote> :
        <ul className="room-release-list">
          {shown.map((book) => {
            const format = releaseFormat(book.link);
            const metadata = <span className="room-release-meta"><span className="book-title">{book.title}</span><span className="book-author">{authorLine(book.authors)}</span></span>;
            return <li key={book.key} className="room-release" {...holdForMenu(book.title, () => watchNewsMenu(book, toast, onOpenLink))}>
              <span className="room-release-date">{releaseDate(book)}</span>
              {book.link ? <button type="button" className="room-release-open" onClick={() => onOpenLink(book.link!)}>{metadata}</button> : metadata}
              {format && <span className="room-release-format">{format}</span>}
            </li>;
          })}
        </ul>}
      {onViewAll && <div className="room-tab-foot"><button type="button" className="view-all" onClick={onViewAll}>View all <span aria-hidden>→</span></button></div>}
    </div>
  );
}
