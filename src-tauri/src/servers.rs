//! Importing from a server (Discover › Commune, shown on the Imports page).
//! Every file chosen gets its own row, kept on disk (see
//! `tbv_core::servers::queue`), and a few come down at once, each over its
//! own connection: the "Connections" setting says how many. Browsing keeps
//! its own connection open, so you can carry on choosing while files come
//! down. The library is only locked for a moment to look up a server; each
//! file joins the import queue as it arrives (an audiobook's parts once
//! they're all here), and its download goes once its book is in.

use std::collections::HashMap;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tbv_core::model::ImportResult;
use tbv_core::servers::queue::{BatchCounts, FileOutcome, QueueCounts, QueuedFile, Queue};
use tbv_core::servers::precheck::{self, ArchiveIndex};
use tbv_core::servers::{self, Chosen, Connection, Listing, Server};
use tbv_core::{Error, Library};

use crate::imports::{Hold, Imports};

/// The device setting with how many files come down at once.
pub const CONNECTIONS_KEY: &str = "servers.connections";
const DEFAULT_CONNECTIONS: usize = 3;
pub const MAX_CONNECTIONS: usize = 5;

/// A browsing connection unused for this long is closed and opened afresh.
const BROWSE_IDLE: Duration = Duration::from_secs(4 * 60);
const TELL_EVERY: Duration = Duration::from_millis(250);
/// How long a download waits before each go at the server: straight away,
/// then longer each time the connection drops.
const RECONNECT_WAITS: [Duration; 5] =
    [Duration::ZERO, Duration::ZERO, Duration::from_secs(3), Duration::from_secs(10), Duration::from_secs(30)];

/// How the server list stands, for the Imports page and Discover › Commune.
/// The rows themselves come a page at a time (`page`): a big folder can be
/// thousands of files.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ServerQueueView {
    pub counts: QueueCounts,
    /// Each "Bring in", for the page's summaries.
    pub batches: Vec<BatchCounts>,
    pub connections: usize,
    /// Servers being looked through for what was chosen.
    pub looking: Vec<String>,
    /// Why the last "Bring in" found nothing to bring down.
    pub problem: Option<String>,
    /// The files coming down now.
    pub active: Vec<QueuedFile>,
    /// Changes when rows come, go or change state, so the page knows to fetch them again.
    pub version: u64,
}

/// Open connections kept while someone browses, by server, with when each was last used.
type Browsing = HashMap<String, (Box<dyn Connection>, Instant)>;

#[derive(Default)]
pub struct ServerImports {
    queue: Mutex<Queue>,
    workers: Mutex<usize>,
    looking: Mutex<Vec<String>>,
    problem: Mutex<Option<String>>,
    version: AtomicU64,
    told: Mutex<Option<Instant>>,
    browsing: Mutex<Browsing>,
    /// The Archive, for finding books already here before they come down;
    /// built afresh once it's a minute old.
    index: Mutex<Option<(Instant, Arc<ArchiveIndex>)>>,
}

/// How long the Archive's lookup is used before it's built again.
const INDEX_FOR: Duration = Duration::from_secs(60);

/// Puts a problem in words for the page. A server TBV hasn't met before is
/// marked so the page can ask about its key.
pub fn problem(e: Error) -> String {
    match e {
        Error::NewHostKey(fingerprint) => format!("new-host-key:{fingerprint}"),
        other => other.to_string(),
    }
}

pub fn saved(library: &Mutex<Library>, id: &str) -> tbv_core::Result<Server> {
    library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?.server(id)
}

/// Connects to a server. When an FTPS server has renewed its certificate
/// (and a public authority vouches for the new one), the new fingerprint is
/// saved in place of the old, quietly.
pub fn connect(library: &Mutex<Library>, server: &Server) -> tbv_core::Result<Box<dyn Connection>> {
    let connection = servers::connect(server)?;
    if let Some(fingerprint) = connection.renewed_key() {
        if let Ok(library) = library.lock() {
            let _ = library.trust_server_key(&server.id, &fingerprint);
        }
    }
    Ok(connection)
}

/// The setting once read, 0 until then. Kept here so the Imports page's
/// status checks never wait on the library for it (embre's log, 12 December:
/// status checks waited 130 s behind an import).
static CONNECTIONS: AtomicUsize = AtomicUsize::new(0);

