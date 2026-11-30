import type { DetailField } from "../api/types";
import { sharedValues } from "./DetailsEditor";

const field = (name: DetailField["field"], own: string | null, edited: string | null = null) =>
  ({ field: name, own, fetched: null, edited }) as DetailField;

test("several books show what they share, and nothing where they differ", () => {
  const a = [field("publisher", "Penguin"), field("authors", '["Ann"]'), field("language", "en")];
  const b = [field("publisher", "Penguin"), field("authors", '["Bo"]'), field("language", null, "en")];
  const shared = sharedValues([a, b], ["publisher", "authors", "language", "genres"]);
  expect(shared.publisher).toBe("Penguin");
  expect(shared.authors).toBeNull();
  expect(shared.language).toBe("en");
  // None of them has genres: that's shared too, as an empty list.
  expect(shared.genres).toBe("[]");
});
