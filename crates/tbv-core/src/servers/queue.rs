//! The list of files being brought down from servers, kept on disk so a
//! crash loses nothing: after one, files already down are added to the
//! library, a file cut off part-way carries on from where it got to, and the
//! rest come down as planned. A downloaded file is only deleted once its book
//! is in the library.
//!
//! This is the bookkeeping only; the app runs the downloads (a few at once)
//! and hands what's ready to the import queue.

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::Planned;
use crate::error::Result;
use crate::model::IsoUtc;

const FILE: &str = "queue.json";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FileState {
    Waiting,
    Downloading,
    /// Down, and waiting for the rest of its audiobook.
    Downloaded,
    /// With the import queue.
    Importing,
    /// In the library (or found there already); its download is gone.
    Done,
    Failed,
}

/// What the import queue made of a file once it was down (embre, 13
/// December: a download that came down isn't a book in the Archive yet, so
/// the row says how its import went).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum FileOutcome {
    #[serde(rename_all = "camelCase")]
    Added { title: String, book_id: String },
    #[serde(rename_all = "camelCase")]
    Already { title: String, book_id: String },
    /// Left out: deleted before, by a blocked author, or looking like a book
    /// already in the Archive. Its file is kept for "Add anyway", which
    /// `import` (the import queue's row) brings in. `blocked` means "Add
    /// anyway" lets it in once (rather than forgetting a deletion);
    /// `archive_id` is the book in the Archive it looks like.
    #[serde(rename_all = "camelCase")]
    Skipped {
        title: String,
        book_id: String,
        path: String,
        import: u64,
        blocked: bool,
        reason: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        archive_id: Option<String>,
    },
    NotABook,
    /// Down, but the import couldn't add it. The file is kept, so trying
    /// again adds it without downloading it again.
    ImportFailed { reason: String },
    /// Found in the Archive before it came down, so it was left on the
    /// server (embre, 13 December). "Download anyway" brings it down.
    #[serde(rename_all = "camelCase")]
    InArchive { title: String, book_id: String, how: String },
}

/// One file from a server.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedFile {
    pub id: u64,
    /// The "Bring in" it came from: its own folder under the downloads folder.
    pub batch: String,
    pub server_id: String,
    pub server_name: String,
    pub remote: String,
    /// Where it goes, inside the batch's folder.
    pub local: PathBuf,
    /// Its name, for the page.
    pub name: String,
    pub size: u64,
    pub bytes_done: u64,
    pub state: FileState,
    pub error: Option<String>,
    pub started_at: Option<IsoUtc>,
    pub finished_at: Option<IsoUtc>,
    /// The parts of one audiobook share this (their folder, then the
    /// audiobook once it's known), so the page shows them as one book.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub book: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub outcome: Option<FileOutcome>,
    /// Chosen to come down even if it's in the Archive already ("Download
    /// anyway"), so it isn't looked for there first.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub anyway: bool,
}

/// Something ready for the import queue: a file, a folder that's one
/// audiobook, or one audiobook among several in a folder. `ids` are the
/// queued files it's made of.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Ready {
    pub source: PathBuf,
    pub ids: Vec<u64>,
}

/// How the list stands, in counts.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueueCounts {
    pub total: usize,
    pub waiting: usize,
    pub downloading: usize,
    /// Down and on their way into the library.
    pub downloaded: usize,
    pub done: usize,
    pub failed: usize,
    pub bytes_total: u64,
    pub bytes_done: u64,
    /// Books, counting an audiobook's parts once.
    pub books: usize,
    /// Books whose downloads and imports are both over, however they went.
    pub books_done: usize,
    pub added: usize,
    pub already: usize,
    pub skipped: usize,
    /// Downloads that didn't come down.
    pub download_failed: usize,
    /// Down, but couldn't be added (or not a book TBV opens).
    pub import_failed: usize,
}

