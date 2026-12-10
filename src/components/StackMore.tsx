import { useContext } from "react";
import { compactBookMenu, holdForMenu, openMobileBookSheet } from "./ContextMenu";
import { Icon } from "./Icon";
import { Menu, MenusSuspended, type MenuEntry } from "./Menu";
import type { MobileBookMenuContent } from "./MobileBookMenu";

export type StackMenuEntries = (name: string) => MenuEntry[];
export type StackSheet = (name: string) => MobileBookMenuContent;

/** Touching a group cover uses the same mobile sheet as its ellipsis. Desktop keeps the existing menu. */
export function holdForStack(name: string, entries?: StackMenuEntries, sheet?: StackSheet) {
  return entries ? holdForMenu(`More for ${name}`, () => entries(name), undefined, sheet && (() => sheet(name))) : {};
}

export function StackMore({ name, entries, sheet }: { name: string; entries: StackMenuEntries; sheet?: StackSheet }) {
  const suspended = useContext(MenusSuspended);
  const label = `More for ${name}`;
  if (!sheet || !compactBookMenu()) return <Menu label={label} trigger={<Icon name="more" />} items={() => entries(name)} />;
  return (
    <div className="menu-root">
      <button type="button" className="icon-btn" aria-label={label} title={label} aria-haspopup="dialog" onClick={(e) => {
        e.stopPropagation();
        if (!suspended) openMobileBookSheet(label, () => sheet(name), e.currentTarget);
      }}>
        <Icon name="more" />
      </button>
    </div>
  );
}
