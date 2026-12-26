import { act, renderHook, waitFor } from "@testing-library/react";
import type { LibraryPage, LibraryQuery } from "../api/types";
import { initialView, type LibraryView } from "./libraryView";
import { useKindTotals } from "./kindTotals";

const getLibrary = vi.fn<(q: LibraryQuery) => Promise<LibraryPage>>();
vi.mock("../api", () => ({ api: { getLibrary: (q: LibraryQuery) => getLibrary(q) } }));

// A library of 12,000 books (500 downloaded) and 900 documents (40 downloaded).
const page = (total: number) => ({ books: [], total, page: 0, pageSize: 1 }) as unknown as LibraryPage;
beforeEach(() => {
  localStorage.clear();
  getLibrary.mockReset();
  getLibrary.mockImplementation(async (q) => {
    const here = q.location === "on_device";
    if (q.kind === "documents") return page(here ? 40 : 900);
    return page(q.search ? 3 : here ? 500 : 12000);
  });
});

const view = (change: Partial<LibraryView> = {}): LibraryView => ({ ...initialView("books"), ...change });

describe("Archive switch counts", () => {
  it("count the whole library with no filters on", async () => {
    const { result } = renderHook(() => useKindTotals(view(), view(), "", false, 0));
    await waitFor(() => expect(result.current).toEqual({ books: 12000, documents: 900 }));
  });

  it("count only what each side's filters leave, books not series stacks", async () => {
    const { result } = renderHook(() => useKindTotals(view({ location: "on_device", seriesGrouping: "mixed" }), view({ location: "on_device" }), "", false, 0));
    await waitFor(() => expect(result.current).toEqual({ books: 500, documents: 40 }));
    for (const [q] of getLibrary.mock.calls) {
      expect(q.groupSeries).toBe(false);
      expect(q.pageSize).toBe(1);
    }
  });

  it("follow the search once typing stops", async () => {
    vi.useFakeTimers();
    try {
      const { result, rerender } = renderHook(({ search }) => useKindTotals(view(), view(), search, false, 0), { initialProps: { search: "" } });
      await act(async () => { await vi.runAllTimersAsync(); });
      expect(result.current?.books).toBe(12000);
      const before = getLibrary.mock.calls.length;
      rerender({ search: "s" });
      rerender({ search: "sa" });
      rerender({ search: "san" });
      await act(async () => { await vi.advanceTimersByTimeAsync(100); });
      expect(getLibrary.mock.calls.length).toBe(before);
      await act(async () => { await vi.runAllTimersAsync(); });
      expect(result.current?.books).toBe(3);
      expect(getLibrary.mock.calls.length).toBe(before + 2);
    } finally {
      vi.useRealTimers();
    }
  });
});
