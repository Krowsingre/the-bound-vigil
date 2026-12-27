/** Whether a sync is running right now, as the last sync status said.
 *  App sets it; messages read it to say a backup is really underway. */
let state = "";

export function noteSyncState(next: string | undefined | null) {
  state = next ?? "";
}

export function syncingNow(): boolean {
  return state === "syncing";
}
