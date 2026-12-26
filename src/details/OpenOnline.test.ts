import { describe, expect, it } from "vitest";
import { bookAddress, isAmazon, providerAddress } from "../lib/providers";
import { onlineAddresses, sourceName } from "./OpenOnline";

describe("Open online", () => {
  it("knows Amazon's stores, and searches their books when typed as just the site", () => {
    expect(isAmazon("https://www.amazon.co.uk/")).toBe(true);
    expect(isAmazon("https://amazon.de/s?k=%s")).toBe(true);
    expect(isAmazon("https://amazon.example.org/")).toBe(false);
    expect(isAmazon("https://www.amazonia.com/")).toBe(false);
    expect(providerAddress("amazon.co.uk")).toBe("https://www.amazon.co.uk/s?k=%s&i=stripbooks");
    expect(sourceName("https://www.amazon.com/s?k=%s&i=stripbooks")).toBe("Amazon");
    expect(sourceName("https://hardcover.app/search?q=%s")).toBe("Hardcover");
  });

  it("opens Amazon on the book's own page when it has an ASIN, else searches", () => {
    expect(bookAddress("https://www.amazon.co.uk/s?k=%s&i=stripbooks", { words: "Bond to Ascend Kaz Velveto", asin: "b0abc12345" })).toBe("https://www.amazon.co.uk/dp/B0ABC12345");
    expect(bookAddress("https://www.amazon.com/s?k=%s&i=stripbooks", { words: "Bond to Ascend", asin: null })).toBe("https://www.amazon.com/s?k=Bond%20to%20Ascend&i=stripbooks");
    expect(bookAddress("https://hardcover.app/search?q=%s", { words: "Bond to Ascend", asin: "B0ABC12345" })).toBe("https://hardcover.app/search?q=Bond%20to%20Ascend");
    // A bare site opens as it is.
    expect(bookAddress("https://www.example-books.org", { words: "x" })).toBe("https://www.example-books.org");
  });

  it("opens one page per ticked source, in the list's order", () => {
    const entries = ["https://hardcover.app/search?q=%s", "https://openlibrary.org/search?q=%s", "https://www.amazon.com/s?k=%s&i=stripbooks"];
    const urls = onlineAddresses(entries, new Set([entries[2], entries[0]]), { title: "Zeroed", authors: ["A. Writer"] });
    expect(urls).toEqual(["https://hardcover.app/search?q=Zeroed%20A.%20Writer", "https://www.amazon.com/s?k=Zeroed%20A.%20Writer&i=stripbooks"]);
  });
});

describe("a watched book's date typed by hand", () => {
  it("takes only real dates", async () => {
    const { realCalendarDate } = await import("./OpenOnline");
    expect(["2027", "2027-03", "2028-02-29", "2027-12-31"].every(realCalendarDate)).toBe(true);
    expect(["2026-02-31", "2027-99-99", "2027-00", "2027-3-4", "soon"].some(realCalendarDate)).toBe(false);
  });
});
