//! Tidying a place up: removing the cloud copies of books that aren't on
//! this computer, so a phone reading through it sees only those books as
//! ready to download. Books a phone has downloaded (as it notes in
//! `book_holders`), or that were chosen for
//! the phone, always keep their copy; when only chosen books go to the
//! phone, the rest go even if they're on this computer.
//!
//! A copy that the other sync place doesn't have is sent there first, and
//! only removed once it has arrived, so tidying never loses a book's only
//! cloud copy unless there's no other place to keep it. The books stay in
//! the library either way.

use std::collections::HashSet;
use std::fs;
use std::path::Path;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use rusqlite::params;
use serde::Serialize;

use super::moving::carry;
use super::{Lane, Remote};
use crate::error::{Error, Result};
use crate::library::Library;

/// What tidying would do.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyPlan {
    /// Copies of books on this computer, which stay.
    pub keep: u32,
    /// Copies the other place already has: simply removed.
    pub remove: Vec<String>,
    /// Copies the other place hasn't got: sent there, then removed.
    pub copy_first: Vec<String>,
    /// Copies with nowhere else to go, because there's no other place.
    pub lose: Vec<String>,
    /// Covers of books whose file isn't kept there (see
    /// `Remote::covers_follow_files`): simply removed, since this computer
    /// and the other place keep their own.
    pub covers: Vec<String>,
    /// Bytes freed, where the place says its files' sizes.
    pub bytes: u64,
}

impl TidyPlan {
    pub fn is_empty(&self) -> bool {
        self.remove.is_empty() && self.copy_first.is_empty() && self.lose.is_empty() && self.covers.is_empty()
    }
}

/// How tidying went.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyReport {
    pub removed: u32,
    /// Of those, sent to the other place first.
    pub copied: u32,
    /// Left where they were, because they couldn't be sent on.
    pub failed: u32,
    pub stopped: bool,
}

/// How far along tidying is.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TidyProgress {
    pub done: u32,
    pub total: u32,
}

impl Library {
    /// The hashes of books whose file is on this computer.
    fn books_here(&self) -> Result<HashSet<String>> {
        let rows = self
            .conn
            .prepare("SELECT book_id, path FROM local_files WHERE path IS NOT NULL")?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows.into_iter().filter(|(_, path)| Path::new(path).exists()).map(|(id, _)| crate::ids::cloud_name(&id).to_string()).collect())
    }

    /// The hashes of books whose copy in the phone's place stays.
    fn books_kept(&self) -> Result<HashSet<String>> {
        let mut for_phone: HashSet<String> = self
            .conn
            .prepare("SELECT id FROM books WHERE deleted_at IS NULL AND (phone_wanted OR phone_has OR from_phone)")?
            .query_map([], |r| r.get::<_, String>(0))?
            .map(|id| id.map(|id| crate::ids::cloud_name(&id).to_string()))
            .collect::<rusqlite::Result<_>>()?;
        // What a phone has downloaded stays, whatever was chosen.
        for_phone.extend(self.books_on_phones()?);
        if self.sync_options()?.phone_chosen_only {
            return Ok(for_phone);
        }
        let mut kept = self.books_here()?;
        kept.extend(for_phone);
        Ok(kept)
    }

    /// Forgets that `paths` were sent to a place, after they're removed from it.
    fn files_gone(&self, paths: &[String], lane: Lane) -> Result<()> {
        let sql = format!("DELETE FROM {} WHERE path = ?1", lane.files_table());
        for path in paths {
            self.conn.execute(&sql, params![path])?;
        }
        Ok(())
    }
}

/// The book a file in the cloud is for: the start of its hash, so names
/// from before 0.107 (the whole hash) match too.
fn hex_of(name: &str) -> &str {
    crate::ids::book_key(name.split('.').next().unwrap_or_default())
}

fn lock(library: &Mutex<Library>) -> Result<std::sync::MutexGuard<'_, Library>> {
    library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))
}

/// Works out what tidying `place` would do. `other` is the second sync
/// place, if there is one. The library is only locked while it's read.
pub fn plan_tidy(library: &Mutex<Library>, place: &mut dyn Remote, other: Option<&mut dyn Remote>) -> Result<TidyPlan> {
    let (here, on_computer) = {
        let library = lock(library)?;
        (library.books_kept()?, library.books_here()?)
    };
    let elsewhere: Option<HashSet<String>> = match other {
        Some(other) => Some(other.list("books/")?.iter().map(|n| hex_of(n).to_string()).collect()),
        None => None,
    };
    let mut plan = TidyPlan::default();
    let mut staying: HashSet<String> = HashSet::new();
    for (name, size) in place.list_sizes("books/")? {
        if name.starts_with('.') || name.ends_with('/') {
            continue;
        }
        let hex = hex_of(&name);
        if here.contains(hex) {
            plan.keep += 1;
            staying.insert(hex.to_string());
            continue;
        }
        plan.bytes += size.unwrap_or(0);
        let path = format!("books/{name}");
        match &elsewhere {
            // Not chosen for the phone, but this computer has it.
            _ if on_computer.contains(hex) => plan.remove.push(path),
            Some(has) if has.contains(hex) => plan.remove.push(path),
            Some(_) => plan.copy_first.push(path),
            None => plan.lose.push(path),
        }
    }
    if place.covers_follow_files() {
        for (name, size) in place.list_sizes("covers/")? {
            if name.starts_with('.') || name.ends_with('/') || staying.contains(hex_of(&name)) {
                continue;
            }
            plan.bytes += size.unwrap_or(0);
            plan.covers.push(format!("covers/{name}"));
        }
    }
    for list in [&mut plan.remove, &mut plan.copy_first, &mut plan.lose, &mut plan.covers] {
        list.sort();
    }
    Ok(plan)
}

