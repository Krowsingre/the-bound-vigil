// A book's covers on its Book details page (embre, 2 December): variant
// covers to switch between with the arrows beside the cover, and for an
// omnibus, the books inside it, ticked off as they're read, each with covers
// of its own. The cover shown follows the book inside being read. See
// crates/tbv-core/src/covers.rs.

import { useRef, useState } from "react";
import { api } from "../api";
import type { BookCoverChoice, BookCoverGroup, BookCovers, BookPreview } from "../api/types";
import { BookCover } from "../components/BookCover";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { StarRating } from "../components/StarRating";
import { Menu, type MenuEntry } from "../components/Menu";
import { holdForMenu } from "../components/ContextMenu";
import { previewCover } from "../components/CoverPreview";
import { CoverZoom } from "../components/CoverZoom";
import { useToast } from "../components/Toast";
import { OnlineCovers } from "./OnlineCovers";
import { Dialog } from "../components/Dialog";
import { BookPicker } from "../components/BookPicker";
import { isWeb } from "../api";

/** The group whose covers show now: the book inside being read, else the book itself. */
export function shownGroup(covers: BookCovers): BookCoverGroup | undefined {
  const current = covers.groups.find((g) => g.part === covers.current);
  return current?.covers.length ? current : covers.groups.find((g) => g.part === "");
}

const chosenOf = (group: BookCoverGroup | undefined) => group?.covers.find((c) => c.chosen) ?? group?.covers[0];

/** The big cover, with arrows (and a swipe on touch screens) through the covers of the group showing. */
export function CoverWithArrows({
  book,
  covers,
  onExpand,
  onChanged,
}: {
  book: BookPreview;
  covers: BookCovers | null;
  onExpand?: (url: string) => void;
  onChanged: () => void;
}) {
  const toast = useToast();
  const group = covers ? shownGroup(covers) : undefined;
  const list = group?.covers.filter((c) => c.path) ?? [];
  const chosen = chosenOf(group);
  const at = Math.max(0, list.findIndex((c) => c.id === chosen?.id));
  const step = (by: number) => {
    if (list.length < 2) return;
    const next = list[(at + by + list.length) % list.length];
    api.chooseBookCover(book.id, next.id).then(onChanged, (e: unknown) => toast(`Couldn't change the cover: ${String(e)}`));
  };
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const part = covers?.omnibus?.parts.find((p) => p.part === covers.current);
  const shown = { ...book, coverPath: chosen?.path ?? book.coverPath };
  return (
    <div
      className="cover-switch"
      onPointerDown={(e) => {
        if (e.pointerType !== "mouse") swipe.current = { x: e.clientX, y: e.clientY };
      }}
      onPointerUp={(e) => {
        const from = swipe.current;
        swipe.current = null;
        if (!from) return;
        const dx = e.clientX - from.x;
        if (Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(e.clientY - from.y) * 1.5) step(dx < 0 ? 1 : -1);
      }}
    >
      <BookCover book={shown} size="l" onExpand={onExpand} />
      {part && covers?.omnibus && (
        <span className="cover-part-badge">
          Book {part.part} of {covers.omnibus.parts[covers.omnibus.parts.length - 1]?.part}
        </span>
      )}
      {list.length > 1 && (
        <>
          <button type="button" className="cover-arrow cover-arrow-prev" aria-label="Previous cover" title={`Previous cover (${at + 1} of ${list.length})`} onClick={() => step(-1)}>
            <Icon name="chevronLeft" size={18} />
          </button>
          <button type="button" className="cover-arrow cover-arrow-next" aria-label="Next cover" title={`Next cover (${at + 1} of ${list.length})`} onClick={() => step(1)}>
            <Icon name="chevronRight" size={18} />
          </button>
          <span className="cover-count" aria-live="polite">
            {at + 1} of {list.length}
          </span>
        </>
      )}
    </div>
  );
}

