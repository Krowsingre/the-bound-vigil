// Whether a book is open in a reader in this window (heat while reading,
// embre 23 December). Library upkeep that can wait (the series check,
// "Might be in your series") waits while a book is open and carries on
// once it's closed, so reading has the phone to itself.

let open = 0;
const listeners = new Set<(reading: boolean) => void>();

/** Whether a book is open in a reader now. */
export const readingNow = (): boolean => open > 0;

/** A reader opened: call the returned function when it closes. */
export function readerOpened(): () => void {
  open += 1;
  if (open === 1) listeners.forEach((l) => l(true));
  let closed = false;
  return () => {
    if (closed) return;
    closed = true;
    open = Math.max(0, open - 1);
    if (open === 0) listeners.forEach((l) => l(false));
  };
}

/** Hears a reader opening (true) or the last one closing (false). */
export function onReadingChange(listener: (reading: boolean) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** Resolves once no book is open (at once when none is). */
export function untilNotReading(): Promise<void> {
  if (!readingNow()) return Promise.resolve();
  return new Promise((done) => {
    const off = onReadingChange((reading) => {
      if (reading) return;
      off();
      done();
    });
  });
}
