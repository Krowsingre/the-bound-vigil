import type { ReactNode } from "react";
import { Icon, type IconName } from "../components/Icon";
import { spentParts } from "../lib/timeSpent";

/** "23 hours", with the unit smaller so it fits beside the number. */
export function Spent({ seconds }: { seconds: number }) {
  const [amount, unit] = spentParts(seconds);
  return (
    <>
      {amount.toLocaleString()}
      <span className="stat-unit"> {unit}</span>
    </>
  );
}

export function Stat({ value, label, icon }: { value: ReactNode; label: string; icon?: IconName }) {
  return (
    <div className={`stat${icon ? " has-icon" : ""}`}>
      {icon && <Icon name={icon} size={18} className="stat-icon" />}
      <span className="stat-value">{typeof value === "number" ? value.toLocaleString() : value}</span>
      <span className="stat-label">{label}</span>
    </div>
  );
}
