// Before either iPhone playback source starts, the other relinquishes control.
export const NARRATION_STARTING = "tbv:native-narration-starting";
export const AUDIOBOOK_STARTING = "tbv:ios-audiobook-starting";

export function claimNarrationAudio(): void {
  window.dispatchEvent(new Event(NARRATION_STARTING));
}

export function prepareAudiobookAudio(): Promise<unknown> {
  window.dispatchEvent(new Event(AUDIOBOOK_STARTING));
  return import("@tauri-apps/api/core").then(({ invoke }) =>
    invoke("native_read_aloud", { request: { action: "yieldToAudiobook" } }),
  );
}