function CoverTile({ bookId, cover, alone, onChanged, onRename }: { bookId: string; cover: BookCoverChoice; /** The only cover in its group. */ alone: boolean; onChanged: () => void; onRename: (c: BookCoverChoice) => void }) {
  const toast = useToast();
  const choose = () => api.chooseBookCover(bookId, cover.id).then(onChanged, (e: unknown) => toast(`Couldn't change the cover: ${String(e)}`));
  const options: MenuEntry[] = [
    { label: "Show this cover", icon: "check", disabled: cover.chosen, onSelect: () => void choose() },
    ...(cover.original ? [] : [{ label: "Rename…", icon: "edit" as const, onSelect: () => onRename(cover) }]),
    "divider",
    {
      label: "Remove",
      icon: "trash",
      hint: cover.original ? "Reset to the file's details brings it back" : undefined,
      danger: true,
      onSelect: () => api.removeBookCover(bookId, cover.id).then(onChanged, (e: unknown) => toast(`Couldn't remove it: ${String(e)}`)),
    },
  ];
  const removable = !cover.original || !alone;
  // Right-click: TBV's menu, never the system's image menu (embre, 3 December).
  const held = (): MenuEntry[] => [
    ...(cover.path ? [{ label: "View large", icon: "focus" as const, onSelect: () => previewCover(api.coverUrl(cover.path!), cover.label || "Cover") }] : []),
    ...(removable ? options : [{ label: "Show this cover", icon: "check" as const, disabled: cover.chosen, onSelect: () => void choose() }]),
  ];
  return (
    <div className={`cover-tile${cover.chosen ? " is-chosen" : ""}`} {...holdForMenu(cover.label || "Cover", held)}>
      <button type="button" className="cover-tile-pick" aria-pressed={cover.chosen} title={cover.chosen ? "Showing" : "Show this cover"} onClick={choose}>
        {cover.path ? <img src={api.coverUrl(cover.path)} alt="" draggable={false} /> : <span className="cover-tile-wait">On its way</span>}
        {cover.chosen && (
          <span className="cover-tile-tick">
            <Icon name="check" size={12} label="Showing" />
          </span>
        )}
      </button>
      {/* View large in sight, not only on right-click (embre, 10 December). */}
      {cover.path && <CoverZoom book={{ title: cover.label || "Cover", coverPath: cover.path }} />}
      <div className="cover-tile-foot">
        <span className="cover-tile-label" title={cover.label}>
          {cover.label || "Cover"}
        </span>
        {/* The original can be removed too, while there's another (embre, 2 December). */}
        {removable && (
          <Menu
            label={`Options for ${cover.label || "this cover"}`}
            className="icon-btn cover-tile-more"
            trigger={<Icon name="more" size={14} />}
            items={options}
          />
        )}
      </div>
    </div>
  );
}

