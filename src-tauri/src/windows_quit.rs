// Both Windows close entry points hide TBV right away, then keep the webview
// alive long enough to save reading, listening and writing progress.
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, Window};

use crate::{hardcover, sync};

static REQUESTED: AtomicBool = AtomicBool::new(false);
static FINISHING: AtomicBool = AtomicBool::new(false);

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
        return;
    }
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
    if !REQUESTED.swap(true, Ordering::AcqRel) {
        hide(&app);
    }
    std::thread::spawn(move || {
        let sends = app.try_state::<Arc<hardcover::Sends>>().map(|s| s.inner().clone());
        let ratings = sends.map(|sends| std::thread::spawn(move || sends.finish(Duration::from_secs(5))));
        if let Some(worker) = app.try_state::<Arc<sync::SyncWorker>>() {
            worker.finish(Duration::from_secs(8));
        }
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
