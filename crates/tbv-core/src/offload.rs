//! Offload inactive (embre, 2 December): downloads left alone for a while are
//! removed from this device, to save room. Each stays in the library with its
//! file in the cloud, and comes down again when it's opened.
//!
//! An item counts as inactive from the last time it was read or listened to,
//! or from when it came onto this device if that's later (or it never was).
//! Only items whose file a sync place is known to hold are taken, only TBV's
//! own copies (a book kept in your own folder frees nothing), and never a
//! pinned one. Free up now takes every such item at once, whatever its age.

use std::fs;

use rusqlite::params;
use serde::{Deserialize, Serialize};

use crate::browse::kind_condition;
use crate::error::Result;
use crate::library::Library;
use crate::model::ItemKind;

/// What offloading did, or would do.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OffloadReport {
    pub count: u32,
    pub bytes: u64,
}

/// The choices in Attunement, kept with this device's app settings (`offload` in `app.settings`).
#[derive(Debug, Clone, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct OffloadSettings {
    pub on: bool,
    pub days: u32,
    pub ebooks: bool,
    pub documents: bool,
    pub audiobooks: bool,
}

impl OffloadSettings {
    pub fn kinds(&self) -> Vec<ItemKind> {
        [(self.ebooks, ItemKind::Books), (self.documents, ItemKind::Documents), (self.audiobooks, ItemKind::Audiobooks)]
            .into_iter()
            .filter_map(|(on, kind)| on.then_some(kind))
            .collect()
    }
}

impl Library {
    /// This device's Offload inactive choices.
    pub fn offload_settings(&self) -> Result<OffloadSettings> {
        let app: Option<serde_json::Value> = self.setting(crate::sync::APP_SETTINGS)?.and_then(|s| serde_json::from_str(&s).ok());
        Ok(app.and_then(|a| a.get("offload").cloned()).and_then(|o| serde_json::from_value(o).ok()).unwrap_or_default())
    }

    /// The background pass: offloads what's been idle long enough, when the switch is on.
    pub fn offload_if_on(&self) -> Result<OffloadReport> {
        // Copies of removed books that couldn't be erased before get another try.
        let _ = self.erase_leftover_copies();
        let settings = self.offload_settings()?;
        if !settings.on || settings.days == 0 {
            return Ok(OffloadReport::default());
        }
        self.offload_inactive(Some(settings.days), &settings.kinds(), false)
    }

    /// What the background pass would offload now, to check first.
    pub fn offload_if_on_candidates(&self) -> Result<Vec<String>> {
        let settings = self.offload_settings()?;
        if !settings.on || settings.days == 0 {
            return Ok(Vec::new());
        }
        self.offload_candidates(Some(settings.days), &settings.kinds())
    }

    /// Offloads the inactive downloads of these kinds: those idle for at
    /// least `days`, or all of them (`None`, Free up now). With `dry_run`,
    /// only says how many there are and how much room they take. Each one's
    /// cloud copy must have been checked byte for byte first
    /// (`offload_candidates`, then sync::verify); the rest stay.
    pub fn offload_inactive(&self, days: Option<u32>, kinds: &[ItemKind], dry_run: bool) -> Result<OffloadReport> {
        let mut report = OffloadReport::default();
        for (book_id, bytes) in self.offload_scan(days, kinds)? {
            if !dry_run {
                // One that can't be removed now (open elsewhere, or its cloud
                // copy not checked yet) stays, and the rest still go.
                if self.remove_download(&book_id).is_err() {
                    continue;
                }
                self.conn.execute("DELETE FROM phone_visits WHERE book_id = ?1", params![book_id])?;
            }
            report.count += 1;
            report.bytes += bytes;
        }
        Ok(report)
    }

    /// The books `offload_inactive` would remove, to check their cloud copies first.
    pub fn offload_candidates(&self, days: Option<u32>, kinds: &[ItemKind]) -> Result<Vec<String>> {
        Ok(self.offload_scan(days, kinds)?.into_iter().map(|(id, _)| id).collect())
    }

