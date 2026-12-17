import { useCallback, useEffect, useState } from "react";
import { api, isAndroid, isApp, isIOS, isWeb } from "../api";
import type { ProviderView, SupabaseProject, SyncOverview } from "../api/types";
import { relativeTime } from "../lib/format";
import { behindText, uploadsText } from "../shell/SyncMenu";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { Icon } from "../components/Icon";
import { useToast } from "../components/Toast";
import { useAppSettings, type ConflictRule, type PhoneKeepDays, type SyncFrequency } from "./appSettings";
import { AccountPanel } from "./AccountPanel";
import { SupabaseProjectForm } from "./SupabaseSetup";
import { MoveSection } from "./MoveSection";
import { AlsoSection } from "./AlsoSection";
import { PhoneSection } from "./PhoneSection";
import { TidySection } from "./TidySection";
import { HomeSection } from "./HomeSection";
import { UsageSection } from "./UsageSection";
import { ContentsSection } from "./ContentsSection";
import { useRestartAsk } from "./restartAsk";
import { disconnectLabel, serviceName, SyncFolderPanel, type FolderService } from "./SyncFolderPanel";
import { ALL_PROVIDERS, FIRST_CARD, PROVIDERS, ProviderPicker, type Provider } from "./providers";
import { Columns, ActionTile, RadioList, Row, Section, SectionGroup, Select, Toggle, useDeskPrefs } from "./controls";
import { RememberedDetails } from "../components/RememberedDetails";

/** Sync's state in a few words, for the connection details. */
const STATE_TEXT: Record<SyncOverview["status"]["state"], string> = {
  disabled: "Not connected",
  idle: "Up to date",
  syncing: "Syncing…",
  offline: "Offline. Changes wait here",
  attention: "Needs you to choose",
  error: "Sync failed",
};


/** The card for the service in use. */
function cardFor(view: ProviderView): Provider {
  if (view.kind === "off") return FIRST_CARD;
  if (view.kind === "webdav") return "custom";
  if (view.kind === "cloud") return view.service === "google" ? "gdrive" : (view.service as Provider);
  if (view.kind === "folder") return PROVIDERS.some((p) => p.id === view.service) ? (view.service as Provider) : "custom";
  return "supabase";
}

