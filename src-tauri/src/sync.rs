//! Runs sync in the background: when TBV opens, on the schedule the user
//! picked, when asked, and once more on the way out. The library is only
//! locked while it is read or written, never while waiting on the network.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{self, RecvTimeoutError};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use tauri::{AppHandle, Emitter};
use tbv_core::model::{SyncState, SyncStatus};
use tbv_core::sync::supabase;
use tbv_core::sync::{self as core_sync, Cloud, Frequency, Lane, Provider, Session};
use tbv_core::{Error, Library};

use crate::activity;

enum Wake {
    Now,
    /// Something changed in the cloud, or a reading place is ready: sync, if
    /// sync runs by itself. Why, for the heat note.
    Nudge(&'static str),
    /// Sync one last time (if the user wants that), then say so.
    Closing(mpsc::Sender<()>),
    /// iOS woke TBV in the background to sync: sync once, then say so.
    #[cfg(target_os = "ios")]
    Background(mpsc::Sender<()>),
}

/// The sync worker: its thread runs every sync, one at a time.
pub struct SyncWorker {
    wake: Mutex<mpsc::Sender<Wake>>,
    busy: Arc<AtomicBool>,
}

/// How long automatic sync waits after the last pull before checking the
/// cloud again when nothing changed here. Other devices' changes are heard
/// of as they happen (cloud_watch.rs, folder_watch.rs, iCloud on iPhone),
/// so this is only a backstop.
const QUIET_PULL: Duration = Duration::from_secs(30 * 60);
const AUTOMATIC_TICK: Duration = Duration::from_secs(60);

impl SyncWorker {
    pub fn start(app: AppHandle, library: Arc<Mutex<Library>>) -> Self {
        activity::attach(app.clone());
        let (tx, rx) = mpsc::channel();
        let busy = Arc::new(AtomicBool::new(false));
        let worker_busy = busy.clone();
        thread::spawn(move || {
            let startup = library.lock().ok().and_then(|l| l.sync_options().ok()).is_some_and(|o| o.on_startup);
            // When the last full sync ran (books, covers and pictures too).
            // Light syncs never move it, so reading all day still gets one
            // at least every QUIET_PULL.
            let mut last_full = if startup { None } else { Some(Instant::now()) };
            // A light sync was asked for (a reading place, another device's news).
            let mut light_asked: Option<&'static str> = None;
            // A light sync failed partway: what it took in may need file work
            // it can't say, so the next sync is a full one.
            let mut full_owed = false;
            // When something was first seen waiting to be sent: held changes
            // (a reading place, time read) go once they've waited
            // READING_HOLD from then, however often they change meanwhile.
            let mut waiting_since: Option<Instant> = None;
            loop {
                let options = library.lock().ok().and_then(|l| l.sync_options().ok()).unwrap_or_default();
                note_frequency(options.frequency);
                let mut why = "starting or Sync now";
                let depth = match last_full {
                    None => Some(Depth::Full),
                    Some(at) => match options.frequency {
                        Frequency::Automatic if at.elapsed() >= QUIET_PULL => {
                            why = "every 30 minutes";
                            Some(Depth::Full)
                        }
                        Frequency::Automatic => match light_asked {
                            Some(asked) => {
                                why = asked;
                                Some(Depth::Records)
                            }
                            None => has_changes(&library, &mut waiting_since).then(|| {
                                why = "changes made here";
                                Depth::Records
                            }),
                        },
                        Frequency::Every15Minutes | Frequency::Hourly => {
                            why = "on its schedule";
                            let every = if options.frequency == Frequency::Hourly { 60 * 60 } else { 15 * 60 };
                            (at.elapsed() >= Duration::from_secs(every)).then_some(Depth::Full)
                        }
                        Frequency::Manual => None,
                    },
                };
                // Something waiting that needs file work (a new book, a
                // deletion) never goes by a light sync.
                let depth = match depth {
                    Some(Depth::Records) if full_owed => {
                        why = "after a light sync that failed";
                        Some(Depth::Full)
                    }
                    Some(Depth::Records) if waiting_needs_files(&library) => {
                        why = "changes here needing files";
                        Some(Depth::Full)
                    }
                    other => other,
                };
                if let Some(depth) = depth {
                    light_asked = None;
                    // What was waiting goes now; anything still left is timed afresh.
                    waiting_since = None;
                    match run_noted(&app, &library, &worker_busy, depth, why) {
                        // A light sync that brought news needing file work (a
                        // new book, a cover) is followed by a full one straight away.
                        After::FullNow => {
                            full_owed = run_noted(&app, &library, &worker_busy, Depth::Full, "news needing files") == After::FullNext;
                            last_full = Some(Instant::now());
                        }
                        After::FullNext => full_owed = true,
                        After::Done => full_owed = false,
                    }
                    if depth == Depth::Full {
                        last_full = Some(Instant::now());
                    }
                }
                match rx.recv_timeout(AUTOMATIC_TICK) {
                    Ok(Wake::Now) => last_full = None,
                    Ok(Wake::Nudge(asked)) if options.frequency == Frequency::Automatic => light_asked = Some(light_asked.unwrap_or(asked)),
                    Ok(Wake::Nudge(_)) => {}
                    #[cfg(target_os = "ios")]
                    Ok(Wake::Background(done)) => {
                        // "Only when I ask" means only when asked, even in the background.
                        if options.frequency != Frequency::Manual {
                            IN_BACKGROUND.store(true, Ordering::Relaxed);
                            run_noted(&app, &library, &worker_busy, Depth::Full, "in the background");
                            IN_BACKGROUND.store(false, Ordering::Relaxed);
                            last_full = Some(Instant::now());
                        }
                        let _ = done.send(());
                    }
                    Ok(Wake::Closing(done)) => {
                        if options.on_close {
                            run(&app, &library, &worker_busy, Depth::Full);
                        }
                        let _ = done.send(());
                        return;
                    }
                    Err(RecvTimeoutError::Timeout) => {}
                    Err(RecvTimeoutError::Disconnected) => return,
                }
            }
        });
        Self { wake: Mutex::new(tx), busy }
    }

    /// Asks for a sync as soon as the worker is free.
    pub fn sync_now(&self) {
        if let Ok(tx) = self.wake.lock() {
            let _ = tx.send(Wake::Now);
        }
    }

