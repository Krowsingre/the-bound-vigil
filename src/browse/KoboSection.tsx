// Discover › Commune › Kobo (embre, 30 November 2026): sign in with the code
// an e-reader uses, and the account's books and audiobooks come into the
// Archive and Resonance by themselves, in the background. Copy-protected ones
// are never unlocked; they're listed in Compendium as Locked by Kobo.

import { useEffect, useRef, useState } from "react";
import { api, isApp } from "../api";
import type { KoboActivation, KoboView } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { AtRow, AtSection, usePhone } from "../settings/attune";
import { DiscoverCard } from "./DiscoverPage";
import { Dialog } from "../components/Dialog";

const plain = (e: unknown) => String(e).replace(/^Error: /, "");

/** "Today, 3:08 PM", "Yesterday, 9:15 AM" or "28 Nov, 9:15 AM". */
export function checkedWhen(iso: string | null): string | null {
  if (!iso) return null;
  const when = new Date(iso);
  if (Number.isNaN(when.getTime())) return null;
  const time = when.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
  const day = new Date(when);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return `Today, ${time}`;
  if (days === 1) return `Yesterday, ${time}`;
  return `${when.toLocaleDateString(undefined, { day: "numeric", month: "short" })}, ${time}`;
}

/** Kobo's state on this device, kept up to date as it changes. */
function useKobo() {
  const [view, setView] = useState<KoboView | null>(null);
  useEffect(() => {
    let live = true;
    api.koboStatus().then((v) => live && setView(v), () => undefined);
    const stop = api.onKoboChanged((v) => live && setView(v));
    return () => {
      live = false;
      stop();
    };
  }, []);
  return [view, setView] as const;
}

/** Signing in: the code, a button to open kobo.com/activate, and the wait for Kobo. */
// Kept outside the card so the code is still there after a trip to Nexus
// (opening kobo.com/activate leaves Commune; the sign-in carries on).
let pendingActivation: KoboActivation | null = null;

function useSignIn(onSignedIn: (view: KoboView) => void) {
  const [activation, setShown] = useState<KoboActivation | null>(pendingActivation);
  const setActivation = (a: KoboActivation | null) => {
    pendingActivation = a;
    setShown(a);
  };
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  const cancelled = useRef(false);
  const begin = async () => {
    setError(null);
    setStarting(true);
    cancelled.current = false;
    try {
      const a = await api.koboBeginSignIn();
      setActivation(a);
      api.koboFinishSignIn().then(
        (view) => {
          setActivation(null);
          onSignedIn(view);
        },
        (e) => {
          if (!cancelled.current) setError(plain(e));
        },
      );
    } catch (e) {
      setError(plain(e));
    } finally {
      setStarting(false);
    }
  };
  const cancel = () => {
    cancelled.current = true;
    void api.koboCancelSignIn();
    setActivation(null);
    setError(null);
  };
  /** The sign-in finished while this card was away: just stop showing the code. */
  const forget = () => {
    setActivation(null);
    setError(null);
  };
  return { activation, error, starting, begin, cancel, forget };
}

