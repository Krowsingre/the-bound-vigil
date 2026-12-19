//! What each sync place really holds (sync plan step 1, embre 16 December).
//!
//! At the end of a sync, each place's books folder is listed and kept, so TBV
//! knows which book files are really there instead of trusting its own record
//! of what it sent. This first step only watches: the listing is compared with
//! that record and what differs goes in the log. Nothing is sent, fetched,
//! offloaded or erased because of it.
//!
//! A place is listed at most once an hour, and again after a sync that sent it
//! files. A listing that fails part way leaves the last good one as it was,
//! marked out of date: "couldn't check" never counts as "missing".
//!
//! Step 2 (16 December) adds copied vs confirmed. A file TBV finished copying
//! to a place is only "copied" (`uploaded_at`). It's "confirmed"
//! (`confirmed_at`) once the place is known to have it:
//! - Dropbox, Google Drive, OneDrive, WebDAV, MEGA and Supabase: the listing
//!   above shows it, at the right size. No extra requests.
//! - A synced folder (iCloud Drive, a Dropbox or OneDrive folder…): its
//!   listing only shows the copy on this computer, so the cloud app is asked
//!   about the files still waiting, once a sync, and only those (Windows'
//!   cloud file state, Apple's "is uploaded"). A folder no cloud app keeps is
//!   marked as a copy in the folder, never as in the cloud.
//!
//! A complete listing without the file takes the confirmation away. When an
//! answer can't be had the file stays waiting, so anything that would remove
//! the last copy keeps it. A file still waiting a day later is reported, not
//! copied again.

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use super::files::UploadState;
use super::{Lane, Provider, Remote, SyncReport};
use crate::error::Result;
use crate::library::Library;

/// The longest a listing is trusted before the next sync lists the place again.
pub const FRESH_FOR: Duration = Duration::from_secs(60 * 60);
/// How many names the log gives for each kind of difference.
const NAMED: usize = 5;
const FOLDER: &str = "books/";
/// How long a copied file can wait for its place before it's reported.
const STUCK_AFTER_HOURS: i64 = 24;

/// How the latest look at a place went.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Inventory {
    /// Files in the place's books folder.
    pub listed: usize,
    /// Files this device's record says it sent there.
    pub recorded: usize,
    /// Recorded as sent, but not in the place.
    pub missing: Vec<String>,
    /// In the place, but this device has no record of sending them (another
    /// device's, or from before the record began).
    pub unrecorded: usize,
    /// Recorded as sent, and the place's file is a different size from the one here.
    pub size_differs: Vec<String>,
    pub took: Duration,
    /// Files this look confirmed the place has (services, not synced folders).
    pub confirmed: usize,
    /// Files that were confirmed and that this look found gone or changed.
    pub unconfirmed: usize,
    /// Books an iPhone or iPad newly saw in iCloud Drive, so held there.
    pub seen: usize,
}

impl Inventory {
    /// One line for the log.
    pub fn note(&self) -> String {
        let names = |list: &[String]| {
            let shown: Vec<&str> = list.iter().take(NAMED).map(String::as_str).collect();
            let more = list.len().saturating_sub(NAMED);
            format!("{}{}", shown.join(", "), if more > 0 { format!(" and {more} more") } else { String::new() })
        };
        let mut line = format!(
            "listed {} book files in {:.1} s; this device's record says it sent {}; {} recorded but not there; {} there but not in the record",
            self.listed,
            self.took.as_secs_f64(),
            self.recorded,
            self.missing.len(),
            self.unrecorded,
        );
        if !self.size_differs.is_empty() {
            line.push_str(&format!("; {} a different size from the copy here", self.size_differs.len()));
        }
        if self.confirmed > 0 {
            line.push_str(&format!("; {} newly confirmed", self.confirmed));
        }
        if self.unconfirmed > 0 {
            line.push_str(&format!("; {} no longer confirmed", self.unconfirmed));
        }
        if self.seen > 0 {
            line.push_str(&format!("; {} now known to be in iCloud for every device", self.seen));
        }
        if !self.missing.is_empty() {
            line.push_str(&format!(". Not there: {}", names(&self.missing)));
        }
        if !self.size_differs.is_empty() {
            line.push_str(&format!(". Size differs: {}", names(&self.size_differs)));
        }
        line
    }
}