    /// Asks for a light sync (changes only) because the cloud changed, TBV
    /// came back on screen, or a reading place is ready to go. A full one
    /// runs instead when something waiting needs file work, and follows when
    /// something arriving does. Only when sync is set to run by itself:
    /// "Only when I ask" and the 15-minute and hourly choices keep to their
    /// own times.
    pub fn nudge(&self) {
        self.nudge_because("news from another device");
    }

    /// As `nudge`, saying why (for the heat note).
    pub fn nudge_because(&self, why: &'static str) {
        if let Ok(tx) = self.wake.lock() {
            let _ = tx.send(Wake::Nudge(why));
        }
    }

    /// One sync for iOS's background refresh, waited for up to `limit`.
    /// True if it finished in time.
    #[cfg(target_os = "ios")]
    pub fn sync_in_background(&self, limit: Duration) -> bool {
        let (done_tx, done_rx) = mpsc::channel();
        let sent = self.wake.lock().map(|tx| tx.send(Wake::Background(done_tx)).is_ok()).unwrap_or(false);
        sent && done_rx.recv_timeout(limit).is_ok()
    }

    pub fn is_busy(&self) -> bool {
        self.busy.load(Ordering::Relaxed)
    }

    /// Lets a last sync finish before the app quits, up to `limit`. Files
    /// still waiting stay for next time: a sync already sending them stops
    /// after the file it's on, and the last sync only exchanges records.
    /// True when sync finished within `limit`.
    pub fn finish(&self, limit: Duration) -> bool {
        core_sync::wind_down();
        let (done_tx, done_rx) = mpsc::channel();
        let sent = self.wake.lock().map(|tx| tx.send(Wake::Closing(done_tx)).is_ok()).unwrap_or(false);
        sent && done_rx.recv_timeout(limit).is_ok()
    }
}

/// How long reading places and time read wait on their own before
/// automatic sync sends them. Closing the book or leaving TBV sends at once.
/// On iPhone and iPad, a quarter of an hour: a sync every five minutes all
/// the while a book is open costs battery (6 December), and the place goes
/// the moment the book is closed or the phone is locked anyway.
#[cfg(not(target_os = "ios"))]
const READING_HOLD: Duration = Duration::from_secs(5 * 60);
#[cfg(target_os = "ios")]
const READING_HOLD: Duration = Duration::from_secs(15 * 60);

/// The sync schedule last read, for iOS's background refresh: 0 automatic,
/// 1 every 15 minutes, 2 hourly, 3 only when asked.
static FREQUENCY: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(0);

fn note_frequency(frequency: Frequency) {
    FREQUENCY.store(
        match frequency {
            Frequency::Automatic => 0,
            Frequency::Every15Minutes => 1,
            Frequency::Hourly => 2,
            Frequency::Manual => 3,
        },
        Ordering::Relaxed,
    );
}

/// How long iOS should wait before waking TBV to sync in the background,
/// following the chosen schedule; `None` for "Only when I ask".
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub fn background_refresh_after() -> Option<Duration> {
    refresh_after(FREQUENCY.load(Ordering::Relaxed))
}

fn refresh_after(frequency: u8) -> Option<Duration> {
    match frequency {
        3 => None,
        2 => Some(Duration::from_secs(60 * 60)),
        _ => Some(Duration::from_secs(15 * 60)),
    }
}

#[cfg(test)]
mod refresh_tests {
    use super::*;

    #[test]
    fn only_when_asked_books_no_background_refresh() {
        note_frequency(Frequency::Manual);
        assert_eq!(background_refresh_after(), None);
        assert_eq!(refresh_after(3), None);
    }

    #[test]
    fn background_refresh_follows_the_schedule() {
        assert_eq!(refresh_after(0), Some(Duration::from_secs(15 * 60)));
        assert_eq!(refresh_after(1), Some(Duration::from_secs(15 * 60)));
        assert_eq!(refresh_after(2), Some(Duration::from_secs(60 * 60)));
    }
}

/// Whether automatic sync has something to send now. Held changes count
/// from when they were first seen waiting (`since`), not from their latest
/// change: a book read without a pause changes its place at every page, and
/// counting from that kept pushing the send back (heat, 23 December).
fn has_changes(library: &Mutex<Library>, since: &mut Option<Instant>) -> bool {
    let Ok(l) = library.lock() else { return false };
    if !l.sync_due_to_send(Duration::ZERO).unwrap_or(false) {
        *since = None;
        return false;
    }
    let first = *since.get_or_insert_with(Instant::now);
    first.elapsed() >= READING_HOLD || l.sync_due_to_send(READING_HOLD).unwrap_or(false)
}

/// Whether something waiting to be sent needs a full sync. When the library
/// can't be read, the full sync is the safe choice.
fn waiting_needs_files(library: &Mutex<Library>) -> bool {
    library.lock().ok().and_then(|l| l.sync_waiting_needs_files().ok()).unwrap_or(true)
}

/// How much one sync run does (see tbv_core::sync::sync_records_watched).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Depth {
    Full,
    Records,
}

/// What a sync run leaves to do.
#[derive(Clone, Copy, PartialEq, Eq)]
enum After {
    Done,
    /// A light sync brought news that needs file work: a full one now.
    FullNow,
    /// A sync failed partway: what it took in may need file work, so the
    /// next sync is a full one (which also retries what failed).
    FullNext,
}

/// Saves a renewed Supabase sign-in, or forgets one that was withdrawn.
/// A connection only forgets the sign-in it was using, never a newer one.
pub fn keep_session(library: &Library, cloud: &Cloud, outcome: &tbv_core::Result<impl Sized>) {
    // A newer Dropbox, Google Drive or OneDrive sign-in, too.
    let _ = library.keep_cloud_sign_ins();
    let Cloud::Supabase(client) = cloud else { return };
    let saved = library.sync_session().ok().flatten();
    let still_mine = saved.as_ref().is_some_and(|s| s.refresh_token == client.session().refresh_token);
    if matches!(outcome, Err(Error::SignedOut)) {
        if still_mine {
            let _ = library.set_sync_session(None);
        }
    } else if client.renewed() && (still_mine || saved.as_ref().is_some_and(|s| s.user_id == client.session().user_id)) {
        let _ = library.set_sync_session(Some(client.session()));
    }
}

/// Saves a renewed sign-in the moment it arrives, so quitting mid-sync
/// (or a second connection) never leaves an already-used one saved.
struct LibraryKeeper(Arc<Mutex<Library>>);

