import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { BookPreview, ImportResult, ImportsView } from "../api/types";
import { ToastProvider } from "../components/Toast";
import { BookDialogsHost } from "../library/BookDialogs";
import { Imports } from "./Imports";

const { getLibrary, deleteBook, bookFiles, allowBlockedOnce, importAgain } = vi.hoisted(() => ({
  getLibrary: vi.fn(), deleteBook: vi.fn(), bookFiles: vi.fn(), allowBlockedOnce: vi.fn(), importAgain: vi.fn(),
}));
vi.mock("../api", () => ({ isWeb: false, api: { getLibrary, deleteBook, bookFiles, allowBlockedOnce, importAgain, coverUrl: (p: string) => p } }));
vi.mock("./LocalSendRows", () => ({ LocalSendRows: () => null }));
vi.mock("./ServerRows", () => ({ ServerRows: () => null }));

const fresh: BookPreview = {
  id: "sha256:a", title: "New title", authors: [], coverPath: null, format: "epub", synopsis: null,
  series: null, seriesIndex: null, addedAt: "2026-12-08T00:00:00Z", lastOpenedAt: null, status: "unread",
  totalProgression: null, resumeLocator: null, availability: "local", remotePositions: [], favorite: false,
  wantToRead: false, rating: null, finishedAt: null, tags: [], genres: [], inCloud: false,
};
const existing: BookPreview = { ...fresh, id: "sha256:b", title: "Existing title" };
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
  bookFiles.mockResolvedValue([{ id: fresh.id }]);
  const onOpenBook = vi.fn();
  const onChanged = vi.fn();
  const noop = () => {};
  render(<ToastProvider><BookDialogsHost onChanged={onChanged} /><Imports embedded view={view}
    onCancel={noop} onClear={noop} onImportBooks={noop} onImportFolder={noop} onOpenBook={onOpenBook} /></ToastProvider>);

  const deleteButton = await screen.findByRole("button", { name: /^Delete$/ });
  expect(deleteButton.nextElementSibling).toHaveTextContent("Read");
  const freshRow = within(deleteButton.closest("li")!);
  fireEvent.click(freshRow.getByRole("button", { name: "Read" }));
  expect(onOpenBook).toHaveBeenCalledWith(fresh.id);
  expect(screen.getAllByRole("button", { name: "Read" })).toHaveLength(2);

  fireEvent.click(deleteButton);
  expect(deleteBook).not.toHaveBeenCalled();
  let dialog = within(await screen.findByRole("alertdialog"));
  expect(dialog.getByText(/Book files you imported from a folder of your own stay where they are/)).toBeTruthy();
  fireEvent.click(dialog.getByRole("button", { name: "Cancel" }));
  expect(deleteBook).not.toHaveBeenCalled();

  fireEvent.click(deleteButton);
  dialog = within(await screen.findByRole("alertdialog"));
  fireEvent.click(dialog.getByRole("button", { name: /^Delete$/ }));
  await waitFor(() => expect(freshRow.queryByRole("button", { name: "Read" })).toBeNull());
  expect(deleteBook).toHaveBeenCalledExactlyOnceWith(fresh.id, true);
  expect(onChanged).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Read" })).toBeTruthy();
});

test("does not offer to bin linked files from a single import row", async () => {
  getLibrary.mockResolvedValue({ books: [fresh, existing] });
  deleteBook.mockClear();
  bookFiles.mockResolvedValue([{ id: fresh.id }, { id: "sha256:c" }]);
  const noop = () => {};
  render(<ToastProvider><BookDialogsHost onChanged={noop} /><Imports view={view}
    onCancel={noop} onClear={noop} onImportBooks={noop} onImportFolder={noop} onOpenBook={noop} /></ToastProvider>);
  fireEvent.click(await screen.findByRole("button", { name: "Delete" }));
  expect(await screen.findByText(/Review the book's linked files/)).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(deleteBook).not.toHaveBeenCalled();
});

test("another copy of a book you have shows your copy's cover, Add anyway and Read yours", async () => {
  const yours = { ...existing, title: "Dracula", format: "mobi", coverPath: "/covers/dracula.jpg", availability: "cloud" as const };
  getLibrary.mockResolvedValue({ books: [yours] });
  allowBlockedOnce.mockResolvedValue(undefined);
  importAgain.mockResolvedValue(true);
  const onOpenBook = vi.fn();
  const noop = () => {};
  const skipped: ImportsView = {
    ...view, total: 1, done: 1, added: 0, already: 0, failed: 0, skippedInArchive: 1,
    finished: [item(7, {
      outcome: "skippedInArchive", path: "/source/dracula.epub", bookId: "sha256:new", title: "Dracula", format: "epub",
      archiveId: yours.id, archiveTitle: "Dracula", how: "Same title and author",
    })],
  };
  render(<ToastProvider><Imports embedded view={skipped}
    onCancel={noop} onClear={noop} onImportBooks={noop} onImportFolder={noop} onOpenBook={onOpenBook} /></ToastProvider>);

  expect(screen.getByText(/1 already in your Archive as another copy, skipped/)).toBeTruthy();
  const li = (await screen.findByText(/Already in your Archive as Dracula \(MOBI\)/)).closest("li")!;
  const row = within(li);
  expect(row.getByText(/same title and author · this one is EPUB/)).toBeTruthy();
  // The cover of the book you have, looked up in the library (cloud-only too).
  await waitFor(() => expect(li.querySelector(".import-match-cover img")?.getAttribute("src")).toBe("/covers/dracula.jpg"));
  expect(getLibrary).toHaveBeenCalledWith(expect.objectContaining({ ids: [yours.id] }));

  fireEvent.click(row.getByRole("button", { name: "Read yours" }));
  expect(onOpenBook).toHaveBeenCalledWith(yours.id);
  fireEvent.click(row.getByRole("button", { name: "Add anyway" }));
  await waitFor(() => expect(importAgain).toHaveBeenCalledWith(7));
  expect(allowBlockedOnce).toHaveBeenCalledWith("sha256:new");
});
