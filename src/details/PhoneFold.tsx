// A section of the iPhone book page that folds to one line (embre, 30 December):
// its name, a word on what's inside, and a chevron. Every one starts folded.

import { useState, type ReactNode } from "react";
import { Icon } from "../components/Icon";

export function PhoneFold({ title, summary, children }: { title: string; summary?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <section className={`phone-fold${open ? " is-open" : ""}`}>
      <button type="button" className="phone-fold-head" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        <span className="phone-fold-title">{title}</span>
        {summary && <span className="phone-fold-summary">{summary}</span>}
        <Icon name={open ? "chevronDown" : "chevronRight"} size={20} />
      </button>
      {open && <div className="phone-fold-body">{children}</div>}
    </section>
  );
}
