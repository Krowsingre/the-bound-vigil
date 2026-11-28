// Send to Oathkin (embre, 28 November): books go only to someone saved in
// Oathkin, chosen here. What Oathkin sent this library is brought in when TBV
// opens and each time it comes back to the front (FriendShare.swift).

import { useEffect, useState } from "react";
import { api } from "../api";
import type { BookPreview, Friend } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";

let listener: ((books: BookPreview[]) => void) | null = null;

/** Opens the Oathkin to choose from, for these books. */
export function askOathkin(books: BookPreview[]) {
  listener?.(books);
}

export function SendToOathkinHost() {
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const toast = useToast();
  useEffect(() => {
    listener = (next) => {
      setBooks(next);
      setChosen(null);
      setFriends(null);
      void api.friends().then(
        (list) => {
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
  // What Oathkin sent, when TBV opens and whenever it comes back to the front.
  useEffect(() => {
    if (!api.checkDeliveries) return;
    const check = () =>
      void api.checkDeliveries!().then(
        (count) => count > 0 && toast(count === 1 ? "The book is being added to your library." : `${count} books are being added to your library.`),
        () => {},
      );
    const visible = () => document.visibilityState === "visible" && check();
    check();
    document.addEventListener("visibilitychange", visible);
    return () => document.removeEventListener("visibilitychange", visible);
  }, [toast]);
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
      title="Send to Oathkin"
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
