import type { MenuEntry, MenuItem } from "./Menu";

// Book and series menus put a capital on every word of their items (embre,
// 28 December): "Pin Book", "View Info", "Mark As". Short joining words keep a
// small letter inside an item ("Take Out of", "Pair with"), as titles do. Names
// carried in an item (a collection, an author, a series) are left exactly as
// they are: only the menu's own words change.

const SMALL = new Set(["a", "an", "and", "as", "at", "by", "for", "from", "in", "into", "of", "on", "or", "the", "to", "with"]);

/** The words of a menu's own wording, each capitalised (the first and last always). */
export function titleWords(words: string): string {
  const parts = words.split(" ");
  return parts
    .map((word, i) => {
      if (!word) return word;
      const bare = word.toLowerCase();
      const edge = i === 0 || i === parts.length - 1;
      if (!edge && SMALL.has(bare)) return bare;
      // "e-reader" → "E-Reader": each part of a joined word.
      return word.split("-").map((part) => (part ? part[0].toUpperCase() + part.slice(1) : part)).join("-");
    })
    .join(" ");
}

/**
 * The menus' own items. Anything else (an author's or a collection's name as
 * an item) is left exactly as it is.
 */
const OWN = new Set([
  "Read", "Listen", "View info", "Edit info", "Find info online…", "Find info online", "Split screen", "Reading tools",
  "Translate", "Pair with audiobook…", "Pair with an ebook or document…", "Share", "Send to e-reader…", "Send to e-reader",
  "Share with Grimoire…", "Share to Oathkin…", "Share to Oathkin", "Stop sharing", "Send to device",
  "Mark as", "Finished", "Unread", "Dropped", "Listened", "Unplayed", "Add to", "Favourites", "Queue Shelf", "Top five",
  "Collection…", "Set as compendium cover", "Go to", "Series", "Album", "Author", "Watch", "Watch book", "Stop watching book",
  "Watch author", "Stop watching author", "Watch series", "Stop watching series", "Hide", "Unhide", "Ignore author",
  "Stop ignoring author", "Audio type", "Audiobook", "Podcast", "Music", "Other", "Take out of its album",
  "Download", "Download again", "Stop download", "Remove download", "Delete…", "Delete", "Delete books…", "Delete songs…",
  "Pin Book", "Unpin Book", "Pin Series", "Unpin Series",
  "Open series page", "Open album page", "Add series to favourites", "Remove series from favourites",
  "Add to Top five", "Take out of Top five", "Choose stack cover", "Reset to automatic", "Tags", "Ungroup",
  "Find on device", "Approve", "Approve…", "Deny", "Find alike…", "Group as album",
]);

/** Items whose wording runs on into a name: only the wording before the name changes. */
const LEADS = ["Take out of ", "Stop watching ", "Stop ignoring ", "Watch ", "Find in ", "Author ("];

/** A book or series menu item's label, capitalised; names in or as an item are kept as they are. */
export function menuCase(label: string): string {
  if (OWN.has(label)) {
    // An ellipsis stays where it is.
    const dots = label.endsWith("…") ? "…" : "";
    return titleWords(dots ? label.slice(0, -1) : label) + dots;
  }
  for (const lead of LEADS) {
    // Cased as if the name were a word after it, so "Find in" keeps its small "in".
    if (label.startsWith(lead)) return titleWords(`${lead}x`).slice(0, -1) + label.slice(lead.length);
  }
  return label;
}

/** A whole menu, submenus too, with capitalised items. */
export function caseMenu<T extends MenuEntry>(entries: T[]): T[] {
  return entries.map((entry) => {
    if (typeof entry !== "object" || !("label" in entry)) return entry;
    const item = entry as MenuItem;
    return { ...item, label: menuCase(item.label), ...(item.submenu ? { submenu: caseMenu(item.submenu) } : {}) } as T;
  });
}
