import { ToastProvider } from "../components/Toast";
import { finishSplitTabReadiness, registerSplitTabSource } from "../browse/splitTabHandoff";
import { readTabs } from "../browse/browserTabs";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { Workspace } from "./Workspace";
import { workspaceHost } from "./workspaceFrame";

const frame = vi.hoisted(() => ({ secondary: false, ios: false }));
vi.mock("./workspaceFrame", () => ({
  get workspaceFrame() { return frame.secondary; },
  workspaceHost: window,
}));
vi.mock("../api", () => ({
  api: { kind: "preview" },
  get isIOS() { return frame.ios; },
  isAndroid: false, isHome: false, isWeb: false,
}));
vi.mock("../App", () => ({
  App: ({ onSplit, onCloseSplit }: { onSplit?: (route: "library") => void; onCloseSplit?: () => void }) => (
    <>
      <button onClick={() => onSplit?.("library")}>Open other pane</button>
      {onCloseSplit && <button onClick={onCloseSplit}>Close from navigation</button>}
    </>
  ),
}));
vi.mock("../library/FinishedDownloadPrompt", () => ({ FinishedDownloadPrompt: () => null }));
vi.mock("../browse/workspaceBrowser", () => ({ clearWorkspaceBrowser: vi.fn() }));
vi.mock("../lib/beforeQuit", () => ({ runBeforeQuit: vi.fn() }));

let setStacked: (stacked: boolean) => void;
beforeEach(() => {
  frame.secondary = frame.ios = false;
  const query = Object.assign(new EventTarget(), { matches: false });
  setStacked = (stacked) => {
    query.matches = stacked;
    act(() => query.dispatchEvent(new Event("change")));
  };
  vi.stubGlobal("matchMedia", () => query);
  vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  delete workspaceHost.tbvWorkspace;
  finishSplitTabReadiness();
  localStorage.clear();
  vi.unstubAllGlobals();
});

test("desktop split uses no extra row; stacking restores the row without recreating the iframe", () => {
  render(<Workspace />);
  fireEvent.click(screen.getByRole("button", { name: "Open other pane" }));
  const pane = screen.getByTitle("Secondary TBV pane");
  expect(pane.parentElement?.classList.contains("has-rail-close")).toBe(true);
  expect(screen.queryByRole("button", { name: "Close split" })).toBeNull();

  setStacked(true);
  expect(screen.getByRole("button", { name: "Close split" })).toBeTruthy();
  expect(screen.getByTitle("Secondary TBV pane")).toBe(pane);
  setStacked(false);
  expect(screen.queryByRole("button", { name: "Close split" })).toBeNull();
  expect(screen.getByTitle("Secondary TBV pane")).toBe(pane);
});

test("closing from the secondary navigation uses the host cleanup and returns focus to the primary pane", async () => {
  const host = render(<Workspace />);
  fireEvent.click(screen.getByRole("button", { name: "Open other pane" }));
  const pane = screen.getByTitle("Secondary TBV pane");
  const dispose = vi.fn();
  frame.secondary = true;
  const child = render(<Workspace />);
  frame.secondary = false; // The host remains the primary document when it rerenders.
  const flush = vi.fn(async () => expect(pane.hasAttribute("data-tbv-closing")).toBe(true));
  workspaceHost.tbvWorkspace!.flush = flush;
  workspaceHost.tbvWorkspace!.dispose = dispose;

  fireEvent.click(screen.getByRole("button", { name: "Close from navigation" }));
  await waitFor(() => expect(host.queryByTitle("Secondary TBV pane")).toBeNull());
  expect(flush).toHaveBeenCalledOnce();
  expect(dispose).toHaveBeenCalledOnce();
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Primary TBV pane");
  child.unmount();
});

test("iPad split keeps its existing close row", () => {
  frame.ios = true;
  render(<Workspace />);
  fireEvent.click(screen.getByRole("button", { name: "Open other pane" }));
  expect(screen.getByRole("button", { name: "Close split" })).toBeTruthy();
});

test("Close split moves Nexus tabs in the background and offers to open Nexus", async () => {
  const host = render(<ToastProvider><Workspace /></ToastProvider>);
  fireEvent.click(screen.getByRole("button", { name: "Open other pane" }));
  const pane = screen.getByTitle("Secondary TBV pane");
  const detach = vi.fn();
  registerSplitTabSource({
    owner: pane,
    read: () => ({ active: "live", tabs: [{ id: "live", url: "https://example.test/read", title: "Keep me" }] }),
    ready: () => true, retiring: () => false, settle: async () => true, detach,
  });
  setStacked(true);
  fireEvent.click(screen.getByRole("button", { name: "Close split" }));
  await waitFor(() => expect(host.queryByTitle("Secondary TBV pane")).toBeNull());
  expect(readTabs("tbv:start", false).tabs.some((tab) => tab.id === "live")).toBe(true);
  expect(detach).toHaveBeenCalledWith(new Set(["live"]));
  expect(screen.getByText("Moved 1 tab to Nexus.")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Open Nexus" })).toBeInTheDocument();
});
