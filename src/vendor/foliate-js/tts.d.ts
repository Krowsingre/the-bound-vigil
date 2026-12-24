import type { TTS as SpeechIterator } from "./view.js";
import type { textWalker } from "./text-walker.js";

export const TTS: new (
  doc: Document,
  walk: typeof textWalker,
  highlight: (range: Range) => void,
  granularity: "word" | "sentence",
  /** The book's language, used where a chapter has no language label. */
  lang?: string | null,
) => SpeechIterator;
