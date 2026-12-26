import { describe, expect, it } from "vitest";
import { coverUrl, foundFromPage, pageReadOf } from "./pageDetails";

const page = "https://www.inkwell-ember.example/books/the-lantern-cartographer";

describe("Extract metadata", () => {
  it("reads schema.org book data, series and editions included", () => {
    const ld = JSON.stringify({
      "@context": "https://schema.org",
      "@graph": [
        { "@type": "WebSite", name: "Inkwell & Ember" },
        {
          "@type": "Book",
          name: "The Lantern Cartographer",
          alternativeHeadline: "A Saltglass Charts Novel",
          author: [{ "@type": "Person", name: "Mira Halloway" }],
          isPartOf: { "@type": "BookSeries", name: "The Saltglass Charts" },
          position: 2,
          description: "<p>Two years after the fleet went down&nbsp;&amp; more.</p>",
          genre: ["Fantasy", "Adventure"],
          image: "/covers/lantern.jpg",
          workExample: [{ "@type": "Book", isbn: "978-1-234-56789-7", datePublished: "2025-09-16", publisher: { name: "Brindle Hall Press" } }],
        },
      ],
    });
    const found = foundFromPage({ ld: [ld], meta: {}, title: "x", url: page })!;
    expect(found.source).toBe("page");
    expect(found.site).toBe("inkwell-ember.example");
    expect(found.title).toBe("The Lantern Cartographer");
    expect(found.subtitle).toBe("A Saltglass Charts Novel");
    expect(found.authors).toEqual(["Mira Halloway"]);
    expect(found.series).toBe("The Saltglass Charts");
    expect(found.seriesIndex).toBe("2");
    expect(found.synopsis).toBe("Two years after the fleet went down & more.");
    expect(found.genres).toEqual(["Fantasy", "Adventure"]);
    expect(found.isbn).toBe("9781234567897");
    expect(found.published).toBe("2025-09-16");
    expect(found.publisher).toBe("Brindle Hall Press");
    expect(found.coverUrl).toBe("https://www.inkwell-ember.example/covers/lantern.jpg");
  });

  it("reads narrators listed on an audiobook edition", () => {
    const ld = JSON.stringify({ "@type": "Book", name: "Salt Roads", workExample: [{ "@type": "Audiobook", readBy: [{ name: "Reader One" }, { name: "Reader Two" }] }] });
    expect(foundFromPage({ ld: [ld], meta: {}, title: "", url: page })!.narrators).toEqual(["Reader One", "Reader Two"]);
  });

  it("falls back on OpenGraph book tags", () => {
    const found = foundFromPage({ ld: [], meta: { "og:type": "book", "og:title": "Salt Roads", "book:author": "Ines Calder", "book:isbn": "9780000000002", "og:image": "https://img.inkwell-ember.example/s.jpg" }, title: "", url: page })!;
    expect(found.title).toBe("Salt Roads");
    expect(found.authors).toEqual(["Ines Calder"]);
    expect(found.isbn).toBe("9780000000002");
    expect(found.coverUrl).toBe("https://img.inkwell-ember.example/s.jpg");
  });

  it("gives nothing for a page that isn't about a book", () => {
    expect(foundFromPage({ ld: ['{"@type":"WebSite","name":"Shop"}', "{broken"], meta: { "og:type": "website", "og:title": "Shop" }, title: "Shop", url: page })).toBeNull();
  });

  it("takes covers only from the page's own site, over https", () => {
    expect(coverUrl("https://elsewhere.example/a.jpg", page)).toBeNull();
    expect(coverUrl("http://www.inkwell-ember.example/a.jpg", page)).toBeNull();
    expect(coverUrl("https://inkwell-ember.example.evil.test/a.jpg", page)).toBeNull();
    expect(coverUrl("//cdn.inkwell-ember.example/a.jpg", page)).toBe("https://cdn.inkwell-ember.example/a.jpg");
  });

  it("checks what the page sent back", () => {
    expect(pageReadOf('{"ld":["{}"],"meta":{"a":"b","n":1},"title":"T","url":"https://x.example/"}')).toEqual({ ld: ["{}"], meta: { a: "b" }, title: "T", url: "https://x.example/" });
    expect(pageReadOf({ url: "file:///etc/passwd" })).toBeNull();
    expect(pageReadOf(null)).toBeNull();
  });
});
