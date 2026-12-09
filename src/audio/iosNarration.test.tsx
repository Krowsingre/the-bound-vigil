import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { PlayerProvider, usePlayer } from "./player";
import { ToastProvider } from "../components/Toast";
import { AUDIOBOOK_STARTING, claimNarrationAudio } from "./iosNarration";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("../api", async (original) => {
  const base = await original<typeof import("../api")>();
  return { ...base, isIOS: true, api: {
    ...base.api,
    audiobook: async (id: string) => ({
      book: { id, title: "Audio book", authors: [], availability: "local", coverPath: null },
      parts: [{ startMs: 0, durationMs: 60_000 }], chapters: [], narrators: [],
      durationMs: 60_000, positionMs: 0,
    }),
    audioUrl: () => "https://example.test/audio",
    saveListening: async () => {},
  } };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  invoke.mockReset();
  document.querySelectorAll("audio").forEach((element) => element.remove());
});

function harness() {
  const play = vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  const pause = vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event("loadedmetadata"));
  });
  const wrapper = ({ children }: { children: ReactNode }) => <ToastProvider><PlayerProvider>{children}</PlayerProvider></ToastProvider>;
  const { result } = renderHook(usePlayer, { wrapper });
  return { play, pause, result };
}

test("actual audiobook play yields native controls before WebKit audio starts", async () => {
  const { play, result } = harness();
  let release!: () => void;
  invoke.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
  const beginning = vi.fn();
  window.addEventListener(AUDIOBOOK_STARTING, beginning, { once: true });
  await act(async () => result.current.load("sha256:audio"));
  expect(beginning).toHaveBeenCalledOnce();
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("native_read_aloud", { request: { action: "yieldToAudiobook" } }));
  expect(play).not.toHaveBeenCalled();
  await act(async () => release());
  expect(play).toHaveBeenCalledOnce();
});

test("claiming native narration cancels a late audiobook start", async () => {
  const { play, pause, result } = harness();
  let release!: () => void;
  invoke.mockReturnValue(new Promise<void>((resolve) => { release = resolve; }));
  await act(async () => result.current.load("sha256:audio"));
  await waitFor(() => expect(invoke).toHaveBeenCalledWith("native_read_aloud", { request: { action: "yieldToAudiobook" } }));
  act(() => claimNarrationAudio());
  expect(pause).toHaveBeenCalled();
  await act(async () => release());
  expect(play).not.toHaveBeenCalled();
});
