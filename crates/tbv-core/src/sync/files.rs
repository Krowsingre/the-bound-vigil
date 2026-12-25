//! Sync through plain files: a folder that a cloud app keeps in step (iCloud
//! Drive, Dropbox, Google Drive, OneDrive, MEGA and the like), or a WebDAV
//! server. There is no server to number changes, so each device writes only
//! its own numbered change files, and never edits or deletes another
//! device's. Two devices can't write the same file at once, which is what
//! keeps a synced folder from making "conflicted copies".
//!
//! ```text
//! The Bound Vigil/
//!   library.json              marks the folder as a TBV library, with its wake-up name
//!   changes/<device>/0000000001.json   a batch of records, never changed
//!   devices/<device>.json     how many batches the device has written, how far it has
//!                             read the others, its packed snapshot, and its book count
//!   snapshots/<device>/0000008974.json   the latest of everything in that device's
//!                             batches up to that one (sync step 5)
//!   books/<hash>.epub         book files (when Sync book files is on)
//!   covers/<hash>.jpg         covers, and collection pictures under pictures/
//! ```

use super::verify::Fingerprint;
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::{Page, Record, Remote};
use crate::error::{Error, Result};

/// The folder TBV makes inside the one the person chooses.
pub const LIBRARY_FOLDER: &str = "The Bound Vigil";
const MARKER: &str = "library.json";
const CHANGES: &str = "changes/";
const DEVICES: &str = "devices/";
/// Each device's packed change files: `snapshots/<device>/<last batch>.json`.
const SNAPSHOTS: &str = "snapshots/";
/// A device packs its own change files once this many aren't packed yet.
const PACK_AFTER: usize = 1000;
/// A packed snapshot stays this long, checked, before its change files go.
const PRUNE_AFTER_DAYS: i64 = 7;
/// At most this many change files are deleted in one sync.
const PRUNE_PER_SYNC: usize = 500;
/// Reading a snapshot rather than this many waiting change files or more.
const SNAPSHOT_RATHER: u64 = 100;
/// Each device's note of book files it couldn't find: `missing/<device>.json`.
const MISSING: &str = "missing/";
/// How long a device's note of a missing file counts.
const MISSING_DAYS: i64 = 14;

/// Brings down a file the cloud app hasn't kept here yet, waiting until it
/// arrives (true once it has). On iPhone, iCloud leaves a small
/// `.<name>.icloud` stand-in in a file's place until it's asked for.
static FETCH: std::sync::OnceLock<fn(&Path) -> bool> = std::sync::OnceLock::new();

/// How to bring down a file that only has a stand-in (the iPhone app's).
pub fn set_fetcher(fetch: fn(&Path) -> bool) {
    let _ = FETCH.set(fetch);
}

/// Asks the cloud app for the latest of a folder or file (the iPhone app's),
/// since iCloud on a phone doesn't always notice new files by itself.
static REFRESH: std::sync::OnceLock<fn(&Path)> = std::sync::OnceLock::new();

/// How to ask the cloud app for the latest of a folder or file.
pub fn set_refresher(refresh: fn(&Path)) {
    let _ = REFRESH.set(refresh);
}

/// What a synced folder's cloud app says of a file TBV copied there.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UploadState {
    /// The cloud has it.
    Uploaded,
    /// Still to go up (or going up now).
    Waiting,
    /// No cloud app keeps this folder: the copy is only on this computer's disk.
    NotCloud,
    /// The answer couldn't be had: treated as not uploaded.
    Unknown,
}

/// Asks the cloud app about files in a synced folder, one answer for each,
/// in order (the Windows and iPhone apps' own). None where there's no way
/// to ask, as on a Mac for now.
static UPLOAD_CHECK: std::sync::OnceLock<UploadChecker> = std::sync::OnceLock::new();

/// Answers for files in a synced folder, one each, in order.
pub type UploadChecker = fn(&[PathBuf]) -> Vec<UploadState>;

/// How to ask a synced folder's cloud app whether files are uploaded.
pub fn set_upload_checker(check: UploadChecker) {
    let _ = UPLOAD_CHECK.set(check);
}

/// Everything the cloud app says about each file, in order, for the note a
/// device leaves in the sync folder. None where there's no way to ask.
pub type UploadDetailer = fn(&[PathBuf]) -> Option<serde_json::Value>;
static UPLOAD_DETAIL: std::sync::OnceLock<UploadDetailer> = std::sync::OnceLock::new();

/// How to ask the cloud app for everything it says about files.
pub fn set_upload_detailer(detail: UploadDetailer) {
    let _ = UPLOAD_DETAIL.set(detail);
}

/// Everything the cloud app says about each file, where this device can ask.
pub(crate) fn upload_details(paths: &[PathBuf]) -> Option<serde_json::Value> {
    UPLOAD_DETAIL.get().and_then(|detail| detail(paths))
}

/// What the cloud app's last answers came down to, for the Sync log (set
/// by the checker, taken once).
static UPLOAD_NOTE: std::sync::Mutex<String> = std::sync::Mutex::new(String::new());

/// Notes why the last check answered as it did.
pub fn note_upload_check(note: String) {
    if let Ok(mut n) = UPLOAD_NOTE.lock() {
        *n = note;
    }
}

/// The last check's note, once.
pub(crate) fn take_upload_note() -> String {
    UPLOAD_NOTE.lock().map(|mut n| std::mem::take(&mut *n)).unwrap_or_default()
}

/// Whether files in a synced folder are uploaded, or None where this device
/// can't ask. A file iCloud has taken off the device (only its stand-in is
/// left) is uploaded, since iCloud only does that once the cloud has it. A
/// file that isn't there at all is Unknown.
pub fn upload_states(paths: &[PathBuf]) -> Option<Vec<UploadState>> {
    let check = UPLOAD_CHECK.get()?;
    let mut out = vec![UploadState::Unknown; paths.len()];
    let mut ask = Vec::new();
    let mut at = Vec::new();
    for (i, path) in paths.iter().enumerate() {
        if path.exists() {
            ask.push(path.clone());
            at.push(i);
        } else if stand_in(path).is_some_and(|s| s.exists()) {
            out[i] = UploadState::Uploaded;
        }
    }
    if !ask.is_empty() {
        let answers = check(&ask);
        for (i, answer) in at.into_iter().zip(answers) {
            out[i] = answer;
        }
    }
    Some(out)
}

/// Waits for iCloud's answer, but no longer than until Stop is pressed.
fn refresh(path: &Path) {
    if let Some(&refresh) = REFRESH.get() {
        let path = path.to_path_buf();
        crate::stop::unless_stopped(move || refresh(&path));
    }
}

/// Whether a path is sync bookkeeping that must be read fresh: the change
/// folders and the devices' notes.
fn kept_fresh(path: &str) -> bool {
    path.starts_with(CHANGES) || path.starts_with(DEVICES) || path.starts_with(MISSING) || path.starts_with(SNAPSHOTS)
}

/// iCloud's stand-in for a file it hasn't brought down.
/// Whether Windows says the cloud app keeps this file online only (a
/// placeholder whose bytes come down when it's read).
fn online_only(path: &Path) -> bool {
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        const OFFLINE: u32 = 0x1000;
        const RECALL_ON_OPEN: u32 = 0x40000;
        const RECALL_ON_DATA_ACCESS: u32 = 0x400000;
        fs::metadata(path).is_ok_and(|m| m.file_attributes() & (OFFLINE | RECALL_ON_OPEN | RECALL_ON_DATA_ACCESS) != 0)
    }
    #[cfg(not(windows))]
    {
        let _ = path;
        false
    }
}

fn stand_in(path: &Path) -> Option<PathBuf> {
    let name = path.file_name()?.to_string_lossy();
    Some(path.with_file_name(format!(".{name}.icloud")))
}

/// The file's name if `name` is iCloud's stand-in for it.
fn stood_in_for(name: &str) -> Option<&str> {
    name.strip_prefix('.')?.strip_suffix(".icloud").filter(|n| !n.is_empty())
}

/// Makes sure the file is really here, bringing it down if only its
/// stand-in is.
fn bring_down(path: &Path) {
    if path.exists() {
        return;
    }
    if let (Some(fetch), Some(stand_in)) = (FETCH.get(), stand_in(path)) {
        if stand_in.exists() {
            // iCloud can take minutes; Stop ends the wait (the phone may
            // still finish bringing the file down by itself).
            let (fetch, path) = (*fetch, path.to_path_buf());
            crate::stop::unless_stopped(move || fetch(&path));
        }
    }
}

/// When to ask the cloud about a folder again: listing a big one is slow.
const FOLDER_ASKED_AGAIN: std::time::Duration = std::time::Duration::from_secs(10 * 60);
static FOLDERS_ASKED: std::sync::Mutex<BTreeMap<PathBuf, std::time::Instant>> = std::sync::Mutex::new(BTreeMap::new());

/// As `bring_down`, for a file TBV knows should be there. iCloud on a phone
/// may not have heard of it yet (no file and no stand-in), so it's asked
/// about the file, then its folder, before the file counts as missing.
fn bring_down_expected(path: &Path) {
    bring_down(path);
    if path.exists() || REFRESH.get().is_none() {
        return;
    }
    let here = |p: &Path| p.exists() || stand_in(p).is_some_and(|s| s.exists());
    refresh(path);
    if crate::stop::stopped() {
        return;
    }
    if !here(path) {
        if let Some(folder) = path.parent() {
            let due = FOLDERS_ASKED.lock().map(|mut asked| {
                let due = asked.get(folder).is_none_or(|at| at.elapsed() >= FOLDER_ASKED_AGAIN);
                if due {
                    asked.insert(folder.to_path_buf(), std::time::Instant::now());
                }
                due
            });
            if due.unwrap_or(true) {
                refresh(folder);
            }
        }
    }
    if crate::stop::stopped() {
        return;
    }
    bring_down(path);
}

/// Brings down every file in a folder (and those inside it) that iCloud has
/// only a stand-in for. Does nothing where there are no stand-ins.
pub fn bring_down_folder(dir: &Path) {
    if FETCH.get().is_none() {
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else { return };
    for entry in entries.flatten() {
        let path = entry.path();
        let name = entry.file_name().to_string_lossy().into_owned();
        if path.is_dir() {
            bring_down_folder(&path);
        } else if let Some(real) = stood_in_for(&name) {
            bring_down(&dir.join(real));
        }
    }
}

/// A place files can be kept: paths are relative and use `/`.
pub trait Store {
    /// The file's bytes, or `None` if there's no such file.
    fn read(&mut self, path: &str) -> Result<Option<Vec<u8>>>;
    /// Writes a whole file, replacing any there.
    fn write(&mut self, path: &str, bytes: &[u8]) -> Result<()>;
    /// Copies a file from this computer in.
    fn put_file(&mut self, path: &str, file: &Path) -> Result<()>;
    /// Copies a file out to this computer. False if there's no such file.
    fn get_file(&mut self, path: &str, to: &Path) -> Result<bool>;
    /// Names in a folder (files and folders), like `covers/`. Empty if the
    /// folder doesn't exist yet.
    fn list(&mut self, folder: &str) -> Result<Vec<String>>;
    /// As `list`, with sizes where the store knows them.
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        Ok(self.list(folder)?.into_iter().map(|name| (name, None)).collect())
    }
    /// Erases a file. Fine if there's no such file.
    fn remove(&mut self, path: &str) -> Result<()>;
    /// Renames a file where that's cheap (a folder on this computer). False
    /// where this store can't, so the file keeps its name.
    /// Whether the cloud app keeps this file online only for now (`None`: can't tell).
    fn cloud_only(&mut self, _path: &str) -> Option<bool> {
        None
    }
    /// Whether only iCloud's stand-in for the file is here (an iPhone or
    /// Mac that let it go), which deleting the file's own name leaves.
    fn only_stand_in(&mut self, _path: &str) -> bool {
        false
    }
    fn rename(&mut self, _from: &str, _to: &str) -> Result<bool> {
        Ok(false)
    }
    /// Part of a file and its whole size, for streaming. None if there's no such file.
    fn read_range(&mut self, _path: &str, _start: u64, _end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        Err(Error::Unsuitable("This place can't play a file without downloading it.".into()))
    }
    /// The service's own fingerprint of a file (see `Remote::fingerprint`).
    fn fingerprint(&mut self, _path: &str) -> Result<Option<Fingerprint>> {
        Ok(None)
    }
    /// Whether another device has written here since the last time this was
    /// asked, found out cheaply from the service. The first ask only notes
    /// how things stand. None when this place can't tell: a folder on this
    /// computer, which is watched on disk instead.
    fn news(&mut self, _mine: &str) -> Result<Option<bool>> {
        Ok(None)
    }
}

/// For `Store::news` by looking: what each of another device's folders and
/// notes looks like now (its size, date or tag), against how it looked
/// last time. Something new or changed is news; something gone isn't.
pub(crate) fn stamps_changed(seen: &mut Option<BTreeMap<String, String>>, now: BTreeMap<String, String>) -> bool {
    match seen.replace(now) {
        None => false,
        Some(was) => seen.as_ref().is_some_and(|now| now.iter().any(|(k, v)| was.get(k) != Some(v))),
    }
}

/// Whether a device folder under `changes/` (or a note under `devices/`)
/// named `name` is another device's, so its stamp is worth watching.
pub(crate) fn watched(folder: &str, name: &str, mine: &str) -> bool {
    match folder {
        "changes" => is_news_from_elsewhere(Path::new(&format!("changes/{name}/0.json")), mine),
        "devices" => is_news_from_elsewhere(Path::new(&format!("devices/{name}")), mine),
        _ => false,
    }
}

impl<T: Store + ?Sized> Store for Box<T> {
    fn read(&mut self, path: &str) -> Result<Option<Vec<u8>>> {
        (**self).read(path)
    }
    fn write(&mut self, path: &str, bytes: &[u8]) -> Result<()> {
        (**self).write(path, bytes)
    }
    fn put_file(&mut self, path: &str, file: &Path) -> Result<()> {
        (**self).put_file(path, file)
    }
    fn get_file(&mut self, path: &str, to: &Path) -> Result<bool> {
        (**self).get_file(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        (**self).list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        (**self).list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        (**self).remove(path)
    }
    fn rename(&mut self, from: &str, to: &str) -> Result<bool> {
        (**self).rename(from, to)
    }
    fn cloud_only(&mut self, path: &str) -> Option<bool> {
        (**self).cloud_only(path)
    }
    fn only_stand_in(&mut self, path: &str) -> bool {
        (**self).only_stand_in(path)
    }
    fn read_range(&mut self, path: &str, start: u64, end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        (**self).read_range(path, start, end)
    }
    fn fingerprint(&mut self, path: &str) -> Result<Option<Fingerprint>> {
        (**self).fingerprint(path)
    }
    fn news(&mut self, mine: &str) -> Result<Option<bool>> {
        (**self).news(mine)
    }
}

#[derive(Serialize, Deserialize)]
struct Marker {
    tbv: u32,
    /// The library's wake-up name for the push server (see `Remote::wake_key`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    wake: Option<String>,
}

/// A fresh wake-up name: 32 random letters and digits.
fn new_wake_key() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

#[derive(Serialize, Deserialize)]
struct Batch {
    records: Vec<Record>,
}

/// What a device tells the others: how far its changes go, and how many
/// books it has, so another device can tell when it's behind.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct DeviceNote {
    written: u64,
    books: u64,
    #[serde(default)]
    label: String,
    at: String,
    /// TBV's version on that device (empty before 0.107).
    #[serde(default)]
    version: String,
    /// How far the device has read each other device's batches (0.251.15 on).
    #[serde(default)]
    read: BTreeMap<String, u64>,
    /// The last of its own batches packed into a snapshot it has checked.
    #[serde(default)]
    packed: u64,
    /// When that snapshot was checked.
    #[serde(default)]
    packed_at: String,
    /// Other devices' batches this one found there but couldn't read (empty
    /// or broken), by device: a request to write them again (0.251.44 on).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    unreadable: BTreeMap<String, Vec<u64>>,
    /// Of those asked of this device, the ones it has written again, by the
    /// device that asked, so each is written again only once.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    rewrote: BTreeMap<String, Vec<u64>>,
    /// The device whose note this is (0.251.45 on), so a copy under another
    /// device's name is never taken for that device's note.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    device: String,
    /// Of the files other devices asked for, the ones whose copy here is
    /// broken too, by the device that asked: that device then sends a
    /// state list instead (Phase 0B, 0.251.50 on).
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    cannot_rewrite: BTreeMap<String, Vec<u64>>,
    /// State lists answered, by the device that sent each: its number, and
    /// the last of this device's change files that answer needs.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    answered: BTreeMap<String, (u64, u64)>,
}