impl supabase::SessionKeeper for LibraryKeeper {
    fn latest(&self) -> Option<Session> {
        self.0.lock().ok()?.sync_session().ok().flatten()
    }

    fn save(&self, session: &Session) {
        if let Ok(library) = self.0.lock() {
            // Not if the person signed out (or in as someone else) meanwhile.
            if library.sync_session().ok().flatten().is_some_and(|s| s.user_id == session.user_id) {
                let _ = library.set_sync_session(Some(session));
            }
        }
    }
}

/// Before downloads go (Remove download, Offload, a phone's opened-only
/// books): checks their cloud copies byte for byte (verify.rs), asking the
/// places with the library unlocked. What it found goes in the Sync log.
pub fn check_before_removing(library: &Arc<Mutex<Library>>, ids: &[String]) -> tbv_core::Result<core_sync::verify::VerifyReport> {
    if ids.is_empty() {
        return Ok(Default::default());
    }
    let busy = || tbv_core::Error::Unsuitable("TBV is busy. Try again.".into());
    let temp = library.lock().map_err(|_| busy())?.paths().books_dir.join(".checking.download");
    let mut open = |lane: Lane| -> tbv_core::Result<Option<Box<dyn core_sync::Remote>>> {
        let l = library.lock().map_err(|_| busy())?;
        let cloud = match lane {
            Lane::Main => connect(library, &l)?,
            Lane::Also => connect_also(library, &l)?,
        };
        Ok(cloud.map(|c| Box::new(c) as Box<dyn core_sync::Remote>))
    };
    let report = core_sync::verify::verify_before_removing(library, ids, &mut open, &temp)?;
    if let Some(note) = report.note() {
        crate::errlog::write("sync", &note);
    }
    Ok(report)
}

/// The chosen service's connection, with a Supabase sign-in kept up to date.
pub fn connect(library: &Arc<Mutex<Library>>, l: &Library) -> tbv_core::Result<Option<Cloud>> {
    keep(library, l.connect()?)
}

/// As `connect`, for the second place.
pub fn connect_also(library: &Arc<Mutex<Library>>, l: &Library) -> tbv_core::Result<Option<Cloud>> {
    keep(library, l.connect_also()?)
}

fn keep(library: &Arc<Mutex<Library>>, mut cloud: Option<Cloud>) -> tbv_core::Result<Option<Cloud>> {
    if let Some(Cloud::Supabase(client)) = &mut cloud {
        client.keep_session_with(Arc::new(LibraryKeeper(library.clone())));
    }
    Ok(cloud)
}

/// Whether a sync run is going now, for every place that tells the window
/// sync's state: one that left it out turned the circle green mid-sync.
static RUNNING: AtomicBool = AtomicBool::new(false);

pub fn status(library: &Library, busy: bool) -> SyncStatus {
    let mut status = library.sync_status().unwrap_or(SyncStatus {
        state: SyncState::Error,
        last_success_at: None,
        behind: Vec::new(),
        uploads: Vec::new(),
        upload_pauses: Vec::new(),
        unchecked: false,
    });
    if (busy || RUNNING.load(Ordering::Relaxed)) && status.state != SyncState::Disabled {
        status.state = SyncState::Syncing;
    }
    status
}

fn emit_status(app: &AppHandle, library: &Mutex<Library>, busy: bool) {
    if let Ok(library) = library.lock() {
        let _ = app.emit("sync-status", status(&library, busy));
    }
}

/// One sync run, and what it leaves to do.
/// Syncs run since TBV started, light and full (by why), and records moved:
/// for the heat note written while a book is open (heat, 23 December).
#[derive(Debug, Default, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncCounts {
    pub light: u32,
    pub full: u32,
    pub full_why: std::collections::BTreeMap<String, u32>,
    pub light_why: std::collections::BTreeMap<String, u32>,
    pub sent: u32,
    pub received: u32,
}

static COUNTS: Mutex<Option<SyncCounts>> = Mutex::new(None);

pub fn sync_counts() -> SyncCounts {
    COUNTS.lock().ok().and_then(|c| c.clone()).unwrap_or_default()
}

/// As `run`, counted for the heat note.
fn run_noted(app: &AppHandle, library: &Arc<Mutex<Library>>, busy: &AtomicBool, depth: Depth, why: &str) -> After {
    let (after, moved) = run_counted(app, library, busy, depth);
    if let Ok(mut counts) = COUNTS.lock() {
        let c = counts.get_or_insert_with(SyncCounts::default);
        match depth {
            Depth::Records => {
                c.light += 1;
                *c.light_why.entry(why.to_string()).or_default() += 1;
            }
            Depth::Full => {
                c.full += 1;
                *c.full_why.entry(why.to_string()).or_default() += 1;
            }
        }
        c.sent += moved.0;
        c.received += moved.1;
    }
    after
}

fn run(app: &AppHandle, library: &Arc<Mutex<Library>>, busy: &AtomicBool, depth: Depth) -> After {
    run_counted(app, library, busy, depth).0
}

/// A sync for iOS's background time is running: work that belongs to it
/// is done before it's over, not left running after.
static IN_BACKGROUND: AtomicBool = AtomicBool::new(false);

#[cfg_attr(not(any(target_os = "ios", target_os = "macos")), allow(dead_code))]
pub(crate) fn in_background() -> bool {
    IN_BACKGROUND.load(Ordering::Relaxed)
}

/// After a sync that reached a place, on an iPhone, iPad or Mac: books from
/// Oathkin are looked for too, now and then (browser::deliveries_after_sync).
fn after_run(app: &AppHandle) {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    crate::browser::deliveries_after_sync(app);
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    let _ = app;
}

