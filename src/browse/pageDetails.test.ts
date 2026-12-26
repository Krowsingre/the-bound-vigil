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

  it("takes pictures from any website over https, never a plain address", () => {
    expect(coverUrl("https://cdn.elsewhere.example/a.jpg", page)).toBe("https://cdn.elsewhere.example/a.jpg");
    expect(coverUrl("http://www.inkwell-ember.example/a.jpg", page)).toBeNull();
    expect(coverUrl("https://192.168.1.4/a.jpg", page)).toBeNull();
    expect(coverUrl("https://[::1]/a.jpg", page)).toBeNull();
    expect(coverUrl("https://nas.local/a.jpg", page)).toBeNull();
    expect(coverUrl("//cdn.inkwell-ember.example/a.jpg", page)).toBe("https://cdn.inkwell-ember.example/a.jpg");
  });

  it("lists every picture the page names, the book's own first", () => {
    const ld = JSON.stringify({ "@type": "Book", name: "Salt Roads", image: ["/a.jpg", { url: "https://cdn.elsewhere.example/b.jpg" }] });
    const found = foundFromPage({ ld: [ld], meta: { "og:image": "https://www.inkwell-ember.example/banner.png", "twitter:image": "/a.jpg" }, title: "", url: page })!;
    expect(found.covers).toEqual(["https://www.inkwell-ember.example/a.jpg", "https://cdn.elsewhere.example/b.jpg", "https://www.inkwell-ember.example/banner.png"]);
    expect(found.coverUrl).toBe("https://www.inkwell-ember.example/a.jpg");
  });

  it("checks what the page sent back", () => {
    expect(pageReadOf('{"ld":["{}"],"meta":{"a":"b","n":1},"title":"T","url":"https://x.example/"}')).toEqual({ ld: ["{}"], meta: { a: "b" }, title: "T", url: "https://x.example/" });
    expect(pageReadOf({ url: "file:///etc/passwd" })).toBeNull();
    expect(pageReadOf(null)).toBeNull();
  });
});

describe("Extract metadata on Amazon", () => {
  const url = "https://www.amazon.com/Bond-Ascend-Kaz-Velveto-ebook/dp/B0ABC12345";
  const amazon = {
    title: "Bond to Ascend: A Progression Fantasy",
    subtitle: "Kindle Edition",
    people: [
      { name: "Kaz Velveto", role: "(Author)" },
      { name: "Jane Reader", role: "(Narrator)" },
    ],
    series: "Book 2 of 4: The Ascension Cycle",
    description: "A <b>bond</b> forged in fire.",
    pictures: ["https://m.media-amazon.com/images/I/81abc.jpg", "http://plain.example/x.jpg"],
    facts: {
      ASIN: "B0ABC12345",
      Publisher: "Velveto Press; 1st edition (August 3, 2026)",
      "Publication date": "August 3, 2026",
      Language: "English",
    },
  };

  it("reads the page's title, byline, details and series", () => {
    const read = pageReadOf(JSON.stringify({ ld: [], meta: {}, title: "Amazon.com", url, amazon }));
    const found = read && foundFromPage(read);
    expect(found).toMatchObject({
      title: "Bond to Ascend: A Progression Fantasy",
      authors: ["Kaz Velveto"],
      narrators: ["Jane Reader"],
      series: "The Ascension Cycle",
      seriesIndex: "2",
      publisher: "Velveto Press",
      published: "2026-08-03",
      language: "English",
      asin: "B0ABC12345",
      synopsis: "A bond forged in fire.",
      site: "amazon.com",
      coverUrl: "https://m.media-amazon.com/images/I/81abc.jpg",
    });
    expect(found?.covers).toEqual(["https://m.media-amazon.com/images/I/81abc.jpg"]);
  });

  it("takes the date from the cards, or the publisher line on older pages", () => {
    const cards = { ...amazon, facts: { "rpi:book_details-publication_date": "December 3, 2025", "rpi-label:book_details-series": "Book 1 of 3", "rpi:book_details-series": "Meridian" }, series: "" };
    const fromCards = foundFromPage({ ld: [], meta: {}, title: "", url, amazon: cards });
    expect(fromCards).toMatchObject({ published: "2025-12-03", series: "Meridian", seriesIndex: "1" });
    const older = { ...amazon, facts: { Publisher: "Tor Books (3 Dec. 2025)" } };
    expect(foundFromPage({ ld: [], meta: {}, title: "", url, amazon: older })).toMatchObject({ published: "2025-12-03", publisher: "Tor Books" });
  });
});
