// "Send with LocalSend": any book menu, or the Library's Actions menu, asks
// for this dialog; the one host in App shows it, for books, documents and
// audiobooks alike. It finds devices nearby with LocalSend open, sends to the
// one chosen once its person accepts, and shows how it's going. A whole
// collection can go too (embre, 27 December): all its books, fetched first
// when they aren't downloaded here, arriving as that collection on another TBV.

import { useCallback, useEffect, useRef, useState } from "react";
import { api, isHome, isWeb } from "../api";
import type { BookPreview, CollectionRef, LocalSendSending, NearbyDevice } from "../api/types";
import type { MenuEntry } from "../components/Menu";
import { Icon } from "../components/Icon";
import { ProgressBar } from "../components/ProgressBar";
import { useToast } from "../components/Toast";
import { kindOf } from "../lib/queryBooks";
import { Dialog } from "../components/Dialog";

type Asked = { books: BookPreview[]; collection: string | null };

let listener: ((asked: Asked) => void) | null = null;

/** The web version and the at-home phone page can't reach devices nearby. */
export const canSendWithLocalSend = !isWeb && !isHome;

/** Runs once sending starts (a selection closes then), never on Cancel. */
let whenSent: (() => void) | null = null;

/** `collection`: the name they go as, which another TBV makes into a collection. */
export function askSendWithLocalSend(books: BookPreview[], onDone?: () => void, collection?: string) {
  if (!books.length) return;
  whenSent = onDone ?? null;
  listener?.({ books, collection: collection?.trim() || null });
}

/** "Share with Grimoire…" for a collection's menu, in every place one shows
 *  (Compendium, Sanctum, the collection's own page): all its books go. One you
 *  made arrives on another TBV as a collection by its name; a smart list's or
 *  a device's books arrive as books. */
export function collectionGrimoireEntries(ref: CollectionRef, name: string, toast: (message: string) => void): MenuEntry[] {
  if (!canSendWithLocalSend) return [];
  const asCollection = ref.kind === "collection" && !ref.id.startsWith("shelf:");
  return [
    {
      label: "Share with Grimoire…",
      icon: "upload",
      onSelect: () =>
        void api.getCollection(ref).then(
          ({ books }) => (books.length ? askSendWithLocalSend(books, undefined, asCollection ? name : undefined) : toast(`${name} has no books to send.`)),
          (e: unknown) => toast(String(e).replace(/^Error: /, "")),
        ),
    },
  ];
}

type Stage = { at: "choosing" } | { at: "sending"; to: NearbyDevice; progress: LocalSendSending | null };

export function SendWithLocalSendHost() {
  const [books, setBooks] = useState<BookPreview[] | null>(null);
  const [collection, setCollection] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [stage, setStage] = useState<Stage>({ at: "choosing" });
  const toast = useToast();
  useEffect(() => {
    listener = (asked) => {
      // One send at a time: while one is going, asking again shows it.
      setStage((now) => {
        if (now.at === "choosing") {
          setBooks(asked.books);
          setCollection(asked.collection);
        }
        return now;
      });
      setShown(true);
    };
    return () => {
      listener = null;
    };
  }, []);
  useEffect(() => api.onLocalSendSending((progress) => setStage((now) => (now.at === "sending" ? { ...now, progress } : now))), []);

  const send = (to: NearbyDevice) => {
    if (!books) return;
    setStage({ at: "sending", to, progress: null });
    const done = whenSent;
    whenSent = null;
    done?.();
    api.sendWithLocalSend(to, books.map((b) => b.id), collection ?? undefined).then(
      ({ sent, skipped }) => {
        const word = wordFor(books);
        const counted = sent === 1 ? `1 ${word.replace(/s$/, "")}` : `${sent} ${word}`;
        // Another TBV gets them as the collection; other apps get the books.
        const what = collection && to.deviceModel === TBV_MODEL ? `${collection} (${counted})` : counted;
        const left = skipped.length ? ` ${skipped.length === 1 ? `“${skipped[0][0]}” couldn't go: ${skipped[0][1]}` : `${skipped.length} couldn't go.`}` : "";
        toast(sent ? `Sent ${what} to ${to.alias}.${left}` : skipped.length ? `Nothing was sent.${left}` : `${to.alias} already has them.`);
        finish();
      },
      (e) => {
        toast(String(e).replace(/^Error: /, ""));
        finish();
      },
    );
  };
  const finish = () => {
    setStage({ at: "choosing" });
    setBooks(null);
    setCollection(null);
    setShown(false);
  };

  if (!books || !shown) return null;
  const counted = books.length === 1 ? (collection ? `1 ${wordFor(books).replace(/s$/, "")}` : books[0].title) : `${books.length} ${wordFor(books)}`;
  const what = collection ? `${collection} · ${counted}` : counted;
  const close = () => (stage.at === "sending" ? setShown(false) : finish());
  return (
    <Dialog className="dialog send-dialog" aria-label="Send with Grimoire" onClose={close}>
      <h2>Send with Grimoire</h2>
      <p className="muted add-dialog-book">{what}</p>
      {stage.at === "choosing" ? (
        <Devices onSend={send} onClose={close} />
      ) : (
        <>
          {stage.progress?.getting ? (
            <div className="localsend-progress">
              <p>
                Getting {stage.progress.books > 1 ? `${stage.progress.book} of ${stage.progress.books}` : "it"} ready: {stage.progress.title}
              </p>
              <ProgressBar value={stage.progress.books ? (stage.progress.book - 1) / stage.progress.books : null} label="Getting the books ready" />
            </div>
          ) : stage.progress ? (
            <div className="localsend-progress">
              <p>
                {stage.progress.books > 1 && `${stage.progress.book} of ${stage.progress.books}: `}
                {stage.progress.title}
              </p>
              <ProgressBar value={stage.progress.size ? stage.progress.bytes / stage.progress.size : null} label={`Sending to ${stage.to.alias}`} />
            </div>
          ) : (
            <p className="localsend-waiting">
              Waiting for {stage.to.alias} to accept. Tap <strong>Accept</strong> on that device.
            </p>
          )}
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => void api.stopSendingWithLocalSend()}>
              <Icon name="stop" size={16} /> Stop
            </button>
            <button type="button" className="btn btn-primary" onClick={close}>
              Hide
            </button>
          </div>
        </>
      )}
    </Dialog>
  );
}

