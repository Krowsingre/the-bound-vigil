// Attunement › Nexus › Metadata / services providers (embre, 26 December; it
// was "Missing book search" from 3 December). Hardcover is always first and
// can't be edited or deleted. Any other site is added by its address; TBV reads
// book details from the services it knows (by the address's site) and uses
// every other address as a website search. The radio marks the search that
// "Search on …" opens. Google Books gives details only with the person's own
// Google Books API key. The list is synced (src/lib/providers.ts).

import { useEffect, useState } from "react";
import { openExternal } from "../api";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { NOT_AN_ADDRESS } from "../lib/webAddress";
import { canSearch,
  HARDCOVER_SEARCH,
  PROVIDERS_CHANGED,
  PROVIDER_NAME,
  kindOf,
  providerAddress,
  readProviders,
  searchSite,
  uses,
  writeProviders,
  type ProvidersState,
} from "../lib/providers";
import { useHardcover } from "./useHardcover";

/** The list as it is now, kept up to date with changes here and from other devices. */
export function useProviders(): ProvidersState {
  const [state, setState] = useState(readProviders);
  useEffect(() => {
    const heard = () => setState(readProviders());
    window.addEventListener(PROVIDERS_CHANGED, heard);
    window.addEventListener("storage", heard);
    return () => {
      window.removeEventListener(PROVIDERS_CHANGED, heard);
      window.removeEventListener("storage", heard);
    };
  }, []);
  return state;
}

/** What TBV does with an entry, in a few words under its address. */
function whatItDoes(address: string, state: ProvidersState): string {
  const kind = kindOf(address);
  if (!kind) return canSearch(address) ? "Website search" : "Add %s where the search words go to use it for Search on";
  if (kind === "google" && !uses("google", state)) return "Website search · details with your own Google Books API key";
  return canSearch(address) ? `${PROVIDER_NAME[kind]} · book details and website search` : `${PROVIDER_NAME[kind]} · book details`;
}