pub(crate) fn lane_key(lane: Lane) -> &'static str {
    match lane {
        Lane::Main => "main",
        Lane::Also => "also",
    }
}

/// Where a lane's upload counts are kept, for Sync to show.
pub fn uploads_key(lane: Lane) -> &'static str {
    match lane {
        Lane::Main => "sync.uploads.main",
        Lane::Also => "sync.uploads.also",
    }
}

/// Files copied to a place that it isn't confirmed to have yet, for Sync to show.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadsWaiting {
    /// "iCloud Drive", "Dropbox", "Your synced folder"…
    pub place: String,
    /// A folder a cloud app keeps, rather than a service TBV talks to.
    pub synced_folder: bool,
    /// A folder no cloud app keeps: files are copied there, not to a cloud.
    pub plain_folder: bool,
    /// Book files copied there and not confirmed yet.
    pub waiting: u32,
    /// Of those, ones copied over a day ago.
    pub stuck: u32,
    /// False where this device can't ask the folder's cloud app (a Mac, for now).
    pub can_check: bool,
}

/// The library folder of a synced-folder place, or None for a service.
fn folder_root(place: &Provider) -> Option<std::path::PathBuf> {
    match place {
        Provider::Folder { path, .. } => super::files::library_root(std::path::Path::new(path)),
        _ => None,
    }
}