/// How many files come down at once, from the device setting.
pub fn connections(library: &Mutex<Library>) -> usize {
    match CONNECTIONS.load(Ordering::Relaxed) {
        0 => {
            let read = library
                .lock()
                .ok()
                .and_then(|l| l.setting(CONNECTIONS_KEY).ok().flatten())
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(DEFAULT_CONNECTIONS)
                .clamp(1, MAX_CONNECTIONS);
            CONNECTIONS.store(read, Ordering::Relaxed);
            read
        }
        known => known,
    }
}

/// After the setting changes.
pub fn connections_changed(count: usize) {
    CONNECTIONS.store(count.clamp(1, MAX_CONNECTIONS), Ordering::Relaxed);
}

/// Kept by the import queue while a downloaded book is added; once it's
/// done, the download goes.
struct Handed {
    owner: Arc<ServerImports>,
    app: AppHandle,
    ids: Vec<u64>,
}

impl Drop for Handed {
    fn drop(&mut self) {
        if let Ok(mut queue) = self.owner.queue.lock() {
            queue.imported(&self.ids);
        }
        self.owner.changed();
        self.owner.tell(&self.app, true);
    }
}

impl ServerImports {
    /// The list as TBV left it, from the "Server downloads" folder.
    pub fn open(dir: &Path) -> Self {
        Self { queue: Mutex::new(Queue::open(dir)), ..Default::default() }
    }

    /// After TBV opens: adds what had come down, and carries on with the rest.
    pub fn resume(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>) {
        self.pump(app, library, imports);
        self.start_workers(app, library, imports);
    }

    pub fn view(&self, library: &Mutex<Library>) -> ServerQueueView {
        let (counts, batches, active) = match self.queue.lock() {
            Ok(q) => (q.counts(), q.batches(), q.files().iter().filter(|f| f.state == tbv_core::servers::queue::FileState::Downloading).cloned().collect()),
            Err(_) => Default::default(),
        };
        ServerQueueView {
            counts,
            batches,
            // Never waits on the library: the workers read the setting first.
            connections: match CONNECTIONS.load(Ordering::Relaxed) {
                0 if library.try_lock().is_ok() => connections(library),
                0 => DEFAULT_CONNECTIONS,
                known => known,
            },
            looking: self.looking.lock().map(|l| l.clone()).unwrap_or_default(),
            problem: self.problem.lock().ok().and_then(|p| p.clone()),
            active,
            version: self.version.load(Ordering::Relaxed),
        }
    }

    /// Rows `offset..offset + limit`, in the order they were chosen.
    pub fn page(&self, offset: usize, limit: usize) -> Vec<QueuedFile> {
        self.queue.lock().map(|q| q.files().iter().skip(offset).take(limit.min(500)).cloned().collect()).unwrap_or_default()
    }

    /// Closes a kept connection, after its server's settings change or it's removed.
    pub fn forget(&self, server_id: &str) {
        let kept = self.browsing.lock().ok().and_then(|mut b| b.remove(server_id));
        drop(kept);
    }

    /// The Archive's lookup, built on a reading connection so the library
    /// is only held for a moment. None if it can't be read just now.
    fn archive(&self, library: &Mutex<Library>) -> Option<Arc<ArchiveIndex>> {
        let mut kept = self.index.lock().ok()?;
        if let Some((at, index)) = kept.as_ref() {
            if at.elapsed() < INDEX_FOR {
                return Some(index.clone());
            }
        }
        let reader = library.lock().ok()?.open_reader().ok()?;
        let index = Arc::new(reader.archive_index().ok()?);
        *kept = Some((Instant::now(), index.clone()));
        Some(index)
    }

    /// Before a file comes down: whether it's in the Archive already, over
    /// this worker's connection (opened if need be). Any trouble just lets
    /// the download go ahead.
    fn look_first(&self, library: &Mutex<Library>, open: &mut HashMap<String, Box<dyn Connection>>, file: &QueuedFile) -> Option<precheck::InArchive> {
        if file.anyway || file.book.is_some() || file.bytes_done > 0 {
            return None;
        }
        let index = self.archive(library)?;
        let server = saved(library, &file.server_id).ok()?;
        let mut connection = match open.remove(&server.id) {
            Some(c) => c,
            None => connect(library, &server).ok()?,
        };
        let found = precheck::look(connection.as_mut(), &index, &file.remote, &file.name, file.size);
        if connection.still_good() {
            open.insert(server.id.clone(), connection);
        }
        found
    }

