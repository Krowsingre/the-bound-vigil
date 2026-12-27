// Both Windows close entry points hide TBV right away, then keep the webview
// alive long enough to save reading, listening and writing progress.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Window};

use crate::{hardcover, sync};

static REQUESTED: AtomicBool = AtomicBool::new(false);
static FINISHING: AtomicBool = AtomicBool::new(false);
/// When the close began, for the timings in the error log (embre, 11 December).
static ASKED_AT: std::sync::OnceLock<std::time::Instant> = std::sync::OnceLock::new();
fn since_asked() -> String {
    ASKED_AT.get().map(|at| format!("{:.1} s after closing began", at.elapsed().as_secs_f64())).unwrap_or_default()
}

fn hide(app: &AppHandle) {
    for window in app.webview_windows().values() {
        let _ = window.hide();
    }
}

/// TBV is on its way out (its windows are hidden and it's saving before it ends).
pub(crate) fn ending() -> bool {
    REQUESTED.load(Ordering::Acquire)
}

pub(super) fn request(window: &Window) {
    if REQUESTED.swap(true, Ordering::AcqRel) {
        crate::errlog::write("close", &format!("asked to close again while already closing ({})", since_asked()));
        return;
    }
    let _ = ASKED_AT.set(std::time::Instant::now());
    let app = window.app_handle().clone();
    crate::errlog::write("close", &format!("window \"{}\" asked to close (close button, Alt+F4, the taskbar or Windows)", window.label()));
    hide(&app);
    let _ = window.emit("tbv://quit-requested", ());
    // The page normally acknowledges after flushing. If it hasn't loaded
    // or has stopped responding, quit once the save window has passed.
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(2));
        finish(app);
    });
}

pub(super) fn finish(app: AppHandle) {
    if FINISHING.swap(true, Ordering::AcqRel) {
        return;
    }
    let _ = ASKED_AT.set(std::time::Instant::now());
    crate::errlog::write("close", &format!("saving and finishing sync before quitting ({})", since_asked()));
    if !REQUESTED.swap(true, Ordering::AcqRel) {
        hide(&app);
    }
    std::thread::spawn(move || {
        let sends = app.try_state::<Arc<hardcover::Sends>>().map(|s| s.inner().clone());
        let ratings = sends.map(|sends| std::thread::spawn(move || sends.finish(Duration::from_secs(5))));
        let syncing = std::time::Instant::now();
        if let Some(worker) = app.try_state::<Arc<sync::SyncWorker>>() {
            worker.finish(Duration::from_secs(8));
        }
        crate::errlog::write("close", &format!("sync finished in {:.1} s ({})", syncing.elapsed().as_secs_f64(), since_asked()));
        if let Some(ratings) = ratings {
            let _ = ratings.join();
        }
        crate::errlog::write("close", "quitting");
        // If ending stalls (something holding on as it closes), TBV still ends: a TBV left
        // half-closed kept its tray icon and swallowed every later launch (embre, 3 December).
        std::thread::spawn(|| {
            std::thread::sleep(Duration::from_secs(10));
            crate::errlog::write("close", "still running 10 seconds after quitting: ending it");
            std::process::exit(0);
        });
        app.exit(0);
    });
}

/// The page's answer to tbv://update-saving.
static SAVED: std::sync::Mutex<Option<std::sync::mpsc::Sender<()>>> = std::sync::Mutex::new(None);

/// Updating (27 December): the same saving as closing, before the installer
/// starts. The page saves both workspace panes and the reading, listening and
/// writing places; Hardcover sends finish; sync sends what's waiting (records
/// only) and stops. TBV isn't ended here: the updater ends it as the installer
/// starts, and the installer waits for it to be gone. Each step's outcome
/// goes in the log. Files still waiting to sync stay queued for next time.
pub(crate) fn prepare_for_update(app: &AppHandle) {
    let began = std::time::Instant::now();
    let log = |text: String| crate::errlog::write("update", &format!("{text} ({:.1} s into saving)", began.elapsed().as_secs_f64()));
    let (tx, rx) = std::sync::mpsc::channel();
    if let Ok(mut slot) = SAVED.lock() {
        *slot = Some(tx);
    }
    let page = match app.get_webview_window("main") {
        Some(main) if main.emit("tbv://update-saving", ()).is_ok() => match rx.recv_timeout(Duration::from_secs(6)) {
            Ok(()) => "the page saved",
            Err(_) => "the page didn't say it had saved within 6 s",
        },
        _ => "no page open to save",
    };
    log(page.to_string());
    let sends = app.try_state::<Arc<hardcover::Sends>>().map(|s| s.inner().clone());
    let ratings = sends.map(|sends| std::thread::spawn(move || sends.finish(Duration::from_secs(5))));
    let synced = app.try_state::<Arc<sync::SyncWorker>>().map(|worker| worker.finish(Duration::from_secs(8)));
    log(match synced {
        Some(true) => "sync sent what was waiting and stopped".to_string(),
        Some(false) => "sync didn't finish within 8 s: what's left waits for next time".to_string(),
        None => "sync wasn't running".to_string(),
    });
    if let Some(ratings) = ratings {
        log(match ratings.join() {
            Ok(true) => "Hardcover sends finished".to_string(),
            _ => "Hardcover sends still going after 5 s: they're sent next time".to_string(),
        });
    }
    // The splash card stays up showing "Installing…".
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.hide();
    }
}

/// The page has saved for an update.
pub(crate) fn update_saved() {
    if let Ok(mut slot) = SAVED.lock() {
        if let Some(tx) = slot.take() {
            let _ = tx.send(());
        }
    }
}
