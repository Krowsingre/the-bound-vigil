// The right-click menu. Anything can open one with `openContextMenu`; the one
// host in App draws it where the pointer is, and closes it on a click away,
// Escape, scrolling or resizing, as the "…" menus do.

import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { createPortal } from "react-dom";
import { itemMenus, MenuList, type MenuEntry, type MenuItem } from "./Menu";
import { menusFloat, openMenuPopup } from "./menuPopups";
import { isApp, isIOS, isAndroid } from "../api";
import { useDownloadsChanging } from "../library/cloudDownloads";
import { DesktopBookMenu } from "./DesktopBookMenu";
import { MobileBookMenu, type MobileBookMenuContent } from "./MobileBookMenu";
import { noteMenuClosed, onLeftApp, scrolledByPerson } from "./userScroll";

export interface BookMenuContent {
  title: string;
  book: MenuEntry[];
  library: MenuEntry[];
  mobileBook: MenuEntry[];
  mobileLibrary: MenuEntry[];
  file: MenuEntry[];
  desktopFooter: MenuItem[];
  footer: MenuItem[];
  /** The computer menu's first tab, when it isn't "Book": a series' or album's. */
  primaryTab?: string;
}
type BuildBookMenu = () => BookMenuContent;
type BuildMobileSheet = () => MobileBookMenuContent;

export const compactBookMenu = () => isApp ? isIOS || isAndroid
  : typeof matchMedia === "function" && matchMedia("(pointer: coarse) and (max-width: 760px)").matches;

interface Request {
  x: number;
  y: number;
  label: string;
  items: MenuEntry[];
  book?: BuildBookMenu;
  sheet?: BuildMobileSheet;
  opener?: HTMLElement;
  serial?: number;
}

let menuSerial = 0;
let listener: ((request: Request) => void) | null = null;

/** Opens a menu at the pointer instead of the browser's own. */
export function openContextMenu(e: React.MouseEvent, label: string, items: MenuEntry[], book?: BuildBookMenu) {
  if (!listener) return;
  e.preventDefault();
  e.stopPropagation();
  const opener = e.currentTarget instanceof HTMLElement ? e.currentTarget : undefined;
  const rect = opener?.getBoundingClientRect();
  openContextMenuAt(e.clientX || rect?.left || 0, e.clientY || rect?.bottom || 0, label, items, book, opener);
}

/** Opens a menu at a point, for one whose items arrive after the click (the browser's Back list). */
export function openContextMenuAt(x: number, y: number, label: string, items: MenuEntry[], book?: BuildBookMenu, opener?: HTMLElement) {
  // Over a website in Nexus, in a window of its own (see menuPopups).
  if (menusFloat() && !book) void openMenuPopup(label, items, { x, y, width: 0, height: 0 }, "point");
  else listener?.({ x, y, label, items, book, opener });
}

/** An Archive stack has desktop actions of its own, but shares the mobile book sheet. */
export function openMobileBookSheet(label: string, sheet: BuildMobileSheet, opener?: HTMLElement) {
  listener?.({ x: 0, y: 0, label, items: [], sheet, opener });
}

let held: { timer: number; x: number; y: number } | null = null;
/** A press that opened a menu doesn't also click what was under the finger. */
let swallowClickUntil = 0;

const letGo = () => {
  if (held) window.clearTimeout(held.timer);
  held = null;
};

/** Holding a finger on something opens its menu, as a right-click does
 *  (iPhone has no right-click). Spread onto the element. */
export function holdForMenu(label: string, items: () => MenuEntry[], book?: BuildBookMenu, sheet?: BuildMobileSheet) {
  return {
    "data-hold": "",
    onTouchStart: (e: React.TouchEvent) => {
      letGo();
      if (e.touches.length !== 1) return;
      const { clientX: x, clientY: y } = e.touches[0];
      const opener = e.currentTarget instanceof HTMLElement ? e.currentTarget : undefined;
      held = {
        x,
        y,
        timer: window.setTimeout(() => {
          held = null;
          swallowClickUntil = Date.now() + 800;
          navigator.vibrate?.(10);
          if (sheet && compactBookMenu()) openMobileBookSheet(label, sheet, opener);
          else listener?.({ x, y, label, items: items(), book, opener });
        }, 500),
      };
    },
    onTouchMove: (e: React.TouchEvent) => {
      const t = e.touches[0];
      if (held && t && Math.hypot(t.clientX - held.x, t.clientY - held.y) > 10) letGo();
    },
    onTouchEnd: letGo,
    onTouchCancel: letGo,
    onClickCapture: (e: React.MouseEvent) => {
      if (Date.now() < swallowClickUntil) {
        swallowClickUntil = 0;
        e.preventDefault();
        e.stopPropagation();
      }
    },
    onContextMenu: (e: React.MouseEvent) => {
      // A phone that has its own long-press menu event: one menu, not two.
      letGo();
      if (sheet && compactBookMenu()) {
        e.preventDefault();
        e.stopPropagation();
        openMobileBookSheet(label, sheet, e.currentTarget instanceof HTMLElement ? e.currentTarget : undefined);
      } else openContextMenu(e, label, items(), book);
    },
  };
}

