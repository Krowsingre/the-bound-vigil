// Looking over duplicate books (Attunement › Management › Duplicates): a queue of sets and
// one set's copies side by side, plus filters by format, the sharpest cover for every copy,
// deleting every copy of one format, and cleaning up by rule.

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import type { DuplicateGroup } from "../api/types";
import { BookCover } from "../components/BookCover";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { Menu, type MenuEntry, type MenuItem } from "../components/Menu";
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
import { PhoneSubPage, usePhone } from "./attune";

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

/** Sets in the queue's list at a time: a computer shows a page of them, a phone a longer one. */
const QUEUE_PAGE = 7;
const PHONE_QUEUE_PAGE = 25;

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
        <DuplicateReview start={groups} onDone={onClose} />
      </div>
    </div>
  );
}

/**
 * Management › Duplicates (embre's picture, 10 December): the review queue on the left,
 * the set picked side by side on the right, copy by copy. Every earlier tool stays:
 * the format filters are in Formats, the whole-list ones in Batch actions.
 */
export function DuplicateReview({ start, onDone }: { start?: DuplicateGroup[]; onDone: () => void }) {
  const toast = useToast();
  const phone = usePhone();
  const setSub = useContext(PhoneSubPage);
  const [groups, setGroups] = useState<DuplicateGroup[] | null>(start ?? null);
  const [failed, setFailed] = useState<string | null>(null);
  const [filter, setFilter] = useState<FormatFilter>({ kind: "all" });
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [picked, setPicked] = useState<string | null>(null);
  /** A phone shows the queue, then one set on a page of its own. */
  const [phoneSet, setPhoneSet] = useState(false);
  const [ticks, setTicks] = useState<Ticks>({});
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
  const size_ = phone ? PHONE_QUEUE_PAGE : QUEUE_PAGE;
  const pages = Math.max(1, Math.ceil(shown.length / size_));
  const pageNow = Math.min(page, pages - 1);
  const onPage = shown.slice(pageNow * size_, pageNow * size_ + size_);
  const set = shown.find((g) => g.key === picked) ?? (phone ? undefined : shown[0]);
  const setIndex = set ? shown.indexOf(set) : -1;

  // The rule's choice until changed: every copy goes but the one it keeps.
  const ticked = (g: DuplicateGroup): string[] => ticks[g.key] ?? planCleanup([g], order).steps[0].remove.map((b) => b.id);
  const tick = (g: DuplicateGroup, id: string, on: boolean) =>
    setTicks((all) => {
      const now = ticked(g);
      return { ...all, [g.key]: on ? [...now.filter((x) => x !== id), id] : now.filter((x) => x !== id) };
    });

  /** After a set leaves the queue, the next one (or the one before, at the end) is shown. */
  const pickAfter = (key: string, fresh: DuplicateGroup[]) => {
    const i = shown.findIndex((g) => g.key === key);
    const rest = shown.filter((g) => g.key !== key && fresh.some((f) => f.key === g.key));
    const next = rest[Math.min(i, rest.length - 1)];
    setPicked(next?.key ?? null);
    if (next) setPage(Math.floor(rest.indexOf(next) / size_));
    if (phone) setPhoneSet(false);
  };

  useEffect(() => {
    if (!phone) return;
    setSub(phoneSet && set ? { title: `Set ${setIndex + 1} of ${shown.length}`, back: "Duplicates", onBack: () => setPhoneSet(false) } : null);
  }, [phone, phoneSet, set?.key, setIndex, shown.length]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => () => setSub(null), [setSub]);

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

  /** Removes the ticked copies of a set; their notes, highlights and place move to the copy that stays first. */
  const removeTicked = async (g: DuplicateGroup) => {
    setConfirming(false);
    const going = g.books.filter((b) => ticked(g).includes(b.id));
    const keeper = keeperAfter(g, going, order);
    if (!keeper || !going.length || busy) return;
    setActing(true);
    // Only copies really removed leave the queue; one that failed stays to try again.
    const goneIds = new Set<string>();
    for (const b of going) {
      try {
        await api.mergeReading(keeper.id, b.id);
        await api.deleteBook(b.id);
        goneIds.add(b.id);
      } catch (e) {
        toast(`Couldn't remove the ${b.format.toUpperCase()} copy: ${String(e)}`);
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
    if (gone) toast(`Removed ${copies(gone)} of “${g.books[0].title}”. The ${copyName(keeper, g.books)} stays.`);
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

  const exactly = filter.kind === "exactly" ? filter.formats : [];
  const refilter = (next: FormatFilter) => {
    setPage(0);
    setFilter(next);
  };
  const formatItems = (): MenuEntry[] => [
    { heading: "Show" },
    { label: "All sets", checked: filter.kind === "all", onSelect: () => refilter({ kind: "all" }) },
    { label: "One format", hint: "Every copy in the same format", checked: filter.kind === "same", onSelect: () => refilter({ kind: "same" }) },
    "divider",
    { heading: "Made of exactly these formats" },
    ...allFormats.map((f): MenuItem => {
      const on = exactly.includes(f);
      return { label: f.toUpperCase(), checked: on, onSelect: () => refilter({ kind: "exactly", formats: on ? exactly.filter((x) => x !== f) : [...exactly, f] }) };
    }),
  ];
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
  const filtering = filter.kind !== "all";
  const batch = busy ? (
    <button type="button" className="btn btn-quiet dup-batch" disabled>
      <Icon name="layers" size={15} /> Batch actions <Icon name="chevronDown" size={14} />
    </button>
  ) : (
    <Menu
      label="Batch actions"
      className="btn btn-quiet dup-batch"
      items={batchItems}
      trigger={
        <>
          <Icon name="layers" size={15} /> Batch actions <Icon name="chevronDown" size={14} />
        </>
      }
    />
  );

  if (!groups)
    return (
      <div className="dup-review">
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

  const queue = (
    <section className="dup-card dup-queue" aria-label="Review queue">
      <header className="dup-queue-head">
        <h2>Review queue</h2>
        <span className="dup-badge">{shown.length.toLocaleString()}</span>
      </header>
      <div className="dup-queue-tools">
        <span className="dup-search">
          <Icon name="search" size={14} />
          <SearchBox className="input" value={query} onValue={(q) => { setQuery(q); setPage(0); }} placeholder="Find a set…" aria-label="Find a set" />
        </span>
        <Menu
          label="Formats"
          align="start"
          className={`btn btn-quiet dup-formats${filtering ? " is-on" : ""}`}
          items={formatItems}
          trigger={
            <>
              Formats <Icon name="chevronDown" size={14} />
            </>
          }
        />
        {phone && batch}
      </div>
      {filter.kind === "exactly" && exactly.length === 0 ? (
        <p className="muted dup-empty">Pick the formats a set should be made of.</p>
      ) : !shown.length ? (
        <p className="muted dup-empty">{list.length ? "No sets match." : "All sorted. No more duplicates to look at."}</p>
      ) : (
        <ul className="dup-queue-list">
          {onPage.map((g) => {
            const on = set?.key === g.key;
            return (
              <li key={g.key}>
                <button
                  type="button"
                  className={`dup-queue-item${on ? " is-on" : ""}`}
                  aria-current={on ? "true" : undefined}
                  onClick={() => {
                    setPicked(g.key);
                    if (phone) setPhoneSet(true);
                  }}
                >
                  <span className="dup-queue-text">
                    <span className="dup-queue-title">{g.books[0].title}</span>
                    <span className="dup-queue-facts">
                      {copies(g.books.length)} · {setFormats(g).map((f) => f.toUpperCase()).join(", ")}
                    </span>
                  </span>
                  <Icon name="chevronRight" size={16} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {shown.length > 0 && (
        <footer className="dup-queue-foot">
          <span>
            {(pageNow * size_ + 1).toLocaleString()}–{Math.min(shown.length, (pageNow + 1) * size_).toLocaleString()} of {sets(shown.length)}
          </span>
          <span className="dup-pager">
            <button type="button" className="icon-btn" aria-label="Previous sets" disabled={pageNow === 0} onClick={() => setPage(pageNow - 1)}>
              <Icon name="chevronLeft" size={16} />
            </button>
            <button type="button" className="icon-btn" aria-label="Next sets" disabled={pageNow >= pages - 1} onClick={() => setPage(pageNow + 1)}>
              <Icon name="chevronRight" size={16} />
            </button>
          </span>
        </footer>
      )}
    </section>
  );

  const compare = work ? (
    <section className="dup-card dup-compare">
      <WorkProgress work={work} onStop={() => (stop.current = true)} />
    </section>
  ) : set ? (
    <SetComparison
      key={set.key}
      set={set}
      index={setIndex}
      total={shown.length}
      ticked={ticked(set)}
      order={order}
      onTick={(id, on) => tick(set, id, on)}
      onCover={() => void shareOne(set)}
      onNotDuplicates={() => dismiss(set)}
      onKeepTogether={() => void keepOne(set)}
      onReview={() => setConfirming(true)}
      busy={busy}
    />
  ) : (
    <section className="dup-card dup-compare">
      <p className="muted dup-empty">{list.length ? "Pick a set in the queue to compare its copies." : "All sorted. No more duplicates to look at."}</p>
    </section>
  );

  const going = set ? set.books.filter((b) => ticked(set).includes(b.id)) : [];
  const keeper = set ? keeperAfter(set, going, order) : null;

  return (
    <div className={`dup-review${phone ? " is-phone" : ""}`}>
      {!phone && <div className="dup-toolbar">{batch}</div>}
      {phone ? ((phoneSet && set) || work ? compare : queue) : (
        <div className="dup-columns">
          {queue}
          {compare}
        </div>
      )}
      {(!phone || !phoneSet) && (
        <div className="dup-done">
          <button type="button" className="btn btn-quiet" disabled={busy} onClick={onDone}>
            Done
          </button>
        </div>
      )}
      {confirming && set && keeper && (
        <ConfirmDialog
          title={`Remove ${going.length === 1 ? `the ${copyName(going[0], set.books)} copy` : copies(going.length)} of “${set.books[0].title}”?`}
          body={[
            `The ${andList(going.map((b) => copyName(b, set.books)))} ${going.length === 1 ? "copy leaves" : "copies leave"} your library on every device (${size(going)}). The ${copyName(keeper, set.books)} stays.`,
            going.some(hasYourReading) ? `Your notes, highlights, place, rating, tags and collections on ${going.length === 1 ? "it" : "them"} move to the ${copyName(keeper, set.books)} first.` : "",
          ]
            .filter(Boolean)
            .join(" ")}
          confirm={going.length === 1 ? "Remove copy" : "Remove copies"}
          danger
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

/** One set, its copies side by side: what tells them apart, and which to remove. */
function SetComparison({
  set,
  index,
  total,
  ticked,
  order,
  onTick,
  onCover,
  onNotDuplicates,
  onKeepTogether,
  onReview,
  busy,
}: {
  set: DuplicateGroup;
  index: number;
  total: number;
  ticked: string[];
  order: string[];
  onTick: (id: string, on: boolean) => void;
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
  const all = going.length === books.length;
  const keeper = keeperAfter(set, going, order);
  const reason = [set.reason.replace(/\.?$/, "."), !sameText(authors) ? "The author credits differ." : "", !sameText(titles) ? "The titles differ." : ""]
    .filter(Boolean)
    .join(" ");
  /** A cell that differs from the first copy's is tinted, as in embre's picture. */
  const differs = (values: string[], i: number) => !sameText(values) && values[i] !== values[0];
  const cols = { "--copies": books.length } as React.CSSProperties;
  const row = (label: string, cell: (b: DuplicateBook, i: number) => React.ReactNode, tint?: (i: number) => string) => (
    <div className="dup-row" role="row">
      <div className="dup-label" role="rowheader">{label}</div>
      {books.map((b, i) => (
        <div key={b.id} role="cell" className={`dup-cell ${tint?.(i) ?? ""}`.trim()}>
          {cell(b, i)}
        </div>
      ))}
    </div>
  );
  return (
    <section className="dup-card dup-compare" aria-label={`Set ${index + 1} of ${total}`}>
      <header className="dup-compare-head">
        <div>
          <p className="dup-eyebrow">Set comparison</p>
          <h2 className="dup-title">{books[0].title}</h2>
          <p className="dup-reason">{reason}</p>
        </div>
        <span className="dup-count">
          Set {index + 1} of {total}
        </span>
      </header>
      <div className="dup-body">
        <div className="dup-table" role="table" aria-label="Copies side by side" style={cols}>
          {row("Copies", (b) => (
            <div className="dup-copy">
              <BookCover book={b} size="s" />
              <span className="dup-copy-text">
                <strong className="dup-format">{b.format.toUpperCase()}</strong>
                <span>{b.fileSize ? formatBytes(b.fileSize) : "Size unknown"}</span>
                {b.availability === "cloud" && <span className="dup-small">In the cloud</span>}
              </span>
            </div>
          ))}
          {!sameText(titles) && row("Title", (b) => b.title, (i) => (differs(titles, i) ? "is-different" : ""))}
          {row("Author credit", (_, i) => authors[i] || "No author", (i) => (differs(authors, i) ? "is-different" : ""))}
          {row("Cover size", (b) =>
            b.coverSize ? (
              <>
                {b.coverSize[0]} × {b.coverSize[1]}
                {sizesDiffer && area(b) === largest && <span className="dup-small">Larger</span>}
              </>
            ) : (
              "No cover"
            ),
          )}
          {row("Reading", (b) => readingOf(b))}
          {row("Added", (b) => new Date(b.addedAt).toLocaleDateString())}
          {row(
            "Remove copy",
            (b) => {
              const on = ticked.includes(b.id);
              return (
                <label className="dup-tick">
                  <input type="checkbox" checked={on} onChange={(e) => onTick(b.id, e.target.checked)} aria-label={`Remove the ${copyName(b, books)} copy`} />
                  <span>{on ? "Selected" : "Not selected"}</span>
                </label>
              );
            },
            (i) => (ticked.includes(books[i].id) ? "is-going" : ""),
          )}
        </div>
        <div className="dup-cover-art">
          <Icon name="image" size={20} />
          <span className="dup-cover-text">
            <strong>Cover artwork</strong>
            <span>{canShareCover(set) ? `Use the larger cover on ${books.length === 2 ? "both" : "all"} copies. No files are removed.` : "Every copy already has the sharpest cover."}</span>
          </span>
          {canShareCover(set) && (
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={onCover}>
              Use sharpest cover
            </button>
          )}
        </div>
        <p className={`dup-status${all ? " is-warning" : ""}`} aria-live="polite">
          <Icon name={all ? "warning" : "info"} size={15} />
          {all ? (
            <span>Every copy is ticked. Leave one unticked: a set always keeps a copy.</span>
          ) : going.length && keeper ? (
            <span>
              <strong>{andList(going.map((b) => copyName(b, books)))} selected.</strong> The {copyName(keeper, books)} stays.
              {going.some(hasYourReading) ? " Your notes and place move to it." : ""} Nothing is removed until you confirm.
            </span>
          ) : (
            <span>Tick the copies to remove. Nothing is removed until you confirm.</span>
          )}
        </p>
      </div>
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
          <Icon name="link" size={14} /> Keep together
        </button>
        <button type="button" className="btn btn-danger dup-remove" disabled={busy || !going.length || all} onClick={onReview}>
          <Icon name="trash" size={14} /> Review removal ({going.length})
        </button>
      </footer>
    </section>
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
