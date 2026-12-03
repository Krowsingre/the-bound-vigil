// One dialog piece for every dialog in TBV (consistency audit, 3 December):
// the dimmed backdrop, closing by a click outside it or Escape, and the
// dialog role, built once instead of by hand in each dialog.

import { useEffect, useRef, type FormHTMLAttributes, type HTMLAttributes, type KeyboardEvent, type ReactNode } from "react";

type Props = Omit<HTMLAttributes<HTMLElement> & FormHTMLAttributes<HTMLFormElement>, "children"> & {
  /** Closes it: a click on the backdrop, or Escape. */
  onClose: () => void;
  /** A form, for dialogs that submit with Enter. */
  as?: "div" | "form";
  /** False when the dialog's own onKeyDown decides what Escape does (a step back first, say). */
  closeOnEscape?: boolean;
  /** Classes for the backdrop as well as `dialog-backdrop`. */
  backdropClassName?: string;
  children?: ReactNode;
};

export function Dialog({ onClose, as = "div", closeOnEscape = true, backdropClassName, children, onKeyDown, role = "dialog", ...rest }: Props) {
  const panel = useRef<HTMLElement | null>(null);
  // Focus starts in the dialog (unless something in it took it already), so Escape
  // and the keyboard reach it at once, not the page behind.
  useEffect(() => {
    const here = panel.current;
    if (here && !here.contains(document.activeElement)) here.focus({ preventScroll: true });
  }, []);
  const keys = (e: KeyboardEvent<HTMLElement>) => {
    onKeyDown?.(e as KeyboardEvent<HTMLFormElement>);
    if (closeOnEscape && e.key === "Escape") onClose();
  };
  return (
    <div className={`dialog-backdrop${backdropClassName ? ` ${backdropClassName}` : ""}`} onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      {as === "form"
        ? <form ref={(el) => { panel.current = el; }} tabIndex={-1} role={role} {...rest} onKeyDown={keys}>{children}</form>
        : <div ref={(el) => { panel.current = el; }} tabIndex={-1} role={role} {...(rest as HTMLAttributes<HTMLDivElement>)} onKeyDown={keys}>{children}</div>}
    </div>
  );
}
