//! The import queue behind the Imports page. A few books are added at once,
//! each on its own thread. The slow parts (reading the file, which also
//! brings it down from a cloud app, then copying it in and saving its cover)
//! happen without the library locked; it is only taken for a quick look
//! first and to write the book's entry at the end, so every page keeps
//! working while a big import runs.

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tbv_core::ids::{book_id_for_file_with_progress, CANCELLED};
use tbv_core::library::{find_book_files, stage_source, ImportPlan, Staged};
use tbv_core::model::ImportResult;
use tbv_core::servers::precheck::ArchiveIndex;
use tbv_core::servers::TempFolder;
use tbv_core::{Library, SUPPORTED_FORMATS};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Stage {
    Waiting,
    /// Reading the file (and fetching it, for a cloud app's folder).
    Reading,
    Adding,
    Done,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportItem {
    pub id: u64,
    pub path: String,
    pub name: String,
    pub bytes: u64,
    pub bytes_read: u64,
    pub stage: Stage,
    pub result: Option<ImportResult>,
    /// Came down from a server: its row on the Imports page is the server's
    /// (one row per book, embre 13 December), so it isn't listed twice.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub from_server: bool,
}

/// What the Imports page shows. A big import can hold tens of thousands of
/// books, so the page gets counts and a window of the list, never all of it:
/// sending everything a few times a second left the window unable to keep up.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportsView {
    pub total: usize,
    pub done: usize,
    pub added: usize,
    pub already: usize,
    /// Deleted before, and left out (Attune › Library › Deleted books).
    pub skipped_deleted: usize,
    /// Left out because their author is blocked.
    pub skipped_blocked: usize,
    /// Left out because they look like a book already in the Archive.
    pub skipped_in_archive: usize,
    /// Deleted before, and brought back into Previously deleted.
    pub returned: usize,
    pub unsupported: usize,
    pub failed: usize,
    /// The title when exactly one book was added.
    pub only_added: Option<String>,
    /// The reason when exactly one file couldn't be read.
    pub only_failure: Option<String>,
    pub waiting_count: usize,
    pub current: Vec<ImportItem>,
    /// The first few waiting, in order.
    pub waiting: Vec<ImportItem>,
    /// The latest few finished, newest first.
    pub finished: Vec<ImportItem>,
    /// Bytes read so far of the books under way, out of their sizes.
    pub current_read: u64,
    pub current_bytes: u64,
    /// Added PDFs whose covers the page should draw (see `take_pdf_covers`).
    pub pdf_covers: usize,
    /// Of `total`, books that came down from a server.
    pub from_servers: usize,
}

/// Waiting and finished books listed on the page; the rest are counted.
const SHOW: usize = 100;

#[derive(Default)]
struct Queue {
    items: Vec<ImportItem>,
    /// Added PDFs waiting for the page to draw their covers.
    pdf_covers: Vec<String>,
    next_id: u64,
    /// Threads adding books right now.
    workers: usize,
    /// What the waiting books need kept (a folder of downloads, say), let go
    /// as each is done.
    holds: HashMap<u64, Hold>,
    browser_downloads: HashMap<u64, String>,
    /// Books sent with Grimoire: one only in the cloud so far keeps this copy.
    adopting: std::collections::HashSet<u64>,
    /// The series chosen for an import, put on each new book it brings.
    series: HashMap<u64, String>,
    /// The collection chosen for an import: every book it brings, new or
    /// already here, goes in it.
    collections: HashMap<u64, Arc<IntoCollection>>,
    /// Details that came with books from Oathkin (series, edits, covers),
    /// kept on each book once it's in.
    sent: HashMap<u64, Arc<tbv_core::sent::SentBooks>>,
    /// Told once a book is done, with whether it was settled (in the
    /// library, skipped, or not a book TBV opens) rather than failed. A book
    /// cancelled or never finished is never told.
    settled: HashMap<u64, Settled>,
    /// Goes up at each cancel, so books being read when it came stop too.
    cancels: u64,
    /// Never held back as a copy of a book already in the Archive: made in
    /// Scribe and added on purpose, or chosen to come down from a server
    /// "anyway".
    own_exports: std::collections::HashSet<u64>,
    /// The batch under way, for the error log: when it started, how many
    /// books it has had, and the slowest one (seconds, name).
    batch: Option<(Instant, usize, f64, String)>,
}

/// A book that takes this long to add goes in the error log with each step's
/// time (embre's log, 12 December: a Commune batch froze TBV and the log
/// couldn't say which step was slow).
const LOG_BOOK: Duration = Duration::from_secs(3);

/// Each step of adding one book, timed for the error log.
#[derive(Default)]
struct Steps {
    started: Option<Instant>,
    parts: Vec<String>,
}

