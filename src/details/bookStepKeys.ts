// Previous / next book from the keyboard, in Edit details and Find info online
// (embre, 26 December). Ctrl+← / Ctrl+→ moves the cursor a word at a time in a
// text box, so there it's left alone; it changes books only outside a text box.
// Alt+← / Alt+→ changes books anywhere in the window, typing or not, since Alt
// with an arrow does nothing in a Windows text box. On a Mac, ⌘ stands for
// Ctrl, and Option+arrow is the Mac's own word jump, so there it too waits
// until the cursor isn't in a text box.

/** An Apple keyboard (⌘ and Option), in the app or in a browser on a Mac, iPhone or iPad. */
export const appleKeys = typeof navigator !== "undefined" && /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent);

type StepKey = Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "target">;

const NOT_TEXT = new Set(["button", "checkbox", "radio", "range", "color", "file", "submit", "reset", "image", "hidden"]);

/** A place where the arrows move a text cursor. */
export function inTextBox(target: EventTarget | null): boolean {
  const el = target as Partial<HTMLElement> | null;
  if (!el) return false;
  if (el.isContentEditable === true) return true;
  if (el.tagName === "TEXTAREA") return true;
  if (el.tagName !== "INPUT") return false;
  const type = ((el as Partial<HTMLInputElement>).type ?? "text").toLowerCase();
  return !NOT_TEXT.has(type);
}

/** -1 for the book before, 1 for the book after, null when the key isn't one of ours. */
export function bookStep(e: StepKey, mac = appleKeys): -1 | 1 | null {
  if (e.shiftKey || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return null;
  const dir = e.key === "ArrowLeft" ? -1 : 1;
  const ctrl = mac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
  const typing = inTextBox(e.target);
  if (ctrl && !e.altKey) return typing ? null : dir;
  if (e.altKey && !e.ctrlKey && !e.metaKey) return mac && typing ? null : dir;
  return null;
}

/** The hover hint for the Previous / Next book buttons. */
export const bookStepHint = (dir: -1 | 1, mac = appleKeys) =>
  dir === -1 ? `Previous book (${mac ? "⌥←" : "Alt+←"})` : `Next book (${mac ? "⌥→" : "Alt+→"})`;