export function SyncTab({ onRestored, onOpenPlaces }: { onRestored: () => void; onOpenPlaces?: () => void }) {
  const desk = useDeskPrefs();
  const { settings, changeSync } = useAppSettings();
  const sync = settings.sync;
  const toast = useToast();
  const restart = useRestartAsk();
  const [provider, setProvider] = useState<Provider>(FIRST_CARD);
  const [overview, setOverview] = useState<SyncOverview | null>(null);
  const [editing, setEditing] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(
    () =>
      api.syncOverview().then(
        (o) => {
          setOverview(o);
          return o;
        },
        () => null,
      ),
    [],
  );
  useEffect(() => {
    void reload().then((o) => {
      // Supabase not signed in to is nothing set up yet.
      if (o) setProvider(o.provider.kind === "supabase" && !o.signedInAs ? FIRST_CARD : cardFor(o.provider));
    });
    return api.onSync({ status: () => void reload() });
  }, [reload]);

  const project = overview?.project ?? null;
  const signedIn = overview?.signedInAs ?? null;
  const state = overview?.status.state ?? "disabled";
  const current: ProviderView = overview?.provider ?? { kind: "off", service: null, location: null, username: null };
  // Supabase counts as in use once signed in; a folder or server as soon as it's chosen.
  const inUse = current.kind === "off" ? null : current.kind === "supabase" ? (signedIn ? "supabase" : null) : cardFor(current);
  const showing = provider === inUse;

  const saveProject = (next: SupabaseProject | null) =>
    api.setSupabaseProject(next).then(
      () => {
        setEditing(false);
        void reload();
        toast(next ? "Saved. Now sign in below." : "TBV no longer uses that project.");
      },
      (e: unknown) => toast(String(e)),
    );

  const run = async (work: () => Promise<boolean>, done: string) => {
    if (!isApp) return toast("This works in the desktop app. The browser preview has sample books only.");
    setBusy(true);
    try {
      if (await work()) toast(done);
    } catch (e) {
      toast(`That didn't work: ${String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const statusOf = (id: Provider) => {
    if (id === inUse) return current.kind === "webdav" ? "Connected by WebDAV" : current.kind === "cloud" ? "Signed in" : "Connected";
    if (id === "supabase") return signedIn ? "Signed in, not in use" : project ? "Sign in to start" : "Not connected";
    return id === "custom" ? "A folder or WebDAV" : id === "dropbox" || id === "gdrive" || id === "onedrive" ? "Sign in, or its app's folder" : "Uses its app's folder";
  };
  const where =
    current.kind === "folder"
      ? `Folder (${serviceName(current.service)})`
      : current.kind === "webdav"
        ? "WebDAV server"
        : current.kind === "cloud"
          ? serviceName(current.service)
          : "Supabase";
  const chosen = ALL_PROVIDERS.find((p) => p.id === provider)!;
  // Supabase's own parts (its space, tidying, contents) show only when it's in use.
  const supabaseOn = !!overview && ((overview.provider.kind === "supabase" && !!overview.signedInAs) || overview.also?.provider.kind === "supabase");

  const side = (
    <>
      {overview && supabaseOn && !isWeb && (
        <SectionGroup id="storage" title="Supabase storage" lede="The room TBV uses in your Supabase project, tidying it up, and what it holds." holds={["usage", "tidy", "contents"]} collapsible={desk}>
          <UsageSection overview={overview} />
          <TidySection overview={overview} />
          <ContentsSection overview={overview} />
        </SectionGroup>
      )}

      {!isWeb && !isIOS && !isAndroid && (
        <SectionGroup id="yourphone" title="Your phone" lede="The books your phone keeps, and streaming to it at home." holds={["phone", "home"]}>
          {overview && <PhoneSection overview={overview} />}
          <HomeSection />
        </SectionGroup>
      )}
    </>
  );
  // Nothing for the side: Supabase isn't in use, and there's no phone part here.
  const sideEmpty = !(overview && supabaseOn && !isWeb) && (isWeb || isIOS || isAndroid);

  return (
    <Columns side={sideEmpty ? undefined : side}>
      {overview && overview.conflicts.length > 0 && (
        <Section id="conflicts" title="Changes to choose between" lede="This device and another changed the same things. Pick which version to keep.">
          <ul className="conflict-list">
            {overview.conflicts.map((c) => (
              <li key={`${c.kind}${c.key}`} className="conflict">
                <strong>{c.what}</strong>
                <dl>
                  <dt>On this device</dt>
                  <dd>{c.here}</dd>
                  <dt>In the cloud ({relativeTime(c.cloudChangedAt)})</dt>
                  <dd>{c.cloud}</dd>
                </dl>
                <div className="conflict-actions">
                  <button type="button" className="btn btn-quiet" onClick={() => void api.resolveSyncConflict(c.kind, c.key, false).then(reload)}>
                    Keep this device's
                  </button>
                  <button type="button" className="btn btn-quiet" onClick={() => void api.resolveSyncConflict(c.kind, c.key, true).then(reload)}>
                    Keep the cloud's
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <SectionGroup id="syncwhere" title="Where your library syncs" lede="The cloud service that carries your library, and a second place if you like." holds={["provider", "also"]}>
        <Section
          id="provider"
          title="Sync provider"
          lede="Choose the cloud service that carries your library between devices."
          aside={
            <div className="connection-details">
              <h3>Connection details</h3>
              <dl>
                <dt>Service</dt>
                <dd>{showing ? where : chosen.name}</dd>
                <dt>Status</dt>
                <dd>
                  <span className={`status-dot${showing ? ` is-${state}` : ""}`} aria-hidden />
                  {showing ? STATE_TEXT[state] : provider === "supabase" && project ? "Not signed in" : "Not connected"}
                </dd>
                {showing && current.location && (
                  <>
                    <dt>{current.kind === "webdav" ? "Server" : "Folder"}</dt>
                    <dd className="mono">{current.location}</dd>
                  </>
                )}
                {provider === "supabase" && project && (
                  <>
                    <dt>Project</dt>
                    <dd className="mono">{project.url.replace(/^https:\/\//, "")}</dd>
                  </>
                )}
                {provider === "supabase" && signedIn && (
                  <>
                    <dt>Account</dt>
                    <dd>{signedIn}</dd>
                  </>
                )}
                {showing && current.kind === "cloud" && current.username && (
                  <>
                    <dt>Account</dt>
                    <dd>{current.username}</dd>
                  </>
                )}
                <dt>Last synced</dt>
                <dd>{showing && overview?.status.lastSuccessAt ? relativeTime(overview.status.lastSuccessAt) : "Never"}</dd>
                {showing && overview && overview.waitingToSend > 0 && (
                  <>
                    <dt>Waiting</dt>
                    <dd>
                      {overview.waitingToSend} {overview.waitingToSend === 1 ? "change" : "changes"} to send
                    </dd>
                  </>
                )}
              </dl>
              {showing && overview?.lastError && (
                <div className="sync-problem">
                  <p className="form-error">{overview.lastError}</p>
                  <button type="button" className="btn btn-quiet btn-small" disabled={state === "syncing"} onClick={() => void api.syncNow()}>
                    Try again
                  </button>
                </div>
              )}
              {showing && !!overview?.status.behind?.length && <p className="muted">{behindText(overview.status.behind)}</p>}
              {showing && !!uploadsText(overview?.status.uploads, false, overview?.status.uploadPauses) && <p className="muted">{uploadsText(overview?.status.uploads, false, overview?.status.uploadPauses)}</p>}
              <div className="connection-actions">
                {showing && (
                  <button type="button" className="btn btn-primary" disabled={state === "syncing"} onClick={() => void api.syncNow()}>
                    <Icon name="sync" size={16} /> {state === "syncing" ? "Syncing…" : "Sync now"}
                  </button>
                )}
                {provider === "supabase" && signedIn && !showing && (
                  <button
                    type="button"
                    className="btn btn-primary"
                    onClick={() =>
                      restart.choose({ kind: "supabase" }, "Supabase", () =>
                        void api.setSyncProvider({ kind: "supabase" }).then(
                          () => (toast("Your library now syncs through Supabase."), void reload()),
                          (e: unknown) => toast(String(e)),
                        ),
                      )
                    }
                  >
                    Sync through Supabase
                  </button>
                )}
                {provider === "supabase" && (
                  <button type="button" className="btn btn-quiet" onClick={() => setEditing(true)}>
                    <Icon name="settings" size={16} /> {project ? "Manage connection" : "Set up Supabase"}
                  </button>
                )}
                {showing && current.kind !== "supabase" && (
                  <button
                    type="button"
                    className="btn btn-quiet btn-danger-text"
                    onClick={() =>
                      restart.leave(`${disconnectLabel(current)}?`, () =>
                      void api.setSyncProvider({ kind: "off" }).then(
                        () => (
                          toast(
                            current.kind === "cloud"
                              ? `TBV no longer syncs with ${serviceName(current.service)} and has signed out. Nothing there was deleted.`
                              : "TBV no longer syncs through that folder. Nothing in it was deleted.",
                          ),
                          void reload()
                        ),
                        (e: unknown) => toast(String(e)),
                      ),
                      )
                    }
                  >
                    {disconnectLabel(current)}
                  </button>
                )}
              </div>
            </div>
          }
        >
          <ProviderPicker picked={provider} onPick={setProvider} label="Sync provider" status={statusOf} inUse={inUse} />

          {provider === "supabase" && (editing || !project) && (
            <SupabaseProjectForm
              key={project?.url ?? ""}
              initial={project}
              onSave={(next) => void saveProject(next)}
              onForget={project ? () => void saveProject(null) : undefined}
              onCancel={project ? () => setEditing(false) : undefined}
            />
          )}

          {provider === "supabase" && project && !editing && (
            <AccountPanel signedIn={signedIn} project={project} onChanged={() => void reload()} />
          )}

          {provider !== "supabase" && (
            <SyncFolderPanel key={provider} service={provider as FolderService} current={current} onChanged={() => void reload()} />
          )}
        </Section>
        {overview && inUse && !isWeb && <AlsoSection overview={overview} onChanged={() => void reload()} />}
      </SectionGroup>

      <SectionGroup id="whatwhen" title="What and when" lede="What goes between your devices, and when." holds={["options", "behaviour"]}>
        <Section
          id="options"
          title="Sync options"
          lede="Choose what goes between your devices."
          aside={desk ? undefined : (
            <div className="settings-aside-note">
              <h3>
                <Icon name="info" size={18} /> About book file syncing
              </h3>
              <p>Book files are not synced unless you turn it on. Without it, other devices list your books and their covers, and a book opens where its file is.</p>
              <p>With it on, any of your devices can open any book, and downloads it the first time. TBV never changes the files themselves. Supabase's free plan holds 1 GB and takes files up to 50 MB. Turn on Split big files to send bigger ones in pieces.</p>
            </div>
          )}
        >
          {desk ? (
            // Three switches on a computer (embre, 21 November); the rest under More.
            <>
              <div className="toggle-list">
                <Toggle
                  label="Sync your reading"
                  hint="Where you are in each book, highlights, notes and bookmarks, and your collections."
                  checked={sync.progress && sync.notes && sync.collections}
                  onChange={(on) => changeSync({ progress: on, notes: on, collections: on })}
                />
                <Toggle
                  label="Sync library details"
                  hint="Titles, authors, series and other details you've corrected."
                  checked={sync.metadata}
                  onChange={(metadata) => changeSync({ metadata })}
                />
                <Toggle
                  label="Sync book files"
                  hint="Keep a copy of your books in the cloud."
                  checked={sync.bookFiles}
                  onChange={(bookFiles) => changeSync({ bookFiles })}
                />
              </div>
              <RememberedDetails className="settings-more" disclosure="prefs.sync.more">
                <summary>More</summary>
                <div className="toggle-list">
                  <Toggle
                    label="Sync audiobook files"
                    hint="Audiobooks are large, so this is separate. Their chapters and your place sync either way."
                    checked={sync.audioFiles}
                    onChange={(audioFiles) => changeSync({ audioFiles })}
                  />
                  <Toggle
                    label="Sync Discover history"
                    hint="Pages visited and searches in Discover, so every device has the same history. Off: each device keeps its own."
                    checked={sync.browserHistory}
                    onChange={(browserHistory) => changeSync({ browserHistory })}
                  />
                  {supabaseOn && (
                    <Toggle
                      label="Split big files for Supabase's free plan"
                      hint="Files over 50 MB, like most audiobooks, go up in pieces, which the free plan needs. Leave it off on a paid plan: it takes big files whole."
                      checked={sync.splitBigFiles}
                      onChange={(splitBigFiles) => changeSync({ splitBigFiles })}
                    />
                  )}
                  <Toggle
                    label="Stream audiobooks that aren't on this computer"
                    hint="Play them straight from the cloud without downloading. Turn off to download each one before it plays."
                    checked={sync.streamAudio}
                    onChange={(streamAudio) => changeSync({ streamAudio })}
                  />
                </div>
              </RememberedDetails>
            </>
          ) : (
          <div className="toggle-list">
            <Toggle
              label="Sync reading progress"
              hint="Where you are in each book, and what you've finished."
              checked={sync.progress}
              onChange={(progress) => changeSync({ progress })}
            />
            <Toggle
              label="Sync notes and highlights"
              hint="Highlights, notes, book notes, personal notes and bookmarks."
              checked={sync.notes}
              onChange={(notes) => changeSync({ notes })}
            />
            <Toggle
              label="Sync collections and reading lists"
              hint="Your collections, their pictures and badges, and favourites."
              checked={sync.collections}
              onChange={(collections) => changeSync({ collections })}
            />
            <Toggle
              label="Sync Discover history"
              hint="Pages visited and searches in Discover, so every device has the same history. Off: each device keeps its own."
              checked={sync.browserHistory}
              onChange={(browserHistory) => changeSync({ browserHistory })}
            />
            <Toggle
              label="Sync library details"
              hint="Titles, authors, series and other details you've corrected."
              checked={sync.metadata}
              onChange={(metadata) => changeSync({ metadata })}
            />
            <Toggle
              label="Sync book files"
              hint={isIOS || isAndroid ? "Always on here: books added on this device go to the cloud, so your other devices can open them." : "Keep a copy of your books in the cloud."}
              checked={isIOS || isAndroid || sync.bookFiles}
              disabled={isIOS || isAndroid}
              onChange={(bookFiles) => changeSync({ bookFiles })}
            />
            <Toggle
              label="Sync audiobook files"
              hint="Audiobooks are large, so this is separate. Their chapters and your place sync either way."
              checked={sync.audioFiles}
              onChange={(audioFiles) => changeSync({ audioFiles })}
            />
            {supabaseOn && (
              <Toggle
                label="Split big files for Supabase's free plan"
                hint="Files over 50 MB, like most audiobooks, go up in pieces, which the free plan needs. Leave it off on a paid plan: it takes big files whole."
                checked={sync.splitBigFiles}
                onChange={(splitBigFiles) => changeSync({ splitBigFiles })}
              />
            )}
            <Toggle
              label={`Stream audiobooks that aren't on this ${isIOS || isAndroid ? "device" : "computer"}`}
              hint="Play them straight from the cloud without downloading. Turn off to download each one before it plays."
              checked={sync.streamAudio}
              onChange={(streamAudio) => changeSync({ streamAudio })}
            />
          </div>
          )}
          {(isIOS || isAndroid) && (
            <Row
              label="Books opened on this phone"
              hint="A book that came down just so you could open it is removed again after this long unopened. Its file stays in the cloud. Books you download on purpose, or keep from their details page, stay."
            >
              <Select<string>
                label="Books opened on this phone"
                value={String(sync.phoneKeepDays)}
                options={[
                  { value: "7", label: "Remove after a week" },
                  { value: "14", label: "Remove after 2 weeks" },
                  { value: "30", label: "Remove after a month" },
                  { value: "0", label: "Keep them all" },
                ]}
                onChange={(v) => changeSync({ phoneKeepDays: Number(v) as PhoneKeepDays })}
              />
            </Row>
          )}
        </Section>
        <Section id="behaviour" title="Sync behaviour" lede="When TBV syncs, and what happens when two devices disagree.">
          <div className="settings-columns">
            <div>
              <Row label="How often">
                <Select<SyncFrequency>
                  label="How often to sync"
                  value={sync.frequency}
                  options={[
                    { value: "automatic", label: "Automatically (Recommended)" },
                    { value: "15min", label: "Every 15 minutes" },
                    { value: "hourly", label: "Every hour" },
                    { value: "manual", label: "Only when I ask" },
                  ]}
                  onChange={(frequency) => changeSync({ frequency })}
                />
              </Row>
              <div className="toggle-list">
                <Toggle label="Sync when TBV opens" checked={sync.onStartup} onChange={(onStartup) => changeSync({ onStartup })} />
                <Toggle label="Sync when TBV closes" checked={sync.onClose} onChange={(onClose) => changeSync({ onClose })} />
              </div>
            </div>
            <div>
              <h3 className="settings-subhead">When devices disagree, use</h3>
              <RadioList<ConflictRule>
                label="When devices disagree"
                value={sync.conflicts}
                options={[
                  {
                    value: "recent",
                    label: "The most recent change (Recommended)",
                    hint: "Keeps the newest version automatically.",
                  },
                  {
                    value: "ask",
                    label: "Ask me",
                    hint: "Lets you choose which version to keep.",
                  },
                  {
                    value: "local",
                    label: "This device's version",
                    hint: "Always keeps what is on this computer.",
                  },
                  {
                    value: "cloud",
                    label: "The cloud's version",
                    hint: "Always keeps what is in the cloud.",
                  },
                ]}
                onChange={(conflicts) => changeSync({ conflicts })}
              />
            </div>
          </div>
        </Section>
      </SectionGroup>

      {desk && onOpenPlaces && (
        <Section id="places" title="Where your books are">
          <button type="button" className="btn btn-quiet" onClick={onOpenPlaces}>
            <Icon name="cloud" size={16} /> Show where each book is
          </button>
        </Section>
      )}

      <SectionGroup id="moveback" title="Move and back up" lede="Move your library to another place, or keep a copy of it." holds={["move", "backup"]}>
        <MoveSection overview={overview} inUse={inUse} onChanged={reload} />
        <Section id="backup" title="Backup & restore" lede="Keep a copy of everything on this computer, or bring one back.">
          <div className="action-tiles">
            <ActionTile
              icon={<Icon name="download" size={22} />}
              title="Export library data"
              hint="Books' details, progress, notes and collections, as a readable file."
              disabled={busy}
              onClick={() => void run(() => api.exportLibrary(), "Exported your library data.")}
            />
            <ActionTile
              icon={<Icon name="folder" size={22} />}
              title="Create a backup"
              hint="A complete copy of TBV's data, to restore later."
              disabled={busy}
              onClick={() => void run(() => api.createBackup(), "Backup saved.")}
            />
            <ActionTile
              icon={<Icon name="upload" size={22} />}
              title="Restore from a backup"
              hint="Replaces this computer's library data with a backup."
              disabled={busy}
              onClick={() => (isApp ? setRestoring(true) : toast("Restoring works in the desktop app."))}
            />
          </div>
          <p className="settings-row-hint">Backups hold your library's data, not the book files. Your books stay in the library folder.</p>
        </Section>
      </SectionGroup>

      {restoring && (
        <ConfirmDialog
          title="Restore from a backup?"
          body="Your library data on this computer is replaced by the backup's: progress, notes, collections and settings. Make a backup first if you might want today's data back."
          confirm="Choose a backup…"
          danger
          onCancel={() => setRestoring(false)}
          onConfirm={() => {
            setRestoring(false);
            void run(async () => {
              const done = await api.restoreBackup();
              if (done) onRestored();
              return done;
            }, "Restored from the backup.");
          }}
        />
      )}
      {restart.dialog}
    </Columns>
  );
}
