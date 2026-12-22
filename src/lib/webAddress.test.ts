import { describe, expect, it } from "vitest";
import { webAddress } from "./webAddress";

describe("webAddress", () => {
  it("adds https:// to an address typed without it", () => {
    expect(webAddress("welib.org")).toBe("https://welib.org");
    expect(webAddress("  WeLib.org/books ")).toBe("https://WeLib.org/books");
    expect(webAddress("localhost:13378", "http")).toBe("http://localhost:13378");
    expect(webAddress("192.168.1.20:13378", "http")).toBe("http://192.168.1.20:13378");
  });
  it("keeps a whole address as it is", () => {
    expect(webAddress("http://example.com/a?b=c")).toBe("http://example.com/a?b=c");
    expect(webAddress("https://welib.org")).toBe("https://welib.org");
  });
  it("turns down what isn't a website", () => {
    for (const bad of ["", "welib", "two words.org", "ftp://example.com", "javascript:alert(1)", ".org", "welib."]) {
      expect(webAddress(bad)).toBeNull();
    }
  });
});
