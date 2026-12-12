import { act, cleanup, renderHook } from "@testing-library/react";
import { useState } from "react";
import { navigationDirection, pageDirection, requestAppHistory } from "./navigationKeys";
import { useNavigationHistory } from "./useNavigationHistory";
import { useNavigationShortcuts } from "./useNavigationShortcuts";

afterEach(() => cleanup());

function session() {
  const [place, setPlace] = useState({ route: "archive", detail: null as string | null });
  const navigation = useNavigationHistory(place, setPlace, (a, b) => a.route === b.route && a.detail === b.detail);
  return { ...navigation, place, setPlace };
}

test("Back and Forward restore screens and book details; a new destination clears Forward", () => {
  const { result } = renderHook(session);
  act(() => result.current.setPlace({ route: "archive", detail: "book-a" }));
  act(() => result.current.setPlace({ route: "resonance", detail: null }));
  act(() => result.current.back());
  expect(result.current.place).toEqual({ route: "archive", detail: "book-a" });
  act(() => result.current.back());
  expect(result.current.place).toEqual({ route: "archive", detail: null });
  act(() => result.current.forward());
  expect(result.current.place.detail).toBe("book-a");
  act(() => result.current.setPlace({ route: "compendium", detail: null }));
  act(() => result.current.forward());
  expect(result.current.place.route).toBe("compendium");
  act(() => result.current.back());
  expect(result.current.place.detail).toBe("book-a");
});

test("repeated keys within one render use the updated history and stop at its bounds", () => {
  const { result } = renderHook(session);
  act(() => result.current.back());
  expect(result.current.place.route).toBe("archive");
  act(() => result.current.setPlace({ route: "resonance", detail: null }));
  act(() => result.current.setPlace({ route: "discover", detail: null }));
  act(() => { result.current.back(); result.current.back(); result.current.back(); });
  expect(result.current.place.route).toBe("archive");
  act(() => { result.current.forward(); result.current.forward(); result.current.forward(); });
  expect(result.current.place.route).toBe("discover");
});

test("non-navigation rerenders preserve Forward and each session retains at most 50 previous screens", () => {
  const { result, rerender } = renderHook(session);
  for (let n = 0; n < 55; n++) act(() => result.current.setPlace({ route: `screen-${n}`, detail: null }));
  act(() => result.current.back());
  rerender();
  act(() => result.current.forward());
  expect(result.current.place.route).toBe("screen-54");
  act(() => { for (let n = 0; n < 60; n++) result.current.back(); });
  expect(result.current.place.route).toBe("screen-4");
});

// app(): Ctrl+Alt+arrow, TBV's screens everywhere. page(): Alt+arrow, Nexus's webpages (embre, 12 December).
const app = (key: string, extra = {}) => new KeyboardEvent("keydown", { key, ctrlKey: true, altKey: true, bubbles: true, cancelable: true, ...extra });
const page = (key: string, extra = {}) => new KeyboardEvent("keydown", { key, altKey: true, bubbles: true, cancelable: true, ...extra });
test("Ctrl+Alt+arrow is app history and Alt+arrow is webpage history; extra modifiers are rejected", () => {
  expect(navigationDirection(app("ArrowLeft"))).toBe("back");
  expect(navigationDirection(app("ArrowRight"))).toBe("forward");
  expect(navigationDirection(page("ArrowLeft"))).toBeNull();
  expect(navigationDirection(app("ArrowLeft", { shiftKey: true }))).toBeNull();
  expect(navigationDirection(app("ArrowRight", { metaKey: true }))).toBeNull();
  expect(pageDirection(page("ArrowLeft"))).toBe("back");
  expect(pageDirection(page("ArrowRight"))).toBe("forward");
  expect(pageDirection(app("ArrowLeft"))).toBeNull();
  expect(pageDirection(page("ArrowLeft", { shiftKey: true }))).toBeNull();
});

test("app and webpage keys stay separate even when an address input has focus", () => {
  const back = vi.fn(), forward = vi.fn(), webpage = vi.fn();
  renderHook(() => useNavigationShortcuts({ back, forward, webpage, reading: false, discover: true }));
  const input = document.createElement("input"); document.body.append(input); input.focus();
  input.dispatchEvent(page("ArrowLeft"));
  input.dispatchEvent(page("ArrowRight"));
  expect(webpage.mock.calls).toEqual([["back"], ["forward"]]);
  expect(back).not.toHaveBeenCalled();
  input.dispatchEvent(app("ArrowLeft")); input.dispatchEvent(app("ArrowRight"));
  expect(back).toHaveBeenCalledTimes(1); expect(forward).toHaveBeenCalledTimes(1);
  input.remove();
});

test("native browser events navigate the app once and the listener is removed on leaving", () => {
  const back = vi.fn(), forward = vi.fn(), webpage = vi.fn();
  const { rerender, unmount } = renderHook(({ reading, discover }) => useNavigationShortcuts({ back, forward, webpage, reading, discover }), {
    initialProps: { reading: false, discover: true },
  });
  requestAppHistory("back"); requestAppHistory("forward");
  expect(back).toHaveBeenCalledTimes(1); expect(forward).toHaveBeenCalledTimes(1);
  expect(webpage).not.toHaveBeenCalled(); // page events belong to Browser, not the app history.
  rerender({ reading: true, discover: true });
  window.dispatchEvent(app("ArrowLeft")); requestAppHistory("back");
  expect(back).toHaveBeenCalledTimes(1);
  rerender({ reading: false, discover: false }); requestAppHistory("forward");
  expect(forward).toHaveBeenCalledTimes(1); expect(webpage).not.toHaveBeenCalled();
  unmount(); requestAppHistory("back"); expect(back).toHaveBeenCalledTimes(1);
});

test("outside Nexus Ctrl+Alt+arrow moves through app screens and Alt alone does nothing", () => {
  const back = vi.fn(), forward = vi.fn(), webpage = vi.fn();
  renderHook(() => useNavigationShortcuts({ back, forward, webpage, reading: false, discover: false }));
  window.dispatchEvent(app("ArrowLeft")); window.dispatchEvent(app("ArrowRight"));
  window.dispatchEvent(page("ArrowLeft"));
  expect(back).toHaveBeenCalledTimes(1); expect(forward).toHaveBeenCalledTimes(1); expect(webpage).not.toHaveBeenCalled();
});

test("handled events are respected and the mouse Back button keeps working", () => {
  const back = vi.fn();
  renderHook(() => useNavigationShortcuts({ back, forward: vi.fn(), webpage: vi.fn(), reading: false, discover: false }));
  const event = app("ArrowLeft"); event.preventDefault(); window.dispatchEvent(event);
  expect(back).not.toHaveBeenCalled();
  window.dispatchEvent(new MouseEvent("mouseup", { button: 3, cancelable: true }));
  expect(back).toHaveBeenCalledTimes(1);
});
