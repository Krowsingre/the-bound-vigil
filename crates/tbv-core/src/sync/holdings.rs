//! Where each book is downloaded. Every device notes which books it has the
//! file of, and which ones it knows its sync places hold, in `book_holders`;
//! those rows travel like any other change, so each device can say where a
//! book is (Book details), and tidying keeps what a phone has.
//!
//! A phone also keeps two lists of its own: books it fetched just to open
//! them (`phone_visits`), removed again after a while unless kept, and covers
//! it fetched when they were shown (`cover_cache`), the oldest let go once
//! they take up more than a set size.

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Mutex;

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use super::{fetch, Lane, Provider, Remote};
use crate::error::{Error, Result};
use crate::ids::book_id_hex;
use crate::library::Library;
use crate::time::now_utc;

/// SQL: whether book `b` is in the cloud, by the synced Location list: one of
/// this device's sync places holds it (whichever device found that out), or
/// this device sent or fetched it and the place confirmed it.
#[macro_export]
#[doc(hidden)]
macro_rules! in_cloud_sql {
    () => {
        "(EXISTS (SELECT 1 FROM book_holders h WHERE h.book_id = b.id AND h.held = 1
      AND h.device_id IN (SELECT j.value FROM json_each(COALESCE((SELECT value FROM device_settings WHERE key = 'holdings.places'), '[]')) j))
    OR EXISTS (SELECT 1 FROM sync_files sf WHERE sf.confirmed_at IS NOT NULL
      AND sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format)
    OR EXISTS (SELECT 1 FROM sync_files_also sf WHERE sf.confirmed_at IS NOT NULL
      AND sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format))"
    };
}
pub(crate) const IN_CLOUD: &str = crate::in_cloud_sql!();

/// When places' copies began to be confirmed (0.251.12): a "held" mark
/// written since then came from a confirmation, not from a copy alone.
const CONFIRMING_SINCE: &str = "2026-12-16T00:00:00.000Z";

/// How much room covers fetched on a phone may take: about 200 MB.
pub const COVER_CACHE_BYTES: u64 = 200 * 1024 * 1024;

/// Whether this device fetches covers only when they're shown, rather than
/// every cover at each sync: a phone, where room is short.
pub fn covers_on_view() -> bool {
    cfg!(any(target_os = "ios", target_os = "android"))
}

/// What kind of device this is, as other devices list it.
pub fn device_kind() -> &'static str {
    if cfg!(any(target_os = "ios", target_os = "android")) {
        "phone"
    } else {
        "computer"
    }
}

/// A place a book's file is.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookLocation {
    /// "Embre's iPhone", "iCloud Drive".
    pub name: String,
    /// "computer", "phone" or "place" (a sync place).
    pub kind: String,
    /// This device.
    pub here: bool,
    /// Fetched here only to open it, so removed again after a while unless kept.
    pub temporary: bool,
}

/// A sync place's name for people.
pub(crate) fn place_name_of(provider: &Provider) -> Option<String> {
    place_of(provider).map(|(_, name)| name)
}

/// A sync place as `book_holders` names it, with its name for people.
fn place_of(provider: &Provider) -> Option<(String, String)> {
    let (key, name) = match provider {
        Provider::Supabase => ("supabase".to_string(), "Supabase".to_string()),
        Provider::Folder { service, .. } => {
            let name = match service.as_str() {
                "icloud" => "iCloud Drive",
                "dropbox" => "Dropbox",
                "gdrive" | "google" => "Google Drive",
                "onedrive" => "OneDrive",
                "mega" => "MEGA",
                _ => "Your synced folder",
            };
            (service.clone(), name.to_string())
        }
        Provider::WebDav(_) => ("webdav".to_string(), "Your WebDAV server".to_string()),
        Provider::Cloud(account) => {
            let key = account.service.key();
            let name = match key {
                "dropbox" => "Dropbox",
                "google" => "Google Drive",
                _ => "OneDrive",
            };
            // The same service as a synced folder of it.
            (if key == "google" { "gdrive".to_string() } else { key.to_string() }, name.to_string())
        }
        Provider::Off => return None,
    };
    Some((format!("place:{key}"), name))
}