    fn offload_scan(&self, days: Option<u32>, kinds: &[ItemKind]) -> Result<Vec<(String, u64)>> {
        let mut out = Vec::new();
        if kinds.is_empty() {
            return Ok(out);
        }
        let of_kind = kinds.iter().map(|k| format!("({})", kind_condition(*k))).collect::<Vec<_>>().join(" OR ");
        let sql = format!(
            // A file kept together with another (same_as) follows its main book: opened and
            // pinned as that one is.
            "SELECT b.id, MAX(COALESCE(b.last_opened_at, ''), COALESCE(m.last_opened_at, '')), b.added_at
             FROM books b JOIN local_files lf ON lf.book_id = b.id LEFT JOIN books m ON m.id = b.same_as
             WHERE b.deleted_at IS NULL AND b.id <> ?1 AND b.pinned_at IS NULL AND m.pinned_at IS NULL AND lf.path IS NOT NULL AND ({of_kind})"
        );
        let rows: Vec<(String, Option<String>, Option<String>)> = self
            .conn
            .prepare(&sql)?
            .query_map([self.setting(crate::reader::BACKUP_BOOK)?.unwrap_or_default()], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let cutoff = days.map(|d| chrono::Utc::now() - chrono::Duration::days(d.into()));
        for (book_id, last_opened, added) in rows {
            let Some(copy) = self.own_copy(&book_id)? else { continue };
            let Ok(meta) = fs::metadata(&copy) else { continue };
            if let Some(cutoff) = cutoff {
                // On this device since: the file's own date, written when it came down. A
                // copy made on import can keep the original's older date, so the day it
                // was added counts too.
                let arrived = meta.modified().ok().map(chrono::DateTime::<chrono::Utc>::from);
                let time = |t: Option<&str>| t.filter(|t| !t.is_empty()).and_then(|t| chrono::DateTime::parse_from_rfc3339(t).ok()).map(|t| t.with_timezone(&chrono::Utc));
                let active = [arrived, time(last_opened.as_deref()), time(added.as_deref())].into_iter().flatten().max();
                if active.is_some_and(|t| t >= cutoff) {
                    continue;
                }
            }
            if !self.file_in_cloud(&book_id)? {
                continue;
            }
            out.push((book_id, meta.len()));
        }
        Ok(out)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;
    use crate::model::ImportResult;
    use std::time::{Duration, SystemTime};

    fn add(library: &mut Library, dir: &std::path::Path, file: &str, title: &str) -> String {
        let path = dir.join(format!("{file}.epub"));
        write_test_epub_with(&path, title, "Le Fanu", false, "");
        match library.import_files(&[path]).remove(0) {
            ImportResult::Imported { book_id, .. } => book_id,
            other => panic!("{other:?}"),
        }
    }

    fn in_cloud(library: &Library, id: &str) {
        let hex = crate::ids::cloud_name(id).to_string();
        library
            .conn
            .execute(
                "INSERT INTO sync_files (path, uploaded_at, confirmed_at, confirmed_how) VALUES (?1, '2026-10-17T00:00:00.000Z', '2026-10-17T00:00:00.000Z', 'listed')",
                params![format!("books/{hex}.epub")],
            )
            .unwrap();
        // And checked byte for byte (verify.rs).
        library.note_verified("lane:main", id, "test").unwrap();
    }

    fn age(library: &Library, id: &str, days: u64) {
        let copy = library.own_copy(id).unwrap().unwrap();
        let file = fs::File::options().write(true).open(copy).unwrap();
        file.set_modified(SystemTime::now() - Duration::from_secs(days * 86_400)).unwrap();
    }

    #[test]
    fn backup_book_is_device_local_and_survives_all_download_cleanup() {
        let (dir, mut library) = open_temp_library();
        let backup = add(&mut library, dir.path(), "safe", "Carmilla");
        let other = add(&mut library, dir.path(), "ordinary", "Dracula");
        for id in [&backup, &other] {
            in_cloud(&library, id);
            age(&library, id, 45);
            library.note_visit(id).unwrap();
        }
        assert_eq!(library.backup_book().unwrap(), None);
        library.set_backup_book(Some(&backup)).unwrap();
        assert_eq!(library.backup_book().unwrap().as_deref(), Some(backup.as_str()));
        assert!(library.set_backup_book(Some("not-in-archive")).is_err());
        assert!(library.remove_download(&backup).is_err());
        library.conn.execute("UPDATE phone_visits SET fetched_at = '2000-01-01T00:00:00.000Z'", []).unwrap();
        assert_eq!(library.drop_old_visits(14).unwrap(), 1);
        assert!(library.book_file(&other).is_err());
        assert!(library.set_backup_book(Some(&other)).is_err(), "cloud-only replacement fails");
        assert_eq!(library.offload_inactive(None, &[ItemKind::Books], false).unwrap().count, 0);
        assert_eq!(library.backup_book().unwrap().as_deref(), Some(backup.as_str()));
        assert!(library.book_file(&backup).is_ok());
        library.set_backup_book(None).unwrap();
        assert_eq!(library.backup_book().unwrap(), None);
        library.remove_download(&backup).unwrap();
    }

    #[test]
    fn only_idle_synced_unpinned_downloads_are_offloaded() {
        let (dir, mut library) = open_temp_library();
        let idle = add(&mut library, dir.path(), "a", "Carmilla");
        let recent = add(&mut library, dir.path(), "b", "Dracula");
        let opened = add(&mut library, dir.path(), "c", "Emma");
        let pinned = add(&mut library, dir.path(), "d", "Persuasion");
        let only_here = add(&mut library, dir.path(), "e", "Uncle Silas");
        for id in [&idle, &recent, &opened, &pinned] {
            in_cloud(&library, id);
        }
        for id in [&idle, &opened, &pinned, &only_here] {
            age(&library, id, 30);
        }
        let long_ago = "2020-01-01T00:00:00.000Z";
        library.conn.execute("UPDATE books SET added_at = ?1 WHERE id != ?2", params![long_ago, recent]).unwrap();
        // Read yesterday, so it's active even though it came down long ago.
        let yesterday = (chrono::Utc::now() - chrono::Duration::days(1)).to_rfc3339();
        library.conn.execute("UPDATE books SET last_opened_at = ?2 WHERE id = ?1", params![opened, yesterday]).unwrap();
        library.conn.execute("UPDATE books SET pinned_at = '2026-01-01T00:00:00Z' WHERE id = ?1", params![pinned]).unwrap();

        let books = [ItemKind::Books];
        assert_eq!(library.offload_inactive(Some(14), &[ItemKind::Audiobooks], false).unwrap().count, 0, "only the kinds ticked");
        let planned = library.offload_inactive(Some(14), &books, true).unwrap();
        assert_eq!(planned.count, 1);
        assert!(planned.bytes > 0);
        assert!(library.has_local_file(&idle).unwrap(), "a dry run removes nothing");
        assert_eq!(library.offload_inactive(Some(14), &books, false).unwrap().count, 1);
        assert!(!library.has_local_file(&idle).unwrap());
        for id in [&recent, &opened, &pinned, &only_here] {
            assert!(library.has_local_file(id).unwrap());
        }
        // The background pass follows the switch and the days chosen.
        assert_eq!(library.offload_if_on().unwrap().count, 0, "off to start with");
        // A file kept together with a pinned book, or one read lately, follows that book.
        let other = add(&mut library, dir.path(), "f", "Carmilla again");
        in_cloud(&library, &other);
        age(&library, &other, 30);
        library.conn.execute("UPDATE books SET same_as = ?2, added_at = '2020-01-01T00:00:00.000Z' WHERE id = ?1", params![other, pinned]).unwrap();
        assert_eq!(library.offload_inactive(None, &books, true).unwrap().count, 2, "not the pinned book's other file");
        library.conn.execute("UPDATE books SET same_as = ?2 WHERE id = ?1", params![other, opened]).unwrap();
        assert_eq!(library.offload_inactive(Some(14), &books, true).unwrap().count, 0, "read lately as the main book");
        library.conn.execute("UPDATE books SET same_as = NULL WHERE id = ?1", params![other]).unwrap();
        library.offload_inactive(None, &books, false).unwrap();
        // Free up now: every synced, unpinned download, whatever its age.
        assert!(!library.has_local_file(&opened).unwrap());
        assert!(library.has_local_file(&pinned).unwrap());
        assert!(library.has_local_file(&only_here).unwrap(), "this device has the only copy");
    }

    #[test]
    fn the_switch_and_days_come_from_this_devices_settings() {
        let (dir, mut library) = open_temp_library();
        let idle = add(&mut library, dir.path(), "a", "Carmilla");
        in_cloud(&library, &idle);
        age(&library, &idle, 10);
        library.conn.execute("UPDATE books SET added_at = '2020-01-01T00:00:00.000Z'", []).unwrap();
        let set = |on: bool, days: u32| {
            let app = serde_json::json!({ "offload": { "on": on, "days": days, "ebooks": true, "documents": true, "audiobooks": true } });
            library.set_setting(crate::sync::APP_SETTINGS, &app.to_string()).unwrap();
        };
        set(false, 3);
        assert_eq!(library.offload_if_on().unwrap().count, 0);
        set(true, 14);
        assert_eq!(library.offload_if_on().unwrap().count, 0, "not idle for 14 days yet");
        set(true, 7);
        assert_eq!(library.offload_if_on().unwrap().count, 1);
    }
}
