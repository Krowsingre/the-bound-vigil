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
    const tts: SectionSpeech = new TTS(doc, textWalker, (r: Range) => { range = r; }, "sentence");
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