impl Steps {
    fn begin() -> Self {
        Self { started: Some(Instant::now()), parts: Vec::new() }
    }
    fn note(&mut self, step: &str, since: Instant) {
        self.parts.push(format!("{step} {:.1} s", since.elapsed().as_secs_f64()));
    }
    /// A step that needed the library: how long it waited for it, and how long it ran.
    fn locked<T>(&mut self, step: &str, library: &Mutex<Library>, work: impl FnOnce(&mut Library) -> T) -> tbv_core::Result<T> {
        let asked = Instant::now();
        let mut guard = library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?;
        let got = Instant::now();
        let out = work(&mut guard);
        drop(guard);
        self.parts.push(format!("{step} waited {:.1} s, ran {:.1} s", (got - asked).as_secs_f64(), got.elapsed().as_secs_f64()));
        Ok(out)
    }
    fn total(&self) -> Duration {
        self.started.map(|s| s.elapsed()).unwrap_or_default()
    }
}

/// What a source wants done once its import is over, with the row's id and
/// how it went. A book skipped (deleted before, blocked author) is told
/// again if "Add anyway" brings it in.
pub type Settled = Box<dyn FnMut(u64, &ImportResult) + Send>;

/// Kept while a book is in the queue, and dropped once it's done.
pub type Hold = Arc<dyn Send + Sync>;

/// The collection books brought in together go in (embre, 30 November). It's
/// found or made when the first book is in, so an import that brings nothing
/// leaves no empty collection behind.
pub struct IntoCollection {
    name: String,
    /// Where the made collection's id is written (a received batch), so a
    /// retry of the books that didn't come in finishes the same collection.
    remember: Option<PathBuf>,
    /// Always a new collection (a send from Oathkin), even when one by this
    /// name is here already. Otherwise one made by hand with this name is used.
    fresh: bool,
    id: Mutex<Option<String>>,
}

impl IntoCollection {
    pub fn named(name: &str, fresh: bool) -> Option<Arc<Self>> {
        let name = name.trim();
        (!name.is_empty()).then(|| Arc::new(Self { name: name.to_string(), fresh, remember: None, id: Mutex::new(None) }))
    }

    /// A new collection for a received batch, or the one an earlier try of
    /// that batch made (its id in `remember`), while it's still there.
    pub fn received(library: &Library, name: &str, remember: PathBuf) -> Option<Arc<Self>> {
        let name = name.trim();
        if name.is_empty() {
            return None;
        }
        let earlier = std::fs::read_to_string(&remember).ok().map(|id| id.trim().to_string()).filter(|id| library.collection(id).is_ok());
        Some(Arc::new(Self { name: name.to_string(), fresh: true, remember: Some(remember), id: Mutex::new(earlier) }))
    }

    fn put(&self, library: &Library, book_id: &tbv_core::model::BookId) -> tbv_core::Result<()> {
        let Ok(mut id) = self.id.lock() else { return Ok(()) };
        let id = match &mut *id {
            Some(id) => id.clone(),
            empty => {
                let found = if self.fresh { None } else { library.hand_made_collection_named(&self.name)? };
                let made = match found {
                    Some(id) => id,
                    None => library.new_hand_made_collection(&self.name)?,
                };
                if let Some(file) = &self.remember {
                    let _ = std::fs::write(file, &made);
                }
                *empty = Some(made.clone());
                made
            }
        };
        library.add_to_collection(&id, std::slice::from_ref(book_id))
    }
}

/// Books added at once. More would mostly wait on the same disk or network.
const WORKERS: usize = 3;

#[derive(Default)]
pub struct Imports {
    queue: Mutex<Queue>,
    /// When the page was last told, so a fast import doesn't flood it.
    told: Mutex<Option<Instant>>,
    /// The Archive, looked up for each new book: is it one already here, in
    /// another copy or format? Built from the library's list of books (never
    /// the files), kept for a while, and each book on its way in is added.
    archive: Mutex<Option<(Instant, Arc<Mutex<ArchiveIndex>>)>>,
}

/// How long the Archive's lookup is used before it's built again.
const ARCHIVE_FOR: Duration = Duration::from_secs(120);

/// Left out, its file kept so "Add anyway" can still bring it in.
pub(crate) fn kept_for_add_anyway(result: &ImportResult) -> bool {
    matches!(result, ImportResult::SkippedDeleted { .. } | ImportResult::SkippedBlocked { .. } | ImportResult::SkippedInArchive { .. })
}

/// How often the page hears about progress, at most.
const TELL_EVERY: Duration = Duration::from_millis(250);

impl Imports {
    pub fn view(&self) -> ImportsView {
        let Ok(queue) = self.queue.lock() else { return ImportsView::default() };
        let mut view = ImportsView { total: queue.items.len(), pdf_covers: queue.pdf_covers.len(), ..Default::default() };
        for item in &queue.items {
            view.from_servers += usize::from(item.from_server);
            match item.stage {
                Stage::Waiting => {
                    view.waiting_count += 1;
                    if view.waiting.len() < SHOW {
                        view.waiting.push(item.clone());
                    }
                }
                Stage::Reading | Stage::Adding => {
                    view.current_read += item.bytes_read;
                    view.current_bytes += item.bytes;
                    view.current.push(item.clone());
                }
                Stage::Done => {
                    view.done += 1;
                    match &item.result {
                        Some(ImportResult::Imported { title, returned, .. }) => {
                            view.added += 1;
                            view.returned += usize::from(*returned);
                            view.only_added = Some(title.clone());
                        }
                        Some(ImportResult::AlreadyInLibrary { .. }) => view.already += 1,
                        Some(ImportResult::SkippedDeleted { .. }) => view.skipped_deleted += 1,
                        Some(ImportResult::SkippedBlocked { .. }) => view.skipped_blocked += 1,
                        Some(ImportResult::SkippedInArchive { .. }) => view.skipped_in_archive += 1,
                        Some(ImportResult::Unsupported { .. }) => view.unsupported += 1,
                        Some(ImportResult::Failed { reason, .. }) => {
                            view.failed += 1;
                            view.only_failure = Some(reason.clone());
                        }
                        None => {}
                    }
                }
            }
        }
        if view.added != 1 {
            view.only_added = None;
        }
        if view.failed != 1 {
            view.only_failure = None;
        }
        // Books finish in the order they're listed, near enough.
        view.finished = queue.items.iter().rev().filter(|i| i.stage == Stage::Done).take(SHOW).cloned().collect();
        view
    }

