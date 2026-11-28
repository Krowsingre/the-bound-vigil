// Attunement › Reading › Translate (embre, 28 November): whether the reader
// has its Translate button, and the reader's own AI: any service that gives
// out keys, or one the person runs themselves at an address. The key is kept
// on this device only and never shown again.

import { useEffect, useState } from "react";
import { api } from "../api";
import type { AiProvider, AiSetup, AiShown } from "../api/types";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { AtRow, AtRows, AtSection, AtSwitch, usePhone } from "./attune";

export function TranslateSection({ on, onChange }: { on: boolean; onChange: (on: boolean) => void }) {
  const phone = usePhone();
  const [shown, setShown] = useState<AiShown | null | undefined>(undefined);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!api.aiSetup) return setShown(null);
    api.aiSetup().then(setShown, () => setShown(null));
  }, []);
  const close = () => setOpen(false);
  const label = shown ? shown.name : "Not set up";
  return (
    <AtSection id="translate" title="Translate">
      <AtRows>
        <AtSwitch label="Whole-book translate" checked={on} onChange={onChange} />
        {api.aiSetup &&
          (phone ? (
            <>
              <AtRow label="Your AI">
                <button type="button" className={`at-ios-value${open ? " is-open" : ""}`} aria-expanded={open} disabled={shown === undefined} onClick={() => setOpen(!open)}>
                  <span>{label}</span>
                  <Icon name="chevronRight" size={16} />
                </button>
              </AtRow>
              {open && (
                <div className="at-ios-form">
                  <AiSetupForm shown={shown ?? null} onChange={setShown} onDone={close} />
                </div>
              )}
            </>
          ) : (
            <AtRow label="Your AI" hint={shown === undefined ? undefined : label}>
              <button type="button" className="btn btn-quiet" disabled={shown === undefined} onClick={() => setOpen(true)}>
                {shown ? "Edit" : "Set up"}
              </button>
              {open && (
                <div className="dialog-backdrop" onPointerDown={(e) => e.target === e.currentTarget && close()}>
                  <div className="dialog kindle-dialog" role="dialog" aria-label="Your AI" onKeyDown={(e) => e.key === "Escape" && close()}>
                    <div className="shortcuts-sheet-head">
                      <h2>Your AI</h2>
                      <button type="button" className="icon-btn" aria-label="Close" autoFocus onClick={close}>
                        <Icon name="close" size={18} />
                      </button>
                    </div>
                    <AiSetupForm shown={shown ?? null} onChange={setShown} onDone={close} />
                  </div>
                </div>
              )}
            </AtRow>
          ))}
      </AtRows>
    </AtSection>
  );
}

const plain = (e: unknown) => String(e).replace(/^Error: /, "");

export function AiSetupForm({ shown, onChange, onDone }: { shown: AiShown | null; onChange: (shown: AiShown | null) => void; onDone?: () => void }) {
  const toast = useToast();
  const [providers, setProviders] = useState<AiProvider[]>([]);
  const [draft, setDraft] = useState<AiSetup>({ provider: shown?.provider ?? "claude", name: shown?.name ?? "", base: shown?.base ?? "", model: shown?.model ?? "", key: "" });
  const [models, setModels] = useState<string[]>([]);
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    void api.aiProviders?.().then(setProviders, () => setProviders([]));
  }, []);
  const provider = providers.find((p) => p.id === draft.provider);
  const kept = !!shown?.hasKey && shown.provider === draft.provider;
  const change = (part: Partial<AiSetup>) => {
    setError(null);
    setDraft((d) => ({ ...d, ...part }));
  };
  const pick = (id: string) => {
    const next = providers.find((p) => p.id === id);
    setModels([]);
    change({ provider: id, model: next?.model ?? "", key: "", name: "" });
  };

  const test = async (): Promise<string[] | null> => {
    setBusy("test");
    try {
      const list = await api.aiModels!(draft);
      setModels(list);
      if (!draft.model && list[0]) change({ model: list[0] });
      return list;
    } catch (e) {
      setError(plain(e));
      return null;
    } finally {
      setBusy(null);
    }
  };
  const save = async () => {
    let model = draft.model;
    if (!model) {
      const list = await test();
      if (!list?.[0]) return;
      model = list[0];
    }
    setBusy("save");
    try {
      const next = await api.saveAiSetup!({ ...draft, model });
      onChange(next);
      toast(`${next.name} is set up.`);
      onDone?.();
    } catch (e) {
      setError(plain(e));
    } finally {
      setBusy(null);
    }
  };
  const forget = async () => {
    await api.forgetAiSetup?.();
    onChange(null);
    onDone?.();
  };

  return (
    <form
      className="kindle-form ai-form"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <label className="field">
        <span>Service</span>
        <select value={draft.provider} onChange={(e) => pick(e.target.value)}>
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span>Name</span>
        <input value={draft.name} onChange={(e) => change({ name: e.target.value })} placeholder={provider?.id === "custom" ? "My AI" : provider?.name} spellCheck={false} autoComplete="off" />
      </label>
      {draft.provider === "custom" && (
        <label className="field">
          <span>Address</span>
          <input value={draft.base} onChange={(e) => change({ base: e.target.value })} placeholder="http://localhost:11434/v1" spellCheck={false} autoComplete="off" />
        </label>
      )}
      <label className="field">
        <span>Key</span>
        <input
          type="password"
          value={draft.key}
          onChange={(e) => change({ key: e.target.value })}
          placeholder={kept ? "Kept on this device" : provider?.key === false ? "If it needs one" : ""}
          spellCheck={false}
          autoComplete="off"
        />
      </label>
      <label className="field">
        <span>Model</span>
        {models.length ? (
          <select value={draft.model} onChange={(e) => change({ model: e.target.value })}>
            {!models.includes(draft.model) && draft.model && <option value={draft.model}>{draft.model}</option>}
            {models.map((m) => (
              <option key={m} value={m}>
                {m}
              </option>
            ))}
          </select>
        ) : (
          <input value={draft.model} onChange={(e) => change({ model: e.target.value })} spellCheck={false} autoComplete="off" />
        )}
      </label>
      {error && <p className="form-error">{error}</p>}
      <div className="dialog-actions">
        {shown && (
          <button type="button" className="btn btn-quiet btn-danger-text" disabled={busy !== null} onClick={() => void forget()}>
            Forget
          </button>
        )}
        <button type="button" className="btn btn-quiet" disabled={busy !== null} onClick={() => void test().then((list) => list && toast(`${list.length} models found.`))}>
          {busy === "test" ? "Testing…" : "Test"}
        </button>
        <button type="submit" className="btn btn-primary" disabled={busy !== null}>
          {busy === "save" ? "Saving…" : "Save"}
        </button>
      </div>
    </form>
  );
}