#[derive(Debug, Default)]
pub struct Queue {
    dir: PathBuf,
    files: Vec<QueuedFile>,
    next_id: u64,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Saved {
    next_id: u64,
    files: Vec<QueuedFile>,
}

impl Queue {
    /// The list as it was left in `dir` (TBV's "Server downloads" folder).
    /// Downloads cut off part-way wait to carry on (what came down is kept),
    /// files waiting to be added are added again, and folders nothing refers
    /// to are removed.
    pub fn open(dir: &Path) -> Self {
        let saved: Option<Saved> = fs::read(dir.join(FILE)).ok().and_then(|b| serde_json::from_slice(&b).ok());
        let mut queue = Self { dir: dir.to_path_buf(), ..Default::default() };
        if let Some(saved) = saved {
            queue.next_id = saved.next_id;
            queue.files = saved.files.into_iter().filter(|f| f.state != FileState::Done).collect();
        }
        for file in &mut queue.files {
            let path = dir.join(&file.batch).join(&file.local);
            match file.state {
                FileState::Downloading => {
                    file.state = FileState::Waiting;
                    file.bytes_done = kept(&path);
                    file.started_at = None;
                }
                FileState::Downloaded | FileState::Importing if !path.exists() => {
                    file.state = FileState::Waiting;
                    file.bytes_done = 0;
                }
                FileState::Importing => file.state = FileState::Downloaded,
                _ => {}
            }
        }
        // Anything else in the folder is left from an older TBV, or finished.
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().into_owned();
                if name != FILE && !queue.files.iter().any(|f| f.batch == name) {
                    let _ = fs::remove_dir_all(entry.path()).or_else(|_| fs::remove_file(entry.path()));
                }
            }
        }
        let _ = queue.save();
        queue
    }

    pub fn save(&self) -> Result<()> {
        fs::create_dir_all(&self.dir)?;
        let saved = Saved { next_id: self.next_id, files: self.files.clone() };
        let temp = self.dir.join(format!("{FILE}.new"));
        fs::write(&temp, serde_json::to_vec(&saved)?)?;
        fs::rename(&temp, self.dir.join(FILE))?;
        Ok(())
    }

    pub fn files(&self) -> &[QueuedFile] {
        &self.files
    }

    pub fn file(&self, id: u64) -> Option<&QueuedFile> {
        self.files.iter().find(|f| f.id == id)
    }

    /// Where a queued file goes on this computer.
    pub fn path_of(&self, file: &QueuedFile) -> PathBuf {
        self.dir.join(&file.batch).join(&file.local)
    }

    /// Adds what a "Bring in" found, all waiting. Returns how many.
    pub fn add(&mut self, server_id: &str, server_name: &str, planned: Vec<Planned>) -> Result<usize> {
        self.add_with(server_id, server_name, planned, false)
    }

    /// The same, saying whether files in the Archive already come down anyway.
    pub fn add_with(&mut self, server_id: &str, server_name: &str, planned: Vec<Planned>, anyway: bool) -> Result<usize> {
        let batch = crate::ids::new_record_id();
        fs::create_dir_all(self.dir.join(&batch))?;
        let count = planned.len();
        for p in planned {
            self.next_id += 1;
            let book = crate::audio::is_part(&p.local).then(|| p.local.parent().unwrap_or(Path::new("")).to_string_lossy().into_owned());
            self.files.push(QueuedFile {
                book,
                outcome: None,
                anyway,
                id: self.next_id,
                batch: batch.clone(),
                server_id: server_id.to_string(),
                server_name: server_name.to_string(),
                name: p.local.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                remote: p.remote,
                local: p.local,
                size: p.size,
                bytes_done: 0,
                state: FileState::Waiting,
                error: None,
                started_at: None,
                finished_at: None,
            });
        }
        self.save()?;
        Ok(count)
    }

    /// The next file to bring down, now marked as coming down.
    pub fn claim(&mut self) -> Option<QueuedFile> {
        let file = self.files.iter_mut().find(|f| f.state == FileState::Waiting)?;
        file.state = FileState::Downloading;
        file.bytes_done = kept(&self.dir.join(&file.batch).join(&file.local));
        file.error = None;
        file.started_at = Some(crate::time::now_utc());
        file.finished_at = None;
        let claimed = file.clone();
        let _ = self.save();
        Some(claimed)
    }

    /// How much of a file has come down. Not saved: the part on disk says how much, after a crash.
    /// False if the file is no longer wanted, so the download should stop.
    pub fn progress(&mut self, id: u64, bytes: u64) -> bool {
        match self.files.iter_mut().find(|f| f.id == id) {
            Some(f) if f.state == FileState::Downloading => {
                f.bytes_done = bytes;
                f.size = f.size.max(bytes);
                true
            }
            _ => false,
        }
    }

    /// A download ended: with the file's size, or why it couldn't come down.
    pub fn finished(&mut self, id: u64, outcome: std::result::Result<u64, String>) {
        let Some(file) = self.files.iter_mut().find(|f| f.id == id) else { return };
        if file.state != FileState::Downloading {
            return;
        }
        file.finished_at = Some(crate::time::now_utc());
        match outcome {
            Ok(size) => {
                file.state = FileState::Downloaded;
                file.size = size;
                file.bytes_done = size;
            }
            Err(why) => {
                file.state = FileState::Failed;
                file.error = Some(why);
            }
        }
        let _ = self.save();
    }

    /// A file coming down was found in the Archive first: it's left on the
    /// server, and its row says where it is here.
    pub fn in_archive(&mut self, id: u64, title: &str, book_id: &str, how: &str) {
        let Some(file) = self.files.iter_mut().find(|f| f.id == id && f.state == FileState::Downloading) else { return };
        file.state = FileState::Done;
        file.finished_at = Some(crate::time::now_utc());
        file.outcome = Some(FileOutcome::InArchive { title: title.into(), book_id: book_id.into(), how: how.into() });
        let path = self.dir.join(&file.batch).join(&file.local);
        let _ = fs::remove_file(partial(&path));
        self.tidy_batches();
        let _ = self.save();
    }

    /// What's down and can go to the import queue now, marked as importing.
    /// The parts of an audiobook wait for each other, so it's added whole;
    /// a folder holding several audiobooks gives each its own.
    /// Whether any of these files was chosen to come down "anyway", though
    /// it looked like a book already in the Archive.
    pub fn chosen_anyway(&self, ids: &[u64]) -> bool {
        self.files.iter().any(|f| ids.contains(&f.id) && f.anyway)
    }

    pub fn ready(&mut self) -> Vec<Ready> {
        let mut out = Vec::new();
        let downloaded: Vec<QueuedFile> = self.files.iter().filter(|f| f.state == FileState::Downloaded).cloned().collect();
        let mut seen_folders: Vec<(String, PathBuf)> = Vec::new();
        // Files moved into a folder of their own, with where they are now.
        let mut moved: Vec<(u64, PathBuf)> = Vec::new();
        // Several audiobooks in one folder: each one's parts, and what they share now.
        let mut named: Vec<(Vec<u64>, String)> = Vec::new();
        for file in downloaded {
            let path = self.path_of(&file);
            if !crate::audio::is_part(&path) {
                out.push(Ready { source: path, ids: vec![file.id] });
                continue;
            }
            let folder = file.local.parent().map(Path::to_path_buf).unwrap_or_default();
            if seen_folders.iter().any(|(b, f)| *b == file.batch && *f == folder) {
                continue;
            }
            seen_folders.push((file.batch.clone(), folder.clone()));
            let siblings: Vec<&QueuedFile> = self
                .files
                .iter()
                .filter(|f| f.batch == file.batch && f.local.parent() == Some(folder.as_path()) && crate::audio::is_part(&f.local))
                .collect();
            // Wait for the other parts; one that failed holds them all until it's tried again or removed.
            if siblings.iter().any(|f| !matches!(f.state, FileState::Downloaded)) {
                continue;
            }
            let dir = self.dir.join(&file.batch).join(&folder);
            let id_of = |part: &Path| siblings.iter().find(|f| self.path_of(f) == part).map(|f| f.id);
            let books = crate::audio::folder_books(&dir);
            let several = books.len() > 1;
            for (name, parts) in books {
                let ids: Vec<u64> = parts.iter().filter_map(|p| id_of(p)).collect();
                if several {
                    named.push((ids.clone(), format!("{}/{name}", folder.to_string_lossy())));
                }
                let source = match parts.len() {
                    1 => parts[0].clone(),
                    // Each of several audiobooks gets a folder of its own now,
                    // so one being added (and its files going) can't change
                    // how the folder's others are told apart.
                    _ if several => match own_folder(&dir, &name, &parts) {
                        Some((sub, now)) => {
                            for (part, at) in parts.iter().zip(now) {
                                if let Some(id) = id_of(part) {
                                    moved.push((id, folder.join(sub.file_name().unwrap_or_default()).join(at.file_name().unwrap_or_default())));
                                }
                            }
                            sub
                        }
                        None => crate::audio::group_path(&dir, &name),
                    },
                    _ => dir.clone(),
                };
                out.push(Ready { source, ids });
            }
        }
        for (id, local) in moved {
            if let Some(file) = self.files.iter_mut().find(|f| f.id == id) {
                file.local = local;
            }
        }
        for (ids, book) in named {
            for file in self.files.iter_mut().filter(|f| ids.contains(&f.id)) {
                file.book = Some(book.clone());
            }
        }
        let handed: Vec<u64> = out.iter().flat_map(|r| r.ids.iter().copied()).collect();
        for file in self.files.iter_mut().filter(|f| handed.contains(&f.id)) {
            file.state = FileState::Importing;
        }
        if !out.is_empty() {
            let _ = self.save();
        }
        out
    }

    /// These files' books are in the library: their downloads go, and a
    /// batch's folder goes with its last file.
    pub fn imported(&mut self, ids: &[u64]) {
        for file in self.files.iter_mut().filter(|f| ids.contains(&f.id) && f.state == FileState::Importing) {
            file.state = FileState::Done;
            let _ = fs::remove_file(self.dir.join(&file.batch).join(&file.local));
        }
        self.tidy_batches();
        let _ = self.save();
    }

    /// How the import of these files went, told before the import lets
    /// them go (`imported`). One that failed is kept, marked failed, so it
    /// can be added again without coming down again.
    pub fn settled(&mut self, ids: &[u64], outcome: FileOutcome) {
        for file in self.files.iter_mut().filter(|f| ids.contains(&f.id) && f.state == FileState::Importing) {
            if let FileOutcome::ImportFailed { reason } = &outcome {
                file.state = FileState::Failed;
                file.error = Some(reason.clone());
            }
            file.outcome = Some(outcome.clone());
        }
        let _ = self.save();
    }

    /// Tries a failed file again: one whose import failed is added again
    /// from the copy kept, one that didn't come down (or whose copy is
    /// gone) comes down again.
    pub fn retry(&mut self, id: u64) {
        let dir = self.dir.clone();
        // Left on the server because it's in the Archive: "Download anyway".
        if let Some(file) = self.files.iter_mut().find(|f| f.id == id && f.state == FileState::Done && matches!(f.outcome, Some(FileOutcome::InArchive { .. }))) {
            file.state = FileState::Waiting;
            file.outcome = None;
            file.anyway = true;
            file.bytes_done = 0;
            file.finished_at = None;
            let _ = fs::create_dir_all(dir.join(&file.batch));
        }
        if let Some(file) = self.files.iter_mut().find(|f| f.id == id && f.state == FileState::Failed) {
            let kept = matches!(file.outcome, Some(FileOutcome::ImportFailed { .. })) && dir.join(&file.batch).join(&file.local).is_file();
            file.state = if kept { FileState::Downloaded } else { FileState::Waiting };
            file.error = None;
            file.outcome = None;
            if !kept {
                file.bytes_done = 0;
            }
        }
        let _ = self.save();
    }

    /// Takes a book's files off the list at once (those waiting, coming
    /// down, failed, or down and waiting for the rest of an audiobook), so
    /// stopping an audiobook never lets the parts already down go in alone.
    pub fn remove(&mut self, ids: &[u64]) {
        self.drop_where(|f| ids.contains(&f.id) && matches!(f.state, FileState::Waiting | FileState::Downloading | FileState::Downloaded | FileState::Failed));
    }

    /// Takes every file not yet down off the list.
    pub fn cancel(&mut self) {
        self.drop_where(|f| matches!(f.state, FileState::Waiting | FileState::Downloading));
    }

    /// Clears finished files (and failed ones) from the list.
    pub fn clear_finished(&mut self) {
        self.drop_where(|f| matches!(f.state, FileState::Done | FileState::Failed));
    }

    fn drop_where(&mut self, gone: impl Fn(&QueuedFile) -> bool) {
        let (dropped, kept): (Vec<_>, Vec<_>) = std::mem::take(&mut self.files).into_iter().partition(|f| gone(f));
        self.files = kept;
        for file in dropped {
            let path = self.path_of(&file);
            let _ = fs::remove_file(partial(&path));
            if file.state != FileState::Done {
                let _ = fs::remove_file(&path);
            }
        }
        self.tidy_batches();
        let _ = self.save();
    }

    /// Removes the folders of batches with nothing left to add.
    fn tidy_batches(&self) {
        let Ok(entries) = fs::read_dir(&self.dir) else { return };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if name == FILE || !entry.path().is_dir() {
                continue;
            }
            let live = self.files.iter().any(|f| f.batch == name && f.state != FileState::Done);
            if !live {
                let _ = fs::remove_dir_all(entry.path());
            }
        }
    }

    pub fn counts(&self) -> QueueCounts {
        counts_of(&self.files)
    }

    /// Each "Bring in" with its counts, in the order they were chosen.
    pub fn batches(&self) -> Vec<BatchCounts> {
        let mut out: Vec<BatchCounts> = Vec::new();
        for f in &self.files {
            if !out.iter().any(|b| b.batch == f.batch) {
                let files: Vec<QueuedFile> = self.files.iter().filter(|g| g.batch == f.batch).cloned().collect();
                out.push(BatchCounts { batch: f.batch.clone(), server_name: f.server_name.clone(), counts: counts_of(&files) });
            }
        }
        out
    }

    pub fn has_waiting(&self) -> bool {
        self.files.iter().any(|f| f.state == FileState::Waiting)
    }
}