/// A device's batches up to `through`, packed: the latest record of each
/// thing they changed (a deletion stays a deletion).
#[derive(Serialize, Deserialize)]
struct Snapshot {
    through: u64,
    records: Vec<Record>,
}

fn snapshot_path(device: &str, through: u64) -> String {
    format!("{SNAPSHOTS}{device}/{}", batch_name(through))
}

/// The cursor's note of how many records of a device's snapshot were taken
/// so far, while it's read a page at a time.
fn partial_key(device: &str, through: u64) -> String {
    format!("{device}@{through}")
}

/// How long a batch that's there but can't be read (empty, or not whole)
/// holds up the batches after it before it's passed over. One reached
/// embre's computer empty, and every change from the phone after it waited
/// behind it for a day (24 December).
const UNREADABLE_WAIT_SECS: u64 = 15 * 60;
/// A passed-over batch is never forgotten (audit, 24 December: a time
/// limit let a missing change go for good). It's looked at again every sync
/// for its first day, then hourly for a week, then daily, reading only that
/// one file each time.
fn skipped_check_due(skipped_at: u64, checked_at: Option<u64>, now: u64) -> bool {
    const HOUR: u64 = 60 * 60;
    const DAY: u64 = 24 * HOUR;
    let age = now.saturating_sub(skipped_at);
    let every = if age < DAY {
        0
    } else if age < 7 * DAY {
        HOUR
    } else {
        DAY
    };
    checked_at.is_none_or(|at| now.saturating_sub(at) >= every)
}

/// Cursor keys (never shown to other devices: they hold `@`): when a batch
/// was first found unreadable, and when one was passed over.
fn unreadable_key(device: &str, n: u64) -> String {
    format!("{device}@unreadable{n}")
}
fn skipped_key(device: &str, n: u64) -> String {
    format!("{device}@skipped{n}")
}
fn skipped_of(key: &str) -> Option<(&str, u64)> {
    let (device, n) = key.split_once("@skipped")?;
    Some((device, n.parse().ok()?))
}
/// When a passed-over batch was last looked at again.
fn checked_key(device: &str, n: u64) -> String {
    format!("{device}@checked{n}")
}

/// A passed-over or unreadable batch named in a cursor: device, number,
/// and the time stored with it (when it was passed over, or first found).
pub(crate) fn cursor_gaps(cursor: &str) -> Vec<(String, u64, u64, &'static str)> {
    let read: BTreeMap<String, u64> = serde_json::from_str(cursor).unwrap_or_default();
    let mut gaps = Vec::new();
    for (key, &at) in &read {
        for (marker, failure) in [("@skipped", "passed over"), ("@unreadable", "unreadable")] {
            if let Some((device, n)) = key
                .split_once(marker)
                .and_then(|(d, n)| Some((d, n.parse::<u64>().ok()?)))
            {
                gaps.push((device.to_string(), n, at, failure));
            }
        }
    }
    gaps
}

/// `cursor` with each of `gaps` (device, number, when passed over) put back
/// as passed over where the cursor no longer names it at all: a sync that
/// started over, or a category turned on, empties the cursor, and the gap
/// must still be looked at (audit, 24 December).
pub(crate) fn cursor_with_gaps(cursor: &str, gaps: &[(String, u64, u64)]) -> String {
    if gaps.is_empty() {
        return cursor.to_string();
    }
    let mut read: BTreeMap<String, u64> = if cursor.is_empty() {
        BTreeMap::new()
    } else {
        serde_json::from_str(cursor).unwrap_or_default()
    };
    for (device, n, at) in gaps {
        if !read.contains_key(&skipped_key(device, *n))
            && !read.contains_key(&unreadable_key(device, *n))
        {
            read.insert(skipped_key(device, *n), *at);
        }
    }
    serde_json::to_string(&read).unwrap_or_else(|_| cursor.to_string())
}

pub(crate) fn unix_now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// Whether TBV `version` reads snapshots (0.251.15 on).
fn reads_snapshots(version: &str) -> bool {
    let mut parts = version.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    let v = (parts.next().unwrap_or(0), parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    v >= (0, 251, 15)
}

/// The latest record of each thing in `records`, in order: a later one
/// wins over an earlier one with the same time, as reading them in turn would.
fn latest_of(into: &mut BTreeMap<(String, String), Record>, records: Vec<Record>) {
    for record in records {
        let key = (record.kind.clone(), record.key.clone());
        if into.get(&key).is_none_or(|had| record.changed_at >= had.changed_at) {
            into.insert(key, record);
        }
    }
}

/// A device seen within this many days still has a say before this device's
/// change files are tidied away, so one that only receives, or was away a
/// while, isn't left without them (audit, 24 December; was 30).
const KNOWN_DEVICE_DAYS: i64 = 90;

/// A device that hasn't synced for this many days doesn't hold up renaming
/// book files to their short names.
const OLD_DEVICE_DAYS: i64 = 30;

/// Whether TBV `version` names book files by the start of their hash (0.107 on).
fn reads_short_names(version: &str) -> bool {
    let mut parts = version.split('.').map(|p| p.parse::<u64>().unwrap_or(0));
    let (major, minor) = (parts.next().unwrap_or(0), parts.next().unwrap_or(0));
    major >= 1 || minor >= 107
}

/// Change file names: numbers padded so they sort as text too.
fn batch_name(n: u64) -> String {
    format!("{n:010}.json")
}

/// The name a change file is written again under when a device asks for
/// it (Phase 0B): a new name, which every cloud app takes as a new file,
/// where iCloud for Windows turns a replaced one into a numbered copy.
/// Readers take it as the change file itself; `batch_number` doesn't.
fn rewrite_name(n: u64) -> String {
    format!("{n:010}.r1.json")
}

/// Where a device's state list for another device goes (Phase 0B).
const STATE: &str = "state/";

fn state_list_path(reader: &str, writer: &str, g: u64) -> String {
    format!("{STATE}{reader}/{writer}.{g}.json.gz")
}

fn batch_number(name: &str) -> Option<u64> {
    name.strip_suffix(".json")?.parse().ok()
}

/// Whether a name in changes/ or devices/ is a device TBV made (its ids are
/// letters, digits and dashes). A cloud app's copy of a file it thinks
/// clashed ("<id> (1).json", "<id> 2.json") isn't one, and that copy would
/// never catch up.
fn is_device(name: &str) -> bool {
    !name.is_empty() && !name.starts_with('.') && name.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
}

/// The sorts of name a device's note can be under.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum NoteName {
    /// `devices/<id>.json`, the name older TBVs read and write.
    Plain,
    /// A cloud app's copy: `<id> 747.json`, `<id>(1).json`, `<id> (2).json`.
    Copy(u64),
    /// A copy TBV writes under a fresh name each time the note changes
    /// (0.251.45 on): `<id>.n42.json`. A new name is a new file, which iCloud
    /// for Windows uploads, where it turns a replaced one into a numbered copy.
    Fresh(u64),
}

/// The device a name in devices/ is a note of, and which sort of name it
/// is. Kept apart from `is_device`, so a copy never counts as a device.
fn note_owner(name: &str) -> Option<(&str, NoteName)> {
    let stem = name.strip_suffix(".json")?;
    if is_device(stem) {
        return Some((stem, NoteName::Plain));
    }
    if let Some((id, g)) = stem.rsplit_once(".n") {
        if is_device(id) {
            return g.parse().ok().map(|g| (id, NoteName::Fresh(g)));
        }
    }
    let (id, n) = match stem.strip_suffix(')') {
        Some(rest) => {
            let (id, n) = rest.rsplit_once('(')?;
            (id.trim_end(), n)
        }
        None => stem.rsplit_once(' ')?,
    };
    let n = n.parse().ok()?;
    is_device(id).then_some((id, NoteName::Copy(n)))
}

/// How many of each sort of name, newest first, are looked at per device.
const NOTE_CANDIDATES: usize = 3;
/// How many old copies of this device's note go in one sync, so a cloud app
/// isn't handed hundreds of deletions at once.
const NOTE_COPIES_PER_SYNC: usize = 100;
/// How long a note file read before is trusted without reading it again.
const NOTE_RECHECK_SECS: u64 = 24 * 60 * 60;

/// What's kept between syncs of the devices' notes (saved in the library,
/// `Remote::note_cache`): each note file read, by name, while it's still
/// looked at, and each device's last good note. Only files that read whole
/// are kept, never one that couldn't be read or wasn't brought down.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NoteCache {
    #[serde(default)]
    files: BTreeMap<String, CachedNoteFile>,
    #[serde(default)]
    last_good: BTreeMap<String, DeviceNote>,
    /// The diagnostics last written (without its time), to write only changes.
    #[serde(default)]
    diagnostics: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct CachedNoteFile {
    size: Option<u64>,
    read_at: u64,
    note: DeviceNote,
}

/// A device's note as worked out this sync.
#[derive(Debug, Clone, Default)]
struct ResolvedNote {
    note: Option<DeviceNote>,
    /// Not sure this is the device's latest: a newer-looking name couldn't
    /// be read, or what was read shows less than its last good note.
    uncertain: bool,
    /// The newest-looking name, or every name, couldn't be read this sync:
    /// how far the device has got can't be told ("Couldn't check sync").
    unread: bool,
    /// The file the note came from, and every name looked at.
    chosen: Option<String>,
    looked_at: Vec<String>,
    /// How many names in all the device's note is under.
    names: usize,
    /// The highest fresh-name number seen, so the next one is one more.
    fresh: u64,
}

/// A name in devices/: its sort, the name, its size.
type Listed<'a> = (NoteName, &'a str, Option<u64>);

/// Works out each device's note from a listing of devices/ (see `FileRemote::resolve_notes`).
fn resolve_listed<S: Store + ?Sized>(
    store: &mut S,
    cache: &mut NoteCache,
    listed: &[(String, Option<u64>)],
    now: u64,
    reads: &mut u32,
) -> BTreeMap<String, ResolvedNote> {
    let mut by_device: BTreeMap<String, Vec<Listed<'_>>> = BTreeMap::new();
    for (name, size) in listed {
        if let Some((device, sort)) = note_owner(name) {
            by_device
                .entry(device.to_string())
                .or_default()
                .push((sort, name.as_str(), *size));
        }
    }
    let mut out = BTreeMap::new();
    let mut still_looked_at = Vec::new();
    for (device, mut names) in by_device {
        let mut resolved = ResolvedNote {
            names: names.len(),
            ..Default::default()
        };
        resolved.fresh = names
            .iter()
            .filter_map(|(s, _, _)| {
                if let NoteName::Fresh(g) = s {
                    Some(*g)
                } else {
                    None
                }
            })
            .max()
            .unwrap_or(0);
        names.sort_by_key(|n| std::cmp::Reverse(n.0));
        let plain = names
            .iter()
            .filter(|(s, _, _)| *s == NoteName::Plain)
            .take(1);
        let copies = names
            .iter()
            .filter(|(s, _, _)| matches!(s, NoteName::Copy(_)))
            .take(NOTE_CANDIDATES);
        let fresh = names
            .iter()
            .filter(|(s, _, _)| matches!(s, NoteName::Fresh(_)))
            .take(NOTE_CANDIDATES);
        let candidates: Vec<(NoteName, &str, Option<u64>)> =
            fresh.chain(copies).chain(plain).copied().collect();
        let mut best: Option<(String, NoteName, String, DeviceNote)> = None;
        // The newest-looking name of each sort that couldn't be read.
        let mut missed_newest = false;
        let mut foreign = 0;
        let mut seen_sorts: Vec<std::mem::Discriminant<NoteName>> = Vec::new();
        for (sort, name, size) in candidates {
            let first_of_sort = !seen_sorts.contains(&std::mem::discriminant(&sort));
            seen_sorts.push(std::mem::discriminant(&sort));
            resolved.looked_at.push(name.to_string());
            still_looked_at.push(name.to_string());
            // A device rewrites its own name in place, often at the same size,
            // so that one is always read; copies and fresh names never change.
            let kept = cache.files.get(name).filter(|f| {
                sort != NoteName::Plain
                    && size.is_some()
                    && f.size == size
                    && now.saturating_sub(f.read_at) < NOTE_RECHECK_SECS
            });
            let note = match kept {
                Some(f) => Some(f.note.clone()),
                None => {
                    *reads += 1;
                    // A note that can't be brought down now is only uncertain, never a failed sync.
                    let note = store
                        .read(&format!("{DEVICES}{name}"))
                        .ok()
                        .flatten()
                        .and_then(|b| serde_json::from_slice::<DeviceNote>(&b).ok());
                    match &note {
                        Some(n) if sort != NoteName::Plain => {
                            cache.files.insert(
                                name.to_string(),
                                CachedNoteFile {
                                    size,
                                    read_at: now,
                                    note: n.clone(),
                                },
                            );
                        }
                        _ => {
                            cache.files.remove(name);
                        }
                    }
                    note
                }
            };
            // Another device's note under this one's name isn't this one's,
            // nor a failed read: it's passed by.
            if note.as_ref().is_some_and(|n| (!n.device.is_empty() && n.device != device) || n.read.contains_key(&device)) {
                foreign += 1;
                continue;
            }
            let Some(note) = note else {
                missed_newest |= first_of_sort && sort != NoteName::Plain;
                continue;
            };
            if best
                .as_ref()
                .is_none_or(|(at, s, _, _)| (&note.at, sort) > (at, *s))
            {
                best = Some((note.at.clone(), sort, name.to_string(), note));
            }
        }
        let last = cache.last_good.get(&device).cloned();
        // Only other devices' notes under this name: no device of its own.
        if best.is_none() && last.is_none() && foreign == resolved.looked_at.len() {
            continue;
        }
        match (best, last) {
            (Some((_, _, name, note)), Some(last))
                if note.at < last.at || note.written < last.written =>
            {
                resolved.uncertain = true;
                resolved.chosen = Some(name);
                resolved.note = Some(last);
            }
            (Some((_, _, name, note)), _) => {
                resolved.uncertain = missed_newest;
                resolved.unread = missed_newest;
                resolved.chosen = Some(name);
                cache.last_good.insert(device.clone(), note.clone());
                resolved.note = Some(note);
            }
            (None, last) => {
                resolved.uncertain = true;
                resolved.unread = true;
                resolved.note = last;
            }
        }
        out.insert(device, resolved);
    }
    cache.files.retain(|name, _| still_looked_at.contains(name));
    out
}