    /// The added PDFs still needing a cover, handed over once.
    pub fn take_pdf_covers(&self) -> Vec<String> {
        self.queue.lock().map(|mut q| std::mem::take(&mut q.pdf_covers)).unwrap_or_default()
    }

    /// Finds the book files in `paths` and queues them, opening any .zip, .rar or .7z among them (or in chosen
    /// folders) first, and putting the new books in `series` when one is given
    /// (embre, 30 November). An archive that can't be opened is listed as
    /// failed. Returns how many books were found.
    pub fn add_chosen(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, paths: Vec<PathBuf>, series: Option<String>, collection: Option<String>) -> usize {
        let Ok(opening) = library.lock().map(|l| l.books_dir().with_file_name("Opened archives")) else { return 0 };
        let wants_opening = paths.iter().any(|p| tbv_core::archives::is_archive(p) || p.is_dir());
        let hold = if wants_opening { TempFolder::new(&opening).ok().map(Arc::new) } else { None };
        let (sources, problems, hold) = match &hold {
            Some(folder) => {
                let opened = tbv_core::archives::open_archives(paths, folder.path());
                let keep = opened.any.then(|| folder.clone());
                (opened.sources, opened.problems, keep)
            }
            None => (paths, Vec::new(), None),
        };
        let series = series.map(|s| s.trim().to_string()).filter(|s| !s.is_empty());
        self.fail_now(app, problems);
        let books_dir = match library.lock() {
            Ok(l) => l.books_dir().to_path_buf(),
            Err(_) => return 0,
        };
        let hold = hold.map(|h| h as Hold);
        let files: Vec<(PathBuf, Option<Hold>)> = find_book_files(&sources, &books_dir).into_iter().map(|f| (f, hold.clone())).collect();
        let collection = collection.as_deref().and_then(|name| IntoCollection::named(name, false));
        self.enqueue(app, library, files, None, false, series, collection, None)
    }

    /// Lists archives that couldn't be opened, as failed, so the page says why.
    fn fail_now(&self, app: &AppHandle, problems: Vec<(PathBuf, String)>) {
        if problems.is_empty() {
            return;
        }
        if let Ok(mut queue) = self.queue.lock() {
            for (path, why) in problems {
                queue.next_id += 1;
                let id = queue.next_id;
                let bytes = size_of(&path);
                queue.items.push(ImportItem {
                    id,
                    name: path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default(),
                    bytes,
                    path: path.display().to_string(),
                    bytes_read: bytes,
                    stage: Stage::Done,
                    result: Some(failed(&path, &why)),
                    from_server: false,
                });
            }
        }
        self.tell(app, true);
    }

    /// Finds the book files in `paths` and queues them, keeping `hold` (a folder of downloads) until the last of
    /// these books is in, when it is deleted.
    pub fn add_holding(
        self: &Arc<Self>,
        app: &AppHandle,
        library: &Arc<Mutex<Library>>,
        paths: Vec<PathBuf>,
        hold: Option<Arc<TempFolder>>,
    ) -> usize {
        self.add_holding_into(app, library, paths, hold, None, None)
    }

    /// As `add_holding`, for a book made in Scribe and added on purpose: it's
    /// never held back as a copy of one already in the Archive.
    pub fn add_own_export(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, paths: Vec<PathBuf>, hold: Option<Arc<TempFolder>>) -> usize {
        self.add_files(app, library, paths, hold, None, None, true)
    }

    /// As `add_holding`, putting every book in `collection` too, and keeping
    /// on each the details `sent` with it from Oathkin.
    pub fn add_holding_into(
        self: &Arc<Self>,
        app: &AppHandle,
        library: &Arc<Mutex<Library>>,
        paths: Vec<PathBuf>,
        hold: Option<Arc<TempFolder>>,
        collection: Option<Arc<IntoCollection>>,
        sent: Option<Arc<tbv_core::sent::SentBooks>>,
    ) -> usize {
        self.add_files(app, library, paths, hold, collection, sent, false)
    }

