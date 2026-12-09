import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BookPreview } from "../api/types";
import { isBackupShortcut, ownsBackupKey, replaceBackupSlot, useBackupHome } from "./backupBook";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("requires exactly Ctrl+Alt+Shift+Space and excludes AltGr", () => {
  const exact = { key: " ", code: "Space", ctrlKey: true, altKey: true, shiftKey: true };
  expect(isBackupShortcut(new KeyboardEvent("keydown", exact))).toBe(true);
  for (const wrong of [{ ctrlKey: false }, { altKey: false }, { shiftKey: false }, { metaKey: true }, { code: "Enter" }]) {
    expect(isBackupShortcut(new KeyboardEvent("keydown", { ...exact, ...wrong }))).toBe(false);
  }
  const altGr = new KeyboardEvent("keydown", { ...exact, modifierAltGraph: true });
  expect(isBackupShortcut(altGr)).toBe(false);
});

test("window key handling belongs to the pane with focus; an ebook iframe calls only its own Reader", () => {
  const { container } = render(<>
    <div className="reader"><button>Left</button></div>
    <div className="reader"><button>Right</button><iframe title="Book page" /></div>
    <button>Outside the reader</button>
  </>);
  const [left, right] = [...container.querySelectorAll<HTMLElement>(".reader")];
  const button = screen.getByRole("button", { name: "Right" });
  button.focus();
  expect(ownsBackupKey(left, button, false)).toBe(false);
  expect(ownsBackupKey(right, button, false)).toBe(true);
  expect(ownsBackupKey(left, document.body, false)).toBe(false);
  expect(ownsBackupKey(right, document.body, false)).toBe(true);
  screen.getByRole("button", { name: "Outside the reader" }).focus();
  expect(ownsBackupKey(right, document.body, false)).toBe(false);
  const frame = screen.getByTitle<HTMLIFrameElement>("Book page");
  expect(ownsBackupKey(right, frame.contentDocument!.body, true)).toBe(true);
  expect(ownsBackupKey(left, frame.contentDocument!.body, false)).toBe(false);
});

function HomeTrigger({ home, backup }: { home: () => void; backup: () => void }) {
  const events = useBackupHome(home, backup);
  return <button {...events}>Home</button>;
}

test("touch-hold triggers Backup Book once without also going Home; ordinary tap goes Home", () => {
  vi.useFakeTimers();
  const home = vi.fn();
  const backup = vi.fn();
  render(<HomeTrigger home={home} backup={backup} />);
  const button = screen.getByRole("button", { name: "Home" });
  const pointer = (event: string) => {
    const point = new MouseEvent(event, { bubbles: true, clientX: 4, clientY: 4 });
    Object.defineProperties(point, { pointerId: { value: 1 }, isPrimary: { value: true }, pointerType: { value: "touch" } });
    fireEvent(button, point);
  };
  pointer("pointerdown");
  act(() => vi.advanceTimersByTime(100));
  pointer("pointerup");
  fireEvent.click(button, { detail: 1 });
  expect(home).toHaveBeenCalledTimes(1);
  expect(backup).not.toHaveBeenCalled();

  pointer("pointerdown");
  pointer("pointercancel");
  act(() => vi.advanceTimersByTime(600));
  expect(backup).not.toHaveBeenCalled();

  pointer("pointerdown");
  act(() => vi.advanceTimersByTime(600));
  pointer("pointerup");
  fireEvent.click(button, { detail: 1 });
  expect(backup).toHaveBeenCalledTimes(1);
  expect(home).toHaveBeenCalledTimes(1);
});

test("only the original slot is replaced, with no inserted slot or duplicate", () => {
  const card = (id: string) => ({ id, title: id } as BookPreview);
  const books = [card("first"), card("original"), card("third")];
  const swap = { original: { bookId: "original" }, backup: card("safe") };
  const ids = (rows: BookPreview[]) => rows.map((row) => row.id);
  expect(ids(replaceBackupSlot(books, swap))).toEqual(["first", "safe", "third"]);
  expect(ids(replaceBackupSlot(books, null))).toEqual(["first", "original", "third"]);
  expect(ids(replaceBackupSlot([books[0], books[2]], swap))).toEqual(["first", "third"]);
  expect(ids(replaceBackupSlot([...books, swap.backup], swap))).toEqual(["first", "safe", "third"]);
});
