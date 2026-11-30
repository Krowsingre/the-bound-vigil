//! Locked by Adobe (embre, 30 November 2026): looks inside each EPUB here
//! once, in the background, for Adobe's lock; new and downloaded books are
//! caught on the next look. The library is locked only to read the list and
//! to note what was found, never while files are read.

use std::path::Path;
use std::thread;
use std::time::Duration;

use tauri::{AppHandle, Emitter, Manager, State};
use tbv_core::model::BookPreview;

use crate::hardcover::lock;
use crate::AppLibrary;

const FIRST_LOOK: Duration = Duration::from_secs(30);
const LOOK_EVERY: Duration = Duration::from_secs(5 * 60);

pub fn start_looking(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(FIRST_LOOK);
        loop {
            let library = app.state::<AppLibrary>().0.clone();
            let mut found_any = false;
            // Files that couldn't be read are passed over this time, unchanged, and tried again next look.
            let mut skipped = 0;
            loop {
                let Ok(batch) = lock(&library).and_then(|l| l.lock_unchecked(skipped)) else { break };
                if batch.is_empty() {
                    break;
                }
                let mut found = Vec::new();
                for (id, path) in batch {
                    match tbv_core::drm::adobe_locked(Path::new(&path)) {
                        Some(locked) => found.push((id, locked)),
                        None => skipped += 1,
                    }
                }
                found_any |= found.iter().any(|(_, locked)| *locked);
                if lock(&library).and_then(|l| l.note_adobe_checks(&found)).is_err() {
                    break;
                }
                thread::sleep(Duration::from_millis(50));
            }
            if found_any {
                let _ = app.emit("locked-books-changed", ());
            }
            thread::sleep(LOOK_EVERY);
        }
    });
}

#[tauri::command]
pub async fn adobe_locked_books(state: State<'_, AppLibrary>) -> Result<Vec<BookPreview>, String> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || lock(&library)?.adobe_locked_books())
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}
