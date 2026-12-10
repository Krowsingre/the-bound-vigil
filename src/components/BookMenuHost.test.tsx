import { fireEvent, render, screen, within } from "@testing-library/react";
import { ContextMenuHost, holdForMenu, type BookMenuContent } from "./ContextMenu";

const content = (): BookMenuContent => {
  const read = { label: "Read", onSelect: vi.fn() };
  const mark = { label: "Mark as", submenu: [{ label: "Finished", onSelect: vi.fn() }] };
  return {
    title: "Sample Book", book: [read], library: [mark], mobileBook: [read], mobileLibrary: [mark],
    file: [], footer: [{ label: "Remove download", disabled: true }, { label: "Delete…", danger: true }],
  };
};

function setup(phone: boolean) {
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: phone }));
  const other = vi.fn();
  render(<>
    <button {...holdForMenu("Sample Book", () => [], content)}>Cover</button>
    <button onClick={other}>Outside</button>
    <ContextMenuHost />
  </>);
  return { cover: screen.getByRole("button", { name: "Cover" }), other };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("right-click opens Book and Library, then Escape closes and returns focus", () => {
  const { cover } = setup(false);
  fireEvent.contextMenu(cover);
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  expect(screen.getByRole("menuitem", { name: "Remove download" })).toBeDisabled();
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark as" }));
  expect(screen.getByRole("menuitem", { name: "Finished" })).toBeInTheDocument();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("tablist")).not.toBeInTheDocument();
  expect(cover).toHaveFocus();
});

test("touch context menu is a single dismissible sheet", () => {
  const { cover, other } = setup(true);
  fireEvent.contextMenu(cover);
  const sheet = screen.getByRole("dialog", { name: "Sample Book" });
  expect(within(sheet).getByRole("button", { name: "Mark as" })).toBeInTheDocument();
  expect(within(sheet).queryByRole("tab")).not.toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole("button", { name: "Close book menu" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(other).not.toHaveBeenCalled();
});
