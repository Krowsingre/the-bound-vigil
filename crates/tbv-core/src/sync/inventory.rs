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

use std::collections::{HashMap, HashSet};
use std::time::{Duration, Instant};

use rusqlite::params;

use super::{Lane, Remote, SyncReport};
use crate::error::Result;
use crate::library::Library;

/// The longest a listing is trusted before the next sync lists the place again.
pub const FRESH_FOR: Duration = Duration::from_secs(60 * 60);
/// How many names the log gives for each kind of difference.
const NAMED: usize = 5;
const FOLDER: &str = "books/";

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
        if !self.missing.is_empty() {
            line.push_str(&format!(". Not there: {}", names(&self.missing)));
        }
        if !self.size_differs.is_empty() {
            line.push_str(&format!(". Size differs: {}", names(&self.size_differs)));
        }
        line
    }
}

fn lane_key(lane: Lane) -> &'static str {
    match lane {
        Lane::Main => "main",
        Lane::Also => "also",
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
    Inventory { listed: there.len(), recorded: recorded.len(), missing, unrecorded, size_differs, took }
}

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
        l.recorded_sent(lane)
    });
    Some(match outcome {
        Ok(recorded) => Ok(compare(&listed, &recorded, took)),
        Err(e) => Err(e.to_string()),
    })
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
