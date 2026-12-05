import { beforeEach, expect, test, vi } from "vitest";
import type { BookPreview } from "../api/types";

const editDetails = vi.fn(async (_ids: string[], _changes: unknown[]) => {});
vi.mock("../api", () => ({ api: { editDetails: (ids: string[], changes: unknown[]) => editDetails(ids, changes) } }));

import { renameOn, swapped } from "./renameName";

const book = (id: string, extra: Partial<BookPreview>) => ({ id, title: id, authors: ["A"], series: null, seriesIndex: null, ...extra }) as BookPreview;

beforeEach(() => editDetails.mockClear());

test("a name is swapped once, whichever way round it's written", () => {
  expect(swapped("authors", ["Primo, Jaz", "Ann Leckie"], "Jaz Primo", "Jasper Primo")).toEqual(["Jasper Primo", "Ann Leckie"]);
  expect(swapped("genres", ["Horror", "Gothic"], "horror", "Gothic")).toEqual(["Gothic"]);
  expect(swapped("genres", ["Horror", "Gothic"], "Horror", null)).toEqual(["Gothic"]);
});

test("renaming a series renames it among a book's other series too, numbers kept", async () => {
  const omnibus = book("o", { series: "Druids", seriesIndex: 1, seriesPlaces: [{ name: "Druids", number: 1, end: 3 }, { name: "Moons", number: 2 }] });
  const plain = book("p", { series: "Druids", seriesIndex: 4 });
  const other = book("x", { series: "Moons", seriesIndex: 1, seriesPlaces: [{ name: "Moons", number: 1 }, { name: "Druids", number: 5 }] });
  expect(await renameOn([omnibus, plain, other], "series", "Druids", "Old Druids")).toBe(3);
  expect(editDetails).toHaveBeenCalledWith(["p"], [{ field: "series", value: "Old Druids" }]);
  expect(editDetails).toHaveBeenCalledWith(["o"], expect.arrayContaining([
    { field: "series", value: "Old Druids" },
    { field: "series_list", value: JSON.stringify([{ name: "Old Druids", number: 1, end: 3 }, { name: "Moons", number: 2 }]) },
  ]));
  editDetails.mockClear();
  await renameOn([other], "series", "Druids", null);
  expect(editDetails).toHaveBeenCalledWith(["x"], [
    { field: "series", value: "Moons" },
    { field: "series_index", value: "1" },
    { field: "series_list", value: null },
  ]);
});

test("renaming an author keeps their pen names with them and leaves pen-name credits alone", async () => {
  const { api } = await import("../api");
  const setPenNames = vi.fn(async () => ({}));
  Object.assign(api, { authorName: async () => ({ name: "Stephen King", sortAs: "King, Stephen", sortFrom: "guess", sameAs: null, alsoAs: ["Richard Bachman"] }), setPenNames });
  const books = [book("a", { authors: ["Stephen King"] }), book("b", { authors: ["Richard Bachman"] })];
  expect(await renameOn(books, "authors", "Stephen King", "Stephen E. King")).toBe(1);
  expect(editDetails).toHaveBeenCalledWith(["a"], [{ field: "authors", value: '["Stephen E. King"]' }]);
  expect(setPenNames).toHaveBeenCalledWith("Stephen King", []);
  expect(setPenNames).toHaveBeenCalledWith("Stephen E. King", ["Richard Bachman"]);
});
