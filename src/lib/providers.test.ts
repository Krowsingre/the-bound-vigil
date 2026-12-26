import { BEFORE_THE_LIST, HARDCOVER_SEARCH, kindOf, movedList, providerAddress, readProviders, searchAddress, uses, writeProviders } from "./providers";

vi.mock("./keptStore", () => ({ keptNow: async () => {} }));

beforeEach(() => localStorage.clear());

it("recognises the services TBV can read, whatever the country ending", () => {
  expect(kindOf("https://www.audible.co.uk/search?keywords=%s")).toBe("audible");
  expect(kindOf("https://books.google.de/")).toBe("google");
  expect(kindOf("https://books.google.evil.example/")).toBeNull();
  expect(kindOf("https://openlibrary.org")).toBe("openlibrary");
  expect(kindOf("https://z-lib.example/s/%s")).toBeNull();
});

it("turns a typed site into an address", () => {
  expect(providerAddress("isfdb.org")).toMatch(/^https:\/\/(www\.)?isfdb\.org/);
  expect(providerAddress("not a site")).toBeNull();
});

it("starts with Hardcover only, locked first", () => {
  const now = readProviders();
  expect(now.entries).toEqual([HARDCOVER_SEARCH]);
  writeProviders({ entries: [] });
  expect(readProviders().entries).toEqual([HARDCOVER_SEARCH]);
});

it("uses Google Books for details only with the person's own key", () => {
  writeProviders({ entries: [HARDCOVER_SEARCH, "https://books.google.com/books?q=%s"] });
  expect(uses("google")).toBe(false);
  writeProviders({ googleKey: "abc" });
  expect(uses("google")).toBe(true);
  expect(uses("audible")).toBe(false);
});

it("moves the owner's setup over and leaves everyone else empty", () => {
  const now = readProviders();
  const legacy = { searches: [HARDCOVER_SEARCH, "https://z-lib.example/s/%s"], picked: "https://z-lib.example/s/%s" };
  expect(movedList(now, legacy, false)).toEqual({});
  const moved = movedList(now, legacy, true);
  expect(moved.entries).toContain("https://z-lib.example/s/%s");
  expect(moved.entries!.filter((e) => kindOf(e) === "hardcover")).toHaveLength(1);
  for (const address of BEFORE_THE_LIST) expect(moved.entries!.some((e) => kindOf(e) !== null && kindOf(e) === kindOf(address))).toBe(true);
});

it("fills in the search words", () => {
  expect(searchAddress("Dune Herbert", "https://example.com/?q=%s")).toBe("https://example.com/?q=Dune%20Herbert");
});

it("only offers entries that can search for Search on", async () => {
  const { canSearch } = await import("./providers");
  expect(canSearch("https://books.apple.com")).toBe(false);
  expect(canSearch("https://example.com/?q=")).toBe(true);
  expect(canSearch("https://example.com/s/%s")).toBe(true);
});

it("the owner's device asks Google Books without a key while it's on the list; sold copies need one", () => {
  const listed = { entries: [HARDCOVER_SEARCH, "https://books.google.com/books?q=%s"], picked: "", googleKey: "" };
  expect(uses("google", listed)).toBe(false);
  expect(uses("google", { ...listed, owner: true })).toBe(true);
  expect(uses("google", { ...listed, entries: [HARDCOVER_SEARCH], owner: true })).toBe(false);
});
