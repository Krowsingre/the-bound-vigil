import { describe, expect, it } from "vitest";
import { oneAtATime } from "./oneAtATime";

describe("oneAtATime", () => {
  it("runs once more after many calls while busy, never in parallel", async () => {
    let running = 0;
    let most = 0;
    let runs = 0;
    const release: (() => void)[] = [];
    const run = oneAtATime(() => {
      runs++;
      running++;
      most = Math.max(most, running);
      return new Promise<void>((resolve) => release.push(() => { running--; resolve(); }));
    });
    for (let i = 0; i < 50; i++) run();
    expect(runs).toBe(1);
    release.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(2);
    release.shift()!();
    await new Promise((r) => setTimeout(r, 0));
    expect(runs).toBe(2);
    expect(most).toBe(1);
  });
});
