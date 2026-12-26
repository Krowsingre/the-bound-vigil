import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BookPreview } from "../api/types";
import type { Found } from "../lib/onlineDetails";
import { FetchDetails } from "./FetchDetails";

const { saveFetched, editDetails, searchOnline } = vi.hoisted(() => ({
  saveFetched: vi.fn(async () => {}),
  editDetails: vi.fn(async () => {}),
  searchOnline: vi.fn(),
}));
vi.mock("../api", () => ({
  isApp: false,
  api: { bookDetails: async () => ({ fields: [] }), saveFetched, editDetails, detailSuggestions: async () => [],
    hardcoverStatus: async () => ({ available: true, username: "reader", sendRatings: false }) },
}));
vi.mock("../lib/onlineDetails", async (original) => ({
  ...await original<typeof import("../lib/onlineDetails")>(),
  searchOnline,
}));

it("approves edited found values and leaves unchecked fields out", async () => {
  const found: Found = {
    id: "one", source: "google", title: "Catalogue title", authors: ["Online Author"],
    series: "The series", seriesIndex: "1", synopsis: null, genres: [], publisher: null,
    published: null, language: null, isbn: null, coverUrl: null,
  };
  searchOnline.mockResolvedValue([found]);
  const onClose = vi.fn();
  const book = { id: "book", title: "Local title", authors: [], format: "epub" } as unknown as BookPreview;
  render(<FetchDetails book={book} onClose={onClose} />);
  fireEvent.click(await screen.findByRole("button", { name: /Catalogue title/ }));
  fireEvent.change(screen.getByRole("textbox", { name: "Found Authors" }), { target: { value: "First Author\nSecond Author" } });
  fireEvent.click(screen.getByRole("checkbox", { name: "Series" }));
  fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  // Changed before keeping, so it's your own edit, not what the source said.
  expect(editDetails).toHaveBeenCalledWith(["book"], [
    { field: "authors", value: '["First Author","Second Author"]' },
  ]);
  expect(saveFetched).not.toHaveBeenCalledWith("book", "google", expect.objectContaining({ authors: expect.anything() }));
});

it("sets the series found with the same rows as Edit details, kept as your own edit", async () => {
  const found: Found = {
    id: "one", source: "google", title: "Catalogue title", authors: [],
    series: "The series", seriesIndex: "1", synopsis: null, genres: [], publisher: null,
    published: null, language: null, isbn: null, coverUrl: null,
  };
  searchOnline.mockResolvedValue([found]);
  saveFetched.mockClear();
  editDetails.mockClear();
  const onClose = vi.fn();
  const book = { id: "book", title: "Local title", authors: [], format: "epub" } as unknown as BookPreview;
  render(<FetchDetails book={book} onClose={onClose} />);
  fireEvent.click(await screen.findByRole("button", { name: /Catalogue title/ }));
  // Filled in from what was found: an omnibus of books 1 to 3, and a second series.
  expect(screen.getByRole("textbox", { name: "Number in series" })).toHaveValue("1");
  fireEvent.change(screen.getByRole("textbox", { name: "Number in series" }), { target: { value: "1–3" } });
  fireEvent.click(screen.getByRole("button", { name: /Add (another )?series/ }));
  fireEvent.change(screen.getAllByRole("textbox", { name: "Number in series" })[1], { target: { value: "10, 12" } });
  fireEvent.change(screen.getByRole("combobox", { name: "Series 2" }), { target: { value: "Omnibus" } });
  fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
  await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  expect(saveFetched).not.toHaveBeenCalled();
  expect(editDetails).toHaveBeenCalledWith(["book"], [
    { field: "series", value: "The series" },
    { field: "series_index", value: "1" },
    { field: "series_list", value: JSON.stringify([
      { name: "The series", number: 1, end: 3 },
      { name: "Omnibus", number: 10 },
      { name: "Omnibus", number: 12 },
    ]) },
  ]);
});

