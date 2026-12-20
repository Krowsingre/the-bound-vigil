import { act, cleanup, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";

const { saveListening } = vi.hoisted(() => ({ saveListening: vi.fn(async () => {}) }));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => undefined) }));
vi.mock("../api", async (original) => {
  const base = await original<typeof import("../api")>();
  return { ...base, isIOS: false, api: {
    ...base.api,
    audiobook: async (id: string) => ({
      book: { id, title: "Audio book", authors: [], availability: "local", coverPath: null },
      parts: [{ startMs: 0, durationMs: 60_000 }, { startMs: 60_000, durationMs: 60_000 }], chapters: [], narrators: [],
      durationMs: 120_000, positionMs: 0,
    }),
    audioUrl: () => "https://example.test/audio",
    saveListening,
  } };
});
import { PlayerProvider, usePlayer } from "./player";
import { ToastProvider } from "../components/Toast";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.querySelectorAll("audio").forEach((element) => element.remove());
});

test("seeking a paused audiobook saves the spot chosen, also in another part", async () => {
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(() => {});
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(function (this: HTMLMediaElement) {
    this.dispatchEvent(new Event("loadedmetadata"));
  });
  const wrapper = ({ children }: { children: ReactNode }) => <ToastProvider><PlayerProvider>{children}</PlayerProvider></ToastProvider>;
  const { result } = renderHook(usePlayer, { wrapper });
  await act(async () => { await result.current.load("sha256:a", false); });
  saveListening.mockClear();
  await act(async () => { result.current.seek(30_000); });
  expect(result.current.positionMs).toBe(30_000);
  expect(saveListening).toHaveBeenLastCalledWith("sha256:a", 30_000, null);
  await act(async () => { result.current.seek(90_000); });
  expect(saveListening).toHaveBeenLastCalledWith("sha256:a", 90_000, null);
});
