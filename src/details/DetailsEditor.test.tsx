import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { BookPreview, DetailField } from "../api/types";
import { ToastProvider } from "../components/Toast";
import { DetailsEditor } from "./DetailsEditor";

const { editDetails } = vi.hoisted(() => ({ editDetails: vi.fn(async () => {}) }));
const publisherOf: Record<string, string> = { "sha256:1": "Ace", "sha256:2": "Ace", "sha256:3": "Tor" };
vi.mock("../api", () => ({
  isApp: false,
  api: {
    bookDetails: async (id: string) => ({
      fields: [{ field: "publisher", own: publisherOf[id], fetched: null, fetchedFrom: null, edited: null } satisfies DetailField],
    }),
    editDetails,
    detailSuggestions: async () => [],
    allTags: async () => [],
    setBookTags: async () => {},
  },
}));

const book = (n: number) => ({ id: `sha256:${n}`, title: `Book ${n}`, authors: [], tags: [], format: "epub" }) as unknown as BookPreview;

it("counts only the books whose details really change (embre, 1 December)", async () => {
  const onClose = vi.fn();
  const { container } = render(<ToastProvider><DetailsEditor books={[book(1), book(2), book(3)]} onClose={onClose} /></ToastProvider>);
  await screen.findByText("Publisher");
  const publisher = container.querySelector<HTMLInputElement>("#detail-publisher")!;
  fireEvent.change(publisher, { target: { value: "Ace" } });
  const save = await screen.findByRole("button", { name: "Change 1 book" });
  fireEvent.click(save);
  await waitFor(() => expect(onClose).toHaveBeenCalledWith(true));
  expect(editDetails).toHaveBeenCalledTimes(1);
  expect(editDetails).toHaveBeenCalledWith(["sha256:3"], [{ field: "publisher", value: "Ace" }]);
  expect(await screen.findByText("Changed 1 book.")).toBeInTheDocument();
});