impl Library {
    /// This device's sync places, with the place each one is.
    pub(crate) fn places(&self) -> Result<Vec<(Lane, String, String)>> {
        let mut out = Vec::new();
        for (lane, provider) in [(Lane::Main, Some(self.sync_provider()?)), (Lane::Also, self.sync_also()?)] {
            if let Some((id, name)) = provider.as_ref().and_then(place_of) {
                out.push((lane, id, name));
            }
        }
        Ok(out)
    }

    fn name_holder(&self, id: &str, name: &str, kind: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO devices (device_id, name, kind, updated_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (device_id) DO UPDATE SET name = excluded.name, kind = excluded.kind, updated_at = excluded.updated_at
             WHERE name != excluded.name OR kind != excluded.kind",
            params![id, name, kind, now_utc()],
        )?;
        Ok(())
    }

    /// Notes which books this device has the file of, and which ones its
    /// sync places are known to hold, for the other devices. Only rows that
    /// changed are written, so syncing sends just those. A place is only
    /// ever marked as holding a book here: it's marked as not holding one
    /// when tidying takes the copy away (`place_dropped`), since another
    /// device may have sent it there.
    /// `note_book_holdings` for opening TBV and coming back to it: only once
    /// this device has a place in sync, so a fresh install can still take back
    /// what an earlier one remembered (remember.rs). True when the list changed.
    pub fn note_downloads(&self) -> Result<bool> {
        if self.setting("sync.device_id")?.is_none() {
            return Ok(false);
        }
        self.note_book_holdings()
    }

