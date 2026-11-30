import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import type { GoalPeriod, ReadingGoal } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { finishedSince, periodStart } from "../lib/timeSpent";

const PERIOD_NAMES: { value: GoalPeriod; label: string; goal: string }[] = [
  { value: "day", label: "Day", goal: "Daily goal" },
  { value: "week", label: "Week", goal: "Weekly goal" },
  { value: "month", label: "Month", goal: "Monthly goal" },
  { value: "year", label: "Year", goal: "Yearly goal" },
];

/** How far through the goal's period now is, from 0 to 1. */
export function periodPassed(period: GoalPeriod, now = new Date()): number {
  const [y, m, d] = [now.getFullYear(), now.getMonth(), now.getDate()];
  const span = (from: Date, to: Date) => (now.getTime() - from.getTime()) / (to.getTime() - from.getTime());
  if (period === "day") return span(new Date(y, m, d), new Date(y, m, d + 1));
  if (period === "week") {
    const monday = d - ((now.getDay() + 6) % 7);
    return span(new Date(y, m, monday), new Date(y, m, monday + 7));
  }
  if (period === "month") return span(new Date(y, m, 1), new Date(y, m + 1, 1));
  return span(new Date(y, 0, 1), new Date(y + 1, 0, 1));
}

/** Books and audiobooks finished in the goal's period, and how that stands. */
export function goalProgress(goal: ReadingGoal, finishedDates: string[], now = new Date()) {
  const start = periodStart(goal.period === "day" ? "today" : goal.period, now)!;
  const done = finishedSince(finishedDates, start);
  const pace: "met" | "on" | "behind" = done >= goal.books ? "met" : done >= Math.floor(goal.books * periodPassed(goal.period, now)) ? "on" : "behind";
  return { done, pace };
}

const PACE_WORDS = { met: "Goal met", on: "On Pace", behind: "Behind" } as const;

/**
 * The reading goal (embre, 30 November): one joined control. "Reading Goal"
 * is the button and what's beside it belongs to it; a click changes the goal.
 * On a computer a strip across Sanctum; on a phone, small, in the top bar.
 */
export function ReadingGoalControl({ goal, finishedDates, compact = false, onChanged }: { goal: ReadingGoal | null; finishedDates: string[]; compact?: boolean; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const progress = goal ? goalProgress(goal, finishedDates) : null;
  const named = goal && PERIOD_NAMES.find((p) => p.value === goal.period)!;
  const fill = goal && progress ? `${Math.min(100, (progress.done / goal.books) * 100)}%` : "0%";
  const said = goal && progress ? `Reading goal: ${progress.done} of ${goal.books} books, ${named!.goal.toLowerCase()}. ${PACE_WORDS[progress.pace]}.` : "Reading goal: no goal set.";
  return (
    <>
      <button type="button" className={`reading-goal${compact ? " is-compact" : ""}`} aria-label={`${said} Change it`} onClick={() => setEditing(true)}>
        <span className="reading-goal-label">
          <Icon name="target" size={compact ? 16 : 22} />
          Reading Goal
        </span>
        <span className="reading-goal-body">
          {!goal || !progress ? (
            <span className="reading-goal-none">No goal set</span>
          ) : compact ? (
            <span className="reading-goal-compact">
              <span className="reading-goal-count num">
                {progress.done.toLocaleString()} / {goal.books.toLocaleString()}
              </span>
              <span className="reading-goal-bar" aria-hidden>
                <span style={{ width: fill }} />
              </span>
            </span>
          ) : (
            <>
              <span className="reading-goal-period">
                <span className="reading-goal-kind">{named!.goal}</span>
                <span className="reading-goal-books">
                  {goal.books.toLocaleString()} {goal.books === 1 ? "book" : "books"}
                </span>
              </span>
              <span className="reading-goal-bar" aria-hidden>
                <span style={{ width: fill }} />
              </span>
              <span className="reading-goal-count num">
                {progress.done.toLocaleString()} / {goal.books.toLocaleString()} {goal.books === 1 ? "book" : "books"}
              </span>
              <span className={`reading-goal-pace is-${progress.pace}`}>
                {progress.pace !== "behind" && <Icon name="check" size={14} />}
                {PACE_WORDS[progress.pace]}
              </span>
            </>
          )}
        </span>
      </button>
      {editing && (
        <GoalDialog
          goal={goal}
          onClose={(changed) => {
            setEditing(false);
            if (changed) onChanged();
          }}
        />
      )}
    </>
  );
}

function GoalDialog({ goal, onClose }: { goal: ReadingGoal | null; onClose: (changed: boolean) => void }) {
  const toast = useToast();
  const [books, setBooks] = useState(goal ? String(goal.books) : "");
  const [period, setPeriod] = useState<GoalPeriod>(goal?.period ?? "year");
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => form.current?.querySelector("input")?.focus(), []);
  const count = Number(books.trim());
  const valid = /^\d+$/.test(books.trim()) && count > 0 && count <= 100_000;
  const save = (n: number) => {
    if (!api.setReadingGoal) return;
    setSaving(true);
    api.setReadingGoal(n, period).then(
      () => onClose(true),
      (e: unknown) => {
        setSaving(false);
        toast(String(e).replace(/^Error: /, ""));
      },
    );
  };
  return (
    <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onClose(false)}>
      <form
        ref={form}
        className="dialog reading-goal-dialog"
        role="dialog"
        aria-label="Reading goal"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) save(count);
        }}
        onKeyDown={(e) => e.key === "Escape" && onClose(false)}
      >
        <h2>Reading goal</h2>
        <label className="field">
          <span>Books</span>
          <input inputMode="numeric" autoComplete="off" value={books} onChange={(e) => setBooks(e.target.value)} />
        </label>
        <div className="field">
          <span>Period</span>
          <div className="series-switch reading-goal-periods" role="radiogroup" aria-label="Period">
            {PERIOD_NAMES.map((p) => (
              <button key={p.value} type="button" role="radio" aria-checked={period === p.value} className={period === p.value ? "is-active" : undefined} onClick={() => setPeriod(p.value)}>
                {p.label}
              </button>
            ))}
          </div>
        </div>
        <div className="dialog-actions">
          {goal && (
            <button type="button" className="btn btn-quiet reading-goal-remove" disabled={saving} onClick={() => save(0)}>
              Remove goal
            </button>
          )}
          <button type="button" className="btn btn-quiet" onClick={() => onClose(false)}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={!valid || saving}>
            Save
          </button>
        </div>
      </form>
    </div>
  );
}
