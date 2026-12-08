import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { BookPreview } from "../api/types";
import { ExistingSeriesBook, placesForConfirmedListing } from "./ExistingSeriesBook";
import { recoveredSeriesArt, seriesNews, type SeriesNews } from "./seriesCheck";

const bridge = vi.hoisted(() => ({
  getLibrary: vi.fn(),
  bookDetails: vi.fn(),
  bookCovers: vi.fn(),
  addOnlineBookCover: vi.fn(),
  editDetails: vi.fn(),
}));

vi.mock("../api", () => ({ api: { ...bridge, kind: "preview" }, isApp: true, isHome: false, isWeb: false }));
vi.mock("../components/BookCover", () => ({ BookCover: () => null }));

const listing: SeriesNews = {
  series: "The Summit", key: "2", title: "The Second Summit", position: 2,
  authors: ["A Writer"], coverUrl: "https://covers.openlibrary.org/b/id/42-M.jpg", foundAt: "2026-12-01",
};
const text = { id: "ebook", title: listing.title, authors: listing.authors, format: "epub", series: "Old Series", seriesIndex: 5 } as unknown as BookPreview;
const audio = { id: "audio", title: listing.title, authors: listing.authors, format: "m4b", audioType: "audiobook", series: null, seriesIndex: null } as unknown as BookPreview;

beforeEach(() => {
  vi.clearAllMocks();
  bridge.getLibrary.mockResolvedValue({ books: [text, audio] });
  bridge.bookDetails.mockImplementation((id: string) => Promise.resolve({ book: id === "audio" ? audio : text }));
  bridge.bookCovers.mockResolvedValue({ omnibus: null });
  bridge.editDetails.mockResolvedValue(undefined);
  bridge.addOnlineBookCover.mockResolvedValue("art");
  localStorage.removeItem("tbv.series.recoveredArt");
  localStorage.setItem("tbv.series.news", JSON.stringify([listing]));
});

describe("confirming existing editions from a missing listing", () => {
  it("requires choosing a copy and preserves its old membership", async () => {
    const close = vi.fn();
    render(<ExistingSeriesBook listing={listing} action="match" onClose={close} />);
    const confirm = screen.getByRole("button", { name: "Confirm match" });
    expect(confirm).toBeDisabled();
    fireEvent.click(await screen.findByRole("button", { name: "Choose The Second Summit (EPUB)" }));
    expect(bridge.editDetails).not.toHaveBeenCalled();
    fireEvent.click(confirm);
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(bridge.editDetails).toHaveBeenCalledTimes(1);
    const [ids, changes] = bridge.editDetails.mock.calls[0];
    expect(ids).toEqual(["ebook"]);
    expect(JSON.parse(changes.find((c: { field: string }) => c.field === "series_list").value))
      .toEqual([{ name: "Old Series", number: 5 }, { name: "The Summit", number: 2 }]);
    expect(bridge.addOnlineBookCover).not.toHaveBeenCalled();
    expect(seriesNews()).toEqual([]);
    expect(recoveredSeriesArt("ebook")).toEqual([listing]);
  });

  it("adds only the alternate cover to the chosen audiobook", async () => {
    const close = vi.fn();
    render(<ExistingSeriesBook listing={listing} action="cover" onClose={close} />);
    fireEvent.click(await screen.findByRole("button", { name: "Choose The Second Summit (M4B)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save as alternate" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(bridge.addOnlineBookCover).toHaveBeenCalledWith("audio", "", "Series listing · The Second Summit", listing.coverUrl);
    expect(bridge.editDetails).not.toHaveBeenCalled();
    expect(seriesNews()).toEqual([listing]);
  });

  it("recognizes Book 0 as the whole Barbarian Chef package without changing its 1–3 range", async () => {
    const provider: SeriesNews = { ...listing, series: "Barbarian Chef", key: "0", position: 0, title: "Barbarian Chef Boxset Omnibus: Books 1-3" };
    const places = [{ name: "Barbarian Chef", number: 1, end: 3 }];
    const owned = { ...audio, title: "Barbarian Chef Boxset Omnibus (Volumes 1-3): A Slice of Life Cooking Adventure", series: "Barbarian Chef", seriesIndex: 1, seriesPlaces: places };
    expect(placesForConfirmedListing(owned, provider)).toEqual(places);
    expect(placesForConfirmedListing({ ...owned, authors: ["Unrelated Author"] }, provider)).toBeNull();
    expect(placesForConfirmedListing(owned, { ...provider, title: "Barbarian Chef Boxset Omnibus: Books 1–4" })).toBeNull();
    bridge.getLibrary.mockResolvedValue({ books: [owned] });
    bridge.bookDetails.mockResolvedValue({ book: owned });
    bridge.bookCovers.mockResolvedValue({ omnibus: { series: "Barbarian Chef", parts: [{ part: "1" }, { part: "2" }, { part: "3" }] } });
    const close = vi.fn();
    render(<ExistingSeriesBook listing={provider} action="cover" onClose={close} />);
    expect(screen.getByRole("searchbox", { name: "Search your Archive" })).toHaveValue("Barbarian Chef Boxset Omnibus");
    fireEvent.click(await screen.findByRole("button", { name: /Choose Barbarian Chef Boxset Omnibus .* M4B|Choose Barbarian Chef Boxset Omnibus .*\(M4B\)/ }));
    fireEvent.click(screen.getByRole("button", { name: "Save as alternate" }));
    await waitFor(() => expect(close).toHaveBeenCalled());
    expect(bridge.addOnlineBookCover).toHaveBeenCalledWith("audio", "", "Series listing · Barbarian Chef Boxset Omnibus: Books 1-3", provider.coverUrl);
    expect(bridge.editDetails).not.toHaveBeenCalled();
  });

  it("does not rewrite a conflicting volume or remove a range that already holds it", () => {
    expect(placesForConfirmedListing({ ...text, series: "The Summit", seriesIndex: 3 }, listing)).toBeNull();
    const places = [{ name: "The Summit", number: 1, end: 3 }];
    expect(placesForConfirmedListing({ ...text, seriesPlaces: places }, listing)).toEqual(places);
  });
});
