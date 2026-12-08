// The TTS iterator supplies its own segmentation callback.
export function textWalker<T>(
  root: Node | Range,
  segment: (
    strings: string[],
    range: (startIndex: number, startOffset: number, endIndex: number, endOffset: number) => Range,
  ) => Iterable<T>,
): Iterable<T>;