export function ContextMenuHost() {
  const [section, setSection] = useState<number | null>(null);
  const [request, setRequest] = useState<Request | null>(null);
  const [place, setPlace] = useState<CSSProperties>({ visibility: "hidden" });
  const menu = useRef<HTMLDivElement>(null);
  const sizedRequest = useRef<Request | null>(null);
  const compact = compactBookMenu();
  const isSheet = !!request && (!!request.sheet || (compact && !!request.book));
  useDownloadsChanging();

  useEffect(() => {
    listener = (r) => {
      setPlace({ visibility: "hidden" });
      setSection(null);
      setRequest({ ...r, serial: ++menuSerial });
    };
    return () => {
      listener = null;
    };
  }, []);

  useEffect(() => {
    const ownerSelector = "[data-item-menu], li, tr, article";
    const fromItem = (event: MouseEvent) => {
      if (event.defaultPrevented || !(event.target instanceof Element)) return;
      if (event.target.closest("input, textarea, select, [contenteditable]:not([contenteditable=false]), [role=menu]")) return;
      const owner = event.target.closest(ownerSelector);
      if (!owner) return;
      const roots = [...owner.querySelectorAll(".menu-root")].filter((root) => root.closest(ownerSelector) === owner);
      const target = event.target.closest(".menu-root");
      const root = target && roots.includes(target) ? target : roots.length === 1 ? roots[0] : null;
      const found = root && itemMenus.get(root);
      const request = found && { label: found.label, items: found.items(), book: found.book };
      if (!request?.items.length && !request?.book) return;
      event.preventDefault();
      letGo();
      const bounds = owner.getBoundingClientRect();
      const keyboard = event.clientX === 0 && event.clientY === 0;
      openContextMenuAt(keyboard ? bounds.left : event.clientX, keyboard ? bounds.bottom : event.clientY, request.label, request.items, request.book, owner instanceof HTMLElement ? owner : undefined);
    };
    document.addEventListener("contextmenu", fromItem);
    return () => document.removeEventListener("contextmenu", fromItem);
  }, []);

  useLayoutEffect(() => {
    const element = menu.current;
    if (!request || !element || isSheet) return;
    if (sizedRequest.current === request) {
      element.scrollTop = 0;
      return;
    }
    const box = element.getBoundingClientRect();
    const margin = 8;
    const left = Math.max(margin, Math.min(request.x + box.width > window.innerWidth - margin ? request.x - box.width : request.x, window.innerWidth - box.width - margin));
    const top = Math.max(margin, Math.min(request.y, window.innerHeight - margin - box.height));
    const stable = request.items.some((item) => typeof item === "object" && "submenu" in item && item.submenu?.length);
    sizedRequest.current = stable ? request : null;
    setPlace({ top, left, ...(stable ? { width: box.width, height: box.height } : {}) });
  }, [request, section, isSheet]);

  useEffect(() => {
    if (!request) return;
    const shut = () => setRequest(null);
    const escape = () => {
      shut();
      if ((request.book || request.sheet) && request.opener?.isConnected) request.opener.focus({ preventScroll: true });
    };
    const away = (e: Event) => {
      if (!menu.current?.contains(e.target as Node)) {
        noteMenuClosed("a click elsewhere");
        shut();
      }
    };
    // Only your own scrolling closes it: the page shifting by itself after a refresh doesn't.
    const scrolled = (e: Event) => {
      if (menu.current?.contains(e.target as Node)) return;
      if (!scrolledByPerson()) return noteMenuClosed("kept open: the page moved by itself");
      noteMenuClosed("you scrolled");
      shut();
    };
    const resized = () => {
      if (isSheet) return;
      noteMenuClosed("the window changed size");
      shut();
    };
    const key = (e: KeyboardEvent) => { if (!e.defaultPrevented && e.key === "Escape") escape(); };
    document.addEventListener("pointerdown", away);
    document.addEventListener("scroll", scrolled, true);
    document.addEventListener("keydown", key);
    window.addEventListener("resize", resized);
    const leftApp = onLeftApp(shut);
    if (!request.book && !isSheet) menu.current?.querySelector<HTMLButtonElement>(".menu-item:not(:disabled)")?.focus({ preventScroll: true });
    else if (!isSheet) menu.current?.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("scroll", scrolled, true);
      document.removeEventListener("keydown", key);
      window.removeEventListener("resize", resized);
      leftApp();
    };
  }, [request, section, isSheet]);

  if (!request) return null;
  if (request.book || request.sheet) {
    const content = request.book?.();
    const sheet = request.sheet?.() ?? (compact && content
      ? { title: content.title, book: content.mobileBook, library: content.mobileLibrary, file: content.file, footer: content.footer }
      : undefined);
    const onClose = () => setRequest(null);
    return createPortal(
      <div key={request.serial} ref={menu} style={sheet ? undefined : { position: "fixed", zIndex: 220, ...place }}>
        {sheet ? <MobileBookMenu {...sheet} onClose={onClose} />
          : content && <DesktopBookMenu title={content.title} book={content.book} library={content.library} footer={content.desktopFooter} primaryTab={content.primaryTab} onClose={onClose} />}
      </div>,
      document.body,
    );
  }
  const group = section === null ? undefined : request.items[section];
  const submenu = group && typeof group === "object" && "label" in group ? group.submenu : undefined;
  const items: MenuEntry[] = submenu
    ? [{ label: "Back", icon: "arrowLeft", onSelect: () => setSection(null) }, "divider", ...submenu]
    : request.items;
  return createPortal(
    <MenuList ref={menu} label={request.label} items={items} back={!!submenu} onSubmenu={submenu ? undefined : setSection} style={place} onClose={() => setRequest(null)} />,
    document.body,
  );
}
