import { describe, expect, it } from "vitest";
import { FIND_LIMIT, findLabel, findScript, readFindResult } from "./findOnPage";

describe("find on page", () => {
  it("says where you are, or that nothing matches", () => {
    expect(findLabel("", null)).toBe("");
    expect(findLabel("dragon", null)).toBe("");
    expect(findLabel("dragon", { count: 0, at: 0 })).toBe("No matches");
    expect(findLabel("dragon", { count: 17, at: 3 })).toBe("3 of 17");
    expect(findLabel("a", { count: FIND_LIMIT + 1, at: 2 })).toBe(`2 of ${FIND_LIMIT.toLocaleString()}+`);
  });

  it("reads the page's answer", () => {
    expect(readFindResult({ count: 2, at: 1 })).toEqual({ count: 2, at: 1 });
    expect(readFindResult(null)).toBeNull();
    expect(readFindResult("nonsense")).toBeNull();
  });

  it("puts the words in the script safely", () => {
    const script = findScript(`"); alert(1); ("`, 0);
    expect(script).toContain(JSON.stringify(`"); alert(1); ("`));
  });
});
