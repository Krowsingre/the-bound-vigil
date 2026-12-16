// A sheet that rises from the bottom of a phone screen, at the height it
// needs: the same look as the book menu's sheet. Used by the phone's Filter
// and View sheets (12 December update plan).

import { useEffect, useId, useRef, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Icon } from "./Icon";
import "../styles/mobile-book-menu.css";

export function BottomSheet({ title, onClose, footer, className, children }: {
  title: string;
  /** A tap above the sheet, the close button or Escape. */
  onClose: () => void;
  /** Buttons kept in reach below the scrolling part. */
  footer?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    panel.current?.focus({ preventScroll: true });
  }, []);
  return createPortal(
    <div className="mobile-book-menu-backdrop" onClick={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section ref={panel} className={`mobile-book-menu bottom-sheet${className ? ` ${className}` : ""}`} role="dialog" aria-modal="true" aria-labelledby={id} tabIndex={-1}
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            onClose();
            return;
          }
          // Tab stays inside the sheet while it's open, as in the book menu.
          if (event.key !== "Tab") return;
          const focusable = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(
            'button:not(:disabled), input:not(:disabled), [tabindex="0"]',
          ));
          const index = focusable.indexOf(document.activeElement as HTMLElement);
          if (index < 0 || (!event.shiftKey && index === focusable.length - 1) || (event.shiftKey && index === 0)) {
            event.preventDefault();
            focusable[event.shiftKey ? focusable.length - 1 : 0]?.focus();
          }
        }}>
        <span className="mobile-book-menu-grab" aria-hidden="true" />
        <header className="mobile-book-menu-header">
          <div className="mobile-book-menu-heading"><h2 id={id}>{title}</h2></div>
          <button type="button" className="mobile-book-menu-close" aria-label={`Close ${title.toLowerCase()}`} onClick={onClose}>
            <Icon name="close" size={20} />
          </button>
        </header>
        <div className="mobile-book-menu-body bottom-sheet-body">{children}</div>
        {footer && <footer className="bottom-sheet-footer">{footer}</footer>}
      </section>
    </div>,
    document.body,
  );
}