    #[allow(clippy::too_many_arguments)]
    fn add_files(
        self: &Arc<Self>,
        app: &AppHandle,
        library: &Arc<Mutex<Library>>,
        paths: Vec<PathBuf>,
        hold: Option<Arc<TempFolder>>,
        collection: Option<Arc<IntoCollection>>,
        sent: Option<Arc<tbv_core::sent::SentBooks>>,
        own: bool,
    ) -> usize {
        let books_dir = match library.lock() {
            Ok(l) => l.books_dir().to_path_buf(),
            Err(_) => return 0,
        };
        let hold = hold.map(|h| h as Hold);
        let files = find_book_files(&paths, &books_dir).into_iter().map(|f| (f, hold.clone())).collect();
        self.enqueue_with(app, library, files, None, false, None, collection, None, sent, false, own)
    }

    /// Queues one source, and calls `settled` once its import is over (Kobo,
    /// 30 November: a book counts as brought in only once it really is).
    pub(crate) fn queue_settled(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, path: PathBuf, hold: Hold, settled: Settled) -> bool {
        self.enqueue(app, library, vec![(path, Some(hold))], None, false, None, None, Some(settled)) == 1
    }

    /// Queues one book that came down from a server, telling `settled` how it went.
    /// `anyway`: chosen with "Download anyway", so it isn't held back again.
    pub(crate) fn queue_from_server(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, path: PathBuf, hold: Hold, settled: Settled, anyway: bool) -> bool {
        self.enqueue_with(app, library, vec![(path, Some(hold))], None, false, None, None, Some(settled), None, true, anyway) == 1
    }

    /// The browser retains the file until the library has a successful import.
    pub(crate) fn queue_browser_download(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, path: PathBuf, download: String, hold: crate::browser::DownloadHold) -> bool {
        self.enqueue_sources(app, library, vec![(path, Some(Arc::new(hold)))], Some(download)) == 1
    }

    /// Books sent with Grimoire. One sync already brought, but only as far
    /// as the cloud, keeps the copy that came, so it isn't downloaded again.
    /// From another TBV, each keeps the details `sent` with it (embre, 3 December).
    pub(crate) fn queue_received(
        self: &Arc<Self>,
        app: &AppHandle,
        library: &Arc<Mutex<Library>>,
        sources: Vec<(PathBuf, Option<Hold>)>,
        collection: Option<Arc<IntoCollection>>,
        sent: Option<Arc<tbv_core::sent::SentBooks>>,
    ) -> usize {
        self.enqueue_with(app, library, sources, None, true, None, collection, None, sent, false, false)
    }

    fn enqueue_sources(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, sources: Vec<(PathBuf, Option<Hold>)>, download: Option<String>) -> usize {
        self.enqueue(app, library, sources, download, false, None, None, None)
    }

    #[allow(clippy::too_many_arguments)]
    fn enqueue(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, sources: Vec<(PathBuf, Option<Hold>)>, download: Option<String>, adopt: bool, series: Option<String>, collection: Option<Arc<IntoCollection>>, settled: Option<Settled>) -> usize {
        self.enqueue_with(app, library, sources, download, adopt, series, collection, settled, None, false, false)
    }

    #[allow(clippy::too_many_arguments)]
    fn enqueue_with(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, sources: Vec<(PathBuf, Option<Hold>)>, download: Option<String>, adopt: bool, series: Option<String>, collection: Option<Arc<IntoCollection>>, mut settled: Option<Settled>, sent: Option<Arc<tbv_core::sent::SentBooks>>, from_server: bool, own: bool) -> usize {
        let added = sources.len();
        let start = {
            let Ok(mut queue) = self.queue.lock() else { return 0 };
            for (file, hold) in sources {
                queue.next_id += 1;
                let id = queue.next_id;
                if let Some(series) = &series {
                    queue.series.insert(id, series.clone());
                }
                if let Some(collection) = &collection {
                    queue.collections.insert(id, collection.clone());
                }
                if let Some(sent) = &sent {
                    queue.sent.insert(id, sent.clone());
                }
                if let Some(download) = &download {
                    queue.browser_downloads.insert(id, download.clone());
                }
                if adopt {
                    queue.adopting.insert(id);
                }
                if own {
                    queue.own_exports.insert(id);
                }
                if let Some(hold) = hold {
                    queue.holds.insert(id, hold);
                }
                if let Some(settled) = settled.take() {
                    queue.settled.insert(id, settled);
                }
                queue.items.push(ImportItem {
                    id,
                    name: tbv_core::audio::display_name(&file),
                    bytes: size_of(&file),
                    path: file.display().to_string(),
                    bytes_read: 0,
                    stage: Stage::Waiting,
                    result: None,
                    from_server,
                });
            }
            let waiting = queue.items.iter().filter(|i| i.stage == Stage::Waiting).count();
            match &mut queue.batch {
                Some((_, count, _, _)) => *count += added,
                None => {
                    queue.batch = Some((Instant::now(), added, 0.0, String::new()));
                    crate::errlog::write("import", &format!("batch started: {added} {}", if added == 1 { "file" } else { "files" }));
                }
            }
            let start = waiting.min(WORKERS.saturating_sub(queue.workers));
            queue.workers += start;
            start
        };
        self.tell(app, true);
        for _ in 0..start {
            let (imports, app, library) = (self.clone(), app.clone(), library.clone());
            thread::spawn(move || imports.work(&app, &library));
        }
        added
    }