/// Whether a file that changed in a synced library folder is news from
/// another device: a change batch or device note of a device other than
/// `mine`. TBV's own writes, half-written files and cloud apps' clash
/// copies aren't, so watching the folder never sets off sync by itself.
pub fn is_news_from_elsewhere(path: &Path, mine: &str) -> bool {
    let parts: Vec<String> = path.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
    let Some(at) = parts.iter().rposition(|p| p == "changes" || p == "devices" || p == "snapshots") else { return false };
    let rest = &parts[at + 1..];
    let (device, file) = match (parts[at].as_str(), rest) {
        // A snapshot can arrive after the note that points at it.
        ("changes" | "snapshots", [device, file]) => (device.as_str(), file.as_str()),
        // Its own name, or a fresh one TBV wrote (`NoteName::Fresh`); a cloud app's copy isn't news.
        ("devices", [file]) => (
            match note_owner(file) {
                Some((device, NoteName::Plain | NoteName::Fresh(_))) => device,
                _ => "",
            },
            file.as_str(),
        ),
        _ => return false,
    };
    is_device(device) && device != mine && file.ends_with(".json") && !file.starts_with('.')
}

/// The `Remote` the sync engine talks to, over any `Store`.
pub struct FileRemote<S: Store> {
    store: S,
    device: String,
    /// The number the next batch from this device gets, once known.
    next: Option<u64>,
    /// The library's wake-up name, once read.
    wake: Option<String>,
    /// How far this device has read the others, as of its last pull.
    read: Option<BTreeMap<String, u64>>,
    /// This device's checked snapshot and when it was checked, once known.
    packed: Option<(u64, String)>,
    /// The snapshot being read page by page: device, through, its records.
    reading: Option<(String, u64, Vec<Record>)>,
    /// Batches of other devices found but not readable, as of the last pull.
    unreadable: BTreeMap<String, Vec<u64>>,
    /// Lines for the sync log since last asked (`Remote::sync_notes`).
    said: Vec<String>,
    /// Devices' notes as last worked out this sync, and what was kept of
    /// them between syncs (`Remote::note_cache`).
    resolved: Option<BTreeMap<String, ResolvedNote>>,
    cache: NoteCache,
    /// Batches of other devices this one is missing (open gaps), and those
    /// of them read whole this sync.
    watched: Vec<(String, u64)>,
    /// devices/ as last listed (`resolve_notes`), for tidying this device's old note copies.
    listed_notes: Vec<(String, Option<u64>)>,
    recovered: Vec<(String, u64)>,
    /// Batches other devices asked this one to write again, as found here.
    asked: Vec<(String, u64)>,
    /// Asked-for files whose copy here is broken too, by the device asking.
    cannot: BTreeMap<String, Vec<u64>>,
    /// State lists answered this sync: device that sent it, its number.
    answering: Vec<(String, u64)>,
    /// What this sync cost, for the log.
    counts: Counts,
}

/// What a sync's note and gap work cost, for the sync log (audit, 24 December).
#[derive(Debug, Default, Clone, Copy)]
struct Counts {
    note_reads: u32,
    gap_checks: u32,
    note_writes: u32,
}

impl<S: Store> FileRemote<S> {
    pub fn new(store: S, device: String) -> Self {
        Self {
            store,
            device,
            next: None,
            wake: None,
            read: None,
            packed: None,
            reading: None,
            unreadable: BTreeMap::new(),
            said: Vec::new(),
            resolved: None,
            cache: NoteCache::default(),
            watched: Vec::new(),
            listed_notes: Vec::new(),
            recovered: Vec::new(),
            asked: Vec::new(),
            cannot: BTreeMap::new(),
            answering: Vec::new(),
            counts: Counts::default(),
        }
    }

    /// Makes sure the place is a TBV library, marking it as one if it's new.
    /// Returns whether it already held a library (from another device).
    pub fn prepare(&mut self) -> Result<bool> {
        if let Some(bytes) = self.store.read(MARKER)? {
            let marker = serde_json::from_slice::<Marker>(&bytes)
                .map_err(|_| Error::Unsuitable("that folder has a library.json TBV didn't write. Choose another folder.".into()))?;
            self.wake = marker.wake;
            return Ok(true);
        }
        let marker = Marker { tbv: 1, wake: Some(new_wake_key()) };
        self.store.write(MARKER, &serde_json::to_vec(&marker)?)?;
        self.wake = marker.wake;
        Ok(false)
    }

    fn next_number(&mut self) -> Result<u64> {
        if let Some(n) = self.next {
            return Ok(n);
        }
        let mine = self.store.list(&format!("{CHANGES}{}/", self.device))?;
        // Packed batches may be gone; numbering carries on past them.
        let packed = self.store.list(&format!("{SNAPSHOTS}{}/", self.device))?;
        let n = mine.iter().chain(&packed).filter_map(|name| batch_number(name)).max().unwrap_or(0) + 1;
        self.next = Some(n);
        Ok(n)
    }
}

impl<S: Store> FileRemote<S> {
    /// Notes the batches of this device's that another device says reached
    /// it empty or broken. Phase 0A (24 December) only reports how this
    /// device's own copy looks (`write_sync_diagnostics`); writing it again
    /// waits for Phase 0B. What was written again before stays as it was.
    fn write_again(
        &mut self,
        mut rewrote: BTreeMap<String, Vec<u64>>,
    ) -> Result<BTreeMap<String, Vec<u64>>> {
        let mut asked = Vec::new();
        let mut labels = BTreeMap::new();
        for (reader, note) in self.notes()? {
            for &n in note.unreadable.get(&self.device).into_iter().flatten() {
                asked.push((reader.clone(), n));
            }
            labels.insert(reader, note.label);
        }
        // Phase 0B: a copy that reads whole here is written again under a
        // new name, once; one broken here too is said so, and the device
        // that asked sends a state list instead.
        self.cannot = BTreeMap::new();
        for (reader, n) in &asked {
            if rewrote.get(reader).is_some_and(|l| l.contains(n)) {
                continue;
            }
            let own = self.store.read(&format!("{CHANGES}{}/{}", self.device, batch_name(*n))).ok().flatten();
            match own.filter(|b| serde_json::from_slice::<Batch>(b).is_ok()) {
                Some(bytes) => {
                    self.store.write(&format!("{CHANGES}{}/{}", self.device, rewrite_name(*n)), &bytes)?;
                    rewrote.entry(reader.clone()).or_default().push(*n);
                    let who = labels.get(reader).filter(|l| !l.is_empty()).cloned().unwrap_or_else(|| "another device".into());
                    self.said.push(format!("{who} couldn't read this device's change file {n}: wrote it again under a new name"));
                }
                None => self.cannot.entry(reader.clone()).or_default().push(*n),
            }
        }
        // What nobody asks for any more is forgotten.
        rewrote.retain(|reader, l| {
            l.retain(|n| asked.contains(&(reader.clone(), *n)));
            !l.is_empty()
        });
        self.asked = asked;
        Ok(rewrote)
    }

    /// The other devices' notes, by device, as `resolve_notes` works them out.
    fn notes(&mut self) -> Result<BTreeMap<String, DeviceNote>> {
        let mine = self.device.clone();
        Ok(self
            .resolve_notes()?
            .iter()
            .filter(|(d, _)| **d != mine)
            .filter_map(|(d, r)| Some((d.clone(), r.note.clone()?)))
            .collect())
    }

    /// This device's own note, as the place has it.
    fn own_note(&mut self) -> Result<Option<DeviceNote>> {
        let mine = self.device.clone();
        Ok(self
            .resolve_notes()?
            .get(&mine)
            .and_then(|r| r.note.clone()))
    }

    /// Every device's note, worked out once a sync from every name it can
    /// be under: its own name, a cloud app's numbered copies, and the copies
    /// TBV writes under fresh names. iCloud for Windows never kept the
    /// computer's note under its own name, and the phone held a week-old one
    /// there beside newer numbered copies (24 December). Only the newest few
    /// names of each sort are looked at, each file read once and kept
    /// between syncs until its size changes or a day goes by (its own name,
    /// rewritten in place, is read every time); the hundreds
    /// of older copies are never opened, so the cloud app never brings them
    /// down. The note with the latest time inside it wins, except that one
    /// showing less than the last good note doesn't: that note stays, marked
    /// uncertain, and an uncertain note never lets anything be tidied away.
    fn resolve_notes(&mut self) -> Result<&BTreeMap<String, ResolvedNote>> {
        if self.resolved.is_none() {
            let listed = self.store.list_sizes(DEVICES)?;
            let resolved = resolve_listed(
                &mut self.store,
                &mut self.cache,
                &listed,
                unix_now(),
                &mut self.counts.note_reads,
            );
            self.resolved = Some(resolved);
            self.listed_notes = listed;
        }
        Ok(self.resolved.as_ref().expect("just worked out"))
    }

    /// A change file of `device`, from its own name or, failing that, the
    /// name it's written again under when asked (Phase 0B). A cloud app
    /// that can't bring either down now gives none, never an error.
    fn batch_or_rewrite(&mut self, device: &str, n: u64) -> Option<Batch> {
        let bytes = self.store.read(&format!("{CHANGES}{device}/{}", batch_name(n))).ok().flatten();
        bytes.and_then(|b| serde_json::from_slice::<Batch>(&b).ok()).or_else(|| self.rewritten(device, n))
    }

    fn rewritten(&mut self, device: &str, n: u64) -> Option<Batch> {
        let bytes = self.store.read(&format!("{CHANGES}{device}/{}", rewrite_name(n))).ok().flatten()?;
        serde_json::from_slice::<Batch>(&bytes).ok()
    }

    /// A device's snapshot through `through`, if it's there and whole.
    fn snapshot(&mut self, device: &str, through: u64) -> Result<Option<Snapshot>> {
        let Some(bytes) = self.store.read(&snapshot_path(device, through))? else { return Ok(None) };
        Ok(serde_json::from_slice::<Snapshot>(&bytes).ok().filter(|s| s.through == through))
    }

    /// Packs this device's batches past its last snapshot into a new one,
    /// once there are enough, and keeps it only if reading it back gives
    /// exactly what was written. How many batches it packed.
    fn pack(&mut self, own: &[u64], packed: u64) -> Result<usize> {
        let waiting: Vec<u64> = own.iter().copied().filter(|&n| n > packed).collect();
        let Some(&through) = waiting.last() else { return Ok(0) };
        // Only an unbroken run is packed: a gap is a batch still on its way.
        if waiting.len() < PACK_AFTER || waiting.len() as u64 != through - packed {
            return Ok(0);
        }
        let mut latest = BTreeMap::new();
        if packed > 0 {
            let Some(before) = self.snapshot(&self.device.clone(), packed)? else { return Ok(0) };
            latest_of(&mut latest, before.records);
        }
        for n in &waiting {
            let path = format!("{CHANGES}{}/{}", self.device, batch_name(*n));
            // One that isn't there or can't be read stops packing: a
            // snapshot past it would hide it from devices that could still
            // take in a good copy later. The change files just stay.
            let Some(batch) = self.store.read(&path)?.and_then(|b| serde_json::from_slice::<Batch>(&b).ok()) else { return Ok(0) };
            latest_of(&mut latest, batch.records);
        }
        let mut records: Vec<Record> = latest.into_values().collect();
        records.sort_by(|a, b| (&a.changed_at, &a.kind, &a.key).cmp(&(&b.changed_at, &b.kind, &b.key)));
        let bytes = serde_json::to_vec(&Snapshot { through, records })?;
        let path = snapshot_path(&self.device, through);
        self.store.write(&path, &bytes)?;
        // Checked before anything depends on it: read back, byte for byte.
        if self.store.read(&path)?.as_deref() != Some(bytes.as_slice()) {
            let _ = self.store.remove(&path);
            return Err(Error::Unsuitable("the snapshot read back differently from what was written, so it was let go".into()));
        }
        self.packed = Some((through, crate::time::now_utc()));
        Ok(waiting.len())
    }

    /// Keeps only this device's two newest snapshots: a device part way
    /// through reading the one before carries on with the change files,
    /// which stay a week. Each snapshot holds everything, so older ones are
    /// only taking room (29 of them, 1.5 GB, on 18 December). How many went.
    fn drop_spare_snapshots(&mut self, snapshots: &[u64]) -> Result<usize> {
        const KEEP: usize = 2;
        let mut sorted = snapshots.to_vec();
        sorted.sort_unstable();
        sorted.dedup();
        let spare = sorted.len().saturating_sub(KEEP);
        let mut gone = 0;
        for n in sorted.into_iter().take(spare.min(PRUNE_PER_SYNC)) {
            self.store.remove(&snapshot_path(&self.device, n))?;
            gone += 1;
        }
        Ok(gone)
    }

    /// Why nothing of this device's may be tidied away now, if anything:
    /// another device lists one of its change files as unreadable or passed
    /// over, or a device's note is uncertain, or a device with change files
    /// here has no note that can be read (Phase 0A, 24 December).
    fn tidying_held(&mut self) -> Result<Option<String>> {
        let mine = self.device.clone();
        let mut writers: Vec<String> = self
            .store
            .list(CHANGES)?
            .into_iter()
            .map(|d| d.trim_end_matches('/').to_string())
            .filter(|d| is_device(d) && *d != mine)
            .collect();
        writers.sort();
        let resolved = self.resolve_notes()?.clone();
        for (device, r) in &resolved {
            if *device == mine {
                continue;
            }
            let label = r
                .note
                .as_ref()
                .map(|n| n.label.clone())
                .filter(|l| !l.is_empty())
                .unwrap_or_else(|| "another device".into());
            if r.uncertain {
                return Ok(Some(format!("{label}'s note can't be read for sure")));
            }
            if let Some(n) = r
                .note
                .as_ref()
                .and_then(|n| n.unreadable.get(&mine))
                .and_then(|l| l.first())
            {
                return Ok(Some(format!("{label} still needs change file {n}")));
            }
        }
        if let Some(device) = writers
            .iter()
            .find(|d| !resolved.get(*d).is_some_and(|r| r.note.is_some()))
        {
            return Ok(Some(format!(
                "device {device} has no note that can be read"
            )));
        }
        Ok(None)
    }

    /// Deletes old copies of this device's own note: the numbered copies a
    /// cloud app made of it (iCloud for Windows made one for every change,
    /// 754 by 24 December) and TBV's own older fresh names. The newest
    /// `NOTE_CANDIDATES` of each, and its own name, always stay, which are
    /// all any device reads. Only this device's own note, only once its own
    /// newest note reads back for sure, and never while a change file is
    /// missing here or anywhere (`tidying_held` runs first), since the
    /// copies are evidence for putting it right. At most
    /// `NOTE_COPIES_PER_SYNC` go each sync (embre, 24 December).
    fn drop_old_note_copies(&mut self) -> Result<usize> {
        let mine = self.device.clone();
        let missing_here = !self.watched.is_empty() || self.unreadable.values().any(|l| !l.is_empty());
        let own = self.resolve_notes()?.get(&mine).cloned();
        let Some(own) = own.filter(|r| r.note.is_some() && !r.uncertain) else { return Ok(0) };
        if missing_here {
            return Ok(0);
        }
        let mut copies: Vec<(u64, String)> = Vec::new();
        let mut fresh: Vec<(u64, String)> = Vec::new();
        for (name, _) in &self.listed_notes {
            match note_owner(name) {
                Some((device, NoteName::Copy(n))) if device == mine => copies.push((n, name.clone())),
                Some((device, NoteName::Fresh(g))) if device == mine => fresh.push((g, name.clone())),
                _ => {}
            }
        }
        let mut old: Vec<String> = Vec::new();
        for mut names in [copies, fresh] {
            names.sort_unstable_by(|a, b| b.cmp(a));
            old.extend(names.into_iter().skip(NOTE_CANDIDATES).map(|(_, name)| name));
        }
        let mut gone = 0;
        // Whatever the reader looked at stays, however the names sort (Codex review).
        for name in old.into_iter().filter(|n| !own.looked_at.contains(n)) {
            let path = format!("{DEVICES}{name}");
            // Deleting would leave iCloud's stand-in, and reading it would bring it down: left be.
            if self.store.only_stand_in(&path) {
                continue;
            }
            self.store.remove(&path)?;
            gone += 1;
            if gone == NOTE_COPIES_PER_SYNC {
                break;
            }
        }
        if gone > 0 {
            self.resolved = None;
        }
        Ok(gone)
    }

