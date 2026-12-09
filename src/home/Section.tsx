import { createContext, useContext, type ReactNode } from "react";
import { Icon } from "../components/Icon";

/**
 * Sanctum's folding rows on a computer (embre, 5 December): no bar of their own;
 * each card's title folds it, and folding one folds the card beside it too.
 */
export const SectionFold = createContext<{ open: boolean; toggle: () => void } | null>(null);

export function Section({
  title,
  onViewAll,
  titleAction,
  action,
  className = "",
  embedded = false,
  children,
}: {
  title: string;
  onViewAll?: () => void;
  titleAction?: { label: string; onClick: () => void; disabled?: boolean };
  /** Something else in the heading's row, such as a choice of period. */
  action?: ReactNode;
  className?: string;
  /** Used under an already titled tab; keep any secondary action at the bottom. */
  embedded?: boolean;
  children: ReactNode;
}) {
  const id = `section-${title.toLowerCase().replace(/\W+/g, "-")}`;
  const fold = useContext(SectionFold);
  if (embedded) return (
    <div className={`section ${className}`}>
      {children}
      {onViewAll && <div className="room-tab-foot"><button type="button" className="view-all" onClick={onViewAll}>View all <span aria-hidden>→</span></button></div>}
    </div>
  );
  return (
    <section className={`section ${className}${fold && !fold.open ? " is-folded" : ""}`} aria-labelledby={id}>
      <div className="section-head">
        {fold ? (
          <button type="button" className="section-fold" aria-expanded={fold.open} title={fold.open ? "Fold this row" : "Open this row"} onClick={fold.toggle}>
            <Icon name="chevronRight" size={14} />
            <h2 id={id} className="section-title">
              {title}
            </h2>
          </button>
        ) : (
          <h2 id={id} className="section-title">
            {titleAction ? (
              <button type="button" className="section-title-action" aria-label={titleAction.label} title={titleAction.label} onClick={titleAction.onClick} disabled={titleAction.disabled}>{title}</button>
            ) : title}
          </h2>
        )}
        {action}
        {onViewAll && (
          <button type="button" className="view-all" onClick={onViewAll}>
            View all <span aria-hidden>→</span>
          </button>
        )}
      </div>
      {(!fold || fold.open) && children}
    </section>
  );
}

export function EmptyNote({ children }: { children: ReactNode }) {
  return <p className="empty-note">{children}</p>;
}
