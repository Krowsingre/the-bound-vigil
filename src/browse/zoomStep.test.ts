import { zoomStep } from "./browserPrefs";

test("zoom steps go one step at a time and stop at the ends", () => {
  expect(zoomStep(1, 1)).toBe(1.1);
  expect(zoomStep(1, -1)).toBe(0.9);
  expect(zoomStep(2.5, 1)).toBe(2.5);
  expect(zoomStep(0.5, -1)).toBe(0.5);
});

test("a Ctrl + wheel zoom between the steps goes to the nearest step that way", () => {
  expect(zoomStep(1.2, 1)).toBe(1.25);
  expect(zoomStep(1.2, -1)).toBe(1.1);
  expect(zoomStep(4, -1)).toBe(2.5);
  expect(zoomStep(0.3, 1)).toBe(0.5);
});

test("the page menu's Search always searches, even for words that look like an address", async () => {
  const { searchFor } = await import("./browserPrefs");
  expect(searchFor("example.com", "google")).toBe("https://www.google.com/search?q=example.com");
  expect(searchFor("  ", "google")).toBeNull();
});