    pub fn note_book_holdings(&self) -> Result<bool> {
        let me = self.device_id()?;
        self.name_holder(&me, &self.device_name()?, device_kind())?;
        let files: Vec<(String, String)> = self
            .conn
            .prepare(
                "SELECT lf.book_id, lf.path FROM local_files lf JOIN books b ON b.id = lf.book_id
                 WHERE lf.path IS NOT NULL AND b.deleted_at IS NULL",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        // One look at TBV's book folder, rather than a look on disk for every
        // book (embre, 4 December); a book kept somewhere else is looked for itself.
        let folder = &self.paths.books_dir;
        let in_folder: HashSet<std::ffi::OsString> =
            fs::read_dir(folder).map(|entries| entries.flatten().map(|e| e.file_name()).collect()).unwrap_or_default();
        let here: HashSet<String> = files
            .into_iter()
            .filter(|(_, path)| {
                let path = Path::new(path);
                match (path.parent(), path.file_name()) {
                    (Some(parent), Some(name)) if parent == folder.as_path() => in_folder.contains(name),
                    _ => path.exists(),
                }
            })
            .map(|(id, _)| id)
            .collect();
        let before: HashMap<String, bool> = self
            .conn
            .prepare("SELECT book_id, held FROM book_holders WHERE device_id = ?1")?
            .query_map(params![me], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let now = now_utc();
        let mut changed = false;
        let tx = self.conn.unchecked_transaction()?;
        for id in here.iter().filter(|id| before.get(*id) != Some(&true)) {
            changed = true;
            tx.execute(
                "INSERT INTO book_holders (device_id, book_id, held, updated_at) VALUES (?1, ?2, 1, ?3)
                 ON CONFLICT (device_id, book_id) DO UPDATE SET held = 1, updated_at = excluded.updated_at",
                params![me, id, now],
            )?;
        }
        for (id, _) in before.iter().filter(|(id, held)| **held && !here.contains(*id)) {
            changed = true;
            tx.execute("UPDATE book_holders SET held = 0, updated_at = ?3 WHERE device_id = ?1 AND book_id = ?2", params![me, id, now])?;
        }
        // From now on the filters read the list (browse.rs HELD_HERE).
        tx.execute(
            "INSERT INTO device_settings (key, value) VALUES ('holdings.noted', '1') ON CONFLICT (key) DO NOTHING",
            [],
        )?;
        tx.commit()?;
        self.note_places()?;
        for (lane, id, name) in self.places()? {
            self.conn.execute(
                &format!(
                    "INSERT INTO book_holders (device_id, book_id, held, updated_at)
                     SELECT ?1, b.id, 1, ?2 FROM books b
                     WHERE b.deleted_at IS NULL AND EXISTS (SELECT 1 FROM {} sf WHERE sf.confirmed_at IS NOT NULL
                       AND sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format)
                     ON CONFLICT (device_id, book_id) DO UPDATE SET held = 1, updated_at = excluded.updated_at WHERE held != 1",
                    lane.files_table()
                ),
                params![id, now],
            )?;
            // One this device copied there that the place hasn't confirmed
            // (or no longer does) isn't held there, whatever an earlier
            // version noted from the copy alone (sync step 2). Only a mark
            // from before confirming began: one since then is another
            // device's confirmation (a phone that asked iCloud), and taking
            // it away greyed out Remove download and sent the mark back and
            // forth at every sync (embre, 18 December). A copy the listing
            // found missing or at another size, or whose fingerprint wasn't
            // the book's, isn't held there whoever marked it, and its byte
            // check no longer counts.
            let disproved = format!(
                "SELECT b.id FROM books b JOIN {} sf ON sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format
                 WHERE sf.confirmed_at IS NULL AND sf.confirmed_how IN ('differs', 'wrong')",
                lane.files_table()
            );
            self.conn.execute(&format!("DELETE FROM verified_copies WHERE book_id IN ({disproved})"), [])?;
            self.conn.execute(
                &format!(
                    "UPDATE book_holders SET held = 0, updated_at = ?2 WHERE device_id = ?1 AND held = 1
                     AND (book_id IN ({disproved}) OR (updated_at < '{CONFIRMING_SINCE}'
                     AND book_id IN (SELECT b.id FROM books b JOIN {} sf
                       ON sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format
                       WHERE sf.uploaded_at IS NOT NULL AND sf.confirmed_at IS NULL)))",
                    lane.files_table()
                ),
                params![id, now],
            )?;
            // A place is named once it's known to hold something.
            let holds: bool = self.conn.query_row("SELECT EXISTS (SELECT 1 FROM book_holders WHERE device_id = ?1)", params![id], |r| r.get(0))?;
            if holds {
                self.name_holder(&id, &name, "place")?;
            }
        }
        Ok(changed)
    }

    /// Keeps this device's place ids where SQL can read them, so "in the
    /// cloud" (home.rs, `file_in_cloud`) goes by the synced Location list.
    pub(crate) fn note_places(&self) -> Result<()> {
        let ids: Vec<String> = self.places()?.into_iter().map(|(_, id, _)| id).collect();
        self.conn.execute(
            "INSERT INTO device_settings (key, value) VALUES ('holdings.places', ?1)
             ON CONFLICT (key) DO UPDATE SET value = excluded.value WHERE value != excluded.value",
            params![serde_json::to_string(&ids)?],
        )?;
        Ok(())
    }

    /// After a whole listing of a service's books folder (never a synced
    /// folder, whose listing is only this computer's copy): the place holds
    /// the books listed at their size, and no others, whichever device sent
    /// them. Only rows that change are written. Returns (held, not held).
    pub(crate) fn place_holds_listed(&self, lane: Lane, listed: &[(String, Option<u64>)]) -> Result<(usize, usize)> {
        let Some((_, place, name)) = self.places()?.into_iter().find(|(l, ..)| *l == lane) else { return Ok((0, 0)) };
        let there: HashMap<String, Option<u64>> =
            listed.iter().map(|(file, bytes)| (super::cloud_file_key(file), *bytes)).collect();
        let books: Vec<(String, String, i64, Option<bool>)> = self
            .conn
            .prepare(
                "SELECT b.id, b.format, b.file_size, h.held FROM books b
                 LEFT JOIN book_holders h ON h.book_id = b.id AND h.device_id = ?1
                 WHERE b.deleted_at IS NULL",
            )?
            .query_map(params![place], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))?
            .collect::<rusqlite::Result<_>>()?;
        // Copies found not to be the book stay off the list until replaced.
        let wrong: HashSet<String> = self
            .conn
            .prepare(&format!("SELECT path FROM {} WHERE confirmed_how = 'wrong'", lane.files_table()))?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|p| p.map(|p| super::cloud_file_key(&p)))
            .collect::<rusqlite::Result<_>>()?;
        let now = now_utc();
        let (mut held, mut gone) = (0, 0);
        let tx = self.conn.unchecked_transaction()?;
        for (id, format, size, was) in books {
            let key = format!("{}.{}", crate::ids::cloud_name(&id), format.to_ascii_lowercase());
            let has = match there.get(&key) {
                _ if wrong.contains(&key) => false,
                None => false,
                Some(Some(bytes)) => *bytes == size as u64,
                Some(None) => true,
            };
            if has && was != Some(true) {
                held += 1;
                tx.execute(
                    "INSERT INTO book_holders (device_id, book_id, held, updated_at) VALUES (?1, ?2, 1, ?3)
                     ON CONFLICT (device_id, book_id) DO UPDATE SET held = 1, updated_at = excluded.updated_at",
                    params![place, id, now],
                )?;
            } else if !has && was == Some(true) {
                gone += 1;
                tx.execute("UPDATE book_holders SET held = 0, updated_at = ?3 WHERE device_id = ?1 AND book_id = ?2", params![place, id, now])?;
            }
        }
        tx.commit()?;
        if held > 0 {
            self.name_holder(&place, &name, "place")?;
        }
        Ok((held, gone))
    }