/** The Covers section: every group's covers, to show one, add more, rename or remove. */
export function CoversSection({ book, covers, onChanged }: { book: BookPreview; covers: BookCovers; onChanged: () => void }) {
  const toast = useToast();
  const [renaming, setRenaming] = useState<{ cover: BookCoverChoice; name: string } | null>(null);
  const [filling, setFilling] = useState(false);
  /** The group a cover is being copied into from another book. */
  const [copyingTo, setCopyingTo] = useState<string | null>(null);
  const copyFrom = (part: string, from: BookPreview) => {
    setCopyingTo(null);
    api.keepCoverFrom(book.id, from.id, from.title, part).then(
      () => {
        toast(`Copied the cover of ${from.title}. Switch to it with the arrows beside the cover.`);
        onChanged();
      },
      (e: unknown) => toast(`Couldn't copy that cover: ${String(e).replace(/^Error: /, "")}`),
    );
  };
  const add = (part: string) =>
    api.addBookCoverFromDevice(book.id, part).then(
      (added) => added && onChanged(),
      (e: unknown) => toast(`Couldn't add that picture: ${String(e)}`),
    );
  const fill = () => {
    setFilling(true);
    api.fillOmnibusCovers(book.id).then(
      (n) => {
        setFilling(false);
        toast(n ? `${n} ${n === 1 ? "cover" : "covers"} copied in.` : "No more covers to copy in: none of your copies or the series list has one for the books still without.");
        onChanged();
      },
      (e: unknown) => {
        setFilling(false);
        toast(`Couldn't copy the covers: ${String(e)}`);
      },
    );
  };
  const omnibus = covers.omnibus;
  return (
    <section className="details-section covers-section">
      <h2>Covers</h2>
      <p className="muted covers-lede">
        {omnibus
          ? "The omnibus shows the cover of the book you're reading. Each book inside can have covers of its own; the arrows beside the cover switch between them."
          : "Keep variant covers here and switch between them with the arrows beside the cover."}
      </p>
      {omnibus && (
        <button type="button" className="btn btn-quiet covers-fill" disabled={filling} onClick={fill}>
          <Icon name="copy" size={16} /> {filling ? "Copying covers…" : "Copy covers from your books"}
        </button>
      )}
      {covers.groups.map((group) => {
        const part = omnibus?.parts.find((p) => p.part === group.part);
        return (
          <div key={group.part} className="covers-group">
            {omnibus && (
              <h3>
                {group.label}
                {part?.title ? <span className="muted"> · {part.title}</span> : null}
                {covers.current === group.part && group.part !== "" ? <span className="covers-reading">Reading now</span> : null}
              </h3>
            )}
            <div className="covers-row">
              {group.covers.map((c) => (
                <CoverTile key={c.id} bookId={book.id} cover={c} alone={group.covers.length === 1} onChanged={onChanged} onRename={(cover) => setRenaming({ cover, name: cover.label })} />
              ))}
              <button type="button" className="cover-tile-add" onClick={() => void add(group.part)}>
                <Icon name="plus" size={18} />
                <span>Add a cover</span>
              </button>
              {!isWeb && (
                <button type="button" className="cover-tile-add" onClick={() => setCopyingTo(group.part)}>
                  <Icon name="copy" size={18} />
                  <span>From another book</span>
                </button>
              )}
            </div>
            {group.part !== "" && !group.covers.length && <p className="muted covers-none">No cover yet. The omnibus's own shows while you read it.</p>}
          </div>
        );
      })}
      <OnlineCovers key={book.id} book={book} covers={covers} onChanged={onChanged} />
      {copyingTo !== null && (
        <Dialog className="dialog copy-cover-dialog" aria-label="Copy a cover from another book" onClose={() => setCopyingTo(null)}>
          <h2>Copy a cover from another book</h2>
          <p className="muted">The cover that book shows is added here as a variant. Its own stays as it is.</p>
          <BookPicker except={book.id} withCover placeholder="Which book's cover?" onPick={(from) => copyFrom(copyingTo, from)} />
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setCopyingTo(null)}>
              Cancel
            </button>
          </div>
        </Dialog>
      )}
      {renaming && (
        <ConfirmDialog
          title="Rename cover"
          body={
            <input
              className="input"
              autoFocus
              value={renaming.name}
              maxLength={60}
              aria-label="Cover name"
              placeholder="Variant B, 1:25 incentive…"
              onChange={(e) => setRenaming({ ...renaming, name: e.target.value })}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  const { cover, name } = renaming;
                  setRenaming(null);
                  void api.renameBookCover(cover.id, name).then(onChanged);
                }
              }}
            />
          }
          confirm="Rename"
          onCancel={() => setRenaming(null)}
          onConfirm={() => {
            const { cover, name } = renaming;
            setRenaming(null);
            api.renameBookCover(cover.id, name).then(onChanged, (e: unknown) => toast(`Couldn't rename it: ${String(e)}`));
          }}
        />
      )}
    </section>
  );
}

