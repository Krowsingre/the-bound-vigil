// How every search box reads what's typed (embre, 18 December): each word is
// looked for on its own, and a match needs every word somewhere, so
// "sanderson white sand" finds the White Sand books (the author in one place,
// the series in another). "Words in quotes" stay together as one piece.
// The core does the same (search_terms in browse.rs).

/** What's typed as the pieces to look for, lowercased; empty when nothing was typed. */
export function searchTerms(text: string): string[] {
  const terms: string[] = [];
  text.split('"').forEach((part, i) => {
    if (i % 2 === 1) {
      // Inside quotes (an unclosed quote runs to the end).
      const phrase = part.split(/\s+/).filter(Boolean).join(" ").toLowerCase();
      if (phrase) terms.push(phrase);
    } else {
      terms.push(...part.split(/\s+/).filter(Boolean).map((w) => w.toLowerCase()));
    }
  });
  return terms;
}

/** Whether every piece is found in at least one of the texts (true when there are no pieces). */
export function matchesTerms(terms: string[], ...texts: (string | null | undefined)[]): boolean {
  if (!terms.length) return true;
  const text = texts.filter((t): t is string => !!t).join("\n").toLowerCase();
  return terms.every((t) => text.includes(t));
}
