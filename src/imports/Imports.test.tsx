import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BookPreview, ImportResult, ImportsView } from "../api/types";
import { ToastProvider } from "../components/Toast";
import { BookDialogsHost } from "../library/BookDialogs";
import { Imports } from "./Imports";

const { getLibrary, deleteBook } = vi.hoisted(() => ({ getLibrary: vi.fn(), deleteBook: vi.fn() }));
vi.mock("../api", () => ({ isWeb: false, api: { getLibrary, deleteBook } }));
vi.mock("./LocalSendRows", () => ({ LocalSendRows: () => null }));
vi.mock("./ServerRows", () => ({ ServerRows: () => null }));

const fresh = { id: "sha256:a", title: "New title", series: null } as BookPreview;
const existing = { id: "sha256:b", title: "Existing title", series: null } as BookPreview;
const item = (id: number, result: ImportResult) => ({ id, result, path: result.path, name: "original.epub", bytes: 15, bytesRead: 15, stage: "done" as const });
const view: ImportsView = {
  total: 3, done: 3, added: 1, already: 1, skippedDeleted: 0, skippedBlocked: 0, returned: 0,
  unsupported: 0, failed: 1, onlyAdded: null, onlyFailure: null, waitingCount: 0, current: [],
  waiting: [], finished: [
    item(1, { outcome: "imported", bookId: fresh.id, title: fresh.title, path: "/source/keep.epub" }),
    item(2, { outcome: "alreadyInLibrary", bookId: existing.id, title: existing.title, path: "/source/keep-too.epub" }),
    item(3, { outcome: "failed", path: "/source/broken.epub", reason: "Broken file" }),
  ], currentRead: 0, currentBytes: 0, pdfCovers: 0,
};

test("only a successful new import offers Delete before Read; confirmation bins only its library ID", async () => {
  getLibrary.mockResolvedValue({ books: [fresh, existing] });
  deleteBook.mockResolvedValue(undefined);
  const onOpenBook = vi.fn();
  const onChanged = vi.fn();
  const noop = () => {};
  render(<ToastProvider><BookDialogsHost onChanged={onChanged} /><Imports embedded view={view}
    onCancel={noop} onClear={noop} onImportBooks={noop} onImportFolder={noop} onOpenBook={onOpenBook} /></ToastProvider>);

  const deleteButton = await screen.findByRole("button", { name: "Delete", exact: true });
  expect(deleteButton.nextElementSibling).toHaveTextContent("Read");
  const freshRow = within(deleteButton.closest("li")!);
  fireEvent.click(freshRow.getByRole("button", { name: "Read" }));
  expect(onOpenBook).toHaveBeenCalledWith(fresh.id);
  expect(screen.getAllByRole("button", { name: "Read" })).toHaveLength(2);

  fireEvent.click(deleteButton);
  expect(deleteBook).not.toHaveBeenCalled();
  let dialog = within(await screen.findByRole("dialog"));
  expect(dialog.getByText(/Book files you imported from a folder of your own stay where they are/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(deleteBook).not.toHaveBeenCalled();

  fireEvent.click(deleteButton);
  dialog = within(await screen.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "Delete", exact: true }));
  await waitFor(() => expect(freshRow.queryByRole("button", { name: "Read" })).toBeNull());
  expect(deleteBook).toHaveBeenCalledExactlyOnceWith(fresh.id);
  expect(onChanged).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Read" })).toBeTruthy();
});