function SignInDialog({ activation, error, phone, onOpen, onCancel }: { activation: KoboActivation; error: string | null; phone: boolean; onOpen: () => void; onCancel: () => void }) {
  const code = `${activation.code.slice(0, 3)} ${activation.code.slice(3)}`.trim();
  const toast = useToast();
  // A tap or click on the code copies it, ready to paste on kobo.com/activate.
  const copyCode = () =>
    void navigator.clipboard.writeText(activation.code).then(
      () => toast("Code copied."),
      () => toast("Couldn't copy the code."),
    );
  const codeBox = (
    <button type="button" className="kobo-code" aria-label={`Your code ${code}. Copy it`} title="Copy" onClick={copyCode}>
      {code}
    </button>
  );
  if (phone)
    return (
      <div className="kobo-sheet-backdrop" onPointerDown={(e) => e.target === e.currentTarget && onCancel()}>
        <div className="kobo-sheet" role="dialog" aria-label="Sign in to Kobo">
          <div className="at-ios-nav kobo-sheet-nav">
            <button type="button" className="at-ios-back" onClick={onCancel}>
              Cancel
            </button>
            <h2 className="at-ios-title">Sign in to Kobo</h2>
            <span />
          </div>
          <h3 className="at-ios-head">Your code</h3>
          {codeBox}
          <p className="kobo-sheet-note">Go to kobo.com/activate, sign in to your Kobo account, and type this code.</p>
          <button type="button" className="btn btn-primary kobo-sheet-open" onClick={onOpen}>
            Open kobo.com/activate
          </button>
          {error ? (
            <p className="form-error" role="alert">
              {error}
            </p>
          ) : (
            <p className="kobo-sheet-note" role="status">
              Waiting for Kobo…
            </p>
          )}
        </div>
      </div>
    );
  return (
    <Dialog className="dialog confirm-dialog kobo-dialog" aria-label="Sign in to Kobo" onClose={onCancel}>
      <h2>Sign in to Kobo</h2>
      <p className="muted">Go to kobo.com/activate, sign in to your Kobo account, and type this code.</p>
      {codeBox}
      {error ? (
        <p className="form-error" role="alert">
          {error}
        </p>
      ) : (
        <p className="muted kobo-waiting" role="status">
          Waiting for Kobo…
        </p>
      )}
      <div className="dialog-actions">
        <button type="button" className="btn btn-quiet" onClick={onCancel}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={onOpen}>
          <Icon name="globe" size={16} /> Open kobo.com/activate
        </button>
      </div>
    </Dialog>
  );
}

/**
 * Opens kobo.com/activate in a Nexus tab with the code after a #tbv-kobo-code
 * mark (src-tauri/src/browser_kobo_code.js fills it into Kobo's boxes).
 */
export function koboActivateUrl(activation: KoboActivation) {
  return `${activation.url}#tbv-kobo-code=${activation.code}`;
}

