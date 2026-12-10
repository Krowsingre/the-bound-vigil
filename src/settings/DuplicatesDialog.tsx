// Looking over duplicate books (Attunement › Management › Duplicates): a set picker and
// one set's copies side by side, plus filters by format, the sharpest cover for every copy,
// deleting every copy of one format, and cleaning up by rule.

import { useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { DuplicateGroup } from "../api/types";
import { BookCover } from "../components/BookCover";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { previewCover } from "../components/CoverPreview";
import { Dialog } from "../components/Dialog";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry } from "../components/Menu";
import { SearchBox } from "../components/SearchBox";
import { useToast } from "../components/Toast";
import {
  copiesOfFormat,
  DEFAULT_FORMAT_ORDER,
  formatOrder,
  hasYourReading,
  keeperAfter,
  matchesFilter,
  planCleanup,
  setFormats,
  type DuplicateBook,
  type FormatFilter,
} from "../library/duplicatePlan";
import { authorLine } from "../lib/format";
import { readLocal, writeLocal } from "./appSettings";
import { formatBytes } from "./controls";
import { usePhone } from "./attune";

const SAVED = "tbv.duplicates";
const PAGE = 100;

const copies = (n: number) => `${n.toLocaleString()} ${n === 1 ? "copy" : "copies"}`;
const sets = (n: number) => `${n.toLocaleString()} ${n === 1 ? "set" : "sets"}`;
const size = (books: DuplicateBook[]) => formatBytes(books.reduce((sum, b) => sum + b.fileSize, 0));

/** Copies in different formats can be one book with several files. */
const canKeepTogether = (g: DuplicateGroup) => setFormats(g).length > 1;

/** A set can be helped when its covers differ in size, or some copies have none. */
function canShareCover(g: DuplicateGroup) {
  const areas = g.books.map((b) => (b.coverSize ? b.coverSize[0] * b.coverSize[1] : 0));
  return Math.max(...areas) > 0 && areas.some((a) => a < Math.max(...areas));
}

type Work = { label: string; done: number; total: number };

/** Each set's ticked copies, set by the rule until changed: every copy but the one the rule keeps. */
type Ticks = Record<string, string[]>;

const sameText = (values: string[]) => values.every((v) => v === values[0]);
const area = (b: DuplicateBook) => (b.coverSize ? b.coverSize[0] * b.coverSize[1] : 0);

/** "42% read", "Finished" or "Unread", with the notes on it. */
function readingOf(b: DuplicateBook): string {
  const place =
    b.status === "read"
      ? "Finished"
      : b.status === "in_progress" || (b.totalProgression ?? 0) > 0
        ? `${Math.round((b.totalProgression ?? 0) * 100)}% read`
        : "Unread";
  return `${place} · ${b.notes ? `${b.notes} ${b.notes === 1 ? "note" : "notes"}` : "no notes"}`;
}

/** What tells copies apart when the formats match: "EPUB", or "EPUB (320 KB)". */
function copyName(b: DuplicateBook, set: DuplicateBook[]) {
  const twin = set.some((x) => x.id !== b.id && x.format.toLowerCase() === b.format.toLowerCase());
  return twin && b.fileSize ? `${b.format.toUpperCase()} (${formatBytes(b.fileSize)})` : b.format.toUpperCase();
}

const andList = (names: string[]) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);

/** The open dialog of the web version and the phone at home: the same review, in a window. */
export function DuplicatesDialog({ groups, onClose }: { groups: DuplicateGroup[]; onClose: () => void }) {
  return (
    <div className="dialog-backdrop">
      <div className="dialog duplicates-dialog is-review" role="dialog" aria-label="Duplicate books" onKeyDown={(e) => e.key === "Escape" && onClose()}>
        <DuplicateReview start={groups} onDone={onClose} inWindow />
      </div>
    </div>
  );
}

/** A copy has artwork of its own to keep. */
const hasCover = (b: DuplicateBook) => !!(b.coverSize || b.coverPath);

/** Where each removed copy's cover goes: the copy it's kept on, or null when it goes with the copy. */
type CoverPlan = Map<string, DuplicateBook | null>;

/**
 * Management › Duplicates (embre's pictures, 10 December): one set at a time with its copies
 * side by side, a set picker with Previous and Next in the header, and Batch actions and Done
 * beside it. Every earlier tool stays: the format filters are in the picker, the whole-list
 * ones in Batch actions. A removed copy's cover can be kept on a copy that stays.
 */
