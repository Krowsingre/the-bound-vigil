// Offload inactive (embre, 2 December): downloads nobody has read or listened to for a
// while leave this device to save room. Each stays in the library, its file in the
// cloud, and comes down again when it's opened. Pinned items always stay, and only
// items whose file a sync place holds are taken. The core checks every few hours
// (offload.rs); the days can be changed while it's on. Free up now takes every such
// item at once, after saying how many and how much room.

import { useState } from "react";
import { api } from "../api";
import type { ItemKind } from "../api/types";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { useToast } from "../components/Toast";
import { OFFLOAD_DAYS, useAppSettings, type OffloadDays, type OffloadSettings } from "./appSettings";
import { AtRow, AtRows, AtSection, AtSwitch, usePhone } from "./attune";
import { formatBytes, Select } from "./controls";

const TYPES: { key: "ebooks" | "documents" | "audiobooks"; label: string; kind: ItemKind }[] = [
  { key: "ebooks", label: "Ebooks", kind: "books" },
  { key: "documents", label: "Documents", kind: "documents" },
  { key: "audiobooks", label: "Audiobooks", kind: "audiobooks" },
];

const kindsOf = (offload: OffloadSettings) => TYPES.filter((t) => offload[t.key]).map((t) => t.kind);

const items = (n: number) => `${n.toLocaleString()} ${n === 1 ? "item" : "items"}`;

export function OffloadSection() {
  const { settings, change } = useAppSettings();
  const toast = useToast();
  const phone = usePhone();
  const offload = settings.offload;
  const [asking, setAsking] = useState<{ count: number; bytes: number } | null>(null);
  const [busy, setBusy] = useState(false);
  if (!api.offloadInactive) return null;
  const run = api.offloadInactive;
  const set = (next: Partial<OffloadSettings>) => {
    const merged = { ...offload, ...next };
    change({ offload: merged });
    // Turned on, or the days changed while on: what's already idle long enough goes now.
    if (merged.on && (next.on || next.days)) {
      void run(merged.days, kindsOf(merged), false).then(
        (done) => done.count && toast(`Offloaded ${items(done.count)}, freeing ${formatBytes(done.bytes)}.`),
        () => undefined,
      );
    }
  };
  const ask = async () => {
    setBusy(true);
    try {
      setAsking(await run(null, kindsOf(offload), true));
    } catch (e) {
      toast(`That didn't work: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };
  const freeUp = async () => {
    setBusy(true);
    try {
      const done = await run(null, kindsOf(offload), false);
      toast(done.count ? `Offloaded ${items(done.count)}, freeing ${formatBytes(done.bytes)}.` : "Nothing to offload.");
    } catch (e) {
      toast(`That didn't work: ${String(e)}`);
    } finally {
      setBusy(false);
      setAsking(null);
    }
  };
  const none = !kindsOf(offload).length;
  return (
    <AtSection id="offload" title="Offload inactive">
      <AtRows>
        <AtRow label="After" hint={phone ? undefined : "Days since an item was last read or listened to, or since it was downloaded if it hasn't been."}>
          <Select<string>
            label="Offload after"
            value={String(offload.days)}
            options={OFFLOAD_DAYS.map((d) => ({ value: String(d), label: `${d} days` }))}
            onChange={(v) => set({ days: Number(v) as OffloadDays })}
          />
        </AtRow>
        <AtSwitch
          label="Offload inactive"
          hint={phone ? undefined : "Removes them from this device. They stay in your library and download again when opened. Pinned items stay."}
          checked={offload.on}
          disabled={none}
          onChange={(on) => set({ on })}
        />
        {TYPES.map((t) => (
          <AtRow key={t.key} label={t.label}>
            <input type="checkbox" aria-label={`Offload ${t.label.toLowerCase()}`} checked={offload[t.key]} onChange={(e) => set({ [t.key]: e.target.checked })} />
          </AtRow>
        ))}
        <AtRow label="Free up now" hint={phone ? undefined : "Offloads every ticked item that isn't pinned, however recently it was used."}>
          <button type="button" className="btn btn-quiet" disabled={busy || none} onClick={() => void ask()}>
            Free up now
          </button>
        </AtRow>
      </AtRows>
      {asking && (
        <ConfirmDialog
          title="Free up now?"
          body={
            asking.count
              ? `${items(asking.count)} will be removed from this device, freeing ${formatBytes(asking.bytes)}. They stay in your library, with their files in the cloud, and download again when opened. Pinned items stay.`
              : "Nothing to offload. Every ticked item here is pinned, or this device has the only copy of it."
          }
          confirm={asking.count ? "Offload" : "OK"}
          confirmDisabled={busy}
          onConfirm={() => (asking.count ? void freeUp() : setAsking(null))}
          onCancel={() => setAsking(null)}
        />
      )}
    </AtSection>
  );
}
