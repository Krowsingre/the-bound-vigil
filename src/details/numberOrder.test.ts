import { describe, expect, it } from "vitest";
import type { BookPreview } from "../api/types";
import { orderForNumbering } from "./DetailsEditor";

const book = (id: string, title: string, seriesIndex: number | null = null) => ({ id, title, seriesIndex }) as unknown as BookPreview;

describe("a starting number's order", () => {
  const books = [book("a", "Book 10", 3), book("b", "Book 2", null), book("c", "Book 1", 1)];
  const published: Record<string, string | null> = { a: "2020-05-01", b: "2018", c: null };
  const detail = (b: BookPreview, field: "series_index" | "published") => (field === "published" ? published[b.id] : null);

  it("counts titles with their numbers as numbers", () => {
    expect(orderForNumbering(books, "title", detail).map((b) => b.title)).toEqual(["Book 1", "Book 2", "Book 10"]);
  });
  it("counts by the number each has now, books with none last", () => {
    expect(orderForNumbering(books, "number", detail).map((b) => b.id)).toEqual(["c", "a", "b"]);
  });
  it("counts by publication date, books with none last", () => {
    expect(orderForNumbering(books, "published", detail).map((b) => b.id)).toEqual(["b", "a", "c"]);
  });
  it("keeps the order they were chosen in", () => {
    expect(orderForNumbering(books, "chosen", detail).map((b) => b.id)).toEqual(["a", "b", "c"]);
  });
});
