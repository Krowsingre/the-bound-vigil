import { useId, useState } from "react";
import type { ShelfCounts } from "../api/types";
import { Icon } from "../components/Icon";
import { periodStart, PERIODS, spentSince, type Period } from "../lib/timeSpent";
import { useTimeSpent } from "./useTimeSpent";

const PERIOD_KEY = "tbv.home.activityPeriod";
const OPEN_KEY = "tbv.home.activityOpen";

function readPeriod(): Period {
  try {
    return PERIODS.find(p => p.value === localStorage.getItem(PERIOD_KEY))?.value ?? "week";
  } catch {
    return "week";
  }
}

function readOpen() {
  try {
    return localStorage.getItem(OPEN_KEY) === "1";
  } catch {
    return false;
  }
}

function remember(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* In-memory state is sufficient. */ }
}

function timeLabel(seconds?: number) {
  if (seconds == null) return "—";
  const minutes = Math.round(seconds / 60);
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours.toLocaleString()}h ${minutes % 60}m` : `${minutes}m`;
}

/** The period changes reading and listening time, never the all-time library counts. */
export function PersonalActivity({ archive, resonance, refreshKey }: {
  archive?: ShelfCounts;
  resonance?: ShelfCounts;
  refreshKey?: number;
}) {
  const id = useId();
  const spent = useTimeSpent(refreshKey);
  const [period, setPeriod] = useState(readPeriod);
  const [open, setOpen] = useState(readOpen);
  const inPeriod = spent ? spentSince(spent.days, periodStart(period)) : null;
  return (
    <section className="personal-activity activity-summary" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>
        <button type="button" className="activity-toggle" aria-expanded={open} aria-controls={`${id}-counts`}
          onClick={() => { setOpen(!open); remember(OPEN_KEY, open ? "0" : "1"); }}>
          <Icon name={open ? "chevronDown" : "chevronRight"} size={13} />
          <span>Personal Activity</span>
          {!open && <span className="activity-current-period" aria-hidden>{PERIODS.find(p => p.value === period)?.label}</span>}
        </button>
      </h2>
      <dl className="activity-totals">
        <div><dt>Reading</dt><dd>{timeLabel(inPeriod?.read)}</dd></div>
        <div><dt>Listening</dt><dd>{timeLabel(inPeriod?.listen)}</dd></div>
      </dl>
      <div id={`${id}-counts`} className="activity-counts" hidden={!open}>
        <label className="activity-period-row">
          <span>Time period</span>
          <select className="activity-period" value={period} onChange={event => {
            const next = event.target.value as Period;
            setPeriod(next);
            remember(PERIOD_KEY, next);
          }}>
            {PERIODS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
          </select>
        </label>
        <table aria-label="All-time library counts">
          <thead><tr>{["All-time counts", "Total", "Done", "Active", "Not started"].map(label => <th key={label} scope="col">{label}</th>)}</tr></thead>
          <tbody>
            {([["Archive", archive], ["Resonance", resonance]] as const).map(([name, counts]) => (
              <tr key={name}>
                <th scope="row">{name}</th>
                {[counts?.all, counts?.read, counts?.inProgress, counts?.unread].map((value, i) => <td key={i}>{(value ?? 0).toLocaleString()}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
