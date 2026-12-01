// Share to Oathkin (embre, 28 November): books go only to someone saved in
// Oathkin, chosen here. When TBV opens and each time it comes back to the
// front, oaths asked of this library are shown for Accept or Decline, and
// what Oathkin sent is brought in (FriendShare.swift). What goes wrong is
// shown, and kept on the Sync activity page (embre, 29 November).
// Several books can go as a collection, which arrives as a new one in their
// Compendium (embre, 30 November).

import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview, Friend, OathAsked } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";

let listener: ((books: BookPreview[], collection?: string) => void) | null = null;

/** Sent when Oathkin changes here (an oath accepted), so lists of them reload. */
export const OATHKIN_CHANGED = "tbv:oathkin-changed";

/** Opens the Oathkin to choose from, for these books. From a collection, its
 * name: they're sent as that collection. */
export function askOathkin(books: BookPreview[], collection?: string, onDone?: () => void) {
  whenSent = onDone ?? null;
  listener?.(books, collection);
}
/** Runs once sending starts (a selection closes then), never on Cancel. */
let whenSent: (() => void) | null = null;

/** The name of a collection made by hand that holds every one of these books, if any. */
async function sharedCollection(books: BookPreview[]): Promise<string | null> {
  try {
    const [{ collections }, ...each] = await Promise.all([api.getCollectionsOverview(), ...books.slice(0, 500).map((b) => api.collectionsForBook(b.id))]);
    if (books.length > 500) return null;
    const common = each.reduce((all, ids) => all.filter((id) => ids.includes(id)));
    return collections.find((c) => common.includes(c.id) && c.kind !== "shelf" && !c.rules)?.name ?? null;
  } catch {
    return null;
  }
}

