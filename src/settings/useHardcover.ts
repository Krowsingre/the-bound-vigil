// The Hardcover sign-in, shared by every place that offers it (Connections,
// the phone's Hardcover section, the providers list and the "needs a
// provider" note), so a sign-in in one shows in all of them.

import { useCallback, useEffect, useState } from "react";
import { api, isApp } from "../api";
import type { HardcoverStatus } from "../api/types";
import { useToast } from "../components/Toast";

const CHANGED = "tbv:hardcover";

/** Tells every open Hardcover place about a new status. */
export function hardcoverChanged(status: HardcoverStatus | null) {
  window.dispatchEvent(new CustomEvent<HardcoverStatus | null>(CHANGED, { detail: status }));
}

export function useHardcover() {
  const toast = useToast();
  const [status, setStatus] = useState<HardcoverStatus | null>(null);
  const [signingIn, setSigningIn] = useState(false);
  useEffect(() => {
    let live = true;
    api.hardcoverStatus().then((s) => live && setStatus(s), () => live && setStatus(null));
    const heard = (e: Event) => setStatus((e as CustomEvent<HardcoverStatus | null>).detail);
    window.addEventListener(CHANGED, heard);
    return () => {
      live = false;
      window.removeEventListener(CHANGED, heard);
    };
  }, []);
  const update = useCallback((next: HardcoverStatus | null) => hardcoverChanged(next), []);
  const signIn = useCallback(async () => {
    if (!isApp) return toast("Signing in to Hardcover works in the desktop app.");
    setSigningIn(true);
    try {
      const next = await api.hardcoverSignIn();
      hardcoverChanged(next);
      toast(`Signed in to Hardcover as ${next.username}.`);
    } catch (e) {
      toast(String(e));
    } finally {
      setSigningIn(false);
    }
  }, [toast]);
  return { status, setStatus: update, signingIn, signIn };
}
