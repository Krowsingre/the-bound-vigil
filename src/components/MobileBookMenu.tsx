import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { Icon } from "./Icon";
import type { MenuEntry, MenuItem } from "./Menu";
import "../styles/mobile-book-menu.css";

export interface MobileBookMenuContent {
  title: string;
  book: MenuEntry[];
  library: MenuEntry[];
  file: MenuEntry[];
  footer: MenuEntry[];
  /** The first tab: "Book", "Series", "Album", or what's chosen ("Books", "Documents"…). */
  primarySection?: string;
  scope?: string;
}

type MobileBookMenuProps = MobileBookMenuContent & { onClose: () => void };

/**
 * A long-press action sheet in the computer menu's shape (embre, 30 December): a Book (or
 * Series, Album) tab and a Library tab, with the file actions fixed at its foot, sized for touch.
 */
export function MobileBookMenu({ title, book, library, file, footer, primarySection = "Book", scope, onClose }: MobileBookMenuProps) {
  const [path, setPath] = useState<MenuItem[]>([]);
  const [tab, setTab] = useState<"primary" | "library">(book.length || !library.length ? "primary" : "library");
  const panel = useRef<HTMLElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const id = useId();
  const step = path.at(-1);

  useLayoutEffect(() => {
    const previous = document.activeElement;
    panel.current?.focus({ preventScroll: true });
    return () => {
      requestAnimationFrame(() => {
        if (document.activeElement === document.body && previous instanceof HTMLElement && previous.isConnected)
          previous.focus({ preventScroll: true });
      });
    };
  }, []);

  useLayoutEffect(() => {
    if (!body.current) return;
    body.current.scrollTop = 0;
    if (step) body.current.querySelector<HTMLButtonElement>(".mobile-book-menu-back")?.focus({ preventScroll: true });
  }, [step, tab]);

  const back = () => {
    const restore = step?.label;
    setPath((current) => current.slice(0, -1));
    requestAnimationFrame(() => {
      if (!restore) return;
      [...panel.current?.querySelectorAll<HTMLButtonElement>(".mobile-book-menu-row") ?? []]
        .find((el) => el.dataset.action === restore)?.focus({ preventScroll: true });
    });
  };
  const keys = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Tab") return;
    const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
      'button:not(:disabled), [tabindex="0"]',
    ));
    const index = focusable.indexOf(document.activeElement as HTMLElement);
    if (index < 0 || (!event.shiftKey && index === focusable.length - 1) || (event.shiftKey && index === 0)) {
      event.preventDefault();
      focusable[event.shiftKey ? focusable.length - 1 : 0]?.focus();
    }
  };

  const rows = (entries: MenuEntry[], primary = false) => entries.map((item, index) => {
    if (item === "divider") return <hr key={index} className="mobile-book-menu-divider" />;
    if (!("label" in item)) return <div key={index} className="mobile-book-menu-custom-row">{item.heading}</div>;
    const removeDownload = item.label.startsWith("Remove download");
    const label = item.label;
    const description = removeDownload ? undefined : item.description;
    // Keep any unavailable-state reason accessible, without adding flavor text to the row.
    const reason = removeDownload && !item.disabled ? undefined : item.hint;
    const submenu = !!item.submenu?.length;
    return (
      <button
        key={item.id ?? index}
        type="button"
        className={`mobile-book-menu-row${primary && index === 0 ? " is-primary" : ""}${item.danger ? " is-danger" : ""}`}
        data-action={item.label}
        disabled={item.disabled}
        aria-describedby={reason ? `${id}-reason-${item.id ?? item.label.replaceAll(/\W+/g, "-")}` : undefined}
        aria-pressed={item.checked}
        onClick={() => {
          if (submenu) {
            setPath((current) => {
              const at = current.indexOf(item);
              return at < 0 ? [...current, item] : current.slice(0, at + 1);
            });
            return;
          }
          if (item.checked === undefined) onClose();
          item.onSelect?.();
        }}
      >
        {item.icon && <Icon name={item.icon} size={17} />}
        <span className="mobile-book-menu-label">
          {label}
          {description && <small>{description}</small>}
          {reason && <small className={removeDownload ? "visually-hidden" : undefined}
            id={`${id}-reason-${item.id ?? item.label.replaceAll(/\W+/g, "-")}`}>{reason}</small>}
        </span>
        {submenu && <Icon name="chevronRight" size={14} className="mobile-book-menu-next" />}
      </button>
    );
  });
  const choose = (next: "primary" | "library") => {
    setPath([]);
    setTab(next);
  };
  const tabKey = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const next = event.key === "Home" ? "primary" : event.key === "End" ? "library" : tab === "primary" ? "library" : "primary";
    choose(next);
    document.getElementById(`${id}-${next}`)?.focus();
  };
  const tabs: ["primary" | "library", string][] = [["primary", primarySection], ["library", "Library"]];
  const shown = tab === "primary" ? book : library;

  const fileRows = file.length > 0 || footer.length > 0;
  return (
    <div className="mobile-book-menu-backdrop" onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }} onContextMenu={(event) => event.preventDefault()}>
      <section ref={panel} className="mobile-book-menu" role="dialog" aria-modal="true" aria-labelledby={id} aria-describedby={scope ? `${id}-scope` : undefined} tabIndex={-1} onKeyDown={keys}>
        <span className="mobile-book-menu-grab" aria-hidden="true" />
        <header className="mobile-book-menu-header">
          <div className="mobile-book-menu-heading"><h2 id={id} title={title}>{title}</h2>{scope && <p id={`${id}-scope`} className="mobile-book-menu-scope">{scope}</p>}</div>
          <button type="button" className="mobile-book-menu-close" aria-label="Close book menu" onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </header>
        <div className="mobile-book-menu-tabs" role="tablist" aria-label={`${primarySection} actions`}>
          {tabs.map(([key, name]) => (
            <button key={key} id={`${id}-${key}`} type="button" role="tab" aria-selected={tab === key} aria-controls={`${id}-panel`}
              tabIndex={tab === key ? 0 : -1} onClick={() => choose(key)} onKeyDown={tabKey}>{name}</button>
          ))}
        </div>
        <div ref={body} className="mobile-book-menu-body">
          {step ? (
            <>
              <button type="button" className="mobile-book-menu-row mobile-book-menu-back" aria-label={`Back from ${step.label}`} onClick={back}>
                <Icon name="arrowLeft" size={17} />
                <span className="mobile-book-menu-label">{step.label}</span>
              </button>
              {rows(step.submenu ?? [])}
            </>
          ) : (
            <div role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-${tab}`}>{rows(shown, tab === "primary")}</div>
          )}
        </div>
        {fileRows && <div className="mobile-book-menu-files" role="group" aria-label="File">{rows(file)}{rows(footer)}</div>}
      </section>
    </div>
  );
}
