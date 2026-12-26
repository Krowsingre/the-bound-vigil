// Opens Attunement at one of its pages from anywhere in TBV (App.tsx listens).

import type { SettingsTab } from "../settings/settingsIndex";

export const OPEN_ATTUNEMENT = "tbv:open-attunement";

export function openAttunement(tab: SettingsTab) {
  window.dispatchEvent(new CustomEvent<SettingsTab>(OPEN_ATTUNEMENT, { detail: tab }));
}
