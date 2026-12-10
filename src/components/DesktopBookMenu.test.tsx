import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DesktopBookMenu } from "./DesktopBookMenu";

afterEach(cleanup);

it("switches tabs and inline choices without replacing the shared file controls", () => {
  const onClose = vi.fn();
  const onMark = vi.fn();
  const onDelete = vi.fn();
  render(<DesktopBookMenu
    title="More for Anna Karenina"
    book={[{ label: "Read" }, { label: "View info" }]}
    library={[{ label: "Mark as", submenu: [{ label: "Finished", onSelect: onMark }] }]}
    footer={[{ label: "Remove download" }, { label: "Delete…", onSelect: onDelete }]}
    onClose={onClose}
  />);

  const book = screen.getByRole("tab", { name: "Book" });
  const library = screen.getByRole("tab", { name: "Library" });
  const files = screen.getByRole("menu", { name: "File actions" });
  expect(within(files).getByRole("menuitem", { name: "Remove download" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Read" })).toBeTruthy();

  book.focus();
  fireEvent.keyDown(book, { key: "ArrowRight" });
  expect(library.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(library);
  expect(screen.queryByRole("menuitem", { name: "Read" })).toBeNull();

  const mark = screen.getByRole("menuitem", { name: "Mark as" });
  mark.focus();
  fireEvent.click(mark);
  const back = screen.getByRole("menuitem", { name: "Back" });
  expect(document.activeElement).toBe(back);
  expect(screen.getByRole("menu", { name: "File actions" })).toBe(files);

  fireEvent.keyDown(back, { key: "ArrowLeft" });
  const returned = screen.getByRole("menuitem", { name: "Mark as" });
  expect(document.activeElement).toBe(returned);
  expect(onClose).not.toHaveBeenCalled();

  fireEvent.click(returned);
  fireEvent.click(screen.getByRole("menuitem", { name: "Finished" }));
  expect(onMark).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledOnce();
  fireEvent.click(within(files).getByRole("menuitem", { name: "Delete…" }));
  expect(onDelete).toHaveBeenCalledOnce();
  expect(onClose).toHaveBeenCalledTimes(2);
});

it("puts a long hint on its own line under the label (Watch book, embre 10 December)", () => {
  render(<DesktopBookMenu
    title="More for Firewall"
    book={[{ label: "Read" }]}
    library={[{ label: "Watch", submenu: [
      { label: "Watch book", hint: "News when it's announced and when it's out" },
      { label: "Favourites", hint: "Take out" },
    ] }]}
    footer={[{ label: "Delete…" }]}
    onClose={() => {}}
  />);
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Watch" }));
  const watch = screen.getByRole("menuitem", { name: /Watch book/ });
  expect(watch.classList.contains("has-description")).toBe(true);
  expect(watch.querySelector(".menu-description")?.textContent).toBe("News when it's announced and when it's out");
  expect(watch.querySelector(".menu-hint")).toBeNull();
  expect(screen.getByRole("menuitem", { name: /Favourites/ }).querySelector(".menu-hint")?.textContent).toBe("Take out");
});
