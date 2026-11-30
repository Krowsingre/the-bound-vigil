import { useState } from "react";
import type { ShelfCounts } from "../api/types";
import { Icon, type IconName } from "../components/Icon";
import { periodStart, PERIODS, spentSince, type Period } from "../lib/timeSpent";
import { Spent, Stat } from "./Stat";
import { Section } from "./Section";
import { useTimeSpent } from "./useTimeSpent";

const PERIOD_KEY = "tbv.home.activityPeriod";

function readPeriod(): Period {
  try {
    const saved = localStorage.getItem(PERIOD_KEY);
    return PERIODS.some((p) => p.value === saved) ? (saved as Period) : "week";
  } catch {
    return "week";
  }
}

/**
 * Personal Activity (embre, 30 November): the Archive's books and Resonance's
 * audiobooks as they stand now, and the time spent on each over the chosen
 * period. Only the times follow the period; the counts are the whole collection.
 */
export function PersonalActivity({ archive, resonance, refreshKey }: { archive?: ShelfCounts; resonance?: ShelfCounts; refreshKey?: number }) {
  const spent = useTimeSpent(refreshKey);
  const [period, setPeriod] = useState(readPeriod);
  const inPeriod = spent ? spentSince(spent.days, periodStart(period)) : null;
  const choose = (next: Period) => {
    setPeriod(next);
    try {
      localStorage.setItem(PERIOD_KEY, next);
    } catch {
      // Remembered until TBV closes.
    }
  };
  return (
    <Section
      title="Personal activity"
      className="activity personal-activity"
      action={
        <select className="activity-period" aria-label="Period" value={period} onChange={(e) => choose(e.target.value as Period)}>
          {PERIODS.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      }
    >
      <Part
        name="Archive"
        icon="bookOpen"
        counts={archive}
        words={["Read", "In Progress", "Unread", "Time Read"]}
        time={inPeriod ? <Spent seconds={inPeriod.read} /> : "—"}
      />
      <Part
        name="Resonance"
        icon="headphones"
        counts={resonance}
        words={["Completed", "In Progress", "Unplayed", "Time Listened"]}
        time={inPeriod ? <Spent seconds={inPeriod.listen} /> : "—"}
      />
    </Section>
  );
}

function Part({ name, icon, counts, words, time }: { name: string; icon: IconName; counts?: ShelfCounts; words: [string, string, string, string]; time: React.ReactNode }) {
  const [done, going, waiting, spent] = words;
  const total = counts?.all ?? 0;
  const read = counts?.read ?? 0;
  const inProgress = counts?.inProgress ?? 0;
  const unread = counts?.unread ?? 0;
  const share = (n: number) => (total ? `${(n / total) * 100}%` : "0%");
  return (
    <div className="activity-part">
      <div className="activity-part-head">
        <Icon name={icon} size={18} />
        <h3>{name}</h3>
        <span className="activity-total">
          <span className="num">{total.toLocaleString()}</span> Total
        </span>
      </div>
      <div className="stats stats-4">
        <Stat value={read} label={done} />
        <Stat value={inProgress} label={going} />
        <Stat value={unread} label={waiting} />
        <Stat value={time} label={spent} />
      </div>
      <div
        className="collection-bar"
        role="img"
        aria-label={`${read.toLocaleString()} ${done.toLowerCase()}, ${inProgress.toLocaleString()} in progress, ${unread.toLocaleString()} ${waiting.toLowerCase()}`}
      >
        <span className="collection-done" style={{ width: share(read) }} />
        <span className="collection-going" style={{ width: share(inProgress) }} />
      </div>
    </div>
  );
}
