// Discover › Commune › Servers: seedboxes, NAS drives and other computers to bring
// books and audiobooks in from, over FTP, FTPS, SFTP or WebDAV.

import { useCallback, useEffect, useState } from "react";
import { useRangePick, withShift } from "../lib/rangePick";
import { api, isApp } from "../api";
import { NO_SERVER_QUEUE, SERVERS_DESKTOP_ONLY } from "../api/serverStub";
import type { InArchiveHint, RemoteEntry, ServerInput, ServerQueueView, ServerListing, ServerProtocol, ServerView } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { DiscoverCard } from "../browse/DiscoverPage";
import { AtChoice, AtRow, AtSection, usePhone } from "./attune";
import { formatBytes, Segmented } from "./controls";
import { Dialog } from "../components/Dialog";
import { oneAtATime } from "../lib/oneAtATime";

const PROTOCOLS: { value: ServerProtocol; label: string }[] = [
  { value: "sftp", label: "SFTP (SSH)" },
  { value: "ftps", label: "FTPS" },
  { value: "ftp", label: "FTP" },
  { value: "webdavs", label: "WebDAV" },
];

const web = (p: ServerProtocol) => p === "webdav" || p === "webdavs";
const usualPort = (p: ServerProtocol) => (p === "sftp" ? 22 : p === "webdavs" ? 443 : p === "webdav" ? 80 : 21);
const LABEL: Record<ServerProtocol, string> = { sftp: "SFTP", ftps: "FTPS", ftp: "FTP", webdavs: "WebDAV", webdav: "WebDAV (http)" };

/** A WebDAV address pasted whole (https://nas.local:5006/books) is split into
 * its parts: http or https, the address, the port and the folder. */
