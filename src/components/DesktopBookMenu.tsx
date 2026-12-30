import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { MenuList, type MenuEntry, type MenuItem } from "./Menu";
import "../styles/desktop-book-menu.css";

type View = "Book" | "Library";

interface Props {
  title: string;
  book: MenuEntry[];
  library: MenuEntry[];
  footer: MenuItem[];
  /** The first tab's name: "Book", or "Series" or "Album" for a stack (embre, 30 December). */
  primaryTab?: string;
  onClose: () => void;
}

/**
 * A long hint goes on a second line under its label, as the footer's cloud note does:
 * beside the label it squeezed "Watch book" to a letter a line (embre, 10 December).
 */
const LONG_HINT = 12;
function hintsBelow(entries: MenuEntry[]): MenuEntry[] {
  return entries.map((entry) =>
    typeof entry === "object" && "label" in entry && !entry.description && entry.hint && entry.hint.length > LONG_HINT
      ? { ...entry, description: entry.hint, hint: undefined }
      : entry);
}

/** Both views share a single sized panel and the same file controls. */
export function DesktopBookMenu({ title, book, library, footer, primaryTab = "Book", onClose }: Props) {
  const [view, setView] = useState<View>("Book");
  const [section, setSection] = useState<number | null>(null);
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  const returnTo = useRef(0);
  const restore = useRef(false);
  const tabs = ["Book", "Library"] as const;

  const entries = view === "Book" ? book : library;
  const item = section === null ? undefined : entries[section];
  const submenu = item && typeof item === "object" && "label" in item ? item.submenu : undefined;

  function choose(view: View) {
    restore.current = false;
    setSection(null);
    setView(view);
  }

  function back() {
    restore.current = true;
    setSection(null);
  }

  useLayoutEffect(() => {
    const element = panel.current;
    if (!element) return;
    element.scrollTop = 0;
    const buttons = element.querySelectorAll<HTMLButtonElement>(".menu-item:not(:disabled)");
    if (section !== null) {
      buttons[0]?.focus();
    } else if (restore.current) {
      restore.current = false;
      buttons[returnTo.current]?.focus();
    }
  }, [section, view]);

  function tabKey(event: KeyboardEvent<HTMLButtonElement>) {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    const next = event.key === "Home" ? "Book"
      : event.key === "End" ? "Library"
      : view === "Book" ? "Library" : "Book";
    event.preventDefault();
    choose(next);
    document.getElementById(`${id}-${next}`)?.focus();
  }

  return (
    <div className="book-desktop-menu" role="group" aria-label={title}>
      <div className="book-desktop-tabs" role="tablist" aria-label={`${primaryTab} actions`}>
        {tabs.map((tab) => (
          <button
            key={tab}
            id={`${id}-${tab}`}
            type="button"
            role="tab"
            aria-selected={view === tab}
            aria-controls={`${id}-panel`}
            tabIndex={view === tab ? 0 : -1}
            onClick={() => choose(tab)}
            onKeyDown={tabKey}
          >
            {tab === "Book" ? primaryTab : tab}
          </button>
        ))}
      </div>
      <div
        ref={panel}
        className="book-desktop-actions"
        role="tabpanel"
        id={`${id}-panel`}
        aria-labelledby={`${id}-${view}`}
        onKeyDown={(event) => {
          if (event.key === "ArrowLeft" && submenu) {
            event.preventDefault();
            back();
          }
        }}
      >
        <MenuList
          className="book-desktop-list"
          label={submenu && item && typeof item === "object" && "label" in item ? item.label : view === "Book" ? primaryTab : view}
          items={hintsBelow(submenu
            ? [{ label: "Back", icon: "arrowLeft", onSelect: back }, ...submenu]
            : entries)}
          style={{}}
          onClose={onClose}
          onSubmenu={submenu ? undefined : (index) => {
            const active = Array.from(panel.current?.querySelectorAll(".menu-item:not(:disabled)") ?? []);
            returnTo.current = Math.max(0, active.indexOf(document.activeElement!));
            setSection(index);
          }}
          back={!!submenu}
        />
      </div>
      <div className="book-desktop-footer">
        <MenuList className="book-desktop-list" label="File actions" items={hintsBelow(footer) as MenuItem[]} style={{}} onClose={onClose} />
      </div>
    </div>
  );
}