    /// A folder on a server, over a connection kept open between folders.
    pub fn browse(&self, library: &Mutex<Library>, server: &Server, path: Option<String>) -> tbv_core::Result<Listing> {
        let mut browsing = self.browsing.lock().map_err(|_| Error::Unsuitable("TBV is busy. Try again.".into()))?;
        browsing.retain(|_, (_, used)| used.elapsed() < BROWSE_IDLE);
        let mut kept = browsing.remove(&server.id).map(|(c, _)| c);
        // A kept connection the server has since closed is opened again, once.
        for attempt in 0..2 {
            let mut connection = match kept.take() {
                Some(c) => c,
                None => connect(library, server)?,
            };
            let listed = (|| {
                let path = match path.as_deref().filter(|p| !p.trim().is_empty()) {
                    Some(p) => servers::normalise(p),
                    None => servers::start_folder(connection.as_mut(), server)?,
                };
                servers::list_importable(connection.as_mut(), &path)
            })();
            match listed {
                Ok(mut listing) => {
                    browsing.insert(server.id.clone(), (connection, Instant::now()));
                    if let Some(index) = self.archive(library) {
                        listing.mark_in_archive(&index);
                    }
                    return Ok(listing);
                }
                Err(e) if attempt == 0 && !matches!(e, Error::NewHostKey(_)) && !is_missing(&e) => continue,
                Err(e) => {
                    browsing.insert(server.id.clone(), (connection, Instant::now()));
                    return Err(e);
                }
            }
        }
        unreachable!("the second attempt always returns")
    }

    /// Looks through what was chosen and lists every file in it, then starts
    /// bringing them down. Runs in the background; more can be chosen meanwhile.
    /// `anyway`: bring files down even when they're in the Archive already.
    pub fn bring_in(self: &Arc<Self>, app: AppHandle, library: Arc<Mutex<Library>>, imports: Arc<Imports>, server: Server, chosen: Vec<Chosen>, anyway: bool) {
        if let Ok(mut looking) = self.looking.lock() {
            looking.push(server.name.clone());
        }
        if let Ok(mut problem) = self.problem.lock() {
            *problem = None;
        }
        self.tell(&app, true);
        let me = self.clone();
        thread::spawn(move || {
            let found = (|| {
                let mut connection = connect(&library, &server)?;
                let (_, planned) = servers::plan(connection.as_mut(), &chosen, &AtomicBool::new(false))?;
                if planned.is_empty() {
                    return Err(Error::Unsuitable("There were no books, documents or audiobooks TBV can import in what you chose.".into()));
                }
                me.queue.lock().map_err(|_| Error::Unsuitable("TBV is busy. Try again.".into()))?.add_with(&server.id, &server.name, planned, anyway)
            })();
            if let Ok(mut looking) = me.looking.lock() {
                if let Some(i) = looking.iter().position(|n| *n == server.name) {
                    looking.remove(i);
                }
            }
            if let Err(e) = found {
                let said = problem(e);
                crate::errlog::write("commune", &format!("{}: couldn't list what was chosen: {said}", server.name));
                if let Ok(mut p) = me.problem.lock() {
                    *p = Some(said);
                }
            }
            me.changed();
            me.tell(&app, true);
            me.start_workers(&app, &library, &imports);
        });
    }

    pub fn retry(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>, id: u64) {
        // Its line in Downloads shows it coming again.
        if let Some(file) = self.queue.lock().ok().and_then(|q| q.file(id).cloned()) {
            let row = crate::downloads::other_id("commune", &format!("{}:{}", file.batch, file.id));
            crate::downloads::note(&serde_json::json!({ "kind": "trackedStart", "id": row, "name": file.name, "from": "commune", "retry": { "file": file.id, "server": file.server_name } }));
        }
        self.edit(app, |q| q.retry(id));
        // A failed import's kept copy goes straight back to the import queue.
        self.pump(app, library, imports);
        self.start_workers(app, library, imports);
    }

    /// Takes a book's files off the list; those coming down stop.
    pub fn remove(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>, ids: Vec<u64>) {
        self.edit(app, |q| q.remove(&ids));
        // The rest of an audiobook may have been waiting on that file.
        self.pump(app, library, imports);
    }

    /// Takes everything not yet down off the list.
    pub fn cancel(&self, app: &AppHandle) {
        self.edit(app, Queue::cancel);
        if let Ok(mut p) = self.problem.lock() {
            *p = None;
        }
    }

    pub fn clear_finished(&self, app: &AppHandle) {
        self.edit(app, Queue::clear_finished);
        if let Ok(mut p) = self.problem.lock() {
            *p = None;
        }
        self.tell(app, true);
    }

