import { describe, expect, it, vi } from "vitest";
import type { MenuEntry } from "./Menu";
import { itemAt, openMenuPopup, textOf, toPopup } from "./menuPopups";

const native = vi.hoisted(() => ({
  invoke: vi.fn(),
  chosen: undefined as undefined | ((event: { payload: { id: number; path: number[] | null } }) => void),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: native.invoke }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_name, answer) => {
    native.chosen = answer;
    return Promise.resolve(() => {});
  }),
}));

describe("menus in a window of their own", () => {
  const bookmark = vi.fn();
  const site = vi.fn();
  const items: MenuEntry[] = [
    { label: "Add to library", icon: "plus", onSelect: vi.fn() },
    "divider",
    { label: "Bookmarks", icon: "bookmark", submenu: [
      { label: "Bookmark this page", onSelect: bookmark },
      { heading: <strong>Saved sites</strong> },
      { label: "Project Gutenberg", onSelect: site },
    ] },
  ];

  it("sends words only, headings as their text", () => {
    const sent = toPopup(items);
    expect(sent[1]).toEqual({ kind: "divider" });
    expect(sent[2]).toMatchObject({ kind: "item", label: "Bookmarks", submenu: [{ kind: "item", label: "Bookmark this page" }, { kind: "heading", text: "Saved sites" }, { kind: "item" }] });
    expect(JSON.parse(JSON.stringify(sent))).toEqual(sent);
    expect(textOf(<span>Saved <b>sites</b></span>)).toBe("Saved sites");
  });

  it("finds the item chosen by its place", () => {
    itemAt(items, [2, 2])?.onSelect?.();
    expect(site).toHaveBeenCalled();
    expect(itemAt(items, [1])).toBeNull();
    expect(itemAt(items, [2, 1])).toBeNull();
  });
});

describe("floating tab menu dismissal when the main window receives input", () => {
  const box = { x: 15, y: 15, width: 0, height: 0 };

  it.each(["pointerdown", "Escape"])("dismisses with %s without choosing an action", async (input) => {
    const onSelect = vi.fn();
    let id = 0;
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "menu_popup_open") id = args.request.id;
      if (command === "menu_popup_choose") native.chosen?.({ payload: args });
    });
    const menu = openMenuPopup("Book: tab", [{ label: "Close tab", onSelect }], box, "point");
    await vi.waitFor(() => expect(id).toBeGreaterThan(0));
    const event = input === "Escape"
      ? new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true })
      : new Event("pointerdown", { bubbles: true });
    document.body.dispatchEvent(event);
    await menu;
    expect(native.invoke).toHaveBeenCalledWith("menu_popup_choose", { id, path: null });
    expect(onSelect).not.toHaveBeenCalled();
    if (input === "Escape") expect(event.defaultPrevented).toBe(true);
    const calls = native.invoke.mock.calls.length;
    document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
    expect(native.invoke).toHaveBeenCalledTimes(calls);
  });

  it("still runs the chosen action once", async () => {
    const onSelect = vi.fn();
    let id = 0;
    native.invoke.mockImplementation(async (command, args) => {
      if (command === "menu_popup_open") id = args.request.id;
    });
    const menu = openMenuPopup("Book: tab", [{ label: "Close tab", onSelect }], box, "point");
    await vi.waitFor(() => expect(id).toBeGreaterThan(0));
    native.chosen?.({ payload: { id, path: [0] } });
    await menu;
    expect(onSelect).toHaveBeenCalledTimes(1);
  });
});
