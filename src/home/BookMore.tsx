// A book's ••• button: the same menu as right-click or a long press, in every
// place a book is shown (consistency audit, 3 December).

import { useContext, useLayoutEffect, useRef } from "react";
import { useDownloadsChanging } from "../library/cloudDownloads";
import type { BookPreview } from "../api/types";
import { Icon } from "../components/Icon";
import { Menu, itemMenus, MenusSuspended } from "../components/Menu";
import { compactBookMenu, openContextMenuAt } from "../components/ContextMenu";
import { bookMenu, desktopBookMenu, type BookActions } from "./bookActions";

export function BookMore({ book, actions, around, className, size, align }: {
  book: BookPreview;
  actions: BookActions;
  /** The books it's shown among, for Previous and Next in Edit info. */
  around?: BookPreview[];
  className?: string;
  size?: number;
  align?: "start" | "end";
}) {
  useDownloadsChanging();
  const mobile = compactBookMenu();
  const label = `More for ${book.title}`;
  const root = useRef<HTMLDivElement>(null);
  const suspended = useContext(MenusSuspended);
  useLayoutEffect(() => {
    const element = root.current;
    if (!element || suspended || !mobile) return;
    itemMenus.set(element, { label, items: () => [], book: () => bookMenu(book, actions, around) });
    return () => { itemMenus.delete(element); };
  }, [label, book, actions, around, suspended, mobile]);
  if (!mobile) return <Menu label={label} className={className} trigger={<Icon name="more" size={size} />}
    items={() => desktopBookMenu(book, actions, around)} align={align} />;
  return <div className="menu-root" ref={root}><button type="button" className={className ?? "icon-btn"} aria-label={label} title={label}
    aria-haspopup="dialog"
    onClick={(e) => {
      e.stopPropagation();
      if (suspended) return;
      const trigger = e.currentTarget;
      const box = trigger.getBoundingClientRect();
      openContextMenuAt(align === "start" ? box.left : box.right, box.bottom, label, [], () => bookMenu(book, actions, around), trigger);
    }}>
    <Icon name="more" size={size} />
  </button></div>;
}
