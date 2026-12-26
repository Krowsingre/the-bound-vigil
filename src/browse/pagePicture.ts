// Pictures from web pages (Extract metadata's covers, Set as book cover):
// fetched by TBV's core, which checks the address and that it really is a
// picture, then shown here from memory, since TBV's own window only loads
// pictures from the services it knows. Their shape is measured so wide ones
// (banners, logos) can be left out of automatic picks.

import { api } from "../api";

export interface PagePicture {
  url: string;
  /** The page it was on. */
  page: string;
  bytes: Uint8Array;
  /** A blob: address to show it with; let go with `URL.revokeObjectURL`. */
  src: string;
  width: number;
  height: number;
}

export async function loadPagePicture(url: string, page: string): Promise<PagePicture> {
  if (!api.pagePicture) throw new Error("Pictures from web pages are fetched in the TBV app.");
  const bytes = await api.pagePicture(url, page);
  const src = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const img = new Image();
  img.src = src;
  try {
    await img.decode();
  } catch {
    URL.revokeObjectURL(src);
    throw new Error("That picture couldn't be shown.");
  }
  return { url, page, bytes, src, width: img.naturalWidth, height: img.naturalHeight };
}

/** Wider than tall: a banner or logo, not a cover. Square (audiobooks) is fine. */
export const isWide = (p: Pick<PagePicture, "width" | "height">) => p.width > p.height;

/** "From inkwell-ember.example", as the book's Covers section names it. */
export function fromSite(page: string): string {
  try {
    return `From ${new URL(page).hostname.replace(/^www\./, "")}`;
  } catch {
    return "From a web page";
  }
}
