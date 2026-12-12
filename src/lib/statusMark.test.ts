import { describe, expect, it } from "vitest";
import { finishedByWords } from "./statusMark";

describe("finishedByWords", () => {
  it("says what marked a book Finished", () => {
    const at = "2026-12-12T00:00:00Z";
    expect(finishedByWords({ source: "goodreads", detail: "Dune by Frank Herbert", at }, true)).toBe("Goodreads import (matched “Dune by Frank Herbert”)");
    expect(finishedByWords({ source: "you", detail: "", at }, true)).toBe("You");
    expect(finishedByWords({ source: "sync", detail: "", at }, true)).toBe("Another device, by sync");
    expect(finishedByWords(null, true)).toBe("Not recorded (marked before 0.251.1)");
    expect(finishedByWords(null, false)).toBeNull();
  });
});