    /// Deletes this device's packed batches (and older snapshots) once the
    /// snapshot has stood for a week and every device that synced lately
    /// reads snapshots and has read past it. How many files went.
    fn prune(&mut self, own: &[u64]) -> Result<usize> {
        let Some((packed, packed_at)) = self.packed.clone() else { return Ok(0) };
        let week = (chrono::Utc::now() - chrono::Duration::days(PRUNE_AFTER_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        if packed == 0 || packed_at.is_empty() || packed_at > week {
            return Ok(0);
        }
        let lately = (chrono::Utc::now() - chrono::Duration::days(KNOWN_DEVICE_DAYS))
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        for note in self.notes()?.values() {
            if note.at >= lately && (!reads_snapshots(&note.version) || note.read.get(&self.device).copied().unwrap_or(0) < packed) {
                return Ok(0);
            }
        }
        let mut gone = 0;
        for n in own.iter().copied().filter(|&n| n <= packed).take(PRUNE_PER_SYNC) {
            self.store.remove(&format!("{CHANGES}{}/{}", self.device, batch_name(n)))?;
            gone += 1;
        }
        if gone < PRUNE_PER_SYNC {
            for name in self.store.list(&format!("{SNAPSHOTS}{}/", self.device))? {
                if batch_number(&name).is_some_and(|n| n < packed) {
                    self.store.remove(&format!("{SNAPSHOTS}{}/{name}", self.device))?;
                    gone += 1;
                }
            }
        }
        Ok(gone)
    }
}

impl<S: Store + Send> Remote for FileRemote<S> {
    fn wake_key(&mut self) -> Result<Option<String>> {
        if self.wake.is_none() {
            // A library made before wake-up names: it gets one now. Should
            // two devices do this at once, the one written last stands, and
            // both read it next time.
            let marker = Marker { tbv: 1, wake: Some(new_wake_key()) };
            self.store.write(MARKER, &serde_json::to_vec(&marker)?)?;
            self.wake = marker.wake;
        }
        Ok(self.wake.clone())
    }
    fn push(&mut self, records: &[Record]) -> Result<()> {
        if records.is_empty() {
            return Ok(());
        }
        let n = self.next_number()?;
        let path = format!("{CHANGES}{}/{}", self.device, batch_name(n));
        self.store.write(&path, &serde_json::to_vec(&Batch { records: records.to_vec() })?)?;
        self.next = Some(n + 1);
        Ok(())
    }

    /// The cursor is each other device's last batch read, as JSON. A batch
    /// that's missing or can't be read yet (its cloud app is still bringing
    /// it down) stops that device there until next time.
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.pull_reading(after, limit, &mut |_, _| {})
    }

    fn pull_reading(&mut self, after: &str, limit: usize, reading: &mut dyn FnMut(u32, u32)) -> Result<Page> {
        let mut read: BTreeMap<String, u64> = if after.is_empty() { BTreeMap::new() } else { serde_json::from_str(after).unwrap_or_default() };
        let mut records = Vec::new();
        let mut devices: Vec<String> = self.store.list(CHANGES)?.into_iter().map(|d| d.trim_end_matches('/').to_string()).collect();
        devices.retain(|d| *d != self.device && is_device(d));
        devices.sort();
        // A device's checked snapshot stands in for its packed batches: for
        // one new here, or away while they were deleted, or far behind.
        let notes = self.notes()?;
        // Every device's waiting batches first, so the count is known before reading.
        let mut waiting: Vec<(String, Option<u64>, Vec<u64>)> = Vec::new();
        for device in devices {
            let done = read.get(&device).copied().unwrap_or(0);
            let mut numbers: Vec<u64> =
                self.store.list(&format!("{CHANGES}{device}/"))?.iter().filter_map(|name| batch_number(name)).filter(|&n| n > done).collect();
            numbers.sort_unstable();
            let packed = notes.get(&device).map(|n| n.packed).unwrap_or(0);
            let snapshot = (packed > done && (numbers.first() != Some(&(done + 1)) || packed - done >= SNAPSHOT_RATHER)).then_some(packed);
            waiting.push((device, snapshot, numbers));
        }
        let total = waiting
            .iter()
            .map(|(_, s, n)| match s {
                Some(through) => 1 + n.iter().filter(|&&b| b > *through).count(),
                None => n.len(),
            })
            .sum::<usize>() as u32;
        let mut opened = 0u32;
        let now = unix_now();
        let name_of = |device: &str| notes.get(device).map(|n| n.label.clone()).filter(|l| !l.is_empty()).unwrap_or_else(|| "another device".into());
        // Batches passed over before: a good copy may have come since (the
        // device that wrote them is asked to write them again). Older
        // records are fine to take late: each thing keeps its newest change.
        let skipped: Vec<(String, String, u64, u64)> =
            read.iter().filter_map(|(k, &at)| skipped_of(k).map(|(d, n)| (k.clone(), d.to_string(), n, at))).collect();
        for (key, device, n, at) in skipped {
            let checked = checked_key(&device, n);
            if !skipped_check_due(at, read.get(&checked).copied(), now) {
                continue;
            }
            read.insert(checked.clone(), now);
            self.counts.gap_checks += 1;
            // A cloud app that can't bring it down now isn't a reason to stop the sync.
            if let Some(batch) = self.batch_or_rewrite(&device, n) {
                self.said.push(format!("change file {n} from {}, passed over earlier, can be read now: took in its {} changes", name_of(&device), batch.records.len()));
                records.extend(batch.records);
                read.remove(&key);
                read.remove(&checked);
                self.recovered.push((device.clone(), n));
            }
        }
        'devices: for (device, snapshot, numbers) in waiting {
            if let Some(through) = snapshot {
                if records.len() >= limit {
                    break 'devices;
                }
                opened += 1;
                reading(opened, total);
                // Taken a page at a time, like change files, so the library
                // isn't locked for one huge step, and an interrupted read
                // starts again where it stopped (audit, 17 December).
                let partial = partial_key(&device, through);
                let from = read.get(&partial).copied().unwrap_or(0) as usize;
                if !self.reading.as_ref().is_some_and(|(d, t, _)| *d == device && *t == through) {
                    // One that can't be read yet leaves the batches to read, as before.
                    self.reading = self.snapshot(&device, through)?.map(|packed| (device.clone(), through, packed.records));
                }
                if let Some((_, _, all)) = &self.reading {
                    let to = all.len().min(from + (limit - records.len()));
                    records.extend(all.get(from..to).unwrap_or_default().iter().cloned());
                    if to < all.len() {
                        read.insert(partial, to as u64);
                        break 'devices;
                    }
                    read.remove(&partial);
                    read.insert(device.clone(), through);
                    self.reading = None;
                }
            }
            let last = numbers.last().copied();
            for n in numbers {
                if read.get(&device).is_some_and(|&done| n <= done) {
                    continue;
                }
                if records.len() >= limit {
                    break 'devices;
                }
                // A gap means a batch hasn't arrived yet; wait for it rather
                // than read past it.
                if n != read.get(&device).copied().unwrap_or(0) + 1 {
                    break;
                }
                opened += 1;
                reading(opened, total);
                // Not here yet (its cloud app is still bringing it down): wait.
                let Some(bytes) = self.store.read(&format!("{CHANGES}{device}/{}", batch_name(n)))? else { break };
                // Written again under a new name when asked (Phase 0B).
                let parsed = serde_json::from_slice::<Batch>(&bytes).ok().or_else(|| self.rewritten(&device, n));
                let Some(batch) = parsed else {
                    // Here but empty or broken. Every device writes a batch
                    // whole and then renames it, so this one may never come
                    // right: after a while it's passed over, so the batches
                    // after it aren't held up for good, and looked at again
                    // later.
                    let key = unreadable_key(&device, n);
                    let since = *read.entry(key.clone()).or_insert(now);
                    if last.is_some_and(|l| l > n) && now.saturating_sub(since) >= UNREADABLE_WAIT_SECS {
                        read.remove(&key);
                        read.insert(skipped_key(&device, n), now);
                        read.insert(device.clone(), n);
                        self.said.push(format!(
                            "change file {n} from {} is there but {} for {} minutes; passed over so the ones after it come through. {} is asked to write it again",
                            name_of(&device),
                            if bytes.is_empty() { "empty" } else { "can't be read" },
                            now.saturating_sub(since) / 60,
                            name_of(&device),
                        ));
                        continue;
                    }
                    break;
                };
                read.remove(&unreadable_key(&device, n));
                if self.watched.contains(&(device.clone(), n)) {
                    self.recovered.push((device.clone(), n));
                    read.remove(&skipped_key(&device, n));
                    read.remove(&checked_key(&device, n));
                }
                records.extend(batch.records);
                read.insert(device.clone(), n);
            }
        }
        // A batch found unreadable that's since been read past is forgotten.
        let upto: BTreeMap<String, u64> = read.iter().filter(|(k, _)| !k.contains('@')).map(|(k, v)| (k.clone(), *v)).collect();
        read.retain(|k, _| match k.split_once("@unreadable") {
            Some((device, n)) => n.parse::<u64>().is_ok_and(|n| upto.get(device).copied().unwrap_or(0) < n),
            None => true,
        });
        let still_skipped: Vec<String> = read
            .keys()
            .filter_map(|k| skipped_of(k).map(|(d, n)| checked_key(d, n)))
            .collect();
        read.retain(|k, _| !k.contains("@checked") || still_skipped.contains(k));
        // Other devices see only how far whole files were read…
        self.read = Some(upto);
        // …and which batches couldn't be, for their writers to write again.
        self.unreadable = BTreeMap::new();
        for key in read.keys() {
            let found = key.split_once("@unreadable").or_else(|| key.split_once("@skipped"));
            if let Some((device, n)) = found.and_then(|(d, n)| Some((d, n.parse::<u64>().ok()?))) {
                self.unreadable.entry(device.to_string()).or_default().push(n);
            }
        }
        Ok(Page { records, cursor: serde_json::to_string(&read)? })
    }

    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        self.store.put_file(path, file)
    }

    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.store.get_file(path, to)
    }

    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.store.list(folder)
    }

    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        self.store.list_sizes(folder)
    }

    fn remove(&mut self, path: &str) -> Result<()> {
        self.store.remove(path)
    }

    fn read_range(&mut self, path: &str, start: u64, end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        self.store.read_range(path, start, end)
    }

    fn fingerprint(&mut self, path: &str) -> Result<Option<Fingerprint>> {
        self.store.fingerprint(path)
    }

    fn note_this_device(&mut self, books: u64, label: &str) -> Result<()> {
        let written = self.next_number()? - 1;
        let path = format!("{DEVICES}{}.json", self.device);
        // As other devices would work it out, so a note the cloud app only
        // keeps as a numbered copy isn't written again every sync (iCloud
        // for Windows made 41 copies of the computer's in a day, 24 December).
        let before = self.own_note()?;
        let fresh = self
            .resolved
            .as_ref()
            .and_then(|r| r.get(&self.device))
            .map(|r| r.fresh)
            .unwrap_or(0)
            + 1;
        let version = env!("CARGO_PKG_VERSION");
        let read = self.read.clone().or_else(|| before.as_ref().map(|b| b.read.clone())).unwrap_or_default();
        let (packed, packed_at) =
            self.packed.clone().or_else(|| before.as_ref().map(|b| (b.packed, b.packed_at.clone()))).unwrap_or_default();
        let unreadable = if self.read.is_some() { self.unreadable.clone() } else { before.as_ref().map(|b| b.unreadable.clone()).unwrap_or_default() };
        let rewrote = self.write_again(before.as_ref().map(|b| b.rewrote.clone()).unwrap_or_default())?;
        let cannot_rewrite = self.cannot.clone();
        let mut answered = before.as_ref().map(|b| b.answered.clone()).unwrap_or_default();
        for (reader, g) in std::mem::take(&mut self.answering) {
            // Already shown with this number: keep it as it stands.
            if answered.get(&reader).is_none_or(|(had, _)| *had != g) {
                answered.insert(reader, (g, written));
            }
        }
        if before.as_ref().is_some_and(|b| {
            b.written == written
                && b.books == books
                && b.label == label
                && b.version == version
                && b.read == read
                && b.packed == packed
                && b.unreadable == unreadable
                && b.rewrote == rewrote
                && b.cannot_rewrite == cannot_rewrite
                && b.answered == answered
        }) {
            return Ok(());
        }
        let note = DeviceNote {
            written,
            books,
            label: label.into(),
            at: crate::time::now_utc(),
            version: version.into(),
            read,
            packed,
            packed_at,
            unreadable,
            rewrote,
            device: self.device.clone(),
            cannot_rewrite,
            answered,
        };
        let bytes = serde_json::to_vec(&note)?;
        // Under its own name for older TBVs, and under a fresh name that
        // every cloud app takes as a new file. Neither is ever deleted here.
        self.store.write(&path, &bytes)?;
        let fresh_name = format!("{}.n{fresh}.json", self.device);
        self.store
            .write(&format!("{DEVICES}{fresh_name}"), &bytes)?;
        self.counts.note_writes += 2;
        self.cache
            .last_good
            .insert(self.device.clone(), note.clone());
        self.cache.files.insert(
            fresh_name.clone(),
            CachedNoteFile {
                size: Some(bytes.len() as u64),
                read_at: unix_now(),
                note: note.clone(),
            },
        );
        if let Some(resolved) = self.resolved.as_mut() {
            let mine = resolved.entry(self.device.clone()).or_default();
            mine.note = Some(note);
            mine.chosen = Some(fresh_name);
            mine.uncertain = false;
            mine.fresh = fresh;
        }
        Ok(())
    }

    fn note_missing(&mut self, path: &str, missing: bool) -> Result<()> {
        let note = format!("{MISSING}{}.json", self.device);
        let mut list: BTreeMap<String, String> = self.store.read(&note)?.and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
        let lately = (chrono::Utc::now() - chrono::Duration::days(MISSING_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let before = list.clone();
        list.retain(|_, at| *at >= lately);
        if missing {
            list.insert(path.to_string(), crate::time::now_utc());
        } else {
            list.remove(path);
        }
        if list == before {
            return Ok(());
        }
        if list.is_empty() {
            return self.store.remove(&note);
        }
        self.store.write(&note, &serde_json::to_vec(&list)?)
    }

    fn missing_elsewhere(&mut self) -> Result<Vec<String>> {
        let lately = (chrono::Utc::now() - chrono::Duration::days(MISSING_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut out = Vec::new();
        for name in self.store.list(MISSING)? {
            let Some(device) = name.strip_suffix(".json") else { continue };
            if device == self.device || !is_device(device) {
                continue;
            }
            let Some(list) = self.store.read(&format!("{MISSING}{name}"))?.and_then(|b| serde_json::from_slice::<BTreeMap<String, String>>(&b).ok()) else {
                continue;
            };
            out.extend(list.into_iter().filter(|(path, at)| *at >= lately && path.starts_with("books/")).map(|(path, _)| path));
        }
        out.sort();
        out.dedup();
        Ok(out)
    }

    fn shorten_book_names(&mut self) -> Result<u32> {
        // A computer does this: a phone's iCloud may not have every file yet.
        if cfg!(any(target_os = "ios", target_os = "android")) {
            return Ok(0);
        }
        // Devices that synced lately must all read short names (0.107 on),
        // or they'd lose sight of the renamed files.
        let lately = (chrono::Utc::now() - chrono::Duration::days(OLD_DEVICE_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        for name in self.store.list(DEVICES)? {
            let Some(device) = name.strip_suffix(".json") else { continue };
            if device == self.device || !is_device(device) {
                continue;
            }
            let Some(note) = self.store.read(&format!("{DEVICES}{name}"))?.and_then(|b| serde_json::from_slice::<DeviceNote>(&b).ok()) else {
                continue;
            };
            if note.at >= lately && !reads_short_names(&note.version) {
                return Ok(0);
            }
        }
        let mut renamed = 0;
        for name in self.store.list("books/")? {
            let Some((stem, ext)) = name.rsplit_once('.') else { continue };
            if stem.len() != 64 || !stem.bytes().all(|b| b.is_ascii_hexdigit()) {
                continue;
            }
            let to = format!("books/{}.{ext}", crate::ids::book_key(stem));
            match self.store.rename(&format!("books/{name}"), &to) {
                Ok(true) => renamed += 1,
                // This place can't rename: the files keep their names.
                Ok(false) => break,
                // Open elsewhere just now, say: tried again next sync.
                Err(_) => {}
            }
        }
        Ok(renamed)
    }

    fn tidy_changes(&mut self) -> Result<Option<String>> {
        // Whether anything may go is judged on the notes as they are now.
        self.resolved = None;
        // This device's own snapshots, newest last. Only checked ones are
        // kept (`pack` lets a bad one go), so the newest says how far this
        // device has packed, even when its note in the place reads wrong:
        // iCloud on Windows handed back a note without it, and every sync
        // packed all 9,000 change files again into a new 54 MB snapshot
        // (embre, 18 December).
        let mut snapshots: Vec<u64> =
            self.store.list(&format!("{SNAPSHOTS}{}/", self.device))?.iter().filter_map(|n| batch_number(n)).collect();
        snapshots.sort_unstable();
        if self.packed.is_none() {
            let note = self.own_note()?.map(|n| (n.packed, n.packed_at)).unwrap_or_default();
            self.packed = Some(match snapshots.last() {
                // A snapshot the note doesn't know of stands a week from now before anything is pruned.
                Some(&newest) if newest > note.0 => (newest, crate::time::now_utc()),
                _ => note,
            });
        }
        let packed = self.packed.as_ref().map(|p| p.0).unwrap_or(0);
        let mut own: Vec<u64> = self.store.list(&format!("{CHANGES}{}/", self.device))?.iter().filter_map(|n| batch_number(n)).collect();
        own.sort_unstable();
        let started = std::time::Instant::now();
        let newly = self.pack(&own, packed)?;
        if newly > 0 {
            let through = self.packed.as_ref().map(|p| p.0).unwrap_or(0);
            snapshots.push(through);
        }
        // Neither of the two ways files are tidied away runs while another
        // device may still need them (Phase 0A, 24 December).
        if let Some(why) = self.tidying_held()? {
            return Ok(Some(match newly {
                0 => format!("tidying waits: {why}"),
                _ => format!(
                    "packed {newly} change files into a checked snapshot; tidying waits: {why}"
                ),
            }));
        }
        let copies = self.drop_old_note_copies()?;
        let spare = self.drop_spare_snapshots(&snapshots)?;
        let mut spare = if spare > 0 { format!("; deleted {spare} older snapshots of this device's") } else { String::new() };
        if copies > 0 {
            spare.push_str(&format!("; deleted {copies} old copies of this device's note"));
        }
        if newly > 0 {
            let through = self.packed.as_ref().map(|p| p.0).unwrap_or(0);
            return Ok(Some(format!(
                "packed {newly} change files into a checked snapshot (through {through}) in {} ms; they're deleted once every device has read past them, after a week{spare}",
                started.elapsed().as_millis()
            )));
        }
        if !spare.is_empty() {
            return Ok(Some(format!("tidying{spare}")));
        }
        let gone = self.prune(&own)?;
        Ok((gone > 0).then(|| format!("deleted {gone} packed change files every device has read past ({} ms)", started.elapsed().as_millis())))
    }

    fn sync_notes(&mut self) -> Vec<String> {
        let c = std::mem::take(&mut self.counts);
        if c.note_reads > 0 || c.gap_checks > 0 || c.note_writes > 0 {
            self.said.push(format!("notes and gaps: {} note files read, {} passed-over files looked at again, {} note files written", c.note_reads, c.gap_checks, c.note_writes));
        }
        std::mem::take(&mut self.said)
    }

    fn library_id(&self) -> String {
        self.wake.clone().unwrap_or_default()
    }

    fn note_cache(&self) -> Option<String> {
        serde_json::to_string(&self.cache).ok()
    }

    fn load_note_cache(&mut self, saved: &str) {
        if let Ok(cache) = serde_json::from_str(saved) {
            self.cache = cache;
            self.resolved = None;
        }
    }

    fn watch_gaps(&mut self, gaps: Vec<(String, u64)>) {
        self.watched = gaps;
    }

    fn recovered_gaps(&mut self) -> Vec<(String, u64)> {
        std::mem::take(&mut self.recovered)
    }

    fn cannot_rewrite_for_me(&mut self) -> BTreeMap<String, Vec<u64>> {
        let mine = self.device.clone();
        self.notes()
            .unwrap_or_default()
            .into_iter()
            .filter_map(|(device, note)| Some((device, note.cannot_rewrite.get(&mine)?.clone())))
            .filter(|(_, l)| !l.is_empty())
            .collect()
    }

    fn write_state_list(&mut self, writer: &str, g: u64, bytes: &[u8]) -> Result<()> {
        self.store.write(&state_list_path(&self.device, writer, g), bytes)
    }

    fn remove_state_list(&mut self, writer: &str, g: u64) -> Result<()> {
        self.store.remove(&state_list_path(&self.device, writer, g))
    }

    fn state_answers(&mut self) -> BTreeMap<String, (u64, u64)> {
        let mine = self.device.clone();
        self.notes().unwrap_or_default().into_iter().filter_map(|(device, note)| Some((device, *note.answered.get(&mine)?))).collect()
    }

    fn state_lists_for_me(&mut self) -> Result<Vec<(String, u64)>> {
        let mine = self.device.clone();
        let mut found = Vec::new();
        for reader in self.store.list(STATE)? {
            let reader = reader.trim_end_matches('/').to_string();
            if !is_device(&reader) || reader == mine {
                continue;
            }
            for name in self.store.list(&format!("{STATE}{reader}/"))? {
                let g = name.strip_prefix(&format!("{mine}.")).and_then(|r| r.strip_suffix(".json.gz")).and_then(|g| g.parse::<u64>().ok());
                if let Some(g) = g {
                    found.push((reader.clone(), g));
                }
            }
        }
        Ok(found)
    }

    fn read_state_list(&mut self, reader: &str, g: u64) -> Result<Option<Vec<u8>>> {
        self.store.read(&state_list_path(reader, &self.device, g))
    }

    fn answer_state_list(&mut self, reader: &str, g: u64) {
        self.answering.push((reader.to_string(), g));
    }

    fn answered_in_note(&mut self, reader: &str) -> Option<u64> {
        self.own_note().ok().flatten().and_then(|n| n.answered.get(reader).map(|(g, _)| *g))
    }

    fn forget_gaps(&mut self, gaps: &[(String, u64)]) {
        for (device, n) in gaps {
            if let Some(l) = self.unreadable.get_mut(device) {
                l.retain(|m| m != n);
            }
        }
        self.unreadable.retain(|_, l| !l.is_empty());
    }

    fn device_labels(&mut self) -> BTreeMap<String, String> {
        self.notes()
            .unwrap_or_default()
            .into_iter()
            .map(|(d, n)| (d, n.label))
            .filter(|(_, l)| !l.is_empty())
            .collect()
    }

    fn write_sync_diagnostics(&mut self) -> Result<()> {
        use sha2::{Digest, Sha256};
        let hex = |b: &[u8]| {
            Sha256::digest(b)
                .iter()
                .map(|x| format!("{x:02x}"))
                .collect::<String>()
        };
        let labels = self.device_labels();
        let resolved = self.resolve_notes()?.clone();
        let notes: serde_json::Map<String, serde_json::Value> = resolved
            .iter()
            .map(|(device, r)| {
                (
                    device.clone(),
                    serde_json::json!({ "names": r.names, "lookedAt": r.looked_at, "chosen": r.chosen, "uncertain": r.uncertain, "at": r.note.as_ref().map(|n| n.at.clone()) }),
                )
            })
            .collect();
        // This device's own copy of each file another device asked about,
        // and the copy here of each file this device is missing.
        let mut files = Vec::new();
        let asked: Vec<(String, String, u64)> = self
            .asked
            .iter()
            .map(|(by, n)| (by.clone(), self.device.clone(), *n))
            .collect();
        let missing: Vec<(String, String, u64)> = self
            .watched
            .iter()
            .map(|(d, n)| (self.device.clone(), d.clone(), *n))
            .collect();
        for (by, of, n) in asked.into_iter().chain(missing) {
            let path = format!("{CHANGES}{of}/{}", batch_name(n));
            let cloud_only = self.store.cloud_only(&path);
            let bytes = self.store.read(&path);
            let (here, size, sha256, changes, error) = match &bytes {
                Ok(Some(b)) => (
                    true,
                    Some(b.len()),
                    Some(hex(b)),
                    serde_json::from_slice::<Batch>(b)
                        .ok()
                        .map(|batch| batch.records.len()),
                    None,
                ),
                Ok(None) => (false, None, None, None, None),
                Err(e) => (false, None, None, None, Some(e.to_string())),
            };
            files.push(serde_json::json!({
                "askedBy": labels.get(&by).cloned().unwrap_or(by.clone()),
                "of": labels.get(&of).cloned().unwrap_or(of.clone()),
                "batch": n,
                "here": here,
                "bytes": size,
                "sha256": sha256,
                "readsAsChangeFile": changes.is_some(),
                "changes": changes,
                "cloudOnlyBefore": cloud_only,
                "error": error,
            }));
        }
        let body = serde_json::json!({
            "device": self.device,
            "version": env!("CARGO_PKG_VERSION"),
            "wake": self.wake.as_deref().map(|w| hex(w.as_bytes())[..8].to_string()),
            "notes": notes,
            "files": files,
        });
        let text = body.to_string();
        if text == self.cache.diagnostics {
            return Ok(());
        }
        let mut whole = body;
        whole["writtenAt"] = serde_json::Value::String(crate::time::now_utc());
        self.store.write(
            &format!("diagnostics/{}-sync.json", self.device),
            serde_json::to_string_pretty(&whole)?.as_bytes(),
        )?;
        self.cache.diagnostics = text;
        Ok(())
    }

    fn behind(&mut self, cursor: &str) -> Result<Vec<super::Behind>> {
        let read: BTreeMap<String, u64> = serde_json::from_str(cursor).unwrap_or_default();
        // Looked at afresh once reading is done, for what came in meanwhile.
        self.resolved = None;
        // A note that couldn't be read is said so, not taken as caught up (Codex review).
        let mine = self.device.clone();
        if let Some(device) = self.resolve_notes()?.iter().find(|(d, r)| **d != mine && r.unread).map(|(d, _)| d.clone()) {
            return Err(Error::Unsuitable(format!("the note of device {device} couldn't be read this time")));
        }
        let mut behind = Vec::new();
        for (device, note) in self.notes()? {
            let done = read.get(&device).copied().unwrap_or(0);
            if note.written > done {
                behind.push(super::Behind {
                    label: note.label,
                    read: done,
                    written: note.written,
                    books: note.books,
                    since: None,
                    repair: 0,
                });
            }
        }
        Ok(behind)
    }
}

/// A folder on this computer, usually one a cloud app keeps in sync.
pub struct FolderStore {
    root: PathBuf,
}

/// TBV's library folder for a chosen folder: the one inside it, or the
/// chosen folder itself when that is a library folder.
fn root_in(chosen: &Path) -> PathBuf {
    let inside = chosen.join(LIBRARY_FOLDER);
    let is_library = chosen.file_name().is_some_and(|n| n == LIBRARY_FOLDER) && !inside.exists();
    if is_library { chosen.to_path_buf() } else { inside }
}

/// The library folder in `chosen`, if it's there now.
pub fn library_root(chosen: &Path) -> Option<PathBuf> {
    Some(root_in(chosen)).filter(|root| root.is_dir())
}

impl FolderStore {
    /// TBV's library folder inside `chosen`. The chosen folder must exist,
    /// since a missing one usually means its cloud app isn't running.
    /// The library folder itself can be chosen too (the iPhone app can only
    /// open the folder picked in Files).
    pub fn open(chosen: &Path) -> Result<Self> {
        if !chosen.is_dir() {
            return Err(Error::Offline(format!(
                "the folder {} can't be found. Is its cloud app installed and signed in?",
                chosen.display()
            )));
        }
        let root = root_in(chosen);
        fs::create_dir_all(&root)?;
        Ok(Self { root })
    }

    fn at(&self, path: &str) -> PathBuf {
        path.split('/').filter(|p| !p.is_empty() && *p != "..").fold(self.root.clone(), |acc, p| acc.join(p))
    }

    /// Writes beside the target and renames, so the cloud app never picks
    /// up half a file.
    fn replace(&self, path: &str, write: impl FnOnce(&Path) -> Result<()>) -> Result<()> {
        let target = self.at(path);
        if let Some(parent) = target.parent() {
            fs::create_dir_all(parent)?;
        }
        let name = target.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
        let partial = target.with_file_name(format!(".{name}.tbv-partial"));
        let written = write(&partial).and_then(|_| fs::rename(&partial, &target).map_err(Error::from));
        if written.is_err() {
            let _ = fs::remove_file(&partial);
        }
        written
    }
}

/// Whether a read failed because the cloud app was slow to bring the file
/// down: Windows' cloud files time out (426), report the app not running
/// yet (362) or the fetch not finishing (389). Worth trying again.
fn cloud_was_slow(error: &std::io::Error) -> bool {
    matches!(error.raw_os_error(), Some(426 | 362 | 389)) || error.kind() == std::io::ErrorKind::TimedOut
}

/// The waits between tries, in seconds: a file iCloud is slow with gets
/// three more chances, each after a longer wait (embre, 28 November).
const SLOW_WAITS: [u64; 3] = [2, 5, 10];

/// Runs a read of a file in a cloud app's folder, trying again when the app
/// was too slow to bring it down, rather than failing the sync at once.
fn patiently<T>(mut read: impl FnMut() -> std::io::Result<T>) -> std::io::Result<T> {
    patiently_waiting(&mut read, |seconds| std::thread::sleep(std::time::Duration::from_secs(seconds)))
}

fn patiently_waiting<T>(read: &mut impl FnMut() -> std::io::Result<T>, mut wait: impl FnMut(u64)) -> std::io::Result<T> {
    let mut tries = SLOW_WAITS.iter();
    loop {
        match read() {
            Err(e) if cloud_was_slow(&e) && !crate::stop::stopped() => match tries.next() {
                Some(&seconds) => wait(seconds),
                None => return Err(e),
            },
            other => return other,
        }
    }
}

impl Store for FolderStore {
    fn read(&mut self, path: &str) -> Result<Option<Vec<u8>>> {
        let at = self.at(path);
        if path.starts_with(DEVICES) {
            refresh(&at);
        }
        bring_down(&at);
        match patiently(|| fs::read(&at)) {
            Ok(bytes) => Ok(Some(bytes)),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
            Err(e) => Err(e.into()),
        }
    }

    fn write(&mut self, path: &str, bytes: &[u8]) -> Result<()> {
        self.replace(path, |to| {
            let mut file = fs::File::create(to)?;
            file.write_all(bytes)?;
            file.sync_all()?;
            Ok(())
        })
    }

    fn put_file(&mut self, path: &str, file: &Path) -> Result<()> {
        self.replace(path, |to| {
            fs::copy(file, to)?;
            Ok(())
        })
    }

    fn get_file(&mut self, path: &str, to: &Path) -> Result<bool> {
        let from = self.at(path);
        // A book is asked about by name; other files (covers) just as they are.
        if path.starts_with("books/") {
            bring_down_expected(&from);
        } else {
            bring_down(&from);
        }
        // Stopped while iCloud was bringing it down.
        if crate::stop::stopped() {
            return Err(crate::stop::error());
        }
        if !from.is_file() {
            return Ok(false);
        }
        patiently(|| fs::copy(&from, to))?;
        Ok(true)
    }

    /// The folder copy's own SHA-256, read here, unless the cloud app keeps
    /// it online only (reading it would bring it all down): then it's in the
    /// cloud, and whether it's uploaded is the cloud app's word.
    fn fingerprint(&mut self, path: &str) -> Result<Option<Fingerprint>> {
        let at = self.at(path);
        if stand_in(&at).is_some_and(|s| s.exists()) || online_only(&at) {
            return Ok(Some(Fingerprint::CloudOnly));
        }
        if !at.is_file() {
            return Ok(Some(Fingerprint::Missing));
        }
        let id = crate::ids::book_id_for_file(&at)?;
        Ok(Some(Fingerprint::Sha256(crate::ids::book_id_hex(&id).to_string())))
    }

    fn cloud_only(&mut self, path: &str) -> Option<bool> {
        let at = self.at(path);
        Some(stand_in(&at).is_some_and(|s| s.exists()) || online_only(&at))
    }
    fn only_stand_in(&mut self, path: &str) -> bool {
        let at = self.at(path);
        !at.exists() && stand_in(&at).is_some_and(|s| s.exists())
    }

    fn rename(&mut self, from: &str, to: &str) -> Result<bool> {
        let (from, to) = (self.at(from), self.at(to));
        if to.exists() {
            // Already there under its new name: both are the same book.
            fs::remove_file(&from)?;
        } else {
            fs::rename(&from, &to)?;
        }
        Ok(true)
    }

    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        if kept_fresh(folder) {
            refresh(&self.at(folder));
        }
        let entries = match fs::read_dir(self.at(folder)) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(e.into()),
        };
        let mut names = Vec::new();
        let mut not_here = Vec::new();
        for entry in entries {
            let name = entry?.file_name().to_string_lossy().into_owned();
            if let Some(real) = stood_in_for(&name) {
                not_here.push(real.to_string());
            // Half-written files, and the cloud apps' own bookkeeping.
            } else if !name.starts_with('.') && !name.ends_with(".tbv-partial") && !name.eq_ignore_ascii_case("desktop.ini") {
                names.push(name);
            }
        }
        // Files iCloud hasn't brought down yet are still there.
        for real in not_here {
            if !real.ends_with(".tbv-partial") && !names.contains(&real) {
                names.push(real);
            }
        }
        Ok(names)
    }

    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        let dir = self.at(folder);
        Ok(self.list(folder)?.into_iter().map(|name| {
            let size = fs::metadata(dir.join(&name)).ok().filter(|m| m.is_file()).map(|m| m.len());
            (name, size)
        }).collect())
    }

    fn remove(&mut self, path: &str) -> Result<()> {
        match fs::remove_file(self.at(path)) {
            Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
            _ => Ok(()),
        }
    }

    /// Reading part of a file in a cloud app's folder makes that app fetch
    /// it, as it would for any program; TBV doesn't keep a copy.
    fn read_range(&mut self, path: &str, start: u64, end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        use std::io::{Read, Seek, SeekFrom};
        let at = self.at(path);
        bring_down(&at);
        let mut file = match patiently(|| fs::File::open(&at)) {
            Ok(file) => file,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        let len = file.metadata()?.len();
        if start >= len {
            return Ok(Some((Vec::new(), len)));
        }
        file.seek(SeekFrom::Start(start))?;
        let mut bytes = Vec::new();
        file.take(end.min(len - 1) + 1 - start).read_to_end(&mut bytes)?;
        Ok(Some((bytes, len)))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::model::IsoUtc;

    #[test]
    fn a_file_the_cloud_is_slow_with_is_tried_again() {
        let slow = || std::io::Error::from_raw_os_error(426);
        let mut tries = 0;
        let mut waited = Vec::new();
        let got = patiently_waiting(
            &mut || {
                tries += 1;
                if tries < 3 { Err(slow()) } else { Ok(7) }
            },
            |s| waited.push(s),
        );
        assert_eq!(got.unwrap(), 7);
        assert_eq!(waited, [2, 5], "each wait longer than the last");

        let mut tries = 0;
        let got: std::io::Result<()> = patiently_waiting(&mut || (tries += 1, Err(slow())).1, |_| {});
        assert!(got.is_err());
        assert_eq!(tries, 4, "three more tries, then it gives up");

        let mut tries = 0;
        let got: std::io::Result<()> =
            patiently_waiting(&mut || (tries += 1, Err(std::io::Error::from(std::io::ErrorKind::PermissionDenied))).1, |_| {});
        assert!(got.is_err());
        assert_eq!(tries, 1, "other problems aren't tried again");
    }

    fn record(n: u32) -> Record {
        Record { kind: "book".into(), key: format!("[\"sha256:{n}\"]"), data: None, changed_at: IsoUtc::from(format!("2026-10-17T00:00:{n:02}.000Z")) }
    }

    fn changed(n: u32, at: u32) -> Record {
        Record { changed_at: IsoUtc::from(format!("2026-10-17T00:{:02}:{:02}.000Z", at / 60, at % 60)), ..record(n) }
    }

    /// Device a writes `count` batches of one record each: twenty things,
    /// each changed again and again, the last of them deleted.
    fn busy_device(dir: &Path, count: u32) -> FileRemote<FolderStore> {
        let mut a = FileRemote::new(FolderStore::open(dir).unwrap(), "device-a".into());
        a.prepare().unwrap();
        for i in 0..count {
            let mut r = changed(i % 20, i);
            if i + 1 == count {
                r.data = None;
            } else {
                r.data = Some(serde_json::from_str(&format!("{{\"n\":{i}}}")).unwrap());
            }
            a.push(&[r]).unwrap();
        }
        a
    }

    fn note_as(root: &Path, device: &str, version: &str, read_a: u64) {
        let note = DeviceNote {
            written: 0,
            label: device.into(),
            at: crate::time::now_utc(),
            version: version.into(),
            read: BTreeMap::from([("device-a".to_string(), read_a)]),
            ..Default::default()
        };
        fs::create_dir_all(root.join("devices")).unwrap();
        fs::write(root.join(format!("devices/{device}.json")), serde_json::to_vec(&note).unwrap()).unwrap();
    }

    #[test]
    fn a_device_packs_its_change_files_and_a_new_device_reads_the_snapshot() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = busy_device(dir.path(), PACK_AFTER as u32 - 1);
        assert_eq!(a.tidy_changes().unwrap(), None, "too few to pack yet");
        a.push(&[changed(5, 5000)]).unwrap();
        let note = a.tidy_changes().unwrap().unwrap();
        assert!(note.starts_with("packed 1000 change files"), "{note}");
        a.note_this_device(1, "PC").unwrap();
        assert!(root.join("snapshots/device-a/0000001000.json").exists());
        let own: DeviceNote = serde_json::from_slice(&fs::read(root.join("devices/device-a.json")).unwrap()).unwrap();
        assert_eq!(own.packed, 1000);
        // What reading every batch in turn gives…
        let mut by_batches = BTreeMap::new();
        for n in 1..=1000 {
            let batch: Batch = serde_json::from_slice(&fs::read(root.join(format!("changes/device-a/{}", batch_name(n)))).unwrap()).unwrap();
            latest_of(&mut by_batches, batch.records);
        }
        // …a new device gets from one file.
        let mut c = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-c".into());
        let mut files = Vec::new();
        let page = c.pull_reading("", 100_000, &mut |n, of| files.push((n, of))).unwrap();
        assert_eq!(files, [(1, 1)], "the snapshot, not a thousand change files");
        assert_eq!(page.records.len(), 20);
        let mut got = BTreeMap::new();
        latest_of(&mut got, page.records);
        assert_eq!(serde_json::to_string(&got.values().collect::<Vec<_>>()).unwrap(), serde_json::to_string(&by_batches.values().collect::<Vec<_>>()).unwrap());
        assert!(got.values().any(|r| r.data.is_none()), "a deletion stays a deletion");
        // Newer changes come after it as usual.
        a.push(&[changed(99, 6000)]).unwrap();
        let page = c.pull_reading(&page.cursor, 100_000, &mut |_, _| {}).unwrap();
        assert_eq!(page.records.len(), 1);
        assert_eq!(page.cursor, r#"{"device-a":1001}"#);
        // A device only a little behind still reads the batches themselves.
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        let mut files = 0;
        b.pull_reading(r#"{"device-a":990}"#, 100_000, &mut |_, of| files = of).unwrap();
        assert_eq!(files, 11);

        // Read a page at a time: 20 records in pages of 8, and a fresh start
        // part way (a sync that was stopped) carries on from the cursor.
        let mut d = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-d".into());
        let first = d.pull_reading("", 8, &mut |_, _| {}).unwrap();
        assert_eq!(first.records.len(), 8);
        assert_eq!(first.cursor, r#"{"device-a@1000":8}"#);
        let mut again = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-d".into());
        let second = again.pull_reading(&first.cursor, 8, &mut |_, _| {}).unwrap();
        assert_eq!(second.cursor, r#"{"device-a@1000":16}"#);
        let third = again.pull_reading(&second.cursor, 8, &mut |_, _| {}).unwrap();
        assert_eq!(third.records.len(), 5, "the last 4 of the snapshot, then the newer batch");
        assert_eq!(third.cursor, r#"{"device-a":1001}"#);
        let mut paged = BTreeMap::new();
        latest_of(&mut paged, first.records.into_iter().chain(second.records).chain(third.records.into_iter().take(4)).collect());
        assert_eq!(serde_json::to_string(&paged.values().collect::<Vec<_>>()).unwrap(), serde_json::to_string(&got.values().collect::<Vec<_>>()).unwrap());
        // Others see only whole files read.
        assert_eq!(again.read.as_ref().unwrap().get("device-a"), Some(&1001));
    }

    #[test]
    fn a_note_that_lost_its_packed_point_never_packs_everything_again() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = busy_device(dir.path(), PACK_AFTER as u32);
        assert!(a.tidy_changes().unwrap().unwrap().starts_with("packed 1000"));
        a.note_this_device(1, "PC").unwrap();
        // As on embre's PC: the note comes back without the packed point.
        let note = root.join("devices/device-a.json");
        let mut plain: DeviceNote = serde_json::from_slice(&fs::read(&note).unwrap()).unwrap();
        plain.packed = 0;
        plain.packed_at = String::new();
        fs::write(&note, serde_json::to_vec(&plain).unwrap()).unwrap();
        // Snapshots left by the loop.
        for n in [990, 995, 998] {
            fs::write(root.join(format!("snapshots/device-a/{}", batch_name(n))), b"{}").unwrap();
        }
        let mut again = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        again.prepare().unwrap();
        again.push(&[changed(3, 9000)]).unwrap();
        let note = again.tidy_changes().unwrap().unwrap_or_default();
        assert!(!note.contains("packed"), "{note}");
        assert!(note.contains("deleted 2 older snapshots"), "{note}");
        let mut left: Vec<String> = fs::read_dir(root.join("snapshots/device-a")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).collect();
        left.sort();
        assert_eq!(left, [batch_name(998), batch_name(1000)], "the newest two stay");
        again.note_this_device(1, "PC").unwrap();
        let fixed: DeviceNote = serde_json::from_slice(&fs::read(root.join("devices/device-a.json")).unwrap()).unwrap();
        assert_eq!(fixed.packed, 1000, "the note is put right");
    }

    #[test]
    fn packed_change_files_go_only_once_every_device_has_read_past_them() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = busy_device(dir.path(), PACK_AFTER as u32);
        a.tidy_changes().unwrap().unwrap();
        a.note_this_device(1, "PC").unwrap();
        let batches = || fs::read_dir(root.join("changes/device-a")).unwrap().count();
        let mine = env!("CARGO_PKG_VERSION");
        note_as(&root, "device-b", mine, 1000);
        assert_eq!(a.tidy_changes().unwrap(), None, "the snapshot stands a week first");
        assert_eq!(batches(), 1000);
        a.packed = Some((1000, "2026-01-01T00:00:00.000Z".into()));
        note_as(&root, "device-b", "0.251.14", 1000);
        assert_eq!(a.tidy_changes().unwrap(), None, "a device that can't read snapshots holds it up");
        note_as(&root, "device-b", mine, 999);
        assert_eq!(a.tidy_changes().unwrap(), None, "so does one that hasn't read past it");
        // Long away: it reads the snapshot when it's back.
        let away = DeviceNote { version: "0.200.0".into(), at: "2026-01-01T00:00:00.000Z".into(), ..Default::default() };
        fs::write(root.join("devices/device-old.json"), serde_json::to_vec(&away).unwrap()).unwrap();
        note_as(&root, "device-b", mine, 1000);
        assert!(a.tidy_changes().unwrap().unwrap().starts_with("deleted 500"));
        assert_eq!(batches(), 500, "a few hundred at a time");
        a.tidy_changes().unwrap().unwrap();
        assert_eq!(batches(), 0);
        // Numbering carries on past the deleted files.
        a.next = None;
        a.push(&[changed(1, 7000)]).unwrap();
        assert!(root.join("changes/device-a/0000001001.json").exists());
        // The device that was away catches up from the snapshot.
        let mut old = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-old".into());
        let page = old.pull_reading(r#"{"device-a":10}"#, 100_000, &mut |_, _| {}).unwrap();
        assert_eq!(page.cursor, r#"{"device-a":1001}"#);
        assert_eq!(page.records.len(), 21);
    }

    /// Timing at a size like embre's (9,000 change files from one computer,
    /// for ~12,500 books): `cargo test --release -- --ignored pack_at_full_size --nocapture`.
    #[test]
    #[ignore]
    fn pack_at_full_size() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        let filler = "x".repeat(300);
        let mut i = 0u32;
        for n in 0..9000u32 {
            // Mostly small batches, every 50th a big one (an import).
            let size = if n % 50 == 0 { 200 } else { 4 };
            let records: Vec<Record> = (0..size)
                .map(|_| {
                    i += 1;
                    let mut r = changed(i % 40_000, i % 3600);
                    r.data = Some(serde_json::from_str(&format!("{{\"title\":\"{filler}\",\"n\":{i}}}")).unwrap());
                    r
                })
                .collect();
            a.push(&records).unwrap();
        }
        let started = std::time::Instant::now();
        let mut c = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-c".into());
        let by_batches = c.pull_reading("", usize::MAX, &mut |_, _| {}).unwrap().records.len();
        let read_batches = started.elapsed();
        let started = std::time::Instant::now();
        println!("{}", a.tidy_changes().unwrap().unwrap());
        let packed = started.elapsed();
        a.note_this_device(12_500, "PC").unwrap();
        let size = fs::metadata(dir.path().join(LIBRARY_FOLDER).join("snapshots/device-a/0000009000.json")).unwrap().len();
        let started = std::time::Instant::now();
        let mut d = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-d".into());
        let by_snapshot = d.pull_reading("", usize::MAX, &mut |_, _| {}).unwrap().records.len();
        println!(
            "{i} records in 9,000 files: read {by_batches} in {read_batches:?}; packed in {packed:?} into {:.1} MB; new device read {by_snapshot} in {:?}",
            size as f64 / 1e6,
            started.elapsed()
        );
    }

    #[test]
    fn a_device_says_how_far_it_has_read_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = busy_device(dir.path(), 3);
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        b.pull_reading("", 100, &mut |_, _| {}).unwrap();
        b.note_this_device(0, "iPhone").unwrap();
        let notes = a.notes().unwrap();
        assert_eq!(notes["device-b"].read.get("device-a"), Some(&3));
        assert!(reads_snapshots("0.251.15") && reads_snapshots("1.0.0") && !reads_snapshots("0.251.14") && !reads_snapshots(""));
    }

    #[test]
    fn a_book_file_a_device_cant_find_is_noted_for_the_others() {
        let dir = tempfile::tempdir().unwrap();
        let mut phone = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-p".into());
        let mut pc = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-c".into());
        phone.prepare().unwrap();
        assert!(pc.missing_elsewhere().unwrap().is_empty());
        phone.note_missing("books/a9fba4e049529071.epub", true).unwrap();
        phone.note_missing("books/a9fba4e049529071.epub", true).unwrap();
        assert_eq!(pc.missing_elsewhere().unwrap(), vec!["books/a9fba4e049529071.epub".to_string()]);
        assert!(phone.missing_elsewhere().unwrap().is_empty(), "a device doesn't answer its own note");
        // Found again: the note goes.
        phone.note_missing("books/a9fba4e049529071.epub", false).unwrap();
        assert!(pc.missing_elsewhere().unwrap().is_empty());
        assert!(!dir.path().join(LIBRARY_FOLDER).join("missing/device-p.json").exists());
    }

    #[test]
    fn old_book_names_are_shortened_once_every_device_can_read_them() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let hex = "ab".repeat(32);
        fs::create_dir_all(root.join("books")).unwrap();
        fs::write(root.join(format!("books/{hex}.epub")), b"book").unwrap();
        fs::write(root.join("books/notes.txt"), b"not a book").unwrap();
        // Another device still on 0.106, seen today.
        fs::create_dir_all(root.join("devices")).unwrap();
        let note = |version: &str, at: &str| {
            let note = DeviceNote { written: 1, books: 1, label: "iPhone".into(), at: at.into(), version: version.into(), ..Default::default() };
            fs::write(root.join("devices/device-b.json"), serde_json::to_vec(&note).unwrap()).unwrap();
        };
        note("", &crate::time::now_utc());
        assert_eq!(a.shorten_book_names().unwrap(), 0);
        assert!(root.join(format!("books/{hex}.epub")).exists(), "kept for the older device");
        // Long unseen: it doesn't hold things up.
        note("0.106.0", "2026-01-01T00:00:00.000Z");
        assert_eq!(a.shorten_book_names().unwrap(), 1);
        assert!(root.join(format!("books/{}.epub", &hex[..16])).exists());
        assert!(!root.join(format!("books/{hex}.epub")).exists());
        assert!(root.join("books/notes.txt").exists());
        // Once updated, nothing is left to rename.
        note("0.107.0", &crate::time::now_utc());
        assert_eq!(a.shorten_book_names().unwrap(), 0);
        assert!(reads_short_names("1.0.0") && reads_short_names("0.107.0") && !reads_short_names("0.106.3") && !reads_short_names(""));
    }

    #[test]
    fn a_device_knows_when_another_has_changes_it_hasnt_read() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        a.prepare().unwrap();
        a.push(&[record(1)]).unwrap();
        a.push(&[record(2)]).unwrap();
        a.note_this_device(3050, "Windows PC").unwrap();

        let page = b.pull("", 500).unwrap();
        assert!(b.behind(&page.cursor).unwrap().is_empty(), "read everything");

        // A batch the cloud app hasn't brought here yet.
        a.push(&[record(3)]).unwrap();
        a.note_this_device(3049, "Windows PC").unwrap();
        fs::remove_file(dir.path().join(LIBRARY_FOLDER).join("changes/device-a/0000000003.json")).unwrap();
        let page = b.pull(&page.cursor, 500).unwrap();
        assert!(page.records.is_empty());
        let behind = b.behind(&page.cursor).unwrap();
        assert_eq!((behind.len(), behind[0].read, behind[0].written, behind[0].books), (1, 2, 3, 3049));
    }

    /// One change file reached embre's computer empty, and nothing from the
    /// phone came through after it for a day (24 December).
    #[test]
    fn a_broken_change_file_is_passed_over_then_picked_up_when_a_good_copy_comes() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        a.prepare().unwrap();
        for n in 1..=3 {
            a.push(&[record(n)]).unwrap();
        }
        a.note_this_device(10, "Kenna Phone").unwrap();
        let second = dir.path().join(LIBRARY_FOLDER).join("changes/device-a/0000000002.json");
        let good = fs::read(&second).unwrap();
        fs::write(&second, b"").unwrap();

        // At first it waits: the cloud app may still be bringing it.
        let page = b.pull("", 500).unwrap();
        assert_eq!(page.records.len(), 1);
        let cursor: BTreeMap<String, u64> = serde_json::from_str(&page.cursor).unwrap();
        assert_eq!(cursor.get("device-a"), Some(&1));
        assert!(cursor.contains_key("device-a@unreadable2"));
        let page = b.pull(&page.cursor, 500).unwrap();
        assert!(page.records.is_empty(), "still waiting");

        // Found broken a while ago: passed over, so the next comes through.
        let mut cursor: BTreeMap<String, u64> = serde_json::from_str(&page.cursor).unwrap();
        cursor.insert("device-a@unreadable2".into(), unix_now() - UNREADABLE_WAIT_SECS - 1);
        let page = b.pull(&serde_json::to_string(&cursor).unwrap(), 500).unwrap();
        assert_eq!(page.records, vec![record(3)]);
        assert!(b.behind(&page.cursor).unwrap().is_empty(), "caught up");
        assert!(b.sync_notes().iter().any(|l| l.contains("change file 2 from Kenna Phone is there but empty")));
        // Other devices see how far it read, and which file it couldn't.
        b.note_this_device(10, "Windows PC").unwrap();
        let note: DeviceNote = serde_json::from_slice(&fs::read(dir.path().join(LIBRARY_FOLDER).join("devices/device-b.json")).unwrap()).unwrap();
        assert_eq!(note.read.get("device-a"), Some(&3));
        assert_eq!(note.unreadable.get("device-a"), Some(&vec![2]));

        // Broken on the writer's side too: it says so, for a state check (Phase 0B).
        let _ = a.sync_notes();
        let _ = a.behind("{}").unwrap(); // as each sync does, before the note
        a.note_this_device(10, "Kenna Phone").unwrap();
        assert!(!a.sync_notes().iter().any(|l| l.contains("wrote it again")));
        assert_eq!(a.asked, vec![("device-b".to_string(), 2)]);
        let note: DeviceNote = serde_json::from_slice(&fs::read(dir.path().join(LIBRARY_FOLDER).join("devices/device-a.json")).unwrap()).unwrap();
        assert_eq!(note.cannot_rewrite.get("device-b"), Some(&vec![2]));
        assert_eq!(b.cannot_rewrite_for_me(), BTreeMap::new(), "b's notes as read before");
        b.resolved = None;
        assert_eq!(b.cannot_rewrite_for_me(), BTreeMap::from([("device-a".to_string(), vec![2])]));

        // Whole on the writer's side: written again once, under a new name.
        fs::write(&second, &good).unwrap();
        let _ = a.behind("{}").unwrap();
        a.note_this_device(10, "Kenna Phone").unwrap();
        assert!(a.sync_notes().iter().any(|l| l.contains("Windows PC couldn't read this device's change file 2: wrote it again under a new name")));
        let again = dir.path().join(LIBRARY_FOLDER).join("changes/device-a").join(rewrite_name(2));
        assert_eq!(fs::read(&again).unwrap(), good);
        let _ = a.behind("{}").unwrap();
        a.note_this_device(11, "Kenna Phone").unwrap();
        assert!(!a.sync_notes().iter().any(|l| l.contains("wrote it again")), "only once");
        let note: DeviceNote = serde_json::from_slice(&fs::read(dir.path().join(LIBRARY_FOLDER).join("devices/device-a.json")).unwrap()).unwrap();
        assert!(note.cannot_rewrite.is_empty());

        // The reader still has only the broken one under the old name, and takes the new one.
        fs::write(&second, b"").unwrap();
        b.watch_gaps(vec![("device-a".into(), 2)]);
        let page = b.pull(&page.cursor, 500).unwrap();
        assert_eq!(page.records, vec![record(2)]);
        assert_eq!(b.recovered_gaps(), vec![("device-a".to_string(), 2)]);
        assert!(batch_number(&rewrite_name(2)).is_none(), "never taken for a change file of its own");
        let cursor: BTreeMap<String, u64> = serde_json::from_str(&page.cursor).unwrap();
        assert!(!cursor.keys().any(|k| k.contains('@')));
        b.note_this_device(10, "Windows PC").unwrap();
        let note: DeviceNote = serde_json::from_slice(&fs::read(dir.path().join(LIBRARY_FOLDER).join("devices/device-b.json")).unwrap()).unwrap();
        assert!(note.unreadable.is_empty());
        let _ = a.behind("{}").unwrap();
        a.note_this_device(12, "Kenna Phone").unwrap();
        let note: DeviceNote = serde_json::from_slice(&fs::read(dir.path().join(LIBRARY_FOLDER).join("devices/device-a.json")).unwrap()).unwrap();
        assert!(note.rewrote.get("device-b").is_none_or(|n| n.is_empty()));
    }

    #[test]
    fn a_broken_change_file_with_nothing_after_it_keeps_waiting() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        a.prepare().unwrap();
        a.push(&[record(1)]).unwrap();
        a.push(&[record(2)]).unwrap();
        fs::write(dir.path().join(LIBRARY_FOLDER).join("changes/device-a/0000000002.json"), b"{\"rec").unwrap();
        let page = b.pull("", 500).unwrap();
        let mut cursor: BTreeMap<String, u64> = serde_json::from_str(&page.cursor).unwrap();
        cursor.insert("device-a@unreadable2".into(), 0);
        let page = b.pull(&serde_json::to_string(&cursor).unwrap(), 500).unwrap();
        assert!(page.records.is_empty(), "the newest may still be on its way");
    }

    #[test]
    fn only_other_devices_files_count_as_news() {
        let root = Path::new("/cloud/The Bound Vigil");
        assert!(is_news_from_elsewhere(&root.join("changes/device-b/0000000004.json"), "device-a"));
        assert!(is_news_from_elsewhere(&root.join("devices/device-b.json"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("changes/device-a/0000000004.json"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("devices/device-a.json"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("changes/device-b/.0000000004.json.tbv-partial"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("devices/device-b (1).json"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("covers/abc.jpg"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("changes/device-b"), "device-a"));
        assert!(is_news_from_elsewhere(&root.join("snapshots/device-b/0000001000.json"), "device-a"));
        assert!(!is_news_from_elsewhere(&root.join("snapshots/device-a/0000001000.json"), "device-a"));
    }

    #[test]
    fn a_change_in_another_devices_stamp_is_news() {
        let stamp = |pairs: &[(&str, &str)]| pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect::<BTreeMap<_, _>>();
        let mut seen = None;
        assert!(!stamps_changed(&mut seen, stamp(&[("changes/device-b", "10")])), "the first look only notes things");
        assert!(!stamps_changed(&mut seen, stamp(&[("changes/device-b", "10")])));
        assert!(stamps_changed(&mut seen, stamp(&[("changes/device-b", "12")])));
        assert!(stamps_changed(&mut seen, stamp(&[("changes/device-b", "12"), ("devices/device-c.json", "1")])));
        assert!(!stamps_changed(&mut seen, stamp(&[("changes/device-b", "12")])), "something gone isn't news");
        assert!(watched("changes", "device-b", "device-a"));
        assert!(!watched("changes", "device-a", "device-a"));
        assert!(!watched("changes", "device-b (1)", "device-a"));
        assert!(watched("devices", "device-b.json", "device-a"));
        assert!(!watched("devices", "device-a.json", "device-a"));
    }

    fn note_file(root: &Path, name: &str, written: u64, at: &str) {
        let note = DeviceNote {
            written,
            books: written,
            label: "Windows PC".into(),
            at: at.into(),
            version: env!("CARGO_PKG_VERSION").into(),
            ..Default::default()
        };
        fs::create_dir_all(root.join("devices")).unwrap();
        fs::write(
            root.join("devices").join(name),
            serde_json::to_vec(&note).unwrap(),
        )
        .unwrap();
    }

    fn written_by_b(a: &mut FileRemote<FolderStore>) -> Option<(u64, bool)> {
        a.resolved = None;
        let r = a.resolve_notes().unwrap().get("device-b")?.clone();
        Some((r.note?.written, r.uncertain))
    }

    /// iCloud for Windows kept the computer's note only as numbered copies,
    /// and the phone had a week-old one under the plain name (24 December).
    #[test]
    fn a_devices_note_is_its_newest_whatever_name_its_under() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        note_file(&root, "device-b.json", 5, "2026-12-18T10:00:00.000Z");
        note_file(&root, "device-b 3.json", 9, "2026-12-24T13:00:00.000Z");
        // The highest number isn't always the newest.
        note_file(&root, "device-b 10.json", 7, "2026-12-20T13:00:00.000Z");
        assert_eq!(
            written_by_b(&mut a),
            Some((9, false)),
            "the stale plain note doesn't win"
        );
        let behind = a.behind(r#"{"device-b":0}"#).unwrap();
        assert_eq!(behind[0].written, 9);
        // TBV's own fresh names count too.
        note_file(&root, "device-b.n2.json", 12, "2026-12-24T14:00:00.000Z");
        assert_eq!(written_by_b(&mut a), Some((12, false)));
        // Older copies than the newest three of each sort are never opened.
        for n in 20..30 {
            fs::write(
                root.join(format!("devices/device-b {n}.json")),
                b"never read",
            )
            .unwrap();
        }
        a.counts = Counts::default();
        let (written, uncertain) = written_by_b(&mut a).unwrap();
        assert_eq!(written, 12);
        assert!(
            uncertain,
            "the newest copy couldn't be read, so it's not sure"
        );
        assert!(
            a.counts.note_reads <= (1 + 1 + NOTE_CANDIDATES) as u32,
            "{:?}",
            a.counts.note_reads
        );
    }

    #[test]
    fn a_note_showing_less_than_before_is_kept_back_and_holds_tidying() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        note_file(&root, "device-b.json", 9, "2026-12-24T13:00:00.000Z");
        fs::create_dir_all(root.join("changes/device-b")).unwrap();
        assert_eq!(written_by_b(&mut a), Some((9, false)));
        assert_eq!(a.tidying_held().unwrap(), None);
        // A restored older copy: the last good note stands, marked uncertain.
        note_file(&root, "device-b.json", 4, "2026-12-01T13:00:00.000Z");
        assert_eq!(written_by_b(&mut a), Some((9, true)));
        a.resolved = None;
        assert!(a
            .tidying_held()
            .unwrap()
            .unwrap()
            .contains("can't be read for sure"));
        // Unreadable altogether: still uncertain, still held.
        fs::write(root.join("devices/device-b.json"), b"").unwrap();
        assert_eq!(written_by_b(&mut a), Some((9, true)));
        // And the behind check says it couldn't tell, rather than caught up.
        assert!(a.behind(r#"{"device-b":9}"#).is_err());
    }

    #[test]
    fn tidying_waits_while_another_device_needs_a_file_or_has_no_note() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        a.push(&[record(1)]).unwrap();
        // A device that only reads (no change files of its own) holds nothing up.
        note_file(&root, "device-r.json", 0, "2026-12-24T13:00:00.000Z");
        assert_eq!(a.tidying_held().unwrap(), None);
        // A device writing changes with no note that can be read does.
        fs::create_dir_all(root.join("changes/device-w")).unwrap();
        fs::write(root.join("changes/device-w/0000000001.json"), b"{}").unwrap();
        a.resolved = None;
        assert!(a.tidying_held().unwrap().unwrap().contains("device-w"));
        note_file(&root, "device-w.json", 1, "2026-12-24T13:00:00.000Z");
        a.resolved = None;
        assert_eq!(a.tidying_held().unwrap(), None);
        // One still asking for a file of this device's holds both tidying steps.
        let mut asking = DeviceNote {
            written: 1,
            label: "Windows PC".into(),
            at: crate::time::now_utc(),
            ..Default::default()
        };
        asking.unreadable.insert("device-a".into(), vec![1]);
        fs::write(
            root.join("devices/device-w.json"),
            serde_json::to_vec(&asking).unwrap(),
        )
        .unwrap();
        let note = a.tidy_changes().unwrap().unwrap();
        assert!(
            note.contains("tidying waits: Windows PC still needs change file 1"),
            "{note}"
        );
    }

    #[test]
    fn the_note_is_written_only_when_it_changes_and_also_under_a_fresh_name() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        a.push(&[record(1)]).unwrap();
        a.note_this_device(10, "Windows PC").unwrap();
        let names = || {
            let mut n: Vec<String> = fs::read_dir(root.join("devices"))
                .unwrap()
                .map(|e| e.unwrap().file_name().to_string_lossy().into_owned())
                .collect();
            n.sort();
            n
        };
        assert_eq!(names(), ["device-a.json", "device-a.n1.json"]);
        a.counts = Counts::default();
        a.note_this_device(10, "Windows PC").unwrap();
        assert_eq!(a.counts.note_writes, 0, "nothing changed, nothing written");
        assert_eq!(names(), ["device-a.json", "device-a.n1.json"]);
        a.note_this_device(11, "Windows PC").unwrap();
        assert_eq!(
            names(),
            ["device-a.json", "device-a.n1.json", "device-a.n2.json"]
        );
        // With the plain name gone (as iCloud for Windows leaves it), the fresh one is read.
        fs::remove_file(root.join("devices/device-a.json")).unwrap();
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        b.prepare().unwrap();
        let behind = b.behind("{}").unwrap();
        assert_eq!((behind.len(), behind[0].books), (1, 11));
        let note: DeviceNote =
            serde_json::from_slice(&fs::read(root.join("devices/device-a.n2.json")).unwrap())
                .unwrap();
        assert_eq!(note.device, "device-a");
    }

    /// iCloud for Windows left 754 numbered copies of the computer's note (24 December).
    #[test]
    fn old_copies_of_this_devices_own_note_go_only_when_nothing_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        a.prepare().unwrap();
        a.push(&[record(1)]).unwrap();
        a.note_this_device(1, "Windows PC").unwrap();
        for n in 1..=150 {
            note_file(&root, &format!("device-a {n}.json"), 1, "2026-12-01T00:00:00.000Z");
        }
        note_file(&root, "device-a(1).json", 1, "2026-11-01T00:00:00.000Z");
        // Another device's copies are never touched.
        note_file(&root, "device-b.json", 0, &crate::time::now_utc());
        for n in 1..=5 {
            note_file(&root, &format!("device-b {n}.json"), 0, "2026-12-01T00:00:00.000Z");
        }
        let count = |prefix: &str| fs::read_dir(root.join("devices")).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with(prefix)).count();
        // A change file missing here: nothing goes.
        a.watch_gaps(vec![("device-b".into(), 7)]);
        let note = a.tidy_changes().unwrap().unwrap_or_default();
        assert!(!note.contains("copies"), "{note}");
        assert_eq!(count("device-a"), 1 + 1 + 150 + 1);
        // Another device still asking for one of this device's files: nothing goes.
        a.watch_gaps(Vec::new());
        let mut asking = DeviceNote { label: "Kenna Phone".into(), at: crate::time::now_utc(), ..Default::default() };
        asking.unreadable.insert("device-a".into(), vec![1]);
        fs::write(root.join("devices/device-b.json"), serde_json::to_vec(&asking).unwrap()).unwrap();
        assert!(a.tidy_changes().unwrap().unwrap().contains("tidying waits"));
        assert_eq!(count("device-a"), 153);
        // Nothing missing: at most 100 a sync, then the rest, keeping the newest three.
        note_file(&root, "device-b.json", 0, &crate::time::now_utc());
        let note = a.tidy_changes().unwrap().unwrap();
        assert!(note.contains("deleted 100 old copies of this device's note"), "{note}");
        a.tidy_changes().unwrap();
        let mut left: Vec<String> = fs::read_dir(root.join("devices")).unwrap().map(|e| e.unwrap().file_name().to_string_lossy().into_owned()).filter(|n| n.starts_with("device-a")).collect();
        left.sort();
        assert_eq!(left, ["device-a 148.json", "device-a 149.json", "device-a 150.json", "device-a.json", "device-a.n1.json"]);
        assert_eq!(count("device-b"), 6, "another device's copies stay");
        // Older fresh names go the same way.
        for books in 2..=6 {
            a.note_this_device(books, "Windows PC").unwrap();
        }
        a.tidy_changes().unwrap();
        assert_eq!(count("device-a.n"), NOTE_CANDIDATES);
        assert!(root.join("devices/device-a.n6.json").exists());

        // Numbers shared by two copy formats: whatever the reader opened stays.
        for name in ["device-a 1.json", "device-a(1).json", "device-a 2.json"] {
            note_file(&root, name, 1, "2026-12-01T00:00:00.000Z");
        }
        a.resolved = None;
        let looked: Vec<String> = a.resolve_notes().unwrap()["device-a"].looked_at.clone();
        a.tidy_changes().unwrap();
        for name in looked {
            assert!(root.join("devices").join(&name).exists(), "{name} was looked at");
        }
        // A copy only iCloud's stand-in holds is passed by, not counted.
        fs::write(root.join("devices/.device-a 0.json.icloud"), b"stand-in").unwrap();
        assert!(a.store.only_stand_in("devices/device-a 0.json"));
        assert!(!a.store.only_stand_in("devices/device-a.json"));
    }

    #[test]
    fn note_names_are_told_apart() {
        assert_eq!(
            note_owner("device-b.json"),
            Some(("device-b", NoteName::Plain))
        );
        assert_eq!(
            note_owner("device-b 747.json"),
            Some(("device-b", NoteName::Copy(747)))
        );
        assert_eq!(
            note_owner("device-b(1).json"),
            Some(("device-b", NoteName::Copy(1)))
        );
        assert_eq!(
            note_owner("device-b (2).json"),
            Some(("device-b", NoteName::Copy(2)))
        );
        assert_eq!(
            note_owner("device-b.n42.json"),
            Some(("device-b", NoteName::Fresh(42)))
        );
        assert_eq!(note_owner("device-b.json.tbv-partial"), None);
        let root = Path::new("/cloud/The Bound Vigil");
        assert!(is_news_from_elsewhere(
            &root.join("devices/device-b.n3.json"),
            "device-a"
        ));
        assert!(
            !is_news_from_elsewhere(&root.join("devices/device-b 3.json"), "device-a"),
            "a cloud app's copy isn't news"
        );
        assert!(!is_news_from_elsewhere(
            &root.join("devices/device-a.n3.json"),
            "device-a"
        ));
    }

    #[test]
    fn a_cloud_apps_copy_of_a_device_note_is_not_another_device() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        a.prepare().unwrap();
        a.push(&[record(1)]).unwrap();
        a.note_this_device(10, "Windows PC").unwrap();
        let root = dir.path().join(LIBRARY_FOLDER);
        fs::copy(root.join("devices/device-a.json"), root.join("devices/device-a (1).json")).unwrap();
        fs::copy(root.join("devices/device-a.json"), root.join("devices/device-b 2.json")).unwrap();
        fs::create_dir_all(root.join("changes/device-a (1)")).unwrap();
        fs::copy(root.join("changes/device-a/0000000001.json"), root.join("changes/device-a (1)/0000000001.json")).unwrap();

        let page = b.pull("", 500).unwrap();
        assert_eq!(page.records.len(), 1, "the copy's changes aren't read twice");
        assert!(b.behind(&page.cursor).unwrap().is_empty(), "nor counted as a device that's ahead");
        assert!(a.behind("").unwrap().is_empty(), "a's own copy doesn't make a look behind itself");
    }

    #[test]
    fn devices_read_each_others_changes_once() {
        let dir = tempfile::tempdir().unwrap();
        let mut a = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        let mut b = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        assert!(!a.prepare().unwrap(), "a new folder");
        assert!(b.prepare().unwrap(), "the library a made");

        a.push(&[record(1), record(2)]).unwrap();
        a.push(&[record(3)]).unwrap();
        b.push(&[record(4)]).unwrap();

        let mut heard = Vec::new();
        let page = b.pull_reading("", 500, &mut |n, of| heard.push((n, of))).unwrap();
        assert_eq!(page.records, [record(1), record(2), record(3)], "b reads a's changes, not its own");
        assert_eq!(heard, [(1, 2), (2, 2)], "each change file counted before it's read");
        assert!(b.pull(&page.cursor, 500).unwrap().records.is_empty());
        let page = a.pull("", 500).unwrap();
        assert_eq!(page.records, [record(4)]);

        // A batch still on its way down (half there) waits for next time.
        fs::write(dir.path().join(LIBRARY_FOLDER).join("changes/device-a/0000000003.json"), b"{\"rec").unwrap();
        let cursor: BTreeMap<String, u64> = serde_json::from_str(&b.pull("", 500).unwrap().cursor).unwrap();
        assert_eq!(cursor.get("device-a"), Some(&2));
        assert!(cursor.contains_key("device-a@unreadable3"), "noted, to be passed over if it stays broken");

        // A batch that turns up before an earlier one waits for it.
        fs::remove_file(dir.path().join(LIBRARY_FOLDER).join("changes/device-a/0000000003.json")).unwrap();
        a.push(&[record(6)]).unwrap();
        let batches = dir.path().join(LIBRARY_FOLDER).join("changes/device-a");
        fs::rename(batches.join("0000000003.json"), dir.path().join("held.json")).unwrap();
        a.push(&[record(7)]).unwrap();
        let page = b.pull(r#"{"device-a":2}"#, 500).unwrap();
        assert!(page.records.is_empty(), "batch 4 isn't read past the missing 3");
        assert_eq!(page.cursor, r#"{"device-a":2}"#);
        fs::rename(dir.path().join("held.json"), batches.join("0000000003.json")).unwrap();
        assert_eq!(b.pull(&page.cursor, 500).unwrap().records, [record(6), record(7)]);

        // Numbering carries on after a restart.
        let mut again = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        again.push(&[record(5)]).unwrap();
        assert!(dir.path().join(LIBRARY_FOLDER).join("changes/device-b/0000000002.json").is_file());
    }

    #[test]
    fn every_device_shares_one_wake_up_name() {
        let dir = tempfile::tempdir().unwrap();
        let mut first = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-a".into());
        assert!(!first.prepare().unwrap());
        let key = first.wake_key().unwrap().unwrap();
        assert_eq!(key.len(), 32);
        let mut second = FileRemote::new(FolderStore::open(dir.path()).unwrap(), "device-b".into());
        assert!(second.prepare().unwrap());
        assert_eq!(second.wake_key().unwrap(), Some(key));

        // A library from before wake-up names gets one, kept from then on.
        let old = tempfile::tempdir().unwrap();
        FolderStore::open(old.path()).unwrap().write(MARKER, br#"{"tbv":1}"#).unwrap();
        let mut device = FileRemote::new(FolderStore::open(old.path()).unwrap(), "device-a".into());
        assert!(device.prepare().unwrap());
        let made = device.wake_key().unwrap().unwrap();
        let mut later = FileRemote::new(FolderStore::open(old.path()).unwrap(), "device-b".into());
        later.prepare().unwrap();
        assert_eq!(later.wake_key().unwrap(), Some(made));
    }

    #[test]
    fn files_go_in_whole_and_come_back() {
        let dir = tempfile::tempdir().unwrap();
        let mut store = FolderStore::open(dir.path()).unwrap();
        let source = dir.path().join("cover.jpg");
        fs::write(&source, b"picture").unwrap();
        store.put_file("covers/abc.jpg", &source).unwrap();
        assert_eq!(store.list("covers/").unwrap(), ["abc.jpg"]);
        let back = dir.path().join("back.jpg");
        assert!(store.get_file("covers/abc.jpg", &back).unwrap());
        assert_eq!(fs::read(back).unwrap(), b"picture");
        assert!(!store.get_file("covers/none.jpg", &dir.path().join("x")).unwrap());
        assert!(store.list("books/").unwrap().is_empty());
        assert!(FolderStore::open(&dir.path().join("missing")).is_err());
    }

    #[test]
    fn the_library_folder_itself_can_be_chosen() {
        let dir = tempfile::tempdir().unwrap();
        let library = dir.path().join(LIBRARY_FOLDER);
        fs::create_dir(&library).unwrap();
        let mut store = FolderStore::open(&library).unwrap();
        store.write("library.json", b"{}").unwrap();
        assert!(library.join("library.json").is_file());
        assert!(!library.join(LIBRARY_FOLDER).exists());
    }

    #[test]
    fn files_icloud_has_not_brought_down_are_listed_and_fetched() {
        // Stands in for iCloud: bringing a file down replaces its stand-in.
        fn fetch(path: &Path) -> bool {
            fs::rename(stand_in(path).unwrap(), path).is_ok()
        }
        set_fetcher(fetch);
        let dir = tempfile::tempdir().unwrap();
        let mut store = FolderStore::open(dir.path()).unwrap();
        let covers = dir.path().join(LIBRARY_FOLDER).join("covers");
        fs::create_dir_all(&covers).unwrap();
        fs::write(covers.join("here.jpg"), b"here").unwrap();
        fs::write(covers.join(".away.jpg.icloud"), b"away").unwrap();
        let mut names = store.list("covers/").unwrap();
        names.sort();
        assert_eq!(names, ["away.jpg", "here.jpg"]);
        assert_eq!(store.read("covers/away.jpg").unwrap().unwrap(), b"away");
    }
}
