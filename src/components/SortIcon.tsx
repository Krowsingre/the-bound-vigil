// Every sort turns round (embre, 4 December): choosing the sort that's already
// on reverses it, and of the icon's two arrows, the one going the way the list
// is sorted takes the theme's accent colour. Down is the usual way (A to Z,
// newest first); up is reversed.

import type { MenuEntry } from "./Menu";

export function SortIcon({ reversed, size = 16, className }: { reversed: boolean; size?: number; className?: string }) {
  return (
    <svg
      className={`sort-icon${className ? ` ${className}` : ""}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      data-reversed={reversed ? "true" : "false"}
    >
      <path className={reversed ? "is-lit" : undefined} d="M8 19V5M8 5 4.5 8.5M8 5l3.5 3.5" />
      <path className={reversed ? undefined : "is-lit"} d="M16 5v14M16 19l-3.5-3.5M16 19l3.5-3.5" />
    </svg>
  );
}

/**
 * A sort menu's entries: the one that's on is ticked, and choosing it again
 * turns it round. The menu stays open while a ticked entry is chosen, so a
 * second click reverses it straight away.
 */
export function sortEntries<T extends string>(
  options: { value: T; label: string }[],
  current: T,
  reversed: boolean,
  onChange: (value: T, reversed: boolean) => void,
): MenuEntry[] {
  return options.map((o) => ({
    label: o.label,
    checked: o.value === current,
    hint: o.value === current && reversed ? "Reversed" : undefined,
    onSelect: () => onChange(o.value, o.value === current ? !reversed : false),
  }));
}