export function SendToOathkinHost() {
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [asCollection, setAsCollection] = useState(false);
  const [collectionName, setCollectionName] = useState("");
  const [asked, setAsked] = useState<OathAsked[]>([]);
  const [answering, setAnswering] = useState(false);
  const toast = useToast();
  useEffect(() => {
    listener = (next, collection) => {
      setBooks(next);
      setAsCollection(!!collection);
      setCollectionName(collection ?? "");
      // Books all in one collection of yours: its name is ready, should they go as one.
      if (!collection && next.length > 1) void sharedCollection(next).then((name) => name && setCollectionName((typed) => typed || name));
      setChosen(null);
      setFriends(null);
      void api.friends().then(
        (all) => {
          // Only those bound: an oath still waiting can't take books yet.
          const list = all.filter((f) => !f.pending);
          setFriends(list);
          if (list.length === 1) setChosen(list[0].code);
        },
        (e: unknown) => toast(String(e)),
      );
    };
    return () => {
      listener = null;
    };
  }, [toast]);
  // Oaths, then what Oathkin sent, when TBV opens and whenever it comes back to the front.
  useEffect(() => {
    if (!api.checkDeliveries) return;
    let busy = false;
    const check = async () => {
      if (busy) return;
      busy = true;
      try {
        if (api.checkOaths) {
          setAsked(await api.checkOaths());
          // Oaths answered elsewhere were settled: lists of Oathkin reload.
          window.dispatchEvent(new CustomEvent(OATHKIN_CHANGED));
        }
      } catch (e) {
        toast(`Couldn't look for oaths: ${String(e)}`);
      }
      try {
        const { count, problems } = await api.checkDeliveries!();
        if (count > 0) toast(count === 1 ? "The book is being added to your library." : `${count} books are being added to your library.`);
        if (problems.length) toast(problems[0]);
      } catch (e) {
        toast(`Couldn't bring in books from Oathkin: ${String(e)}`);
      } finally {
        busy = false;
      }
    };
    const visible = () => document.visibilityState === "visible" && void check();
    void check();
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [toast]);
  const oath = asked[0];
  if (oath && !books) {
    const who = oath.moniker || oath.code;
    const answer = (accept: boolean) => {
      setAnswering(true);
      void api.answerOath!(oath, accept).then(
        () => {
          toast(accept ? `Bound oaths with ${who}.` : `Declined ${who}'s oath.`);
          window.dispatchEvent(new CustomEvent(OATHKIN_CHANGED));
          setAsked((all) => all.slice(1));
        },
        (e: unknown) => toast(String(e)),
      ).finally(() => setAnswering(false));
    };
    // Outside the box, or Escape: asked again next time.
    const later = () => setAsked((all) => all.slice(1));
    return (
      <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && later()}>
        <div className="dialog confirm-dialog" role="alertdialog" aria-label={`${who} wants to bind oaths`} onKeyDown={(e) => e.key === "Escape" && later()}>
          <h2>{who} wants to bind oaths</h2>
          <p className="muted">{oath.code}</p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" disabled={answering} onClick={() => answer(false)}>
              Decline
            </button>
            <button type="button" className="btn btn-primary" disabled={answering} onClick={() => answer(true)}>
              Accept
            </button>
          </div>
        </div>
      </div>
    );
  }
  if (!books) return null;
  const close = () => setBooks(null);
  const send = () => {
    const friend = friends?.find((f) => f.code === chosen);
    if (!friend) return;
    const who = friend.name || friend.code;
    const collection = asCollection ? collectionName.trim() : "";
    close();
    const done = whenSent;
    whenSent = null;
    done?.();
    toast(collection ? `Sending ${collection} to ${who}…` : books.length === 1 ? `Sending “${books[0].title}” to ${who}…` : `Sending ${books.length} books to ${who}…`);
    void api.sendToFriend!(books.map((b) => b.id), friend.code, collection || undefined).then(
      ({ shared, skipped }) => {
        const title = (id: string) => books.find((b) => b.id === id)?.title ?? "a book";
        // Only what really went is counted (embre, 1 December).
        const sent = shared === 1 ? "1 book" : `${shared} books`;
        if (skipped.length) toast(shared ? `Sent ${sent} to ${who}. ${skipped.length} failed.` : skipped.length === 1 ? `Couldn't send “${title(skipped[0][0])}”: ${skipped[0][1]}` : `Couldn't send ${skipped.length} books.`);
        else if (shared) toast(collection ? `Sent ${collection} to ${who}.` : `Sent ${sent} to ${who}.`);
      },
      (e: unknown) => toast(`Couldn't send to ${who}: ${String(e)}`),
    );
  };
  return (
    <ConfirmDialog
      title="Share to Oathkin"
      body={
        friends === null ? null : friends.length === 0 ? (
          <p className="muted">No oaths yet sworn.</p>
        ) : (
          <>
          {books.length > 1 && (
            <div className="oathkin-collection">
              <div className="oathkin-collection-switch">
                <span id="oathkin-as-collection">Send as a collection</span>
                <button
                  type="button"
                  role="switch"
                  className="switch"
                  aria-labelledby="oathkin-as-collection"
                  aria-checked={asCollection}
                  onClick={() => setAsCollection(!asCollection)}
                >
                  <span className="switch-knob" aria-hidden />
                </button>
              </div>
              {asCollection && (
                <input
                  className="input"
                  value={collectionName}
                  onChange={(e) => setCollectionName(e.target.value)}
                  placeholder="Collection name"
                  aria-label="Collection name"
                  maxLength={120}
                />
              )}
            </div>
          )}
          <ul className="oathkin-choices" role="radiogroup" aria-label="Oathkin">
            {friends.map((f) => (
              <li key={f.code}>
                <label>
                  <input type="radio" name="oathkin" checked={chosen === f.code} onChange={() => setChosen(f.code)} />
                  <span>{f.name || f.code}</span>
                  {f.name && <span className="muted">{f.code}</span>}
                </label>
              </li>
            ))}
          </ul>
          </>
        )
      }
      confirm="Send"
      confirmDisabled={!chosen || (asCollection && !collectionName.trim())}
      onConfirm={send}
      onCancel={close}
    />
  );
}
