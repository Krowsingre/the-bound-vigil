// Shown the first time something needs book details from outside TBV and
// there's nowhere to look (embre, 26 December): no Hardcover sign-in and
// nothing else on the providers list. It offers a free Hardcover account, or
// adding a source of their own in Attunement › Nexus.

import { openExternal } from "../api";
import { openAttunement } from "../lib/openAttunement";
import { usesOthers, type ProvidersState } from "../lib/providers";
import { useHardcover } from "./useHardcover";
import { useProviders } from "./ProvidersList";

/** Whether there's nowhere to look: Hardcover not signed in and no other provider. Null while Hardcover's state is read. */
export function useNeedsProvider(): boolean | null {
  const providers = useProviders();
  const { status } = useHardcover();
  return needsProvider(providers, status === null ? undefined : !!status.username);
}

export function needsProvider(providers: ProvidersState, hardcoverSignedIn: boolean | undefined): boolean | null {
  if (usesOthers(providers)) return false;
  return hardcoverSignedIn === undefined ? null : !hardcoverSignedIn;
}

export function NeedsProvider({ onLeave }: { onLeave?: () => void }) {
  const { status, signingIn, signIn } = useHardcover();
  return (
    <div className="needs-provider" role="note">
      <p>
        TBV has nowhere to look books up yet. Set up a free Hardcover account, or add your own source in Attunement › Nexus › Metadata / services
        providers.
      </p>
      <div className="dialog-actions needs-provider-actions">
        <button type="button" className="btn btn-quiet" onClick={() => void openExternal("https://hardcover.app/join")}>
          Create a free Hardcover account
        </button>
        {status?.available && (
          <button type="button" className="btn btn-quiet" disabled={signingIn} onClick={() => void signIn()}>
            {signingIn ? "Waiting for Hardcover in your browser…" : "Sign in to Hardcover"}
          </button>
        )}
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            onLeave?.();
            openAttunement("browser");
          }}
        >
          Add a source
        </button>
      </div>
    </div>
  );
}
