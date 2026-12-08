import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { BookCovers, BookPreview } from "../api/types";
import { BooksInside } from "./BookCovers";

const { setOmnibusPartRating } = vi.hoisted(() => ({ setOmnibusPartRating: vi.fn(async () => {}) }));
vi.mock("../api", () => ({ api: { setOmnibusPartRating } }));
vi.mock("./OnlineCovers", () => ({ OnlineCovers: () => null }));
vi.mock("../components/Toast", () => ({ useToast: () => () => {} }));

test("each omnibus book has an independent, accessible rating beside its reading controls", async () => {
  const book = { id: "omnibus", rating: 2 } as unknown as BookPreview;
  const covers: BookCovers = {
    groups: [],
    current: "2",
    omnibus: {
      series: "Saga",
      contents: [{ label: "Book One", fraction: 0 }, { label: "Book Two", fraction: 0.5 }],
      parts: [
        { part: "1", number: 1, title: "First", rating: 4.25, start: 0, startLabel: "Book One", done: true, doneBy: "ticked", ownBookId: null },
        { part: "2", number: 2, title: "Second", rating: null, start: 0.5, startLabel: "Book Two", done: false, doneBy: null, ownBookId: null },
      ],
    },
  };
  const changed = vi.fn();
  render(<BooksInside book={book} covers={covers} onChanged={changed} hidePictures={false} />);
  const first = screen.getByRole("slider", { name: "Your rating for Book 1" });
  const second = screen.getByRole("slider", { name: "Your rating for Book 2" });
  expect(first).toHaveAttribute("aria-valuenow", "4.25");
  expect(second).toHaveAttribute("aria-valuetext", "Not rated");
  expect(screen.getAllByRole("checkbox")[0]).toBeChecked();
  expect(screen.getByRole("combobox", { name: "Where book 2 starts" })).toHaveValue("1");
  fireEvent.keyDown(second, { key: "End" });
  await waitFor(() => expect(setOmnibusPartRating).toHaveBeenCalledWith("omnibus", "2", 5));
  expect(first).toHaveAttribute("aria-valuenow", "4.25");
  expect(second).toHaveAttribute("aria-valuenow", "5");
  fireEvent.keyDown(second, { key: "Delete" });
  await waitFor(() => expect(setOmnibusPartRating).toHaveBeenLastCalledWith("omnibus", "2", null));
  expect(second).toHaveAttribute("aria-valuetext", "Not rated");
  expect(book.rating).toBe(2);
});