    /// Takes the books still waiting off the list, and stops the ones being
    /// read. A book already being copied in finishes (a moment), so no half
    /// copy is left behind.
    pub fn cancel(&self, app: &AppHandle) {
        // Holds are let go with the queue unlocked: letting go can tell others.
        let mut downloads = Vec::new();
        let _released: Vec<Hold> = match self.queue.lock() {
            Ok(mut queue) => {
                queue.cancels += 1;
                queue.items.retain(|i| i.stage == Stage::Done || i.stage == Stage::Adding);
                let left: Vec<u64> = queue.items.iter().map(|i| i.id).collect();
                queue.adopting.retain(|id| left.contains(id));
                queue.series.retain(|id, _| left.contains(id));
                queue.collections.retain(|id, _| left.contains(id));
                queue.sent.retain(|id, _| left.contains(id));
                queue.settled.retain(|id, _| left.contains(id));
                queue.own_exports.retain(|id| left.contains(id));
                queue.browser_downloads.retain(|id, download| {
                    if left.contains(id) { return true; }
                    downloads.push(download.clone());
                    false
                });
                let gone: Vec<u64> = queue.holds.keys().copied().filter(|id| !left.contains(id)).collect();
                gone.iter().filter_map(|id| queue.holds.remove(id)).collect()
            }
            Err(_) => Vec::new(),
        };
        for id in downloads {
            crate::browser::tell(app, crate::browser::Event::DownloadImport { id, book_id: None, error: Some("Import cancelled.".into()), in_archive: None });
        }
        self.tell(app, true);
    }

    /// Clears finished books from the list, letting go of the files kept for "Add anyway".
    pub fn clear_finished(&self, app: &AppHandle) {
        // Holds are let go with the queue unlocked: letting go can tell others.
        let _released: Vec<Hold> = match self.queue.lock() {
            Ok(mut queue) => {
                let done: Vec<u64> = queue.items.iter().filter(|i| i.stage == Stage::Done).map(|i| i.id).collect();
                queue.items.retain(|i| i.stage != Stage::Done);
                queue.collections.retain(|id, _| !done.contains(id));
                queue.sent.retain(|id, _| !done.contains(id));
                queue.settled.retain(|id, _| !done.contains(id));
                queue.own_exports.retain(|id| !done.contains(id));
                queue.browser_downloads.retain(|id, _| !done.contains(id));
                done.iter().filter_map(|id| queue.holds.remove(id)).collect()
            }
            Err(_) => Vec::new(),
        };
        self.tell(app, true);
    }

    /// "Add anyway" on a book skipped because it was deleted before, or for a
    /// blocked author: queues the same file again, handing over the hold that
    /// kept it (embre, 21 November). The caller forgets the deletion, or lets
    /// the author in once, first. False when that book isn't listed.
    pub fn import_again(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, id: u64) -> bool {
        let source = self.queue.lock().ok().and_then(|mut queue| {
            let path = queue.items.iter()
                .find(|i| i.id == id && i.result.as_ref().is_some_and(kept_for_add_anyway))
                .map(|i| PathBuf::from(&i.path))?;
            // It still goes in the collection its import was for.
            let from_server = queue.items.iter().any(|i| i.id == id && i.from_server);
            let own = queue.own_exports.remove(&id);
            let download = queue.browser_downloads.remove(&id);
            Some(((path, queue.holds.remove(&id)), queue.collections.remove(&id), queue.sent.remove(&id), queue.settled.remove(&id), from_server, own, download))
        });
        let Some((source, collection, sent, settled, from_server, own, download)) = source else { return false };
        // A Nexus download shows "Adding to your library" again, and then how it went.
        if let Some(download) = &download {
            crate::browser::tell(app, crate::browser::Event::DownloadImportAgain { id: download.clone() });
        }
        self.enqueue_with(app, library, vec![source], download, false, None, collection, settled, sent, from_server, own) == 1
    }

    /// A Nexus download held back as a copy of a book already in the
    /// Archive (or deleted before, or by a blocked author): its place on the
    /// Imports list, the book it would be, and whether it was left out for
    /// having been deleted before, for Nexus's own "Add anyway".
    pub(crate) fn kept_browser_download(&self, download: &str) -> Option<(u64, String, bool)> {
        let queue = self.queue.lock().ok()?;
        let (&id, _) = queue.browser_downloads.iter().find(|(_, d)| d.as_str() == download)?;
        let item = queue.items.iter().find(|i| i.id == id)?;
        match item.result.as_ref()? {
            ImportResult::SkippedDeleted { book_id, .. } => Some((id, book_id.to_string(), true)),
            ImportResult::SkippedInArchive { book_id, .. } | ImportResult::SkippedBlocked { book_id, .. } => Some((id, book_id.to_string(), false)),
            _ => None,
        }
    }