it("leaves the series unticked when you set it yourself", async () => {
  const { api } = await import("../api");
  const before = api.bookDetails;
  (api as { bookDetails: unknown }).bookDetails = async () => ({
    fields: [
      { field: "series", own: null, fetched: null, edited: "Mine" },
      { field: "series_index", own: "4", fetched: null, edited: null },
    ],
  });
  searchOnline.mockResolvedValue([{
    id: "one", source: "google", title: "Catalogue title", authors: [],
    series: "Mine", seriesIndex: "1", synopsis: null, genres: [], publisher: null,
    published: null, language: null, isbn: null, coverUrl: null,
  } satisfies Found]);
  const book = { id: "book", title: "Local title", authors: [], format: "epub" } as unknown as BookPreview;
  render(<FetchDetails book={book} onClose={vi.fn()} />);
  fireEvent.click(await screen.findByRole("button", { name: /Catalogue title/ }));
  expect(screen.getByRole("checkbox", { name: "Series" })).not.toBeChecked();
  (api as { bookDetails: unknown }).bookDetails = before;
});

it("goes through several chosen books one at a time, kept or skipped", async () => {
  const { DetailsHost } = await import("./DetailsHost");
  const { askFetchManyDetails } = await import("./openDetails");
  const { act } = await import("@testing-library/react");
  const found: Found = {
    id: "one", source: "google", title: "Catalogue title", authors: ["Online Author"],
    series: null, seriesIndex: null, synopsis: null, genres: [], publisher: "Press",
    published: null, language: null, isbn: null, coverUrl: null,
  };
  searchOnline.mockResolvedValue([found]);
  saveFetched.mockClear();
  const onChanged = vi.fn();
  render(<DetailsHost onChanged={onChanged} />);
  const books = ["first", "second"].map((id) => ({ id, title: id, authors: [], format: "epub" }) as unknown as BookPreview);
  act(() => askFetchManyDetails(books));
  expect(await screen.findByText("1 of 2")).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: /Catalogue title/ }));
  // Next saves what's ticked and moves on (embre, 4 December).
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("2 of 2")).toBeTruthy();
  expect(saveFetched).toHaveBeenCalledWith("first", "google", expect.objectContaining({ publisher: "Press" }));
  expect(onChanged).not.toHaveBeenCalled();
  // Save and close saves and closes.
  fireEvent.click(await screen.findByRole("button", { name: /Catalogue title/ }));
  fireEvent.click(screen.getByRole("button", { name: "Save and close" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  expect(saveFetched).toHaveBeenCalledTimes(2);
  expect(onChanged).toHaveBeenCalledTimes(1);
});

it("steps through the books around one with Previous and Next, keeping what's ticked", async () => {
  const { DetailsHost } = await import("./DetailsHost");
  const { askFetchDetails } = await import("./openDetails");
  const { act } = await import("@testing-library/react");
  const found: Found = {
    id: "one", source: "google", title: "Catalogue title", authors: ["Online Author"],
    series: null, seriesIndex: null, synopsis: null, genres: [], publisher: "Press",
    published: null, language: null, isbn: null, coverUrl: null,
  };
  searchOnline.mockResolvedValue([found]);
  saveFetched.mockClear();
  render(<DetailsHost onChanged={vi.fn()} />);
  const books = ["first", "second", "third"].map((id) => ({ id, title: id, authors: [], format: "epub" }) as unknown as BookPreview);
  act(() => askFetchDetails(books[1], undefined, books));
  expect(await screen.findByText("2 of 3")).toBeTruthy();
  // Nothing chosen yet: Previous only moves.
  fireEvent.click(screen.getByRole("button", { name: "Previous book" }));
  expect(await screen.findByText("1 of 3")).toBeTruthy();
  expect(saveFetched).not.toHaveBeenCalled();
  // A match open: Next keeps its ticked details first.
  fireEvent.click(await screen.findByRole("button", { name: /Catalogue title/ }));
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  expect(await screen.findByText("2 of 3")).toBeTruthy();
  expect(saveFetched).toHaveBeenCalledWith("first", "google", expect.objectContaining({ publisher: "Press" }));
});