/// One sync, and the records it sent and took in.
fn run_counted(app: &AppHandle, library: &Arc<Mutex<Library>>, busy: &AtomicBool, depth: Depth) -> (After, (u32, u32)) {
    keep_listening_places(app, library);
    let ready = library.lock().ok().and_then(|l| l.sync_status().ok()).is_some_and(|s| s.state != SyncState::Disabled);
    if !ready {
        return (After::Done, (0, 0));
    }
    busy.store(true, Ordering::Relaxed);
    RUNNING.store(true, Ordering::Relaxed);
    emit_status(app, library, true);
    // A folder is opened (and a WebDAV server reached) outside the lock.
    // The epoch is read with the choice, so a switch while connecting stops this run.
    let first_epoch = library.lock().map(|l| l.sync_epoch()).unwrap_or_default();
    let connected = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into())).and_then(|l| {
        let provider = l.sync_provider()?;
        let device = l.device_id()?;
        let epoch = l.sync_epoch();
        Ok(match provider {
            Provider::Supabase | Provider::Off => connect(library, &l)?.map(|c| (c, epoch)),
            other => {
                drop(l);
                Some((Cloud::Files(core_sync::open_files(&other, device)?.0), epoch))
            }
        })
    });
    // The second place is reached on its own, so it syncs even when the first can't.
    let also = connect_second(library);
    let (main_view, also_view) = library
        .lock()
        .map(|l| (l.sync_provider().ok().map(|p| p.view()), l.sync_also().ok().flatten().map(|p| p.view())))
        .unwrap_or((None, None));
    let mut places = Vec::new();
    if let (Ok(Some(_)), Some(view)) = (&connected, &main_view) {
        places.push((Lane::Main, view.clone()));
    }
    if let (Some(_), Some(view)) = (&also, &also_view) {
        places.push((Lane::Also, view.clone()));
    }
    activity::begin(places);
    let (mut client, epoch) = match connected {
        Ok(Some((client, epoch))) => (Some(client), epoch),
        Ok(None) => (None, first_epoch),
        Err(e) => {
            if let Ok(l) = library.lock() {
                let _ = l.note_sync_failure(&e);
            }
            if let Some(view) = main_view {
                activity::unreachable(Lane::Main, view, e.to_string().trim_start_matches("offline: ").to_string());
            }
            (None, first_epoch)
        }
    };
    if also.is_none() {
        if let Some(view) = also_view {
            let why = library.lock().ok().and_then(|l| l.sync_overview().ok()).and_then(|o| o.also).and_then(|a| a.last_error);
            activity::unreachable(Lane::Also, view, why.unwrap_or_else(|| "TBV couldn't reach it.".into()));
        }
    }
    let mut second = also;
    if client.is_none() && second.is_none() {
        activity::end();
        busy.store(false, Ordering::Relaxed);
        RUNNING.store(false, Ordering::Relaxed);
        emit_status(app, library, false);
        return (After::FullNext, (0, 0));
    }
    let main_place = client.as_mut().map(|c| c as &mut dyn core_sync::Remote);
    let also_place = second.as_mut().map(|c| c as &mut dyn core_sync::Remote);
    let outcome = match depth {
        Depth::Full => core_sync::sync_watched(library, main_place, also_place, epoch, &activity::hear),
        Depth::Records => core_sync::sync_records_watched(library, main_place, also_place, epoch, &activity::hear),
    };
    activity::end();
    if let Ok(library) = library.lock() {
        for cloud in client.iter().chain(second.iter()) {
            keep_session(&library, cloud, &outcome);
        }
    }
    let keys = client.iter_mut().chain(second.iter_mut()).filter_map(|cloud| core_sync::Remote::wake_key(cloud).ok().flatten()).collect();
    crate::push::after_sync(keys, outcome.as_ref().is_ok_and(|r| r.sent > 0 || r.files_sent > 0));
    busy.store(false, Ordering::Relaxed);
    RUNNING.store(false, Ordering::Relaxed);
    emit_status(app, library, false);
    after_run(app);
    if let Ok(report) = &outcome {
        if report.received > 0 || report.files_received > 0 {
            let _ = app.emit("library-changed", ());
        }
    }
    let moved = outcome.as_ref().map(|r| (r.sent, r.received)).unwrap_or_default();
    let after = match outcome {
        Ok(report) if depth == Depth::Records && report.needs_files => After::FullNow,
        Ok(_) => After::Done,
        Err(_) => After::FullNext,
    };
    (after, moved)
}

/// Keeps listening places the same in TBV and on any Audiobookshelf server
/// signed in to. The library is only held to read and write the places.
fn keep_listening_places(app: &AppHandle, library: &Arc<Mutex<Library>>) {
    // No server signed in to: nothing to read or compare.
    let Ok(servers) = library.lock().map_err(|_| ()).and_then(|l| l.abs_servers().map_err(|_| ())) else { return };
    if servers.is_empty() {
        return;
    }
    let Ok(books) = library.lock().map_err(|_| ()).and_then(|l| l.listening_places().map_err(|_| ())) else { return };
    let mut moved = Vec::new();
    for mut server in servers {
        // An unreachable server (away from home, say) just waits for next time.
        if let Ok(here) = tbv_core::audiobookshelf::keep_places(&mut server, &books) {
            moved.extend(here);
        }
    }
    if let Ok(l) = library.lock() {
        let _ = l.keep_abs_sign_ins();
        for m in &moved {
            let _ = l.take_listening_place(m);
        }
    }
    if !moved.is_empty() {
        let _ = app.emit("library-changed", ());
    }
}

/// The second place's connection, if there is one. Trouble reaching it is
/// noted for Settings, and the first place syncs on its own.
fn connect_second(library: &Arc<Mutex<Library>>) -> Option<Cloud> {
    let l = library.lock().ok()?;
    let provider = l.sync_also().ok()??;
    let outcome = match provider {
        Provider::Supabase | Provider::Off => connect_also(library, &l),
        other => {
            let device = l.device_id().ok()?;
            drop(l);
            core_sync::open_files(&other, device).map(|(files, _)| Some(Cloud::Files(files)))
        }
    };
    match outcome {
        Ok(cloud) => cloud,
        Err(e) => {
            if let Ok(l) = library.lock() {
                let _ = l.note_lane_failure(&e, Lane::Also);
            }
            None
        }
    }
}

/// Signs in, and starts over with the cloud if it's a different account.
pub fn sign_in(library: &Mutex<Library>, email: &str, password: &str, create: bool) -> tbv_core::Result<bool> {
    let project = library
        .lock()
        .map_err(|_| Error::Unsuitable("the library is unavailable".into()))?
        .supabase_project()?
        .ok_or_else(|| Error::Unsuitable("Set up your Supabase project first.".into()))?;
    let session = if create {
        match supabase::sign_up(&project, email.trim(), password)? {
            Some(session) => session,
            None => return Ok(false),
        }
    } else {
        supabase::sign_in(&project, email.trim(), password)?
    };
    let mut library = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?;
    let before = library.sync_session()?.map(|s| s.user_id);
    let also_supabase = library.sync_also()? == Some(Provider::Supabase);
    // Another account is another library: only a place already on Supabase
    // starts over. A folder sync is left alone.
    if before.as_deref() != Some(session.user_id.as_str()) {
        if also_supabase {
            library.reset_also_sync("You signed in to a different Supabase account")?;
        }
        if library.sync_provider()? == Provider::Supabase {
            library.reset_sync("You signed in to a different Supabase account")?;
        }
    }
    library.set_sync_session(Some(&session))?;
    // Signing in only switches the main sync to Supabase when nothing else
    // has it: with a folder in use, Supabase can be the second place instead.
    let main = library.sync_provider()?;
    if !also_supabase && matches!(main, Provider::Supabase | Provider::Off) {
        library.set_sync_provider(&Provider::Supabase)?;
    }
    Ok(true)
}

