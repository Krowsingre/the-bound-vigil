// What someone typed into a box that takes a website's address. A browser's
// address bar opens "welib.org" without anyone typing https://, so every box in
// TBV that takes an address does the same (embre, 22 December).

/**
 * The whole address for what was typed ("welib.org" → "https://welib.org"),
 * or null when it isn't a website: words, a space, another kind of link, or a
 * name with no dot in its site part ("localhost" is the one exception).
 */
export function webAddress(typed: string | null | undefined, scheme: "https" | "http" = "https"): string | null {
  const text = (typed ?? "").trim();
  if (!text || /\s/.test(text)) return null;
  const whole = /^https?:\/\//i.test(text);
  if (!whole && /^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return null;
  const address = whole ? text : `${scheme}://${text}`;
  try {
    const host = new URL(address).hostname;
    const site = host === "localhost" || host.startsWith("[") || (host.includes(".") && !host.startsWith(".") && !host.endsWith("."));
    return site ? address : null;
  } catch {
    return null;
  }
}

/** The message a box shows when what was typed isn't a website's address. */
export const NOT_AN_ADDRESS = "That isn't a web address. Type one like welib.org or https://welib.org.";