function PartRating({ bookId, part, rating, onChanged }: { bookId: string; part: string; rating: number | null; onChanged: () => void }) {
  const toast = useToast();
  const saves = useRef(Promise.resolve());
  const latest = useRef(0);
  const [reset, setReset] = useState(0);
  const change = (stars: number | null) => {
    const request = ++latest.current;
    // Keep rapid changes to this part in order without delaying another part.
    saves.current = saves.current.then(() => api.setOmnibusPartRating(bookId, part, stars)).then(
      () => { if (latest.current === request) onChanged(); },
      (err: unknown) => {
        if (latest.current !== request) return;
        setReset((n) => n + 1);
        onChanged();
        toast(`Couldn't rate book ${part}: ${String(err)}`);
      },
    );
  };
  return <StarRating key={reset} value={rating} label={`Your rating for Book ${part}`} size={16} onChange={change} />;
}

/** For an omnibus: the books inside, ticked and rated on their own, with where each starts. */
export function BooksInside({ book, covers, onChanged, hidePictures }: { book: BookPreview; covers: BookCovers; onChanged: () => void; /** Hide covers is on. */ hidePictures: boolean }) {
  const toast = useToast();
  const omnibus = covers.omnibus;
  if (!omnibus) return null;
  const read = omnibus.parts.filter((p) => p.done).length;
  return (
    <section className="details-section omnibus-section">
      <h2>
        Books inside <span className="details-origin">{read} of {omnibus.parts.length} read</span>
      </h2>
      <p className="muted covers-lede">Tick each book off as you finish it. TBV ticks them too as you read on into the next one.</p>
      <ul className="omnibus-parts">
        {omnibus.parts.map((p) => {
          const group = covers.groups.find((g) => g.part === p.part);
          const picture = chosenOf(group)?.path;
          const fixed = p.doneBy === "own copy" || p.doneBy === "whole book";
          return (
            <li key={p.part} className={`omnibus-part${covers.current === p.part ? " is-current" : ""}`}>
              <label className="omnibus-tick" title={fixed ? (p.doneBy === "own copy" ? "Finished as its own book" : "The whole omnibus is finished") : undefined}>
                <input
                  type="checkbox"
                  checked={p.done}
                  disabled={fixed}
                  onChange={(e) =>
                    api.setOmnibusPartDone(book.id, p.part, e.target.checked).then(onChanged, (err: unknown) => toast(`Couldn't change it: ${String(err)}`))
                  }
                />
              </label>
              <span className="omnibus-thumb">
                {picture && !hidePictures ? <img src={api.coverUrl(picture)} alt="" draggable={false} /> : <Icon name="bookClosed" size={18} />}
              </span>
              <span className="omnibus-name">
                <span>
                  Book {p.part}
                  {p.title ? <span className="muted"> · {p.title}</span> : null}
                </span>
                <span className="omnibus-note muted">
                  {covers.current === p.part ? "Reading now" : p.doneBy === "own copy" ? "Finished as its own book" : p.doneBy === "whole book" ? "Finished" : p.done ? "Finished" : "Not finished yet"}
                </span>
                <PartRating key={book.id} bookId={book.id} part={p.part} rating={p.rating} onChanged={onChanged} />
              </span>
              <span className="omnibus-start">
                {omnibus.contents.length ? (
                  <select
                    className="settings-select"
                    aria-label={`Where book ${p.part} starts`}
                    value={p.start == null ? "" : String(omnibus.contents.findIndex((c) => Math.abs(c.fraction - (p.start ?? -1)) < 1e-6 && c.label === p.startLabel))}
                    onChange={(e) => {
                      const entry = e.target.value === "" ? null : omnibus.contents[Number(e.target.value)];
                      api.setOmnibusPartStart(book.id, p.part, entry?.fraction ?? null, entry?.label ?? "").then(onChanged, (err: unknown) => toast(`Couldn't change it: ${String(err)}`));
                    }}
                  >
                    <option value="">Starts: not found yet</option>
                    {omnibus.contents.map((c, i) => (
                      <option key={i} value={i}>
                        Starts at {c.label}
                      </option>
                    ))}
                  </select>
                ) : p.startLabel ? (
                  <span className="muted">Starts at {p.startLabel}</span>
                ) : null}
              </span>
            </li>
          );
        })}
      </ul>
      {!omnibus.contents.length && <p className="muted covers-none">Open the omnibus once on this device to find where each book starts.</p>}
    </section>
  );
}
