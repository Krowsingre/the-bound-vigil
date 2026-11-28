// Attunement › Management › Suggestions (embre, 28 November): fixes to books'
// details found without AI, each approved or denied. Many can be chosen at
// once (Shift picks a run); every answer can be undone; a denied suggestion
// never comes back.

import { useCallback, useEffect, useState } from "react";
import { api } from "../api";
import type { Suggestion } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { rowPick, useRangePick, withShift } from "../lib/rangePick";
import { AtRow, AtRows, AtSection } from "./attune";

export function SuggestionsSection() {
  const [count, setCount] = useState<number | null>(null);
  const [open, setOpen] = useState(false);
  const recount = useCallback(() => void api.suggestionCount?.().then(setCount, () => setCount(null)), []);
  useEffect(() => {
    recount();
    window.addEventListener("focus", recount);
    return () => window.removeEventListener("focus", recount);
  }, [recount]);
  if (!api.suggestions) return null;
  return (
    <AtSection id="suggestions" title="Suggestions">
      <AtRows>
        <AtRow label="Suggestions" hint={count == null ? undefined : count ? `${count.toLocaleString()} waiting` : "None waiting"}>
          <button type="button" className="btn btn-quiet" disabled={!count} onClick={() => setOpen(true)}>
            Review
          </button>
        </AtRow>
      </AtRows>
      {open && <SuggestionsDialog onClose={() => (setOpen(false), recount())} />}
    </AtSection>
  );
}

function SuggestionsDialog({ onClose }: { onClose: () => void }) {
  const toast = useToast();
  const [list, setList] = useState<Suggestion[] | null>(null);
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const pickRange = useRangePick();
  const load = useCallback(() => void api.suggestions!().then(setList, () => setList([])), []);
  useEffect(load, [load]);

  const answer = async (ids: string[], to: "approved" | "denied") => {
    if (!ids.length) return;
    setBusy(true);
    try {
      await api.answerSuggestions!(ids, to);
      setChosen(new Set());
      load();
      toast(`${to === "approved" ? "Approved" : "Denied"} ${ids.length.toLocaleString()}.`, {
        label: "Undo",
        run: () => void api.answerSuggestions!(ids, "open").then(load),
      });
    } catch (e) {
      toast(String(e).replace(/^Error: /, ""));
    } finally {
      setBusy(false);
    }
  };
  const order = list?.map((s) => s.id) ?? [];
  const all = !!list?.length && chosen.size === list.length;

  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog suggestions-dialog" role="dialog" aria-label="Suggestions" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <div className="shortcuts-sheet-head">
          <h2>Suggestions</h2>
          <button type="button" className="icon-btn" aria-label="Close" autoFocus onClick={onClose}>
            <Icon name="close" size={18} />
          </button>
        </div>
        {list && list.length > 0 && (
          <div className="suggestions-bar">
            <label className="suggestions-all">
              <input type="checkbox" checked={all} onChange={() => setChosen(all ? new Set() : new Set(order))} />
              <span>{chosen.size ? `${chosen.size.toLocaleString()} chosen` : "All"}</span>
            </label>
            <button type="button" className="btn btn-quiet" disabled={busy || !chosen.size} onClick={() => void answer([...chosen], "denied")}>
              Deny
            </button>
            <button type="button" className="btn btn-primary" disabled={busy || !chosen.size} onClick={() => void answer([...chosen], "approved")}>
              Approve
            </button>
          </div>
        )}
        {list && !list.length && <p className="muted">None waiting.</p>}
        <ul className="suggestions-list">
          {list?.map((s) => {
            const pick = (shift: boolean) => setChosen(new Set(pickRange(chosen, order, s.id, shift)));
            return (
              <li key={s.id} className={`suggestion is-pickable${chosen.has(s.id) ? " is-chosen" : ""}`} {...rowPick(pick)}>
                <input type="checkbox" aria-label={`Choose ${s.title}`} checked={chosen.has(s.id)} onChange={(e) => pick(withShift(e))} />
                <span className="suggestion-text">
                  <strong>{s.title}</strong>
                  <span className="suggestion-change">
                    <span className="suggestion-reason">{s.reason}</span>
                    <span className="suggestion-was">{s.was}</span>
                    <Icon name="arrowRight" size={14} />
                    <span className="suggestion-now">{s.now}</span>
                  </span>
                </span>
                <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={() => void answer([s.id], "denied")}>
                  Deny
                </button>
                <button type="button" className="btn btn-quiet btn-small" disabled={busy} onClick={() => void answer([s.id], "approved")}>
                  Approve
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </div>
  );
}