    fn edit(&self, app: &AppHandle, change: impl FnOnce(&mut Queue)) {
        if let Ok(mut queue) = self.queue.lock() {
            change(&mut queue);
        }
        self.changed();
        self.tell(app, true);
    }

    /// Starts more downloads, up to the Connections setting, if files are waiting.
    pub fn start_workers(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>) {
        let limit = connections(library);
        let waiting = self.queue.lock().map(|q| q.counts().waiting).unwrap_or(0);
        let start = {
            let Ok(mut workers) = self.workers.lock() else { return };
            let start = waiting.min(limit.saturating_sub(*workers));
            *workers += start;
            start
        };
        for _ in 0..start {
            let (me, app, library, imports) = (self.clone(), app.clone(), library.clone(), imports.clone());
            thread::spawn(move || me.work(&app, &library, &imports));
        }
    }

    fn work(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>) {
        let mut open: HashMap<String, Box<dyn Connection>> = HashMap::new();
        loop {
            // Fewer connections than downloads going: this one stops first.
            let over = self.workers.lock().is_ok_and(|w| *w > connections(library));
            let claimed = if over { None } else { self.queue.lock().ok().and_then(|mut q| q.claim()) };
            let Some(file) = claimed else { break };
            self.changed();
            self.tell(app, true);
            if let Some(found) = self.look_first(library, &mut open, &file) {
                crate::errlog::write("commune", &format!("{} from {}: already in the Archive as {} ({}), not downloaded", file.name, file.server_name, found.title, found.how));
                if let Ok(mut queue) = self.queue.lock() {
                    queue.in_archive(file.id, &found.title, &found.book_id, &found.how);
                }
                self.changed();
                self.tell(app, true);
                continue;
            }
            let target = self.queue.lock().map(|q| q.path_of(&file)).unwrap_or_default();
            let outcome = self.fetch(app, library, &mut open, &file, &target);
            if let Ok(mut queue) = self.queue.lock() {
                // Stopped part-way: the list let it go while the file was still
                // open (Windows won't delete an open file), so it goes now.
                if queue.file(file.id).is_none() {
                    let _ = std::fs::remove_file(tbv_core::servers::queue::partial(&target));
                    let _ = std::fs::remove_file(&target);
                }
                // A file that didn't come down waits in Downloads too, to be tried again
                // (download manager, step 5); one tried again from there says how it went.
                let row = crate::downloads::other_id("commune", &format!("{}:{}", file.batch, file.id));
                match &outcome {
                    Err(why) => crate::errlog::write("commune", &format!("{} from {}: didn't come down: {why}", file.name, file.server_name)),
                    Ok(_) => {}
                }
                match &outcome {
                    Err(why) if queue.file(file.id).is_some() => {
                        crate::downloads::note(&serde_json::json!({ "kind": "trackedStart", "id": row, "name": file.name, "from": "commune", "retry": { "file": file.id, "server": file.server_name } }));
                        crate::downloads::note(&serde_json::json!({ "kind": "trackedEnd", "id": row, "ok": false, "error": why }));
                    }
                    Ok(_) => crate::downloads::note(&serde_json::json!({ "kind": "trackedEnd", "id": row, "ok": true })),
                    Err(_) => {}
                }
                queue.finished(file.id, outcome);
            }
            self.changed();
            self.pump(app, library, imports);
            self.tell(app, true);
        }
        if let Ok(mut workers) = self.workers.lock() {
            *workers = workers.saturating_sub(1);
        }
        self.tell(app, true);
    }

