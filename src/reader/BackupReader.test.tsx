import { useState } from "react";
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { api } from "../api";
import { ToastProvider } from "../components/Toast";
import { Reader } from "./Reader";

const { backup, heldSave, heldBackupFile } = vi.hoisted(() => ({
  backup: vi.fn<() => Promise<string | null>>(),
  heldSave: vi.fn<() => Promise<boolean> | undefined>(),
  heldBackupFile: vi.fn<() => Promise<void> | undefined>(),
}));
vi.mock("./positionSaver", async (original) => {
  const actual = await original<typeof import("./positionSaver")>();
  return { ...actual, createPositionSaver: (...args: Parameters<typeof actual.createPositionSaver>) => {
    const saver = actual.createPositionSaver(...args);
    return { ...saver, flush: (strict?: boolean) => (strict ? heldSave() : undefined) ?? saver.flush(strict) };
  } };
});
// The production Reader shell is under test, not Foliate layout (which needs a browser).
vi.mock("./useReaderEngine", async (original) => {
  const actual = await original<typeof import("./useReaderEngine")>();
  return { ...actual, useReaderEngine: (args: Parameters<typeof actual.useReaderEngine>[0]) => ({
    ...actual.useReaderEngine({ ...args, file: null }), ready: !!args.file,
  }) };
});
vi.mock("../api", async (original) => {
  const module = await original<typeof import("../api")>();
  return { ...module, api: { ...module.api, backupBook: backup,
    readBookFile: async (id: string, offlineOnly?: boolean) => {
      if (offlineOnly) await heldBackupFile();
      return module.api.readBookFile(id, offlineOnly);
    },
  } };
});
vi.mock("../audio/player", async (original) => ({
  ...await original<typeof import("../audio/player")>(),
  usePlayer: () => ({ book: null }),
}));

test("the Reader chord returns to the original with the same chord and leaves the other pane alone", async () => {
  const library = await api.getLibrary({ kind: "books", shelf: "all", sort: "title", search: null, formats: ["epub"], location: null, page: 0, pageSize: 5 });
  const [original, safe] = library.books;
  let releaseFile!: () => void;
  heldBackupFile.mockReturnValueOnce(new Promise<void>((resolve) => { releaseFile = resolve; }));
  backup.mockResolvedValue(safe.id);
  const switcher = vi.fn();
  const onClose = vi.fn();
  const noop = () => {};
  const shell = { sync: null, profile: null, onImportBooks: noop, onImportFolder: noop, onOpenSyncSettings: noop, onOpenProfile: noop };
  function Panes() {
    const [open, setOpen] = useState<string>(original.id);
    return <>
      <Reader key={open} bookId={open} shell={shell} onClose={onClose} offlineBackup={open === safe.id}
        canReturnFromBackup={open === safe.id} returningFromBackup={open === original.id && switcher.mock.calls.length > 0}
        onSwitchToBackup={(from, to, fileId) => { switcher("left", from, to?.id ?? null, fileId); setOpen(to?.id ?? original.id); }} />
      <Reader bookId={original.id} shell={shell} onClose={onClose} onSwitchToBackup={() => switcher("right")} />
    </>;
  }
  render(<ToastProvider><Panes /></ToastProvider>);
  await waitFor(() => expect(screen.getAllByText(original.title).length).toBeGreaterThan(0));
  // The chord only works once the book has opened: the title shows sooner, and
  // under a loaded test run a chord pressed between the two was ignored.
  await waitFor(() => expect(document.querySelectorAll('.reader-host[aria-busy="true"]')).toHaveLength(0), { timeout: 5000 });
  const [left] = screen.getAllByRole("button", { name: "Back to Sanctum" });
  const key = { key: " ", code: "Space", ctrlKey: true, altKey: true, shiftKey: true };
  left.focus();
  fireEvent.keyDown(left, { ...key, shiftKey: false });
  fireEvent.keyDown(left, { ...key, repeat: true });
  expect(backup).not.toHaveBeenCalled();
  fireEvent.keyDown(left, key);
  // Two Readers mount here; under a loaded test run the switch can take over a second.
  await waitFor(() => expect(switcher).toHaveBeenCalledWith("left", original.id, safe.id, original.id), { timeout: 5000 });
  const safeTitle = await screen.findByText(safe.title);
  expect(safeTitle).not.toBeVisible();
  expect(safeTitle.closest(".reader")).toHaveAttribute("inert");
  await act(async () => releaseFile());
  await waitFor(() => expect(safeTitle).toBeVisible());
  await waitFor(() => expect(screen.getAllByRole("button", { name: "Back to Sanctum" })).toHaveLength(2));
  const [nowLeft] = screen.getAllByRole("button", { name: "Back to Sanctum" });
  nowLeft.focus();
  fireEvent.keyDown(nowLeft, key);
  await waitFor(() => expect(switcher).toHaveBeenCalledWith("left", safe.id, null, safe.id));
  expect(backup).toHaveBeenCalledTimes(1);
  expect(switcher).toHaveBeenCalledTimes(2);
  expect(onClose).not.toHaveBeenCalled();
  // The switch alone may wait up to 5 s under a loaded run, so the whole test
  // needs more than vitest's default 5 s (it timed out on CI for PRs 298 and 299).
}, 20_000);

test("a slow or failed save hides even the outgoing title, without covering the other pane", async () => {
  const { books: [original, safe] } = await api.getLibrary({ kind: "books", shelf: "all", sort: "title", search: null, formats: ["epub"], location: null, page: 0, pageSize: 5 });
  backup.mockResolvedValue(safe.id);
  let fail!: (error: Error) => void;
  heldSave.mockReturnValueOnce(new Promise<boolean>((_, reject) => { fail = reject; }));
  const switcher = vi.fn();
  const noop = () => {};
  const shell = { sync: null, profile: null, onImportBooks: noop, onImportFolder: noop, onOpenSyncSettings: noop, onOpenProfile: noop };
  const { container } = render(<ToastProvider>
    <Reader bookId={original.id} shell={shell} onClose={noop} onSwitchToBackup={switcher} />
    <Reader bookId={safe.id} shell={shell} onClose={noop} />
  </ToastProvider>);
  const [outgoing, other] = Array.from(container.querySelectorAll<HTMLElement>(".reader"));
  const oldTitle = await within(outgoing).findByText(original.title);
  const otherTitle = await within(other).findByText(safe.title);
  const oldPage = outgoing.querySelector<HTMLElement>(".reader-host")!;
  expect(oldPage).toBeVisible();
  const home = within(outgoing).getByRole("button", { name: "Back to Sanctum" });
  home.focus();
  fireEvent.keyDown(home, { key: " ", code: "Space", ctrlKey: true, altKey: true, shiftKey: true });
  await waitFor(() => expect(outgoing).toHaveClass("is-backup-masked"));
  expect(outgoing).toHaveAttribute("inert");
  expect(outgoing.querySelector(".reader-backup-veil")).not.toBeNull();
  expect(outgoing).toHaveAttribute("aria-hidden", "true");
  expect(oldTitle).not.toBeVisible();
  expect(oldPage).not.toBeVisible();
  expect(within(outgoing).queryByRole("button", { name: "Back to Sanctum" })).not.toBeInTheDocument();
  expect(other).not.toHaveAttribute("inert");
  expect(otherTitle).toBeVisible();
  expect(switcher).not.toHaveBeenCalled();
  await act(async () => fail(new Error("write failed")));
  expect(outgoing).not.toHaveAttribute("inert");
  expect(oldTitle).toBeVisible();
  expect(oldPage).toBeVisible();
  expect(switcher).not.toHaveBeenCalled();
});
