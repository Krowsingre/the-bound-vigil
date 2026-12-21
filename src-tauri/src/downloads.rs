//! Nexus's Downloads list, owned here (embre, 3 December: one record per
//! download, from start to finish). What the web view and TBV's own fetches
//! do (a download starting, ending, being added to the library) is written to
//! the library database as it happens, in order, on a thread of its own so a
//! busy library never holds up the window. TBV's page reads the list from
//! there and hears "downloads-changed" when it changes.

use std::sync::mpsc::{channel, Sender};
use std::sync::{Arc, Mutex, OnceLock};

use serde_json::{json, Map, Value};
use tauri::{Emitter, Manager};
use tbv_core::Library;

use crate::{AppLibrary, CommandResult};

/// What a transfer that stopped being reported says.
pub const INTERRUPTED: &str = "The transfer is no longer running.";

static WRITER: OnceLock<Mutex<Sender<Value>>> = OnceLock::new();

fn library(app: &tauri::AppHandle) -> Option<Arc<Mutex<Library>>> {
    app.try_state::<AppLibrary>().map(|state| state.0.clone())
}

fn changed(app: &tauri::AppHandle) {
    let _ = app.emit("downloads-changed", ());
}

/// Starts the writer, and ends whatever was still coming down when TBV last
/// ended (it closed, updated or crashed), so those say so in Downloads.
pub fn start(app: &tauri::AppHandle) {
    let (send, receive) = channel::<Value>();
    if WRITER.set(Mutex::new(send)).is_err() {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(library) = library(&app) {
            if let Ok(library) = library.lock() {
                if let Err(error) = library.end_interrupted_downloads() {
                    crate::errlog::write("downloads", &format!("couldn't check the downloads cut off last time: {error}"));
                }
            }
        }
        changed(&app);
        while let Ok(event) = receive.recv() {
            let Some(library) = library(&app) else { continue };
            let Ok(library) = library.lock() else { continue };
            match record(&library, &event) {
                Ok(true) => changed(&app),
                Ok(false) => {}
                Err(error) => crate::errlog::write("downloads", &format!("couldn't note a download: {error}")),
            }
        }
    });
}

/// Hands an event from a browser (the computer's web views, Apple's, or TBV's
/// own fetches) to the writer, if it's about a download.
pub fn note(event: &Value) {
    if !matches!(event.get("kind").and_then(Value::as_str), Some("downloadStart" | "directDownloadStart" | "download" | "downloadImport" | "downloadImportAgain" | "trackedStart" | "trackedEnd")) {
        return;
    }
    if let Some(writer) = WRITER.get() {
        if let Ok(writer) = writer.lock() {
            let _ = writer.send(event.clone());
        }
    }
}

/// A download from outside Nexus (a book from the cloud, a catalogue's book),
/// in the same Downloads list from start to end (download manager, step 5).
pub struct Other<'a> {
    /// Its row: a name of letters, digits, - and _ only.
    pub id: String,
    pub name: &'a str,
    /// Where from: "cloud" or "catalog".
    pub from: &'static str,
    /// Its Stop button's name (`stops`).
    pub stop: String,
    /// What Retry asks for again, for TBV's page.
    pub retry: Value,
}

/// A row id from anything: `prefix-` and a short fingerprint of `key`.
pub fn other_id(prefix: &str, key: &str) -> String {
    // FNV-1a: the same key is always the same row.
    let hash = key.bytes().fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
    format!("{prefix}-{hash:016x}")
}

/// Runs `work`, with its download shown in Downloads while it comes and once it's ended.
pub fn track<T>(other: Other<'_>, work: impl FnOnce() -> Result<T, String>, book: impl FnOnce(&T) -> Option<String>) -> Result<T, String> {
    note(&json!({ "kind": "trackedStart", "id": other.id, "name": other.name, "from": other.from, "stop": other.stop, "retry": other.retry }));
    let out = work();
    match &out {
        Ok(done) => note(&json!({ "kind": "trackedEnd", "id": other.id, "ok": true, "bookId": book(done) })),
        Err(error) => {
            let error = if crate::stops::was_stopped(error) { STOPPED_BY_YOU.to_string() } else { error.clone() };
            note(&json!({ "kind": "trackedEnd", "id": other.id, "ok": false, "error": error }));
        }
    }
    out
}

