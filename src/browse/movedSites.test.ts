import { describe, expect, it } from "vitest";
import { carryMovedSites } from "./browserPrefs";
import { addLabel, downloadState, type Fetched } from "./browserDownloads";

describe("sites that moved", () => {
  it("trusts the new address where the old one was trusted, once", () => {
    const first = carryMovedSites({ redirectAllowlist: ["z-lib.sk", "annas-archive.gl"], lowered: ["z-lib.sk"] }, []);
    expect(first.saved.redirectAllowlist).toEqual(["z-lib.sk", "annas-archive.gl", "z-library.sk"]);
    expect(first.saved.lowered).toEqual(["z-lib.sk", "z-library.sk"]);
    expect(first.done).toEqual(["z-lib.sk"]);
    // Taken off by hand afterwards: it stays off.
    const later = { redirectAllowlist: ["z-lib.sk"], lowered: [] };
    expect(carryMovedSites(later, first.done).saved).toBe(later);
  });

  it("adds nothing where the old address wasn't trusted", () => {
    const moved = carryMovedSites({ redirectAllowlist: ["example.org"] }, []);
    expect(moved.saved.redirectAllowlist).toEqual(["example.org"]);
    expect(moved.saved.lowered).toBeUndefined();
  });
});

describe("a download already in the Archive", () => {
  const row: Fetched = { id: "d1", name: "Fear.epub", state: "importFailed", asking: true, at: 0, media: "ebook", path: "/d/d1/Fear.epub" };
  it("says so and offers Add anyway", () => {
    const kept = { ...row, inArchive: "The Wise Man's Fear", error: "Already in your Archive as The Wise Man's Fear." };
    expect(downloadState(kept)).toBe("Already in your Archive as The Wise Man's Fear");
    expect(addLabel(kept)).toBe("Add anyway");
  });
  it("keeps Retry import for one that failed for another reason", () => {
    expect(addLabel({ ...row, error: "Broken file" })).toBe("Retry import");
    expect(addLabel({ ...row, state: "done" })).toBe("Add to Archive");
  });
});
