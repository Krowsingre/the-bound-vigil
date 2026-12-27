// Attunement › Account on a computer (embre, 27 November): Visage (picture, Moniker,
// Conduit, Signet with Copy and Share) and Oathkin, one under the other, each folding.
// No page title and no flavour text; spacing comes from the shared .attune tokens.

import { useContext, useEffect, useId, useState } from "react";
import { api } from "../api";
import type { Friend, Profile } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { FriendRow, PROFILE_CHANGED } from "./ProfileSection";
import { AtPage, AtRow, AtRows, AtSection, PhoneSubPage, usePhone } from "./attune";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { OATHKIN_CHANGED } from "../library/SendToOathkin";
import { qrSvg } from "../writing/qr";

/** What a Signet's QR code holds: TBV opens Bind Oathkin with it filled in. */
export const signetLink = (code: string) => `theboundvigil://bind?signet=${encodeURIComponent(code)}`;

/** A Signet from a scanned QR code (or the Signet itself, typed into another app's QR code). */
export function signetFrom(scanned: string): string | null {
  const text = scanned.trim();
  if (/^theboundvigil:\/\/bind\b/i.test(text)) {
    try {
      return new URL(text).searchParams.get("signet");
    } catch {
      return null;
    }
  }
  return /^TBV-[A-Z0-9]{4}-[A-Z0-9]{4}$/i.test(text) ? text : null;
}

/** Sent with a Signet when a theboundvigil://bind link opened TBV. */
export const BIND_SIGNET = "tbv:bind-signet";
let waitingSignet: string | null = null;
/** Opens Bind Oathkin with this Signet (from a link), now or when Account opens. */
export function bindSignet(code: string) {
  waitingSignet = code;
  window.dispatchEvent(new CustomEvent(BIND_SIGNET, { detail: code }));
}

/** Error text as a sentence. */
const sentence = (e: unknown) => {
  const text = String(e).replace(/^Error: /, "");
  return text.charAt(0).toUpperCase() + text.slice(1) + (/[.!?]$/.test(text) ? "" : ".");
};

/** One labelled control with an optional hint under it. */
function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => React.ReactNode }) {
  const id = useId();
  return (
    <div className="attune-field">
      <label className="attune-label" htmlFor={id}>
        {label}
      </label>
      {children(id)}
      {hint && <small className="attune-hint">{hint}</small>}
    </div>
  );
}

/** A name saved when it loses focus or Enter is pressed. */
function NameInput({ id, value, placeholder, onSave }: { id: string; value: string; placeholder: string; onSave: (name: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => setText(value), [value]);
  return (
    <input
      id={id}
      className="attune-input"
      value={text}
      maxLength={60}
      placeholder={placeholder}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => text.trim() !== value.trim() && onSave(text)}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

function ProfilePart() {
  const toast = useToast();
  const [profile, setProfile] = useState<Profile | null>(null);
  useEffect(() => {
    const load = () => void api.getProfile().then(setProfile, () => undefined);
    load();
    // A first sync can swap this device's new Signet for the library's own.
    return api.onSync({ libraryChanged: load });
  }, []);
  const saved = (p: Profile) => {
    setProfile(p);
    window.dispatchEvent(new CustomEvent(PROFILE_CHANGED, { detail: p }));
  };
  const failed = (e: unknown) => toast(sentence(e));
  const choose = () =>
    api.chooseAvatar().then(
      (p) => p && saved(p),
      (e: unknown) => toast(`That picture couldn't be used: ${String(e)}`),
    );
  const avatar = profile?.avatarPath ? api.coverUrl(profile.avatarPath) : "";
  const copy = (code: string) =>
    void navigator.clipboard?.writeText(code).then(
      () => toast("Signet copied."),
      () => toast("Couldn't copy it. Select the Signet and copy it instead."),
    );
  // Windows' own Share panel; elsewhere the browser's, if it has one.
  const share = (code: string) => {
    const shared = api.shareText
      ? api.shareText(code, "My Signet")
      : typeof navigator.share === "function"
        ? navigator.share({ title: "My Signet", text: code })
        : Promise.reject(new Error("Sharing isn't available here. Copy it instead."));
    void shared.catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "AbortError") return;
      toast(sentence(e));
    });
  };
  return (
    <AtSection id="account-profile" title="Visage" also={["profile"]}>
      <div className="account-visage">
        <div className="account-visage-picture">
          <span className="profile-picture" aria-hidden>
            {avatar ? <img src={avatar} alt="" draggable={false} /> : <Icon name="image" size={22} />}
          </span>
          <button type="button" className="btn btn-quiet" onClick={() => void choose()}>
            Choose picture…
          </button>
          {avatar && (
            <button type="button" className="link-btn" onClick={() => void api.clearAvatar().then(saved, failed)}>
              Remove
            </button>
          )}
        </div>
        <div className="account-visage-fields">
          <Field label="Moniker">
            {(id) => <NameInput id={id} value={profile?.name ?? ""} placeholder="Your name" onSave={(name) => void api.setAccountName(name).then(saved, failed)} />}
          </Field>
          <Field label="Conduit">
            {(id) => <NameInput id={id} value={profile?.deviceName ?? ""} placeholder="This device's name" onSave={(name) => void api.setDeviceName(name).then(saved, failed)} />}
          </Field>
          {profile?.friendCode && (
            <Field label="Signet">
              {(id) => (
                <div className="attune-inline">
                  <output id={id} className="attune-input account-code" aria-label="Your Signet">
                    {profile.friendCode}
                  </output>
                  <button type="button" className="btn btn-quiet" onClick={() => copy(profile.friendCode!)}>
                    Copy
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={() => share(profile.friendCode!)}>
                    Share
                  </button>
                </div>
              )}
            </Field>
          )}
        </div>
      </div>
    </AtSection>
  );
}

