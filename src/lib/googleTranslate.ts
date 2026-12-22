/** Google Translate for the words, into the language TBV's device is set to. */
export function googleTranslate(words: string): string {
  const to = (typeof navigator !== "undefined" ? navigator.language : "en").split("-")[0] || "en";
  return `https://translate.google.com/?sl=auto&tl=${encodeURIComponent(to)}&text=${encodeURIComponent(words)}&op=translate`;
}
