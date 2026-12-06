// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BrowserEvent } from "../api/types";

const native = vi.hoisted(() => ({
  browserDownloadStatus: vi.fn(),
  onBrowserEvent: vi.fn((_receive: (event: BrowserEvent) => void) => () => undefined),
  browserDownloadKind: vi.fn(async () => "ebook"),
  downloadWebBook: vi.fn(async () => undefined),
}));
vi.mock("../api", () => ({ api: native }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});

it("keeps a restored native transfer active and recovers a missed completion", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  const saved = { id: "active", name: "Fixture.epub", state: "coming", at: 1 };
  localStorage.setItem("tbv.browser.downloads", JSON.stringify([saved]));
  native.browserDownloadStatus.mockResolvedValueOnce({ active: [saved.id], finished: [] }).mockResolvedValueOnce({
    active: [],
    finished: [{ kind: "download", id: saved.id, name: saved.name, tab: "a", ok: true, path: "/test/Fixture.epub" }],
  });
  const { listenForDownloads, setDownloads, isActiveDownload } = await import("./browserDownloads");
  const stop = listenForDownloads(vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(0);
    setDownloads((rows) => {
      expect(rows[0].state).toBe("coming");
      expect(isActiveDownload(rows[0])).toBe(true);
      return rows;
    });
    await vi.advanceTimersByTimeAsync(2_000);
    setDownloads((rows) => {
      expect(rows[0]).toMatchObject({ state: "done", media: "ebook", asking: true });
      return rows;
    });
    expect(native.browserDownloadKind).toHaveBeenCalledTimes(1);
  } finally {
    stop();
  }
});

it("requires two successful absent checks before offering Retry", async () => {
  vi.useFakeTimers();
  vi.resetModules();
  localStorage.setItem("tbv.browser.downloads", JSON.stringify([{ id: "lost", name: "Fixture.epub", state: "coming", at: 1 }]));
  native.browserDownloadStatus.mockResolvedValue({ active: [], finished: [] });
  const { listenForDownloads, setDownloads } = await import("./browserDownloads");
  const stop = listenForDownloads(vi.fn());
  try {
    await vi.advanceTimersByTimeAsync(0);
    setDownloads((rows) => {
      expect(rows[0].state).toBe("coming");
      return rows;
    });
    await vi.advanceTimersByTimeAsync(2_000);
    setDownloads((rows) => {
      expect(rows[0]).toMatchObject({ state: "failed", error: "The transfer is no longer running." });
      return rows;
    });
  } finally {
    stop();
  }
});

it("keeps the initiating page and the import action after the tab navigates", async () => {
  vi.resetModules();
  native.browserDownloadKind.mockResolvedValue("ebook");
  native.browserDownloadStatus.mockResolvedValue({ active: [], finished: [] });
  const { listenForDownloads, rememberDownloadSource, setDownloads } = await import("./browserDownloads");
  const stop = listenForDownloads(vi.fn());
  try {
    const receive = native.onBrowserEvent.mock.calls[0][0];
    rememberDownloadSource("a", "https://example.org/title");
    receive({ kind: "downloadStart", tab: "a", id: "one", name: "Book.epub", url: "https://files.example.org/temporary-token" });
    rememberDownloadSource("a", "https://example.org/other");
    receive({ kind: "download", tab: "a", id: "one", name: "Book.epub", ok: true, path: "/test/Book.epub" });
    await vi.waitFor(() => {
      setDownloads((rows) => {
        expect(rows[0]).toMatchObject({ sourceUrl: "https://example.org/title", state: "done", media: "ebook", asking: true });
        return rows;
      });
    });
  } finally {
    stop();
  }
});

it("resumes checking a completed file after restart and keeps it available to import", async () => {
  vi.resetModules();
  native.browserDownloadKind.mockResolvedValue("audio");
  localStorage.setItem("tbv.browser.downloads", JSON.stringify([
    { id: "one", name: "Book.m4b", state: "checking", path: "/test/Book.m4b", at: 1 },
  ]));
  const { listenForDownloads, setDownloads } = await import("./browserDownloads");
  const stop = listenForDownloads(vi.fn());
  try {
    await vi.waitFor(() => {
      setDownloads((rows) => {
        expect(rows[0]).toMatchObject({ state: "done", media: "audio", asking: true });
        return rows;
      });
    });
  } finally {
    stop();
  }
});

it("fetches a book the page couldn't finish once, however often Nexus is opened again", async () => {
  vi.resetModules();
  native.downloadWebBook.mockResolvedValue(undefined);
  let receive: (event: BrowserEvent) => void = () => undefined;
  native.onBrowserEvent.mockImplementation((listen: (event: BrowserEvent) => void) => {
    receive = listen;
    return () => undefined;
  });
  const { listenForDownloads } = await import("./browserDownloads");
  const url = "https://books.example/get/star-druid.epub";
  for (let visit = 0; visit < 3; visit++) {
    const stop = listenForDownloads(vi.fn());
    if (visit === 0) {
      receive({ kind: "downloadStart", tab: "a", id: "d1", name: "Star Druid.epub", url } as BrowserEvent);
      receive({ kind: "download", tab: "a", id: "d1", name: "Star Druid.epub", path: "", ok: false, error: "The browser interrupted this transfer.", securityBlocked: false } as BrowserEvent);
    }
    stop();
  }
  await Promise.resolve();
  expect(native.downloadWebBook).toHaveBeenCalledTimes(1);
  expect(native.downloadWebBook).toHaveBeenCalledWith(url, "Star Druid.epub", undefined, undefined, "a");
});

