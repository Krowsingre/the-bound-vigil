// Links in Scribe's previews (embre, 3 December). A preview frame may only
// show TBV's own pages, so a web link followed inside it showed Windows'
// "This content is blocked". Web links open in a Nexus tab instead, and links
// to places in the book jump there in the preview.

import { openInNexus } from "../browse/discoverQueue";

/**
 * Catches link clicks in a preview frame's page; call from the frame's onLoad.
 * `onPlace` moves to a place in the book where the frame pages itself (the
 * device previews turn whole pages); otherwise the frame scrolls to it.
 */
export function catchPreviewLinks(frame: HTMLIFrameElement | null, onPlace?: (place: Element) => void) {
  const doc = frame?.contentDocument;
  if (!doc || (doc as Document & { tbvLinks?: boolean }).tbvLinks) return;
  (doc as Document & { tbvLinks?: boolean }).tbvLinks = true;
  doc.addEventListener("click", (e) => {
    const link = (e.target as Element | null)?.closest?.("a[href]");
    if (!link) return;
    e.preventDefault();
    const href = link.getAttribute("href") ?? "";
    if (/^https?:\/\//i.test(href)) {
      openInNexus(href);
      return;
    }
    // A place in the book: "#note-3", or "chapter-2.xhtml#note-3" from the EPUB's own files.
    const id = decodeURIComponent(href.split("#")[1] ?? "");
    const place = id ? doc.getElementById(id) ?? doc.querySelector(`[name="${CSS.escape(id)}"]`) : null;
    if (!place) return;
    if (onPlace) onPlace(place);
    else place.scrollIntoView({ behavior: "smooth", block: "start" });
  });
}