    /// Lets go of a Nexus download kept for "Add anyway", so Nexus can save
    /// or remove its file: it leaves the Imports list. False when none is kept.
    pub(crate) fn release_browser_download(&self, app: &AppHandle, download: &str) -> bool {
        let released = self.queue.lock().ok().and_then(|mut queue| {
            let id = queue.browser_downloads.iter().find(|(_, d)| d.as_str() == download).map(|(&id, _)| id)?;
            let kept = queue.items.iter().any(|i| i.id == id && i.result.as_ref().is_some_and(kept_for_add_anyway));
            if !kept {
                return None;
            }
            queue.browser_downloads.remove(&id);
            queue.items.retain(|i| i.id != id);
            queue.collections.remove(&id);
            queue.sent.remove(&id);
            queue.settled.remove(&id);
            queue.own_exports.remove(&id);
            Some(queue.holds.remove(&id))
        });
        let Some(hold) = released else { return false };
        drop(hold);
        self.tell(app, true);
        true
    }

    fn work(&self, app: &AppHandle, library: &Arc<Mutex<Library>>) {
        let mut changed_at = Instant::now();
        loop {
            let next = self.queue.lock().ok().and_then(|mut queue| {
                let Some(item) = queue.items.iter_mut().find(|i| i.stage == Stage::Waiting) else {
                    queue.workers = queue.workers.saturating_sub(1);
                    return None;
                };
                item.stage = Stage::Reading;
                Some((item.id, PathBuf::from(&item.path), queue.cancels))
            });
            let Some((id, path, cancels)) = next else { break };
            self.tell(app, false);

            let result = self.import(id, &path, cancels, app, library).unwrap_or_else(|e| failed(&path, &e.to_string()));
            if self.cancelled_since(cancels) && matches!(&result, ImportResult::Failed { reason, .. } if reason == CANCELLED) {
                // Off the list already; its hold went with it.
                continue;
            }
            let added = matches!(result, ImportResult::Imported { .. } | ImportResult::AlreadyInLibrary { .. });
            let (series, collection, sent) = self.queue.lock().ok().map(|mut queue| {
                queue.adopting.remove(&id);
                (queue.series.remove(&id), queue.collections.remove(&id), queue.sent.remove(&id))
            }).unwrap_or_default();
            // Details sent with it from Oathkin: its series, edits and covers.
            match (sent, &result) {
                (Some(sent), ImportResult::Imported { book_id, .. } | ImportResult::AlreadyInLibrary { book_id, .. }) => {
                    if let Some(details) = sent.books.get(book_id.as_str()) {
                        if let Ok(library) = library.lock() {
                            if let Err(e) = library.apply_sent_details(book_id, details) {
                                eprintln!("couldn't keep the details sent with a book: {e}");
                            }
                        }
                    }
                }
                // Kept for "Add anyway".
                (Some(sent), r) if kept_for_add_anyway(r) => {
                    if let Ok(mut queue) = self.queue.lock() {
                        queue.sent.insert(id, sent);
                    }
                }
                _ => {}
            }
            // Every book it brought, also one already here, so the collection is whole.
            match (collection, &result) {
                (Some(collection), ImportResult::Imported { book_id, .. } | ImportResult::AlreadyInLibrary { book_id, .. }) => {
                    if let Ok(library) = library.lock() {
                        if let Err(e) = collection.put(&library, book_id) {
                            eprintln!("couldn't put an imported book in its collection: {e}");
                        }
                    }
                }
                // Kept for "Add anyway", which brings it into the same collection.
                (Some(collection), r) if kept_for_add_anyway(r) => {
                    if let Ok(mut queue) = self.queue.lock() {
                        queue.collections.insert(id, collection);
                    }
                }
                _ => {}
            }
            // Only books this import added: one already here keeps its series.
            // A number the book already has stays (embre, 30 November).
            if let (Some(series), ImportResult::Imported { book_id, .. }) = (series, &result) {
                if let Ok(library) = library.lock() {
                    let change = tbv_core::details::DetailChange { field: "series".into(), value: Some(series) };
                    let _ = library.edit_details(std::slice::from_ref(book_id), &[change]);
                }
            }
            let settled = self.queue.lock().ok().and_then(|mut queue| queue.settled.remove(&id));
            if let Some(mut settled) = settled {
                settled(id, &result);
                // Kept for "Add anyway", which tells it again.
                if kept_for_add_anyway(&result) {
                    if let Ok(mut queue) = self.queue.lock() {
                        queue.settled.insert(id, settled);
                    }
                }
            }
            let download = self.queue.lock().ok().and_then(|mut queue| queue.browser_downloads.remove(&id));
            if let Some(download) = download {
                // Kept for "Add anyway": Nexus's own buttons find it here again
                // (its Add, Save and Remove take the file back).
                if kept_for_add_anyway(&result) {
                    if let Ok(mut queue) = self.queue.lock() {
                        queue.browser_downloads.insert(id, download.clone());
                    }
                }
                let in_archive = match &result {
                    ImportResult::SkippedInArchive { archive_title, .. } => Some(archive_title.clone()),
                    _ => None,
                };
                let (book_id, error) = match &result {
                    ImportResult::Imported { book_id, .. } | ImportResult::AlreadyInLibrary { book_id, .. } => {
                        let error = path.parent().and_then(|folder| std::fs::remove_dir_all(folder).err())
                            .map(|e| format!("The temporary download could not be removed: {e}"));
                        (Some(book_id.to_string()), error)
                    }
                    ImportResult::Failed { reason, .. } => (None, Some(reason.clone())),
                    ImportResult::Unsupported { .. } => (None, Some("That file format isn't supported.".into())),
                    ImportResult::SkippedDeleted { .. } => (None, Some("This book was previously deleted.".into())),
                    ImportResult::SkippedBlocked { author, .. } => (None, Some(format!("Imports from {author} are blocked."))),
                    ImportResult::SkippedInArchive { archive_title, .. } => (None, Some(format!("Already in your Archive as {archive_title}."))),
                };
                crate::browser::tell(app, crate::browser::Event::DownloadImport { id: download, book_id, error, in_archive });
            }
            if let ImportResult::Imported { book_id, path, .. } = &result {
                // The book and its series/collection metadata are committed now.
                let _ = app.emit("library-book-imported", book_id.to_string());
                if path.to_ascii_lowercase().ends_with(".pdf") {
                    if let Ok(mut queue) = self.queue.lock() {
                        queue.pdf_covers.push(book_id.to_string());
                    }
                }
            }
            // A book skipped as deleted before keeps its file until the list is
            // cleared, so "Add anyway" can still bring it in.
            let keep = kept_for_add_anyway(&result);
            self.update(id, |item| {
                item.stage = Stage::Done;
                item.bytes_read = item.bytes;
                item.result = Some(result);
            });
            let released = if keep { None } else { self.queue.lock().ok().and_then(|mut queue| queue.holds.remove(&id)) };
            drop(released);
            self.tell(app, false);
            // Pages refresh to show new books, a few times a second at most.
            if added && changed_at.elapsed() >= Duration::from_secs(1) {
                let _ = app.emit("library-changed", ());
                changed_at = Instant::now();
            }
        }
        // The last thread out tells the pages.
        if self.queue.lock().is_ok_and(|q| q.workers == 0) {
            // New audiobooks and ebooks find their other half, once per batch.
            let asked = Instant::now();
            if let Ok(library) = library.lock() {
                let got = Instant::now();
                let _ = library.auto_link_audiobooks();
                if asked.elapsed() >= LOG_BOOK {
                    crate::errlog::write("import", &format!("pairing audiobooks after the batch waited {:.1} s, ran {:.1} s", (got - asked).as_secs_f64(), got.elapsed().as_secs_f64()));
                }
            }
            if let Some((started, count, slowest, which)) = self.queue.lock().ok().and_then(|mut q| q.batch.take()) {
                crate::errlog::write(
                    "import",
                    &format!("batch finished: {count} {} in {:.1} s, slowest {which} at {slowest:.1} s", if count == 1 { "file" } else { "files" }, started.elapsed().as_secs_f64()),
                );
            }
            self.tell(app, true);
            let _ = app.emit("library-changed", ());
        }
    }

