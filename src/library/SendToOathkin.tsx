// Share to Oathkin (embre, 28 November): books go only to someone saved in
// Oathkin, chosen here. When TBV opens and each time it comes back to the
// front, oaths asked of this library are shown for Accept or Decline, and
// what Oathkin sent is brought in (FriendShare.swift). What goes wrong is
// shown, and kept on the Sync activity page (embre, 29 November).

import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview, Friend, OathAsked } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";

let listener: ((books: BookPreview[]) => void) | null = null;

/** Sent when Oathkin changes here (an oath accepted), so lists of them reload. */
export const OATHKIN_CHANGED = "tbv:oathkin-changed";

/** Opens the Oathkin to choose from, for these books. */
export function askOathkin(books: BookPreview[]) {
  listener?.(books);
}

export function SendToOathkinHost() {
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [asked, setAsked] = useState<OathAsked[]>([]);
  const [answering, setAnswering] = useState(false);
  const toast = useToast();
  useEffect(() => {
    listener = (next) => {
      setBooks(next);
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
    close();
    toast(books.length === 1 ? `Sending “${books[0].title}” to ${who}…` : `Sending ${books.length} books to ${who}…`);
    void api.sendToFriend!(books.map((b) => b.id), friend.code).then(
      ({ shared, skipped }) => {
        const title = (id: string) => books.find((b) => b.id === id)?.title ?? "a book";
        if (skipped.length) toast(skipped.length === 1 ? `Couldn't send “${title(skipped[0][0])}”: ${skipped[0][1]}` : `Couldn't send ${skipped.length} of the books.`);
        else if (shared) toast(`Sent to ${who}.`);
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
        )
      }
      confirm="Send"
      confirmDisabled={!chosen}
      onConfirm={send}
      onCancel={close}
    />
  );
}
