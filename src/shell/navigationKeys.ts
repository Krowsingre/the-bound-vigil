type NavigationKey = Pick<KeyboardEvent, "altKey" | "shiftKey" | "ctrlKey" | "metaKey" | "key">;

export const APP_HISTORY_NAVIGATION = "tbv:app-history-navigation";
/** Browser's native key bridge asks the shell to change app screens. */
export function requestAppHistory(direction: "back" | "forward") {
  window.dispatchEvent(new CustomEvent(APP_HISTORY_NAVIGATION, { detail: direction }));
}

/**
 * Ctrl+Alt+arrow moves through TBV's screens everywhere, the reader and Nexus
 * included; Alt+arrow alone is only Nexus's webpage history (embre, 12 December).
 */
export function navigationDirection(e: NavigationKey): "back" | "forward" | null {
  if (!e.ctrlKey || !e.altKey || e.shiftKey || e.metaKey) return null;
  return e.key === "ArrowLeft" ? "back" : e.key === "ArrowRight" ? "forward" : null;
}

/** Alt+arrow in Nexus: back or forward through the webpage's history. */
export function pageDirection(e: NavigationKey): "back" | "forward" | null {
  if (!e.altKey || e.ctrlKey || e.shiftKey || e.metaKey) return null;
  return e.key === "ArrowLeft" ? "back" : e.key === "ArrowRight" ? "forward" : null;
}