pub fn sign_out(library: &Mutex<Library>) -> tbv_core::Result<()> {
    let (project, session) = {
        let mut library = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?;
        let out = (library.supabase_project()?, library.sync_session()?);
        library.set_sync_session(None)?;
        if library.sync_provider()? == Provider::Supabase {
            library.reset_sync("You signed out of Supabase")?;
        }
        if library.sync_also()? == Some(Provider::Supabase) {
            library.reset_also_sync("You signed out of Supabase")?;
        }
        out
    };
    if let (Some(project), Some(session)) = (project, session) {
        supabase::sign_out(&project, &session);
    }
    Ok(())
}

/// Chooses where the library is kept. A folder or WebDAV server is checked
/// first; the answer says whether it already held a library to join.
pub fn choose(library: &Mutex<Library>, provider: Provider) -> tbv_core::Result<bool> {
    let device = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?.device_id()?;
    let existing = match &provider {
        Provider::Supabase | Provider::Off => false,
        other => core_sync::open_files(other, device)?.1,
    };
    let mut l = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?;
    let before = l.sync_provider()?;
    l.set_sync_provider(&provider)?;
    let still_used = before.same_place(&provider) || l.sync_also()?.is_some_and(|a| a.same_place(&before));
    if !still_used {
        crate::cloud::forget(before);
    }
    Ok(existing)
}

/// Chooses (or, with `None`, stops) the second place. As with the first, a
/// folder or server is checked first and the answer says whether it already
/// held a library.
pub fn choose_also(library: &Mutex<Library>, provider: Option<Provider>) -> tbv_core::Result<bool> {
    let lock = || library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()));
    let device = lock()?.device_id()?;
    let existing = match &provider {
        Some(Provider::Supabase) => {
            let l = lock()?;
            if l.supabase_project()?.is_none() || l.sync_session()?.is_none() {
                return Err(Error::Unsuitable("Set up Supabase and sign in on its card first.".into()));
            }
            false
        }
        Some(Provider::Off) | None => false,
        Some(other) => core_sync::open_files(other, device)?.1,
    };
    let mut l = lock()?;
    let before = l.sync_also()?;
    l.set_sync_also(provider.as_ref())?;
    if let Some(before) = before {
        let still_used = provider.as_ref().is_some_and(|p| p.same_place(&before)) || l.sync_provider()?.same_place(&before);
        if !still_used {
            crate::cloud::forget(before);
        }
    }
    Ok(existing)
}

/// Fetches a book that's only in the cloud. Errors say what to do.
pub fn download(library: &Arc<Mutex<Library>>, book_id: &str) -> tbv_core::Result<()> {
    let client = {
        let l = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?;
        connect(library, &l)?
    };
    let second = connect_second(library);
    if client.is_none() && second.is_none() {
        return Err(Error::Unsuitable(
            "This book's file is on another device. Set up sync (Attune › Sync) to download it here.".into(),
        ));
    }
    let what = library.lock().ok().and_then(|l| l.cloud_book_path(book_id).ok().flatten().map(|p| l.file_named(&p))).unwrap_or_else(|| "A book".into());
    let outcome = fetch_book(library, book_id, client, second);
    let bytes = library.lock().ok().and_then(|l| l.book_file(book_id).ok()).and_then(|f| std::fs::metadata(f).ok()).map(|m| m.len()).unwrap_or(0);
    activity::book_fetched(what, bytes, outcome.as_ref().err().map(|e| e.to_string()));
    outcome
}

/// The sync places, first then second, to stream an audiobook from.
pub fn stream_places(library: &Arc<Mutex<Library>>) -> Vec<Cloud> {
    // A folder or WebDAV server is opened outside the lock, as for the second place.
    let first = (|| {
        let l = library.lock().ok()?;
        match l.sync_provider().ok()? {
            Provider::Supabase | Provider::Off => connect(library, &l).ok().flatten(),
            other => {
                let device = l.device_id().ok()?;
                drop(l);
                core_sync::open_files(&other, device).ok().map(|(files, _)| Cloud::Files(files))
            }
        }
    })();
    first.into_iter().chain(connect_second(library)).collect()
}

/// What each sync place's covers/ folder held when last looked, so covers
/// shown one after another don't each list it again.
static COVER_LISTS: Mutex<Vec<(Lane, Instant, Vec<String>)>> = Mutex::new(Vec::new());
const COVER_LIST_FOR: Duration = Duration::from_secs(10 * 60);
/// How old a list may be before a cover missing from it is looked for again.
const COVER_RECHECK: Duration = Duration::from_secs(60);

/// Fetches a book's cover because it's being shown (a phone, or a computer still
/// bringing its covers down), from the first
/// place that has it. None if neither has one.
pub fn cover_on_view(library: &Arc<Mutex<Library>>, book_id: &str) -> tbv_core::Result<Option<String>> {
    if let Some(cover) = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?.cover_here(book_id)? {
        return Ok(Some(cover));
    }
    let first = (|| {
        let l = library.lock().ok()?;
        match l.sync_provider().ok()? {
            Provider::Supabase | Provider::Off => connect(library, &l).ok().flatten(),
            other => {
                let device = l.device_id().ok()?;
                drop(l);
                core_sync::open_files(&other, device).ok().map(|(files, _)| Cloud::Files(files))
            }
        }
    })();
    for (cloud, lane) in [(first, Lane::Main), (connect_second(library), Lane::Also)] {
        let Some(mut cloud) = cloud else { continue };
        let hex = tbv_core::ids::book_id_hex(book_id);
        let listed = {
            let lists = COVER_LISTS.lock().map_err(|_| Error::Unsuitable("covers are unavailable".into()))?;
            lists
                .iter()
                .find(|(l, at, names)| {
                    // A cover the list hasn't got may have arrived since: a
                    // list over a minute old is read again for it.
                    let has = names.iter().any(|n| std::path::Path::new(n).file_stem().is_some_and(|s| s == hex));
                    *l == lane && at.elapsed() < COVER_LIST_FOR && (has || at.elapsed() < COVER_RECHECK)
                })
                .map(|(_, _, names)| names.clone())
        };
        let names = match listed {
            Some(names) => names,
            None => {
                let names = core_sync::Remote::list(&mut cloud, "covers/")?;
                let mut lists = COVER_LISTS.lock().map_err(|_| Error::Unsuitable("covers are unavailable".into()))?;
                lists.retain(|(l, ..)| *l != lane);
                lists.push((lane, Instant::now(), names.clone()));
                names
            }
        };
        let outcome = core_sync::holdings::cover_on_view(library, &mut cloud, lane, &names, book_id);
        if let Ok(library) = library.lock() {
            keep_session(&library, &cloud, &outcome);
        }
        if let Some(cover) = outcome? {
            return Ok(Some(cover));
        }
    }
    Ok(None)
}

