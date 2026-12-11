import { useEffect, useMemo, useRef, useState } from "react";
import { api, isApp } from "../api";
import type { CollectionKind, CollectionRules, CollectionSummary, CoverRef } from "../api/types";
import { BookCover } from "../components/BookCover";
import { CoverZoom } from "../components/CoverZoom";
import { Icon } from "../components/Icon";
import { Badge, BADGE_NAMES } from "./badges";
import { CollectionPicture } from "./CollectionCards";
import { GALLERY, galleryName, galleryUrl } from "./gallery";
import { newRule, usable } from "./rules";
import { RulesEditor } from "./RulesEditor";
import { Dialog } from "../components/Dialog";
import { NARROW, useNarrow } from "../lib/useNarrow";
import { coverPickOf, drawCovers, MOST_COVERS, setCoverPick, type CoverPick } from "./coverPicks";
import { pictureUrl } from "./collectionInfo";

type PictureTab = "gallery" | "covers" | "computer";
/** Book covers shown at once in the Cover tab; more on asking (embre, 11 December). */
const COVERS_AT_ONCE = 60;

/** What the picture will be once saved. `file` asks for one after saving a new collection. */
/** A picture already in TBV, or one picked on the computer that is copied in on Save. */
type PictureChoice = { picture: string | null; picturePath: string | null } | { file: string };

/**
 * Making a new collection or changing one: name, description, type, badge,
 * picture and pinning. A shelf keeps its name and type.
 */
