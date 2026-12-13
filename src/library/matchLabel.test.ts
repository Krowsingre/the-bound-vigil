import { describe, expect, it } from "vitest";
import type { BookPreview, SeriesMatch } from "../api/types";
import { matchLabel } from "./SeriesPanel";

const book = { id: "b", title: "Book" } as unknown as BookPreview;
const m = (extra: Partial<SeriesMatch>): SeriesMatch => ({ book, position: 2, reason: "The same title and author", ...extra });

describe("For review labels (embre, 11 December)", () => {
  it("says what changes, what the book says now and what is suggested", () => {
    expect(matchLabel(m({ kind: "noSeries" }), "Cradle")).toBe("Series missing · Suggested: Cradle Book 2");
    expect(matchLabel(m({ kind: "noNumber" }), "Cradle")).toBe("Volume number missing · Suggested: Book 2");
    expect(matchLabel(m({ kind: "otherSeries", yours: ["Cradle Saga"] }), "Cradle")).toBe("Different series suggested · Yours: Cradle Saga · Suggested: Cradle Book 2");
    expect(matchLabel(m({ kind: "omnibus", end: 3, position: 1 }), "Cradle")).toBe("Possible omnibus");
  });
});
