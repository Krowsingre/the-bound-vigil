// Build a sentence queue without turning the visible book or relying on the
// WebView to supply another chapter after the iPhone locks.
import type { TTS as SectionSpeech, View } from "../vendor/foliate-js/view.js";
import { sentencesOf, ssmlToText } from "./readAloud";

export interface AnchoredSentence {
  text: string;
  cfi: string;
  section: number;
  lang: string | null;
}

/** Keep full text ranges; a point alone cannot restore the spoken highlight. */
export async function stageNarration(view: View, signal: AbortSignal, fallbackLang: string | null): Promise<AnchoredSentence[]> {
  const [{ TTS }, { textWalker }] = await Promise.all([
    import("../vendor/foliate-js/tts.js"),
    import("../vendor/foliate-js/text-walker.js"),
  ]);
  const location = view.lastLocation;
  const start = location?.section.current ?? view.renderer.getContents()[0]?.index ?? 0;
  const queue: AnchoredSentence[] = [];
  const yieldToReader = () => new Promise<void>((done) => setTimeout(done, 0));
  let paragraphs = 0;
  for (let section = start; section < view.book.sections.length && !signal.aborted; section++) {
    const item = view.book.sections[section];
    if (item.linear === "no" && section !== start) continue;
    const visible = section === start ? location?.range : null;
    let doc = visible?.startContainer.ownerDocument
      ?? view.renderer.getContents().find((c) => c.index === section)?.doc;
    if (!doc) {
      try { doc = await item.createDocument?.(); }
      catch { continue; } // A damaged or picture-only chapter needn't block the rest.
    }
    if (signal.aborted) break;
    if (!doc?.body) continue;
    let range: Range | undefined;
    const tts: SectionSpeech = new TTS(doc, textWalker, (r: Range) => { range = r; }, "sentence", fallbackLang);
    let ssml: string | undefined;
    try { ssml = visible ? tts.from(visible) : tts.start(); }
    catch { ssml = tts.start(); }
    while (ssml !== undefined && !signal.aborted) {
      const block = ssmlToText(ssml);
      for (const sentence of sentencesOf(block)) {
        range = undefined;
        tts.setMark(sentence.mark);
        if (range) queue.push({ text: sentence.text, cfi: view.getCFI(section, range), section, lang: block.lang ?? fallbackLang });
      }
      if (++paragraphs % 32 === 0) await yieldToReader();
      if (!signal.aborted) ssml = tts.next();
    }
    // Lots of tiny chapters must not monopolize the UI while staging. Native
    // playback starts only once the complete remaining queue is available.
    if ((section - start) % 4 === 3) await yieldToReader();
  }
  return signal.aborted ? [] : queue;
}

/**
 * Reading by scrolling: brings the sentence being read a third of the way down
 * the page when any of it is out of the clear part of the screen: under the
 * narration bar, past either edge, or in focus mode's faded edges. Returns
 * whether the page moved.
 */
export function keepInClearView(v: View, range: Range): boolean {
  if (v.isFixedLayout || !v.renderer.scrolled || !v.renderer.scrollByPixels) return false;
  let top: number;
  let bottom: number;
  let box: DOMRect;
  try {
    const frame = range.startContainer.ownerDocument?.defaultView?.frameElement;
    const shift = frame?.getBoundingClientRect().top ?? 0;
    const rect = range.getBoundingClientRect();
    if (!rect.height && !rect.width) return false;
    top = rect.top + shift;
    bottom = rect.bottom + shift;
    box = v.getBoundingClientRect();
  } catch {
    return false;
  }
  if (!box.height) return false;
  const faded = v.closest(".reader.has-fade");
  const percent = faded ? parseFloat(getComputedStyle(faded).getPropertyValue("--fade")) : 0;
  const fade = Number.isFinite(percent) ? (box.height * percent) / 100 : 0;
  if (top >= box.top + fade && bottom <= box.bottom - fade) return false;
  const delta = Math.round(top - (box.top + box.height / 3));
  if (!delta) return false;
  v.renderer.scrollByPixels(delta);
  return true;
}