export function CollectionEditor({
  collection,
  books,
  addBookIds = [],
  onSaved,
  onCancel,
  startByRules = false,
  devices = [],
}: {
  /** A new smart list: rules from the start (embre, 11 December). */
  startByRules?: boolean;
  /** Other computers and phones, for the "Downloaded on" rule. */
  devices?: { id: string; name: string }[];
  collection?: CollectionSummary;
  /** The collection's books, for using one of their covers as the picture. */
  books: CoverRef[];
  /** Books to put in a new collection straight away. */
  addBookIds?: string[];
  onSaved: (saved: CollectionSummary) => void;
  onCancel: () => void;
}) {
  const shelf = collection?.kind === "shelf";
  const [name, setName] = useState(collection?.name ?? "");
  const [description, setDescription] = useState(collection?.description ?? "");
  const [kind, setKind] = useState<CollectionKind>(collection?.kind ?? "collection");
  const [badge, setBadge] = useState<string | null>(collection?.badge ?? null);
  const [pinned, setPinned] = useState(collection?.pinned ?? false);
  // Kept while switching to "by hand" and back, so nothing typed is lost.
  const [rules, setRules] = useState<CollectionRules>(collection?.rules ?? { any: false, rules: [newRule()] });
  const [byRules, setByRules] = useState(collection ? !!collection.rules : startByRules);
  const [picture, setPicture] = useState<PictureChoice>({
    picture: collection?.picture ?? null,
    picturePath: collection?.picturePath ?? null,
  });
  const [tab, setTab] = useState<PictureTab>(() =>
    // A phone keeps its old start; a computer's Cover tab opens on what's chosen now (embre, 11 December).
    typeof matchMedia === "function" && matchMedia(NARROW).matches
      ? collection?.picture?.startsWith("cover:") ? "covers" : "gallery"
      : collection?.picture?.startsWith("gallery:") ? "gallery" : collection?.picture?.startsWith("picture:") ? "computer" : "covers",
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  // On a computer (embre, 11 December): Details | Cover, and up to three covers chosen.
  const narrow = useNarrow();
  const [editorTab, setEditorTab] = useState<"details" | "cover">("details");
  const [coverMode, setCoverMode] = useState<"covers" | "picture">(collection?.picture ? "picture" : "covers");
  const [picks, setPicks] = useState<CoverPick | null>(() => (collection ? (coverPickOf({ kind: "collection", id: collection.id }) ?? null) : null));
  const [picksChanged, setPicksChanged] = useState(false);
  const [find, setFind] = useState("");
  const [showing, setShowing] = useState(COVERS_AT_ONCE);
  const choosePicks = (next: CoverPick | null) => {
    setCoverMode("covers");
    setPicks(next);
    setPicksChanged(true);
  };
  /** A book clicked: chosen, or taken off again; a fourth takes the last one's place. */
  const pickBook = (id: string) => {
    const list = Array.isArray(picks) ? picks : [];
    if (list.includes(id)) choosePicks(list.filter((x) => x !== id));
    else choosePicks(list.length >= MOST_COVERS ? [...list.slice(0, MOST_COVERS - 1), id] : [...list, id]);
  };
  const randomDraw = useMemo(() => drawCovers(books), [books]);

  useEffect(() => {
    if (!shelf) nameRef.current?.focus();
  }, [shelf]);

  const chooseFile = async () => {
    if (!isApp) return setError("Choosing a picture from your computer works in the desktop app.");
    try {
      const file = await api.pickCollectionPicture();
      if (file) {
        setPicture({ file });
        setCoverMode("picture");
      }
    } catch (e) {
      setError(`That picture couldn't be used: ${String(e)}`);
    }
  };

  const save = async () => {
    if (!shelf && !name.trim()) return setError("Give the collection a name.");
    setBusy(true);
    setError(null);
    const ready = { ...rules, rules: rules.rules.filter(usable) };
    if (byRules && !ready.rules.length) return setError("Finish at least one rule, or choose books by hand.");
    const input = {
      name,
      description: description.trim() || null,
      kind: byRules ? ("collection" as const) : kind,
      badge,
      pinned,
      rules: byRules ? ready : null,
    };
    try {
      let saved = collection ? await api.updateCollection(collection.id, input) : await api.createCollection(input);
      if (!collection && addBookIds.length && !byRules) await api.addToCollection(saved.id, addBookIds);
      if (!narrow && coverMode === "covers") {
        // Covers instead of a picture: the picture goes, and the covers chosen are kept.
        if (saved.picture) saved = await api.setCollectionPicture(saved.id, null);
        if (picksChanged) setCoverPick({ kind: "collection", id: saved.id }, Array.isArray(picks) && !picks.length ? null : picks);
      } else if ("file" in picture) saved = await api.setCollectionPictureFile(saved.id, picture.file);
      else if (picture.picture !== saved.picture) saved = await api.setCollectionPicture(saved.id, picture.picture);
      onSaved(saved);
    } catch (e) {
      setError(String(e));
      setBusy(false);
    }
  };

  const shown = "file" in picture ? { picture: null, picturePath: null } : picture;
  const preview = { id: collection?.id ?? "new", covers: books.slice(0, 3), ...shown };
  const current = "file" in picture ? null : picture.picture;
  // A picture chosen before the paintings arrived shows as the one standing in for it.
  const currentGallery = current?.startsWith("gallery:") ? `gallery:${galleryName(current.slice("gallery:".length))}` : null;
  const title = collection ? `Edit ${shelf ? "shelf" : kind === "reading_list" ? "reading list" : "collection"}` : "New collection";

  if (!narrow) {
    const found = find.trim().toLowerCase();
    const matching = found ? books.filter((b) => [b.title, ...b.authors].some((t) => t.toLowerCase().includes(found))) : books;
    const chosenList = Array.isArray(picks) ? picks : [];
    const chosenCovers = chosenList.flatMap((id) => books.filter((b) => b.id === id));
    const previewCovers = picks === "random" ? randomDraw : picks === "none" ? [] : picks === null ? books.slice(0, MOST_COVERS) : chosenCovers;
    const ownPicture = "file" in picture ? null : picture.picture;
    const pictureSrc = "file" in picture ? null : pictureUrl({ picture: ownPicture, picturePath: picture.picturePath }, "square");
    const caption =
      coverMode === "picture"
        ? "file" in picture ? `Picked ${picture.file.split(/[\\/]/).pop()}. It's used when you save.` : ownPicture ? "A picture instead of covers" : "No picture chosen"
        : picks === "random" ? "Random covers from its books, new each time"
        : picks === "none" ? "No covers"
        : picks === null ? "Its first three books"
        : `${chosenList.length} of ${MOST_COVERS} selected · the first is the one Sanctum shows`;
    const detailsTab = (
      <>
        <label className="field">
          <span>Name</span>
          <input ref={nameRef} value={name} maxLength={80} disabled={shelf} onChange={(e) => setName(e.target.value)} placeholder="Winter reading, Gothic, Book club…" />
          {shelf && <small className="muted">The built-in shelves keep their names.</small>}
        </label>
        {!shelf && (
          <>
            <label className="field">
              <span>Description</span>
              <textarea value={description} maxLength={600} rows={2} onChange={(e) => setDescription(e.target.value)} placeholder="Optional. A line about what belongs here." />
            </label>
            <fieldset className="field">
              <legend>Books</legend>
              <div className="segmented" role="radiogroup" aria-label="Books">
                <button type="button" role="radio" aria-checked={!byRules} onClick={() => setByRules(false)}>Chosen by hand</button>
                <button type="button" role="radio" aria-checked={byRules} onClick={() => setByRules(true)}>Filled by rules</button>
              </div>
              {byRules ? <RulesEditor rules={rules} onChange={setRules} devices={devices} /> : <small className="muted">You add books yourself, from any book’s menu.</small>}
            </fieldset>
            {!byRules && (
              <fieldset className="field">
                <legend>Type</legend>
                <div className="segmented" role="radiogroup" aria-label="Type">
                  {(
                    [
                      ["collection", "Collection"],
                      ["reading_list", "Reading list"],
                    ] as const
                  ).map(([value, label]) => (
                    <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)}>{label}</button>
                  ))}
                </div>
                <small className="muted">{kind === "reading_list" ? "A reading list keeps its books in the order you set." : "A collection lists its newest additions first."}</small>
              </fieldset>
            )}
          </>
        )}
        <fieldset className="field">
          <legend>Badge</legend>
          <div className="badge-grid" role="radiogroup" aria-label="Badge">
            <button type="button" role="radio" aria-checked={badge === null} className="badge-none" onClick={() => setBadge(null)}>None</button>
            {BADGE_NAMES.map((b) => (
              <button key={b} type="button" role="radio" aria-checked={badge === b} aria-label={b} title={b} onClick={() => setBadge(b)}>
                <Badge name={b} size={20} />
              </button>
            ))}
          </div>
        </fieldset>
        <label className="check-row">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin to the top of Collections
        </label>
      </>
    );
    const coverTab = (
      <div className="cover-chooser">
        <div className="cover-chooser-preview" aria-label="Collection cover preview">
          {coverMode === "picture" && pictureSrc ? (
            ownPicture?.startsWith("cover:") ? (
              // A book cover as the picture shows whole, over a soft copy of itself.
              <span className="cover-chooser-whole">
                <img className="cover-chooser-blur private-picture" src={pictureSrc} alt="" draggable={false} />
                <img className="private-picture" src={pictureSrc} alt="" draggable={false} />
              </span>
            ) : (
              <img className={`cover-chooser-fill${ownPicture?.startsWith("gallery:") ? "" : " private-picture"}`} src={pictureSrc} alt="" draggable={false} />
            )
          ) : coverMode === "covers" && previewCovers.length > 0 ? (
            <span className="cover-chooser-covers">
              {previewCovers.map((b) => (
                <BookCover key={b.id} book={b} size="l" />
              ))}
            </span>
          ) : (
            <span className="cover-chooser-empty muted">{coverMode === "covers" ? "Its plain card" : "Choose a picture"}</span>
          )}
          <p className="cover-chooser-caption muted">{caption}</p>
        </div>
        <div className="cover-chooser-side">
          <h3>{tab === "covers" ? "Choose up to three covers" : "Choose a picture"}</h3>
          <div className="tabs picture-tabs" role="tablist">
            {(
              [
                ["gallery", "TBV gallery"],
                ["covers", "Book covers"],
                ["computer", "From your computer"],
              ] as const
            ).map(([value, label]) => (
              <button key={value} type="button" role="tab" aria-selected={tab === value} className={`tab${tab === value ? " is-active" : ""}`} onClick={() => setTab(value)}>
                {label}
              </button>
            ))}
          </div>
          {tab === "gallery" && (
            <div className="picture-grid">
              {GALLERY.map((g) => {
                const value = `gallery:${g.name}`;
                return (
                  <button key={g.name} type="button" aria-pressed={coverMode === "picture" && currentGallery === value} title={g.label}
                    onClick={() => { setPicture({ picture: value, picturePath: null }); setCoverMode("picture"); }}>
                    <img src={galleryUrl(g.name, "square") ?? undefined} alt={g.label} loading="lazy" draggable={false} />
                  </button>
                );
              })}
            </div>
          )}
          {tab === "covers" && (
            <>
              {books.length > 12 && (
                <label className="search cover-chooser-search">
                  <Icon name="search" size={16} />
                  <input type="search" value={find} placeholder="Search its books…" aria-label="Search its books" onChange={(e) => { setFind(e.target.value); setShowing(COVERS_AT_ONCE); }} />
                </label>
              )}
              <div className="picture-grid picture-grid-covers cover-chooser-grid">
                {/* None, then Random, before the books (embre, 11 December). */}
                <button type="button" className="cover-choice-tile" aria-pressed={coverMode === "covers" && picks === "none"} onClick={() => choosePicks("none")}>
                  None
                </button>
                <button type="button" className="cover-choice-tile" aria-pressed={coverMode === "covers" && picks === "random"} onClick={() => choosePicks("random")}>
                  <Icon name="shuffle" size={18} /> Random
                </button>
                {matching.slice(0, showing).map((b) => {
                  const at = chosenList.indexOf(b.id);
                  return (
                    <span key={b.id} className="has-cover-zoom">
                      <CoverZoom book={b} />
                      <button type="button" aria-pressed={coverMode === "covers" && at >= 0} title={b.title} onClick={() => pickBook(b.id)}>
                        <BookCover book={b} size="m" />
                        {coverMode === "covers" && at >= 0 && (
                          <span className="select-mark is-on" aria-hidden>
                            <Icon name="check" size={14} />
                          </span>
                        )}
                      </button>
                    </span>
                  );
                })}
              </div>
              {matching.length > showing && (
                <button type="button" className="btn btn-quiet cover-chooser-more" onClick={() => setShowing((n) => n + COVERS_AT_ONCE)}>
                  Show more ({(matching.length - showing).toLocaleString()} left)
                </button>
              )}
              {books.length === 0 && <p className="muted picture-empty">Add books first, then pick their covers.</p>}
            </>
          )}
          {tab === "computer" && (
            <div className="picture-computer">
              <button type="button" className="btn btn-quiet" onClick={() => void chooseFile()}>
                <Icon name="image" size={16} /> Choose a picture…
              </button>
              <small className="muted">TBV keeps its own copy, and it goes to your other devices with sync.</small>
            </div>
          )}
        </div>
      </div>
    );
    return (
      <Dialog
        as="form"
        className={`dialog collection-editor is-desk${editorTab === "cover" ? " is-cover" : ""}`}
        aria-label={title}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        onClose={() => { if (!busy) onCancel(); }}
      >
        <div className="editor-body">
          <div className="editor-top">
            <h2>{title}</h2>
            <div className="tabs editor-tabs" role="tablist" aria-label="Details or cover">
              {(
                [
                  ["details", "Details"],
                  ["cover", "Cover"],
                ] as const
              ).map(([value, label]) => (
                <button key={value} type="button" role="tab" aria-selected={editorTab === value} className={`tab${editorTab === value ? " is-active" : ""}`} onClick={() => setEditorTab(value)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
          {editorTab === "details" ? detailsTab : coverTab}
          {error && <p className="form-error" role="alert">{error}</p>}
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={onCancel} disabled={busy}>Cancel</button>
            <button type="submit" className="btn btn-primary" disabled={busy}>{collection ? "Save" : "Create"}</button>
          </div>
        </div>
      </Dialog>
    );
  }

  return (
    <Dialog
      as="form"
      className="dialog collection-editor"
      aria-label={title}
      onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      onClose={() => { if (!busy) onCancel(); }}
    >
      <div className="editor-preview">
        <CollectionPicture collection={preview} />
        <span className="editor-preview-name">
          <Badge name={badge} size={18} />
          {name.trim() || "Untitled collection"}
        </span>
      </div>

      <div className="editor-body">
        <h2>{title}</h2>
        <label className="field">
          <span>Name</span>
          <input
            ref={nameRef}
            value={name}
            maxLength={80}
            disabled={shelf}
            onChange={(e) => setName(e.target.value)}
            placeholder="Winter reading, Gothic, Book club…"
          />
          {shelf && <small className="muted">The built-in shelves keep their names.</small>}
        </label>
        {!shelf && (
          <>
            <label className="field">
              <span>Description</span>
              <textarea
                value={description}
                maxLength={600}
                rows={2}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Optional. A line about what belongs here."
              />
            </label>
            <fieldset className="field">
              <legend>Books</legend>
              <div className="segmented" role="radiogroup" aria-label="Books">
                <button type="button" role="radio" aria-checked={!byRules} onClick={() => setByRules(false)}>
                  Chosen by hand
                </button>
                <button type="button" role="radio" aria-checked={byRules} onClick={() => setByRules(true)}>
                  Filled by rules
                </button>
              </div>
              {byRules ? (
                <RulesEditor rules={rules} onChange={setRules} devices={devices} />
              ) : (
                <small className="muted">You add books yourself, from any book’s menu.</small>
              )}
            </fieldset>
            {!byRules && (
            <fieldset className="field">
              <legend>Type</legend>
              <div className="segmented" role="radiogroup" aria-label="Type">
                {(
                  [
                    ["collection", "Collection"],
                    ["reading_list", "Reading list"],
                  ] as const
                ).map(([value, label]) => (
                  <button key={value} type="button" role="radio" aria-checked={kind === value} onClick={() => setKind(value)}>
                    {label}
                  </button>
                ))}
              </div>
              <small className="muted">
                {kind === "reading_list"
                  ? "A reading list keeps its books in the order you set."
                  : "A collection lists its newest additions first."}
              </small>
            </fieldset>
            )}
          </>
        )}

        <fieldset className="field">
          <legend>Badge</legend>
          <div className="badge-grid" role="radiogroup" aria-label="Badge">
            <button type="button" role="radio" aria-checked={badge === null} className="badge-none" onClick={() => setBadge(null)}>
              None
            </button>
            {BADGE_NAMES.map((b) => (
              <button key={b} type="button" role="radio" aria-checked={badge === b} aria-label={b} title={b} onClick={() => setBadge(b)}>
                <Badge name={b} size={20} />
              </button>
            ))}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend>Picture</legend>
          <div className="tabs picture-tabs" role="tablist">
            {(
              [
                ["gallery", "TBV gallery"],
                ["covers", "Book covers"],
                ["computer", "From your computer"],
              ] as const
            ).map(([value, label]) => (
              <button
                key={value}
                type="button"
                role="tab"
                aria-selected={tab === value}
                className={`tab${tab === value ? " is-active" : ""}`}
                onClick={() => setTab(value)}
              >
                {label}
              </button>
            ))}
          </div>
          {tab === "gallery" && (
            <>
              <div className="picture-grid">
                {GALLERY.map((g) => {
                  const value = `gallery:${g.name}`;
                  return (
                    <button
                      key={g.name}
                      type="button"
                      aria-pressed={currentGallery === value}
                      title={g.label}
                      onClick={() => setPicture({ picture: value, picturePath: null })}
                    >
                      <img src={galleryUrl(g.name, "square") ?? undefined} alt={g.label} loading="lazy" draggable={false} />
                    </button>
                  );
                })}
              </div>
            </>
          )}
          {tab === "covers" &&
            (books.length ? (
              <div className="picture-grid picture-grid-covers">
                {books.map((b) => {
                  const value = `cover:${b.id}`;
                  return (
                    <span key={b.id} className="has-cover-zoom">
                    <CoverZoom book={b} />
                    <button
                      type="button"
                      aria-pressed={current === value}
                      title={b.title}
                      onClick={() => setPicture({ picture: value, picturePath: b.coverPath })}
                    >
                      <BookCover book={b} size="m" />
                    </button>
                    </span>
                  );
                })}
              </div>
            ) : (
              <p className="muted picture-empty">Add books first, then pick one of their covers.</p>
            ))}
          {tab === "computer" && (
            <div className="picture-computer">
              <button type="button" className="btn btn-quiet" onClick={() => void chooseFile()}>
                <Icon name="image" size={16} /> Choose a picture…
              </button>
              <small className="muted">
                {"file" in picture
                  ? `Picked ${picture.file.split(/[\\/]/).pop()}. It's used when you save.`
                  : "TBV keeps its own copy, and it goes to your other devices with sync."}
              </small>
            </div>
          )}
          {current && (
            <button type="button" className="link-btn" onClick={() => setPicture({ picture: null, picturePath: null })}>
              Use the book covers instead of a picture
            </button>
          )}
        </fieldset>

        <label className="check-row">
          <input type="checkbox" checked={pinned} onChange={(e) => setPinned(e.target.checked)} />
          Pin to the top of Collections
        </label>

        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="dialog-actions">
          <button type="button" className="btn btn-quiet" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {collection ? "Save" : "Create"}
          </button>
        </div>
      </div>
    </Dialog>
  );
}
