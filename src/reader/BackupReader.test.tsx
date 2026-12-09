import { useState } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { api } from "../api";
import { ToastProvider } from "../components/Toast";
import { Reader } from "./Reader";

const backup = vi.hoisted(() => vi.fn<() => Promise<string | null>>());
vi.mock("../api", async (original) => {
  const module = await original<typeof import("../api")>();
  return { ...module, api: { ...module.api, backupBook: backup } };
});
vi.mock("../audio/player", async (original) => ({
  ...await original<typeof import("../audio/player")>(),
  usePlayer: () => ({ book: null }),
}));

test("the Reader chord replaces the current book once, never toggles back, and leaves the other pane alone", async () => {
  const library = await api.getLibrary({ kind: "books", shelf: "all", sort: "title", search: null, formats: ["epub"], location: null, page: 0, pageSize: 5 });
  const [original, safe] = library.books;
  backup.mockResolvedValue(safe.id);
  const switcher = vi.fn();
  const onClose = vi.fn();
  const noop = () => {};
  const shell = { sync: null, profile: null, onImportBooks: noop, onImportFolder: noop, onOpenSyncSettings: noop, onOpenProfile: noop };
  function Panes() {
    const [open, setOpen] = useState<string>(original.id);
    return <>
      <Reader key={open} bookId={open} shell={shell} onClose={onClose} offlineBackup={open === safe.id}
        onSwitchToBackup={(from, to) => { switcher("left", from, to); setOpen(to); }} />
      <Reader bookId={original.id} shell={shell} onClose={onClose} onSwitchToBackup={() => switcher("right")} />
    </>;
  }
  render(<ToastProvider><Panes /></ToastProvider>);
  await waitFor(() => expect(screen.getAllByText(original.title).length).toBeGreaterThan(0));
  const [left] = screen.getAllByRole("button", { name: "Back to Sanctum" });
  const key = { key: " ", code: "Space", ctrlKey: true, altKey: true, shiftKey: true };
  left.focus();
  fireEvent.keyDown(left, { ...key, shiftKey: false });
  fireEvent.keyDown(left, { ...key, repeat: true });
  expect(backup).not.toHaveBeenCalled();
  fireEvent.keyDown(left, key);
  await waitFor(() => expect(switcher).toHaveBeenCalledWith("left", original.id, safe.id));
  await waitFor(() => expect(screen.getAllByText(safe.title).length).toBeGreaterThan(0));
  const [nowLeft] = screen.getAllByRole("button", { name: "Back to Sanctum" });
  nowLeft.focus();
  fireEvent.keyDown(nowLeft, key);
  await waitFor(() => expect(backup).toHaveBeenCalledTimes(2));
  expect(switcher).toHaveBeenCalledTimes(1);
  expect(onClose).not.toHaveBeenCalled();
});
