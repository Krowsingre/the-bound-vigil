// A commit notification can reach the UI before React cleans up the old
// effect. Capture a small revision ticket so a late response can't win then.
let revision = 0;

export function advanceLibraryRevision(): void {
  revision += 1;
}

export function libraryReadTicket(): () => boolean {
  const requested = revision;
  return () => requested === revision;
}