export function DuplicateReview({ start, onDone, inWindow = false }: { start?: DuplicateGroup[]; onDone: () => void; inWindow?: boolean }) {
  const toast = useToast();
  const phone = usePhone();
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(start ?? null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<FormatFilter>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [ticks, setTicks] = useState<Ticks>({});
  /** Removed copies whose cover is NOT kept (kept is the default), and where a kept one goes. */
  const [dropArt, setDropArt] = useState<Set<string>>(new Set());
  const [artTo, setArtTo] = useState<Record<string, string>>({});
  const [view, setView] = useState<"review" | "cleanup">("review");
  const [confirming, setConfirming] = useState(false);
  const [bulkFormat, setBulkFormat] = useState<string | null>(null);
  const [work, setWork] = useState<Work | null>(null);
  /** One set's removal, keeping or dismissing is under way: nothing else starts meanwhile. */
  const [acting, setActing] = useState(false);
  const stop = useRef(false);
  const list = groups ?? [];

  const refresh = async () => setGroups(await api.findDuplicates());
  useEffect(() => {
    if (start) return;
    api.findDuplicates().then(setGroups, (e: unknown) => setFailed(String(e)));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const [savedOrder, setSavedOrder] = useState<string[]>(() => {
    const saved = readLocal(SAVED).order;
    return Array.isArray(saved) ? saved.map(String) : DEFAULT_FORMAT_ORDER;
  });
  const order = useMemo(() => formatOrder(savedOrder, list), [savedOrder, list]);
  const allFormats = useMemo(() => [...new Set(list.flatMap(setFormats))].sort(), [list]);
  const term = query.trim().toLowerCase();
  const shown = useMemo(
    () =>
      list.filter(
        (g) => matchesFilter(g, filter) && (!term || g.books.some((b) => b.title.toLowerCase().includes(term) || b.authors.some((a) => a.toLowerCase().includes(term)))),
      ),
    [list, filter, term],
  );
  const shownFormats = useMemo(() => [...new Set(shown.flatMap(setFormats))].sort(), [shown]);
  const set = shown.find((g) => g.key === picked) ?? shown[0];
  const setIndex = set ? shown.indexOf(set) : -1;

  // The rule's choice until changed: every copy goes but the one it keeps.
  const ticked = (g: DuplicateGroup): string[] => ticks[g.key] ?? planCleanup([g], order).steps[0].remove.map((b) => b.id);
  const tick = (g: DuplicateGroup, id: string, on: boolean) =>
    setTicks((all) => {
      const now = ticked(g);
      return { ...all, [g.key]: on ? [...now.filter((x) => x !== id), id] : now.filter((x) => x !== id) };
    });

  /** Where each ticked copy's cover goes, as chosen (the copy that stays, until changed). */
  const coverPlan = (g: DuplicateGroup): CoverPlan => {
    const going = g.books.filter((b) => ticked(g).includes(b.id));
    const staying = g.books.filter((b) => !ticked(g).includes(b.id));
    const keeper = keeperAfter(g, going, order);
    const plan: CoverPlan = new Map();
    for (const b of going) {
      if (!hasCover(b) || dropArt.has(b.id) || !staying.length) plan.set(b.id, null);
      else plan.set(b.id, staying.find((s) => s.id === artTo[b.id]) ?? (keeper && staying.includes(keeper) ? keeper : staying[0]));
    }
    return plan;
  };

  /** After a set leaves the list, the next one (or the one before, at the end) is shown. */
  const pickAfter = (key: string, fresh: DuplicateGroup[]) => {
    const i = shown.findIndex((g) => g.key === key);
    const rest = shown.filter((g) => g.key !== key && fresh.some((f) => f.key === g.key));
    setPicked(rest[Math.min(i, rest.length - 1)]?.key ?? null);
  };

  const busy = work !== null || acting;
  /** Runs `steps` one at a time with progress; the library stays usable meanwhile. */
  const run = async (label: string, steps: (() => Promise<unknown>)[]) => {
    stop.current = false;
    setWork({ label, done: 0, total: steps.length });
    let done = 0;
    let failed = 0;
    for (const step of steps) {
      if (stop.current) break;
      try {
        await step();
      } catch {
        failed++;
      }
      done++;
      if (done % 5 === 0 || done === steps.length) setWork({ label, done, total: steps.length });
    }
    try {
      await refresh();
    } catch {
      /* the list just stays as it was */
    }
    setWork(null);
    return { done, failed };
  };

  const shareCovers = async (sets_: DuplicateGroup[]) => {
    // Only sets whose covers really changed are counted (embre, 1 December).
    let fixed = 0;
    const { failed } = await run(
      "Giving every copy the sharpest cover",
      sets_.map((g) => () => api.shareBestCover(g.books.map((b) => b.id)).then((n) => { if (n > 0) fixed++; })),
    );
    toast(fixed ? `Fixed covers in ${sets(fixed)}.${failed ? ` ${failed} failed.` : ""}` : failed ? `${sets(failed)} failed.` : "Their covers already match.");
  };

  const shareOne = async (g: DuplicateGroup) => {
    try {
      const n = await api.shareBestCover(g.books.map((b) => b.id));
      toast(n > 0 ? "Every copy has the sharpest cover now." : "Their covers already match.");
      await refresh();
    } catch (e) {
      toast(`That didn't work: ${String(e)}`);
    }
  };

  const keepTogether = async (sets_: DuplicateGroup[]) => {
    const { done, failed } = await run(
      "Keeping each set together as one book",
      sets_.map((g) => async () => {
        const main = keeperAfter(g, [], order);
        if (main) await api.keepTogether(main.id, g.books.filter((b) => b.id !== main.id).map((b) => b.id));
      }),
    );
    toast(failed ? `Kept ${sets(done - failed)} together; ${sets(failed)} couldn't be.` : `Kept ${sets(done)} together, each as one book.`);
  };

  const keepOne = async (g: DuplicateGroup) => {
    const main = keeperAfter(g, [], order);
    if (!main || busy) return;
    setActing(true);
    try {
      await api.keepTogether(main.id, g.books.filter((b) => b.id !== main.id).map((b) => b.id));
      const fresh = list.filter((x) => x.key !== g.key);
      pickAfter(g.key, fresh);
      setGroups(fresh);
      toast("Kept together as one book. Its formats are listed in its details.");
    } catch (e) {
      toast(`That didn't work: ${String(e)}`);
    } finally {
      setActing(false);
    }
  };

  const dismiss = (g: DuplicateGroup) =>
    void api.dismissDuplicates(g.key).then(
      () => {
        const fresh = list.filter((x) => x.key !== g.key);
        pickAfter(g.key, fresh);
        setGroups(fresh);
      },
      (e: unknown) => toast(String(e)),
    );

  /**
   * Removes the ticked copies of a set. A cover being kept is saved to the copy that gets it
   * and looked for under its Covers first; if that fails, the copy stays. Then its notes,
   * highlights and place move to the copy that stays, and only then is it removed.
   */
  const removeTicked = async (g: DuplicateGroup) => {
    setConfirming(false);
    const going = g.books.filter((b) => ticked(g).includes(b.id));
    const keeper = keeperAfter(g, going, order);
    const art = coverPlan(g);
    if (!keeper || !going.length || busy) return;
    setActing(true);
    // Only copies really removed leave the list; one that failed stays to try again.
    const goneIds = new Set<string>();
    for (const b of going) {
      const to = art.get(b.id);
      if (to) {
        try {
          const id = await api.keepCoverFrom(to.id, b.id, `${copyName(b, g.books)} cover`);
          const covers = await api.bookCovers(to.id);
          if (!covers.groups.some((x) => x.covers.some((c) => c.id === id))) throw new Error("it isn't under Covers");
        } catch (e) {
          toast(`Couldn't keep the ${copyName(b, g.books)} cover, so that copy stays: ${String(e)}`);
          continue;
        }
      }
      try {
        await api.mergeReading(keeper.id, b.id);
        await api.deleteBook(b.id);
        goneIds.add(b.id);
      } catch (e) {
        toast(`Couldn't remove the ${copyName(b, g.books)} copy: ${String(e)}`);
      }
    }
    setActing(false);
    const gone = goneIds.size;
    const fresh = list
      .map((x) => (x.key === g.key ? { ...x, books: x.books.filter((b) => !goneIds.has(b.id)) } : x))
      .filter((x) => x.books.length > 1);
    if (!fresh.some((x) => x.key === g.key)) pickAfter(g.key, fresh);
    if (gone === going.length)
      setTicks((all) => {
        const { [g.key]: _, ...rest } = all;
        return rest;
      });
    setGroups(fresh);
    const keptArt = going.filter((b) => goneIds.has(b.id) && art.get(b.id)).length;
    if (gone)
      toast(
        `Removed ${copies(gone)} of “${g.books[0].title}”. The ${copyName(keeper, g.books)} stays${keptArt ? `, and ${keptArt === 1 ? "the cover is" : "the covers are"} under its Covers` : ""}.`,
      );
  };

  const bulk = bulkFormat ? copiesOfFormat(shown, bulkFormat, order) : null;
  const deleteFormat = async () => {
    if (!bulk || !bulkFormat) return;
    const format = bulkFormat.toUpperCase();
    setBulkFormat(null);
    const { done, failed } = await run(
      `Deleting every ${format} copy`,
      bulk.remove.map((b) => async () => {
        const keeper = bulk.into.get(b.id);
        if (keeper) await api.mergeReading(keeper.id, b.id);
        await api.deleteBook(b.id);
      }),
    );
    toast(failed ? `Deleted ${copies(done - failed)}; ${copies(failed)} couldn't be deleted.` : `Deleted ${copies(done)}.`);
  };

  const saveOrder = (next: string[]) => {
    setSavedOrder(next);
    writeLocal(SAVED, { order: next });
  };

  const batchItems = (): MenuEntry[] => [
    { label: "Clean up by rule…", icon: "sliders", disabled: !shown.length, onSelect: () => setView("cleanup") },
    {
      label: "Keep every set together",
      icon: "link",
      disabled: !shown.some(canKeepTogether),
      onSelect: () => void keepTogether(shown.filter(canKeepTogether)),
    },
    { label: "Sharpest cover for every set", icon: "image", disabled: !shown.some(canShareCover), onSelect: () => void shareCovers(shown.filter(canShareCover)) },
    "divider",
    {
      label: "Delete every…",
      icon: "trash",
      danger: true,
      disabled: !shownFormats.length,
      submenu: shownFormats.map((f) => ({ label: `${f.toUpperCase()} in the sets shown`, onSelect: () => setBulkFormat(f) })),
    },
  ];
  const batchLabel = (
    <>
      Batch actions <Icon name="chevronDown" size={14} />
    </>
  );
  const batch = busy ? (
    <button type="button" className="btn btn-quiet dup-batch" disabled>
      {batchLabel}
    </button>
  ) : (
    <Menu label="Batch actions" className="btn btn-quiet dup-batch" items={batchItems} trigger={batchLabel} />
  );
  const move = (by: number) => {
    const next = shown[setIndex + by];
    if (next) setPicked(next.key);
  };
  const tools = (
    <div className="dup-tools">
      <span className="dup-nav">
        <button type="button" className="btn btn-quiet dup-step" aria-label="Previous set" disabled={busy || setIndex <= 0} onClick={() => move(-1)}>
          <Icon name="chevronLeft" size={16} />
        </button>
        <SetPicker
          sets={shown}
          all={list.length}
          index={setIndex}
          disabled={busy || !groups}
          query={query}
          onQuery={setQuery}
          filter={filter}
          onFilter={setFilter}
          formats={allFormats}
          onPick={setPicked}
        />
        <button type="button" className="btn btn-quiet dup-step" aria-label="Next set" disabled={busy || setIndex < 0 || setIndex >= shown.length - 1} onClick={() => move(1)}>
          <Icon name="chevronRight" size={16} />
        </button>
      </span>
      {!phone && <span className="dup-rule" aria-hidden />}
      {batch}
      {!phone && (
        <button type="button" className="btn btn-quiet dup-done" disabled={busy} onClick={onDone}>
          Done
        </button>
      )}
    </div>
  );
  const head = phone ? (
    tools
  ) : (
    <header className="dup-head">
      {inWindow ? <h2 className="dup-page-title">Duplicates</h2> : <h1 className="dup-page-title">Duplicates</h1>}
      {tools}
    </header>
  );

  if (!groups)
    return (
      <div className="dup-review">
        {head}
        <p className="muted dup-empty">{failed ? `That didn't work: ${failed}` : "Looking for copies of the same book…"}</p>
      </div>
    );

  if (view === "cleanup" && !work)
    return (
      <div className="dup-review">
        <section className="dup-card dup-cleanup-card">
          <CleanupView
            groups={shown}
            order={order}
            onOrder={saveOrder}
            onBack={() => setView("review")}
            onRun={async (steps, withCover) => {
              // One set at a time: its cover first, and its copies go only once that worked.
              const work_ = steps.map((s) => async () => {
                if (withCover) await api.shareBestCover([s.keep.id, ...s.remove.map((b) => b.id)]);
                // Your notes and place move first, so nothing of yours goes with a copy.
                for (const b of s.remove) {
                  await api.mergeReading(s.keep.id, b.id);
                  await api.deleteBook(b.id);
                }
              });
              const removed = steps.reduce((n, s) => n + s.remove.length, 0);
              setView("review");
              const { done, failed } = await run(`Cleaning up ${sets(steps.length)}`, work_);
              toast(
                done < work_.length
                  ? "Stopped. What was done stays done."
                  : failed
                    ? `Cleaned up, but ${sets(failed)} didn't work. Those are still listed.`
                    : `Cleaned up ${sets(steps.length)} and deleted ${copies(removed)}.`,
              );
            }}
          />
        </section>
      </div>
    );

  const going = set ? set.books.filter((b) => ticked(set).includes(b.id)) : [];
  const keeper = set ? keeperAfter(set, going, order) : null;
  const exactlyNone = filter.kind === "exactly" && filter.formats.length === 0;

  return (
    <div className={`dup-review${phone ? " is-phone" : ""}`}>
      {head}
      {work ? (
        <section className="dup-card">
          <WorkProgress work={work} onStop={() => (stop.current = true)} />
        </section>
      ) : set ? (
        <SetComparison
          key={set.key}
          set={set}
          ticked={ticked(set)}
          order={order}
          art={coverPlan(set)}
          onTick={(id, on) => tick(set, id, on)}
          onKeepArt={(id, on) =>
            setDropArt((all) => {
              const next = new Set(all);
              if (on) next.delete(id);
              else next.add(id);
              return next;
            })
          }
          onArtTo={(id, to) => setArtTo((all) => ({ ...all, [id]: to }))}
          onCover={() => void shareOne(set)}
          onNotDuplicates={() => dismiss(set)}
          onKeepTogether={() => void keepOne(set)}
          onReview={() => setConfirming(true)}
          busy={busy}
        />
      ) : (
        <section className="dup-card">
          <p className="muted dup-empty">
            {exactlyNone ? "Pick the formats a set should be made of." : list.length ? "No sets match." : "All sorted. No more duplicates to look at."}
          </p>
        </section>
      )}
      {confirming && set && keeper && (
        <RemovalReview
          set={set}
          going={going}
          keeper={keeper}
          art={coverPlan(set)}
          onCancel={() => setConfirming(false)}
          onConfirm={() => void removeTicked(set)}
        />
      )}
      {bulkFormat && bulk && (
        <ConfirmDialog
          title={bulk.remove.length ? `Delete ${copies(bulk.remove.length)} in ${bulkFormat.toUpperCase()}?` : `No ${bulkFormat.toUpperCase()} copies can go`}
          body={[
            bulk.remove.length
              ? `They leave your library on every device (${size(bulk.remove)}). Every set keeps at least one copy: where a set is all ${bulkFormat.toUpperCase()}, its best copy stays.`
              : `Each of these is the last copy of its set.`,
            bulk.remove.some(hasYourReading) ? "Your notes, highlights and place on them move to the copy each set keeps." : "",
          ]
            .filter(Boolean)
            .join(" ")}
          confirm={bulk.remove.length ? "Delete them" : "OK"}
          danger={bulk.remove.length > 0}
          onCancel={() => setBulkFormat(null)}
          onConfirm={() => (bulk.remove.length ? void deleteFormat() : setBulkFormat(null))}
        />
      )}
    </div>
  );
}

/** The header's "Set 8 of 9" button: a list of the sets to jump to, with search and the format filters. */
function SetPicker({
  sets: list,
  all,
  index,
  disabled,
  query,
  onQuery,
  filter,
  onFilter,
  formats,
  onPick,
}: {
  sets: DuplicateGroup[];
  all: number;
  index: number;
  disabled: boolean;
  query: string;
  onQuery: (q: string) => void;
  filter: FormatFilter;
  onFilter: (f: FormatFilter) => void;
  formats: string[];
  onPick: (key: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  const exactly = filter.kind === "exactly" ? filter.formats : [];
  const chip = (label: string, on: boolean, pick: () => void) => (
    <button key={label} type="button" className={`dup-chip${on ? " is-on" : ""}`} aria-pressed={on} onClick={pick}>
      {label}
    </button>
  );
  const label = list.length ? `Set ${index + 1} of ${list.length}` : all ? "No sets match" : "No sets";
  return (
    <span className="dup-picker" ref={box} onKeyDown={(e) => e.key === "Escape" && setOpen(false)}>
      <button type="button" className={`btn btn-quiet dup-picker-btn${filter.kind !== "all" || query ? " is-on" : ""}`} aria-expanded={open} aria-haspopup="dialog" disabled={disabled} onClick={() => setOpen(!open)}>
        {label} <Icon name="chevronDown" size={14} />
      </button>
      {open && (
        <div className="dup-picker-pop" role="dialog" aria-label="Pick a set">
          <span className="dup-search">
            <Icon name="search" size={14} />
            <SearchBox className="input" value={query} onValue={onQuery} placeholder="Find a set…" aria-label="Find a set" autoFocus />
          </span>
          <div className="dup-chips" role="group" aria-label="Formats">
            {chip("All sets", filter.kind === "all", () => onFilter({ kind: "all" }))}
            {chip("One format", filter.kind === "same", () => onFilter({ kind: "same" }))}
            {formats.map((f) => {
              const on = exactly.includes(f);
              return chip(f.toUpperCase(), on, () => onFilter({ kind: "exactly", formats: on ? exactly.filter((x) => x !== f) : [...exactly, f] }));
            })}
          </div>
          {filter.kind === "exactly" && <p className="dup-picker-note">Sets made of exactly the formats picked.</p>}
          {list.length ? (
            <ul className="dup-picker-list">
              {list.map((g, i) => (
                <li key={g.key}>
                  <button
                    type="button"
                    className={`dup-picker-item${i === index ? " is-on" : ""}`}
                    aria-current={i === index ? "true" : undefined}
                    onClick={() => {
                      onPick(g.key);
                      setOpen(false);
                    }}
                  >
                    <span className="dup-picker-title">{g.books[0].title}</span>
                    <span className="dup-picker-facts">
                      {copies(g.books.length)} · {setFormats(g).map((f) => f.toUpperCase()).join(", ")}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="muted dup-empty">{filter.kind === "exactly" && !exactly.length ? "Pick the formats a set should be made of." : "No sets match."}</p>
          )}
        </div>
      )}
    </span>
  );
}

/** A copy's cover, larger, opening TBV's full-size cover viewer when clicked. */
function CopyCover({ book, size: s = "l" }: { book: DuplicateBook; size?: "s" | "l" }) {
  return (
    <span className={`dup-cover is-${s}`}>
      <BookCover book={book} size={s === "s" ? "s" : "m"} onExpand={(src) => previewCover(src, `${book.title} (${book.format.toUpperCase()})`)} />
    </span>
  );
}

/** One set, its copies side by side: what tells them apart, and which to remove. */
function SetComparison({
  set,
  ticked,
  order,
  art,
  onTick,
  onKeepArt,
  onArtTo,
  onCover,
  onNotDuplicates,
  onKeepTogether,
  onReview,
  busy,
}: {
  set: DuplicateGroup;
  ticked: string[];
  order: string[];
  art: CoverPlan;
  onTick: (id: string, on: boolean) => void;
  onKeepArt: (id: string, on: boolean) => void;
  onArtTo: (id: string, to: string) => void;
  onCover: () => void;
  onNotDuplicates: () => void;
  onKeepTogether: () => void;
  onReview: () => void;
  /** Something is under way: the buttons wait. */
  busy: boolean;
}) {
  const books = set.books;
  const authors = books.map((b) => authorLine(b.authors));
  const titles = books.map((b) => b.title);
  const largest = Math.max(...books.map(area));
  const sizesDiffer = books.some((b) => area(b) !== largest);
  const going = books.filter((b) => ticked.includes(b.id));
  const staying = books.filter((b) => !ticked.includes(b.id));
  const all = going.length === books.length;
  const keeper = keeperAfter(set, going, order);
  const differ = [!sameText(authors) ? "The author credits differ." : "", !sameText(titles) ? "The titles differ." : ""].filter(Boolean).join(" ");
  const cols = { "--copies": books.length } as React.CSSProperties;
  return (
    <section className="dup-card dup-set" aria-label={books[0].title}>
      <header className="dup-set-head">
        <p className="dup-eyebrow">{copies(books.length)}</p>
        <h2 className="dup-title">{books[0].title}</h2>
        {sameText(authors) && authors[0] && <p className="dup-author">{authors[0]}</p>}
        {differ && <p className="dup-reason">{differ}</p>}
      </header>
      <div className="dup-copies" style={cols}>
        {books.map((b, i) => {
          const on = ticked.includes(b.id);
          const name = copyName(b, books);
          return (
            <article key={b.id} className={`dup-copy-card${on ? " is-going" : " is-staying"}`} aria-label={`${name} copy`}>
              <CopyCover book={b} />
              <div className="dup-copy-info">
                <div className="dup-copy-top">
                  <strong className="dup-format">{name}</strong>
                  <span className={`dup-pill${on ? " is-going" : ""}`}>{on ? "To remove" : "Stays"}</span>
                </div>
                <dl className="dup-facts">
                  <dt>File</dt>
                  <dd>
                    {b.fileSize ? formatBytes(b.fileSize) : "Size unknown"} · {b.availability === "cloud" ? "In the cloud" : "On this device"}
                  </dd>
                  {!sameText(titles) && (
                    <>
                      <dt>Title</dt>
                      <dd className={titles[i] !== titles[0] ? "is-different" : undefined}>{b.title}</dd>
                    </>
                  )}
                  {!sameText(authors) && (
                    <>
                      <dt>Author</dt>
                      <dd className={authors[i] !== authors[0] ? "is-different" : undefined}>{authors[i] || "No author"}</dd>
                    </>
                  )}
                  <dt>Cover</dt>
                  <dd>
                    {b.coverSize ? `${b.coverSize[0]} × ${b.coverSize[1]}` : "No cover"}
                    {sizesDiffer && b.coverSize && area(b) === largest && <span className="dup-small"> · Larger</span>}
                  </dd>
                  <dt>Reading</dt>
                  <dd>{readingOf(b)}</dd>
                  <dt>Added</dt>
                  <dd>{new Date(b.addedAt).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}</dd>
                </dl>
                <label className="dup-tick">
                  <input type="checkbox" checked={on} disabled={busy} onChange={(e) => onTick(b.id, e.target.checked)} aria-label={`Remove the ${name} copy`} />
                  <span>Remove this copy</span>
                </label>
              </div>
            </article>
          );
        })}
      </div>
      {!all &&
        going
          .filter(hasCover)
          .map((b) => {
            const to = art.get(b.id) ?? null;
            const name = copyName(b, books);
            const dest = to ?? staying[0];
            return (
              <div key={b.id} className="dup-keep-art">
                <label className="dup-keep-check">
                  <input type="checkbox" checked={!!to} disabled={busy} onChange={(e) => onKeepArt(b.id, e.target.checked)} />
                  <span className="dup-keep-text">
                    <strong>Keep the {name} cover as an alternate</strong>
                    <span>
                      {to
                        ? `The ${copyName(to, books)} keeps its current cover.`
                        : `The ${name} cover goes with the copy.`}
                    </span>
                  </span>
                </label>
                {to && dest && (
                  <span className="dup-keep-to">
                    {staying.length > 1 ? (
                      <label className="dup-keep-select">
                        <span>Save to</span>
                        <select className="input" value={to.id} disabled={busy} onChange={(e) => onArtTo(b.id, e.target.value)} aria-label={`Copy to keep the ${name} cover on`}>
                          {staying.map((s) => (
                            <option key={s.id} value={s.id}>
                              {copyName(s, books)}
                            </option>
                          ))}
                        </select>
                        <span>› Covers</span>
                      </label>
                    ) : (
                      <span>
                        Save to {copyName(to, books)} › Covers
                      </span>
                    )}
                  </span>
                )}
              </div>
            );
          })}
      {all ? (
        <p className="dup-status is-warning" aria-live="polite">
          <Icon name="warning" size={15} />
          <span>Every copy is ticked. Leave one unticked: a set always keeps a copy.</span>
        </p>
      ) : going.length && keeper && going.some(hasYourReading) ? (
        <p className="dup-status" aria-live="polite">
          <Icon name="info" size={15} />
          <span>Your notes and place move to the {copyName(keeper, books)}. Nothing is removed until you confirm.</span>
        </p>
      ) : null}
      <footer className="dup-actions">
        <button type="button" className="btn btn-quiet" disabled={busy} onClick={onNotDuplicates}>
          Not duplicates
        </button>
        <button
          type="button"
          className="btn btn-quiet"
          disabled={busy || !canKeepTogether(set)}
          title={canKeepTogether(set) ? "One book with a file per format, sharing its notes, highlights and place" : "Only copies in different formats can be kept together"}
          onClick={onKeepTogether}
        >
          Keep together
        </button>
        <button
          type="button"
          className="btn-link dup-sharpest"
          disabled={busy || !canShareCover(set)}
          title={canShareCover(set) ? "Use the largest cover on every copy. No files are removed." : "Every copy already has the sharpest cover."}
          onClick={onCover}
        >
          Use sharpest cover
        </button>
        <button type="button" className="btn btn-danger dup-remove" disabled={busy || !going.length || all} onClick={onReview}>
          Review removal ({going.length})
        </button>
      </footer>
    </section>
  );
}

/** The last look before copies go: which copy goes, which stays, and where each cover ends up. */
function RemovalReview({
  set,
  going,
  keeper,
  art,
  onCancel,
  onConfirm,
}: {
  set: DuplicateGroup;
  going: DuplicateBook[];
  keeper: DuplicateBook;
  art: CoverPlan;
  onCancel: () => void;
  onConfirm: () => void;
}) {
  const books = set.books;
  const staying = books.filter((b) => !going.includes(b));
  const title = `Remove ${going.length === 1 ? `the ${copyName(going[0], books)} copy` : copies(going.length)} of “${books[0].title}”?`;
  return (
    <Dialog className="dialog dup-confirm" role="alertdialog" aria-label={title} onClose={onCancel}>
      <h2>{title}</h2>
      <ul className="dup-confirm-list">
        {going.map((b) => {
          const to = art.get(b.id);
          return (
            <li key={b.id} className="is-going">
              <CopyCover book={b} size="s" />
              <span className="dup-confirm-text">
                <strong>
                  {copyName(b, books)} · {b.fileSize ? formatBytes(b.fileSize) : "Size unknown"}
                </strong>
                <span>Removed from your library on every device.</span>
                <span>{to ? `Its cover is saved to the ${copyName(to, books)} › Covers first.` : hasCover(b) ? "Its cover goes with it." : "It has no cover."}</span>
              </span>
              <span className="dup-pill is-going">To remove</span>
            </li>
          );
        })}
        {staying.map((b) => {
          const gets = going.filter((g) => art.get(g.id)?.id === b.id);
          return (
            <li key={b.id}>
              <CopyCover book={b} size="s" />
              <span className="dup-confirm-text">
                <strong>
                  {copyName(b, books)} · {b.fileSize ? formatBytes(b.fileSize) : "Size unknown"}
                </strong>
                <span>Keeps its current cover.</span>
                {gets.length > 0 && <span>Gets the {andList(gets.map((g) => copyName(g, books)))} {gets.length === 1 ? "cover" : "covers"} under Covers.</span>}
                {b.id === keeper.id && going.some(hasYourReading) && <span>Your notes, highlights, place, rating, tags and collections move here.</span>}
              </span>
              <span className="dup-pill">Stays</span>
            </li>
          );
        })}
      </ul>
      <p className="muted dup-confirm-note">If a cover can't be saved, that copy stays where it is.</p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-danger" onClick={onConfirm}>
          {going.length === 1 ? "Remove copy" : "Remove copies"}
        </button>
      </div>
    </Dialog>
  );
}


function WorkProgress({ work, onStop }: { work: Work; onStop: () => void }) {
  return (
    <div className="duplicate-work" aria-live="polite">
      <p>
        {work.label}… {work.done.toLocaleString()} of {work.total.toLocaleString()}
      </p>
      <progress max={work.total} value={work.done} />
      <p className="muted">You can keep using TBV. Stopping keeps what's already done.</p>
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onStop}>
          Stop
        </button>
      </div>
    </div>
  );
}

function CleanupView({
  groups,
  order,
  onOrder,
  onBack,
  onRun,
}: {
  groups: DuplicateGroup[];
  order: string[];
  onOrder: (order: string[]) => void;
  onBack: () => void;
  onRun: (steps: ReturnType<typeof planCleanup>["steps"], withCover: boolean) => Promise<void>;
}) {
  const plan = useMemo(() => planCleanup(groups, order), [groups, order]);
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [withCover, setWithCover] = useState(true);
  const [limit, setLimit] = useState(PAGE);
  const [confirming, setConfirming] = useState(false);
  const [dragging, setDragging] = useState<string | null>(null);
  const seen = new Set(groups.flatMap(setFormats));
  const chosen = plan.steps.filter((s) => !skipped.has(s.key));
  const removing = chosen.flatMap((s) => s.remove);

  const move = (format: string, to: number) => {
    const next = order.filter((f) => f !== format);
    next.splice(Math.max(0, Math.min(to, next.length)), 0, format);
    onOrder(next);
  };
  const visibleOrder = order.filter((f) => seen.has(f));

  return (
    <div className="duplicate-cleanup">
      <section className="duplicate-rules">
        <h3>Which copy stays</h3>
        <ol className="duplicate-order" aria-label="Formats, best first">
          {visibleOrder.map((f, i) => (
            <li
              key={f}
              draggable
              className={dragging === f ? "is-dragging" : undefined}
              onDragStart={(e) => {
                setDragging(f);
                e.dataTransfer.effectAllowed = "move";
              }}
              onDragEnd={() => setDragging(null)}
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                if (dragging && dragging !== f) move(dragging, order.indexOf(f));
                setDragging(null);
              }}
            >
              <span className="num">{i + 1}</span>
              <strong>{f.toUpperCase()}</strong>
              <button type="button" className="btn btn-quiet btn-icon btn-small" aria-label={`Move ${f.toUpperCase()} up`} disabled={i === 0} onClick={() => move(f, order.indexOf(visibleOrder[i - 1]))}>
                <Icon name="chevronUp" size={14} />
              </button>
              <button
                type="button"
                className="btn btn-quiet btn-icon btn-small"
                aria-label={`Move ${f.toUpperCase()} down`}
                disabled={i === visibleOrder.length - 1}
                onClick={() => move(f, order.indexOf(visibleOrder[i + 1]))}
              >
                <Icon name="chevronDown" size={14} />
              </button>
            </li>
          ))}
        </ol>
        <ul className="muted duplicate-rule-notes">
          <li>The copy in the format highest on this list stays. Drag to change the order.</li>
          <li>When copies share that format, the largest file stays.</li>
          <li>A copy with your notes, progress, rating, favourite, tags or collections always stays.</li>
        </ul>
        <label className="check-row">
          <input type="checkbox" checked={withCover} onChange={(e) => setWithCover(e.target.checked)} />
          <span>Give the copy that stays the sharpest cover first</span>
        </label>
      </section>

      <p className="duplicate-summary">
        {plan.steps.length
          ? `${sets(chosen.length)}: ${copies(removing.length)} to delete (${size(removing)}).`
          : "Nothing to clean up in the sets shown."}
      </p>
      <ul className="duplicate-plan">
        {plan.steps.slice(0, limit).map((s) => {
          const on = !skipped.has(s.key);
          return (
            <li key={s.key} className={on ? undefined : "is-off"}>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={on}
                  onChange={() =>
                    setSkipped((all) => {
                      const next = new Set(all);
                      if (on) next.add(s.key);
                      else next.delete(s.key);
                      return next;
                    })
                  }
                />
                <span className="duplicate-plan-text">
                  <strong>{s.keep.title}</strong>
                  <span>
                    Keep <b>{s.keep.format.toUpperCase()}</b>
                    {s.keep.fileSize ? ` ${formatBytes(s.keep.fileSize)}` : ""} <span className="muted">({s.why.replace(/\.$/, "").toLowerCase()})</span>
                  </span>
                  <span className="muted">
                    Delete {s.remove.map((b) => `${b.format.toUpperCase()}${b.fileSize ? ` ${formatBytes(b.fileSize)}` : ""}`).join(", ")}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
        {plan.steps.length > limit && (
          <li>
            <button type="button" className="btn btn-quiet duplicate-more" onClick={() => setLimit((l) => l + PAGE)}>
              Show {Math.min(PAGE, plan.steps.length - limit)} more
            </button>
          </li>
        )}
      </ul>
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onBack}>
          Back
        </button>
        <button type="button" className="btn btn-danger" disabled={!removing.length} onClick={() => setConfirming(true)}>
          Delete {copies(removing.length)}
        </button>
      </div>
      {confirming && (
        <ConfirmDialog
          title={`Delete ${copies(removing.length)}?`}
          body={`They leave your library on every device (${size(removing)}). ${sets(chosen.length)} each keep one copy${withCover ? ", with the sharpest cover" : ""}.`}
          confirm="Delete them"
          danger
          onCancel={() => setConfirming(false)}
          onConfirm={() => {
            setConfirming(false);
            void onRun(chosen, withCover);
          }}
        />
      )}
    </div>
  );
}
