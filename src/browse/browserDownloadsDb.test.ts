// @vitest-environment jsdom
// The Downloads list as TBV's app keeps it: in the library database, which
// Rust writes engine events to and this page reads back (0.217).
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BrowserEvent } from "../api/types";

const db = vi.hoisted(() => {
  const rows = new Map<string, Record<string, unknown>>();
  let changed: () => void = () => undefined;
  let browser: (event: BrowserEvent) => void = () => undefined;
  const merge = (id: string, change: Record<string, unknown>) => {
    const row = { ...(rows.get(id) ?? {}) };
    for (const [key, value] of Object.entries(change)) {
      if (key === "id") continue;
      if (value === null) delete row[key];
      else row[key] = value;
    }
    row.id = id;
    row.at ??= Date.now();
    rows.set(id, row);
    return row;
  };
  const api = {
    downloadsList: vi.fn(async () => [...rows.values()].sort((a, b) => (b.at as number) - (a.at as number)).map((r) => ({ ...r }))),
    downloadUpdate: vi.fn(async (id: string, change: Record<string, unknown>) => {
      const row = merge(id, change);
      queueMicrotask(changed);
      return row;
    }),
    downloadsRemove: vi.fn(async (ids: string[]) => {
      ids.forEach((id) => rows.delete(id));
      queueMicrotask(changed);
    }),
    downloadsAdopt: vi.fn(async (old: Record<string, unknown>[]) => {
      let n = 0;
      for (const row of old) if (!rows.has(row.id as string)) { merge(row.id as string, row); n++; }
      return n;
    }),
    onDownloadsChanged: vi.fn((listener: () => void) => { changed = listener; return () => undefined; }),
    onBrowserEvent: vi.fn((listener: (event: BrowserEvent) => void) => { browser = listener; return () => undefined; }),
    browserDownloadStatus: vi.fn(async () => ({ active: [] as string[], finished: [] })),
    browserDownloadKind: vi.fn(async () => "ebook"),
    browserCancelDownload: vi.fn(async () => undefined),
    downloadWebBook: vi.fn(async () => undefined),
  };
  /** What Rust does with an engine event: writes it, then says the list changed. */
  const engine = (id: string, change: Record<string, unknown>) => {
    merge(id, change);
    changed();
  };
  return { rows, api, engine, page: (event: BrowserEvent) => browser(event) };
});
vi.mock("../api", () => ({ api: db.api }));

beforeEach(() => {
  vi.resetModules();
  db.rows.clear();
  localStorage.clear();
});
afterEach(() => vi.clearAllMocks());

async function start() {
  const downloads = await import("./browserDownloads");
  const stop = downloads.listenForDownloads(vi.fn());
  return { ...downloads, stop };
}

it("moves the old list in once, then shows what the database holds", async () => {
  localStorage.setItem("tbv.browser.downloads", JSON.stringify([{ id: "old1", name: "Old.epub", state: "failed", at: 5 }]));
  const { stop } = await start();
  await vi.waitFor(() => expect(db.rows.get("old1")?.name).toBe("Old.epub"));
  expect(localStorage.getItem("tbv.browser.downloads")).toBeNull();
  stop();
});

it("checks a file Rust says came down and keeps the answer in the database", async () => {
  const { stop } = await start();
  await vi.waitFor(() => expect(db.api.downloadsList).toHaveBeenCalled());
  db.engine("w1", { name: "Book.epub", state: "coming", url: "https://example.org/b.epub", at: 1 });
  db.engine("w1", { state: "checking", path: "/d/w1/Book.epub" });
  await vi.waitFor(() => expect(db.rows.get("w1")).toMatchObject({ state: "done", media: "ebook", asking: true, path: "/d/w1/Book.epub" }));
  stop();
});

