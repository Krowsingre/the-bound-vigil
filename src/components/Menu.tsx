import {
  createContext,
  forwardRef,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { Icon, type IconName } from "./Icon";
import { ProgressBar } from "./ProgressBar";
import { justClosed, menusFloat, openMenuPopup } from "./menuPopups";
import { noteMenuClosed, scrolledByPerson } from "./userScroll";
import { SearchBox } from "./SearchBox";

export interface MenuItem {
  label: string;
  id?: string;
  /** A small button at the row's right end (a cross by default), done without closing the menu. */
  closeAction?: { label: string; run: () => void; icon?: IconName; disabled?: boolean };
  icon?: IconName;
  hint?: string;
  /** A second, smaller line under the label, with a larger icon beside both. */
  description?: string;
  /** A bar under the description, 0 to 1 (sync's progress). */
  progress?: number;
  disabled?: boolean;
  danger?: boolean;
  /** Shown as a tick; the menu stays open so several can be toggled. */
  checked?: boolean;
  /** A tick at the row's right end beside its icon (what's showing now); unlike `checked`, choosing it closes the menu. */
  ticked?: boolean;
  /** With `checked`: turned round, so it's left out (shown as a cross). */
  excluded?: boolean;
  onSelect?: () => void;
  submenu?: MenuEntry[];
  /** Set in under the item above it, as one of its parts. */
  indent?: boolean;
}

export type MenuEntry = MenuItem | "divider" | { heading: ReactNode };

export const itemMenus = new WeakMap<Element, {
  label: string; items: () => MenuEntry[];
  book?: () => import("./ContextMenu").BookMenuContent;
}>();

/**
 * A button that opens a small dropdown. Closes on outside click or Escape.
 * The dropdown sits on top of the whole window, so a small card or a
 * scrolling row never cuts it off, and it opens upwards or inwards when there
 * isn't room below or to the side.
 */
/** Menus rendered outside a pane must still follow that pane’s visibility. */
export const MenusSuspended = createContext(false);

export function Menu({
  trigger,
  label,
  items: given,
  align = "end",
  className = "icon-btn",
  menuClassName = "",
  closeOnScroll = true,
  searchLabel,
}: {
  trigger: ReactNode;
  label: string;
  /** The entries, or a function that builds them only when the menu opens (cheap for long lists of cards). */
  items: MenuEntry[] | (() => MenuEntry[]);
  align?: "start" | "end";
  className?: string;
  /** Extra classes for the dropdown itself. */
  menuClassName?: string;
  closeOnScroll?: boolean;
  searchLabel?: string;
}) {
  const suspended = useContext(MenusSuspended);
  const [open, setOpen] = useState(false);
  /** Open in the menu window instead (see menuPopups). */
  const [floating, setFloating] = useState(false);
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const [section, setSection] = useState<number | null>(null);
  const build = typeof given === "function" ? given : null;
  // Built only while open, and again on each change then, so a tick that leaves it open shows the new choice.
  const items: MenuEntry[] = build ? (open ? build() : []) : (given as MenuEntry[]);
  const hasSubmenus = items.some((item) => typeof item === "object" && "submenu" in item && item.submenu?.length);
  const group = section === null ? undefined : items[section];
  const submenu = group && typeof group === "object" && "label" in group ? group.submenu : undefined;
  const visible: MenuEntry[] = submenu ? [
    { label: "Back", icon: "arrowLeft", onSelect: () => setSection(null) },
    "divider",
    ...submenu,
  ] : items;
  const term = query.trim().toLowerCase();
  const results = term ? visible.filter((item): item is MenuItem =>
    typeof item === "object" && "label" in item && !!item.id &&
    [item.label, item.hint, item.description].some((text) => text?.toLowerCase().includes(term))) : visible;
  const closeMenu = () => { setOpen(false); setSection(null); setQuery(""); };
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const stableSize = useRef<CSSProperties | null>(null);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element) return;
    itemMenus.set(element, { label, items: build ?? (() => given as MenuEntry[]) });
    return () => { itemMenus.delete(element); };
  }, [label, given, build]);

  useLayoutEffect(() => {
    if (!open) {
      stableSize.current = null;
      return;
    }
    const button = root.current?.getBoundingClientRect();
    const element = menu.current;
    if (!button || !element) return;
    if (stableSize.current) {
      element.scrollTop = 0;
      return;
    }
    const box = element.getBoundingClientRect();
    const naturalHeight = element.scrollHeight + element.offsetHeight - element.clientHeight;
    const gap = 6;
    const margin = 8;
    const below = button.bottom + gap;
    const roomBelow = window.innerHeight - margin - below;
    const roomAbove = button.top - gap - margin;
    // Below when it fits, or when there's more room there; a long menu (a big
    // library's genres) then scrolls inside the room it has.
    const goBelow = naturalHeight <= roomBelow || roomBelow >= roomAbove;
    const available = Math.max(0, goBelow ? roomBelow : roomAbove);
    const height = Math.min(naturalHeight, available);
    const top = goBelow ? below : button.top - gap - height;
    const preferred = align === "end" ? button.right - box.width : button.left;
    const left = Math.max(
      margin,
      Math.min(preferred, window.innerWidth - margin - box.width),
    );
    const position = { top: Math.max(margin, top), left, maxHeight: available };
    if (hasSubmenus) {
      stableSize.current = { ...position, width: box.width, height };
    }
    setPlace(stableSize.current ?? position);
  }, [open, align, hasSubmenus, visible.length, section]);

  useEffect(() => {
    if (!open) return;
    const inside = (target: EventTarget | null) =>
      root.current?.contains(target as Node) ||
      menu.current?.contains(target as Node);
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !inside(e.target))
        closeMenu();
    };
    // The dropdown is pinned to the window, so it closes rather than drift
    // away from its button when the page scrolls or the window changes size.
    // Only your own scrolling: the page shifting by itself after a refresh leaves it open.
    const away = (e: Event) => {
      if (inside(e.target)) return;
      if (!scrolledByPerson()) return noteMenuClosed("kept open: the page moved by itself");
      noteMenuClosed("you scrolled");
      closeMenu();
    };
    const shut = closeMenu;
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    if (closeOnScroll) document.addEventListener("scroll", away, true);
    window.addEventListener("resize", shut);
    (search.current ?? menu.current?.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)"))?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
      document.removeEventListener("scroll", away, true);
      window.removeEventListener("resize", shut);
    };
  }, [open, section, closeOnScroll]);

  useEffect(() => {
    if (!suspended) return;
    setOpen(false);
    setSection(null);
    setQuery("");
  }, [suspended]);

  useEffect(() => {
    if (!open) setPlace({ visibility: "hidden" });
  }, [open]);

  return (
    <div className="menu-root" ref={root}>
      <button
        type="button"
        className={className}
        aria-label={label}
        title={label}
        aria-haspopup="menu"
        aria-expanded={open || floating}
        onClick={() => {
          if (open) return closeMenu();
          // Over a website in Nexus, in a window of its own (see menuPopups).
          if (menusFloat() && !searchLabel) {
            if (floating || justClosed(label)) return;
            const box = root.current?.getBoundingClientRect();
            if (box) {
              setFloating(true);
              void openMenuPopup(label, build ? build() : items, { x: box.left, y: box.top, width: box.width, height: box.height }, align).finally(() => setFloating(false));
              return;
            }
          }
          setOpen(true);
        }}
      >
        {trigger}
      </button>
      {open && !suspended &&
        createPortal(
          <MenuList
            ref={menu}
            label={label}
            items={results}
            before={searchLabel && <SearchBox ref={search} className="browser-tab-search" aria-label={searchLabel} placeholder={searchLabel}
              value={query} onValue={setQuery} onKeyDown={(event) => {
                if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
                event.preventDefault();
                const first = results.find((item): item is MenuItem => typeof item === "object" && "label" in item && !!item.id && !item.disabled);
                if (first) { closeMenu(); first.onSelect?.(); }
              }} />}
            empty={term && results.length === 0 ? "No matching open tabs." : undefined}
            className={menuClassName}
            style={place}
            onClose={closeMenu}
            onSubmenu={submenu ? undefined : setSection}
            back={!!submenu}
          />,
          document.body,
        )}
    </div>
  );
}

