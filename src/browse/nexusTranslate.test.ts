import { TRANSLATE_MIN, translateWidth } from "./nexusTranslate";

test("Translate's panel starts at its kept width, between its narrowest and half the room", () => {
  expect(translateWidth(1600, 420)).toBe(420);
  expect(translateWidth(1600, 200)).toBe(TRANSLATE_MIN);
  expect(translateWidth(1600, 1200)).toBe(800);
  expect(translateWidth(600, 500)).toBe(TRANSLATE_MIN);
});