it("adds the page a download came from, and fetches a failed book once", async () => {
  const { stop, rememberDownloadSource } = await start();
  await vi.waitFor(() => expect(db.api.downloadsList).toHaveBeenCalled());
  rememberDownloadSource("t", "https://example.org/title");
  const url = "https://example.org/get?id=4";
  db.engine("w2", { name: "Star.epub", state: "coming", url, tab: "t", at: 2 });
  db.page({ kind: "downloadStart", tab: "t", id: "w2", name: "Star.epub", url });
  await vi.waitFor(() => expect(db.rows.get("w2")?.sourceUrl).toBe("https://example.org/title"));
  db.engine("w2", { state: "failed", error: "The browser interrupted this transfer." });
  db.engine("w2", { state: "failed" });
  await vi.waitFor(() => expect(db.rows.get("w2")?.fellBack).toBe(true));
  expect(db.api.downloadWebBook).toHaveBeenCalledTimes(1);
  // Signed in as the tab it came from.
  expect(db.api.downloadWebBook).toHaveBeenCalledWith(url, "Star.epub", "https://example.org/title", undefined, "t");
  stop();
});

it("leaves a download stopped by hand stopped", async () => {
  const { stop, stopTransfer } = await start();
  await vi.waitFor(() => expect(db.api.downloadsList).toHaveBeenCalled());
  db.engine("w3", { name: "Stop.epub", state: "coming", url: "https://example.org/s.epub", tab: "t", at: 3 });
  await vi.waitFor(() => expect(db.api.downloadsList).toHaveBeenCalledTimes(2));
  db.api.browserCancelDownload.mockImplementationOnce(async () => { db.engine("w3", { state: "failed", error: "Cancelled." }); return undefined; });
  await stopTransfer({ id: "w3", name: "Stop.epub", state: "coming", at: 3 });
  await vi.waitFor(() => expect(db.rows.get("w3")?.error).toBe("You stopped it."));
  expect(db.api.downloadWebBook).not.toHaveBeenCalled();
  stop();
});

it("fetches again, once, a book cut off by TBV closing", async () => {
  db.rows.set("d1", { id: "d1", name: "Cut.epub", state: "failed", error: "TBV closed or updated before it finished.", direct: true, url: "https://example.org/c.epub", at: 4 });
  const first = await start();
  await vi.waitFor(() => expect(db.rows.get("d1")?.fellBack).toBe(true));
  // The same download, so it carries on from what came before.
  expect(db.api.downloadWebBook).toHaveBeenCalledWith("https://example.org/c.epub", "Cut.epub", undefined, "d1", undefined);
  first.stop();
  vi.resetModules();
  const second = await start();
  await vi.waitFor(() => expect(db.api.downloadsList).toHaveBeenCalledTimes(2));
  expect(db.api.downloadWebBook).toHaveBeenCalledTimes(1);
  second.stop();
});

it("reads again when this page changed something during a read, so an old read never wins", async () => {
  const { stop, setDownloads } = await start();
  await vi.waitFor(() => expect(db.api.downloadsList).toHaveBeenCalled());
  let release: () => void = () => undefined;
  const gate = new Promise<void>((done) => { release = done; });
  db.api.downloadsList.mockImplementationOnce(async () => {
    const stale = [...db.rows.values()].map((r) => ({ ...r }));
    await gate;
    return stale;
  });
  // A file waiting to be checked, then a read that will be slow.
  db.rows.set("w5", { id: "w5", name: "Five.epub", state: "checking", path: "/d/w5/Five.epub", at: 5 });
  db.engine("w6", { name: "Six.epub", state: "coming", at: 6 });
  // Meanwhile this page saved it elsewhere.
  await setDownloads((rows) => [...rows, { id: "w5", name: "Five.epub", state: "kept", asking: false, at: 5 }]);
  release();
  await vi.waitFor(() => expect(db.api.downloadsList.mock.calls.length).toBeGreaterThanOrEqual(3));
  await new Promise((done) => setTimeout(done, 20));
  expect(db.api.browserDownloadKind).not.toHaveBeenCalled();
  expect(db.rows.get("w5")?.state).toBe("kept");
  stop();
});
