/**
 * Runs `work` one at a time: a call while one is under way asks for one more
 * run after it, never a pile of them. For status checks that events can ask
 * for many times a second (embre's log, 12 December: hundreds of Commune
 * status checks waiting at once).
 */
export function oneAtATime(work: () => Promise<unknown>): () => void {
  let state: "idle" | "busy" | "again" = "idle";
  const run = () => {
    if (state !== "idle") {
      state = "again";
      return;
    }
    state = "busy";
    void work()
      .catch(() => undefined)
      .finally(() => {
        const again = state === "again";
        state = "idle";
        if (again) run();
      });
  };
  return run;
}
