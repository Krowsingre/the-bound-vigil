//! What sync is doing right now, and what it did lately, for the Sync
//! activity page. Sync runs report into it as they go (see
//! `tbv_core::sync::SyncEvent`), and so do books fetched when they're opened.
//! Kept in memory only: it starts empty each time TBV opens.

use std::collections::VecDeque;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter};
use tbv_core::sync::{Direction, Lane, ProviderView, SyncEvent, SyncStep};

/// How many finished files the page lists.
const KEEP: usize = 200;

#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncActivity {
    pub running: bool,
    pub started_at: Option<String>,
    pub finished_at: Option<String>,
    /// Each place in this run (or the last one), first place first.
    pub places: Vec<PlaceActivity>,
    /// Finished files, newest first.
    pub recent: VecDeque<FileActivity>,
    /// Changes received and sent, in words, newest first.
    pub changes: VecDeque<ChangeActivity>,
    /// Sharing with Oathkin and Grimoire: what happened, newest first.
    pub sharing: VecDeque<NoteActivity>,
    /// Syncs on a phone while TBV was off the screen, newest first.
    pub background: VecDeque<NoteActivity>,
    /// Apple Translate: whether it can run here, and books it couldn't translate.
    pub translate: VecDeque<NoteActivity>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteActivity {
    pub what: String,
    pub at: String,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeActivity {
    pub lane: Lane,
    /// Down: received from another device. Up: sent from this one.
    pub direction: Direction,
    pub what: String,
    pub at: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaceActivity {
    pub lane: Lane,
    pub provider: ProviderView,
    pub step: Option<SyncStep>,
    pub received: u32,
    pub sent: u32,
    /// This device's changes waiting to be sent when sending began.
    pub to_send: u32,
    /// Files planned for the step that's going, and how many are done.
    pub files_total: u32,
    pub files_done: u32,
    pub bytes_total: u64,
    pub bytes_done: u64,
    pub current: Option<FileActivity>,
    pub finished: bool,
    pub problem: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileActivity {
    /// None for a book fetched when it was opened.
    pub lane: Option<Lane>,
    pub direction: Direction,
    /// Where it is in the cloud, for Try again; None for a book fetched when opened.
    pub path: Option<String>,
    pub what: String,
    pub bytes: u64,
    pub at: String,
    pub problem: Option<String>,
}

static ACTIVITY: Mutex<Option<SyncActivity>> = Mutex::new(None);
static APP: OnceLock<AppHandle> = OnceLock::new();

pub fn attach(app: AppHandle) {
    let _ = APP.set(app);
}

/// The app, once it has started.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub fn app() -> Option<AppHandle> {
    APP.get().cloned()
}

pub fn current() -> SyncActivity {
    ACTIVITY.lock().ok().and_then(|a| a.clone()).unwrap_or_default()
}

/// The window hears of activity at most this often: a sync can report
/// hundreds of things a second, and sending the whole page each time kept
/// the phone busy (the splash stuttered, and it costs battery).
const TELL_EVERY: Duration = Duration::from_millis(250);

/// When the window was last told, and whether a later telling is already due.
static TOLD: Mutex<(Option<Instant>, bool)> = Mutex::new((None, false));

fn change(work: impl FnOnce(&mut SyncActivity)) {
    {
        let Ok(mut guard) = ACTIVITY.lock() else { return };
        work(guard.get_or_insert_with(SyncActivity::default));
    }
    let wait = {
        let Ok(mut told) = TOLD.lock() else { return };
        if told.1 {
            return; // A telling is due already, and will carry this too.
        }
        match told.0.map(|at| at.elapsed()) {
            Some(since) if since < TELL_EVERY => {
                told.1 = true;
                Some(TELL_EVERY - since)
            }
            _ => {
                told.0 = Some(Instant::now());
                None
            }
        }
    };
    match wait {
        None => tell(),
        Some(wait) => {
            std::thread::spawn(move || {
                std::thread::sleep(wait);
                if let Ok(mut told) = TOLD.lock() {
                    *told = (Some(Instant::now()), false);
                }
                tell();
            });
        }
    }
}

/// Sends the window the activity as it is now.
fn tell() {
    let snapshot = current();
    if let Some(app) = APP.get() {
        let _ = app.emit("sync-activity", snapshot);
    }
}

fn now() -> String {
    tbv_core::time::now_utc()
}

fn remember(activity: &mut SyncActivity, item: FileActivity) {
    activity.recent.push_front(item);
    activity.recent.truncate(KEEP);
}

/// A run is starting with these places.
pub fn begin(places: Vec<(Lane, ProviderView)>) {
    change(|a| {
        a.running = true;
        a.started_at = Some(now());
        a.finished_at = None;
        a.places = places
            .into_iter()
            .map(|(lane, provider)| PlaceActivity {
                lane,
                provider,
                step: None,
                received: 0,
                sent: 0,
                to_send: 0,
                files_total: 0,
                files_done: 0,
                bytes_total: 0,
                bytes_done: 0,
                current: None,
                finished: false,
                problem: None,
            })
            .collect();
    });
}

/// A place that couldn't be reached at all, so it never started.
pub fn unreachable(lane: Lane, provider: ProviderView, problem: String) {
    crate::errlog::write("sync", &format!("{}: couldn't be reached: {problem}", place_label(lane)));
    change(|a| {
        a.places.retain(|p| p.lane != lane);
        a.places.push(PlaceActivity {
            lane,
            provider,
            step: None,
            received: 0,
            sent: 0,
            to_send: 0,
            files_total: 0,
            files_done: 0,
            bytes_total: 0,
            bytes_done: 0,
            current: None,
            finished: true,
            problem: Some(problem),
        });
        a.places.sort_by_key(|p| p.lane != Lane::Main);
    });
}

pub fn end() {
    change(|a| {
        a.running = false;
        a.finished_at = Some(now());
        for place in &mut a.places {
            place.current = None;
            place.finished = true;
        }
    });
}

/// The place a sync line is about, for the Sync log.
fn place_label(lane: Lane) -> &'static str {
    if lane == Lane::Also { "second sync place" } else { "sync place" }
}

/// Hears one event from a sync run.
pub fn hear(event: SyncEvent) {
    change(|a| {
        let lane = match &event {
            SyncEvent::Step { lane, .. }
            | SyncEvent::Records { lane, .. }
            | SyncEvent::ChangesPlanned { lane, .. }
            | SyncEvent::ChangeFiles { lane, .. }
            | SyncEvent::FilesPlanned { lane, .. }
            | SyncEvent::File { lane, .. }
            | SyncEvent::Change { lane, .. }
            | SyncEvent::Finished { lane, .. }
            | SyncEvent::Inventory { lane, .. }
            | SyncEvent::Uploads { lane, .. } => *lane,
        };
        let mut finished_file = None;
        if let Some(place) = a.places.iter_mut().find(|p| p.lane == lane) {
            match event {
                SyncEvent::Step { step, .. } => {
                    place.step = Some(step);
                    place.files_total = 0;
                    place.files_done = 0;
                    place.bytes_total = 0;
                    place.bytes_done = 0;
                }
                SyncEvent::Records { received, sent, .. } => {
                    place.received = received;
                    place.sent = sent;
                }
                SyncEvent::ChangesPlanned { count, .. } => {
                    place.to_send = count;
                }
                // While getting changes, files counts the change files read.
                SyncEvent::ChangeFiles { done, total, .. } => {
                    place.files_done = done;
                    place.files_total = total;
                }
                SyncEvent::FilesPlanned { count, bytes, .. } => {
                    place.files_total += count;
                    place.bytes_total += bytes;
                }
                SyncEvent::File { direction, path, what, bytes, done, problem, .. } => {
                    if let (true, Some(problem)) = (done, &problem) {
                        let doing = match direction {
                            Direction::Up => "send",
                            Direction::Down => "fetch",
                            Direction::Erase => "erase",
                        };
                        crate::errlog::write("sync", &format!("{}: couldn't {doing} {what} ({path}): {problem}", place_label(lane)));
                    }
                    let item = FileActivity { lane: Some(lane), direction, path: Some(path), what, bytes, at: now(), problem };
                    if done {
                        place.files_done += 1;
                        if direction == Direction::Up {
                            place.bytes_done += bytes;
                        }
                        place.current = None;
                        finished_file = Some(item);
                    } else {
                        place.current = Some(item);
                    }
                }
                SyncEvent::Change { direction, what, .. } => {
                    a.changes.push_front(ChangeActivity { lane, direction, what, at: now() });
                    a.changes.truncate(KEEP);
                }
                SyncEvent::Finished { problem, .. } => {
                    match &problem {
                        Some(problem) => crate::errlog::write("sync", &format!("{}: sync stopped: {problem}", place_label(lane))),
                        None if place.received + place.sent > 0 => crate::errlog::write(
                            "sync",
                            &format!("{}: finished, {} changes received, {} sent, {} files", place_label(lane), place.received, place.sent, place.files_done),
                        ),
                        None => {}
                    }
                    place.finished = true;
                    place.current = None;
                    place.problem = problem;
                }
                // Only for the log, for now (sync plan step 1, 16 December).
                SyncEvent::Inventory { note, problem, .. } => {
                    crate::errlog::write("sync", &format!("{}: inventory{}: {note}", place_label(lane), if problem { " (not finished)" } else { "" }));
                }
                SyncEvent::Uploads { note, .. } => {
                    crate::errlog::write("sync", &format!("{}: sending: {note}", place_label(lane)));
                }
            }
        }
        if let Some(item) = finished_file {
            remember(a, item);
        }
    });
}

/// Something that happened sharing with Oathkin or Grimoire, so a failure
/// shows its reason on the Sync activity page.
pub fn note(what: impl Into<String>, problem: Option<String>) {
    let what = what.into();
    change(move |a| {
        a.sharing.push_front(NoteActivity { what, at: now(), problem });
        a.sharing.truncate(KEEP);
    });
}

/// A sync on a phone while TBV was off the screen, and whether it finished.
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
pub fn background(what: impl Into<String>, problem: Option<String>) {
    let what = what.into();
    change(move |a| {
        a.background.push_front(NoteActivity { what, at: now(), problem });
        a.background.truncate(KEEP);
    });
}

/// Apple Translate on iPhone, iPad and Mac: what its check said, and why a
/// book couldn't be translated, shown on the Sync activity page.
#[cfg_attr(not(any(target_os = "ios", target_os = "macos")), allow(dead_code))]
pub fn translate(what: impl Into<String>, problem: Option<String>) {
    let what = what.into();
    change(move |a| {
        a.translate.push_front(NoteActivity { what, at: now(), problem });
        a.translate.truncate(KEEP);
    });
}

/// Empties the list of recent changes, when asked to on the Sync activity page.
pub fn clear_changes() {
    change(|a| a.changes.clear());
}

/// A book fetched because it was opened (or sent somewhere) and only the cloud had it.
pub fn book_fetched(what: String, bytes: u64, problem: Option<String>) {
    change(|a| remember(a, FileActivity { lane: None, direction: Direction::Down, path: None, what, bytes, at: now(), problem }));
}