impl Library {
    /// Whether `lane`'s place is due another look: never listed, last listed
    /// over an hour ago, last listing cut short, or files were just sent there.
    pub fn inventory_due(&self, lane: Lane, sent_files: bool) -> Result<bool> {
        if sent_files {
            return Ok(true);
        }
        let last: Option<(String, bool)> = self
            .conn
            .query_row(
                "SELECT listed_at, complete FROM sync_inventory_runs WHERE lane = ?1",
                params![lane_key(lane)],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .map(Some)
            .or_else(|e| if e == rusqlite::Error::QueryReturnedNoRows { Ok(None) } else { Err(e) })?;
        let Some((at, complete)) = last else { return Ok(true) };
        if !complete {
            return Ok(true);
        }
        let Ok(at) = chrono::DateTime::parse_from_rfc3339(&at) else { return Ok(true) };
        let age = chrono::Utc::now().signed_duration_since(at.with_timezone(&chrono::Utc));
        Ok(age.to_std().map_or(true, |age| age >= FRESH_FOR))
    }

    /// Keeps a whole listing of `lane`'s books folder, replacing the last.
    pub fn keep_inventory(&mut self, lane: Lane, files: &[(String, Option<u64>)]) -> Result<()> {
        let tx = self.conn.transaction()?;
        tx.execute("DELETE FROM sync_inventory WHERE lane = ?1", params![lane_key(lane)])?;
        {
            let mut insert = tx.prepare("INSERT OR REPLACE INTO sync_inventory (lane, path, bytes) VALUES (?1, ?2, ?3)")?;
            for (name, bytes) in files {
                insert.execute(params![lane_key(lane), format!("{FOLDER}{name}"), bytes.map(|b| b as i64)])?;
            }
        }
        tx.execute(
            "INSERT OR REPLACE INTO sync_inventory_runs (lane, listed_at, complete, files, problem) VALUES (?1, ?2, 1, ?3, NULL)",
            params![lane_key(lane), crate::time::now_utc(), files.len() as i64],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Marks `lane`'s listing out of date: the last good one stays as it was.
    pub fn inventory_failed(&self, lane: Lane, problem: &str) -> Result<()> {
        let changed = self.conn.execute(
            "UPDATE sync_inventory_runs SET complete = 0, problem = ?2 WHERE lane = ?1",
            params![lane_key(lane), problem],
        )?;
        if changed == 0 {
            self.conn.execute(
                "INSERT INTO sync_inventory_runs (lane, listed_at, complete, files, problem) VALUES (?1, ?2, 0, 0, ?3)",
                params![lane_key(lane), crate::time::now_utc(), problem],
            )?;
        }
        Ok(())
    }

    /// The place synced as `lane`, if there is one.
    pub(crate) fn lane_place(&self, lane: Lane) -> Result<Option<Provider>> {
        Ok(match lane {
            Lane::Main => Some(self.sync_provider()?).filter(|p| *p != Provider::Off),
            Lane::Also => self.sync_also()?,
        })
    }

    /// After a whole listing: confirms the copied files a service lists at the
    /// right size (`by_listing`; never for a synced folder, whose listing is
    /// only this computer's copy), and takes the confirmation away from any the
    /// listing lacks or has at another size. Returns (confirmed, unconfirmed).
    fn confirm_from_listing(
        &mut self,
        lane: Lane,
        listed: &[(String, Option<u64>)],
        recorded: &HashMap<String, Option<u64>>,
        by_listing: bool,
    ) -> Result<(usize, usize)> {
        let there: HashMap<String, Option<u64>> = listed.iter().map(|(name, bytes)| (format!("{FOLDER}{name}"), *bytes)).collect();
        let now = crate::time::now_utc();
        let table = lane.files_table();
        let tx = self.conn.transaction()?;
        let (mut confirmed, mut unconfirmed) = (0, 0);
        {
            let mut confirm = tx.prepare(&format!(
                "UPDATE {table} SET confirmed_at = ?2, confirmed_how = 'listed'
                 WHERE path = ?1 AND uploaded_at IS NOT NULL AND confirmed_at IS NULL AND confirmed_how IS NOT 'wrong'"
            ))?;
            let mut unconfirm = tx.prepare(&format!("UPDATE {table} SET confirmed_at = NULL WHERE path = ?1 AND confirmed_at IS NOT NULL"))?;
            // Marked, so a synced folder's cloud app saying "uploaded" can't
            // confirm a file the listing found missing or at another size. A
            // file whose fingerprint was wrong ('wrong') stays so whatever a
            // listing says, until it's sent again or a good copy is fetched.
            let mut mark = tx.prepare(&format!("UPDATE {table} SET confirmed_how = 'differs' WHERE path = ?1 AND confirmed_at IS NULL AND confirmed_how IS NOT 'wrong'"))?;
            let mut unmark = tx.prepare(&format!("UPDATE {table} SET confirmed_how = NULL WHERE path = ?1 AND confirmed_how = 'differs'"))?;
            for (path, here) in recorded {
                let good = match (there.get(path), here) {
                    (None, _) => false,
                    (Some(Some(there)), Some(here)) => there == here,
                    // A size not known on either side isn't held against it.
                    (Some(_), _) => true,
                };
                if good {
                    unmark.execute(params![path])?;
                    if by_listing {
                        confirmed += confirm.execute(params![path, now])?;
                    }
                } else {
                    unconfirmed += unconfirm.execute(params![path])?;
                    mark.execute(params![path])?;
                }
            }
        }
        tx.commit()?;
        Ok((confirmed, unconfirmed))
    }

    /// A book file this device sent under its name from before 0.107 (the
    /// whole hash) that another device has since renamed to its short name:
    /// once the last listing has the short name and not the old one, this
    /// device's record follows it, so the file is checked under the name it
    /// has now (embre, 19 December: the phone waited on 7 old names for a
    /// month). Where the place still has the old name, nothing changes.
    fn follow_renamed_books(&self, lane: Lane) -> Result<usize> {
        let table = lane.files_table();
        let long: Vec<String> = self
            .conn
            .prepare(&format!("SELECT path FROM {table} WHERE path LIKE 'books/%' AND length(path) > 6 + 64"))?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<_>>()?;
        let listed = |path: &str| -> Result<bool> {
            Ok(self.conn.query_row("SELECT EXISTS (SELECT 1 FROM sync_inventory WHERE lane = ?1 AND path = ?2)", params![lane_key(lane), path], |r| r.get(0))?)
        };
        let mut moved = 0;
        for old in long {
            let stem = old.trim_start_matches(FOLDER).rsplit_once('.').map_or("", |(stem, _)| stem);
            if stem.len() != 64 || !stem.bytes().all(|b| b.is_ascii_hexdigit()) {
                continue;
            }
            let new = format!("{FOLDER}{}", super::cloud_file_key(&old));
            if new == old || !listed(&new)? || listed(&old)? {
                continue;
            }
            let has_new: bool = self.conn.query_row(&format!("SELECT EXISTS (SELECT 1 FROM {table} WHERE path = ?1)"), params![new], |r| r.get(0))?;
            if has_new {
                self.conn.execute(&format!("DELETE FROM {table} WHERE path = ?1"), params![old])?;
            } else {
                // Found missing under the old name: that mark doesn't carry
                // over, but the copy under the new name must be the book's
                // size, as a listing would check.
                let there: Option<i64> = self
                    .conn
                    .query_row("SELECT bytes FROM sync_inventory WHERE lane = ?1 AND path = ?2", params![lane_key(lane), new], |r| r.get(0))
                    .optional()?
                    .flatten();
                let book: Option<i64> =
                    self.conn.query_row("SELECT file_size FROM books WHERE id = ?1", params![format!("sha256:{stem}")], |r| r.get(0)).optional()?;
                let differs = matches!((there, book), (Some(there), Some(book)) if there != book);
                self.conn.execute(
                    &format!(
                        "UPDATE {table} SET path = ?2, confirmed_at = CASE WHEN ?3 THEN NULL ELSE confirmed_at END,
                         confirmed_how = CASE WHEN confirmed_how = 'wrong' THEN 'wrong' WHEN ?3 THEN 'differs' WHEN confirmed_how = 'differs' THEN NULL ELSE confirmed_how END
                         WHERE path = ?1"
                    ),
                    params![old, new, differs],
                )?;
            }
            moved += 1;
        }
        Ok(moved)
    }

    /// Book files copied to `lane`'s place and not confirmed yet, with when
    /// they were copied, and whether the last listing found them missing or
    /// at another size (never confirmed by a cloud app's word alone).
    fn waiting_files(&self, lane: Lane) -> Result<Vec<(String, String, bool)>> {
        self.follow_renamed_books(lane)?;
        // A deleted book's copy was taken out of the place (or will be), so
        // there's nothing to wait for: its note goes, and a book brought back
        // is sent again (embre, 18 December: 22 deleted books "waiting" for good).
        let deleted: Vec<String> = self
            .conn
            .prepare("SELECT id, format FROM books WHERE deleted_at IS NOT NULL")?
            .query_map([], |r| Ok(crate::ids::cloud_book_path(&r.get::<_, String>(0)?, &r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        if !deleted.is_empty() {
            // A copy found to be corrupt ('wrong') keeps its mark, so a book
            // restored from the bin has it replaced, not taken as uploaded.
            let mut forget = self
                .conn
                .prepare(&format!("DELETE FROM {} WHERE path = ?1 AND confirmed_at IS NULL AND confirmed_how IS NOT 'wrong'", lane.files_table()))?;
            for path in &deleted {
                forget.execute(params![path])?;
            }
        }
        let sql = format!(
            "SELECT path, uploaded_at, COALESCE(confirmed_how IN ('differs', 'wrong'), 0) FROM {} WHERE uploaded_at IS NOT NULL AND confirmed_at IS NULL AND path LIKE 'books/%' ORDER BY path",
            lane.files_table()
        );
        let deleted: std::collections::HashSet<String> = deleted.into_iter().collect();
        let all: Vec<(String, String, bool)> = self.conn.prepare(&sql)?.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?.collect::<rusqlite::Result<_>>()?;
        Ok(all.into_iter().filter(|(path, ..)| !deleted.contains(path)).collect())
    }

    /// Marks files the place is now known to have.
    fn confirm_files(&mut self, lane: Lane, files: &[(&str, &str)]) -> Result<()> {
        let now = crate::time::now_utc();
        let tx = self.conn.transaction()?;
        {
            let mut confirm = tx.prepare(&format!(
                "UPDATE {} SET confirmed_at = ?2, confirmed_how = ?3 WHERE path = ?1 AND uploaded_at IS NOT NULL",
                lane.files_table()
            ))?;
            for (path, how) in files {
                confirm.execute(params![path, now, how])?;
            }
        }
        tx.commit()?;
        Ok(())
    }

    /// Whether any file in `lane`'s place was found to be in a plain folder.
    fn plain_folder(&self, lane: Lane) -> Result<bool> {
        let sql = format!("SELECT EXISTS (SELECT 1 FROM {} WHERE confirmed_how = 'folder')", lane.files_table());
        Ok(self.conn.query_row(&sql, [], |r| r.get(0))?)
    }

    /// Each place's files still waiting to be confirmed, as the last sync left them.
    pub fn uploads_waiting(&self) -> Result<Vec<UploadsWaiting>> {
        let mut out = Vec::new();
        for lane in [Lane::Main, Lane::Also] {
            if self.lane_place(lane)?.is_none() {
                continue;
            }
            if let Some(saved) = self.setting(uploads_key(lane))? {
                if let Ok(waiting) = serde_json::from_str::<UploadsWaiting>(&saved) {
                    out.push(waiting);
                }
            }
        }
        Ok(out)
    }

    /// The book files this device's record says it sent to `lane`'s place,
    /// with the size of the copy here where there is one.
    fn recorded_sent(&self, lane: Lane) -> Result<HashMap<String, Option<u64>>> {
        let sql = format!("SELECT path FROM {} WHERE uploaded_at IS NOT NULL AND path LIKE 'books/%'", lane.files_table());
        let paths = self.conn.prepare(&sql)?.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<Vec<_>>>()?;
        // The copy here, by the name it has in the cloud.
        let here: HashMap<String, String> = self
            .conn
            .prepare("SELECT b.id, b.format, lf.path FROM books b JOIN local_files lf ON lf.book_id = b.id WHERE lf.path IS NOT NULL")?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?
            .filter_map(|row| row.ok())
            .map(|(id, format, path)| (crate::ids::cloud_book_path(&id, &format), path))
            .collect();
        Ok(paths
            .into_iter()
            .map(|path| {
                let size = here.get(&path).and_then(|p| std::fs::metadata(p).ok()).filter(|m| m.is_file()).map(|m| m.len());
                (path, size)
            })
            .collect())
    }
}

/// Compares a listing with the record of what was sent.
pub fn compare(listed: &[(String, Option<u64>)], recorded: &HashMap<String, Option<u64>>, took: Duration) -> Inventory {
    let there: HashMap<String, Option<u64>> = listed.iter().map(|(name, bytes)| (format!("{FOLDER}{name}"), *bytes)).collect();
    let mut missing: Vec<String> = recorded.keys().filter(|path| !there.contains_key(*path)).cloned().collect();
    missing.sort();
    let mut size_differs: Vec<String> = recorded
        .iter()
        .filter_map(|(path, here)| match (here, there.get(path)) {
            (Some(here), Some(Some(there))) if here != there => Some(path.clone()),
            _ => None,
        })
        .collect();
    size_differs.sort();
    let recorded_paths: HashSet<&String> = recorded.keys().collect();
    let unrecorded = there.keys().filter(|path| !recorded_paths.contains(path)).count();
    Inventory { listed: there.len(), recorded: recorded.len(), missing, unrecorded, size_differs, took, confirmed: 0, unconfirmed: 0, seen: 0 }
}

/// Whether this device's iCloud Drive folder only shows other devices' files
/// once iCloud's servers have them (iPhone and iPad; a computer's folder can
/// hold copies still waiting to go up).
const ICLOUD_SHOWS_ONLY_UPLOADED: bool = cfg!(target_os = "ios");

/// Lists `lane`'s place if it's due, keeps the listing and says how it
/// compares, for the log. Never fails the sync: a listing that doesn't
/// finish is noted and the last good one kept. None when not due.
pub(crate) fn take(
    lock: super::Lock,
    remote: &mut dyn Remote,
    lane: Lane,
    report: &SyncReport,
) -> Option<std::result::Result<Inventory, String>> {
    match lock().and_then(|l| l.inventory_due(lane, report.files_sent > 0)) {
        Ok(true) => {}
        Ok(false) => return None,
        Err(e) => return Some(Err(e.to_string())),
    }
    let started = Instant::now();
    let listed = match remote.list_sizes(FOLDER) {
        Ok(listed) => listed,
        Err(e) => {
            let problem = e.to_string();
            let _ = lock().and_then(|l| l.inventory_failed(lane, &problem));
            return Some(Err(format!("couldn't list the books folder, so the last listing is kept and marked out of date: {problem}")));
        }
    };
    let took = started.elapsed();
    let listed: Vec<(String, Option<u64>)> = listed.into_iter().filter(|(name, _)| !name.is_empty() && !name.ends_with('/')).collect();
    let outcome = lock().and_then(|mut l| {
        l.keep_inventory(lane, &listed)?;
        let recorded = l.recorded_sent(lane)?;
        // A synced folder's listing is only the copy on this computer.
        let by_listing = !matches!(l.lane_place(lane)?, Some(Provider::Folder { .. }));
        let counts = l.confirm_from_listing(lane, &listed, &recorded, by_listing)?;
        let mut seen = 0;
        if by_listing {
            // Every book the service lists, whichever device sent it, goes on
            // the Location list, so a new device knows what's there (audit, 17 December).
            l.place_holds_listed(lane, &listed)?;
        } else if ICLOUD_SHOWS_ONLY_UPLOADED && matches!(l.lane_place(lane)?, Some(Provider::Folder { ref service, .. }) if service == "icloud") {
            // On an iPhone or iPad, iCloud Drive only shows another device's
            // file once its servers have it: those count for every device.
            seen = l.place_holds_seen(lane, &listed)?;
        }
        Ok((recorded, counts, seen))
    });
    Some(match outcome {
        Ok((recorded, (confirmed, unconfirmed), seen)) => Ok(Inventory { confirmed, unconfirmed, seen, ..compare(&listed, &recorded, took) }),
        Err(e) => Err(e.to_string()),
    })
}

/// Once a sync, for every place: asks a synced folder's cloud app about the
/// book files still waiting (only those), confirms the ones it has, and
/// counts what's left for Sync to show. A line for the log when something's
/// waiting or was just confirmed.
pub(crate) fn check_uploads(lock: super::Lock, lane: Lane) -> Result<Option<String>> {
    let (place, waiting) = {
        let l = lock()?;
        let Some(place) = l.lane_place(lane)? else { return Ok(None) };
        (place, l.waiting_files(lane)?)
    };
    let name = super::holdings::place_name_of(&place).unwrap_or_else(|| "The sync place".into());
    let synced_folder = matches!(place, Provider::Folder { .. });
    // Only a folder the person chose as their own can be a plain folder. One
    // chosen as iCloud, Dropbox, Google Drive, OneDrive or MEGA that its app
    // doesn't answer for (Google Drive's and MEGA's apps on Windows don't)
    // can't be told apart from one still uploading, so its copies are kept.
    let own_folder = matches!(&place, Provider::Folder { service, .. } if service == "custom");
    let mut can_check = true;
    let mut still: Vec<&(String, String, bool)> = waiting.iter().collect();
    let mut newly = 0;
    // What the cloud app said of each, for the log: uploaded, waiting,
    // couldn't say, or held back because the listing found it missing or at
    // another size (embre, 18 December: none confirmed for a day and a half).
    let (mut said_waiting, mut said_unknown, mut held_back) = (0, 0, 0);
    // Each file still waiting and why, for the device's note in the folder.
    let mut why: HashMap<&str, &'static str> = HashMap::new();
    let started = Instant::now();
    if synced_folder && !waiting.is_empty() {
        // Asked with the library unlocked: thousands of files can take a while.
        let answers = folder_root(&place).and_then(|root| {
            let paths: Vec<std::path::PathBuf> =
                waiting.iter().map(|(path, _, _)| path.split('/').filter(|p| !p.is_empty() && *p != "..").fold(root.clone(), |acc, p| acc.join(p))).collect();
            super::files::upload_states(&paths)
        });
        match answers {
            None => can_check = false,
            Some(answers) => {
                let mut confirmed: Vec<(&str, &str)> = Vec::new();
                still.clear();
                for (file, answer) in waiting.iter().zip(answers) {
                    let answer = match answer {
                        UploadState::NotCloud if !own_folder => {
                            can_check = false;
                            UploadState::Unknown
                        }
                        other => other,
                    };
                    match answer {
                        // The listing found this one missing or at another size.
                        _ if file.2 => {
                            held_back += 1;
                            why.insert(file.0.as_str(), "the listing found it missing or a different size");
                            still.push(file)
                        }
                        UploadState::Uploaded => confirmed.push((file.0.as_str(), "uploaded")),
                        UploadState::NotCloud => confirmed.push((file.0.as_str(), "folder")),
                        UploadState::Waiting => {
                            said_waiting += 1;
                            why.insert(file.0.as_str(), "still uploading");
                            still.push(file)
                        }
                        UploadState::Unknown => {
                            said_unknown += 1;
                            why.insert(file.0.as_str(), "couldn't say");
                            still.push(file)
                        }
                    }
                }
                newly = confirmed.len();
                if newly > 0 {
                    lock()?.confirm_files(lane, &confirmed)?;
                }
            }
        }
    }
    let took = started.elapsed();
    // Left even when the cloud app can't answer for the folder: what it
    // says (or that it said nothing) is the point of the note.
    if synced_folder {
        if let Some(root) = folder_root(&place) {
            let _ = leave_uploads_note(lock, &root, &name, &still, &why);
        }
    }
    let since = (chrono::Utc::now() - chrono::Duration::hours(STUCK_AFTER_HOURS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
    let stuck = still.iter().filter(|(_, at, _)| *at < since).count();
    let l = lock()?;
    let status = UploadsWaiting {
        place: name.clone(),
        synced_folder,
        plain_folder: synced_folder && l.plain_folder(lane)?,
        waiting: still.len() as u32,
        stuck: stuck as u32,
        can_check: !synced_folder || can_check,
    };
    l.set_setting(uploads_key(lane), &serde_json::to_string(&status)?)?;
    if newly == 0 && still.is_empty() {
        return Ok(None);
    }
    let mut line = format!("{name}: {} book files copied and not confirmed yet", still.len());
    if stuck > 0 {
        line.push_str(&format!(", {stuck} of them copied over a day ago"));
    }
    if synced_folder {
        if can_check {
            line.push_str(&format!(
                "; asked its cloud app about {} in {:.1} s, {newly} confirmed ({said_waiting} still uploading, {said_unknown} it couldn't say, {held_back} the listing found missing or a different size)",
                waiting.len(),
                took.as_secs_f64()
            ));
            let note = super::files::take_upload_note();
            if !note.is_empty() {
                line.push_str(&format!("; {note}"));
            }
        } else {
            line.push_str("; this device can't ask the folder's cloud app, so they stay waiting and the copies here are kept");
        }
    }
    Ok(Some(line))
}

/// The last note this device left, so an unchanged one isn't written again.
static LAST_NOTE: std::sync::Mutex<Option<HashMap<std::path::PathBuf, String>>> = std::sync::Mutex::new(None);

/// Leaves a small note in the sync folder (`diagnostics/<device>-uploads.json`)
/// naming each book file this device is still waiting on, why, and
/// everything the cloud app says about it, so a phone with no log can be
/// read from a computer (embre, 19 December). Written only when it changes.
fn leave_uploads_note(
    lock: super::Lock,
    root: &std::path::Path,
    place: &str,
    still: &[&(String, String, bool)],
    why: &HashMap<&str, &'static str>,
) -> Result<()> {
    let (device, titles) = {
        let l = lock()?;
        let device = l.device_id()?;
        let wanted: HashSet<&str> = still.iter().map(|(path, ..)| path.as_str()).collect();
        let mut titles = HashMap::new();
        if !wanted.is_empty() {
            let mut q = l.conn.prepare("SELECT id, format, title, deleted_at IS NOT NULL FROM books")?;
            let rows = q.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, bool>(3)?)))?;
            for row in rows.flatten() {
                let path = crate::ids::cloud_book_path(&row.0, &row.1);
                if wanted.contains(path.as_str()) {
                    titles.insert(path, (row.2, row.3));
                }
            }
        }
        (device, titles)
    };
    let paths: Vec<std::path::PathBuf> =
        still.iter().map(|(path, ..)| path.split('/').filter(|p| !p.is_empty() && *p != "..").fold(root.to_path_buf(), |acc, p| acc.join(p))).collect();
    let details = super::files::upload_details(&paths);
    let files: Vec<serde_json::Value> = still
        .iter()
        .enumerate()
        .map(|(i, (path, copied, _))| {
            let (title, deleted) = titles.get(path).cloned().map(|(t, d)| (Some(t), d)).unwrap_or((None, false));
            serde_json::json!({
                "path": path,
                "title": title,
                "bookDeleted": deleted,
                "copiedAt": copied,
                "why": why.get(path.as_str()).copied().unwrap_or("not asked"),
                "cloudApp": details.as_ref().and_then(|d| d.get(i)).cloned(),
            })
        })
        .collect();
    let body = serde_json::json!({ "device": device, "version": env!("CARGO_PKG_VERSION"), "place": place, "waiting": files });
    let text = serde_json::to_string_pretty(&body)?;
    let folder = root.join("diagnostics");
    let file = folder.join(format!("{device}-uploads.json"));
    // Per folder: an unchanged note in one place mustn't stop another's.
    if LAST_NOTE.lock().map(|last| last.as_ref().and_then(|m| m.get(&file)) == Some(&text)).unwrap_or(false) {
        return Ok(());
    }
    std::fs::create_dir_all(&folder)?;
    let stamped = serde_json::json!({ "writtenAt": crate::time::now_utc(), "note": body });
    std::fs::write(&file, serde_json::to_string_pretty(&stamped)?)?;
    if let Ok(mut last) = LAST_NOTE.lock() {
        last.get_or_insert_with(HashMap::new).insert(file, text);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rec(list: &[(&str, Option<u64>)]) -> HashMap<String, Option<u64>> {
        list.iter().map(|(p, b)| (p.to_string(), *b)).collect()
    }

    #[test]
    fn a_listing_is_compared_with_what_was_sent() {
        let listed = vec![("a.epub".to_string(), Some(10)), ("b.epub".to_string(), Some(20)), ("c.epub".to_string(), None)];
        let recorded = rec(&[("books/a.epub", Some(10)), ("books/b.epub", Some(25)), ("books/d.epub", Some(5)), ("books/c.epub", Some(3))]);
        let found = compare(&listed, &recorded, Duration::from_millis(1500));
        assert_eq!(found.listed, 3);
        assert_eq!(found.recorded, 4);
        assert_eq!(found.missing, ["books/d.epub"]);
        // An unknown size there (c) is never counted as different.
        assert_eq!(found.size_differs, ["books/b.epub"]);
        assert_eq!(found.unrecorded, 0);
        let note = found.note();
        assert!(note.contains("listed 3 book files in 1.5 s"), "{note}");
        assert!(note.contains("Not there: books/d.epub"), "{note}");
    }

    #[test]
    fn long_lists_are_cut_short_in_the_log() {
        let recorded: HashMap<String, Option<u64>> = (0..8).map(|i| (format!("books/{i}.epub"), None)).collect();
        let found = compare(&[("x.epub".to_string(), None)], &recorded, Duration::ZERO);
        assert_eq!(found.unrecorded, 1);
        assert!(found.note().contains("and 3 more"), "{}", found.note());
    }
}