export function KoboSection({ onOpenWeb }: { onOpenWeb?: (url: string) => void }) {
  const phone = usePhone();
  const toast = useToast();
  const [view, setView] = useKobo();
  const [busy, setBusy] = useState(false);
  const signIn = useSignIn((v) => {
    setView(v);
    toast("Signed in to Kobo. Your books are on their way in.");
  });
  const signOut = async () => {
    setBusy(true);
    try {
      setView(await api.koboSignOut());
    } catch (e) {
      toast(plain(e));
    } finally {
      setBusy(false);
    }
  };
  const signedIn = !!view?.account;
  // Signed in while the card was away (in Nexus): the code is done with.
  useEffect(() => {
    if (signedIn && signIn.activation) signIn.forget();
  }, [signedIn, signIn]);
  const checked = checkedWhen(view?.checked ?? null);
  const downloading = view?.downloading ?? null;
  const dialog = signIn.activation && (
    <SignInDialog
      activation={signIn.activation}
      error={signIn.error}
      phone={phone}
      onOpen={() => {
        const url = koboActivateUrl(signIn.activation!);
        if (onOpenWeb) onOpenWeb(url);
        else void api.koboOpenActivate().catch(() => toast("kobo.com/activate couldn't be opened."));
      }}
      onCancel={signIn.cancel}
    />
  );
  const startError = !signIn.activation && signIn.error;

  if (phone)
    return (
      <AtSection id="kobo" title="Kobo">
        {!signedIn ? (
          <AtRow label="Kobo" hint={isApp ? "Not signed in" : "Kobo works in the TBV app."}>
            <button type="button" className="btn btn-quiet" disabled={!isApp || signIn.starting || view === null} onClick={() => void signIn.begin()}>
              Sign in
            </button>
          </AtRow>
        ) : (
          <>
            <AtRow label="Account">
              <span className="at-row-value">{view.account}</span>
            </AtRow>
            <AtRow label="Books">
              <span className="at-row-value">{view.books}</span>
            </AtRow>
            <AtRow label="Audiobooks">
              <span className="at-row-value">{view.audiobooks}</span>
            </AtRow>
            <AtRow label="Locked by Kobo">
              <span className="at-row-value">{view.locked}</span>
            </AtRow>
            {(view.inArchive ?? 0) > 0 && (
              <AtRow label="Already in your Archive" hint="Left on Kobo, not downloaded again">
                <span className="at-row-value">{view.inArchive}</span>
              </AtRow>
            )}
            {downloading ? (
              <AtRow
                label="Downloading"
                hint={
                  <>
                    {downloading[0]} of {downloading[1]}
                    <span className="kobo-bar" aria-hidden>
                      <i style={{ width: `${(100 * downloading[0]) / Math.max(1, downloading[1])}%` }} />
                    </span>
                  </>
                }
              >
                <button type="button" className="btn btn-quiet" onClick={() => void api.koboStop()}>
                  Stop
                </button>
              </AtRow>
            ) : (
              <>
                <AtRow label="Last checked">
                  <span className="at-row-value">{view.checking ? "Checking…" : (checked ?? "Not yet")}</span>
                </AtRow>
                <div className="at-row">
                  <button type="button" className="at-ios-text-btn" disabled={view.checking} onClick={() => void api.koboCheckNow()}>
                    Check now
                  </button>
                </div>
              </>
            )}
            {view.problem && (
              <div className="at-row">
                <p className="form-error kobo-problem">{view.problem}</p>
              </div>
            )}
            <div className="at-row">
              <button type="button" className="at-ios-text-btn is-danger" disabled={busy} onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          </>
        )}
        {startError && (
          <div className="at-row">
            <p className="form-error kobo-problem">{startError}</p>
          </div>
        )}
        {dialog}
      </AtSection>
    );

  return (
    <DiscoverCard
      id="kobo"
      icon="ereader"
      title="Kobo"
      className="geas-kobo"
      aside={signedIn ? <span className="kobo-who">Signed in as <b>{view.account}</b></span> : undefined}
      lede={signedIn ? undefined : "Your Kobo books and audiobooks, brought into your Archive and Resonance."}
    >
      {!isApp && <p className="settings-row-hint">Kobo works in the TBV app.</p>}
      {signedIn && (
        <>
          <div className="kobo-stats">
            <div>
              <b>{view.books}</b>
              <span>Books</span>
            </div>
            <div>
              <b>{view.audiobooks}</b>
              <span>Audiobooks</span>
            </div>
            <div>
              <b>{view.locked}</b>
              <span>Locked by Kobo</span>
            </div>
          </div>
          {downloading ? (
            <>
              <div className="kobo-line" role="status">
                <span>
                  Downloading {downloading[0]} of {downloading[1]}
                </span>
                <button type="button" className="kobo-stop" onClick={() => void api.koboStop()}>
                  Stop
                </button>
              </div>
              <span className="kobo-bar" aria-hidden>
                <i style={{ width: `${(100 * downloading[0]) / Math.max(1, downloading[1])}%` }} />
              </span>
            </>
          ) : (
            <div className="kobo-line" role="status">
              <span>{view.checking ? "Checking…" : "Up to date"}</span>
              {checked && <span>Checked {checked.replace(/^Today/, "today").replace(/^Yesterday/, "yesterday")}</span>}
            </div>
          )}
          {(view.inArchive ?? 0) > 0 && (
            <p className="settings-row-hint">
              {view.inArchive === 1 ? "1 book was" : `${view.inArchive} books were`} already in your Archive, so {view.inArchive === 1 ? "it was" : "they were"} left on Kobo.
            </p>
          )}
          {view.problem && <p className="form-error">{view.problem}</p>}
        </>
      )}
      {startError && <p className="form-error">{startError}</p>}
      <div className="geas-foot">
        {signedIn ? (
          <>
            <button type="button" className="btn btn-quiet" disabled={view.checking} onClick={() => void api.koboCheckNow()}>
              <Icon name="sync" size={16} /> Check now
            </button>
            <span className="geas-foot-gap" />
            <button type="button" className="btn btn-quiet" disabled={busy} onClick={() => void signOut()}>
              Sign out
            </button>
          </>
        ) : (
          <button type="button" className="btn btn-primary" disabled={!isApp || signIn.starting || view === null} onClick={() => void signIn.begin()}>
            Sign in to Kobo
          </button>
        )}
      </div>
      {dialog}
    </DiscoverCard>
  );
}
