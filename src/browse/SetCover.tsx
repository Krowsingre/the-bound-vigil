// Nexus › right-click a picture › Set as book cover (embre, 26 December; the
// computer only). A book that already has a cover shows the two side by side
// before it's replaced; the old one stays in the book's Covers section.

import type { BookPreview } from "../api/types";
import { ZoomCover } from "../components/CoverZoom";
import { Dialog } from "../components/Dialog";
import type { PagePicture } from "./pagePicture";

export function SetCoverConfirm({ book, picture, onUse, onClose }: { book: BookPreview; picture: PagePicture; onUse: () => void; onClose: () => void }) {
  return (
    <Dialog className="dialog set-cover" aria-label="Set as book cover" onClose={onClose}>
      <div className="details-head">
        <h2>Set as book cover</h2>
      </div>
      <p className="muted add-dialog-book">{book.title}. The cover it has now stays in its Covers section.</p>
      <div className="set-cover-pair">
        <figure>
          <ZoomCover book={book} size="m" />
          <figcaption className="muted">Now</figcaption>
        </figure>
        <figure>
          <img className="set-cover-new" src={picture.src} alt="" />
          <figcaption className="muted">New</figcaption>
        </figure>
      </div>
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={onUse}>
          Use as cover
        </button>
      </div>
    </Dialog>
  );
}
