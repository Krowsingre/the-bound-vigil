// A cover shown large, in its own colours, over the page; a click anywhere or
// Escape closes it (embre, 3 December). Book details' cover and books missing
// from the library open it.
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

let show: ((cover: { src: string; title: string } | null) => void) | null = null;
let opener: HTMLElement | null = null;

/** Shows `src` large; the same cover again closes it. */
export function previewCover(src: string | null | undefined, title: string) {
  if (src) show?.({ src, title });
}

export function CoverPreviewHost() {
  const [cover, setCover] = useState<{ src: string; title: string } | null>(null);
  useEffect(() => {
    show = (next) => {
      // Focus goes back where it was when the cover closes (keyboard users).
      if (next && document.activeElement instanceof HTMLElement) opener = document.activeElement;
      setCover((now) => (now && next && now.src === next.src ? null : next));
    };
    return () => {
      show = null;
    };
  }, []);
  if (!cover) return null;
  const close = () => {
    setCover(null);
    const back = opener;
    opener = null;
    if (back?.isConnected) window.setTimeout(() => back.focus({ preventScroll: true }), 0);
  };
  return createPortal(
    <div
      className="dialog-backdrop book-cover-preview"
      role="dialog"
      aria-modal="true"
      aria-label={"Cover for " + cover.title}
      onPointerDown={(event) => event.target === event.currentTarget && close()}
      onKeyDown={(event) => event.key === "Escape" && close()}
    >
      <button type="button" autoFocus aria-label="Close cover preview" onClick={close}>
        <img src={cover.src} alt={cover.title} />
      </button>
    </div>,
    document.body,
  );
}
