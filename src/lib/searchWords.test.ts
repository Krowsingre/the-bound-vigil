import { describe, expect, it } from "vitest";
import { matchesTerms, searchTerms } from "./searchWords";

describe("search words", () => {
  it("splits words and keeps quoted words together", () => {
    expect(searchTerms("  Sanderson   White Sand ")).toEqual(["sanderson", "white", "sand"]);
    expect(searchTerms('sanderson "White  Sand"')).toEqual(["sanderson", "white sand"]);
    expect(searchTerms('"unclosed quote')).toEqual(["unclosed quote"]);
    expect(searchTerms(' "" ')).toEqual([]);
  });

  it("needs every word, found in any of the texts", () => {
    const whiteSand = ["White Sand Volume 1", "Brandon Sanderson", "White Sand"];
    expect(matchesTerms(searchTerms("sanderson white sand"), ...whiteSand)).toBe(true);
    expect(matchesTerms(searchTerms("sanderson dune"), ...whiteSand)).toBe(false);
    expect(matchesTerms(searchTerms('"sand white"'), ...whiteSand)).toBe(false);
    expect(matchesTerms([], ...whiteSand)).toBe(true);
    expect(matchesTerms(searchTerms("x"), null, undefined)).toBe(false);
  });
});
