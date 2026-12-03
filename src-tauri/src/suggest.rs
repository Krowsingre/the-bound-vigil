//! Sorting suggestions without AI (tbv-core's suggest.rs): found in the
//! background a while after TBV starts, and answered in Attunement.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{AppHandle, Emitter, State};
use tbv_core::library::Library;
use tbv_core::suggest::Suggestion;

use crate::{with_reader, with_library, AppLibrary, CommandResult};

/// How many series' lists are looked up online each time.
const SERIES_EACH_TIME: usize = 15;

fn look(library: &Arc<Mutex<Library>>, app: &AppHandle) {
    let mut added = library.lock().ok().and_then(|l| l.find_suggestions().ok()).unwrap_or(0);
    let series = library.lock().ok().and_then(|l| l.series_missing_numbers(SERIES_EACH_TIME).ok()).unwrap_or_default();
    for (name, author) in series {
        // Looked up without holding the library, so reading and syncing carry on.
        let Ok(entries) = crate::search_series_online(library, &name, &author) else { continue };
        if let Ok(l) = library.lock() {
            added += l.suggest_from_series_list(&name, &entries).unwrap_or(0);
        }
        std::thread::sleep(Duration::from_secs(2));
    }
    if added > 0 {
        let _ = app.emit("suggestions-changed", ());
    }
}

/// A minute and a half after starting, then once a day while TBV is open.
pub fn start(library: Arc<Mutex<Library>>, app: AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(90));
        loop {
            look(&library, &app);
            std::thread::sleep(Duration::from_secs(24 * 3600));
        }
    });
}

#[tauri::command]
pub async fn suggestions(state: State<'_, AppLibrary>) -> CommandResult<Vec<Suggestion>> {
    with_reader(state, |library| library.suggestions()).await
}

#[tauri::command]
pub async fn suggestion_count(state: State<'_, AppLibrary>) -> CommandResult<i64> {
    with_reader(state, |library| library.suggestion_count()).await
}

#[tauri::command]
pub async fn answer_suggestions(state: State<'_, AppLibrary>, ids: Vec<String>, answer: String) -> CommandResult<()> {
    with_library(state, move |library| library.answer_suggestions(&ids, &answer)).await
}

/// Looks again now (the Look again button).
#[tauri::command]
pub async fn look_for_suggestions(state: State<'_, AppLibrary>, app: AppHandle) -> CommandResult<()> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || look(&library, &app)).await.map_err(|e| e.to_string())
}