/// One "Bring in" and how it stands.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BatchCounts {
    pub batch: String,
    pub server_name: String,
    pub counts: QueueCounts,
}

fn counts_of(files: &[QueuedFile]) -> QueueCounts {
    let mut c = QueueCounts { total: files.len(), ..Default::default() };
    for f in files {
        match f.state {
            FileState::Waiting => c.waiting += 1,
            FileState::Downloading => c.downloading += 1,
            FileState::Downloaded | FileState::Importing => c.downloaded += 1,
            FileState::Done => c.done += 1,
            FileState::Failed => c.failed += 1,
        }
        c.bytes_total += f.size;
        c.bytes_done += match f.state {
            // A file that came down but couldn't be added is still down.
            FileState::Failed if matches!(f.outcome, Some(FileOutcome::ImportFailed { .. })) => f.size,
            FileState::Waiting | FileState::Failed => 0,
            FileState::Downloading => f.bytes_done,
            _ => f.size,
        };
    }
    // Books: an audiobook's parts count once, and are over when all are.
    let mut seen: Vec<(&str, &str)> = Vec::new();
    for f in files {
        let parts: Vec<&QueuedFile> = match &f.book {
            Some(book) => {
                if seen.contains(&(f.batch.as_str(), book.as_str())) {
                    continue;
                }
                seen.push((f.batch.as_str(), book.as_str()));
                files.iter().filter(|g| g.batch == f.batch && g.book.as_deref() == Some(book)).collect()
            }
            None => vec![f],
        };
        c.books += 1;
        match book_ending(&parts) {
            Some(Ending::Added) => c.added += 1,
            Some(Ending::Already) => c.already += 1,
            Some(Ending::Skipped) => c.skipped += 1,
            Some(Ending::DownloadFailed) => c.download_failed += 1,
            Some(Ending::ImportFailed) => c.import_failed += 1,
            None => continue,
        }
        c.books_done += 1;
    }
    c
}

