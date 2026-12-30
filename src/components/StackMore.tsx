import { useContext, useLayoutEffect, useRef } from "react";
import { compactBookMenu, holdForMenu, openContextMenuAt, openMobileBookSheet, type BookMenuContent } from "./ContextMenu";
import { Icon } from "./Icon";
import { itemMenus, MenusSuspended } from "./Menu";
import type { MobileBookMenuContent } from "./MobileBookMenu";

/** A stack's computer menu: the same tabs and fixed foot as a book's (embre, 30 December). */
export type StackMenuEntries = (name: string) => BookMenuContent;
export type StackSheet = (name: string) => MobileBookMenuContent;

/** Touching a group cover uses the same mobile sheet as its ellipsis; right-click the computer menu. */
export function holdForStack(name: string, entries?: StackMenuEntries, sheet?: StackSheet) {
  return entries ? holdForMenu(`More for ${name}`, () => [], () => entries(name), sheet && (() => sheet(name))) : {};
}

export function StackMore({ name, entries, sheet }: { name: string; entries: StackMenuEntries; sheet?: StackSheet }) {
  const suspended = useContext(MenusSuspended);
  const root = useRef<HTMLDivElement>(null);
  const label = `More for ${name}`;
  // Right-click anywhere on the stack's card opens this same menu.
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || suspended) return;
    itemMenus.set(element, { label, items: () => [], book: () => entries(name) });
    return () => { itemMenus.delete(element); };
  }, [label, name, entries, suspended]);
  return (
    <div className="menu-root" ref={root}>
      <button type="button" className="icon-btn" aria-label={label} title={label} aria-haspopup="dialog" onClick={(e) => {
        e.stopPropagation();
        if (suspended) return;
        const trigger = e.currentTarget;
        if (sheet && compactBookMenu()) return openMobileBookSheet(label, () => sheet(name), trigger);
        const box = trigger.getBoundingClientRect();
        openContextMenuAt(box.right, box.bottom, label, [], () => entries(name), trigger);
      }}>
        <Icon name="more" />
      </button>
    </div>
  );
}
