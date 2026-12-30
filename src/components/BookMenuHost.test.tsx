import { fireEvent, render, screen, within } from "@testing-library/react";
import { compactBookMenu, ContextMenuHost, holdForMenu, type BookMenuContent } from "./ContextMenu";

const platform = vi.hoisted(() => ({ native: false, ios: false }));
vi.mock("../api", async (original) => ({
  ...await original<typeof import("../api")>(), get isApp() { return platform.native; },
  get isIOS() { return platform.ios; }, isAndroid: false,
}));

const content = (): BookMenuContent => {
  const read = { label: "Read", onSelect: vi.fn() };
  const mark = { label: "Mark as", submenu: [{ label: "Finished", onSelect: vi.fn() }] };
  return {
    title: "Sample Book", book: [read], library: [mark], mobileBook: [read], mobileLibrary: [mark],
    desktopFooter: [{ label: "Remove download", disabled: true }, { label: "Delete…", danger: true }],
    file: [], footer: [{ label: "Remove download", disabled: true }, { label: "Delete…", danger: true }],
  };
};

function setup(phone: boolean, native = false, ios = false) {
  platform.native = native; platform.ios = ios;
  vi.stubGlobal("matchMedia", vi.fn().mockReturnValue({ matches: phone }));
  const other = vi.fn();
  render(<>
    <button {...holdForMenu("Sample Book", () => [...content().mobileBook, ...content().mobileLibrary, ...content().footer], content)}>Cover</button>
    <button onClick={other}>Outside</button>
    <ContextMenuHost />
  </>);
  return { cover: screen.getByRole("button", { name: "Cover" }), other };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("a touch-capable native desktop gets the approved two-tab popup, then Escape closes it and returns focus", () => {
  const { cover } = setup(true, true);
  expect(compactBookMenu()).toBe(false);
  fireEvent.contextMenu(cover);
  expect(screen.getByRole("tab", { name: "Book" })).toHaveAttribute("aria-selected", "true");
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(screen.getByRole("tablist")).toBeVisible();
  expect(screen.getByRole("menuitem", { name: "Remove download" })).toBeDisabled();
  const footer = screen.getByRole("menu", { name: "File actions" });
  fireEvent.click(screen.getByRole("tab", { name: "Library" }));
  expect(screen.getByRole("menu", { name: "File actions" })).toBe(footer);
  expect(within(footer).getByRole("menuitem", { name: "Delete…" })).toBeVisible();
  fireEvent.click(screen.getByRole("menuitem", { name: "Mark as" }));
  expect(screen.getByRole("menuitem", { name: "Finished" })).toBeInTheDocument();
  fireEvent.keyDown(document.activeElement!, { key: "Escape" });
  expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  expect(cover).toHaveFocus();
});

test("touch context menu is a single dismissible sheet", () => {
  const { cover, other } = setup(false, true, true);
  fireEvent.contextMenu(cover);
  const sheet = screen.getByRole("dialog", { name: "Sample Book" });
  // The computer menu's tabs, in the sheet (embre, 30 December).
  expect(within(sheet).getByRole("tab", { name: "Book" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(within(sheet).getByRole("tab", { name: "Library" }));
  expect(within(sheet).getByRole("button", { name: "Mark as" })).toBeInTheDocument();
  fireEvent.click(within(sheet).getByRole("button", { name: "Close book menu" }));
  expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  expect(other).not.toHaveBeenCalled();
});