enum Ending {
    Added,
    Already,
    Skipped,
    DownloadFailed,
    ImportFailed,
}

/// How one book's files ended, if they have. A part that failed to come
/// down ends the book only once nothing else of it is still under way.
fn book_ending(parts: &[&QueuedFile]) -> Option<Ending> {
    if parts.iter().any(|f| matches!(f.state, FileState::Waiting | FileState::Downloading)) {
        return None;
    }
    if parts.iter().any(|f| f.state == FileState::Failed) {
        return Some(if parts.iter().any(|f| matches!(f.outcome, Some(FileOutcome::ImportFailed { .. }))) { Ending::ImportFailed } else { Ending::DownloadFailed });
    }
    let outcome = parts.iter().find_map(|f| f.outcome.as_ref());
    match outcome {
        Some(FileOutcome::Already { .. } | FileOutcome::InArchive { .. }) => Some(Ending::Already),
        Some(FileOutcome::Skipped { .. }) => Some(Ending::Skipped),
        Some(FileOutcome::NotABook) | Some(FileOutcome::ImportFailed { .. }) => Some(Ending::ImportFailed),
        Some(FileOutcome::Added { .. }) => Some(Ending::Added),
        // Done before TBV kept how imports went.
        None if parts.iter().all(|f| f.state == FileState::Done) => Some(Ending::Added),
        None => None,
    }
}