    fn cancelled_since(&self, cancels: u64) -> bool {
        self.queue.lock().is_ok_and(|q| q.cancels != cancels)
    }

    fn import(&self, id: u64, path: &Path, cancels: u64, app: &AppHandle, library: &Mutex<Library>) -> tbv_core::Result<ImportResult> {
        let lock = || library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()));
        let display = path.display().to_string();
        let supported = path
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .is_some_and(|ext| SUPPORTED_FORMATS.contains(&ext.as_str()));
        if !supported && !path.is_dir() && tbv_core::audio::parse_group(path).is_none() {
            return Ok(ImportResult::Unsupported { path: display });
        }
        // A folder of audio files is bundled into one audiobook first.
        let mut steps = Steps::begin();
        let paths = lock()?.paths().clone();
        let at = Instant::now();
        let staged = stage_source(&paths, path)?;
        steps.note("staging", at);
        let result = self.import_staged(id, &staged, cancels, app, library, &mut steps);
        staged.clean_up();
        let took = steps.total();
        let name = tbv_core::audio::display_name(path);
        if took >= LOG_BOOK {
            let mb = size_of(path) as f64 / 1_048_576.0;
            crate::errlog::write("import", &format!("{name} ({mb:.1} MB) took {:.1} s: {}", took.as_secs_f64(), steps.parts.join(", ")));
        }
        if let Ok(mut queue) = self.queue.lock() {
            if let Some((_, _, slowest, which)) = &mut queue.batch {
                if took.as_secs_f64() > *slowest {
                    *slowest = took.as_secs_f64();
                    *which = name;
                }
            }
        }
        result.map(|r| r.from_path(display))
    }

    fn import_staged(&self, id: u64, staged: &Staged, cancels: u64, app: &AppHandle, library: &Mutex<Library>, steps: &mut Steps) -> tbv_core::Result<ImportResult> {
        let stopped = || tbv_core::Error::Unsuitable(CANCELLED.into());
        let at = Instant::now();
        let book_id = book_id_for_file_with_progress(&staged.file, &mut |read| {
            self.update(id, |item| item.bytes_read = read);
            self.tell(app, false);
            !self.cancelled_since(cancels)
        })?;
        steps.note("reading", at);
        // The last moment to stop: from here the file is copied in.
        if self.cancelled_since(cancels) {
            return Err(stopped());
        }
        self.update(id, |item| item.stage = Stage::Adding);
        self.tell(app, false);
        let adopt = self.queue.lock().is_ok_and(|queue| queue.adopting.contains(&id));
        let staged_id = book_id.clone();
        let job = match steps.locked("checking", library, |l| l.import_plan_taking(&staged.file, &staged.format, book_id, adopt))?? {
            ImportPlan::Finished(result) => return Ok(result),
            ImportPlan::Prepare(job) => job,
        };
        let paths = steps.locked("paths", library, |l| l.paths().clone())?;
        // Another copy or format of a book already in the Archive, cloud-only
        // ones too, waits on the Imports page for "Add anyway" (embre, 18 December).
        let own = self.queue.lock().is_ok_and(|queue| queue.own_exports.contains(&id));
        let archive = if job.is_new() && !own {
            let at = Instant::now();
            let archive = self.archive(library);
            steps.note("looking in the Archive", at);
            archive
        } else {
            None
        };
        let at = Instant::now();
        let claimed = archive.clone();
        let forget = |done: &tbv_core::Result<ImportResult>| {
            let Some(mut index) = claimed.as_ref().and_then(|a| a.lock().ok()) else { return };
            if matches!(done, Ok(ImportResult::Imported { .. } | ImportResult::AlreadyInLibrary { .. })) {
                // In now: from here a match checks it's still in the Archive.
                index.settle(&staged_id);
            } else {
                // It never got in: a later copy isn't held back for it.
                index.forget_pending(&staged_id);
            }
        };
        let prepared = job.prepare_checking(&paths, |format, details, title| {
            let archive = archive?;
            let mut index = archive.lock().ok()?;
            let book_id = staged_id.as_str();
            loop {
                let Some(found) = index.from_details_named(format, details, title) else {
                    // On its way in: a second copy in this import is caught.
                    index.add(book_id, format, details, title);
                    return None;
                };
                // Built a little while ago: a book deleted since doesn't count.
                // One still on its way in (not written down yet) does.
                let pending = index.is_pending(&found.book_id);
                let here = pending || library.lock().ok().and_then(|l| l.has_book(&found.book_id).ok()).unwrap_or(true);
                if here {
                    return Some(found);
                }
                index.remove(&found.book_id);
            }
        });
        let prepared = match prepared {
            Ok(prepared) => prepared,
            Err(e) => {
                let failed = Err(e);
                forget(&failed);
                return failed;
            }
        };
        steps.note("copying in", at);
        let done = steps.locked("adding", library, |l| l.finish_import(prepared)).and_then(|r| r);
        forget(&done);
        done
    }

    /// The Archive's lookup, built on a reading connection so the library is
    /// only held for a moment. None if it can't be read just now (the book
    /// then comes in as before).
    fn archive(&self, library: &Mutex<Library>) -> Option<Arc<Mutex<ArchiveIndex>>> {
        let mut kept = self.archive.lock().ok()?;
        if let Some((at, index)) = kept.as_ref() {
            if at.elapsed() < ARCHIVE_FOR {
                return Some(index.clone());
            }
        }
        let reader = library.lock().ok()?.open_reader().ok()?;
        let index = Arc::new(Mutex::new(reader.archive_index().ok()?));
        *kept = Some((Instant::now(), index.clone()));
        Some(index)
    }

    fn update(&self, id: u64, change: impl FnOnce(&mut ImportItem)) {
        if let Ok(mut queue) = self.queue.lock() {
            if let Some(item) = queue.items.iter_mut().find(|i| i.id == id) {
                change(item);
            }
        }
    }

    fn tell(&self, app: &AppHandle, always: bool) {
        let Ok(mut told) = self.told.lock() else { return };
        if !always && told.is_some_and(|at| at.elapsed() < TELL_EVERY) {
            return;
        }
        *told = Some(Instant::now());
        let _ = app.emit("imports-changed", self.view());
    }
}

/// How much there is to read: a file's size, or a folder audiobook's audio.
fn size_of(path: &Path) -> u64 {
    if tbv_core::epub::is_epub_folder(path) {
        return folder_size(path);
    }
    if path.is_dir() || tbv_core::audio::parse_group(path).is_some() {
        return tbv_core::audio::source_parts(path).iter().filter_map(|p| std::fs::metadata(p).ok()).map(|m| m.len()).sum();
    }
    std::fs::metadata(path).map(|m| m.len()).unwrap_or(0)
}

/// All the files in a folder (an unpacked EPUB), however deep.
fn folder_size(dir: &Path) -> u64 {
    std::fs::read_dir(dir)
        .map(|entries| {
            entries
                .flatten()
                .map(|e| match e.file_type() {
                    Ok(t) if t.is_dir() => folder_size(&e.path()),
                    Ok(t) if t.is_file() => e.metadata().map(|m| m.len()).unwrap_or(0),
                    _ => 0,
                })
                .sum()
        })
        .unwrap_or(0)
}

fn failed(path: &Path, reason: &str) -> ImportResult {
    ImportResult::Failed { path: path.display().to_string(), reason: reason.into() }
}