    /// Brings one file down over this worker's connection to its server. A
    /// dropped connection is opened again, waiting a little longer each time,
    /// and the download carries on from where it got to.
    fn fetch(
        &self,
        app: &AppHandle,
        library: &Mutex<Library>,
        open: &mut HashMap<String, Box<dyn Connection>>,
        file: &QueuedFile,
        target: &Path,
    ) -> Result<u64, String> {
        let server = saved(library, &file.server_id).map_err(|_| "That server is no longer saved in Discover › Commune.".to_string())?;
        for (attempt, wait) in RECONNECT_WAITS.iter().enumerate() {
            let last = attempt + 1 == RECONNECT_WAITS.len();
            if !wait.is_zero() {
                thread::sleep(*wait);
                // Taken off the list while waiting.
                if !self.queue.lock().is_ok_and(|q| q.file(file.id).is_some_and(|f| f.state == tbv_core::servers::queue::FileState::Downloading)) {
                    return Err("Stopped.".into());
                }
            }
            let connection = match open.remove(&server.id) {
                Some(c) => c,
                None => match connect(library, &server) {
                    Ok(c) => c,
                    Err(e) if !last && !matches!(e, Error::NewHostKey(_)) => continue,
                    Err(e) => return Err(problem(e)),
                },
            };
            let mut connection = connection;
            let got = servers::fetch_file(connection.as_mut(), &file.remote, target, &mut |bytes| {
                let wanted = self.queue.lock().is_ok_and(|mut q| q.progress(file.id, bytes));
                self.tell(app, false);
                wanted
            });
            match got {
                Ok(Some(size)) => {
                    open.insert(server.id.clone(), connection);
                    return Ok(size);
                }
                // Taken off the list part-way; `finished` ignores it.
                Ok(None) => {
                    open.insert(server.id.clone(), connection);
                    return Err("Stopped.".into());
                }
                Err(e) if !last && !is_missing(&e) => continue,
                Err(e) => return Err(problem(e)),
            }
        }
        Err("The server stopped answering.".into())
    }

    /// Hands what's come down to the import queue, each book with a note of
    /// how its import went, so its row says Added only once it's in.
    fn pump(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>) {
        let ready = self.queue.lock().map(|mut q| q.ready()).unwrap_or_default();
        if ready.is_empty() {
            return;
        }
        for r in ready {
            let hold: Hold = Arc::new(Handed { owner: self.clone(), app: app.clone(), ids: r.ids.clone() });
            // "Download anyway" already said yes: the import doesn't ask again.
            let anyway = self.queue.lock().is_ok_and(|q| q.chosen_anyway(&r.ids));
            let (me, told, ids) = (self.clone(), app.clone(), r.ids);
            let settled = Box::new(move |import: u64, result: &ImportResult| {
                if let ImportResult::Failed { reason, .. } = result {
                    crate::errlog::write("commune", &format!("a downloaded file couldn't be added: {reason}"));
                }
                if let Ok(mut queue) = me.queue.lock() {
                    queue.settled(&ids, outcome_of(import, result));
                }
                me.changed();
                me.tell(&told, true);
            });
            imports.queue_from_server(app, library, r.source, hold, settled, anyway);
        }
        self.changed();
    }

    fn changed(&self) {
        self.version.fetch_add(1, Ordering::Relaxed);
    }

    fn tell(&self, app: &AppHandle, always: bool) {
        {
            let Ok(mut told) = self.told.lock() else { return };
            if !always && told.is_some_and(|at| at.elapsed() < TELL_EVERY) {
                return;
            }
            *told = Some(Instant::now());
        }
        let _ = app.emit("server-queue-changed", ());
    }
}

/// What a server file's row says about its import.
fn outcome_of(import: u64, result: &ImportResult) -> FileOutcome {
    match result {
        ImportResult::Imported { title, book_id, .. } => FileOutcome::Added { title: title.clone(), book_id: book_id.to_string() },
        ImportResult::AlreadyInLibrary { title, book_id, .. } => FileOutcome::Already { title: title.clone(), book_id: book_id.to_string() },
        ImportResult::SkippedDeleted { title, book_id, path } => FileOutcome::Skipped {
            title: title.clone(),
            book_id: book_id.to_string(),
            path: path.clone(),
            import,
            blocked: false,
            reason: "Deleted before, skipped".into(),
            archive_id: None,
        },
        ImportResult::SkippedBlocked { title, book_id, path, author } => FileOutcome::Skipped {
            title: title.clone(),
            book_id: book_id.to_string(),
            path: path.clone(),
            import,
            blocked: true,
            reason: format!("Skipped · Ignored author ({author})"),
            archive_id: None,
        },
        ImportResult::SkippedInArchive { title, book_id, path, archive_id, archive_title, .. } => FileOutcome::Skipped {
            title: title.clone(),
            book_id: book_id.to_string(),
            path: path.clone(),
            import,
            blocked: true,
            reason: format!("Already in Archive as {archive_title}"),
            archive_id: Some(archive_id.clone()),
        },
        ImportResult::Unsupported { .. } => FileOutcome::NotABook,
        ImportResult::Failed { reason, .. } => FileOutcome::ImportFailed { reason: reason.clone() },
    }
}

/// A file or folder that isn't on the server: connecting again won't help.
fn is_missing(e: &Error) -> bool {
    matches!(e, Error::Unsuitable(m) if m.contains("isn't there") || m.contains("No such file"))
}