export function ProvidersList() {
  const toast = useToast();
  const state = useProviders();
  const { entries, picked } = state;
  const hardcover = useHardcover();
  // The row being edited (its index), or "new" for one being added.
  const [editing, setEditing] = useState<number | "new" | null>(null);
  const [draft, setDraft] = useState("");
  const [keyDraft, setKeyDraft] = useState<string | null>(null);

  const start = (which: number | "new") => {
    setEditing(which);
    setDraft(which === "new" ? "" : entries[which]);
  };
  const save = () => {
    const address = providerAddress(draft);
    if (!address) return toast(NOT_AN_ADDRESS);
    if (kindOf(address) === "hardcover") return toast("Hardcover is always on the list.");
    if (entries.some((a, i) => a.toLowerCase() === address.toLowerCase() && i !== editing)) return toast("That address is already on the list.");
    const kind = kindOf(address);
    if (kind && entries.some((a, i) => i !== editing && kindOf(a) === kind)) return toast(`${PROVIDER_NAME[kind]} is already on the list.`);
    if (editing === "new") {
      writeProviders({ entries: [...entries, address], ...(picked ? {} : { picked: address }) });
    } else if (editing !== null) {
      const was = entries[editing];
      writeProviders({ entries: entries.map((a, i) => (i === editing ? address : a)), ...(picked === was ? { picked: address } : {}) });
    }
    setEditing(null);
  };
  const remove = (index: number) => {
    const gone = entries[index];
    const left = entries.filter((_, i) => i !== index);
    writeProviders({ entries: left, ...(picked === gone ? { picked: HARDCOVER_SEARCH } : {}), ...(kindOf(gone) === "google" ? { googleKey: "" } : {}) });
    if (editing === index) setEditing(null);
  };
  const saveKey = () => {
    writeProviders({ googleKey: keyDraft ?? "" });
    setKeyDraft(null);
    toast(keyDraft?.trim() ? "Google Books key saved." : "Google Books key removed.");
  };

  const editor = (
    <span className="book-search-edit">
      <input
        className="attune-input"
        inputMode="url"
        autoCapitalize="off"
        spellCheck={false}
        autoFocus
        value={draft}
        aria-label="Provider address"
        placeholder="audible.com, or https://example.com/search?q=%s"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") save();
          if (e.key === "Escape") setEditing(null);
        }}
      />
      <button type="button" className="btn btn-primary btn-small" onClick={save}>
        Save
      </button>
      <button type="button" className="btn btn-quiet btn-small" onClick={() => setEditing(null)}>
        Cancel
      </button>
    </span>
  );

  const connected = !!hardcover.status?.username;
  return (
    <div className="book-searches">
      <ul className="book-search-list" role="radiogroup" aria-label="Metadata / services providers">
        {entries.map((address, i) => {
          const site = searchSite(address) ?? address;
          const locked = i === 0;
          const google = kindOf(address) === "google";
          return (
            <li key={address} className="book-search-row">
              {editing === i ? (
                editor
              ) : (
                <>
                  <label className="book-search-pick">
                    <input type="radio" name="book-search" checked={address === picked} disabled={!canSearch(address)} onChange={() => writeProviders({ picked: address })} />
                    <span className="book-search-text">
                      <span className="book-search-site">{site}</span>
                      <span className="book-search-address">{address}</span>
                      <span className="book-search-does">
                        {locked
                          ? connected
                            ? `Hardcover · always on · signed in as @${hardcover.status!.username}`
                            : "Hardcover · always on · sign in for book details"
                          : whatItDoes(address, state)}
                      </span>
                    </span>
                  </label>
                  {locked ? (
                    !connected && hardcover.status?.available ? (
                      <span className="book-search-actions">
                        <button type="button" className="btn btn-quiet btn-small" disabled={hardcover.signingIn} onClick={() => void hardcover.signIn()}>
                          {hardcover.signingIn ? "Waiting…" : "Sign in"}
                        </button>
                        <button type="button" className="btn btn-quiet btn-small" onClick={() => void openExternal("https://hardcover.app/join")}>
                          Sign up
                        </button>
                      </span>
                    ) : null
                  ) : (
                    <>
                      <button type="button" className="icon-btn" aria-label={`Edit ${site}`} title="Edit" onClick={() => start(i)}>
                        <Icon name="edit" size={16} />
                      </button>
                      <button type="button" className="icon-btn" aria-label={`Delete ${site}`} title="Delete" onClick={() => remove(i)}>
                        <Icon name="trash" size={16} />
                      </button>
                    </>
                  )}
                </>
              )}
              {google && editing !== i && (
                <span className="book-search-key">
                  {keyDraft === null ? (
                    <button type="button" className="btn btn-quiet btn-small" onClick={() => setKeyDraft(state.googleKey)}>
                      {state.googleKey ? "Change API key" : "Add API key"}
                    </button>
                  ) : (
                    <span className="book-search-edit">
                      <input
                        className="attune-input"
                        autoCapitalize="off"
                        spellCheck={false}
                        autoFocus
                        value={keyDraft}
                        aria-label="Google Books API key"
                        placeholder="Your Google Books API key"
                        onChange={(e) => setKeyDraft(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") saveKey();
                          if (e.key === "Escape") setKeyDraft(null);
                        }}
                      />
                      <button type="button" className="btn btn-primary btn-small" onClick={saveKey}>
                        Save
                      </button>
                      <button type="button" className="btn btn-quiet btn-small" onClick={() => setKeyDraft(null)}>
                        Cancel
                      </button>
                    </span>
                  )}
                </span>
              )}
            </li>
          );
        })}
        {editing === "new" && <li className="book-search-row">{editor}</li>}
      </ul>
      {editing !== "new" && (
        <button type="button" className="btn btn-quiet btn-small book-search-add" onClick={() => start("new")}>
          <Icon name="plus" size={14} /> Add a provider
        </button>
      )}
    </div>
  );
}
