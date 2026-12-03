import { describe, expect, it } from "vitest";
import { APPLE_PIECE, appleLanguage, pieceGap, splitText } from "./translation";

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

describe("splitText", () => {
  const long = "盗墓不是请客吃饭，不是做文章。".repeat(30);
  it("leaves short blocks whole", () => {
    expect(splitText("A short line.")).toEqual(["A short line."]);
  });
  it("cuts long blocks at sentence ends, losing nothing", () => {
    const pieces = splitText(long);
    expect(pieces.length).toBeGreaterThan(1);
    expect(pieces.join("")).toBe(long);
    for (const piece of pieces) {
      expect(piece.length).toBeLessThanOrEqual(APPLE_PIECE);
      expect(piece.endsWith("。")).toBe(true);
    }
  });
  it("cuts English after full stops followed by a space, not inside numbers", () => {
    const text = "It cost 3.5 coins. ".repeat(40).trim();
    const pieces = splitText(text, 60);
    expect(pieces.join("")).toBe(text);
    for (const piece of pieces) expect(piece.trimEnd().endsWith("coins.")).toBe(true);
  });
  it("cuts a sentence with no ends at commas, then anywhere", () => {
    const commas = "很多诡异离奇的事迹，".repeat(40);
    expect(splitText(commas, 50).every((p) => p.length <= 50 && p.endsWith("，"))).toBe(true);
    const none = "字".repeat(130);
    expect(splitText(none, 50)).toEqual(["字".repeat(50), "字".repeat(50), "字".repeat(30)]);
  });
  it("cuts a long sentence with no commas between words, never inside one", () => {
    const text = "The expedition finally reached the previously unknown settlement ".repeat(4).trim() + ".";
    const pieces = splitText(text, 60);
    expect(pieces.join("")).toBe(text);
    const words = new Set(text.split(/\s+/));
    for (const piece of pieces) for (const word of piece.trim().split(/\s+/)) expect(words.has(word)).toBe(true);
  });
  it("keeps closing quotes with their sentence", () => {
    const text = "他说：“走吧。”".repeat(30);
    const pieces = splitText(text, 40);
    expect(pieces.join("")).toBe(text);
    for (const piece of pieces) expect(piece.endsWith("”")).toBe(true);
  });
});

describe("pieceGap", () => {
  it("joins Chinese and Japanese pieces with nothing, others with a space", () => {
    expect(pieceGap("zh-Hans")).toBe("");
    expect(pieceGap("ja")).toBe("");
    expect(pieceGap("en")).toBe(" ");
    expect(pieceGap("ko")).toBe(" ");
  });
});
