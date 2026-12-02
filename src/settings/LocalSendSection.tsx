// Discover › Commune › Grimoire (LocalSend): TBV shows up in the LocalSend app on phones
// and computers on the same Wi-Fi, and asks before taking anything.

import { useEffect, useState } from "react";
import { api, isApp } from "../api";
import type { LocalSendStatus } from "../api/types";
import { DiscoverCard } from "../browse/DiscoverPage";
import { AtRow, AtSection, AtSwitch, usePhone } from "./attune";
import { Toggle } from "./controls";

export function LocalSendSection() {
  const [status, setStatus] = useState<LocalSendStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.localSendStatus().then(setStatus, () => undefined);
  }, []);
  const set = (on: boolean) => {
    setError(null);
    api.setLocalSend(on).then(setStatus, (e: unknown) => setError(String(e).replace(/^Error: /, "")));
  };
  const phone = usePhone();
  const problem = status?.enabled && !status.running && status.problem;
  if (phone)
    return (
      <AtSection id="grimoire" title="Grimoire">
        <AtSwitch
          label="Receive with Grimoire"
          hint={status?.running ? `Seen as “${status.alias}”` : undefined}
          checked={Boolean(status?.enabled)}
          disabled={!isApp && status === null}
          onChange={set}
        />
        {status?.running && status.address && (
          <AtRow label="Receiving at">
            <span className="grimoire-address">{status.address}</span>
          </AtRow>
        )}
        {(problem || error) && (
          <div className="at-row">
            <p className="form-error">{problem || error}</p>
          </div>
        )}
      </AtSection>
    );
  return (
    <DiscoverCard
      id="grimoire"
      icon="broadcast"
      title="Grimoire"
      className="geas-grimoire"
      lede="Pass books, documents and audiobooks between your devices on the same Wi-Fi."
    >
      <Toggle
        label="Receive with Grimoire"
        hint={
          status?.running
            ? `Other devices see this one as “${status.alias}”. You're asked before anything is taken, and only books, documents and audiobooks are.`
            : "While this is on, other devices nearby can find this one and send to it."
        }
        checked={Boolean(status?.enabled)}
        disabled={!isApp && status === null}
        onChange={set}
      />
      {status?.running && status.address && (
        <p className="settings-row-hint">
          Receiving at <strong className="grimoire-address">{status.address}</strong>. If this device isn't listed on the other one, type this address there.
        </p>
      )}
      {status?.running && status.port && status.port !== 53317 && (
        <p className="settings-row-hint">
          Another app on this computer (often LocalSend) is using Grimoire's usual port, so Grimoire is using port {status.port} instead. Nearby devices still
          find it.
        </p>
      )}
      {status?.enabled && !status.running && status.problem && <p className="form-error">{status.problem}</p>}
      {error && <p className="form-error">{error}</p>}
      {status?.running && (
        <p className="settings-row-hint">
          The first time, Windows may ask whether TBV can use your network. Allow it on private networks, or other devices won't find this one.
        </p>
      )}
    </DiscoverCard>
  );
}