fn fetch_book(library: &Arc<Mutex<Library>>, book_id: &str, client: Option<Cloud>, second: Option<Cloud>) -> tbv_core::Result<()> {
    // The first place, then the second if the first hasn't got it or can't be reached.
    let mut trouble = None;
    for (cloud, lane) in [(client, Lane::Main), (second, Lane::Also)] {
        let Some(mut cloud) = cloud else { continue };
        let outcome = core_sync::download_book_from(library, &mut cloud, book_id, lane);
        if let Ok(library) = library.lock() {
            keep_session(&library, &cloud, &outcome);
        }
        match outcome {
            Ok(true) => return Ok(()),
            Ok(false) => {}
            Err(e) => trouble = trouble.or(Some(e)),
        }
    }
    Err(trouble.unwrap_or_else(|| {
        let path = library.lock().ok().and_then(|l| l.cloud_book_path(book_id).ok().flatten());
        core_sync::not_in_cloud_at(path.as_deref())
    }))
}

/// Where each cloud app usually keeps its folder on Windows. Only a folder
/// that's really there is suggested.
pub fn likely_folder(service: &str) -> Option<PathBuf> {
    let home = PathBuf::from(std::env::var_os("USERPROFILE").or_else(|| std::env::var_os("HOME"))?);
    let candidates: Vec<PathBuf> = match service {
        "icloud" => vec![home.join("iCloudDrive"), home.join("iCloud Drive")],
        "dropbox" => vec![home.join("Dropbox")],
        "onedrive" => {
            let mut found: Vec<PathBuf> = std::env::var_os("OneDrive").map(PathBuf::from).into_iter().collect();
            found.push(home.join("OneDrive"));
            found
        }
        "gdrive" => {
            let mut found: Vec<PathBuf> = ('D'..='Z').map(|d| PathBuf::from(format!("{d}:\\My Drive"))).collect();
            found.push(home.join("Google Drive").join("My Drive"));
            found.push(home.join("Google Drive"));
            found
        }
        "mega" => vec![home.join("MEGA"), home.join("MEGAsync"), home.join("Documents").join("MEGAsync")],
        _ => Vec::new(),
    };
    candidates.into_iter().find(|p| p.is_dir())
}

/// The Supabase place to tidy up, and the other place, each with its lane.
type TidyPlaces = ((Cloud, Lane), Option<(Cloud, Lane)>);

fn tidy_places(library: &Arc<Mutex<Library>>) -> tbv_core::Result<TidyPlaces> {
    let unavailable = || Error::Unsuitable("the library is unavailable".into());
    let (main_is, also_is) = {
        let l = library.lock().map_err(|_| unavailable())?;
        (l.sync_provider()? == Provider::Supabase, l.sync_also()? == Some(Provider::Supabase))
    };
    if !main_is && !also_is {
        return Err(Error::Unsuitable("This library doesn't sync with Supabase.".into()));
    }
    let main = {
        let l = library.lock().map_err(|_| unavailable())?;
        connect(library, &l)?
    };
    let also = connect_second(library);
    let signed_out = || Error::Unsuitable("Sign in to Supabase (Attune › Sync) first.".into());
    if main_is {
        Ok(((main.ok_or_else(signed_out)?, Lane::Main), also.map(|c| (c, Lane::Also))))
    } else {
        Ok(((also.ok_or_else(signed_out)?, Lane::Also), main.map(|c| (c, Lane::Main))))
    }
}

/// What tidying up Supabase would do.
pub fn plan_tidy(library: &Arc<Mutex<Library>>) -> tbv_core::Result<core_sync::tidy::TidyPlan> {
    let ((mut place, _), mut other) = tidy_places(library)?;
    let outcome = core_sync::tidy::plan_tidy(library, &mut place, other.as_mut().map(|(c, _)| c as &mut dyn core_sync::Remote));
    if let Ok(l) = library.lock() {
        keep_session(&l, &place, &outcome);
    }
    outcome
}

/// Removes Supabase's copies of books that aren't on this computer, sending
/// any the other place lacks there first. Tells the window how far it's got.
pub fn tidy(app: &AppHandle, library: &Arc<Mutex<Library>>) -> tbv_core::Result<core_sync::tidy::TidyReport> {
    let ((mut place, lane), mut other) = tidy_places(library)?;
    let plan = core_sync::tidy::plan_tidy(library, &mut place, other.as_mut().map(|(c, _)| c as &mut dyn core_sync::Remote))?;
    let temp = std::env::temp_dir().join(format!("tbv-tidy-{}", std::process::id()));
    let outcome = core_sync::tidy::tidy(
        library,
        &mut place,
        lane,
        other.as_mut().map(|(c, l)| (c as &mut dyn core_sync::Remote, *l)),
        &plan,
        &temp,
        &AtomicBool::new(false),
        &mut |progress| {
            let _ = app.emit("tidy-progress", progress);
        },
    );
    let _ = std::fs::remove_dir_all(&temp);
    if let Ok(l) = library.lock() {
        keep_session(&l, &place, &outcome);
    }
    outcome
}

/// Every file TBV keeps in Supabase, by type, with whether a copy is kept
/// anywhere else.
pub fn supabase_contents(library: &Arc<Mutex<Library>>) -> tbv_core::Result<Vec<core_sync::contents::StoredFile>> {
    let ((mut place, _), mut other) = tidy_places(library)?;
    let outcome = core_sync::contents::list_contents(library, &mut place, other.as_mut().map(|(c, _)| c as &mut dyn core_sync::Remote));
    if let Ok(l) = library.lock() {
        keep_session(&l, &place, &outcome);
    }
    outcome
}