/** How another TBV names itself to LocalSend devices (tbv-core localsend.rs). */
const TBV_MODEL = "The Bound Vigil";

/** "documents" when they're all documents, and so on; "books" when mixed. */
function wordFor(books: BookPreview[]): string {
  const kinds = new Set(books.map((b) => kindOf(b.format)));
  return kinds.size === 1 ? [...kinds][0] : "books";
}

/** The devices found nearby, and a way to type one's address in. */
function Devices({ onSend, onClose }: { onSend: (to: NearbyDevice) => void; onClose: () => void }) {
  const [devices, setDevices] = useState<NearbyDevice[] | null>(null);
  const [looking, setLooking] = useState(false);
  const [address, setAddress] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const look = useCallback(() => {
    setLooking(true);
    api.localSendNearby().then(
      (found) => {
        if (!alive.current) return;
        setDevices(found);
        setLooking(false);
      },
      (e) => {
        if (!alive.current) return;
        setDevices([]);
        setProblem(String(e).replace(/^Error: /, ""));
        setLooking(false);
      },
    );
  }, []);
  useEffect(look, [look]);

  const typed = (e: React.FormEvent) => {
    e.preventDefault();
    setProblem(null);
    api.localSendDeviceAt(address).then(onSend, (err) => setProblem(String(err).replace(/^Error: /, "")));
  };

  return (
    <>
      {devices === null ? (
        <p className="muted send-empty" aria-busy="true">
          Looking for devices nearby…
        </p>
      ) : (
        <>
          <ul className="send-list">
            {devices.map((d) => (
              <li key={d.fingerprint}>
                <button type="button" className="send-choice" onClick={() => onSend(d)}>
                  <Icon name={d.deviceType === "mobile" ? "phone" : "computer"} size={20} />
                  <span className="send-choice-text">
                    <span className="send-choice-name">{d.alias}</span>
                    <span className="send-choice-note">{d.address}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {!devices.length && (
            <p className="muted send-empty">
              No devices found. On the other device, open TBV and turn on Receive with Grimoire (or open the LocalSend app), keep it on the same Wi-Fi, then look again.
            </p>
          )}
        </>
      )}
      <form className="localsend-address" onSubmit={typed}>
        <label htmlFor="localsend-address">Not listed? Type the address shown under Receive with Grimoire on the other device.</label>
        <span className="localsend-address-row">
          <input id="localsend-address" className="input" value={address} placeholder="192.168.1.20" inputMode="decimal" onChange={(e) => setAddress(e.target.value)} />
          <button type="submit" className="btn btn-quiet" disabled={!address.trim()}>
            Send
          </button>
        </span>
      </form>
      {problem && <p className="send-desktop-only">{problem}</p>}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" disabled={looking} onClick={look}>
          <Icon name="sync" size={16} /> {looking ? "Looking…" : "Look again"}
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Close
        </button>
      </div>
    </>
  );
}
