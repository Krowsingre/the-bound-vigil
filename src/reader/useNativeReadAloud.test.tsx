import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { View } from "../vendor/foliate-js/view.js";
import { useNativeReadAloud } from "./useNativeReadAloud";

interface FakeRequest { action: string; session?: string; queue?: unknown[] }
const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("./nativeReadAloud", () => ({ stageNarration: async () => [
  { text: "One sentence.", cfi: "first", section: 0, lang: "en" },
  { text: "Another chapter.", cfi: "next", section: 1, lang: "en" },
] }));

function fixture() {
  const doc = new DOMParser().parseFromString("<p>Words from the page.</p>", "text/html");
  const range = doc.createRange();
  range.selectNodeContents(doc.querySelector("p")!);
  const goTo = vi.fn(async () => {});
  const overlayer = { add: vi.fn(), remove: vi.fn() };
  const view = {
    book: { sections: [{}, {}] },
    renderer: { goTo, getContents: () => [{ doc, index: 1, overlayer }] },
    resolveNavigation: () => ({ index: 1, anchor: () => range }),
  } as unknown as View;
  const opts = {
    enabled: true, bookKey: "book/epub", ready: true, getView: () => view,
    lang: "en", voices: {}, rate: 1, dark: false, timer: { kind: "off" } as const, recover: true,
  };
  return { opts, goTo, overlayer };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invoke.mockReset();
});

test("starts a multi-chapter native queue and restores the last anchor when narration ended under lock", async () => {
  const { opts, goTo } = fixture();
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  let nativeStatus = "playing";
  invoke.mockImplementation(async (_name: string, { request }: { request: FakeRequest }) => {
    if (request.action === "start") return { session: request.session, status: "playing" };
    if (request.action === "state") return { session: request.session, status: nativeStatus, cfi: "next" };
    return {};
  });
  const { result } = renderHook(() => useNativeReadAloud(opts));
  act(() => result.current.play());
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "start" && p.request.queue.length === 2)).toBe(true));
  hidden = true;
  nativeStatus = "stopped";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(goTo).not.toHaveBeenCalled();
  hidden = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(goTo).toHaveBeenCalledOnce());
  expect(result.current.status).toBe("stopped");
  act(() => window.dispatchEvent(new Event("focus")));
  expect(goTo).toHaveBeenCalledOnce();
});

test("turning to another book or stopping ignores an already-issued state request", async () => {
  const { opts, goTo } = fixture();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let pending: (value: unknown) => void = () => {};
  let session = "";
  invoke.mockImplementation((_name: string, { request }: { request: FakeRequest }) => {
    if (request.action === "start") {
      session = request.session!;
      return Promise.resolve({ session, status: "playing" });
    }
    if (request.action === "state") return new Promise((resolve) => { pending = resolve; });
    return Promise.resolve({});
  });
  const { result, rerender } = renderHook((options) => useNativeReadAloud(options), { initialProps: opts });
  act(() => result.current.play());
  await waitFor(() => expect(session).not.toBe(""));
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "state")).toBe(true));
  act(() => result.current.stop());
  rerender({ ...opts, bookKey: "another/epub" });
  await act(async () => { pending({ session, status: "playing", cfi: "next" }); });
  expect(result.current.status).toBe("stopped");
  expect(goTo).not.toHaveBeenCalled();
});

test("a native interruption pauses the reader, and Play resumes that same queue", async () => {
  const { opts } = fixture();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  invoke.mockImplementation(async (_name: string, { request }: { request: FakeRequest }) => ({
    session: request.session,
    status: request.action === "state" ? "paused" : "playing",
  }));
  const { result } = renderHook(() => useNativeReadAloud(opts));
  act(() => result.current.play());
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "start")).toBe(true));
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(result.current.status).toBe("paused"));
  act(() => result.current.play());
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "resume")).toBe(true));
  expect(invoke.mock.calls.filter(([, p]) => p.request.action === "start")).toHaveLength(1);
});

test("reflects a system pause while suspended, then resumes at the native spoken anchor", async () => {
  const { opts, goTo } = fixture();
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  let state: "playing" | "paused" = "playing";
  const watched = vi.fn();
  invoke.mockImplementation(async (_name: string, { request }: { request: FakeRequest }) => {
    if (request.action === "state") {
      watched();
      return { session: request.session, status: state, cfi: state === "playing" ? "second" : "first", foreground: !hidden };
    }
    return { session: request.session, status: "playing" };
  });
  const { result } = renderHook(() => useNativeReadAloud(opts));
  act(() => result.current.play());
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "start")).toBe(true));
  hidden = true;
  state = "paused";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(watched).not.toHaveBeenCalled();
  hidden = false;
  act(() => window.dispatchEvent(new Event("focus")));
  await waitFor(() => expect(result.current.status).toBe("paused"));
  await waitFor(() => expect(goTo).toHaveBeenCalledTimes(1));
  hidden = true;
  state = "playing";
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  expect(goTo).toHaveBeenCalledTimes(1);
  hidden = false;
  act(() => document.dispatchEvent(new Event("visibilitychange")));
  await waitFor(() => expect(result.current.status).toBe("playing"));
  await waitFor(() => expect(goTo).toHaveBeenCalledTimes(2));
  expect(invoke.mock.calls.filter(([, p]) => ["start", "resume"].includes(p.request.action))).toHaveLength(1);
});

test("a paired audiobook handoff leaves the native queue available to resume", async () => {
  const { opts } = fixture();
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  invoke.mockImplementation(async (_name: string, { request }: { request: FakeRequest }) => ({
    session: request.session,
    status: request.action === "handoff" ? "paused" : "playing",
  }));
  const { result } = renderHook(() => useNativeReadAloud(opts));
  act(() => result.current.play());
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "start")).toBe(true));
  act(() => result.current.yieldAudio());
  expect(result.current.status).toBe("paused");
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "handoff")).toBe(true));
  act(() => result.current.play());
  await waitFor(() => expect(invoke.mock.calls.some(([, p]) => p.request.action === "resume")).toBe(true));
  const active = invoke.mock.calls.find(([, p]) => p.request.action === "start")?.[1].request.session;
  const actions = invoke.mock.calls.filter(([, p]) => p.request.session === active).map(([, p]) => p.request.action);
  expect(actions.filter((action) => action === "start")).toHaveLength(1);
  expect(actions).not.toContain("stop");
});