/// Removes the chosen files from Supabase. Tells the window how far it's got.
pub fn remove_supabase_files(app: &AppHandle, library: &Arc<Mutex<Library>>, paths: &[String]) -> tbv_core::Result<core_sync::contents::RemoveReport> {
    let ((mut place, _), _) = tidy_places(library)?;
    let outcome = core_sync::contents::remove_contents(&mut place, paths, &AtomicBool::new(false), &mut |done, total| {
        let _ = app.emit("tidy-progress", core_sync::tidy::TidyProgress { done, total });
    });
    if let Ok(l) = library.lock() {
        keep_session(&l, &place, &outcome);
    }
    outcome
}

/// How much of the Supabase project this library is using.
pub fn supabase_usage(library: &Arc<Mutex<Library>>) -> tbv_core::Result<core_sync::supabase::Usage> {
    let ((mut place, _), _) = tidy_places(library)?;
    let outcome = match &mut place {
        Cloud::Supabase(client) => client.usage(),
        Cloud::Files(_) => Err(Error::Unsuitable("This library doesn't sync with Supabase.".into())),
    };
    if let Ok(l) = library.lock() {
        keep_session(&l, &place, &outcome);
    }
    outcome
}

/// One sync place's content by type, for Attunement › Storage & Backup (embre, 28 November).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudSpace {
    pub provider: core_sync::ProviderView,
    pub space: Option<core_sync::contents::Space>,
    pub problem: Option<String>,
}

/// What each sync place holds, by type, from the places' own listings.
pub fn cloud_space(library: &Arc<Mutex<Library>>) -> tbv_core::Result<Vec<CloudSpace>> {
    let unavailable = || Error::Unsuitable("the library is unavailable".into());
    let (main_provider, also_provider) = {
        let l = library.lock().map_err(|_| unavailable())?;
        (l.sync_provider()?, l.sync_also()?)
    };
    let measure = |provider: &Provider, cloud: tbv_core::Result<Option<Cloud>>| -> CloudSpace {
        let (space, problem) = match cloud {
            Ok(Some(mut cloud)) => {
                let listed = core_sync::contents::list_contents(library, &mut cloud, None);
                if let Ok(l) = library.lock() {
                    keep_session(&l, &cloud, &listed);
                }
                match listed {
                    Ok(files) => (Some(core_sync::contents::Space::of(&files)), None),
                    Err(e) => (None, Some(e.to_string())),
                }
            }
            Ok(None) => (None, Some("Not signed in.".into())),
            Err(e) => (None, Some(e.to_string())),
        };
        CloudSpace { provider: provider.view(), space, problem }
    };
    let mut out = Vec::new();
    if main_provider != Provider::Off {
        let cloud = match &main_provider {
            Provider::Supabase => library.lock().map_err(|_| unavailable()).and_then(|l| connect(library, &l)),
            other => {
                let device = library.lock().map_err(|_| unavailable()).and_then(|l| l.device_id())?;
                core_sync::open_files(other, device).map(|(files, _)| Some(Cloud::Files(files)))
            }
        };
        out.push(measure(&main_provider, cloud));
    }
    if let Some(also) = also_provider.as_ref().filter(|p| **p != Provider::Off) {
        out.push(measure(also, connect_second(library).ok_or_else(|| Error::Unsuitable("TBV couldn't reach it.".into())).map(Some)));
    }
    Ok(out)
}

/// Where every book's file is: here, and in each sync place, from the
/// places' own listings. A place that can't be reached says why.
pub fn book_places(library: &Arc<Mutex<Library>>) -> tbv_core::Result<core_sync::places::PlacesView> {
    let unavailable = || Error::Unsuitable("the library is unavailable".into());
    let (main_provider, also_provider) = {
        let l = library.lock().map_err(|_| unavailable())?;
        (l.sync_provider()?, l.sync_also()?)
    };
    let check = |cloud: tbv_core::Result<Option<Cloud>>| -> (Option<std::collections::HashSet<String>>, Option<String>) {
        match cloud {
            Ok(Some(mut cloud)) => {
                let held = core_sync::places::held(&mut cloud);
                if let Ok(l) = library.lock() {
                    keep_session(&l, &cloud, &held);
                }
                match held {
                    Ok(held) => (Some(held), None),
                    Err(e) => (None, Some(e.to_string())),
                }
            }
            Ok(None) => (None, Some("Not signed in.".into())),
            Err(e) => (None, Some(e.to_string())),
        }
    };
    let (main_held, main_problem) = if main_provider == Provider::Off {
        (None, None)
    } else {
        // A folder or WebDAV server is opened with the library free, as sync does:
        // a slow server mustn't hold up the rest of the app.
        let cloud = match &main_provider {
            Provider::Supabase => library.lock().map_err(|_| unavailable()).and_then(|l| connect(library, &l)),
            other => {
                let device = library.lock().map_err(|_| unavailable()).and_then(|l| l.device_id())?;
                core_sync::open_files(other, device).map(|(files, _)| Some(Cloud::Files(files)))
            }
        };
        check(cloud)
    };
    let (also_held, also_problem) = match &also_provider {
        None | Some(Provider::Off) => (None, None),
        Some(_) => check(connect_second(library).ok_or_else(|| Error::Unsuitable("TBV couldn't reach it.".into())).map(Some)),
    };
    let books = core_sync::places::book_places(library, main_held.as_ref(), also_held.as_ref())?;
    let place = |provider: &Provider, problem| core_sync::places::PlaceCheck { provider: provider.view(), problem };
    Ok(core_sync::places::PlacesView {
        main: (main_provider != Provider::Off).then(|| place(&main_provider, main_problem)),
        also: also_provider.as_ref().filter(|p| **p != Provider::Off).map(|p| place(p, also_problem)),
        books,
    })
}