    /// After a whole listing of an iCloud Drive folder on an iPhone or iPad:
    /// iCloud only shows a device a file another device put there once its
    /// servers have it, so every book listed at its size is held there,
    /// whichever device sent it. The only exceptions are this device's own
    /// copies that iCloud hasn't said are uploaded yet. Marks are only ever
    /// added: a book missing from the listing may just not have arrived yet
    /// (embre, 18 December: the computer's check said waiting for books
    /// Explorer showed as uploaded). Returns how many were newly marked.
    pub(crate) fn place_holds_seen(&self, lane: Lane, listed: &[(String, Option<u64>)]) -> Result<usize> {
        let Some((_, place, name)) = self.places()?.into_iter().find(|(l, ..)| *l == lane) else { return Ok(0) };
        let there: HashMap<String, Option<u64>> =
            listed.iter().map(|(file, bytes)| (super::cloud_file_key(file), *bytes)).collect();
        let books: Vec<(String, String, i64)> = self
            .conn
            .prepare(
                "SELECT b.id, b.format, b.file_size FROM books b
                 WHERE b.deleted_at IS NULL
                   AND NOT EXISTS (SELECT 1 FROM book_holders h WHERE h.book_id = b.id AND h.device_id = ?1 AND h.held = 1)",
            )?
            .query_map(params![place], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        // This device's own copies not confirmed yet (or found wrong or
        // different) may be sitting here without having gone up.
        let own: HashSet<String> = self
            .conn
            .prepare(&format!(
                "SELECT path FROM {} WHERE (uploaded_at IS NOT NULL AND confirmed_at IS NULL) OR confirmed_how IN ('wrong', 'differs')",
                lane.files_table()
            ))?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|p| p.map(|p| super::cloud_file_key(&p)))
            .collect::<rusqlite::Result<_>>()?;
        let now = now_utc();
        let mut held = 0;
        let tx = self.conn.unchecked_transaction()?;
        for (id, format, size) in books {
            let key = format!("{}.{}", crate::ids::cloud_name(&id), format.to_ascii_lowercase());
            let has = match there.get(&key) {
                _ if own.contains(&key) => false,
                None => false,
                Some(Some(bytes)) => *bytes == size as u64,
                Some(None) => true,
            };
            if has {
                held += 1;
                tx.execute(
                    "INSERT INTO book_holders (device_id, book_id, held, updated_at) VALUES (?1, ?2, 1, ?3)
                     ON CONFLICT (device_id, book_id) DO UPDATE SET held = 1, updated_at = excluded.updated_at",
                    params![place, id, now],
                )?;
            }
        }
        tx.commit()?;
        if held > 0 {
            self.name_holder(&place, &name, "place")?;
        }
        Ok(held)
    }

