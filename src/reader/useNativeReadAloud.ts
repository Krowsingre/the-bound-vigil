// The iPhone holds the queue and advances it even if WebKit is suspended.
// This hook only supplies anchored sentences and displays native playback state.
import { useEffect, useRef, useState } from "react";
import type { View } from "../vendor/foliate-js/view.js";
import { AUDIOBOOK_STARTING, claimNarrationAudio } from "../audio/iosNarration";
import { CANT_START, CONTROL_FAILED, pickVoice } from "./readAloud";
import { keepInClearView, stageNarration, type AnchoredSentence } from "./nativeReadAloud";
import type { ListenTimer } from "./ListeningSheet";
import type { ReadAloud, ReadAloudStatus } from "./useReadAloud";

interface Request {
  action: string;
  session?: string;
  bookKey?: string;
  queue?: AnchoredSentence[];
  voice?: string;
  rate?: number;
  offset?: number;
  until?: number;
  stopAtChapter?: boolean;
}

interface NativeState {
  session?: string;
  foreground?: boolean;
  status?: ReadAloudStatus;
  cfi?: string;
  error?: string;
  voices?: SpeechSynthesisVoice[];
}

function request(args: Request): Promise<NativeState> {
  return import("@tauri-apps/api/core").then(({ invoke }) => invoke("native_read_aloud", { request: args }));
}

const MARK = "tbv-native-read-aloud";
const POLL_MS = 400;
let serial = 0;

interface Options {
  enabled: boolean;
  bookKey: string;
  getView: () => View | null;
  ready: boolean;
  lang: string | null;
  voices: Record<string, string>;
  rate: number;
  dark: boolean;
  timer: ListenTimer;
  recover: boolean;
}