/// What a download someone stopped says (as TBV's page says it).
const STOPPED_BY_YOU: &str = "You stopped it.";

fn now_ms() -> i64 {
    std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn text(event: &Value, key: &str) -> Option<String> {
    event.get(key).and_then(Value::as_str).filter(|s| !s.is_empty()).map(str::to_string)
}

fn object(value: Value) -> Map<String, Value> {
    match value {
        Value::Object(map) => map,
        _ => Map::new(),
    }
}

/// One event, as a change to its download. False when it changes nothing
/// (a late or repeated report).
pub(crate) fn record(library: &Library, event: &Value) -> tbv_core::Result<bool> {
    let Some(id) = text(event, "id") else { return Ok(false) };
    let before = library.download(&id)?;
    let state_before = before.as_ref().and_then(|b| b.get("state")).and_then(Value::as_str).map(str::to_string);
    let change = match event.get("kind").and_then(Value::as_str) {
        Some("downloadStart") => json!({
            "name": text(event, "name").unwrap_or_else(|| "download".into()),
            "url": text(event, "url"),
            "tab": text(event, "tab"),
            "state": "coming",
            "at": now_ms(),
        }),
        Some("directDownloadStart") => json!({
            "name": text(event, "name").unwrap_or_else(|| "download".into()),
            "url": text(event, "url"),
            "sourceUrl": text(event, "sourceUrl"),
            // The tab it came from, so Retry is signed in as that page was.
            "tab": text(event, "tab"),
            "direct": true,
            "state": "coming",
            // Asked for again: what the last try said no longer applies.
            "error": null,
            "path": null,
            "bookId": null,
            "asking": false,
            // A new try may be cut off again, and fetched again once more then.
            "fellBack": null,
            "at": now_ms(),
        }),
        Some("download") => {
            // Only a download still coming (or one given up on too soon) can end.
            let error_before = before.as_ref().and_then(|b| b.get("error")).and_then(Value::as_str);
            if before.is_some() && state_before.as_deref() != Some("coming") && error_before != Some(INTERRUPTED) {
                return Ok(false);
            }
            let direct = before.as_ref().and_then(|b| b.get("direct")).and_then(Value::as_bool) == Some(true);
            let path = text(event, "path");
            let ok = event.get("ok").and_then(Value::as_bool) == Some(true) && path.is_some();
            json!({
                "name": text(event, "name"),
                "tab": text(event, "tab"),
                "path": path,
                "state": if ok { if direct { "importing" } else { "checking" } } else { "failed" },
                "asking": false,
                "error": text(event, "error"),
                "securityBlocked": event.get("securityBlocked").and_then(Value::as_bool).unwrap_or(false),
            })
        }
        Some("trackedStart") => json!({
            "name": text(event, "name").unwrap_or_else(|| "download".into()),
            "from": text(event, "from"),
            "stop": text(event, "stop"),
            "retry": event.get("retry").cloned().unwrap_or(Value::Null),
            "state": "coming",
            "at": now_ms(),
            "error": null,
            "asking": false,
        }),
        Some("trackedEnd") => {
            if state_before.as_deref() != Some("coming") {
                return Ok(false);
            }
            let ok = event.get("ok").and_then(Value::as_bool) == Some(true);
            json!({
                "state": if ok { "done" } else { "failed" },
                "bookId": text(event, "bookId"),
                "error": text(event, "error"),
            })
        }
        Some("downloadImport") => {
            if state_before.as_deref() != Some("importing") {
                return Ok(false);
            }
            let book = text(event, "bookId");
            let error = text(event, "error");
            let mut change = json!({
                "state": if book.is_some() { "added" } else { "importFailed" },
                "bookId": book,
                "asking": book.is_none(),
                "error": error,
                "inArchive": text(event, "inArchive"),
            });
            if book.is_some() && error.is_none() {
                change["path"] = Value::Null;
            }
            change
        }
        Some("downloadImportAgain") => {
            // "Add anyway" on the Imports page, for one Nexus left out.
            if !matches!(state_before.as_deref(), Some("importFailed" | "done")) {
                return Ok(false);
            }
            json!({ "state": "importing", "asking": false, "error": null, "inArchive": null })
        }
        _ => return Ok(false),
    };
    // Unknown fields (null) are left as they were, except where the change means to clear them.
    let mut change = object(change);
    let clears = ["error", "path", "bookId", "inArchive"];
    change.retain(|key, value| !value.is_null() || clears.contains(&key.as_str()));
    library.update_download(&id, &change)?;
    Ok(true)
}

/// Every download kept, newest first.
#[tauri::command]
pub async fn downloads_list(state: tauri::State<'_, AppLibrary>) -> CommandResult<Vec<Value>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || library.lock().map_err(|_| "library is unavailable".to_string())?.downloads().map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// TBV's page changing a download: what it was told to do with it (add it,
/// keep it), what kind of file it is, a retry, and so on.
#[tauri::command]
pub async fn download_update(app: tauri::AppHandle, state: tauri::State<'_, AppLibrary>, id: String, change: Map<String, Value>) -> CommandResult<Value> {
    let library = state.0.clone();
    let row = tauri::async_runtime::spawn_blocking(move || library.lock().map_err(|_| "library is unavailable".to_string())?.update_download(&id, &change).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    changed(&app);
    Ok(row)
}

/// Takes downloads off the list (Remove, Remove all).
#[tauri::command]
pub async fn downloads_remove(app: tauri::AppHandle, state: tauri::State<'_, AppLibrary>, ids: Vec<String>) -> CommandResult<()> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || library.lock().map_err(|_| "library is unavailable".to_string())?.remove_downloads(&ids).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    changed(&app);
    Ok(())
}

/// The list TBV's page kept itself before 0.217, moved in once.
#[tauri::command]
pub async fn downloads_adopt(app: tauri::AppHandle, state: tauri::State<'_, AppLibrary>, rows: Vec<Value>) -> CommandResult<usize> {
    let library = state.0.clone();
    let adopted = tauri::async_runtime::spawn_blocking(move || library.lock().map_err(|_| "library is unavailable".to_string())?.adopt_old_downloads(&rows).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    changed(&app);
    Ok(adopted)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn library() -> (tempfile::TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let library = Library::open(tbv_core::library::LibraryPaths::new(&dir.path().join("data"), &dir.path().join("cache"))).unwrap();
        (dir, library)
    }

    #[test]
    fn a_page_download_from_start_to_the_library() {
        let (_dir, library) = library();
        assert!(record(&library, &json!({ "kind": "downloadStart", "id": "w1", "tab": "t", "name": "a.epub", "url": "https://example.org/a.epub" })).unwrap());
        assert_eq!(library.download("w1").unwrap().unwrap()["state"], "coming");
        assert!(record(&library, &json!({ "kind": "download", "id": "w1", "tab": "t", "name": "a.epub", "path": "/d/w1/a.epub", "ok": true })).unwrap());
        let row = library.download("w1").unwrap().unwrap();
        assert_eq!(row["state"], "checking");
        assert_eq!(row["url"], "https://example.org/a.epub");
        // A second report of the same ending changes nothing.
        assert!(!record(&library, &json!({ "kind": "download", "id": "w1", "ok": false, "error": "late" })).unwrap());
        assert_eq!(library.download("w1").unwrap().unwrap()["state"], "checking");
    }

    #[test]
    fn tbvs_own_download_is_added_and_its_file_let_go() {
        let (_dir, library) = library();
        record(&library, &json!({ "kind": "directDownloadStart", "id": "d1", "name": "b.epub", "url": "https://example.org/b.epub", "sourceUrl": "https://example.org/" })).unwrap();
        record(&library, &json!({ "kind": "download", "id": "d1", "tab": "", "name": "b.epub", "path": "/d/d1/b.epub", "ok": true })).unwrap();
        assert_eq!(library.download("d1").unwrap().unwrap()["state"], "importing");
        record(&library, &json!({ "kind": "downloadImport", "id": "d1", "bookId": "book1" })).unwrap();
        let row = library.download("d1").unwrap().unwrap();
        assert_eq!(row["state"], "added");
        assert_eq!(row["bookId"], "book1");
        assert!(row.get("path").is_none());
        assert_eq!(row["sourceUrl"], "https://example.org/");
    }

    #[test]
    fn one_already_in_the_archive_says_so_until_added_anyway() {
        let (_dir, library) = library();
        record(&library, &json!({ "kind": "directDownloadStart", "id": "d3", "name": "f.epub", "url": "https://example.org/f.epub" })).unwrap();
        record(&library, &json!({ "kind": "download", "id": "d3", "tab": "", "name": "f.epub", "path": "/d/d3/f.epub", "ok": true })).unwrap();
        record(&library, &json!({ "kind": "downloadImport", "id": "d3", "error": "Already in your Archive as Fear.", "inArchive": "Fear" })).unwrap();
        let row = library.download("d3").unwrap().unwrap();
        assert_eq!((row["state"].as_str(), row["inArchive"].as_str(), row["asking"].as_bool()), (Some("importFailed"), Some("Fear"), Some(true)));
        // "Add anyway" on the Imports page: being added again, then added.
        assert!(record(&library, &json!({ "kind": "downloadImportAgain", "id": "d3" })).unwrap());
        let row = library.download("d3").unwrap().unwrap();
        assert_eq!(row["state"], "importing");
        assert!(row.get("inArchive").is_none() && row.get("error").is_none());
        record(&library, &json!({ "kind": "downloadImport", "id": "d3", "bookId": "book3" })).unwrap();
        assert_eq!(library.download("d3").unwrap().unwrap()["state"], "added");
        // Added already: asking again changes nothing.
        assert!(!record(&library, &json!({ "kind": "downloadImportAgain", "id": "d3" })).unwrap());
    }

    #[test]
    fn a_failed_download_keeps_its_reason() {
        let (_dir, library) = library();
        record(&library, &json!({ "kind": "downloadStart", "id": "w2", "tab": "t", "name": "c.epub", "url": "https://example.org/c.epub" })).unwrap();
        record(&library, &json!({ "kind": "download", "id": "w2", "tab": "t", "name": "c.epub", "path": "", "ok": false, "error": "The download timed out." })).unwrap();
        let row = library.download("w2").unwrap().unwrap();
        assert_eq!(row["state"], "failed");
        assert_eq!(row["error"], "The download timed out.");
    }

    #[test]
    fn a_cloud_book_shows_in_downloads_and_a_stopped_one_says_so() {
        let (_dir, library) = library();
        let id = other_id("cloud", "sha256:abc");
        assert_eq!(id, other_id("cloud", "sha256:abc"), "the same book is the same row");
        record(&library, &json!({ "kind": "trackedStart", "id": id, "name": "Ash", "from": "cloud", "stop": "book:sha256:abc", "retry": { "bookId": "sha256:abc" } })).unwrap();
        let row = library.download(&id).unwrap().unwrap();
        assert_eq!((row["state"].as_str(), row["from"].as_str(), row["retry"]["bookId"].as_str()), (Some("coming"), Some("cloud"), Some("sha256:abc")));
        record(&library, &json!({ "kind": "trackedEnd", "id": id, "ok": false, "error": STOPPED_BY_YOU })).unwrap();
        assert_eq!(library.download(&id).unwrap().unwrap()["error"], STOPPED_BY_YOU);
        // Asked for again, then come down.
        record(&library, &json!({ "kind": "trackedStart", "id": id, "name": "Ash", "from": "cloud" })).unwrap();
        assert!(library.download(&id).unwrap().unwrap().get("error").is_none());
        record(&library, &json!({ "kind": "trackedEnd", "id": id, "ok": true, "bookId": "sha256:abc" })).unwrap();
        assert_eq!(library.download(&id).unwrap().unwrap()["state"], "done");
    }
}
