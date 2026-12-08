import { describe, expect, it } from "vitest";
import { advanceLibraryRevision, libraryReadTicket } from "./libraryRevision";

describe("library read tickets", () => {
  it("rejects pre-commit responses while accepting reads for the new view", () => {
    const before = libraryReadTicket();
    expect(before()).toBe(true);
    advanceLibraryRevision();
    const after = libraryReadTicket();
    expect(before()).toBe(false);
    expect(after()).toBe(true);
  });
});
