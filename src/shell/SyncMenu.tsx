import { api } from "../api";
import { useEffect, useState } from "react";
import type { Profile, SyncActivity, SyncBehind, SyncStatus, SyncUploadPause, SyncUploads } from "../api/types";
import { ProgressBar } from "../components/ProgressBar";
import { percentOf, runProgress } from "../sync/progress";
import { Icon } from "../components/Icon";
import { Menu } from "../components/Menu";
import { relativeTime } from "../lib/format";
import { PRIVACY_SHORTCUT, useAppSettings } from "../settings/appSettings";
import { keyHint, useShortcuts } from "../lib/shortcuts";
import { useNarrow } from "../lib/useNarrow";
import type { MenuEntry } from "../components/Menu";

const SUMMARY: Record<SyncStatus["state"], string> = {
  disabled: "Sync is off",
  idle: "Up to date",
  syncing: "Syncing…",
  offline: "Offline. Changes will sync later",
  attention: "Sync needs your attention",
  error: "Sync failed",
};

/** In words, for the sync menu and Settings: which devices this one is behind. */
/** Of the ring round a picture, the part not under the small sync circle (292 of 360 degrees). */
const RING_SPAN = (292 / 360) * 100;

export function behindText(behind: SyncBehind[], now = Date.now()): string {
  return behind
    .flatMap((b) => {
      const lines: string[] = [];
      // Passed over because they arrived empty or broken (Phase 0A, 24 December).
      const repair = b.repair ?? 0;
      if (repair > 0) lines.push(`${repair.toLocaleString()} ${repair === 1 ? "update" : "updates"} awaiting repair from ${b.label}.`);
      const n = b.written - b.read;
      if (n <= 0) return lines;
      const what = `${n.toLocaleString()} pending ${n === 1 ? "update" : "updates"} from ${b.label}`;
      // Kept to one line like "Syncing 126 pending updates from Kenna Phone." (embre, 24 December),
      // but truthful when nothing has come through for a while.
      const still = b.since ? now - Date.parse(b.since) : 0;
      lines.push(still >= STUCK_AFTER_MS ? `${what[0].toUpperCase()}${what.slice(1)}, none received for ${since(still)}.` : `Syncing ${what}.`);
      return lines;
    })
    .join(" ");
}

/** How long nothing may come through before the menu stops saying "Syncing". */
const STUCK_AFTER_MS = 60 * 60 * 1000;

function since(ms: number): string {
  const hours = Math.floor(ms / 3_600_000);
  if (hours < 24) return `${hours} ${hours === 1 ? "hour" : "hours"}`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"}`;
}

const books = (n: number) => `${n.toLocaleString()} ${n === 1 ? "book" : "books"}`;

/**
 * What's still to be confirmed at each place (sync plan step 2). `short`:
 * only books waiting over a day, for the sync menu.
 */
export function uploadsText(uploads: SyncUploads[] | undefined, short = false, pauses?: SyncUploadPause[]): string {
  const lines: string[] = [];
  for (const p of pauses ?? []) {
    const at = new Date(p.until).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
    lines.push(short ? `Uploads to ${p.place} paused until ${at}.` : `Uploads to ${p.place} are paused until ${at}: ${p.reason}. Everything else keeps syncing.`);
  }
  for (const u of uploads ?? []) {
    const place = u.place.startsWith("Your ") ? u.place.replace("Your ", "your ") : u.place;
    if (u.stuck > 0 && short) {
      // The sync menu keeps it to a few words; Attunement › Sync says the rest (embre, 18 December).
      lines.push(`${books(u.stuck)} waiting on ${u.place}.`);
    } else if (u.stuck > 0) {
      lines.push(
        u.syncedFolder
          ? `${u.place} hasn't uploaded ${books(u.stuck)} TBV copied to it over a day ago. Their copies on this device are kept until it does.`
          : `${u.place} doesn't have ${books(u.stuck)} TBV sent over a day ago. Their copies on this device are kept.`,
      );
    }
    if (short) continue;
    if (u.syncedFolder && !u.canCheck && u.waiting > 0) {
      lines.push(`TBV can't ask ${place}'s app whether books are uploaded, so the ${books(u.waiting)} copied there are kept on this device too.`);
    } else if (u.waiting > u.stuck) {
      lines.push(`${books(u.waiting - u.stuck)} copied to ${place} lately ${u.waiting - u.stuck === 1 ? "is" : "are"} waiting to be confirmed.`);
    }
    if (u.plainFolder) lines.push("No cloud app keeps this folder, so books are copied to the folder, not to a cloud.");
  }
  return lines.join(" ");
}

/**
 * The header circle. TBV has no account of its own, so this shows sync
 * state, and its menu holds sync, import and library setup actions. It can
 * frame a picture of the user's choosing; sync state then shows as a badge.
 */