    /// Tidying took these copies out of the place synced as `lane`.
    pub(crate) fn place_dropped(&self, paths: &[String], lane: Lane) -> Result<()> {
        let Some((_, id, _)) = self.places()?.into_iter().find(|(l, ..)| *l == lane) else { return Ok(()) };
        let now = now_utc();
        for path in paths.iter().filter(|p| p.starts_with("books/")) {
            self.conn.execute(
                "UPDATE book_holders SET held = 0, updated_at = ?3 WHERE device_id = ?1 AND held = 1
                 AND book_id IN (SELECT id FROM books WHERE 'books/' || substr(id, 8, 16) || '.' || format = ?2)",
                params![id, format!("books/{}", super::cloud_file_key(path)), now],
            )?;
        }
        Ok(())
    }

    /// The books a phone has downloaded, by their names in the cloud.
    pub(crate) fn books_on_phones(&self) -> Result<HashSet<String>> {
        Ok(self
            .conn
            .prepare(
                "SELECT h.book_id FROM book_holders h JOIN devices d ON d.device_id = h.device_id
                 WHERE h.held = 1 AND d.kind = 'phone'",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|id| id.map(|id| crate::ids::cloud_name(&id).to_string()))
            .collect::<rusqlite::Result<_>>()?)
    }

    /// Everywhere a book's file is, this device first, then other devices,
    /// then sync places.
    pub fn book_locations(&self, book_id: &str) -> Result<Vec<BookLocation>> {
        let me = self.device_id()?;
        let mut out = Vec::new();
        if self.has_local_file(&book_id.to_string())? {
            let temporary: bool = self.conn.query_row("SELECT EXISTS (SELECT 1 FROM phone_visits WHERE book_id = ?1)", params![book_id], |r| r.get(0))?;
            out.push(BookLocation { name: self.device_name()?, kind: device_kind().into(), here: true, temporary });
        }
        let others: Vec<(String, String)> = self
            .conn
            .prepare(
                "SELECT d.name, d.kind FROM book_holders h JOIN devices d ON d.device_id = h.device_id
                 WHERE h.book_id = ?1 AND h.held = 1 AND h.device_id != ?2
                 ORDER BY d.kind = 'place', d.name COLLATE NOCASE",
            )?
            .query_map(params![book_id, me], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (name, kind) in others {
            out.push(BookLocation { name, kind, here: false, temporary: false });
        }
        // What this device knows of its own places, before any row says so.
        if let Some(path) = self.cloud_book_path(book_id)? {
            for (lane, _, name) in self.places()? {
                let sent: bool = self.conn.query_row(
                    &format!("SELECT EXISTS (SELECT 1 FROM {} WHERE path = ?1 AND confirmed_at IS NOT NULL)", lane.files_table()),
                    params![path],
                    |r| r.get(0),
                )?;
                if sent && !out.iter().any(|l| l.kind == "place" && l.name == name) {
                    out.push(BookLocation { name, kind: "place".into(), here: false, temporary: false });
                }
            }
        }
        Ok(out)
    }

    /// The cover this device has for a book, if any.
    pub fn cover_here(&self, book_id: &str) -> Result<Option<String>> {
        self.cover_of(&book_id.to_string())
    }

    /// This phone fetched a book just to open it.
    pub fn note_visit(&self, book_id: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO phone_visits (book_id, fetched_at) VALUES (?1, ?2) ON CONFLICT (book_id) DO NOTHING",
            params![book_id, now_utc()],
        )?;
        Ok(())
    }

    /// Keeps a downloaded book on this device for good, or lets it be
    /// removed again after a while like a book fetched just to open it.
    pub fn keep_download(&self, book_id: &str, keep: bool) -> Result<()> {
        if keep {
            self.conn.execute("DELETE FROM phone_visits WHERE book_id = ?1", params![book_id])?;
            Ok(())
        } else {
            self.note_visit(book_id)
        }
    }

    /// The books this phone fetched just to open that have gone unopened for `days`.
    pub fn old_visits(&self, days: u32) -> Result<Vec<String>> {
        let cutoff = (chrono::Utc::now() - chrono::Duration::days(days.into())).to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        Ok(self
            .conn
            .prepare(
                "SELECT v.book_id FROM phone_visits v LEFT JOIN books b ON b.id = v.book_id
                 WHERE MAX(v.fetched_at, COALESCE(b.last_opened_at, '')) < ?1",
            )?
            .query_map(params![cutoff], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// Removes the books this phone fetched just to open, once they've gone
    /// unopened for `days`. Their files stay in the cloud. Returns how many.
    pub fn drop_old_visits(&self, days: u32) -> Result<u32> {
        let old = self.old_visits(days)?;
        let mut dropped = 0;
        for book_id in old {
            // One whose cloud copy isn't known stays; the rest go.
            if self.remove_download(&book_id).is_ok() {
                dropped += 1;
            }
            self.conn.execute("DELETE FROM phone_visits WHERE book_id = ?1", params![book_id])?;
        }
        Ok(dropped)
    }

    /// A cover fetched when it was shown, kept until covers fill their room.
    pub(crate) fn cover_cached(&self, book_id: &str, bytes: u64) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO cover_cache (book_id, bytes, fetched_at) VALUES (?1, ?2, ?3)",
            params![book_id, bytes as i64, now_utc()],
        )?;
        Ok(())
    }

    /// Lets the oldest fetched covers go until they fit in `limit` bytes.
    /// They come back when they're shown again.
    pub(crate) fn trim_cover_cache(&self, limit: u64) -> Result<u32> {
        let cached: Vec<(String, i64)> = self
            .conn
            .prepare("SELECT book_id, bytes FROM cover_cache ORDER BY fetched_at DESC")?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut total = 0u64;
        let mut dropped = 0;
        for (book_id, bytes) in cached {
            total += bytes.max(0) as u64;
            if total <= limit {
                continue;
            }
            let cover: Option<String> =
                self.conn.query_row("SELECT cover_path FROM local_files WHERE book_id = ?1", params![book_id], |r| r.get(0)).optional()?.flatten();
            if let Some(cover) = cover {
                let _ = fs::remove_file(cover);
            }
            self.conn.execute("UPDATE local_files SET cover_path = NULL WHERE book_id = ?1", params![book_id])?;
            self.conn.execute("DELETE FROM cover_cache WHERE book_id = ?1", params![book_id])?;
            dropped += 1;
        }
        Ok(dropped)
    }

    /// Once, on a phone: counts the covers it already copied from the cloud
    /// as fetched, so they share the room with the rest. A cover only this
    /// phone has (a book added on it, not sent yet) is never counted.
    pub fn adopt_cover_cache(&self) -> Result<()> {
        const DONE: &str = "covers.cache_adopted";
        if self.setting(DONE)?.is_some() {
            return Ok(());
        }
        let rows: Vec<(String, String)> = self
            .conn
            .prepare(
                "SELECT lf.book_id, lf.cover_path FROM local_files lf
                 WHERE lf.cover_path IS NOT NULL
                   AND NOT EXISTS (SELECT 1 FROM cover_cache c WHERE c.book_id = lf.book_id)
                   AND EXISTS (SELECT 1 FROM (SELECT path, uploaded_at FROM sync_files UNION ALL SELECT path, uploaded_at FROM sync_files_also) sf
                     WHERE sf.uploaded_at IS NOT NULL AND sf.path LIKE 'covers/' || substr(lf.book_id, 8) || '.%')",
            )?
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        for (book_id, cover) in rows {
            let Ok(meta) = fs::metadata(&cover) else { continue };
            let at = meta.modified().ok().map(|m| chrono::DateTime::<chrono::Utc>::from(m).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)).unwrap_or_else(now_utc);
            self.conn.execute(
                "INSERT OR IGNORE INTO cover_cache (book_id, bytes, fetched_at) VALUES (?1, ?2, ?3)",
                params![book_id, meta.len() as i64, at],
            )?;
        }
        self.trim_cover_cache(COVER_CACHE_BYTES)?;
        self.put_setting(DONE, Some("1"))
    }
}

impl Library {
    /// On a phone, a cover another device replaced is let go, to come down
    /// afresh when it's next shown.
    pub(crate) fn drop_stale_covers(&self) -> Result<()> {
        for (_, book_id, cover) in self.stale_covers()? {
            let _ = fs::remove_file(cover);
            self.conn.execute("UPDATE local_files SET cover_path = NULL WHERE book_id = ?1", params![book_id])?;
            self.conn.execute("DELETE FROM cover_cache WHERE book_id = ?1", params![book_id])?;
            self.cover_stale(&book_id, false)?;
        }
        Ok(())
    }
}

/// Fetches a book's cover from the place synced as `lane` because it's
/// being shown: on a phone, kept with the other covers fetched that way; on
/// a computer, kept for good, so a new computer shows what's on screen
/// first while its sync brings the rest.
/// `in_cloud` is what's in the place's covers/ folder. None if the place
/// hasn't got one.
pub fn cover_on_view(library: &Mutex<Library>, remote: &mut dyn Remote, lane: Lane, in_cloud: &[String], book_id: &str) -> Result<Option<String>> {
    cover_on_view_as(library, remote, lane, in_cloud, book_id, covers_on_view())
}

/// As `cover_on_view`, as a phone (`phone`) or a computer would.
pub(crate) fn cover_on_view_as(
    library: &Mutex<Library>,
    remote: &mut dyn Remote,
    lane: Lane,
    in_cloud: &[String],
    book_id: &str,
    phone: bool,
) -> Result<Option<String>> {
    let lock = || library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()));
    let dir = {
        let library = lock()?;
        if let Some(cover) = library.cover_of(&book_id.to_string())? {
            return Ok(Some(cover));
        }
        library.paths.covers_dir.clone()
    };
    let hex = book_id_hex(book_id);
    let Some(name) = in_cloud.iter().find(|n| Path::new(n).file_stem().is_some_and(|s| s == hex)) else { return Ok(None) };
    let path = format!("covers/{name}");
    let local = dir.join(name);
    if !fetch(remote, &path, &local)? {
        return Ok(None);
    }
    let bytes = fs::metadata(&local).map(|m| m.len()).unwrap_or(0);
    let library = lock()?;
    library.lane_file_sent(&path, None, lane)?;
    library.set_cover(book_id, &local)?;
    // A phone keeps such covers in a room of their own; a computer keeps
    // every cover, as if its sync had brought it (sync step 6).
    if phone {
        library.cover_cached(book_id, bytes)?;
        library.trim_cover_cache(COVER_CACHE_BYTES)?;
    }
    Ok(Some(local.display().to_string()))
}
