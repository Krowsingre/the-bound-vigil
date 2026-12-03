import { describe, expect, it } from "vitest";
import type { BookPreview } from "../api/types";
import { numberInTitle, numbersFor, orderForNumbering } from "./DetailsEditor";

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

describe("the number in a title", () => {
  it("reads Book 4, Volume 3, #6 and Book Four, the last one counting", () => {
    expect(numberInTitle("Get to Know Monster Girls - Harpy: A Wild Fantasy Monster Girl Adventure for Men (Get to Know Monster Girls Series Book 4)")).toBe(4);
    expect(numberInTitle("Ash, Volume 3")).toBe(3);
    expect(numberInTitle("Ember #6")).toBe(6);
    expect(numberInTitle("The Crown, Book Four")).toBe(4);
    expect(numberInTitle("Vol. 2.5: Between")).toBe(2.5);
    expect(numberInTitle("A Book of Days")).toBeNull();
  });
});

describe("numbers with books missing from the series", () => {
  it("counts on from a number typed for one book", () => {
    const books = [{ id: "a" }, { id: "b" }, { id: "c" }, { id: "d" }];
    expect(numbersFor(books, 1, {})).toEqual([1, 2, 3, 4]);
    expect(numbersFor(books, 1, { b: "3", d: "7" })).toEqual([1, 3, 4, 7]);
    expect(numbersFor(books, 1, { a: "2.5", b: "" })).toEqual([2.5, 3.5, 4.5, 5.5]);
  });
});