it("fetches a book again whose link doesn't end in a book name, when the file the site sent is named as one", async () => {
  vi.resetModules();
  native.downloadWebBook.mockReset();
  native.downloadWebBook.mockResolvedValue(undefined);
  let receive: (event: BrowserEvent) => void = () => undefined;
  native.onBrowserEvent.mockImplementation((listen: (event: BrowserEvent) => void) => {
    receive = listen;
    return () => undefined;
  });
  const { listenForDownloads } = await import("./browserDownloads");
  const stop = listenForDownloads(vi.fn());
  const book = "https://books.example/download?id=42";
  receive({ kind: "downloadStart", tab: "a", id: "d2", name: "Star Druid.epub", url: book } as BrowserEvent);
  receive({ kind: "download", tab: "a", id: "d2", name: "Star Druid.epub", path: "", ok: false, error: "The site's server stopped answering.", securityBlocked: false } as BrowserEvent);
  // Not a book: left alone.
  const other = "https://books.example/download?id=43";
  receive({ kind: "downloadStart", tab: "a", id: "d3", name: "setup.exe", url: other } as BrowserEvent);
  receive({ kind: "download", tab: "a", id: "d3", name: "setup.exe", path: "", ok: false, error: "The site's server stopped answering.", securityBlocked: false } as BrowserEvent);
  stop();
  await Promise.resolve();
  expect(native.downloadWebBook).toHaveBeenCalledTimes(1);
  expect(native.downloadWebBook).toHaveBeenCalledWith(book, "Star Druid.epub", undefined, undefined, "a");
});

describe("download progress words", () => {
  it("shows amount, speed and time left like other browsers", async () => {
    const { progressText, bytesText } = await import("./browserDownloads");
    expect(bytesText(820_000)).toBe("820 KB");
    expect(bytesText(3_200_000)).toBe("3.2 MB");
    expect(progressText({ received: 3_200_000, total: 15_000_000, speed: 2_100_000 })).toBe("3.2 of 15 MB · 2.1 MB/s · 6 sec left");
    expect(progressText({ received: 900_000, total: 15_000_000, speed: null })).toBe("900 KB of 15 MB");
    expect(progressText({ received: 3_200_000, total: null, speed: 1_000_000 })).toBe("3.2 MB · 1.0 MB/s");
  });
});

describe("saved paths", () => {
  it("are shown without Windows' long-path prefix", async () => {
    const { shownPath } = await import("./browserDownloads");
    expect(shownPath("\\\\?\\C:\\Users\\a\\Downloads\\b (2).epub")).toBe("C:\\Users\\a\\Downloads\\b (2).epub");
    expect(shownPath("\\\\?\\UNC\\nas\\books\\b.epub")).toBe("\\\\nas\\books\\b.epub");
    expect(shownPath("/home/a/b.epub")).toBe("/home/a/b.epub");
  });
});

describe("idle download checks (battery)", () => {
  it("sets no timer while nothing is coming, and starts one when a download begins", async () => {
    vi.useFakeTimers();
    vi.resetModules();
    native.browserDownloadStatus.mockResolvedValue({ active: ["new"], finished: [] });
    const { listenForDownloads, setDownloads } = await import("./browserDownloads");
    const stop = listenForDownloads(vi.fn());
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(native.browserDownloadStatus).not.toHaveBeenCalled();
      setDownloads((rows) => [{ id: "new", name: "Fixture.epub", state: "coming", at: 1 }, ...rows]);
      await vi.advanceTimersByTimeAsync(4_000);
      const asked = native.browserDownloadStatus.mock.calls.length;
      expect(asked).toBeGreaterThanOrEqual(2);
      // Once it's gone from the list, the checks stop too.
      setDownloads(() => []);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(native.browserDownloadStatus.mock.calls.length).toBe(asked);
    } finally {
      stop();
    }
  });

  it("needsReconciling only for Nexus's own downloads under way", async () => {
    const { needsReconciling } = await import("./browserDownloads");
    expect(needsReconciling([])).toBe(false);
    expect(needsReconciling([{ id: "a", name: "a", state: "done", at: 1 }])).toBe(false);
    expect(needsReconciling([{ id: "a", name: "a", state: "coming", at: 1 }])).toBe(true);
    expect(needsReconciling([{ id: "a", name: "a", state: "importing", direct: true, at: 1 }])).toBe(true);
  });
});