export function SyncMenu({
  sync,
  profile,
  onImportBooks,
  onImportFolder,
  onOpenSyncSettings,
  onOpenActivity,
  onOpenProfile,
  onOpenPlan,
  onOpenPreferences,
}: {
  sync: SyncStatus | null;
  profile: Profile | null;
  onImportBooks: () => void;
  onImportFolder: () => void;
  onOpenSyncSettings: () => void;
  /** The Sync activity page; left out where there's none (the phone version). */
  onOpenActivity?: () => void;
  /** Attune › Profile: picture, name and device name. */
  onOpenProfile: () => void;
  /** Attune › Your plan; left out where nothing can be bought (the web version). */
  onOpenPlan?: () => void;
  /** Attune itself: the computer's shorter menu ends with it. */
  onOpenPreferences?: () => void;
}) {
  const state = sync?.state ?? "disabled";
  // Up to date as far as this device knows, but another has more.
  const behind = state === "idle" && sync?.behind?.length ? sync.behind : null;
  const off = state === "disabled";
  const icon = off ? "cloudOff" : state === "syncing" ? "sync" : "cloud";
  const avatar = profile?.avatarPath ? api.coverUrl(profile.avatarPath) : "";
  const { settings, togglePrivacy } = useAppSettings();
  const hidden = settings.privacy.on;
  const keys = useShortcuts();
  const narrow = useNarrow();
  // While a sync runs, how far it has got (embre, 28 November), from the run's own counts.
  const [activity, setActivity] = useState<SyncActivity | null>(null);
  useEffect(() => api.onSyncActivity(setActivity), []);
  const progress = state === "syncing" && activity ? runProgress(activity) : null;
  const detail = progress
    ? progress.fraction === null ? progress.text : `${progress.text} (${percentOf(progress.fraction)})`
    : state === "syncing"
      ? "Starting…"
      : off
    ? "No cloud service connected yet."
    : state === "attention"
      ? "Some changes need your choice."
      : behind
      ? behindText(behind)
      : state === "idle" && sync?.unchecked
      ? "Couldn't check sync."
      : uploadsText(sync?.uploads, true, sync?.uploadPauses)
      ? uploadsText(sync?.uploads, true, sync?.uploadPauses)
      : sync?.lastSuccessAt
      ? `Last synced ${relativeTime(sync.lastSuccessAt)}`
      : "Not synced yet";
  const coverItem: MenuEntry = {
    label: hidden ? "Show covers" : "Hide covers",
    icon: hidden ? "focus" : "eyeOff",
    hint: keyHint(keys, PRIVACY_SHORTCUT),
    onSelect: togglePrivacy,
  };
  // The computer's menu, four rows (embre, 21 November): you and sync as one, Import, covers, Attune.
  const desk = !narrow && onOpenPreferences !== undefined;
  const deskItems: MenuEntry[] = [
    {
      label: profile?.name ?? "Your visage",
      // "Syncing…" already ends the sentence, so no full stop after it.
      // Behind another device: the one line says it all (embre, 24 December).
      description: behind ? detail : `${SUMMARY[state]}${state === "syncing" ? "" : "."} ${detail}`,
      progress: progress?.fraction ?? undefined,
      icon: icon,
      onSelect: onOpenSyncSettings,
      closeAction: off
        ? undefined
        : { label: state === "syncing" ? "Syncing…" : "Sync now", icon: "sync", disabled: state === "syncing", run: () => void api.syncNow() },
    },
    "divider",
    {
      label: "Import",
      icon: "importFile",
      submenu: [
        { label: "Books…", icon: "importFile", hint: keyHint(keys, "Ctrl+O"), onSelect: onImportBooks },
        { label: "A folder…", icon: "folder", onSelect: onImportFolder },
      ],
    },
    coverItem,
    { label: "Attunement", icon: "settings", onSelect: () => onOpenPreferences?.() },
  ];
  return (
    <Menu
      label={`Sync and import: ${SUMMARY[state]}`}
      className={`sync-circle sync-${state}${avatar ? " has-avatar" : ""}`}
      trigger={
        <>
          {avatar ? (
            <span className="sync-avatar">
              <img src={avatar} alt="" draggable={false} />
              <span className="sync-badge">
                <Icon name={icon} size={11} />
              </span>
            </span>
          ) : (
            <Icon name={icon} size={18} />
          )}
          {state === "syncing" && (
            // The ring round the circle fills as the sync goes (embre, 28 November);
            // a short arc turns while there's nothing to count yet.
            // With a picture, the ring runs under the small sync circle: from its lower edge, round
            // the picture, to its upper edge, never beneath it (embre, 30 November).
            <span className={`sync-ring${progress?.fraction == null ? " is-waiting" : ""}`} aria-hidden>
              <svg viewBox="0 0 36 36">
                <circle cx="18" cy="18" r="17" pathLength={100} strokeDasharray={progress?.fraction == null ? "22 78" : `${Math.max(2, progress.fraction * (avatar ? RING_SPAN : 100))} 100`} />
              </svg>
            </span>
          )}
          <span className="sync-chevron" aria-hidden>
            ▾
          </span>
        </>
      }
      items={desk ? deskItems : [
        // Who and where, opening the Profile card.
        {
          label: profile?.name ?? "Your visage",
          icon: "edit",
          hint: profile?.deviceName ? `On ${profile.deviceName}` : "Picture and names",
          onSelect: onOpenProfile,
        },
        ...(onOpenPlan ? [{ label: "Your plan…", icon: "tag" as const, onSelect: onOpenPlan }] : []),
        "divider",
        {
          heading: (
            <>
              <strong>{behind ? "Catching up" : SUMMARY[state]}</strong>
              <span>{detail}</span>
              {progress?.fraction != null && <ProgressBar value={progress.fraction} label={detail} />}
            </>
          ),
        },
        ...(off
          ? [{ label: "Connect a cloud service", icon: "cloud" as const, hint: "Or join a library", onSelect: onOpenSyncSettings }]
          : [
              { label: state === "syncing" ? "Syncing…" : "Sync now", icon: "sync" as const, disabled: state === "syncing", onSelect: () => void api.syncNow() },
              ...(onOpenActivity ? [{ label: "Sync activity", icon: "list" as const, onSelect: onOpenActivity }] : []),
            ]),
        "divider",
        { label: "Import books…", icon: "importFile", hint: keyHint(keys, "Ctrl+O"), onSelect: onImportBooks },
        { label: "Import a folder…", icon: "folder", onSelect: onImportFolder },
        "divider",
        coverItem,
      ]}
    />
  );
}
