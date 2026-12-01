import { describe, expect, it } from "vitest";
import { appleLanguage } from "./translation";

describe("appleLanguage", () => {
  it("turns what books say into codes Apple Translate takes", () => {
    expect(appleLanguage("简体中文")).toBe("zh-Hans");
    expect(appleLanguage("繁體中文")).toBe("zh-Hant");
    expect(appleLanguage("zh-CN")).toBe("zh-Hans");
    expect(appleLanguage("zh-TW")).toBe("zh-Hant");
    expect(appleLanguage("zh")).toBe("zh-Hans");
    expect(appleLanguage("chi")).toBe("zh-Hans");
    expect(appleLanguage("日本語")).toBe("ja");
    expect(appleLanguage("en-US")).toBe("en");
    expect(appleLanguage("eng")).toBe("en");
    expect(appleLanguage("German")).toBe("de");
    expect(appleLanguage("Deutsch")).toBe("de");
    expect(appleLanguage("de_AT")).toBe("de");
  });
  it("sends nothing when the language can't be told", () => {
    expect(appleLanguage("")).toBe("");
    expect(appleLanguage(null)).toBe("");
    expect(appleLanguage("und")).toBe("");
    expect(appleLanguage("Klingonish")).toBe("");
  });
});