/// "Check this book's file": what each sync place shows of the book's file,
/// in plain lines the person can copy and send. Looks only; changes nothing
/// except asking iCloud on a phone to bring the file down.
pub fn check_book_file(library: &Arc<Mutex<Library>>, book_id: &str) -> tbv_core::Result<String> {
    let unavailable = || Error::Unsuitable("the library is unavailable".into());
    let (path, places, device) = {
        let l = library.lock().map_err(|_| unavailable())?;
        let path = l.cloud_book_path(book_id)?;
        let places = [Some((l.sync_provider()?, "First sync place")), l.sync_also()?.map(|p| (p, "Second sync place"))];
        (path, places, l.device_id()?)
    };
    let mut lines = vec![format!("TBV {} on {}", env!("CARGO_PKG_VERSION"), std::env::consts::OS)];
    let Some(path) = path else {
        lines.push("This book has no file name in the library, so no device has said it sent the file.".into());
        return Ok(lines.join("\n"));
    };
    lines.push(format!("Looking for: {path}"));
    let name = path.trim_start_matches("books/").to_string();
    let stem = name.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or_else(|| name.clone());
    for (provider, label) in places.into_iter().flatten() {
        match &provider {
            Provider::Off => continue,
            Provider::Folder { service, path: chosen } => {
                lines.push(format!("{label}: a folder ({service})"));
                let chosen = std::path::Path::new(chosen);
                lines.push(format!("  Chosen folder: {} ({})", chosen.display(), if chosen.is_dir() { "found" } else { "not found" }));
                let Some(root) = tbv_core::sync::files::library_root(chosen) else {
                    lines.push("  No library folder in it.".into());
                    continue;
                };
                lines.push(format!("  Library folder: {}", root.display()));
                let books = root.join("books");
                match std::fs::read_dir(&books) {
                    Ok(entries) => {
                        let names: Vec<String> = entries.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
                        let stand_ins = names.iter().filter(|n| n.starts_with('.') && n.ends_with(".icloud")).count();
                        lines.push(format!("  books folder lists {} items ({stand_ins} not downloaded yet)", names.len()));
                        let same: Vec<&String> = names.iter().filter(|n| n.trim_start_matches('.').starts_with(&stem)).collect();
                        if same.is_empty() {
                            lines.push("  Nothing for this book is listed there.".into());
                        } else {
                            lines.push(format!("  Listed for this book: {}", same.iter().map(|s| s.as_str()).collect::<Vec<_>>().join(", ")));
                        }
                    }
                    Err(e) => lines.push(format!("  books folder can't be read: {e}")),
                }
                let file = books.join(&name);
                #[cfg(target_os = "ios")]
                let seen = tauri_plugin_tbv_ios::inspect(&file);
                #[cfg(not(target_os = "ios"))]
                let seen: Option<serde_json::Value> = None;
                if let Some(seen) = seen {
                    let flag = |k: &str| seen.get(k).and_then(|v| v.as_bool()).map(|b| if b { "yes" } else { "no" }).unwrap_or("?");
                    let text = |k: &str| seen.get(k).and_then(|v| v.as_str().map(str::to_string).or_else(|| v.as_u64().map(|n| n.to_string())));
                    lines.push(format!("  iPhone: file here {}, stand-in {}, folder is iCloud {}", flag("here"), flag("standIn"), flag("folderUbiquitous")));
                    lines.push(format!("  iPhone: folder lists {} items, has this file {}", text("listed").unwrap_or_else(|| "?".into()), flag("listedHas")));
                    if let Some(status) = text("status") {
                        lines.push(format!("  iCloud says: {status}"));
                    }
                    for key in ["downloadError", "listError", "readError"] {
                        if let Some(e) = text(key) {
                            lines.push(format!("  {key}: {e}"));
                        }
                    }
                    match text("index") {
                        Some(found) => lines.push(format!("  iCloud's index has it at: {found}")),
                        None => lines.push("  iCloud's index doesn't have it".into()),
                    }
                    lines.push(format!("  After asking iCloud for it: here {}", flag("hereAfter")));
                } else {
                    lines.push(format!("  File here: {}", if file.is_file() { "yes" } else { "no" }));
                }
            }
            other => {
                let view = other.view();
                lines.push(format!("{label}: {}", view.service.unwrap_or_else(|| view.kind.to_string())));
                let opened = match other {
                    Provider::Supabase => {
                        let l = library.lock().map_err(|_| unavailable())?;
                        if label.starts_with("First") { connect(library, &l) } else { connect_also(library, &l) }
                            .and_then(|c| c.ok_or_else(|| Error::Unsuitable("not signed in".into())))
                    }
                    _ => core_sync::open_files(other, device.clone()).map(|(files, _)| Cloud::Files(files)),
                };
                match opened {
                    Ok(mut files) => match core_sync::Remote::list(&mut files, "books/") {
                        Ok(names) => {
                            let has = names.iter().any(|n| n.trim_start_matches("books/").starts_with(&stem));
                            lines.push(format!("  books lists {} files, this book {}", names.len(), if has { "listed" } else { "not listed" }));
                        }
                        Err(e) => lines.push(format!("  Couldn't list books: {e}")),
                    },
                    Err(e) => lines.push(format!("  Couldn't open it: {e}")),
                }
            }
        }
    }
    Ok(lines.join("\n"))
}

/// Where a book's file is on this computer: TBV's own copy, and its copy in
/// a synced folder (iCloud Drive and the like), with that folder's service.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookFilePlaces {
    pub here: Option<String>,
    pub cloud: Option<String>,
    pub service: Option<String>,
}

pub fn book_file_places(library: &Arc<Mutex<Library>>, book_id: &str) -> tbv_core::Result<BookFilePlaces> {
    let l = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?;
    let here = l.book_file(book_id).ok().filter(|p| p.is_file()).map(|p| p.display().to_string());
    let path = l.cloud_book_path(book_id)?;
    let places = [Some(l.sync_provider()?), l.sync_also()?];
    drop(l);
    let mut found = BookFilePlaces { here, cloud: None, service: None };
    let Some(path) = path else { return Ok(found) };
    let key = core_sync::cloud_file_key(&path);
    for provider in places.into_iter().flatten() {
        let Provider::Folder { service, path: chosen } = provider else { continue };
        let Some(root) = tbv_core::sync::files::library_root(std::path::Path::new(&chosen)) else { continue };
        let books = root.join("books");
        // Its short name, or its name from before 0.107.
        let named = std::fs::read_dir(&books).ok().and_then(|entries| {
            entries
                .flatten()
                .map(|e| e.file_name().to_string_lossy().into_owned())
                .find(|n| core_sync::cloud_file_key(n) == key)
        });
        if let Some(name) = named {
            found.cloud = Some(books.join(name).display().to_string());
            found.service = Some(service);
            break;
        }
    }
    Ok(found)
}
