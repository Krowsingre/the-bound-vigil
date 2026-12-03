import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { DetailField } from "../api/types";
import { ToastProvider } from "../components/Toast";
import { EditableDetail } from "./InlineEdit";

const { editDetails } = vi.hoisted(() => ({ editDetails: vi.fn(async () => {}) }));
vi.mock("../api", () => ({
  isApp: false,
  api: { editDetails, detailSuggestions: async () => [], allTags: async () => [], setBookTags: async () => {} },
}));

const title = (edited: string | null): DetailField[] => [{ field: "title", own: "Dracula", fetched: null, fetchedFrom: null, edited }];

it("View info edits a detail in place: Enter keeps it, Escape leaves it (embre, 3 December)", async () => {
  const onSaved = vi.fn();
  render(<ToastProvider><EditableDetail bookId="b" fields={title(null)} field="title" label="Title" onSaved={onSaved}>Dracula</EditableDetail></ToastProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Dracula" }));
  const box = screen.getByRole("textbox", { name: "Title" });
  fireEvent.change(box, { target: { value: "Nope" } });
  fireEvent.keyDown(box, { key: "Escape" });
  expect(editDetails).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Dracula" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Title" }), { target: { value: "Dracula's Guest" } });
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Title" }), { key: "Enter" });
  await waitFor(() => expect(onSaved).toHaveBeenCalled());
  expect(editDetails).toHaveBeenCalledWith(["b"], [{ field: "title", value: "Dracula's Guest" }]);
});

it("Undo my edit takes the edit away", async () => {
  editDetails.mockClear();
  render(<ToastProvider><EditableDetail bookId="b" fields={title("Mine")} field="title" label="Title" onSaved={() => {}}>Mine</EditableDetail></ToastProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Undo my edit" }));
  await waitFor(() => expect(editDetails).toHaveBeenCalledWith(["b"], [{ field: "title", value: null }]));
  expect(screen.queryByRole("textbox")).toBeNull();
});