/// Carries out `plan` on `place` (synced as `lane`). Copies the other place
/// lacks are sent to it (synced as `other_lane`) first; one that won't go is
/// left where it is. `temp` holds each copy on its way.
#[allow(clippy::too_many_arguments)]
pub fn tidy(
    library: &Mutex<Library>,
    place: &mut dyn Remote,
    lane: Lane,
    mut other: Option<(&mut dyn Remote, Lane)>,
    plan: &TidyPlan,
    temp: &Path,
    cancel: &AtomicBool,
    progress: &mut dyn FnMut(TidyProgress),
) -> Result<TidyReport> {
    fs::create_dir_all(temp)?;
    let mut report = TidyReport::default();
    let jobs: Vec<(&String, bool)> = plan
        .remove
        .iter()
        .chain(&plan.lose)
        .chain(&plan.covers)
        .map(|p| (p, false))
        .chain(plan.copy_first.iter().map(|p| (p, true)))
        .collect();
    // A copy goes only once the other place is known to hold the very same
    // bytes, never on its name or size alone (embre, 17 December; verify.rs).
    let relied_on: HashSet<&String> = plan.remove.iter().collect();
    let check = temp.join(".check.download");
    // A removal this computer's own copy backs needs nothing from the other place.
    let kept_here = |path: &str| -> bool {
        lock(library).ok().and_then(|l| l.book_for_cloud_path(path).ok().flatten()).is_some_and(|(_, local)| local.is_some_and(|p| Path::new(&p).exists()))
    };
    let source = temp.join(".source.download");
    let same_there = |from: &mut dyn Remote, to: &mut dyn Remote, path: &str| -> bool {
        let known = lock(library).ok().and_then(|l| l.book_for_cloud_path(path).ok().flatten());
        let verdict = match known {
            Some((id, local)) => super::verify::check_copy(to, path, &id, local.as_deref().map(Path::new), &check),
            // A book this library doesn't have: the place's own copy says what it is.
            None => {
                let _ = fs::remove_file(&source);
                let verdict = match from.download(path, &source) {
                    Ok(true) => crate::ids::book_id_for_file(&source).and_then(|id| super::verify::check_copy(to, path, &id, Some(&source), &check)),
                    _ => Ok(super::verify::Verdict::Missing),
                };
                let _ = fs::remove_file(&source);
                verdict
            }
        };
        matches!(verdict, Ok(super::verify::Verdict::Same(_)))
    };
    let total = jobs.len() as u32;
    let mut removed: Vec<String> = Vec::new();
    let mut sent: Vec<String> = Vec::new();
    let other_lane = other.as_ref().map(|(_, l)| *l);
    let outcome = (|| -> Result<()> {
        for (done, (path, copy)) in jobs.into_iter().enumerate() {
            if cancel.load(Ordering::Relaxed) {
                report.stopped = true;
                break;
            }
            progress(TidyProgress { done: done as u32, total });
            if copy {
                let Some((to, _)) = other.as_mut() else {
                    report.failed += 1;
                    continue;
                };
                if carry(place, &mut **to, path, temp).is_err() || !same_there(place, &mut **to, path) {
                    report.failed += 1;
                    continue;
                }
                sent.push(path.clone());
                report.copied += 1;
            } else if relied_on.contains(path) && !kept_here(path) {
                let Some((to, _)) = other.as_mut() else {
                    report.failed += 1;
                    continue;
                };
                if !same_there(place, &mut **to, path) {
                    report.failed += 1;
                    continue;
                }
            }
            place.remove(path)?;
            removed.push(path.clone());
            report.removed += 1;
        }
        progress(TidyProgress { done: total, total });
        Ok(())
    })();
    // Recorded even when a removal failed part-way, so this computer knows
    // which copies are gone.
    let library = lock(library)?;
    library.files_gone(&removed, lane)?;
    library.place_dropped(&removed, lane)?;
    if let Some(other_lane) = other_lane {
        for path in &sent {
            library.lane_file_sent(path, None, other_lane)?;
        }
    }
    outcome?;
    Ok(report)
}