/**
 * Oathkin: friends saved by their Signet. Where oaths can be bound (iPad held sideways, Mac),
 * Bind Oathkin, Pending and Sever bond are here as on a phone (embre, 27 December). Windows
 * can't bind new oaths yet, so there it's Monikers only (embre, 27 November).
 */
function OathkinPart() {
  const toast = useToast();
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [severing, setSevering] = useState<Friend | null>(null);
  const canBind = !!api.swearOath;
  useEffect(() => {
    const load = () => void api.friends().then(setFriends, (e: unknown) => toast(sentence(e)));
    load();
    window.addEventListener(OATHKIN_CHANGED, load);
    // Oathkin saved on another device arrive with a sync.
    const off = api.onSync({ libraryChanged: load });
    return () => {
      window.removeEventListener(OATHKIN_CHANGED, load);
      off();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // A theboundvigil://bind link: the Signet filled in, ready to Bind.
  useEffect(() => {
    if (!canBind) return;
    const fill = (signet: string) => {
      waitingSignet = null;
      setCode(signet);
      setError("");
    };
    if (waitingSignet) fill(waitingSignet);
    const heard = (e: Event) => fill((e as CustomEvent<string>).detail);
    window.addEventListener(BIND_SIGNET, heard);
    return () => window.removeEventListener(BIND_SIGNET, heard);
  }, [canBind]);
  const rename = (friend: Friend, to: string) => api.saveFriend(friend.code, to).then(setFriends, (e: unknown) => toast(sentence(e)));
  const bind = async (signet = code) => {
    if (busy || !signet.trim() || !api.swearOath) return;
    setBusy(true);
    setError("");
    try {
      setFriends(await api.swearOath(signet, name));
      setCode("");
      setName("");
      toast("Oath sent.");
      window.dispatchEvent(new CustomEvent(OATHKIN_CHANGED));
    } catch (e) {
      setError(sentence(e));
    } finally {
      setBusy(false);
    }
  };
  const scan = async () => {
    try {
      const scanned = await api.scanCode!();
      if (scanned === null) return;
      const signet = signetFrom(scanned);
      if (!signet) {
        setError("That QR code isn't a Signet.");
        return;
      }
      setCode(signet);
      await bind(signet);
    } catch (e) {
      setError(sentence(e));
    }
  };
  return (
    <AtSection id="account-friends" title="Oathkin" also={["oathkin"]}>
      {friends === null ? null : friends.length === 0 ? (
        <p className="attune-hint">No oaths yet sworn.</p>
      ) : (
        <ul className="oathkin-list account-friends">
          {friends.map((friend) =>
            friend.pending ? (
              <li key={friend.code} className="oathkin-friend">
                <span className="profile-field-icon" aria-hidden>
                  <Icon name="person" size={18} />
                </span>
                <span className="oathkin-friend-text">
                  <span>{friend.name || "No name yet"}</span>
                  <span className="oathkin-friend-code">{friend.code}</span>
                </span>
                <span className="attune-hint">Pending</span>
              </li>
            ) : (
              <FriendRow
                key={friend.code}
                friend={friend}
                onRename={(to) => void rename(friend, to)}
                onRemove={canBind ? () => setSevering(friend) : undefined}
                removeLabel="Sever bond"
              />
            ),
          )}
        </ul>
      )}
      {canBind ? (
        <form
          className="account-add account-foot"
          onSubmit={(e) => {
            e.preventDefault();
            void bind();
          }}
        >
          <Field label="Signet">
            {(id) => (
              <input
                id={id}
                className="attune-input"
                value={code}
                placeholder="TBV-XXXX-XXXX"
                autoCapitalize="characters"
                autoCorrect="off"
                autoComplete="off"
                spellCheck={false}
                maxLength={20}
                onChange={(e) => (setCode(e.target.value), setError(""))}
              />
            )}
          </Field>
          <Field label="Their name">
            {(id) => <input id={id} className="attune-input" value={name} maxLength={60} placeholder="You can leave it empty" onChange={(e) => setName(e.target.value)} />}
          </Field>
          {api.scanCode && (
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void scan()}>
              Scan QR code
            </button>
          )}
          <button type="submit" className="btn btn-primary" disabled={busy || !code.trim()}>
            {busy ? "Binding…" : "Bind Oathkin"}
          </button>
          {error && (
            <p className="attune-error" role="alert">
              {error}
            </p>
          )}
        </form>
      ) : (
        <p className="attune-hint account-foot">This Conduit cannot bind new oaths, but honors those sworn through compatible Conduits.</p>
      )}
      {severing && (
        <ConfirmDialog
          title={`Sever your bond with ${severing.name || severing.code}?`}
          body="They leave your Oathkin on every device. You can bind them again with their Signet."
          confirm="Sever bond"
          danger
          onCancel={() => setSevering(null)}
          onConfirm={() => {
            const gone = severing;
            setSevering(null);
            void api.removeFriend(gone.code).then(setFriends, (e: unknown) => toast(sentence(e)));
          }}
        />
      )}
    </AtSection>
  );
}

export function AccountPage() {
  if (usePhone()) return <PhoneAccount />;
  return (
    <AtPage>
      <ProfilePart />
      <OathkinPart />
    </AtPage>
  );
}

/**
 * Account on a phone (embre's approved pictures, 28 November): the picture and name, Visage's
 * Moniker and Conduit, the Signet with Copy and Share, and Oathkin in full: each friend opens a
 * page of their own with Sever bond, and Bind Oathkin opens in place.
 */
function PhoneAccount() {
  const toast = useToast();
  const setSub = useContext(PhoneSubPage);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [friends, setFriends] = useState<Friend[] | null>(null);
  const [binding, setBinding] = useState(false);
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [friend, setFriend] = useState<Friend | null>(null);
  const [severing, setSevering] = useState(false);
  const [showQr, setShowQr] = useState(false);
  useEffect(() => {
    const load = () => {
      void api.getProfile().then(setProfile, () => undefined);
      void api.friends().then(setFriends, (e: unknown) => setError(sentence(e)));
    };
    load();
    window.addEventListener(OATHKIN_CHANGED, load);
    const off = api.onSync({ libraryChanged: load });
    return () => {
      window.removeEventListener(OATHKIN_CHANGED, load);
      off();
    };
  }, []);
  // A theboundvigil://bind link: Bind Oathkin, open, with the Signet filled in.
  useEffect(() => {
    const fill = (signet: string) => {
      waitingSignet = null;
      setFriend(null);
      setCode(signet);
      setError("");
      setBinding(true);
    };
    if (waitingSignet) fill(waitingSignet);
    const heard = (e: Event) => fill((e as CustomEvent<string>).detail);
    window.addEventListener(BIND_SIGNET, heard);
    return () => window.removeEventListener(BIND_SIGNET, heard);
  }, []);
  useEffect(() => {
    setSub(friend ? { title: friend.name || friend.code, back: "Account", onBack: () => setFriend(null) } : null);
  }, [friend, setSub]);
  useEffect(() => () => setSub(null), [setSub]);
  const saved = (p: Profile) => {
    setProfile(p);
    window.dispatchEvent(new CustomEvent(PROFILE_CHANGED, { detail: p }));
  };
  const failed = (e: unknown) => toast(sentence(e));
  const avatar = profile?.avatarPath ? api.coverUrl(profile.avatarPath) : "";
  const choose = () =>
    api.chooseAvatar().then(
      (p) => p && saved(p),
      (e: unknown) => toast(`That picture couldn't be used: ${String(e)}`),
    );
  const copy = (text: string) =>
    void navigator.clipboard?.writeText(text).then(
      () => toast("Signet copied."),
      () => toast("Couldn't copy it. Select the Signet and copy it instead."),
    );
  const share = (text: string) => {
    const shared = api.shareText
      ? api.shareText(text, "My Signet")
      : typeof navigator.share === "function"
        ? navigator.share({ title: "My Signet", text })
        : Promise.reject(new Error("Sharing isn't available here. Copy it instead."));
    void shared.catch((e: unknown) => {
      if (e instanceof DOMException && e.name === "AbortError") return;
      toast(sentence(e));
    });
  };
  const bind = async (signet = code) => {
    if (busy || !signet.trim()) return;
    setBusy(true);
    setError("");
    try {
      setFriends(api.swearOath ? await api.swearOath(signet, name) : await api.saveFriend(signet, name));
      setCode("");
      setName("");
      setBinding(false);
      toast(api.swearOath ? "Oath sent." : "Oath sworn.");
      window.dispatchEvent(new CustomEvent(OATHKIN_CHANGED));
    } catch (e) {
      setError(sentence(e));
    } finally {
      setBusy(false);
    }
  };
  const scan = async () => {
    try {
      const scanned = await api.scanCode!();
      if (scanned === null) return;
      const signet = signetFrom(scanned);
      if (!signet) {
        setError("That QR code isn't a Signet.");
        return;
      }
      setCode(signet);
      await bind(signet);
    } catch (e) {
      setError(sentence(e));
    }
  };

  if (friend) {
    const current = friends?.find((f) => f.code === friend.code) ?? friend;
    return (
      <AtPage>
        <AtSection id="friend" title="Oathkin">
          <AtRows>
            <AtRow label="Moniker">
              <NameInput
                id={`friend-${current.code}`}
                value={current.name ?? ""}
                placeholder="No name yet"
                onSave={(to) => void api.saveFriend(current.code, to).then(setFriends, failed)}
              />
            </AtRow>
            <AtRow label="Signet">
              <span className="at-count account-code">{current.code}</span>
            </AtRow>
          </AtRows>
        </AtSection>
        <AtSection id="friend-sever">
          <AtRows>
            <AtRow
              label={
                <button type="button" className="at-ios-text-btn is-danger" onClick={() => setSevering(true)}>
                  Sever bond
                </button>
              }
            />
          </AtRows>
        </AtSection>
        {severing && (
          <ConfirmDialog
            title={`Sever your bond with ${current.name || current.code}?`}
            body="They leave your Oathkin on every device. You can bind them again with their Signet."
            confirm="Sever bond"
            danger
            onCancel={() => setSevering(false)}
            onConfirm={() => {
              setSevering(false);
              void api.removeFriend(current.code).then((list) => (setFriends(list), setFriend(null)), failed);
            }}
          />
        )}
      </AtPage>
    );
  }

  return (
    <AtPage className="at-ios-account">
      <AtSection id="account-picture" also={["profile"]}>
        <button type="button" className="at-ios-profile" onClick={() => void choose()}>
          <span className="profile-picture at-ios-avatar" aria-hidden>
            {avatar ? <img src={avatar} alt="" draggable={false} /> : <Icon name="person" size={26} />}
          </span>
          <span className="at-ios-profile-text">
            <span className="at-ios-profile-name">{profile?.name || "Your name"}</span>
            <span className="at-ios-profile-hint">{avatar ? "Change picture" : "Choose picture"}</span>
          </span>
          <Icon name="chevronRight" size={16} />
        </button>
      </AtSection>
      <AtSection id="account-profile" title="Visage">
        <AtRows>
          <AtRow label="Moniker">
            <NameInput id="phone-moniker" value={profile?.name ?? ""} placeholder="Your name" onSave={(n) => void api.setAccountName(n).then(saved, failed)} />
          </AtRow>
          <AtRow label="Conduit">
            <NameInput id="phone-conduit" value={profile?.deviceName ?? ""} placeholder="This device's name" onSave={(n) => void api.setDeviceName(n).then(saved, failed)} />
          </AtRow>
        </AtRows>
      </AtSection>
      {profile?.friendCode && (
        <AtSection id="account-signet" title="Signet">
          <AtRows>
            <AtRow label={<span className="account-code">{profile.friendCode}</span>}>
              <button type="button" className="btn btn-quiet" onClick={() => copy(profile.friendCode!)}>
                Copy
              </button>
              <button type="button" className="btn btn-quiet" onClick={() => share(profile.friendCode!)}>
                Share
              </button>
              <button type="button" className={`btn btn-quiet${showQr ? " is-on" : ""}`} aria-expanded={showQr} onClick={() => setShowQr(!showQr)}>
                QR
              </button>
            </AtRow>
            {showQr && <div className="account-qr" dangerouslySetInnerHTML={{ __html: qrSvg(signetLink(profile.friendCode), `QR code for ${profile.friendCode}`) }} />}
          </AtRows>
        </AtSection>
      )}
      <AtSection id="account-friends" title="Oathkin" also={["oathkin"]}>
        <AtRows>
          {friends?.map((f) =>
            f.pending ? (
              <AtRow
                key={f.code}
                label={
                  <span className="at-ios-friend-text">
                    <span>{f.name || "No name yet"}</span>
                    <span className="at-row-hint">{f.code}</span>
                  </span>
                }
              >
                <span className="at-row-hint">Pending</span>
              </AtRow>
            ) : (
              <AtRow
                key={f.code}
                label={
                  <button type="button" className="at-ios-friend" onClick={() => setFriend(f)}>
                    <span className="at-ios-friend-text">
                      <span>{f.name || "No name yet"}</span>
                      <span className="at-row-hint">{f.code}</span>
                    </span>
                    <Icon name="chevronRight" size={16} />
                  </button>
                }
              />
            ),
          )}
          {friends && friends.length === 0 && <AtRow label={<span className="at-row-hint">No oaths yet sworn.</span>} />}
          <AtRow
            label={
              <button type="button" className={`at-ios-text-btn at-ios-bind${binding ? " is-open" : ""}`} aria-expanded={binding} onClick={() => setBinding(!binding)}>
                Bind Oathkin
                <Icon name="chevronRight" size={16} />
              </button>
            }
          />
          {binding && (
            <form
              className="at-ios-form"
              onSubmit={(e) => {
                e.preventDefault();
                void bind();
              }}
            >
              <label className="at-ios-field">
                <span>Signet</span>
                <input
                  className="attune-input"
                  value={code}
                  placeholder="TBV-XXXX-XXXX"
                  autoCapitalize="characters"
                  autoCorrect="off"
                  autoComplete="off"
                  spellCheck={false}
                  maxLength={20}
                  onChange={(e) => (setCode(e.target.value), setError(""))}
                />
              </label>
              <label className="at-ios-field">
                <span>Their name</span>
                <input className="attune-input" value={name} maxLength={60} placeholder="You can leave it empty" onChange={(e) => setName(e.target.value)} />
              </label>
              {error && (
                <p className="attune-error" role="alert">
                  {error}
                </p>
              )}
              <div className={api.scanCode ? "at-ios-form-actions" : undefined}>
                {api.scanCode && (
                  <button type="button" className="btn btn-quiet at-ios-wide-btn" disabled={busy} onClick={() => void scan()}>
                    Scan QR code
                  </button>
                )}
                <button type="submit" className="btn btn-primary at-ios-wide-btn" disabled={busy || !code.trim()}>
                  {busy ? "Binding…" : "Bind"}
                </button>
              </div>
            </form>
          )}
        </AtRows>
      </AtSection>
    </AtPage>
  );
}
