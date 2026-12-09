import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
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
  const span = (from: Date, to: Date) =>
    (now.getTime() - from.getTime()) / (to.getTime() - from.getTime());
  if (period === "day") return span(new Date(y, m, d), new Date(y, m, d + 1));
  if (period === "week") {
    const monday = d - ((now.getDay() + 6) % 7);
    return span(new Date(y, m, monday), new Date(y, m, monday + 7));
  }
  if (period === "month") return span(new Date(y, m, 1), new Date(y, m + 1, 1));
  return span(new Date(y, 0, 1), new Date(y + 1, 0, 1));
}

/** Books and audiobooks finished in the goal's period, and how that stands. */
export function goalProgress(
  goal: ReadingGoal,
  finishedDates: string[],
  now = new Date(),
) {
  const start = periodStart(
    goal.period === "day" ? "today" : goal.period,
    now,
  )!;
  const done = finishedSince(finishedDates, start);
  const expected = Math.floor(goal.books * periodPassed(goal.period, now));
  const pace: "met" | "on" | "behind" =
    done >= goal.books ? "met" : done >= expected ? "on" : "behind";
  // How far behind: a little (yellow on a phone) or a lot (red), a tenth of the goal or more.
  const far = expected - done >= Math.max(2, Math.ceil(goal.books / 10));
  return { done, pace, far };
}

const PACE_WORDS = {
  met: "Goal met",
  on: "On Pace",
  behind: "Behind",
} as const;

/**
 * The reading goal (embre, 30 November): one joined control. "Reading Goal"
 * is the button and what's beside it belongs to it. Pressing it turns the rest
 * of the strip into the goal's settings, right there; Save or Cancel turns it
 * back. On a computer a strip across Sanctum; on a phone, small, in the top bar.
 */
export function ReadingGoalControl({
  goal,
  finishedDates,
  compact = false,
  popover = false,
  onChanged,
}: {
  goal: ReadingGoal | null;
  finishedDates: string[];
  compact?: boolean;
  popover?: boolean;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const label = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!editing || !popover) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setEditing(false);
    };
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, [editing, popover]);
  const body = useRef<HTMLButtonElement>(null);
  const progress = goal ? goalProgress(goal, finishedDates) : null;
  const named = goal && PERIOD_NAMES.find((p) => p.value === goal.period)!;
  const fill =
    goal && progress
      ? `${Math.min(100, (progress.done / goal.books) * 100)}%`
      : "0%";
  const said =
    goal && progress
      ? `${progress.done} of ${goal.books} books, ${named!.goal.toLowerCase()}. ${PACE_WORDS[progress.pace]}.`
      : "No goal set.";
  const unit = (n: number) => (n === 1 ? "book" : "books");
  return (
    <div
      ref={root}
      className={`reading-goal${compact ? " is-compact" : ""}${editing ? " is-editing" : ""}${compact && progress ? ` pace-${progress.pace !== "behind" ? "ahead" : progress.far ? "far" : "behind"}` : ""}`}
    >
      <button
        type="button"
        className="reading-goal-label"
        ref={label}
        aria-expanded={editing}
        aria-label={
          editing ? "Reading goal" : `Reading goal: ${said} Change it`
        }
        onClick={() => setEditing((on) => !on)}
      >
        <Icon name="target" size={compact ? 15 : 22} />
        <span className="reading-goal-name">Reading Goal</span>
      </button>
      {editing && !compact && !popover ? (
        <GoalForm
          goal={goal}
          compact={compact}
          onDone={(changed) => {
            setEditing(false);
            if (changed) onChanged();
          }}
        />
      ) : (
        <button
          type="button"
          className="reading-goal-body"
          tabIndex={-1}
          aria-hidden
          onClick={() => setEditing(true)}
          ref={body}
        >
          {!goal || !progress ? (
            <span className="reading-goal-none">No goal set</span>
          ) : compact ? (
            <>
              <span className="reading-goal-period">
                <span className="reading-goal-count num">
                  {progress.done.toLocaleString()} /{" "}
                  {goal.books.toLocaleString()} {unit(goal.books)}
                </span>
                <span className="reading-goal-kind">{named!.goal}</span>
              </span>
            </>
          ) : (
            <>
              <span className="reading-goal-period">
                <span className="reading-goal-kind">{named!.goal}</span>
                <span className="reading-goal-books">
                  {goal.books.toLocaleString()} {unit(goal.books)}
                </span>
              </span>
              <span className="reading-goal-bar">
                <span style={{ width: fill }} />
              </span>
              <span className="reading-goal-count num">
                {progress.done.toLocaleString()} / {goal.books.toLocaleString()}{" "}
                {unit(goal.books)}
              </span>
              <span className={`reading-goal-pace is-${progress.pace}`}>
                {progress.pace !== "behind" && <Icon name="check" size={14} />}
                {PACE_WORDS[progress.pace]}
              </span>
            </>
          )}
        </button>
      )}
      {editing && popover && (
        <div className="reading-goal-popover">
          <h2>Reading Goal</h2>
          <GoalForm goal={goal} compact={false} anchored onDone={(changed) => {
            setEditing(false);
            label.current?.focus({ preventScroll: true });
            if (changed) onChanged();
          }} />
        </div>
      )}
      {editing &&
        compact &&
        createPortal(
          <>
            <div
              className="reading-goal-sheet-backdrop"
              onPointerDown={() => setEditing(false)}
            />
            <GoalForm
              goal={goal}
              compact
              top={
                (body.current?.closest(".reading-goal")?.getBoundingClientRect()
                  .bottom ?? 56) + 8
              }
              onDone={(changed) => {
                setEditing(false);
                if (changed) onChanged();
              }}
            />
          </>,
          document.body,
        )}
    </div>
  );
}

