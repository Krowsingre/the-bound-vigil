/** A direct reader exit waits for local writes but never cloud sync. */
export async function prepareReaderExit(saveLatest: () => Promise<unknown>, releaseFullscreen?: () => Promise<unknown>): Promise<void> {
  await saveLatest();
  // A platform fullscreen error should not trap the user after saving.
  if (releaseFullscreen) await releaseFullscreen().catch(() => undefined);
  // An already-dispatched relocation may have completed during the write.
  await saveLatest();
}
