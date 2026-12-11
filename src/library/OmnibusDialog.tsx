import { useState } from "react";
import type { SeriesMatch } from "../api/types";
import { Dialog } from "../components/Dialog";

/**
 * Mark as omnibus (embre, 10 December): the first and last book of the
 * series it holds, and, when its details name other series none of whose
 * lists has it, which of them it replaces.
 */
export function OmnibusDialog({
  series,
  match,
  onClose,
  onSave,
}: {
  series: string;
  match: SeriesMatch;
  onClose: () => void;
  onSave: (start: number, end: number, replace: string | null) => void;
}) {
  const [start, setStart] = useState(String(match.position ?? 1));
  const [end, setEnd] = useState(match.end != null ? String(match.end) : "");
  const [replace, setReplace] = useState(match.replace?.[0] ?? "");
  const first = Number(start.replace(",", "."));
  const last = Number(end.replace(",", "."));
  const valid = start.trim() !== "" && end.trim() !== "" && Number.isFinite(first) && Number.isFinite(last) && first >= 0 && last > first && last - first <= 100;
  return (
    <Dialog
      as="form"
      className="dialog omnibus-dialog"
      aria-label="Mark as omnibus"
      onClose={onClose}
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) onSave(first, last, replace || null);
      }}
    >
      <h2>Mark as omnibus</h2>
      <p>
        <strong>{match.book.title}</strong>
      </p>
      <p className="muted">Which books of {series} does it hold?</p>
      <div className="omnibus-range">
        <label className="field">
          <span>From book</span>
          <input inputMode="decimal" value={start} onChange={(e) => setStart(e.target.value)} autoFocus />
        </label>
        <label className="field">
          <span>To book</span>
          <input inputMode="decimal" value={end} onChange={(e) => setEnd(e.target.value)} />
        </label>
      </div>
      {!!match.replace?.length && (
        <label className="field">
          <span>Instead of</span>
          <select value={replace} onChange={(e) => setReplace(e.target.value)}>
            {match.replace.map((label) => (
              <option key={label} value={label}>
                {label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn btn-primary" disabled={!valid}>
          Mark as omnibus
        </button>
      </div>
    </Dialog>
  );
}