/** The goal's settings: in the strip on a computer, in a panel under the top bar on a phone. */
function GoalForm({
  goal,
  compact,
  top,
  anchored = false,
  onDone,
}: {
  goal: ReadingGoal | null;
  compact: boolean;
  top?: number;
  anchored?: boolean;
  onDone: (changed: boolean) => void;
}) {
  const toast = useToast();
  const [books, setBooks] = useState(goal ? String(goal.books) : "");
  const [period, setPeriod] = useState<GoalPeriod>(goal?.period ?? "year");
  const [saving, setSaving] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (anchored) {
      form.current?.focus({ preventScroll: true });
      return;
    }
    if (compact) return;
    const input = form.current?.querySelector("input");
    input?.focus({ preventScroll: true });
    input?.setSelectionRange(0, input.value.length);
  }, [anchored, compact]);
  const count = Number(books.trim());
  const valid = /^\d+$/.test(books.trim()) && count > 0 && count <= 100_000;
  const step = (by: number) =>
    setBooks(
      String(
        Math.min(
          100_000,
          Math.max(1, (Number.isFinite(count) ? count : 0) + by),
        ),
      ),
    );
  const save = (n: number) => {
    if (!api.setReadingGoal) return;
    setSaving(true);
    api.setReadingGoal(n, period).then(
      () => onDone(true),
      (e: unknown) => {
        setSaving(false);
        toast(String(e).replace(/^Error: /, ""));
      },
    );
  };
  const periods = (
    <div
      className="series-switch reading-goal-periods"
      role="radiogroup"
      aria-label="Period"
    >
      {PERIOD_NAMES.map((p) => (
        <button
          key={p.value}
          type="button"
          role="radio"
          aria-checked={period === p.value}
          className={period === p.value ? "is-active" : undefined}
          onClick={() => setPeriod(p.value)}
        >
          {p.label}
        </button>
      ))}
    </div>
  );
  return (
    <form
      ref={form}
      tabIndex={anchored ? -1 : undefined}
      className={compact ? "reading-goal-sheet" : "reading-goal-form"}
      style={compact ? { top } : undefined}
      aria-label="Reading goal"
      onSubmit={(e) => {
        e.preventDefault();
        if (valid) save(count);
      }}
      onKeyDown={(e) => e.key === "Escape" && onDone(false)}
    >
      {compact ? (
        <>
          <h2>Reading goal</h2>
          <div className="reading-goal-stepper">
            <button
              type="button"
              className="icon-btn"
              aria-label="One fewer"
              disabled={count <= 1}
              onClick={() => step(-1)}
            >
              <Icon name="minus" size={18} />
            </button>
            <input
              className="reading-goal-input"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Books"
              value={books}
              onChange={(e) => setBooks(e.target.value)}
            />
            <button
              type="button"
              className="icon-btn"
              aria-label="One more"
              onClick={() => step(1)}
            >
              <Icon name="plus" size={18} />
            </button>
          </div>
          <span className="reading-goal-unit">
            {count === 1 ? "book" : "books"}
          </span>
          {periods}
          <span className="reading-goal-actions">
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => onDone(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!valid || saving}
            >
              Save
            </button>
            {goal && (
              <button
                type="button"
                className="btn btn-quiet reading-goal-remove"
                disabled={saving}
                onClick={() => save(0)}
              >
                Remove goal
              </button>
            )}
          </span>
        </>
      ) : (
        <>
          <label className="reading-goal-field">
            <span className="reading-goal-kind">Books</span>
            <input
              className="reading-goal-input"
              inputMode="numeric"
              autoComplete="off"
              aria-label="Books"
              value={books}
              onChange={(e) => setBooks(e.target.value)}
            />
          </label>
          {periods}
          <span className="reading-goal-actions">
            {goal && (
              <button
                type="button"
                className="btn btn-quiet"
                disabled={saving}
                onClick={() => save(0)}
              >
                Remove goal
              </button>
            )}
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => onDone(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!valid || saving}
            >
              Save
            </button>
          </span>
        </>
      )}
    </form>
  );
}