/// Moves one audiobook's parts into a new folder inside `dir`, named after
/// it. Gives the folder and where each part is now, or nothing if they
/// couldn't all be moved (any that were are put back).
fn own_folder(dir: &Path, name: &str, parts: &[PathBuf]) -> Option<(PathBuf, Vec<PathBuf>)> {
    let clean: String = name.chars().map(|c| if c.is_control() || r#"/\<>:"|?*"#.contains(c) { '_' } else { c }).collect();
    let clean = clean.trim().trim_matches('.');
    let clean = if clean.is_empty() { "Audiobook" } else { clean };
    let mut sub = dir.join(clean);
    let mut n = 2;
    while sub.exists() {
        sub = dir.join(format!("{clean} ({n})"));
        n += 1;
    }
    fs::create_dir(&sub).ok()?;
    let mut now = Vec::new();
    for part in parts {
        let at = sub.join(part.file_name()?);
        if fs::rename(part, &at).is_err() {
            for (back, from) in now.iter().zip(parts) {
                let _ = fs::rename(back, from);
            }
            let _ = fs::remove_dir(&sub);
            return None;
        }
        now.push(at);
    }
    Some((sub, now))
}

/// Where a download is written until it's whole.
/// How much of a cut-off download is kept beside `path`.
fn kept(path: &Path) -> u64 {
    fs::metadata(partial(path)).map(|m| m.len()).unwrap_or(0)
}

pub fn partial(path: &Path) -> PathBuf {
    path.with_file_name(format!("{}.part", path.file_name().unwrap_or_default().to_string_lossy()))
}
