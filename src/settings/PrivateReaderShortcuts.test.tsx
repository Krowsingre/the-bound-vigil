import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { PrivateReaderShortcuts } from "./PrivateReaderShortcuts";

const calls = vi.hoisted(() => ({
  backupBook: vi.fn(),
  readerBook: vi.fn(),
  setBackupBook: vi.fn(),
  getLibrary: vi.fn(),
  downloadBook: vi.fn(),
}));
vi.mock("../api", () => ({ api: calls }));

test("the selected title is hidden until revealed and a cloud replacement is downloaded before designation", async () => {
  calls.backupBook.mockResolvedValue("old");
  calls.readerBook.mockResolvedValue({ book: { title: "Private original" } });
  calls.getLibrary.mockResolvedValue({
    books: [{ id: "new", title: "Cloud replacement", authors: [], availability: "cloud" }],
    total: 1,
  });
  let finished!: () => void;
  calls.downloadBook.mockReturnValue(new Promise<void>((resolve) => { finished = resolve; }));
  calls.setBackupBook.mockResolvedValue(undefined);
  render(<PrivateReaderShortcuts />);
  expect(screen.queryByText("Private original")).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Open Private shortcuts" }));
  expect(calls.backupBook).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reveal" }));
  expect(await screen.findByText("Private original")).toBeVisible();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Cloud" } });
  fireEvent.click(screen.getByRole("button", { name: "Find" }));
  fireEvent.click(await screen.findByRole("button", { name: "Cloud replacement" }));
  expect(calls.downloadBook).toHaveBeenCalledWith("new");
  expect(calls.setBackupBook).not.toHaveBeenCalled();
  finished();
  await waitFor(() => expect(calls.setBackupBook).toHaveBeenCalledWith("new"));
  expect(await screen.findByText("Cloud replacement")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Hide" }));
  expect(screen.queryByText("Cloud replacement")).not.toBeInTheDocument();
});
