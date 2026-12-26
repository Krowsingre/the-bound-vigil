import { describe, expect, it } from "vitest";
import { bookStep, inTextBox } from "./bookStepKeys";

const input = (type = "text") => Object.assign(document.createElement("input"), { type });
const key = (k: string, mods: Partial<Record<"ctrlKey" | "metaKey" | "altKey" | "shiftKey", boolean>>, target: EventTarget | null) =>
  ({ key: k, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods, target });

describe("bookStep", () => {
  it("leaves Ctrl+arrows to the word jump in a text box", () => {
    expect(bookStep(key("ArrowLeft", { ctrlKey: true }, input()), false)).toBeNull();
    expect(bookStep(key("ArrowRight", { ctrlKey: true }, document.createElement("textarea")), false)).toBeNull();
  });
  it("changes books with Ctrl+arrows outside a text box", () => {
    expect(bookStep(key("ArrowLeft", { ctrlKey: true }, document.createElement("button")), false)).toBe(-1);
    expect(bookStep(key("ArrowRight", { ctrlKey: true }, input("checkbox")), false)).toBe(1);
  });
  it("changes books with Alt+arrows even while typing", () => {
    expect(bookStep(key("ArrowLeft", { altKey: true }, input()), false)).toBe(-1);
    expect(bookStep(key("ArrowRight", { altKey: true }, input()), false)).toBe(1);
  });
  it("ignores Shift, Ctrl+Alt and other keys", () => {
    expect(bookStep(key("ArrowLeft", { ctrlKey: true, shiftKey: true }, null), false)).toBeNull();
    expect(bookStep(key("ArrowLeft", { ctrlKey: true, altKey: true }, null), false)).toBeNull();
    expect(bookStep(key("ArrowUp", { altKey: true }, null), false)).toBeNull();
  });
  it("on a Mac uses ⌘, and keeps Option+arrows for the word jump in a text box", () => {
    expect(bookStep(key("ArrowLeft", { metaKey: true }, null), true)).toBe(-1);
    expect(bookStep(key("ArrowLeft", { metaKey: true }, input()), true)).toBeNull();
    expect(bookStep(key("ArrowLeft", { altKey: true }, input()), true)).toBeNull();
    expect(bookStep(key("ArrowLeft", { altKey: true }, null), true)).toBe(-1);
    expect(bookStep(key("ArrowLeft", { ctrlKey: true }, null), true)).toBeNull();
  });
  it("knows a text box", () => {
    expect(inTextBox(input("search"))).toBe(true);
    expect(inTextBox(input("radio"))).toBe(false);
    expect(inTextBox(null)).toBe(false);
  });
});