export function splitAddress(text: string): Partial<ServerInput> | null {
  const m = /^(https?):\/\/([^/:?#\s]+)(?::(\d{1,5}))?(\/[^?#]*)?/i.exec(text.trim());
  if (!m) return null;
  const protocol: ServerProtocol = m[1].toLowerCase() === "https" ? "webdavs" : "webdav";
  const folder = m[4] && m[4] !== "/" ? decodeURIComponent(m[4]).replace(/\/+$/, "") : undefined;
  return { protocol, host: m[2], port: m[3] ? Number(m[3]) : usualPort(protocol), ...(folder ? { folder } : {}) };
}

const EMPTY: ServerInput = {
  id: null,
  name: "",
  protocol: "sftp",
  host: "",
  port: 22,
  username: "",
  password: null,
  login: "password",
  keyFile: null,
  folder: "",
};

const plain = (e: unknown) => String(e).replace(/^Error: /, "");
const NEW_KEY = "new-host-key:";

/** What to ask before a server's key is trusted. */
interface KeyQuestion {
  server: ServerView;
  fingerprint: string;
  /** Tried again once the key is trusted. */
  then: (server: ServerView) => void;
  cancel: () => void;
}

export function ServersCard() {
  const toast = useToast();
  const phone = usePhone();
  const [servers, setServers] = useState<ServerView[] | null>(null);
  const [editing, setEditing] = useState<ServerInput | null>(null);
  const [browsing, setBrowsing] = useState<ServerView | null>(null);
  const [question, setQuestion] = useState<KeyQuestion | null>(null);
  const [removing, setRemoving] = useState<ServerView | null>(null);

  const load = useCallback(() => {
    api.listServers().then(setServers, () => setServers([]));
  }, []);
  useEffect(load, [load]);

  /** Runs `work`, asking about the server's key first if it's new to TBV. */
  const withKey = useCallback(
    async (server: ServerView, work: (server: ServerView) => Promise<void>, onError: (message: string) => void) => {
      try {
        await work(server);
      } catch (e) {
        const message = plain(e);
        if (message.startsWith(NEW_KEY)) {
          setQuestion({
            server,
            fingerprint: message.slice(NEW_KEY.length),
            then: (trusted) => void work(trusted).catch((e2) => onError(plain(e2))),
            cancel: () => onError("TBV didn't connect, because the server's key wasn't trusted."),
          });
        } else {
          onError(message);
        }
      }
    },
    [],
  );

  return (
    <>
      {phone ? (
        <AtSection id="servers" title="Servers">
          <FilesAtOnce phone />
          {servers?.map((s) => (
            <AtRow key={s.id} label={s.name} hint={`${LABEL[s.protocol]} · ${s.host}`}>
              <button type="button" className="btn btn-quiet" onClick={() => setBrowsing(s)}>
                Browse
              </button>
              <button type="button" className="icon-btn" aria-label={`Change ${s.name}`} onClick={() => setEditing({ ...s, password: null })}>
                <Icon name="edit" size={16} />
              </button>
              <button type="button" className="icon-btn" aria-label={`Remove ${s.name}`} onClick={() => setRemoving(s)}>
                <Icon name="trash" size={16} />
              </button>
            </AtRow>
          ))}
          {editing ? (
            <div className="at-ios-form">
            <ServerForm
              initial={editing}
              saved={servers?.find((s) => s.id === editing.id) ?? null}
              withKey={withKey}
              onSaved={(s) => {
                setServers((list) => (list?.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...(list ?? []), s]));
                setEditing((e) => (e ? { ...e, id: s.id } : e));
              }}
              onClose={() => setEditing(null)}
            />
            </div>
          ) : (
            <div className="at-row">
              <button type="button" className="at-ios-text-btn" disabled={!isApp && servers === null} onClick={() => setEditing(EMPTY)}>
                Add a server
              </button>
            </div>
          )}
        </AtSection>
      ) : (
      <DiscoverCard
        id="servers"
        icon="database"
        title="Servers"
        className="geas-servers"
        lede="Bring in books, documents and audiobooks from a seedbox, a NAS or another computer."
      >
        {!isApp && <p className="settings-row-hint">{SERVERS_DESKTOP_ONLY}</p>}
        {servers && servers.length > 0 && (
          <ul className="ereader-list server-list">
            {servers.map((s) => (
              <li key={s.id} className="ereader-item server-item">
                <Icon name="database" size={20} />
                <span>
                  <span className="settings-row-label">{s.name}</span>
                  <span className="settings-row-hint">
                    {LABEL[s.protocol]} · {s.username ? `${s.username}@` : ""}
                    {s.host}
                    {s.port !== usualPort(s.protocol) ? `:${s.port}` : ""}
                    {s.folder ? ` · starts in ${s.folder}` : ""}
                  </span>
                </span>
                <span className="server-actions">
                  <button type="button" className="btn btn-primary" onClick={() => setBrowsing(s)}>
                    <Icon name="download" size={16} /> Browse
                  </button>
                  <button
                    type="button"
                    className="icon-btn"
                    aria-label={`Change ${s.name}`}
                    title="Change"
                    onClick={() => setEditing({ ...s, password: null })}
                  >
                    <Icon name="edit" size={16} />
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Remove ${s.name}`} title="Remove" onClick={() => setRemoving(s)}>
                    <Icon name="trash" size={16} />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <FilesAtOnce />
        {editing ? (
          <ServerForm
            initial={editing}
            saved={servers?.find((s) => s.id === editing.id) ?? null}
            withKey={withKey}
            onSaved={(s) => {
              setServers((list) => (list?.some((x) => x.id === s.id) ? list.map((x) => (x.id === s.id ? s : x)) : [...(list ?? []), s]));
              setEditing((e) => (e ? { ...e, id: s.id } : e));
            }}
            onClose={() => setEditing(null)}
          />
        ) : (
          <div className="geas-foot">
            <button type="button" className="btn btn-quiet" disabled={!isApp && servers === null} onClick={() => setEditing(EMPTY)}>
              <Icon name="plus" size={16} /> Add a server
            </button>
          </div>
        )}
      </DiscoverCard>
      )}

      {browsing && (
        <BrowseDialog
          server={browsing}
          withKey={withKey}
          onClose={() => setBrowsing(null)}
          onStarted={(count) => {
            if (count === 0) return toast("Nothing to bring in: you have those already.");
            toast(
              `${count === 1 ? "It's" : "They're"} on the Imports page, and added to your library as ${count === 1 ? "it arrives" : "they arrive"}. You can keep choosing.`,
            );
          }}
        />
      )}

      {question && (
        <div
          className="dialog-backdrop"
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return;
            question.cancel();
            setQuestion(null);
          }}
        >
          <div className="dialog confirm-dialog" role="alertdialog" aria-label="Is this your server?">
            <h2>Is this your server?</h2>
            <p className="muted">
              TBV hasn't connected to {question.server.host} before. It shows this fingerprint, which works like the server's ID card:
            </p>
            <p className="server-fingerprint">{question.fingerprint}</p>
            <p className="muted">
              If your provider lists the same fingerprint, or you set this server up yourself, choose Trust. If TBV ever sees a
              different one for this server, it will stop and tell you.
            </p>
            <div className="dialog-actions">
              <button
                type="button"
                className="btn btn-quiet"
                onClick={() => {
                  question.cancel();
                  setQuestion(null);
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  const q = question;
                  setQuestion(null);
                  api.trustServerKey(q.server.id, q.fingerprint).then(
                    (trusted) => {
                      setServers((list) => list?.map((x) => (x.id === trusted.id ? trusted : x)) ?? list);
                      q.then(trusted);
                    },
                    (e) => toast(plain(e)),
                  );
                }}
              >
                Trust
              </button>
            </div>
          </div>
        </div>
      )}

      {removing && (
        <Dialog className="dialog confirm-dialog" role="alertdialog" aria-label={`Remove ${removing.name}?`} onClose={() => setRemoving(null)}>
          <h2>Remove {removing.name}?</h2>
          <p className="muted">TBV forgets this server and its password. Books already brought in stay in your library.</p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setRemoving(null)}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-danger"
              onClick={() => {
                const s = removing;
                setRemoving(null);
                void api.removeServer(s.id).then(load);
                if (editing?.id === s.id) setEditing(null);
              }}
            >
              Remove
            </button>
          </div>
        </Dialog>
      )}
    </>
  );
}

type WithKey = (server: ServerView, work: (server: ServerView) => Promise<void>, onError: (message: string) => void) => Promise<void>;

function ServerForm({
  initial,
  saved,
  withKey,
  onSaved,
  onClose,
}: {
  initial: ServerInput;
  saved: ServerView | null;
  withKey: WithKey;
  onSaved: (server: ServerView) => void;
  onClose: () => void;
}) {
  const toast = useToast();
  const [draft, setDraft] = useState<ServerInput>(initial);
  const [busy, setBusy] = useState<"save" | "test" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tested, setTested] = useState<string | null>(null);
  const change = (patch: Partial<ServerInput>) => {
    setError(null);
    setTested(null);
    setDraft((d) => ({ ...d, ...patch }));
  };
  const sftp = draft.protocol === "sftp";

  const save = async (): Promise<ServerView | null> => {
    setBusy("save");
    try {
      const next = await api.saveServer({ ...draft, password: draft.password || null });
      onSaved(next);
      setDraft((d) => ({ ...d, id: next.id, password: null }));
      return next;
    } catch (e) {
      setError(plain(e));
      return null;
    } finally {
      setBusy(null);
    }
  };
  const test = async () => {
    const server = await save();
    if (!server) return;
    setBusy("test");
    await withKey(
      server,
      async (s) => {
        setTested(await api.testServer(s.id));
      },
      setError,
    );
    setBusy(null);
  };

  return (
    <form
      className="kindle-form server-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save().then((s) => {
          if (!s) return;
          toast(`Saved ${s.name}. Choose Browse to bring books in from it.`);
          onClose();
        });
      }}
    >
      <h3 className="server-form-title">{initial.id ? `Change ${saved?.name ?? "server"}` : "Add a server"}</h3>
      <div className="field">
        <span>Type</span>
        <Segmented
          label="Type"
          value={web(draft.protocol) ? "webdavs" : draft.protocol}
          options={PROTOCOLS}
          onChange={(protocol) =>
            protocol !== (web(draft.protocol) ? "webdavs" : draft.protocol) &&
            change({ protocol, port: draft.port === usualPort(draft.protocol) || !draft.port ? usualPort(protocol) : draft.port })
          }
        />
      </div>
      <p className="settings-row-hint">
        {sftp
          ? "SFTP works over SSH. Most seedboxes and NAS drives offer it, and it keeps your password and files private."
          : draft.protocol === "ftps"
            ? "FTP with encryption. Use it when your server offers FTPS (sometimes called FTP over TLS or FTPES)."
            : web(draft.protocol)
              ? "A folder shared over the web, such as a NAS, Nextcloud or ownCloud. You can paste the whole address, like https://nas.local:5006/books."
              : "Plain FTP sends your password and files unencrypted. Use it only on your own network, or when nothing else is offered."}
      </p>
      <div className="kindle-form-pair">
        <label className="field">
          <span>Address</span>
          <input
            value={draft.host}
            onChange={(e) => {
              const whole = web(draft.protocol) ? splitAddress(e.target.value) : null;
              change(whole ?? { host: e.target.value });
            }}
            placeholder={web(draft.protocol) ? "nas.local or https://nas.local/books" : "seedbox.example.net or 192.168.1.20"}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <label className="field">
          <span>Port</span>
          <input
            inputMode="numeric"
            value={draft.port || ""}
            onChange={(e) => change({ port: Number(e.target.value.replace(/\D/g, "").slice(0, 5)) })}
          />
        </label>
      </div>
      {web(draft.protocol) && (
        <label className="server-secure">
          <input
            type="checkbox"
            checked={draft.protocol === "webdavs"}
            onChange={(e) => {
              const protocol: ServerProtocol = e.target.checked ? "webdavs" : "webdav";
              change({ protocol, port: draft.port === usualPort(draft.protocol) || !draft.port ? usualPort(protocol) : draft.port });
            }}
          />
          <span>Secure connection (https). Turn it off only for a server on your own network that has no https.</span>
        </label>
      )}
      <label className="field">
        <span>{web(draft.protocol) ? "Username (if it asks for one)" : "Username"}</span>
        <input value={draft.username} onChange={(e) => change({ username: e.target.value })} spellCheck={false} autoComplete="off" />
      </label>
      {sftp && (
        <div className="field">
          <span>Sign in with</span>
          <Segmented
            label="Sign in with"
            value={draft.login}
            options={[
              { value: "password", label: "Password" },
              { value: "key", label: "Key file" },
            ]}
            onChange={(login) => change({ login })}
          />
        </div>
      )}
      {sftp && draft.login === "key" && (
        <div className="field">
          <span>Private key file</span>
          <div className="server-key-file">
            <input value={draft.keyFile ?? ""} readOnly placeholder="No file chosen" aria-label="Private key file" />
            <button
              type="button"
              className="btn btn-quiet"
              onClick={() => void api.pickKeyFile().then((path) => path && change({ keyFile: path }))}
            >
              Choose…
            </button>
          </div>
        </div>
      )}
      <label className="field">
        <span>{sftp && draft.login === "key" ? "Key passphrase (if it has one)" : "Password"}</span>
        <input
          type="password"
          value={draft.password ?? ""}
          onChange={(e) => change({ password: e.target.value })}
          placeholder={saved?.hasPassword ? "Saved (type a new one to change it)" : ""}
          autoComplete="off"
        />
      </label>
      <label className="field">
        <span>Start in this folder (optional)</span>
        <input
          value={draft.folder}
          onChange={(e) => change({ folder: e.target.value })}
          placeholder="/downloads/books"
          spellCheck={false}
        />
      </label>
      <label className="field">
        <span>Name (optional)</span>
        <input value={draft.name} onChange={(e) => change({ name: e.target.value })} placeholder={draft.host || "My seedbox"} />
      </label>
      <p className="settings-row-hint">Saved on this device only. The password is never synced or put in backups.</p>
      {error && <p className="form-error">{error}</p>}
      {tested && (
        <p className="server-tested">
          <Icon name="check" size={16} /> {tested}
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Cancel
        </button>
        <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void test()}>
          <Icon name="sync" size={16} /> {busy === "test" ? "Connecting…" : "Test connection"}
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy !== null}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}

function parentOf(path: string): string | null {
  if (path === "/" || !path) return null;
  const up = path.replace(/\/+$/, "").replace(/\/[^/]*$/, "");
  return up || "/";
}

function BrowseDialog({
  server,
  withKey,
  onClose,
  onStarted,
}: {
  server: ServerView;
  withKey: WithKey;
  onClose: () => void;
  /** Called with how many things were chosen; the dialog stays open for more. */
  onStarted: (count: number) => void;
}) {
  const [listing, setListing] = useState<ServerListing | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [chosen, setChosen] = useState<Map<string, RemoteEntry>>(new Map());
  const [starting, setStarting] = useState(false);
  // Files seen that look like books in the Archive already, kept across folders.
  const [hints, setHints] = useState<Map<string, InArchiveHint>>(new Map());
  // Chosen files that look like they're in the Archive: asked about before anything comes down.
  const [asking, setAsking] = useState<RemoteEntry[] | null>(null);

  const open = useCallback(
    (path: string | null) => {
      setLoading(true);
      setError(null);
      void withKey(
        server,
        async (s) => {
          const found = await api.browseServer(s.id, path);
          setListing(found);
          if (found.inArchive) setHints((h) => new Map([...h, ...Object.entries(found.inArchive!)]));
          setLoading(false);
        },
        (message) => {
          setError(message);
          setLoading(false);
        },
      );
    },
    [server, withKey],
  );
  useEffect(() => open(null), [open]);

  const pickRange = useRangePick();
  // Shift picks every entry from the one chosen last, as listed.
  const toggle = (entry: RemoteEntry, shift = false) => {
    const entries = listing?.entries ?? [];
    const paths = pickRange(new Set(chosen.keys()), entries.map((e) => e.path), entry.path, shift);
    const next = new Map<string, RemoteEntry>();
    for (const path of paths) {
      const found = chosen.get(path) ?? entries.find((e) => e.path === path);
      if (found) next.set(path, found);
    }
    setChosen(next);
  };
  const up = listing ? parentOf(listing.path) : null;
  // Books that look like they're in the Archive already are asked about first
  // (embre, 13 December); everything else is still looked for there before it comes down.
  const start = async (how: "ask" | "skip" | "anyway" = "ask") => {
    const inArchive = [...chosen.values()].filter((e) => !e.isDir && hints.has(e.path));
    if (how === "ask" && inArchive.length > 0) {
      setAsking(inArchive);
      return;
    }
    setAsking(null);
    const going = [...chosen.values()].filter((e) => how !== "skip" || !inArchive.includes(e));
    if (going.length === 0) {
      setChosen(new Map());
      onStarted(0);
      return;
    }
    setStarting(true);
    try {
      await api.downloadFromServer(
        server.id,
        going.map((e) => ({ path: e.path, isDir: e.isDir, size: e.size })),
        how === "anyway",
      );
      onStarted(going.length);
      setChosen(new Map());
    } catch (e) {
      setError(plain(e));
    }
    setStarting(false);
  };
  const askText = (files: RemoteEntry[]) => {
    if (files.length === 1) {
      const hint = hints.get(files[0].path)!;
      return `“${files[0].name}” looks like “${hint.title}”, already in your Archive (${hint.how.toLowerCase()}).`;
    }
    const rest = chosen.size - files.length;
    if (rest === 0) return `${files.length === 2 ? "Both" : `All ${files.length}`} of the files you chose look like books already in your Archive.`;
    return `${files.length} of the ${chosen.size} items you chose look like books already in your Archive. The other ${rest === 1 ? "one comes" : `${rest} come`} down either way.`;
  };

  return (
    <Dialog className="dialog browse-dialog" aria-label={`Browse ${server.name}`} onClose={onClose}>
      <h2>{server.name}</h2>
      <div className="browse-path">
        <button
          type="button"
          className="icon-btn"
          aria-label="Up a folder"
          title="Up a folder"
          disabled={!up || loading}
          onClick={() => up && open(up)}
        >
          <Icon name="arrowLeft" size={16} />
        </button>
        <span className="browse-path-text">{listing?.path ?? "Connecting…"}</span>
      </div>
      <div className="browse-list" aria-busy={loading}>
        {loading ? (
          <p className="settings-row-hint browse-note">{listing ? "Opening…" : `Connecting to ${server.host}…`}</p>
        ) : error && !listing ? null : listing && listing.entries.length === 0 ? (
          <p className="settings-row-hint browse-note">Nothing here TBV can import.</p>
        ) : (
          <ul>
            {listing?.entries.map((entry) => (
              <li key={entry.path} className={chosen.has(entry.path) ? "is-chosen" : undefined}>
                <label className="browse-check">
                  <input type="checkbox" checked={chosen.has(entry.path)} onChange={(e) => toggle(entry, withShift(e))} aria-label={`Choose ${entry.name}`} />
                </label>
                {entry.isDir ? (
                  <button type="button" className="browse-entry" onClick={() => open(entry.path)}>
                    <Icon name="folder" size={18} />
                    <span className="browse-name">{entry.name}</span>
                    <Icon name="chevronRight" size={16} />
                  </button>
                ) : (
                  <button type="button" className="browse-entry" onMouseDown={(e) => e.shiftKey && e.preventDefault()} onClick={(e) => toggle(entry, e.shiftKey)}>
                    <Icon name={/\.(mp3|m4a|m4b|aac|ogg|opus|flac|wav)$/i.test(entry.name) ? "headphones" : "file"} size={18} />
                    <span className="browse-name">{entry.name}</span>
                    {hints.has(entry.path) && (
                      <span className={`browse-in-archive${hints.get(entry.path)!.sure ? " is-sure" : ""}`}
                        title={`${hints.get(entry.path)!.how}: “${hints.get(entry.path)!.title}”`}>
                        {hints.get(entry.path)!.sure ? "In your Archive" : "May be in your Archive"}
                      </span>
                    )}
                    <span className="browse-size">{formatBytes(entry.size)}</span>
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      {listing && listing.hidden > 0 && !loading && (
        <p className="settings-row-hint">
          {listing.hidden === 1 ? "1 file TBV can't import isn't shown." : `${listing.hidden} files TBV can't import aren't shown.`}
        </p>
      )}
      {error && <p className="form-error">{error}</p>}
      <p className="settings-row-hint">
        Tick books, audiobooks or whole folders. A folder of audio files becomes one audiobook, or several when their tags say
        they're different books. You can keep browsing while files come down.
      </p>
      {asking ? (
        <div className="browse-ask" role="alertdialog" aria-label="Already in your Archive">
          <p>{askText(asking)}</p>
          <div className="dialog-actions">
            <button type="button" className="btn btn-quiet" onClick={() => setAsking(null)}>
              Back
            </button>
            <button type="button" className="btn btn-quiet" onClick={() => void start("anyway")}>
              Download anyway
            </button>
            <button type="button" className="btn btn-primary" onClick={() => void start("skip")}>
              {asking.length === chosen.size ? (asking.length === 1 ? "Don't download it" : "Don't download them") : asking.length === 1 ? "Skip that one" : "Skip those"}
            </button>
          </div>
        </div>
      ) : (
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onClose}>
          Close
        </button>
        <button type="button" className="btn btn-primary" disabled={chosen.size === 0 || starting} onClick={() => void start()}>
          {starting ? "Starting…" : chosen.size === 0 ? "Bring in" : `Bring in ${chosen.size === 1 ? "1 item" : `${chosen.size} items`}`}
        </button>
      </div>
      )}
    </Dialog>
  );
}

/** How many files come down at once, and how the list stands; the files
 *  themselves are on the Imports page. */
/** How many files come down from servers at once, and what's on the way. */
function FilesAtOnce({ phone = false }: { phone?: boolean }) {
  const [view, setView] = useState<ServerQueueView>(NO_SERVER_QUEUE);
  useEffect(() => {
    // One status check at a time, however many progress events arrive meanwhile.
    const load = oneAtATime(() => api.serverQueue().then(setView, () => undefined));
    load();
    return api.onServerQueue(load);
  }, []);
  const c = view.counts;
  const left = c.waiting + c.downloading + c.downloaded;
  const options = ["1", "2", "3", "4", "5"].map((n) => ({ value: n, label: n }));
  const set = (n: string) => void api.setServerConnections(Number(n)).then(() => api.serverQueue().then(setView));
  const status = (left > 0 || view.looking.length > 0) && (
    <p className="settings-row-hint" role="status">
      {view.looking.length > 0 && `Looking through ${view.looking[0]}… `}
      {left > 0 && `${left} ${left === 1 ? "file" : "files"} on the way. Every file is listed on the Imports page.`}
    </p>
  );
  if (phone)
    return (
      <>
        <AtRow label="Files at once">
          <AtChoice label="Files at once" value={String(view.connections)} options={options} onChange={set} />
        </AtRow>
        {status && <div className="at-row">{status}</div>}
      </>
    );
  return (
    <>
      <div className="geas-files">
        <span>Files at once</span>
        <Segmented label="Files at once" value={String(view.connections)} options={options} onChange={set} />
      </div>
      {status}
    </>
  );
}