/** The dropdown's list itself, for a Menu or a right-click menu. */
export const MenuList = forwardRef<
  HTMLDivElement,
  {
    label: string;
    items: MenuEntry[];
    className?: string;
    style: CSSProperties;
    onClose: () => void;
    onSubmenu?: (index: number) => void;
    back?: boolean;
    before?: ReactNode;
    empty?: string;
  }
>(function MenuList({ label, items, className = "", style, onClose, onSubmenu, back, before, empty }, ref) {
  const onKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const buttons = [
      ...e.currentTarget.querySelectorAll<HTMLButtonElement>(
        ".menu-item:not(:disabled)",
      ),
    ];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    const next = at < 0 ? (e.key === "ArrowDown" ? 0 : buttons.length - 1) :
      (at + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
    buttons[next]?.focus({ preventScroll: true });
  };
  return (
    <div
      ref={ref}
      className={`menu menu-floating ${className}`.trim()}
      role="menu"
      aria-label={label}
      style={style}
      onKeyDown={onKeyDown}
    >
      {before}
      {empty && <p className="menu-heading">{empty}</p>}
      {items.map((item, i) => {
        if (item !== "divider" && "label" in item) {
          const row = (
            <button
              key={item.id ?? i}
              type="button"
              role={item.checked === undefined ? "menuitem" : "menuitemcheckbox"}
              aria-haspopup={item.submenu ? "menu" : undefined}
              aria-checked={item.excluded ? "mixed" : item.checked}
              className={`menu-item${item.danger ? " menu-item-danger" : ""}${item.excluded ? " menu-item-excluded" : ""}${item.description ? " has-description" : ""}${item.indent ? " menu-item-indent" : ""}`}
              disabled={item.disabled}
              onClick={() => {
                if (item.submenu && onSubmenu) {
                  onSubmenu(i);
                  return;
                }
                if (item.checked === undefined && !(back && i === 0)) onClose();
                item.onSelect?.();
              }}
            >
              {item.checked !== undefined ? (
                <span className="menu-check">
                  {item.excluded ? <Icon name="close" size={16} /> : item.checked && <Icon name="check" size={16} />}
                </span>
              ) : (
                item.icon && <Icon name={item.icon} size={item.description ? 24 : 16} />
              )}
              {item.description ? (
                <span className="menu-label">
                  {item.label}
                  <span className="menu-description">{item.description}</span>
                  {item.progress !== undefined && <ProgressBar value={item.progress} label={item.description} />}
                </span>
              ) : (
                <span className="menu-label">{item.label}</span>
              )}
              {item.submenu && <Icon name="chevronRight" size={14} />}
              {(item.excluded ? "Hidden" : item.hint) && <span className="menu-hint">{item.excluded ? "Hidden" : item.hint}</span>}
              {item.ticked && <span className="menu-tick" aria-label="Showing"><Icon name="check" size={16} /></span>}
            </button>
          );
          if (!item.closeAction) return row;
          const action = item.closeAction;
          return <div className="menu-row-action" key={item.id ?? i}>
            {row}
            <button type="button" role="menuitem" className="menu-item menu-row-close" aria-label={action.label} title={action.label} disabled={action.disabled}
              onClick={(event) => {
                const row = event.currentTarget.parentElement;
                const next = row?.nextElementSibling ?? row?.previousElementSibling;
                action.run();
                requestAnimationFrame(() => next?.querySelector<HTMLButtonElement>(".menu-row-close, .menu-item")?.focus());
              }}>
              <Icon name={action.icon ?? "close"} size={action.icon ? 16 : 14} />
            </button>
          </div>;
        }
        return item === "divider"
          ? <div key={i} className="menu-divider" role="separator" />
          : <div key={i} className="menu-heading">{item.heading}</div>;
      })}
    </div>
  );
});