export function useNativeReadAloud(options: Options): ReadAloud & { yieldAudio: () => void; moveReader: (work: () => Promise<unknown>) => void } {
  const opts = useRef(options);
  opts.current = options;
  const [status, setStatus] = useState<ReadAloudStatus>("stopped");
  const [preparing, setPreparing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([]);
  const voice = pickVoice(voices, options.voices, options.lang);
  const chosen = useRef(voice?.voiceURI);
  chosen.current = voice?.voiceURI;
  const state = useRef({
    session: null as string | null, controller: null as AbortController | null,
    status: "stopped" as ReadAloudStatus, shown: "", poll: false, epoch: 0, revision: 0,
    sent: false, closing: false,
  }).current;
  const view = options.ready ? options.getView() : null;
  const pictures = !!view?.isFixedLayout && !view.book.sections.some((section) => section.createDocument);
  const unavailable = pictures ? "Comics and other books made only of pictures can't be read aloud." : null;

  const set = (next: ReadAloudStatus) => {
    state.status = next;
    setStatus(next);
  };
  const clear = () => {
    for (const content of opts.current.getView()?.renderer?.getContents() ?? []) content.overlayer?.remove(MARK);
  };

  const reveal = async (cfi: string, valid: () => boolean) => {
    const v = opts.current.getView();
    const found = v?.resolveNavigation(cfi);
    if (!v || !found || typeof found.anchor !== "function" || !valid() || document.hidden) return;
    const anchor = found.anchor as (doc: Document) => Range;
    const rangeIn = (doc: Document | undefined) => doc ? anchor(doc) : null;
    let content = v.renderer.getContents().find((c) => c.index === found.index);
    let range = rangeIn(content?.doc);
    const visible = v.lastLocation?.range;
    const samePage = range && visible && range.startContainer.ownerDocument === visible.startContainer.ownerDocument
      && range.compareBoundaryPoints(Range.START_TO_START, visible) >= 0
      && range.compareBoundaryPoints(Range.END_TO_END, visible) <= 0;
    if (!samePage) {
      // Navigate the renderer directly: following narration isn't a stack of
      // hundreds of history entries. Relocate still updates the reader saver.
      await v.renderer.goTo({ index: found.index, anchor });
      if (!valid()) return;
      content = v.renderer.getContents().find((c) => c.index === found.index);
      range = rangeIn(content?.doc);
    }
    if (!range || !content?.overlayer) return;
    // Scrolling: "on the page" counts the edges too, where the narration bar
    // or focus mode's fade would hide the sentence; bring it up into the clear.
    keepInClearView(v, range);
    const { Overlayer } = await import("../vendor/foliate-js/overlayer.js");
    if (!valid()) return;
    clear();
    content.overlayer.add(MARK, range, Overlayer.highlight, { color: opts.current.dark ? "#8fa3b5" : "#5f84ad" });
  };

  const apply = async (result: NativeState, session: string, revision: number, force = false) => {
    const valid = () => state.session === session && result.session === session && state.revision === revision && !state.closing;
    if (!valid() || result.foreground === false) return;
    if (result.status) set(result.status);
    if (result.error) setError(result.error);
    if (result.cfi && (force || state.shown !== result.cfi) && !document.hidden) {
      await reveal(result.cfi, valid);
      if (valid()) state.shown = result.cfi;
    }
    if (valid() && result.status === "stopped") {
      clear();
      // Consume the final anchor once. A later foreground event must not
      // drag the reader back after the reader has turned a page manually.
      state.sent = false;
    }
  };

  const appearance = (): Pick<Request, "voice" | "rate"> => ({ voice: chosen.current, rate: opts.current.rate });
  const timerArgs = (): Pick<Request, "until" | "stopAtChapter"> => {
    const timer = opts.current.timer;
    return timer.kind === "minutes" ? { until: timer.until } : { stopAtChapter: timer.kind === "chapter" };
  };

  const refresh = async (force = false) => {
    const { session, revision } = state;
    if (!session || !state.sent || state.poll || document.hidden) return;
    state.poll = true;
    try { await apply(await request({ action: "state", session }), session, revision, force); }
    catch { /* Next visible update can recover without interrupting native audio. */ }
    finally { state.poll = false; }
  };

  // Serialize control messages. A response started before Pause/Seek/Stop
  // cannot restore an older status or sentence on the reader.
  const controls = useRef<Promise<unknown>>(Promise.resolve());
  const sendControl = (action: string, extra: Partial<Request> = {}) => {
    const session = state.session;
    const revision = ++state.revision;
    if (!session || !state.sent) return Promise.resolve();
    const work = controls.current.catch(() => undefined).then(async () => {
      if (state.session !== session) return;
      return apply(await request({ action, session, ...extra }), session, revision);
    }).catch((e: unknown) => {
      console.warn("Narration control failed", e);
      if (state.session === session) setError(CONTROL_FAILED);
    });
    controls.current = work;
    return work;
  };

  const stop = (closing = false) => {
    const session = state.session;
    state.controller?.abort();
    state.controller = null;
    state.session = null;
    state.sent = false;
    state.shown = "";
    state.epoch++;
    state.revision++;
    clear();
    if (closing) state.status = "stopped";
    else {
      setPreparing(false);
      set("stopped");
    }
    if (session) {
      // Wait behind a possibly in-flight start so a late bridge call cannot
      // resurrect a stopped or closed book.
      controls.current = controls.current.catch(() => undefined)
        .then(() => request({ action: "stop", session })).catch(() => undefined);
    }
  };

  const play = () => {
    if (!opts.current.enabled || unavailable || state.status === "playing") return;
    if (state.status === "paused" && state.sent) {
      claimNarrationAudio();
      set("playing");
      void sendControl("resume");
      return;
    }
    const v = opts.current.getView();
    if (!v || !opts.current.ready) return;
    const session = `tbv-narration-${Date.now()}-${++serial}`;
    const controller = new AbortController();
    state.controller = controller;
    state.session = session;
    state.sent = false;
    state.shown = "";
    state.epoch++;
    const revision = ++state.revision;
    setError(null);
    setPreparing(true);
    set("playing");
    const bookKey = opts.current.bookKey;
    void stageNarration(v, controller.signal, opts.current.lang).then((queue) => {
      if (state.session !== session || controller.signal.aborted) return;
      if (!queue.length) {
        setError("There are no words to read from this page.");
        stop();
        return;
      }
      const work = controls.current.catch(() => undefined).then(async () => {
        if (state.session !== session) return;
        state.sent = true;
        claimNarrationAudio();
        const result = await request({ action: "start", session, bookKey, queue, ...appearance(), ...timerArgs() });
        if (state.session === session) setPreparing(false);
        await apply(result, session, revision);
      });
      controls.current = work;
      return work;
    }).catch((e: unknown) => {
      if (state.session !== session) return;
      console.warn("Read aloud couldn't start", e);
      stop();
      setError(CANT_START);
    });
  };

  const pause = () => {
    if (state.status !== "playing") return;
    if (!state.sent) { stop(); return; }
    set("paused");
    void sendControl("pause");
  };

  const yieldAudio = () => {
    if (state.status === "stopped") return;
    if (!state.sent) { stop(); return; }
    set("paused");
    void sendControl("handoff");
  };

  useEffect(() => {
    if (!options.enabled) return;
    // A late queue cannot steal playback from an audiobook started during setup.
    const bookStarting = () => {
      if (state.session && !state.sent) stop();
    };
    window.addEventListener(AUDIOBOOK_STARTING, bookStarting);
    return () => window.removeEventListener(AUDIOBOOK_STARTING, bookStarting);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.enabled]);

  useEffect(() => {
    if (!options.enabled) return;
    let active = true;
    void request({ action: "voices" }).then(
      (result) => { if (active) setVoices(result.voices ?? []); },
      () => { /* AVSpeechSynthesizer can still use its default voice. */ },
    );
    return () => { active = false; };
  }, [options.enabled]);

  useEffect(() => {
    if (!options.enabled || !options.ready) return;
    state.closing = false;
    setPreparing(false);
    set("stopped");
    const epoch = state.epoch;
    const valid = () => !state.closing && state.epoch === epoch && state.session === null;
    if (opts.current.recover) void request({ action: "recovery", bookKey: options.bookKey })
      .then(({ cfi }) => { if (cfi && valid()) return reveal(cfi, valid); }).catch(() => undefined);
    return () => {
      state.closing = true;
      stop(true);
    };
    // The native session is tied to this distinct reader/file.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.enabled, options.ready, options.bookKey]);

  useEffect(() => {
    if (!options.enabled) return;
    const visible = () => { if (!document.hidden) void refresh(true); };
    document.addEventListener("visibilitychange", visible);
    window.addEventListener("focus", visible);
    const id = status === "stopped" ? undefined : window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      if (id !== undefined) clearInterval(id);
      document.removeEventListener("visibilitychange", visible);
      window.removeEventListener("focus", visible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.enabled, status]);

  useEffect(() => {
    if (options.enabled && state.sent && state.status !== "stopped") void sendControl("configure", appearance());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.enabled, options.rate, voice?.voiceURI]);

  useEffect(() => {
    if (options.enabled && state.sent && state.status !== "stopped") void sendControl("timer", timerArgs());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [options.enabled, options.timer]);

  const moveReader = (work: () => Promise<unknown>) => {
    const previous = state.status;
    if (previous !== "stopped") stop();
    const epoch = state.epoch;
    void work().then(() => {
      if (state.closing || state.epoch !== epoch) return;
      if (previous === "playing") play();
      else if (previous === "paused") set("paused");
    }).catch(() => undefined);
  };
  const skipSentences = async (dir: 1 | -1, count: number) => { await sendControl("seek", { offset: dir * count }); };
  return {
    unavailable, status, preparing, error, voices, voice, play, pause, moveReader,
    stop: () => stop(), yieldAudio, toggle: () => state.status === "playing" ? pause() : play(),
    prevSentence: () => void skipSentences(-1, 1), nextSentence: () => void skipSentences(1, 1),
    skipSentences,
  };
}
