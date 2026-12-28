import { expect, test } from "vitest";
import { caseMenu, menuCase, titleWords } from "./menuCase";

test("menu items get a capital on every word, small joining words stay small (embre, 28 December)", () => {
  expect(menuCase("View info")).toBe("View Info");
  expect(menuCase("Find info online…")).toBe("Find Info Online…");
  expect(menuCase("Pair with audiobook…")).toBe("Pair with Audiobook…");
  expect(menuCase("Send to e-reader…")).toBe("Send to E-Reader…");
  expect(menuCase("Pin Series")).toBe("Pin Series");
  expect(titleWords("take out of it")).toBe("Take Out of It");
});

test("names inside or as an item are kept exactly", () => {
  expect(menuCase("Take out of my summer list")).toBe("Take Out of my summer list");
  expect(menuCase("Watch the expanse")).toBe("Watch the expanse");
  expect(menuCase("a collection called odd things")).toBe("a collection called odd things");
});

test("submenus are cased too, dividers left alone", () => {
  const menu = caseMenu([{ label: "Add to", submenu: [{ label: "Queue Shelf" }, "divider", { label: "my list" }] }, "divider"] as never[]);
  expect(JSON.stringify(menu)).toBe(JSON.stringify([{ label: "Add To", submenu: [{ label: "Queue Shelf" }, "divider", { label: "my list" }] }, "divider"]));
});
