// Seeing a cover large from a list where you're choosing or deciding
// something (embre, 10 December: "I should be able to click on the book
// covers here and have them expand"). Only on the computer layout for now,
// and never while covers are hidden for privacy. Covers whose click opens the
// book (shelves, the Archive, Sanctum) keep doing that.

import type { ComponentProps } from "react";
import type { BookPreview } from "../api/types";
import { api } from "../api";
import { useAppSettings } from "../settings/appSettings";
import { useNarrow } from "../lib/useNarrow";
import { previewCover } from "./CoverPreview";
import { Icon } from "./Icon";
import { BookCover } from "./BookCover";

/** Shows a cover large, or nothing to do on a phone-sized layout or with privacy on. */
export function useExpandCover(): ((src: string, title: string) => void) | undefined {
  const { privacy } = useAppSettings().settings;
  const narrow = useNarrow();
  return privacy.on || narrow ? undefined : (src, title) => previewCover(src, title);
}

/**
 * A small "view large" button for a cover that sits inside another button
 * (a list where clicking the row chooses it), so seeing the cover never
 * chooses anything. Its row needs `position: relative`.
 */
export function CoverZoom({ book, src: given }: { book: { title: string; coverPath?: BookPreview["coverPath"] }; /** A picture that isn't saved yet (an online cover). */ src?: string }) {
  const expand = useExpandCover();
  const src = given ?? (book.coverPath ? api.coverUrl(book.coverPath) : "");
  if (!expand || !src) return null;
  return (
    <button
      type="button"
      className="cover-zoom"
      aria-label={`View the cover of ${book.title} large`}
      title="View large"
      onClick={(e) => {
        e.preventDefault();
        e.stopPropagation();
        expand(src, book.title);
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <Icon name="focus" size={13} />
    </button>
  );
}

/** A cover in a list where the row isn't itself a button: its own corner button shows it large. */
export function ZoomCover(props: Omit<ComponentProps<typeof BookCover>, "onExpand">) {
  const expand = useExpandCover();
  return <BookCover {...props} onExpand={expand && ((src) => expand(src, props.book.title))} />;
}
