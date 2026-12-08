import { describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { MissingBook, SeriesReview } from "../api/types";
import { checkDue, checkEveryDays, ignoreSeriesNews, newlyListed, newsAgainst, newsId, recoveredSeriesArt, seriesNews, settleImportedSeriesNews, type SeriesNews } from "./seriesCheck";

const DAY = 24 * 60 * 60_000;
const book = (key: string, hidden = false): MissingBook => ({ key, title: key, position: Number(key), authors: [], coverUrl: null, source: "audible", hidden, read: false });

describe("the series check", () => {
  it("runs on the schedule chosen, monthly unless changed", () => {
    expect(checkEveryDays({ seriesCheck: "month", seriesCheckDays: 14 })).toBe(30);
    expect(checkEveryDays({ seriesCheck: "custom", seriesCheckDays: 10 })).toBe(10);
    expect(checkEveryDays({ seriesCheck: "never", seriesCheckDays: 10 })).toBeNull();
    const now = Date.parse("2026-11-18T12:00:00Z");
    expect(checkDue({ seriesCheck: "week", seriesCheckDays: 1 }, null, now)).toBe(true);
    expect(checkDue({ seriesCheck: "week", seriesCheckDays: 1 }, new Date(now - 6 * DAY).toISOString(), now)).toBe(false);
    expect(checkDue({ seriesCheck: "week", seriesCheckDays: 1 }, new Date(now - 7 * DAY).toISOString(), now)).toBe(true);
    expect(checkDue({ seriesCheck: "never", seriesCheckDays: 1 }, null, now)).toBe(false);
  });

  it("counts only books that weren't on the list before, and not hidden ones", () => {
    expect(newlyListed([book("1"), book("2")], [book("1"), book("2"), book("3"), book("4", true)]).map((b) => b.key)).toEqual(["3"]);
  });

  it("keeps a found book until it's in the library, and gives older finds their pages", () => {
    const found = (key: string): SeriesNews => ({ series: "Mystic Knight", key, title: `Book ${key}`, position: Number(key), authors: [], coverUrl: null, foundAt: "2026-12-01T00:00:00Z" });
    const review = (missing: MissingBook[], checkedAt: string | null = "2026-12-01"): SeriesReview => ({ name: "Mystic Knight", checkedAt, listed: 4, owned: 2, missing, matches: [], ownedBooks: [] });
    const three = { ...book("3"), links: [{ site: "Audible", url: "https://www.audible.com/pd/B03" }] };
    const four = { ...book("4", true) };
    const news = [found("3"), found("4"), found("5")];
    // 5 is now in the library (not missing), 4 is hidden on the series page but stays.
    const { kept, gone } = newsAgainst(news, new Map([["Mystic Knight", review([three, four])]]));
    expect(kept.map((n) => n.key)).toEqual(["3", "4"]);
    expect(kept[0].links?.[0].site).toBe("Audible");
    expect(kept[1]).toBe(news[1]);
    expect(gone).toEqual(["Mystic Knight|5"]);
    // A series never looked up here says nothing.
    expect(newsAgainst(news, new Map([["Mystic Knight", review([], null)]])).gone).toEqual([]);
  });

  it("ignores books and stops ignoring them", () => {
    const n: SeriesNews = { series: "S", key: "2", title: "Two", position: 2, authors: [], coverUrl: null, foundAt: "2026-12-01T00:00:00Z" };
    localStorage.setItem("tbv.series.news", JSON.stringify([n]));
    ignoreSeriesNews([newsId(n)], true);
    expect(seriesNews()[0].ignored).toBe(true);
    ignoreSeriesNews([newsId(n)], false);
    expect(seriesNews()[0]).toEqual(n);
  });
});

describe("rechecking cached missing books as imports commit", () => {
  it("removes just the matched listing and preserves its art for the imported book", async () => {
    const a: SeriesNews = { series: "S", key: "2", title: "Two", position: 2, authors: ["A Writer"],
      coverUrl: "https://covers.openlibrary.org/b/id/42-M.jpg", foundAt: "2026-12-01T00:00:00Z" };
    const b: SeriesNews = { ...a, title: "Three", position: 3, key: "3", coverUrl: null };
    const prior = api.matchImportedSeriesListings;
    const match = vi.fn().mockResolvedValue([0]);
    api.matchImportedSeriesListings = match;
    localStorage.setItem("tbv.series.news", JSON.stringify([a, b]));
    try {
      expect(await settleImportedSeriesNews("imported-audio-id")).toBe(true);
      expect(match).toHaveBeenCalledWith("imported-audio-id", [
        { series: "S", key: "2", title: "Two", position: 2, authors: ["A Writer"] },
        { series: "S", key: "3", title: "Three", position: 3, authors: ["A Writer"] },
      ]);
      expect(seriesNews()).toEqual([b]);
      expect(recoveredSeriesArt("imported-audio-id")).toEqual([a]);
    } finally {
      api.matchImportedSeriesListings = prior;
      localStorage.removeItem("tbv.series.news");
      localStorage.removeItem("tbv.series.recoveredArt");
    }
  });
});
