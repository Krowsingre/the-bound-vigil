// The phone's View button and sheet (12 December update plan, toolbar
// option 2): Sort, Filter and Select stay in the toolbar; View sits at the
// lower right and opens one sheet with the layout and series grouping, shared
// by the Archive, Resonance and collections. Phones only: the computer keeps
// its own buttons.

import { useEffect, useState } from "react";
import { BottomSheet } from "../components/BottomSheet";
import { Icon, type IconName } from "../components/Icon";
import type { SeriesGrouping } from "./libraryView";

export type ViewLayout<L extends string> = { value: L; label: string; icon: IconName };

/** Ways to arrange books, in embre's words ("Series first", 11 December), with the
 * icons from the approved View sheet picture. */
const GROUPINGS: { value: SeriesGrouping; label: string; icon: IconName }[] = [
  { value: "individual", label: "Individual", icon: "booksApart" },
  { value: "mixed", label: "Mixed stacks", icon: "stacksMixed" },
  { value: "seriesFirst", label: "Series first", icon: "stacksFirst" },
];

export function ViewButton<L extends string>({ layouts, layout, onLayout, grouping, onGrouping }: {
  layouts: ViewLayout<L>[];
  layout: L;
  onLayout: (layout: L) => void;
  /** Left out where series can't stack (a series' own page, reading lists). */
  grouping?: SeriesGrouping;
  onGrouping?: (grouping: SeriesGrouping) => void;
}) {
  const [open, setOpen] = useState(false);
  // Room at the end of the page, so the button never sits over the last
  // covers or their ••• for good.
  useEffect(() => {
    document.documentElement.classList.add("has-view-button");
    return () => document.documentElement.classList.remove("has-view-button");
  }, []);
  return (
    <>
      <button type="button" className="view-fab" aria-label="View" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        <Icon name={layouts.find((l) => l.value === layout)?.icon ?? "grid"} size={18} />
        <span>View</span>
      </button>
      {open && (
        <BottomSheet title="View" onClose={() => setOpen(false)} className="view-sheet">
          {layouts.length > 1 && (
            <section className="view-sheet-group" aria-label="Layout">
              <h3 className="mobile-book-menu-group-title">Layout</h3>
              <div className="view-sheet-choices" role="radiogroup" aria-label="Layout">
                {layouts.map((l) => (
                  <button key={l.value} type="button" role="radio" aria-checked={layout === l.value} onClick={() => onLayout(l.value)}>
                    <Icon name={l.icon} size={16} /> {l.label}
                  </button>
                ))}
              </div>
            </section>
          )}
          {grouping && onGrouping && (
            <section className="view-sheet-group" aria-label="Arrange books">
              <h3 className="mobile-book-menu-group-title">Arrange books</h3>
              <div className="view-sheet-choices is-stacked" role="radiogroup" aria-label="Arrange books">
                {GROUPINGS.map((g) => (
                  <button key={g.value} type="button" role="radio" aria-checked={grouping === g.value} onClick={() => onGrouping(g.value)}>
                    <Icon name={g.icon} size={26} />
                    <span>{g.label}</span>
                  </button>
                ))}
              </div>
            </section>
          )}
        </BottomSheet>
      )}
    </>
  );
}
