import { useState } from "react";
import { api } from "../api";
import type { BookPreview } from "../api/types";
import { useCoverOnView } from "../lib/coverOnView";
import { authorLine, hashOf } from "../lib/format";
import { isAudio, isDocument } from "../lib/queryBooks";
import { Icon } from "./Icon";

// Muted cloth tones for books that ship without cover art.
export const CLOTH = ["#2f3a44", "#3d3a33", "#33403a", "#41323a", "#2e3540", "#463c2e"];

type CoverBook = Pick<BookPreview, "id" | "title" | "authors" | "coverPath"> & Partial<Pick<BookPreview, "availability" | "format" | "paired" | "pairInStep" | "audioType" | "status">>;

export function BookCover({ book, size = "m", onExpand, seriesCount, seriesPublished }: { book: CoverBook; size?: "s" | "m" | "l"; onExpand?: (url: string) => void; seriesCount?: number; seriesPublished?: number }) {
  // The kept cover file that wouldn't load, and whether a fetched one didn't.
  const [storedFailed, setStoredFailed] = useState<string | null>(null);
  const [fetchedFailed, setFetchedFailed] = useState(false);
  const [element, setElement] = useState<HTMLDivElement | null>(null);
  // A cover this device keeps, unless its file has gone: on iPhone covers
  // live in the app's cache, which iOS clears when room runs short, while
  // the library still names them (embre, 18 December: most covers blank).
  const stored = book.coverPath && book.coverPath !== storedFailed ? book.coverPath : null;
  // Otherwise it comes down from the cloud when it's shown.
  const fetched = useCoverOnView(book.id, !!stored, element);
  const cover = stored ?? (fetchedFailed ? null : fetched);
  const morePublished = seriesCount !== undefined && seriesPublished !== undefined && seriesPublished > seriesCount;
  const seriesLabel = morePublished ? `${seriesCount} in your library · at least ${seriesPublished} published` : `${seriesCount} books in your library`;
  // One fetched again under the same name as the one that failed is a new file.
  const url = cover ? api.coverUrl(cover) : "";
  const src = url && !stored && storedFailed ? `${url}?again` : url;
  return (
    <div ref={setElement} className={`cover cover-${size}${book.format && isAudio(book.format) ? " cover-audio" : ""}`}>
      {/* Privacy mode shows this instead of the cover; the cover stays loaded underneath. */}
      <div className="cover-private" aria-hidden>
        <span className="cover-title">{book.title}</span>
        <span className="cover-author">{authorLine(book.authors, book.audioType)}</span>
      </div>
      {src ? (
        <img src={src} alt="" draggable={false} onError={() => (stored ? setStoredFailed(stored) : setFetchedFailed(true))} />
      ) : (
        <div className="cover-generated" style={{ background: CLOTH[hashOf(book.id) % CLOTH.length] }}>
          <span className="cover-title">{book.title}</span>
          <span className="cover-author">{authorLine(book.authors, book.audioType)}</span>
        </div>
      )}
      {/* A finished book keeps a bookmark ribbon in it (embre, 6 December). A
          stack's cover is one of its books, so a stack never shows it. */}
      {book.status === "read" && seriesCount === undefined && <span className="cover-finished" title="Finished" role="img" aria-label="Finished" />}
      {src && onExpand && (
        <button
          type="button"
          className="cover-expand"
          aria-label={"Expand cover for " + book.title}
          // Seeing the cover never also chooses the row it's in.
          onClick={(e) => {
            e.stopPropagation();
            onExpand(src);
          }}
          onPointerDown={(e) => e.stopPropagation()}
        />
      )}
      {book.paired && book.format && (
        <span
          className={`cover-pair${book.pairInStep === true ? " is-in-step" : book.pairInStep === false ? " is-apart" : ""}`}
          title={
            (isAudio(book.format) ? "Its ebook is in your library" : "Its audiobook is in your library") +
            (book.pairInStep === true ? ". Both are at the same place." : book.pairInStep === false ? ". They're at different places." : "")
          }
        >
          <Icon name={isAudio(book.format) ? "library" : "headphones"} size={12} label={isAudio(book.format) ? "Has its ebook" : "Has its audiobook"} />
        </span>
      )}
      {book.format && isDocument(book.format) && (
        <span className="cover-doc" title={`A document (${book.format.toUpperCase()})`}>
          <Icon name="file" size={12} /> {book.format.toUpperCase()}
        </span>
      )}
      {book.availability === "cloud" && (
        <span className="cover-badge" title="In your library, not downloaded to this device">
          <Icon name="cloud" size={14} label="In the cloud" />
        </span>
      )}
      {seriesCount !== undefined && <span className={`cover-series-count${morePublished ? " has-more" : ""}`} title={seriesLabel} aria-label={seriesLabel}>{seriesCount}</span>}
      {book.availability === "missing" && (
        <span className="cover-badge cover-badge-warn" title="The file is missing from this device">
          <Icon name="warning" size={14} label="File missing" />
        </span>
      )}
    </div>
  );
}
