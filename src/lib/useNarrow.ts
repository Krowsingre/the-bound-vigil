import { useEffect, useState } from "react";

/**
 * Where the layout folds into one column with the menu of pages sliding in (see styles/web.css):
 * phones held either way, and a tablet held upright. A tablet held sideways (an iPad, or the Duo
 * open) has the computer's layout, sidebar and all (embre, confirmed 3 December). A phone held
 * sideways is short, whatever its width, so it stays a phone. The style sheets repeat these lines.
 */
export const NARROW = "(max-width: 760px), (pointer: coarse) and (max-width: 1400px) and (orientation: portrait), (pointer: coarse) and (max-height: 600px)";

/** iPhone, portrait iPad and a Duo that's closed or upright (embre, 20 November): Covers is an on/off
 *  button and the list is just names. An iPad or open Duo on its side works like a computer here;
 *  a phone on its side is short, so it stays a phone. */
export const PHONE_LIST = "(max-width: 760px), (pointer: coarse) and (max-width: 1400px) and (orientation: portrait), (pointer: coarse) and (max-height: 600px)";

/**
 * The reader's own: phones, and tablets held upright, read as on a phone; a
 * tablet held sideways gets the computer's reader (embre, 18 November). A phone
 * held sideways is short, whatever its width, so it stays a phone.
 */
export const READER_NARROW = "(max-width: 760px), (pointer: coarse) and (max-width: 1400px) and (orientation: portrait), (pointer: coarse) and (max-height: 600px)";

/**
 * A phone held sideways: short, with a touch screen. It keeps the phone's menu of pages, but
 * Sanctum and Archive lay out for the width (embre's concepts, 18 December). Phones only:
 * a tablet held sideways is taller than this and has the computer's layout.
 */
export const PHONE_SIDEWAYS = "(pointer: coarse) and (orientation: landscape) and (max-height: 600px)";

export const isNarrow = () => typeof matchMedia === "function" && matchMedia(NARROW).matches;

/** Whether the screen is phone-sized, following it as it turns or resizes. */
export function useNarrow(query: string = NARROW): boolean {
  const [narrow, setNarrow] = useState(() => typeof matchMedia === "function" && matchMedia(query).matches);
  useEffect(() => {
    if (typeof matchMedia !== "function") return;
    const watched = matchMedia(query);
    const change = () => setNarrow(watched.matches);
    change();
    watched.addEventListener("change", change);
    return () => watched.removeEventListener("change", change);
  }, [query]);
  return narrow;
}

/**
 * Nexus's toolbar: the phone's row under the address on phones, on an iPad held
 * upright and on the Duo folded; the computer's bar on a computer, on an iPad
 * held sideways and on the Duo open (embre, 19 November). The same lines as
 * the reader's.
 */
export const BROWSER_NARROW = READER_NARROW;

/**
 * An iPhone (or other phone) held upright. embre's phone redesign of 30 December
 * (Archive, Compendium, a book's page) is for this alone: an upright iPad keeps
 * the narrow layout it has, and a phone on its side keeps its own.
 */
export const IPHONE = "(max-width: 600px) and (pointer: coarse) and (orientation: portrait)";
export const useIPhone = () => useNarrow(IPHONE);
/** The same, read once (for menus built when they open). */
export const isIPhoneNow = () => typeof matchMedia === "function" && matchMedia(IPHONE).matches;
