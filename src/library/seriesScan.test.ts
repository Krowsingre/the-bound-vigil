import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import type { SeriesReview } from "../api/types";
import { checkAllSeries, lookForSeriesMatches, settleSeriesNews, lastSeriesCheck, readScan, scanReady, scheduledCheckDue, seriesLeft, type SeriesScan } from "./seriesCheck";
import { readerOpened } from "../lib/readingNow";
import { heatLine, type HeatCounters } from "../lib/heatLog";

// Heat while reading (embre, 23 December): a phone needed about 9 hours for
// 825 series and started again from the first one at every opening.

const review = (name: string): SeriesReview => ({ name, checkedAt: "2026-12-23", listed: 1, owned: 1, missing: [], matches: [], ownedBooks: [] });
const series = (name: string) => ({ name, authors: ["A"] });

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  localStorage.clear();
});

describe("the series check's place", () => {
  it("leaves out the series done, and the ones that failed too often", () => {
    const scan: SeriesScan = { began: "2026-12-23T00:00:00Z", done: ["alpha"], failed: { beta: 3, gamma: 1 } };
    // A series added meanwhile is simply among those left; one gone is never looked for.
    expect(seriesLeft([series("Alpha"), series("Beta"), series("Gamma"), series("Delta")], scan).map((s) => s.name)).toEqual(["Gamma", "Delta"]);
    expect(seriesLeft([series("Alpha")], null).map((s) => s.name)).toEqual(["Alpha"]);
  });

  it("waits for its retry time, and never starts while a book is open", () => {
    const now = Date.parse("2026-12-23T12:00:00Z");
    const settings = { seriesCheck: "month" as const, seriesCheckDays: 30 };
    const waitingRetry: SeriesScan = { began: "2026-12-23T00:00:00Z", done: [], failed: { x: 1 }, retryAt: "2026-12-23T13:00:00Z" };
    expect(scanReady(waitingRetry, now)).toBe(false);
    expect(scanReady(waitingRetry, now + 2 * 60 * 60_000)).toBe(true);
    // Checked by another device two days ago (the last check syncs): not due here.
    expect(scheduledCheckDue(settings, "2026-12-21T12:00:00Z", null, now)).toBe(false);
    expect(scheduledCheckDue(settings, null, null, now)).toBe(true);
    // A round under way here carries on.
    expect(scheduledCheckDue(settings, "2026-12-21T12:00:00Z", { began: "x", done: ["a"], failed: {} }, now)).toBe(true);
    const close = readerOpened();
    expect(scheduledCheckDue(settings, null, null, now)).toBe(false);
    close();
    expect(scheduledCheckDue(settings, null, null, now)).toBe(true);
  });

  it("stops when a book is opened, carries on from there, and keeps failures open", async () => {
    vi.useFakeTimers();
    vi.spyOn(api, "getCollectionsOverview").mockResolvedValue({ series: [series("Alpha"), series("Beta"), series("Gamma")] } as never);
    vi.spyOn(api, "seriesReview").mockImplementation(async (name: string) => review(name));
    let close: (() => void) | null = null;
    const looked: string[] = [];
    vi.spyOn(api, "findSeriesBooks").mockImplementation(async (name: string) => {
      looked.push(name);
      if (name === "Alpha") close = readerOpened();
      if (name === "Gamma") throw new Error("offline");
      return review(name);
    });
    const run = async () => {
      const done = checkAllSeries(undefined, { scheduled: true });
      for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(3_000);
      await done;
    };
    await run();
    // Alpha was looked up, then a book opened: it stopped there.
    expect(looked).toEqual(["Alpha"]);
    expect(readScan()?.done).toEqual(["alpha"]);
    close!();
    await run();
    // Carried on with Beta, not Alpha again; Gamma couldn't be reached.
    expect(looked).toEqual(["Alpha", "Beta", "Gamma"]);
    const scan = readScan()!;
    expect(scan.done).toEqual(["alpha", "beta"]);
    expect(scan.failed).toEqual({ gamma: 1 });
    expect(scan.retryAt).toBeTruthy();
    expect(lastSeriesCheck()).toBeNull();
    // Gamma reached at last: the check is done and its place let go.
    vi.mocked(api.findSeriesBooks).mockImplementation(async (name: string) => {
      looked.push(name);
      return review(name);
    });
    await run();
    expect(looked.slice(3)).toEqual(["Gamma"]);
    expect(readScan()).toBeNull();
    expect(lastSeriesCheck()).not.toBeNull();
  });
});

describe("a series that failed and then left the library", () => {
  it("doesn't keep the check open", async () => {
    vi.useFakeTimers();
    localStorage.setItem("tbv.series.scan", JSON.stringify({ began: "2026-12-23T00:00:00Z", done: ["alpha"], failed: { gone: 1 } }));
    vi.spyOn(api, "getCollectionsOverview").mockResolvedValue({ series: [series("Alpha"), series("Beta")] } as never);
    vi.spyOn(api, "seriesReview").mockImplementation(async (name: string) => review(name));
    vi.spyOn(api, "findSeriesBooks").mockImplementation(async (name: string) => review(name));
    const done = checkAllSeries(undefined, { scheduled: true });
    for (let i = 0; i < 5; i++) await vi.advanceTimersByTimeAsync(3_000);
    await done;
    expect(readScan()).toBeNull();
    expect(lastSeriesCheck()).not.toBeNull();
  });
});

describe("Might be in your series while a book is open", () => {
  it("waits, whoever asks, and looks once after the book is closed", async () => {
    vi.useFakeTimers();
    const find = vi.fn(async () => []);
    const was = api.seriesSuggestions;
    (api as { seriesSuggestions?: unknown }).seriesSuggestions = find;
    const close = readerOpened();
    await lookForSeriesMatches();
    await lookForSeriesMatches({ quiet: true });
    await settleSeriesNews();
    expect(find).not.toHaveBeenCalled();
    close();
    await vi.advanceTimersByTimeAsync(61_000);
    expect(find).toHaveBeenCalledTimes(1);
    // Closed, opened again within the minute, closed: still one look, a minute after the last close.
    const again = readerOpened();
    await lookForSeriesMatches();
    again();
    await vi.advanceTimersByTimeAsync(10_000);
    const third = readerOpened();
    await lookForSeriesMatches();
    third();
    await vi.advanceTimersByTimeAsync(55_000);
    expect(find).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(find).toHaveBeenCalledTimes(2);
    (api as { seriesSuggestions?: unknown }).seriesSuggestions = was;
  });
});

describe("the heat note", () => {
  it("says what happened between two looks", () => {
    const at = (light: number, full: number, why: Record<string, number>, thermal = 1): HeatCounters => ({ sync: { light, full, fullWhy: why, sent: light * 3, received: 1 }, thermal });
    const from = { at: 0, counters: at(2, 1, { "every 30 minutes": 1 }), work: { seriesLookups: 4, matchingLooks: 1, matchingMs: 1000 } };
    const to = { at: 10 * 60_000, counters: at(5, 2, { "every 30 minutes": 1, "news needing files": 1 }, 2), work: { seriesLookups: 4, matchingLooks: 2, matchingMs: 4500 } };
    expect(heatLine(from, to, false)).toBe(
      "reading, 10 min; warmth serious; syncs 3 light, 1 full (1 news needing files); records 9 sent, 0 taken in; series looked up 0; Might be in your series 1 (3.5 s)",
    );
  });
});
