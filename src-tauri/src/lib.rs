//! Tauri shell: wires the UI to `tbv-core`. Commands stay thin; all logic and
//! file work lives in the core, and blocking work runs off the UI thread.

mod abs_stream;
mod activity;
mod audio;
#[cfg(target_os = "ios")]
mod background_sync;
mod blocklists;
mod eject;
mod downloads;
mod errlog;
mod browser;
mod canva;
mod cloud;
#[cfg(target_os = "ios")]
mod cloud_events;
#[cfg(windows)]
mod cloud_uploads;
mod cloud_watch;
mod folder_access;
#[cfg(desktop)]
mod folder_watch;
mod hardcover;
mod home;
mod imports;
mod kobo;
mod locks;
mod license;
mod lining;
mod alike;
mod hidden;
mod look_up;
mod translate;
mod suggest;
#[cfg(desktop)]
mod menu_popup;
mod localsend;
mod moving;
mod copycheck;
mod print;
mod protection;
mod push;
mod remember;
mod read_pool;
mod servers;
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
mod shared;
mod splash;
#[cfg(desktop)]
mod window_place;
mod stops;
mod tray;
#[cfg(windows)]
mod windows_quit;
mod sync;
mod updates;
mod video_proxy;
mod widgets;
mod writing;

use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tauri::{Emitter, Manager, State};
use tbv_core::model::{
    Annotation, AnnotationInput, BookId, CollectionDetail, CollectionInput, CollectionPreview,
    CollectionRef, CollectionSummary, CollectionsOverview, HomeViewModel,
    LibraryPage, LibraryQuery, NoteItem, NoteKind, NotesPage, NotesQuery, Profile, ReadStatus,
    ReaderBook, ReaderLocator,
};
use tbv_core::data::LibraryInfo;
use tbv_core::ereaders::{self, email};
use tbv_core::sync::{SupabaseProject, SyncOverview};
use tbv_core::{Library, LibraryPaths, SUPPORTED_FORMATS};

/// One writer and independent readers of the same SQLite library.
pub(crate) struct AppLibrary(pub(crate) Arc<Mutex<Library>>, Arc<read_pool::ReadPool<Library>>);

type CommandResult<T> = Result<T, String>;

/// The command a library closure belongs to, for the error log: "book_details".
fn command_of<F>() -> String {
    let name = std::any::type_name::<F>();
    let name = name.split("::{{closure}}").next().unwrap_or(name);
    name.rsplit("::").next().unwrap_or(name).to_string()
}

/// Waits and work this long go in the error log (embre, 11 December: a
/// large library froze on Windows and test machines couldn't make it happen).
const LOG_WAIT: Duration = Duration::from_millis(500);
const LOG_WORK: Duration = Duration::from_millis(1500);

/// Notes a slow library use in the error log: how long it waited for its turn, and how long it ran.
fn note_slow(what: &str, command: &str, wait: Duration, work: Duration) {
    if wait >= LOG_WAIT || work >= LOG_WORK {
        errlog::write("slow", &format!("{what} {command}: waited {:.1} s, ran {:.1} s", wait.as_secs_f64(), work.as_secs_f64()));
    }
}

async fn with_library<T, F>(state: State<'_, AppLibrary>, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&mut Library) -> tbv_core::Result<T> + Send + 'static,
{
    let library = state.0.clone();
    let requested = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let mut guard = library
            .lock()
            .map_err(|_| "library is unavailable".to_string())?;
        let acquired = std::time::Instant::now();
        let result = work(&mut guard).map_err(|e| e.to_string());
        note_slow("library change", &command_of::<F>(), acquired - requested, acquired.elapsed());
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Read-only commands use the pooled connections. A command that actually
/// needs to write retries on the existing writer after releasing its reader.
async fn with_reader<T, F>(state: State<'_, AppLibrary>, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: Fn(&Library) -> tbv_core::Result<T> + Send + Sync + 'static,
{
    with_page_reader(state, false, work).await
}

async fn with_page_reader<T, F>(state: State<'_, AppLibrary>, foreground: bool, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: Fn(&Library) -> tbv_core::Result<T> + Send + Sync + 'static,
{
    with_lane_reader(state, if foreground { read_pool::Lane::Front } else { read_pool::Lane::Background }, work).await
}

/// A long look through the whole library (the series scans): it never takes
/// the reader ordinary background reads need.
async fn with_scan_reader<T, F>(state: State<'_, AppLibrary>, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: Fn(&Library) -> tbv_core::Result<T> + Send + Sync + 'static,
{
    with_lane_reader(state, read_pool::Lane::Scan, work).await
}

async fn with_lane_reader<T, F>(state: State<'_, AppLibrary>, lane: read_pool::Lane, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: Fn(&Library) -> tbv_core::Result<T> + Send + Sync + 'static,
{
    let foreground = lane == read_pool::Lane::Front;
    let readers = state.1.clone();
    let writer = state.0.clone();
    let requested = std::time::Instant::now();
    tauri::async_runtime::spawn_blocking(move || {
        let started = std::time::Instant::now();
        if let Some(lease) = readers.take_in(lane)? {
            let acquired = std::time::Instant::now();
            let result = lease.get().read_snapshot(&work);
            let finished = std::time::Instant::now();
            drop(lease);
            let what = match lane {
                read_pool::Lane::Front => "front read",
                read_pool::Lane::Background => "background read",
                read_pool::Lane::Scan => "library scan",
            };
            note_slow(what, &command_of::<F>(), acquired.duration_since(requested), finished.duration_since(acquired));
            if foreground && finished.duration_since(requested) >= Duration::from_millis(100) {
                eprintln!(
                    "TBV foreground read: dispatch={:?}, wait={:?}, query={:?}",
                    started.duration_since(requested), acquired.duration_since(started), finished.duration_since(acquired)
                );
            }
            match result {
                Err(ref e) if tbv_core::library::is_read_only(e) => {}
                other => return other.map_err(|e| e.to_string()),
            }
        }
        let waiting = std::time::Instant::now();
        let guard = writer.lock().map_err(|_| "library is unavailable".to_string())?;
        let acquired = std::time::Instant::now();
        let result = work(&guard).map_err(|e| e.to_string());
        note_slow("read on the main connection", &command_of::<F>(), acquired - waiting, acquired.elapsed());
        result
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn native_read_aloud(request: serde_json::Value) -> CommandResult<serde_json::Value> {
    #[cfg(target_os = "ios")]
    {
        return tauri::async_runtime::spawn_blocking(move || tauri_plugin_tbv_ios::read_aloud_native(request))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = request;
        Err("Native narration is available only on iPhone and iPad.".into())
    }
}

#[tauri::command]
async fn get_home(state: State<'_, AppLibrary>) -> CommandResult<HomeViewModel> {
    with_page_reader(state, true, |library| {
        let mut home = library.home()?;
        // With a sync going, so the circle doesn't turn green mid-sync.
        home.sync = sync::status(library, false);
        Ok(home)
    })
    .await
}

/// Which of these titles are already in the library, for Suggested reading.
#[tauri::command]
async fn owned_titles(state: State<'_, AppLibrary>, titles: Vec<String>) -> CommandResult<Vec<bool>> {
    with_reader(state, move |library| library.owned_titles(&titles)).await
}

/// Which of these titles Sanctum's Suggested reading leaves out: owned, or of a series you have.
#[tauri::command]
async fn owned_or_owned_series(state: State<'_, AppLibrary>, titles: Vec<String>) -> CommandResult<Vec<bool>> {
    with_reader(state, move |library| library.owned_or_owned_series(&titles)).await
}

#[tauri::command]
async fn reading_goal(state: State<'_, AppLibrary>) -> CommandResult<Option<tbv_core::goal::ReadingGoal>> {
    with_reader(state, |library| library.reading_goal()).await
}

#[tauri::command]
async fn set_reading_goal(state: State<'_, AppLibrary>, books: u32, period: String) -> CommandResult<Option<tbv_core::goal::ReadingGoal>> {
    with_library(state, move |library| library.set_reading_goal(books, &period)).await
}

/// The kept lists (watch list, New in your series and the rest; see tbv-core kept.rs), by name.
#[tauri::command]
async fn kept_lists(state: State<'_, AppLibrary>) -> CommandResult<Vec<(String, String)>> {
    with_reader(state, |library| library.kept_lists()).await
}

#[tauri::command]
async fn set_kept_list(state: State<'_, AppLibrary>, name: String, items: String, can_wait: Option<bool>) -> CommandResult<()> {
    with_library(state, move |library| library.set_kept_list_waiting(&name, &items, can_wait.unwrap_or(false))).await
}

/// For the heat note written while a book is open (heat, 23 December):
/// syncs run since TBV started and how warm the phone is (0 normal to 3
/// critical, as iOS says; always 0 elsewhere).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct HeatCounters {
    sync: sync::SyncCounts,
    thermal: u8,
    /// Battery left, 0 to 100, or -1 unknown.
    battery: i32,
    /// 0 unknown, 1 on battery, 2 charging, 3 full and plugged in.
    power: i32,
    low_power: bool,
    /// Screen brightness 0 to 100, or -1 unknown.
    brightness: i32,
    /// Processor time TBV itself has used since it started (not the page's own process).
    cpu_ms: u64,
}

/// Processor time this process has used, in milliseconds.
fn cpu_ms() -> u64 {
    #[cfg(target_os = "ios")]
    {
        // Safety: getrusage fills the struct it's given.
        let mut usage: libc::rusage = unsafe { std::mem::zeroed() };
        if unsafe { libc::getrusage(libc::RUSAGE_SELF, &mut usage) } == 0 {
            let ms = |t: libc::timeval| t.tv_sec as u64 * 1000 + t.tv_usec as u64 / 1000;
            return ms(usage.ru_utime) + ms(usage.ru_stime);
        }
    }
    0
}

#[tauri::command]
fn heat_counters() -> HeatCounters {
    #[cfg(target_os = "ios")]
    let (thermal, (battery, power, low_power, brightness)) = (tauri_plugin_tbv_ios::thermal_state(), tauri_plugin_tbv_ios::phone_state());
    #[cfg(not(target_os = "ios"))]
    let (thermal, (battery, power, low_power, brightness)) = (0, (-1, 0, false, -1));
    HeatCounters { sync: sync::sync_counts(), thermal, battery, power, low_power, brightness, cpu_ms: cpu_ms() }
}

#[tauri::command]
async fn sanctum_links(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::sanctum_links::SanctumLink>> {
    with_reader(state, |library| library.sanctum_links()).await
}

#[tauri::command]
async fn add_sanctum_link(state: State<'_, AppLibrary>, title: String, target: String, icon: String, picture: Option<String>) -> CommandResult<tbv_core::sanctum_links::SanctumLink> {
    with_library(state, move |library| library.add_sanctum_link(&title, &target, &icon, picture.as_deref().unwrap_or(""))).await
}

#[tauri::command]
async fn update_sanctum_link(state: State<'_, AppLibrary>, id: String, title: String, target: String, icon: String, picture: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.update_sanctum_link(&id, &title, &target, &icon, picture.as_deref().unwrap_or(""))).await
}

/// Puts a copy of a picture on the computer on a Sanctum link.
#[tauri::command]
async fn set_sanctum_link_picture_file(state: State<'_, AppLibrary>, id: String, path: String) -> CommandResult<()> {
    with_library(state, move |library| library.set_sanctum_link_picture_file(&id, &PathBuf::from(path))).await
}

#[tauri::command]
async fn remove_sanctum_link(state: State<'_, AppLibrary>, id: String) -> CommandResult<()> {
    with_library(state, move |library| library.remove_sanctum_link(&id)).await
}

#[tauri::command]
async fn move_sanctum_link(state: State<'_, AppLibrary>, id: String, to: usize) -> CommandResult<()> {
    with_library(state, move |library| library.move_sanctum_link(&id, to)).await
}

/// Queues book files (and folders and archives of them) on the Imports page,
/// optionally all in one series and/or one collection. Returns how many books were found.
#[tauri::command]
async fn queue_imports(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    paths: Vec<String>,
    series: Option<String>,
    collection: Option<String>,
    own: Option<bool>,
) -> CommandResult<usize> {
    let paths: Vec<PathBuf> = paths.into_iter().map(PathBuf::from).collect();
    let (library, imports) = (state.0.clone(), imports.inner().clone());
    // A book made in Scribe and added on purpose (its PDF).
    if own == Some(true) {
        return Ok(imports.add_own_export(&app, &library, paths, None));
    }
    // Looking through a big folder can take a while; not on the UI thread.
    tauri::async_runtime::spawn_blocking(move || {
        // On iPhone, a folder in iCloud Drive holds only stand-ins for files
        // iCloud hasn't brought down; they come down before the books are found.
        for path in paths.iter().filter(|p| p.is_dir()) {
            tbv_core::sync::files::bring_down_folder(path);
        }
        // Archives among them are opened, and their books brought in.
        imports.add_chosen(&app, &library, paths, series, collection)
    })
    .await
    .map_err(|e| e.to_string())
}

/// "Add anyway" for a book skipped: deleted before, by a blocked author, or
/// looking like a book already in the Archive.
#[tauri::command(async)]
fn import_again(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    id: u64,
) -> bool {
    imports.import_again(&app, &state.0, id)
}

// Off the window's thread, so a busy queue never freezes the app.
#[tauri::command(async)]
fn import_queue(imports: State<'_, Arc<imports::Imports>>) -> imports::ImportsView {
    imports.view()
}

#[tauri::command(async)]
fn take_pdf_covers(imports: State<'_, Arc<imports::Imports>>) -> Vec<String> {
    imports.take_pdf_covers()
}

#[tauri::command(async)]
fn cancel_imports(app: tauri::AppHandle, imports: State<'_, Arc<imports::Imports>>) {
    imports.cancel(&app);
}

#[tauri::command(async)]
fn clear_finished_imports(app: tauri::AppHandle, imports: State<'_, Arc<imports::Imports>>) {
    imports.clear_finished(&app);
}

#[tauri::command]
async fn set_book_status(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    book_id: String,
    status: ReadStatus,
) -> CommandResult<()> {
    with_library(state, move |library| library.set_status(&book_id, status)).await?;
    let _ = app.emit("library-changed", ());
    Ok(())
}

#[tauri::command]
async fn get_library(
    state: State<'_, AppLibrary>,
    query: LibraryQuery,
    foreground: Option<bool>,
) -> CommandResult<LibraryPage> {
    with_page_reader(state, foreground.unwrap_or(false), move |library| library.library_page(&query)).await
}

#[tauri::command]
async fn get_collections(state: State<'_, AppLibrary>) -> CommandResult<Vec<CollectionPreview>> {
    with_reader(state, |library| library.collections(u32::MAX)).await
}

#[tauri::command]
async fn archive_series_pins(state: State<'_, AppLibrary>) -> CommandResult<Vec<String>> {
    with_reader(state, |library| library.archive_series_pins()).await
}

#[tauri::command]
async fn set_archive_series_pin(state: State<'_, AppLibrary>, name: String, pinned: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_archive_series_pin(&name, pinned)).await
}

#[tauri::command]
async fn resonance_series_pins(state: State<'_, AppLibrary>) -> CommandResult<Vec<String>> {
    with_reader(state, |library| library.resonance_series_pins()).await
}

#[tauri::command]
async fn set_resonance_series_pin(state: State<'_, AppLibrary>, name: String, pinned: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_resonance_series_pin(&name, pinned)).await
}

#[tauri::command]
async fn set_audio_type(state: State<'_, AppLibrary>, book_id: String, kind: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.set_audio_type(&book_id, kind.as_deref())).await
}

#[tauri::command]
async fn set_pinned(state: State<'_, AppLibrary>, book_id: String, pinned: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_pinned(&book_id, pinned)).await
}

#[tauri::command]
async fn set_favorite(
    state: State<'_, AppLibrary>,
    book_id: String,
    favorite: bool,
) -> CommandResult<()> {
    with_library(state, move |library| {
        library.set_favorite(&book_id, favorite)
    })
    .await
}

#[tauri::command]
async fn set_rating(
    app: tauri::AppHandle,
    sends: State<'_, Arc<hardcover::Sends>>,
    state: State<'_, AppLibrary>,
    book_id: String,
    rating: Option<f64>,
) -> CommandResult<()> {
    let library = state.0.clone();
    let id = book_id.clone();
    with_library(state, move |library| library.set_rating(&id, rating)).await?;
    let _ = app.emit("library-changed", ());
    hardcover::send_in_background(library, app, sends.inner().clone(), book_id);
    Ok(())
}

#[tauri::command]
async fn export_goodreads(state: State<'_, AppLibrary>, path: String) -> CommandResult<u32> {
    with_library(state, move |library| library.export_goodreads(std::path::Path::new(&path))).await
}

#[tauri::command]
async fn hardcover_status(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::hardcover::HardcoverStatus> {
    with_library(state, |library| library.hardcover_status()).await
}

#[tauri::command]
async fn hardcover_set_sending(
    state: State<'_, AppLibrary>,
    on: bool,
) -> CommandResult<tbv_core::hardcover::HardcoverStatus> {
    with_library(state, move |library| {
        library.set_hardcover_sending(on)?;
        library.hardcover_status()
    })
    .await
}

/// These wait on the browser or on Hardcover, so they run off the library's lock.
async fn blocking<T: Send + 'static>(
    state: State<'_, AppLibrary>,
    work: impl FnOnce(&Mutex<Library>) -> tbv_core::Result<T> + Send + 'static,
) -> CommandResult<T> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || work(&library).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

#[tauri::command]
async fn hardcover_sign_in(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::hardcover::HardcoverStatus> {
    blocking(state, hardcover::sign_in).await
}

/// Signs in to Dropbox, Google Drive or OneDrive, and gives the place to
/// choose for sync (or for moving the library).
#[tauri::command]
async fn cloud_sign_in(service: tbv_core::sync::cloud::Service) -> CommandResult<tbv_core::sync::Provider> {
    tauri::async_runtime::spawn_blocking(move || cloud::sign_in(service).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Whether TBV is being tried, bought, or its trial is over.
#[tauri::command]
async fn license_status(app: tauri::AppHandle, state: State<'_, AppLibrary>) -> CommandResult<tbv_core::license::LicenseView> {
    blocking(state, move |library| license::status(&app, library)).await
}

/// Opens the store's sheet for buying the unlock.
#[tauri::command]
async fn license_buy(app: tauri::AppHandle, state: State<'_, AppLibrary>, plan: Option<license::Plan>) -> CommandResult<tbv_core::license::LicenseView> {
    blocking(state, move |library| license::buy(&app, library, plan.unwrap_or(license::Plan::Lifetime))).await
}

/// Looks for a purchase made before.
#[tauri::command]
async fn license_restore(app: tauri::AppHandle, state: State<'_, AppLibrary>) -> CommandResult<tbv_core::license::LicenseView> {
    blocking(state, move |library| license::restore(&app, library)).await
}

/// Unlocks with the owner's code; nothing back when the code is wrong.
#[tauri::command]
async fn license_unlock(app: tauri::AppHandle, state: State<'_, AppLibrary>, code: String) -> CommandResult<Option<tbv_core::license::LicenseView>> {
    blocking(state, move |library| license::unlock(&app, library, &code)).await
}

/// Opens the Android test version with this phone's key; nothing back when it's another phone's.
#[tauri::command]
async fn license_activate(app: tauri::AppHandle, state: State<'_, AppLibrary>, key: String) -> CommandResult<Option<tbv_core::license::LicenseView>> {
    blocking(state, move |library| license::activate(&app, library, &key)).await
}

/// Which of Dropbox, Google Drive and OneDrive this copy of TBV can sign in to.
#[tauri::command]
fn cloud_services() -> Vec<tbv_core::sync::cloud::Service> {
    use tbv_core::sync::cloud::{available, Service};
    [Service::Dropbox, Service::GoogleDrive, Service::OneDrive].into_iter().filter(|s| available(*s)).collect()
}

#[tauri::command]
async fn canva_status(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::canva::CanvaStatus> {
    with_library(state, |library| library.canva_status()).await
}

#[tauri::command]
async fn canva_sign_in(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::canva::CanvaStatus> {
    blocking(state, canva::sign_in).await
}

#[tauri::command]
async fn canva_sign_out(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::canva::CanvaStatus> {
    blocking(state, canva::sign_out).await
}

/// A new, empty Canva design of exactly this size, in pixels.
#[tauri::command]
async fn canva_new_design(state: State<'_, AppLibrary>, title: String, width: u32, height: u32) -> CommandResult<tbv_core::canva::Design> {
    blocking(state, move |library| canva::new_design(library, &title, width, height)).await
}

/// A design made before, with a fresh link to edit it; nothing when it's been deleted in Canva.
#[tauri::command]
async fn canva_design(state: State<'_, AppLibrary>, id: String) -> CommandResult<Option<tbv_core::canva::Design>> {
    blocking(state, move |library| canva::design(library, &id)).await
}

/// Sends a file to Canva as a new design. The file comes as raw bytes; its title and type in the headers.
#[tauri::command]
async fn canva_import(state: State<'_, AppLibrary>, request: tauri::ipc::Request<'_>) -> CommandResult<tbv_core::canva::Design> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file's bytes".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(tbv_core::oauth::percent_decode);
    let title = header("title").unwrap_or_default();
    let mime = header("mime").unwrap_or_else(|| "application/pdf".into());
    let bytes = bytes.clone();
    blocking(state, move |library| canva::import(library, &title, &mime, bytes)).await
}

/// Sends a PDF TBV just saved (the book's printed pages) to Canva, read from where it was saved.
#[tauri::command]
async fn canva_import_file(state: State<'_, AppLibrary>, path: String, title: String) -> CommandResult<tbv_core::canva::Design> {
    let file = std::path::PathBuf::from(&path);
    if !file.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) {
        return Err("Only a PDF can be sent to Canva from here.".into());
    }
    blocking(state, move |library| {
        let bytes = std::fs::read(&file)?;
        canva::import(library, &title, "application/pdf", bytes)
    })
    .await
}

/// Brings a design back: a picture of its first page, or every page as a PDF.
#[tauri::command]
async fn canva_export(state: State<'_, AppLibrary>, id: String, format: tbv_core::canva::Format) -> CommandResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(blocking(state, move |library| canva::export(library, &id, format)).await?))
}

#[tauri::command]
fn canva_open(url: String) -> CommandResult<()> {
    canva::open(&url).map_err(|e| e.to_string())
}

#[tauri::command]
async fn hardcover_sign_out(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::hardcover::HardcoverStatus> {
    blocking(state, hardcover::sign_out).await
}

#[tauri::command]
async fn hardcover_send_all(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::hardcover::SendAllReport> {
    blocking(state, hardcover::send_all).await
}

/// The plain text of an old Word document, for the reader.
#[tauri::command]
async fn book_text(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<String> {
    with_library(state, move |library| library.book_text(&book_id)).await
}

/// A cover the reader drew (a PDF's first page). The picture arrives as raw
/// bytes, with the book named in a header.
#[tauri::command]
async fn fill_cover(state: State<'_, AppLibrary>, request: tauri::ipc::Request<'_>) -> CommandResult<bool> {
    let tauri::ipc::InvokeBody::Raw(picture) = request.body() else {
        return Err("expected a picture".into());
    };
    let book_id = request
        .headers()
        .get("book-id")
        .and_then(|v| v.to_str().ok())
        .ok_or("which book?")?
        .to_string();
    let picture = picture.clone();
    with_library(state, move |library| library.fill_cover(&book_id, &picture)).await
}

#[tauri::command]
async fn audiobook(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<tbv_core::audio::Audiobook> {
    with_library(state, move |library| library.audiobook(&book_id)).await
}

#[tauri::command]
async fn read_along_timing(state: State<'_, AppLibrary>, ebook_id: String, audiobook_id: String) -> CommandResult<Option<String>> {
    with_reader(state, move |library| library.read_along_timing(&ebook_id, &audiobook_id)).await
}

#[tauri::command]
async fn read_along_pieces(state: State<'_, AppLibrary>, ebook_id: String, audiobook_id: String) -> CommandResult<Vec<(i64, String)>> {
    with_reader(state, move |library| library.read_along_pieces(&ebook_id, &audiobook_id)).await
}

#[tauri::command]
async fn save_read_along_piece(state: State<'_, AppLibrary>, ebook_id: String, audiobook_id: String, piece: i64, anchors: String) -> CommandResult<()> {
    with_library(state, move |library| library.save_read_along_piece(&ebook_id, &audiobook_id, piece, &anchors)).await
}

#[tauri::command]
async fn clear_read_along_pieces(state: State<'_, AppLibrary>, ebook_id: String, audiobook_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.clear_read_along_pieces(&ebook_id, &audiobook_id)).await
}

#[tauri::command]
async fn read_along_pairs(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::audio::ReadAlongPair>> {
    with_reader(state, move |library| library.read_along_pairs()).await
}

#[tauri::command]
async fn set_read_along_queued(state: State<'_, AppLibrary>, ebook_id: String, audiobook_id: String, queued: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_read_along_queued(&ebook_id, &audiobook_id, queued)).await?;
    lining::queue_changed();
    Ok(())
}

/// The read-along queue in the person's order, as [ebook, audiobook] pairs.
#[tauri::command]
async fn order_read_along_queue(state: State<'_, AppLibrary>, order: Vec<(String, String)>) -> CommandResult<()> {
    with_library(state, move |library| library.order_read_along_queue(&order)).await?;
    lining::queue_changed();
    Ok(())
}

#[tauri::command]
async fn save_read_along_timing(state: State<'_, AppLibrary>, ebook_id: String, audiobook_id: String, timing: String) -> CommandResult<()> {
    with_library(state, move |library| library.save_read_along_timing(&ebook_id, &audiobook_id, &timing)).await
}

/// Gets an audiobook that isn't on this computer ready to play straight
/// from the cloud, without downloading it.
#[tauri::command]
async fn prepare_stream(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || audio::prepare(&library, &book_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_listening(state: State<'_, AppLibrary>, book_id: String, position_ms: u64, chapter: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.save_listening(&book_id, position_ms, chapter)).await
}

#[tauri::command]
async fn add_time(state: State<'_, AppLibrary>, day: String, kind: String, seconds: u32) -> CommandResult<()> {
    with_library(state, move |library| library.add_time(&day, &kind, seconds)).await
}

#[tauri::command]
async fn time_spent(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::time_log::TimeSpent>> {
    with_reader(state, |library| library.time_spent()).await
}

#[tauri::command]
async fn link_ebook(state: State<'_, AppLibrary>, audiobook_id: String, ebook_id: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.link_ebook(&audiobook_id, ebook_id.as_deref())).await
}

#[tauri::command]
async fn audiobook_for_ebook(state: State<'_, AppLibrary>, ebook_id: String) -> CommandResult<Option<String>> {
    with_reader(state, move |library| library.audiobook_for_ebook(&ebook_id)).await
}

/// A cover found online, in place of the book's own (kept, for a reset).
#[tauri::command]
async fn fetch_cover(state: State<'_, AppLibrary>, book_id: String, url: String) -> CommandResult<bool> {
    let picture = tauri::async_runtime::spawn_blocking(move || tbv_core::details::download_cover(&url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    with_library(state, move |library| library.replace_cover(&book_id, &picture)).await
}

/// A picture a web page shows, for Nexus's Extract metadata and Set as book
/// cover (embre, 26 December): fetched here, since TBV's own window only shows
/// pictures from the services it knows, and checked to be a picture. The
/// person's choice is then kept with add_book_cover_picture.
#[tauri::command]
async fn page_picture(url: String, page: String) -> CommandResult<tauri::ipc::Response> {
    let picture = tauri::async_runtime::spawn_blocking(move || tbv_core::details::download_page_cover(&url, &page))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(picture))
}

/// A book's covers in their groups, and the books inside it if it's an omnibus.
#[tauri::command]
async fn book_covers(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<tbv_core::covers::BookCovers> {
    with_reader(state, move |library| library.book_covers(&book_id)).await
}

/// Offers cover artwork without changing the current cover or other details.
#[tauri::command]
async fn add_online_book_cover(state: State<'_, AppLibrary>, book_id: String, part: String, label: String, url: String) -> CommandResult<String> {
    let picture = tauri::async_runtime::spawn_blocking(move || tbv_core::details::download_cover(&url))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    with_library(state, move |library| library.add_book_cover(&book_id, &part, &label, &picture, false)).await
}

/// A picture from this device as one more cover (shown straight away).
#[tauri::command]
async fn add_book_cover_file(state: State<'_, AppLibrary>, book_id: String, part: String, path: String) -> CommandResult<String> {
    with_library(state, move |library| library.add_book_cover_file(&book_id, &part, std::path::Path::new(&path))).await
}

/// A picture sent as bytes (a page of the book, say) as one more cover.
#[tauri::command]
async fn add_book_cover_picture(state: State<'_, AppLibrary>, request: tauri::ipc::Request<'_>) -> CommandResult<String> {
    let tauri::ipc::InvokeBody::Raw(picture) = request.body() else {
        return Err("expected a picture".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(|v| v.to_string());
    let book_id = header("book-id").ok_or("which book?")?;
    let part = header("part").unwrap_or_default();
    let label = header("label").map(|l| percent_decode(&l)).unwrap_or_default();
    let picture = picture.clone();
    with_library(state, move |library| library.add_book_cover(&book_id, &part, &label, &picture, true)).await
}

/// A header's text, sent percent-encoded (headers are plain ASCII).
fn percent_decode(text: &str) -> String {
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        let hex = |b: u8| (b as char).to_digit(16);
        match (bytes[i], bytes.get(i + 1).and_then(|b| hex(*b)), bytes.get(i + 2).and_then(|b| hex(*b))) {
            (b'%', Some(high), Some(low)) => {
                out.push((high * 16 + low) as u8);
                i += 3;
            }
            (b, _, _) => {
                out.push(b);
                i += 1;
            }
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[tauri::command]
async fn choose_book_cover(state: State<'_, AppLibrary>, book_id: String, cover_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.choose_book_cover(&book_id, &cover_id)).await
}

#[tauri::command]
async fn rename_book_cover(state: State<'_, AppLibrary>, cover_id: String, label: String) -> CommandResult<()> {
    with_library(state, move |library| library.rename_book_cover(&cover_id, &label)).await
}

/// Duplicates: one copy's cover kept as another copy's alternate cover, not shown.
#[tauri::command]
async fn keep_cover_from(state: State<'_, AppLibrary>, to_id: String, from_id: String, label: String, part: Option<String>) -> CommandResult<String> {
    with_library(state, move |library| library.copy_cover_from(&to_id, part.as_deref().unwrap_or(""), &from_id, &label)).await
}

#[tauri::command]
async fn remove_book_cover(state: State<'_, AppLibrary>, book_id: String, cover_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.remove_book_cover(&book_id, &cover_id)).await
}

#[tauri::command]
async fn set_omnibus_part_done(state: State<'_, AppLibrary>, book_id: String, part: String, done: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_omnibus_part_done(&book_id, &part, done)).await
}

#[tauri::command]
async fn set_omnibus_part_rating(state: State<'_, AppLibrary>, book_id: String, part: String, rating: Option<f64>) -> CommandResult<()> {
    with_library(state, move |library| library.set_omnibus_part_rating(&book_id, &part, rating)).await
}

#[tauri::command]
async fn set_omnibus_part_start(state: State<'_, AppLibrary>, book_id: String, part: String, start: Option<f64>, label: String) -> CommandResult<()> {
    with_library(state, move |library| library.set_omnibus_part_start(&book_id, &part, start, &label)).await
}

/// The reader opened an omnibus: its chapters, for finding where each book inside starts.
#[tauri::command]
async fn omnibus_contents(state: State<'_, AppLibrary>, book_id: String, contents: Vec<tbv_core::covers::ContentsEntry>) -> CommandResult<Vec<tbv_core::covers::OmnibusPart>> {
    with_library(state, move |library| library.omnibus_contents(&book_id, contents)).await
}

/// The reader reached a place in an omnibus: the books before it are ticked off.
#[tauri::command]
async fn omnibus_reached(state: State<'_, AppLibrary>, book_id: String, fraction: f64) -> CommandResult<bool> {
    with_library(state, move |library| library.omnibus_reached(&book_id, fraction)).await
}

/// Copies covers in for the books inside an omnibus: from the person's own
/// copies, else from the series list found online. Gives how many.
#[tauri::command]
async fn fill_omnibus_covers(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<usize> {
    let id = book_id.clone();
    let (own, online) = with_library(state.clone(), move |library| {
        let own = library.copy_own_omnibus_covers(&id)?;
        let online: Vec<(String, String, String)> = library
            .omnibus_covers_to_copy(&id)?
            .into_iter()
            .filter_map(|c| match c.source {
                tbv_core::covers::CoverSource::Online(url) => Some((c.part, c.label, url)),
                tbv_core::covers::CoverSource::File(_) => None,
            })
            .collect();
        Ok((own, online))
    })
    .await?;
    let pictures = tauri::async_runtime::spawn_blocking(move || {
        online.into_iter().filter_map(|(part, label, url)| tbv_core::details::download_cover(&url).ok().map(|bytes| (part, label, bytes))).collect::<Vec<_>>()
    })
    .await
    .map_err(|e| e.to_string())?;
    let fetched = pictures.len();
    with_library(state, move |library| {
        for (part, label, bytes) in pictures {
            // One that isn't a picture is skipped; the rest still come in.
            let _ = library.add_book_cover(&book_id, &part, &label, &bytes, false);
        }
        Ok(())
    })
    .await?;
    Ok(own + fetched)
}

#[tauri::command]
async fn import_goodreads(
    state: State<'_, AppLibrary>,
    path: String,
) -> CommandResult<tbv_core::goodreads::GoodreadsImport> {
    with_library(state, move |library| library.import_goodreads(std::path::Path::new(&path))).await
}

#[tauri::command]
async fn import_kindle(state: State<'_, AppLibrary>, path: String) -> CommandResult<tbv_core::kindle::KindleImport> {
    with_library(state, move |library| library.import_kindle(std::path::Path::new(&path))).await
}

#[tauri::command]
async fn kindle_review(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::kindle::KindleReview> {
    with_library(state, move |library| library.kindle_review()).await
}

#[tauri::command]
async fn apply_kindle(
    state: State<'_, AppLibrary>,
    confirmed: Vec<String>,
    mark_read: bool,
) -> CommandResult<tbv_core::kindle::KindleApplied> {
    with_library(state, move |library| library.apply_kindle(&confirmed, mark_read)).await
}

#[tauri::command]
async fn kindle_summary(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::kindle::KindleSummary> {
    with_reader(state, move |library| library.kindle_summary()).await
}

#[tauri::command]
async fn match_kindle_manually(state: State<'_, AppLibrary>, asin: String, book_ids: Vec<String>, mark_read: bool) -> CommandResult<tbv_core::kindle::KindleApplied> {
    with_library(state, move |library| library.match_kindle_manually(&asin, &book_ids, mark_read)).await
}

#[tauri::command]
async fn kindle_missing(state: State<'_, AppLibrary>, removed: bool) -> CommandResult<Vec<tbv_core::kindle::KindlePurchase>> {
    with_library(state, move |library| library.kindle_missing(removed)).await
}

#[tauri::command]
async fn set_kindle_removed(state: State<'_, AppLibrary>, asins: Vec<String>, removed: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_kindle_removed(&asins, removed)).await
}

#[tauri::command]
async fn set_want_to_read(
    state: State<'_, AppLibrary>,
    book_id: String,
    want: bool,
    replace: Option<String>,
) -> CommandResult<()> {
    with_library(state, move |library| {
        if replace.is_some() {
            library.update_up_next(&book_id, want, replace.as_deref())
        } else {
            library.set_want_to_read(&book_id, want)
        }
    })
    .await
}

#[tauri::command]
async fn set_phone_wanted(state: State<'_, AppLibrary>, book_ids: Vec<String>, wanted: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_phone_wanted(&book_ids, wanted)).await
}

#[tauri::command]
async fn get_profile(state: State<'_, AppLibrary>) -> CommandResult<Profile> {
    with_library(state, |library| library.profile()).await
}

#[tauri::command]
async fn set_avatar(state: State<'_, AppLibrary>, path: String) -> CommandResult<Profile> {
    with_library(state, move |library| {
        library.set_avatar(&PathBuf::from(path))
    })
    .await
}

#[tauri::command]
async fn clear_avatar(state: State<'_, AppLibrary>) -> CommandResult<Profile> {
    with_library(state, |library| library.clear_avatar()).await
}

/// The account's name, the same on every device.
#[tauri::command]
async fn set_account_name(state: State<'_, AppLibrary>, name: String) -> CommandResult<Profile> {
    with_library(state, move |library| library.set_account_name(&name)).await
}

/// Oathkin: the friends saved by their friend codes.
#[tauri::command]
async fn friends(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::model::Friend>> {
    with_library(state, |library| library.oathkin()).await
}

#[tauri::command]
async fn save_friend(state: State<'_, AppLibrary>, code: String, name: String) -> CommandResult<Vec<tbv_core::model::Friend>> {
    with_library(state, move |library| library.save_friend(&code, &name)).await
}

#[tauri::command]
async fn remove_friend(state: State<'_, AppLibrary>, code: String) -> CommandResult<Vec<tbv_core::model::Friend>> {
    with_library(state, move |library| library.remove_friend(&code)).await
}

/// What this device is called, in Grimoire's list and in sync's notes.
/// Grimoire starts again under the new name, so other devices see it.
#[tauri::command]
async fn set_device_name(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    localsend: State<'_, Arc<localsend::LocalSend>>,
    name: String,
) -> CommandResult<Profile> {
    let (library, imports, localsend) = (state.0.clone(), imports.inner().clone(), localsend.inner().clone());
    let profile = with_library(state, move |l| l.set_device_name(&name)).await?;
    let inbox = localsend_inbox(&app)?;
    tauri::async_runtime::spawn_blocking(move || localsend.restart(&app, &library, &imports, inbox)).await.map_err(|e| e.to_string())?;
    Ok(profile)
}

#[tauri::command]
fn supported_formats() -> Vec<&'static str> {
    SUPPORTED_FORMATS.to_vec()
}

#[cfg(windows)]
#[tauri::command]
async fn quit_app(app: tauri::AppHandle) -> CommandResult<()> {
    errlog::write("close", "the page finished saving and asked to quit");
    windows_quit::finish(app);
    Ok(())
}

#[cfg(not(windows))]
/// Ends the whole app, not just the window. The close button uses this so
/// nothing is left running in the background after the window goes away.
/// A last sync gets a moment to finish first, if the user wants one.
#[tauri::command]
async fn quit_app(
    app: tauri::AppHandle,
    worker: State<'_, Arc<sync::SyncWorker>>,
    sends: State<'_, Arc<hardcover::Sends>>,
) -> CommandResult<()> {
    // The window goes at once; what's left finishes out of sight.
    for window in app.webview_windows().values() {
        let _ = window.hide();
    }
    let worker = worker.inner().clone();
    let sends = sends.inner().clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        let ratings = std::thread::spawn(move || sends.finish(Duration::from_secs(5)));
        worker.finish(Duration::from_secs(8));
        let _ = ratings.join();
    })
    .await;
    app.exit(0);
    Ok(())
}

#[tauri::command]
async fn open_book(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<ReaderBook> {
    with_library(state, move |library| library.open_book(&book_id)).await
}

/// A book as the reader shows it, before its file has opened: nothing is
/// recorded (or synced) until it has.
#[tauri::command]
async fn reader_book(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<ReaderBook> {
    with_library(state, move |library| library.reader_book(&book_id)).await
}

/// The book's bytes, sent as raw binary rather than JSON so large books load quickly.
#[tauri::command]
async fn read_book_file(
    state: State<'_, AppLibrary>,
    book_id: String,
    offline_only: Option<bool>,
) -> CommandResult<tauri::ipc::Response> {
    Ok(tauri::ipc::Response::new(book_bytes(state, book_id, offline_only.unwrap_or(false)).await?))
}

/// A book's bytes, fetched from the cloud first if it's only there.
async fn book_bytes(state: State<'_, AppLibrary>, book_id: String, offline_only: bool) -> CommandResult<Vec<u8>> {
    let library = state.0.clone();
    let shared = state.0.clone();
    let checked_id = book_id.clone();
    let id = book_id.clone();
    let path = match with_library(state, move |library| library.book_file(&id)).await {
        Ok(path) => path,
        Err(error) if offline_only => return Err(error),
        // Only in the cloud (or gone from here): fetch it, then open it.
        Err(_) => tauri::async_runtime::spawn_blocking(move || {
            sync::download(&library, &book_id)?;
            let library = library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?;
            // Fetched on a phone just to read it: removed again after a while unless kept.
            if cfg!(mobile) {
                library.note_visit(&book_id)?;
            }
            library.book_file(&book_id)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?,
    };
    // A copy locked by Adobe would open blank: say so instead (embre, 30 November).
    let check = path.clone();
    let locked = tauri::async_runtime::spawn_blocking(move || {
        if !tbv_core::drm::is_epub(&check.display().to_string()) {
            return false;
        }
        // Nothing is noted when the file couldn't be looked inside.
        let Some(locked) = tbv_core::drm::adobe_locked(&check) else { return false };
        if let Ok(library) = shared.lock() {
            let _ = library.note_adobe_checks(&[(checked_id, locked)]);
        }
        locked
    })
    .await
    .unwrap_or(false);
    if locked {
        return Err(tbv_core::drm::ADOBE_LOCKED.into());
    }
    // The reader opens comics as zips; a CBR is made into one in memory.
    let bytes = tauri::async_runtime::spawn_blocking(move || -> std::io::Result<Vec<u8>> {
        if path.extension().is_some_and(|e| e.eq_ignore_ascii_case("cbr")) {
            return tbv_core::formats::comic::rar_as_zip(&path).map_err(std::io::Error::other);
        }
        std::fs::read(path)
    })
    .await
        .map_err(|e| e.to_string())?
        .map_err(|e| format!("the book file couldn't be read: {e}"))?;
    Ok(bytes)
}

#[tauri::command]
async fn save_position(
    state: State<'_, AppLibrary>,
    book_id: String,
    locator: ReaderLocator,
) -> CommandResult<()> {
    with_library(state, move |library| {
        library.save_position(&book_id, &locator)
    })
    .await
}

#[tauri::command]
async fn get_annotations(
    state: State<'_, AppLibrary>,
    book_id: String,
) -> CommandResult<Vec<Annotation>> {
    with_reader(state, move |library| library.book_annotations(&book_id)).await
}

#[tauri::command]
async fn save_annotation(
    state: State<'_, AppLibrary>,
    annotation: AnnotationInput,
) -> CommandResult<Annotation> {
    with_library(state, move |library| library.save_annotation(&annotation)).await
}

#[tauri::command]
async fn delete_annotation(state: State<'_, AppLibrary>, id: String) -> CommandResult<()> {
    with_library(state, move |library| library.delete_annotation(&id)).await
}

#[tauri::command]
async fn backup_book(state: State<'_, AppLibrary>) -> CommandResult<Option<String>> {
    with_page_reader(state, true, |library| library.backup_book()).await
}

#[tauri::command]
async fn set_backup_book(state: State<'_, AppLibrary>, book_id: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.set_backup_book(book_id.as_deref())).await
}

#[tauri::command]
async fn get_setting(state: State<'_, AppLibrary>, key: String) -> CommandResult<Option<String>> {
    if tbv_core::data::is_secret_setting(&key) {
        return Err("That setting can't be read from here.".into());
    }
    with_reader(state, move |library| library.setting(&key)).await
}

#[tauri::command]
async fn set_setting(
    state: State<'_, AppLibrary>,
    key: String,
    value: String,
) -> CommandResult<()> {
    if tbv_core::data::is_secret_setting(&key) {
        return Err("That setting can't be changed from here.".into());
    }
    with_library(state, move |library| library.set_setting(&key, &value)).await
}

/// Reads TBV's book folder once and brings this device's list of the books
/// it holds up to date. True when it changed, so the pages show it.
#[tauri::command]
async fn note_downloads(state: State<'_, AppLibrary>) -> CommandResult<bool> {
    with_library(state, |library| library.note_downloads()).await
}

#[tauri::command]
async fn get_collections_overview(
    state: State<'_, AppLibrary>,
) -> CommandResult<CollectionsOverview> {
    with_page_reader(state, true, |library| library.collections_overview()).await
}

#[tauri::command]
async fn get_collection(
    state: State<'_, AppLibrary>,
    collection: CollectionRef,
) -> CommandResult<CollectionDetail> {
    with_reader(state, move |library| library.collection_detail(&collection)).await
}

#[tauri::command]
async fn create_collection(
    state: State<'_, AppLibrary>,
    input: CollectionInput,
) -> CommandResult<CollectionSummary> {
    with_library(state, move |library| library.create_collection(&input)).await
}

#[tauri::command]
async fn count_rule_matches(
    state: State<'_, AppLibrary>,
    rules: tbv_core::rules::CollectionRules,
) -> CommandResult<u32> {
    with_reader(state, move |library| library.count_rule_matches(&rules)).await
}

#[tauri::command]
async fn update_collection(
    state: State<'_, AppLibrary>,
    id: String,
    input: CollectionInput,
) -> CommandResult<CollectionSummary> {
    with_library(state, move |library| library.update_collection(&id, &input)).await
}

#[tauri::command]
async fn delete_collection(state: State<'_, AppLibrary>, id: String) -> CommandResult<()> {
    with_library(state, move |library| library.delete_collection(&id)).await
}

#[tauri::command]
async fn set_collection_picture(
    state: State<'_, AppLibrary>,
    id: String,
    picture: Option<String>,
) -> CommandResult<CollectionSummary> {
    with_library(state, move |library| {
        library.set_collection_picture(&id, picture.as_deref())
    })
    .await
}

#[tauri::command]
async fn set_collection_picture_file(
    state: State<'_, AppLibrary>,
    id: String,
    path: String,
) -> CommandResult<CollectionSummary> {
    with_library(state, move |library| {
        library.set_collection_picture_file(&id, &PathBuf::from(path))
    })
    .await
}

#[tauri::command]
async fn add_to_collection(
    state: State<'_, AppLibrary>,
    id: String,
    book_ids: Vec<BookId>,
) -> CommandResult<()> {
    with_library(state, move |library| {
        library.add_to_collection(&id, &book_ids)
    })
    .await
}

/// Merges `other` into `keep`: keep gets all its books, and other is deleted
/// (embre, 30 November). Only collections made by hand.
#[tauri::command]
async fn merge_collections(state: State<'_, AppLibrary>, keep: String, other: String) -> CommandResult<CollectionSummary> {
    with_library(state, move |library| library.merge_collections(&keep, &other)).await
}

#[tauri::command]
async fn remove_from_collection(
    state: State<'_, AppLibrary>,
    id: String,
    book_id: String,
) -> CommandResult<()> {
    with_library(state, move |library| {
        library.remove_from_collection(&id, &book_id)
    })
    .await
}

#[tauri::command]
async fn move_collection(
    state: State<'_, AppLibrary>,
    id: String,
    to_index: usize,
) -> CommandResult<()> {
    with_library(state, move |library| library.move_collection(&id, to_index)).await
}

#[tauri::command]
async fn move_in_collection(
    state: State<'_, AppLibrary>,
    id: String,
    book_id: String,
    to_index: usize,
) -> CommandResult<()> {
    with_library(state, move |library| {
        library.move_in_collection(&id, &book_id, to_index)
    })
    .await
}

#[tauri::command]
async fn collections_for_book(
    state: State<'_, AppLibrary>,
    book_id: String,
) -> CommandResult<Vec<String>> {
    with_reader(state, move |library| library.collections_for_book(&book_id)).await
}

#[tauri::command]
async fn get_notes(state: State<'_, AppLibrary>, query: NotesQuery) -> CommandResult<NotesPage> {
    with_reader(state, move |library| library.notes_page(&query)).await
}

#[tauri::command]
async fn save_book_note(
    state: State<'_, AppLibrary>,
    book_id: String,
    id: Option<String>,
    text: String,
) -> CommandResult<NoteItem> {
    with_library(state, move |library| {
        library.save_book_note(&book_id, id.as_deref(), &text)
    })
    .await
}

#[tauri::command]
async fn save_personal_note(
    state: State<'_, AppLibrary>,
    id: Option<String>,
    title: Option<String>,
    body: String,
    tags: Option<Vec<String>>,
) -> CommandResult<NoteItem> {
    with_library(state, move |library| {
        library.save_personal_note_with_tags(id.as_deref(), title.as_deref(), &body, tags.as_deref())
    })
    .await
}

#[tauri::command]
async fn set_annotation_note(
    state: State<'_, AppLibrary>,
    id: String,
    note: Option<String>,
) -> CommandResult<NoteItem> {
    with_library(state, move |library| {
        library.set_annotation_note(&id, note.as_deref())
    })
    .await
}

#[tauri::command]
async fn set_note_pinned(state: State<'_, AppLibrary>, id: String, pinned: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_note_pinned(&id, pinned)).await
}

#[tauri::command]
async fn set_note_tags(state: State<'_, AppLibrary>, id: String, tags: Vec<String>) -> CommandResult<Vec<String>> {
    with_library(state, move |library| library.set_note_tags(&id, &tags)).await
}

/// Makes a personal note part of a book being written in Scribe, or a note of its own again.
#[tauri::command]
async fn set_note_project(state: State<'_, AppLibrary>, id: String, project_id: Option<String>) -> CommandResult<tbv_core::model::NoteItem> {
    with_library(state, move |library| library.set_note_project(&id, project_id.as_deref())).await
}

#[tauri::command]
async fn delete_note(
    state: State<'_, AppLibrary>,
    id: String,
    kind: NoteKind,
) -> CommandResult<()> {
    with_library(state, move |library| library.delete_note(&id, kind)).await
}

#[tauri::command]
async fn library_info(state: State<'_, AppLibrary>) -> CommandResult<LibraryInfo> {
    with_reader(state, |library| library.library_info()).await
}

#[tauri::command]
async fn export_library(state: State<'_, AppLibrary>, path: String) -> CommandResult<()> {
    with_library(state, move |library| library.export_library(&PathBuf::from(path))).await
}

#[tauri::command]
async fn export_notes_markdown(state: State<'_, AppLibrary>, path: String) -> CommandResult<()> {
    with_library(state, move |library| {
        library.export_notes_markdown(&PathBuf::from(path))
    })
    .await
}

#[tauri::command]
async fn export_notes_archive(state: State<'_, AppLibrary>, path: String, format: tbv_core::data::NotesFormat) -> CommandResult<()> {
    with_library(state, move |library| library.export_notes_archive(&PathBuf::from(path), format)).await
}

#[tauri::command]
async fn create_backup(state: State<'_, AppLibrary>, path: String) -> CommandResult<()> {
    with_library(state, move |library| library.create_backup(&PathBuf::from(path))).await
}

#[tauri::command]
async fn restore_backup(state: State<'_, AppLibrary>, path: String) -> CommandResult<()> {
    with_library(state, move |library| library.restore_backup(&PathBuf::from(path))).await
}

#[tauri::command]
async fn cover_accent(
    state: State<'_, AppLibrary>,
    book_id: String,
) -> CommandResult<Option<String>> {
    with_reader(state, move |library| library.cover_accent(&book_id)).await
}

#[tauri::command]
async fn sync_overview(
    state: State<'_, AppLibrary>,
    worker: State<'_, Arc<sync::SyncWorker>>,
) -> CommandResult<SyncOverview> {
    let busy = worker.is_busy();
    with_library(state, move |library| {
        let mut overview = library.sync_overview()?;
        overview.status = sync::status(library, busy);
        Ok(overview)
    })
    .await
}

/// What sync is doing now, and the files it moved lately.
#[tauri::command(async)]
fn sync_activity() -> activity::SyncActivity {
    activity::current()
}

/// Empties Sync activity's list of recent changes.
#[tauri::command(async)]
fn clear_sync_changes() {
    activity::clear_changes()
}

#[tauri::command(async)]
fn sync_now(worker: State<'_, Arc<sync::SyncWorker>>) {
    worker.sync_now();
}

/// Try again on a file sync couldn't move: it's tried at once, in a new sync.
#[tauri::command]
async fn retry_sync_file(state: State<'_, AppLibrary>, worker: State<'_, Arc<sync::SyncWorker>>, path: String) -> CommandResult<()> {
    let worker = worker.inner().clone();
    with_library(state, move |library| library.retry_sync_file(&path)).await?;
    worker.sync_now();
    Ok(())
}

/// "Check this book's file": what each sync place shows of it, as text to
/// copy and send.
#[tauri::command]
async fn check_book_file(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<String> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::check_book_file(&library, &book_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Sends what's waiting soon, when sync runs by itself: on closing a book or
/// leaving TBV, so the reading place goes out without waiting.
#[tauri::command(async)]
fn sync_soon(worker: State<'_, Arc<sync::SyncWorker>>, why: Option<String>) {
    // Only the page's own reasons are kept, for the heat note.
    let why = match why.as_deref() {
        Some("new chapter") => "new chapter",
        Some("still page") => "still page",
        Some("auto-scroll") => "auto-scroll",
        Some("leaving the book") => "leaving the book or TBV",
        Some("book finished") => "book finished",
        _ => "asked by the app",
    };
    worker.nudge_because(why);
}

/// Signs in (or makes an account). False means Supabase emailed a link to
/// confirm the address first.
#[tauri::command]
async fn sync_sign_in(
    state: State<'_, AppLibrary>,
    worker: State<'_, Arc<sync::SyncWorker>>,
    email: String,
    password: String,
    create: bool,
) -> CommandResult<bool> {
    let library = state.0.clone();
    let signed_in = tauri::async_runtime::spawn_blocking(move || sync::sign_in(&library, &email, &password, create))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())?;
    if signed_in {
        worker.sync_now();
    }
    Ok(signed_in)
}

#[tauri::command]
async fn sync_sign_out(app: tauri::AppHandle, state: State<'_, AppLibrary>) -> CommandResult<()> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        sync::sign_out(&library)?;
        audio::forget(None);
        announce(&app, &library);
        Ok::<_, tbv_core::Error>(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Tells the window sync's state changed (the header circle listens).
fn announce(app: &tauri::AppHandle, library: &Mutex<Library>) {
    if let Ok(library) = library.lock() {
        let _ = app.emit("sync-status", sync::status(&library, false));
    }
}

/// Saves which Supabase project to use. A different project signs out first.
#[tauri::command]
async fn set_supabase_project(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    project: Option<SupabaseProject>,
) -> CommandResult<()> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || -> tbv_core::Result<()> {
        let current = library
            .lock()
            .map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?
            .supabase_project()?;
        if current.as_ref().map(|p| &p.url) != project.as_ref().map(|p| &p.url) {
            sync::sign_out(&library)?;
        }
        let json = serde_json::to_string(&project)?;
        library
            .lock()
            .map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?
            .set_setting("sync.supabase", &json)?;
        announce(&app, &library);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn resolve_sync_conflict(
    state: State<'_, AppLibrary>,
    worker: State<'_, Arc<sync::SyncWorker>>,
    kind: String,
    key: String,
    keep_cloud: bool,
) -> CommandResult<()> {
    with_library(state, move |library| library.resolve_sync_conflict(&kind, &key, keep_cloud)).await?;
    worker.sync_now();
    Ok(())
}

/// Chooses the service that carries the library. True when the folder or
/// server already held a library, which this device now joins.
#[tauri::command]
async fn set_sync_provider(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    worker: State<'_, Arc<sync::SyncWorker>>,
    provider: tbv_core::sync::Provider,
) -> CommandResult<bool> {
    let joined = blocking(state, move |library| {
        let joined = sync::choose(library, provider)?;
        audio::forget(None);
        announce(&app, library);
        Ok(joined)
    })
    .await?;
    worker.sync_now();
    Ok(joined)
}

/// Whether choosing `provider` would start sync over, so Attunement asks first.
#[tauri::command]
async fn would_restart_sync(state: State<'_, AppLibrary>, provider: tbv_core::sync::Provider) -> CommandResult<bool> {
    blocking(state, move |library| {
        library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?.would_restart_sync(&provider)
    })
    .await
}

/// Chooses (or, with none, stops) a second place to sync with. True when
/// the folder or server already held a library.
#[tauri::command]
async fn set_also_sync(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    worker: State<'_, Arc<sync::SyncWorker>>,
    provider: Option<tbv_core::sync::Provider>,
) -> CommandResult<bool> {
    let joined = blocking(state, move |library| {
        let joined = sync::choose_also(library, provider)?;
        audio::forget(None);
        announce(&app, library);
        Ok(joined)
    })
    .await?;
    worker.sync_now();
    Ok(joined)
}

/// How moving or backing up the library to another service stands.
#[tauri::command(async)]
fn move_status(mover: State<'_, Arc<moving::Mover>>) -> moving::MoveStatus {
    mover.status()
}

/// Signs in to the Supabase project the library is moving to, without
/// touching the sign-in sync uses. False means Supabase emailed a link first.
#[tauri::command]
async fn move_sign_in(
    mover: State<'_, Arc<moving::Mover>>,
    project: SupabaseProject,
    email: String,
    password: String,
    create: bool,
) -> CommandResult<bool> {
    let mover = mover.inner().clone();
    tauri::async_runtime::spawn_blocking(move || mover.sign_in(project, &email, &password, create))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
fn move_sign_out(mover: State<'_, Arc<moving::Mover>>) {
    mover.sign_out();
}

/// Starts copying the library to another service, in the background.
#[tauri::command]
async fn start_move(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    mover: State<'_, Arc<moving::Mover>>,
    worker: State<'_, Arc<sync::SyncWorker>>,
    mode: tbv_core::sync::moving::MoveMode,
    scope: tbv_core::sync::moving::MoveScope,
    to: tbv_core::sync::Provider,
) -> CommandResult<()> {
    let (library, mover, worker) = (state.0.clone(), mover.inner().clone(), worker.inner().clone());
    tauri::async_runtime::spawn_blocking(move || mover.start(&app, &library, &worker, mode, scope, to))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Runs the last move again; only what's still missing is copied.
#[tauri::command]
async fn retry_move(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    mover: State<'_, Arc<moving::Mover>>,
    worker: State<'_, Arc<sync::SyncWorker>>,
) -> CommandResult<()> {
    let (library, mover, worker) = (state.0.clone(), mover.inner().clone(), worker.inner().clone());
    tauri::async_runtime::spawn_blocking(move || mover.again(&app, &library, &worker))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn cancel_move(mover: State<'_, Arc<moving::Mover>>) {
    mover.cancel();
}

#[tauri::command(async)]
fn clear_move(app: tauri::AppHandle, mover: State<'_, Arc<moving::Mover>>) {
    mover.clear(&app);
}

/// Set when this start brought back what an earlier install remembered.
static WELCOMED_BACK: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// True once, when TBV was installed again and picked up where it was.
#[tauri::command]
fn welcomed_back() -> bool {
    WELCOMED_BACK.swap(false, std::sync::atomic::Ordering::Relaxed)
}

/// Where a cloud app usually keeps its folder on this computer, if it's there.
#[tauri::command]
fn suggest_sync_folder(service: String) -> Option<String> {
    sync::likely_folder(&service).map(|p| p.display().to_string())
}

/// What tidying up Supabase would remove.
#[tauri::command]
async fn plan_tidy_cloud(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::sync::tidy::TidyPlan> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::plan_tidy(&library))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Removes Supabase's copies of books that aren't on this computer.
#[tauri::command]
async fn tidy_cloud(app: tauri::AppHandle, state: State<'_, AppLibrary>) -> CommandResult<tbv_core::sync::tidy::TidyReport> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::tidy(&app, &library))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Every file TBV keeps in Supabase, for choosing what to remove.
#[tauri::command]
async fn supabase_contents(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::sync::contents::StoredFile>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::supabase_contents(&library))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Removes the chosen files from Supabase.
#[tauri::command]
async fn remove_supabase_files(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    paths: Vec<String>,
) -> CommandResult<tbv_core::sync::contents::RemoveReport> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::remove_supabase_files(&app, &library, &paths))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// What TBV takes on this device, by type, and the app itself (embre, 28 November).
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct DeviceSpace {
    app: u64,
    #[serde(flatten)]
    content: tbv_core::sync::contents::Space,
}

#[tauri::command]
async fn device_space(state: State<'_, AppLibrary>) -> CommandResult<DeviceSpace> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // The folders are walked with the library free.
        let paths = library.lock().map_err(|_| "the library is unavailable".to_string())?.paths().clone();
        Ok(DeviceSpace { app: app_size(), content: tbv_core::sync::contents::space_in(&paths) })
    })
    .await
    .map_err(|e| e.to_string())?
}

/// The app's own files: its bundle on a Mac or iPhone, its folder on Windows.
fn app_size() -> u64 {
    let Ok(exe) = std::env::current_exe() else { return 0 };
    let bundle = if cfg!(target_os = "macos") {
        exe.ancestors().nth(3).map(std::path::Path::to_path_buf)
    } else if cfg!(any(target_os = "ios", windows)) {
        exe.parent().map(std::path::Path::to_path_buf)
    } else {
        None
    };
    match bundle {
        Some(dir) => folder_size(&dir),
        None => std::fs::metadata(&exe).map(|m| m.len()).unwrap_or(0),
    }
}

fn folder_size(dir: &std::path::Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else { return 0 };
    entries
        .flatten()
        .map(|entry| match entry.file_type() {
            Ok(kind) if kind.is_dir() => folder_size(&entry.path()),
            Ok(kind) if kind.is_file() => entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => 0,
        })
        .sum()
}

#[tauri::command]
async fn cloud_space(state: State<'_, AppLibrary>) -> CommandResult<Vec<sync::CloudSpace>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::cloud_space(&library))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Where every book's file is: here, and in each sync place.
#[tauri::command]
async fn book_places(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::sync::places::PlacesView> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::book_places(&library))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// How much of the Supabase project this library is using.
#[tauri::command]
async fn supabase_usage(state: State<'_, AppLibrary>) -> CommandResult<tbv_core::sync::supabase::Usage> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::supabase_usage(&library))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Stops a download that's coming down (see `stops`): `book:<id>` for a
/// cloud book, `web:<id>` for Nexus's own, `catalog:<key>` for Libram and
/// Audiobookshelf. Its partial file is deleted. False if it had already ended.
#[tauri::command(async)]
fn stop_download(name: String) -> bool {
    stops::stop(&name)
}

/// A book's title, for its line in Downloads.
fn with_library_name(library: &Arc<Mutex<Library>>, book_id: &str) -> String {
    library.lock().ok().and_then(|l| l.book(book_id).ok().flatten()).map(|b| b.title).unwrap_or_else(|| "Book".into())
}

/// Fetches a book that's only in the cloud onto this device.
#[tauri::command]
async fn download_book(state: State<'_, AppLibrary>, book_id: String, temporary: Option<bool>) -> CommandResult<()> {
    let library = state.0.clone();
    let name = with_library_name(&library, &book_id);
    tauri::async_runtime::spawn_blocking(move || {
        // Shown in Downloads with the rest (download manager, step 5).
        let other = downloads::Other {
            id: downloads::other_id("cloud", &book_id),
            name: &name,
            from: "cloud",
            stop: format!("book:{book_id}"),
            retry: serde_json::json!({ "bookId": book_id }),
        };
        let fetch = || stops::run(&format!("book:{book_id}"), || sync::download(&library, &book_id)).map_err(|e| e.to_string());
        // One fetched only to be played for a while (a phone) isn't kept in the list.
        if temporary.unwrap_or(false) { fetch() } else { downloads::track(other, fetch, |_| Some(book_id.clone())) }
            .map_err(tbv_core::Error::Unsuitable)?;
        // Played on a phone, it's removed again after a while unless kept;
        // downloaded on purpose, it stays.
        let library = library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?;
        library.keep_download(&book_id, !(temporary.unwrap_or(false) && cfg!(mobile)))
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// Everywhere a book's file is: this device, other devices and sync places.
#[tauri::command]
async fn book_locations(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<Vec<tbv_core::sync::holdings::BookLocation>> {
    with_library(state, move |library| library.book_locations(&book_id)).await
}

/// Keeps a book on this phone for good, or lets it go again after a while.
#[tauri::command]
async fn keep_download(state: State<'_, AppLibrary>, book_id: String, keep: bool) -> CommandResult<()> {
    with_library(state, move |library| library.keep_download(&book_id, keep)).await
}

/// A phone: a book's cover, fetched from the cloud because it's being shown.
#[tauri::command]
async fn cover_on_view(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<Option<String>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::cover_on_view(&library, &book_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn all_tags(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::manage::TagCount>> {
    with_reader(state, |library| library.all_tags()).await
}

/// Every book with this author's name, and which person with it each means (author_people.rs).
#[tauri::command]
async fn author_books(state: State<'_, AppLibrary>, name: String) -> CommandResult<Vec<tbv_core::author_people::AuthorBook>> {
    with_reader(state, move |library| library.author_books(&name)).await
}

/// Every book on an author's own screen: the person this name means on that book, and their pen names' books.
#[tauri::command]
async fn person_books(state: State<'_, AppLibrary>, book_id: Option<String>, name: String) -> CommandResult<Vec<tbv_core::author_people::PersonBook>> {
    with_reader(state, move |library| library.person_books(book_id.as_deref(), &name)).await
}

/// "A different <name> wrote this": one book moves to another person with the name (`new`: someone new).
#[tauri::command]
async fn set_book_person(state: State<'_, AppLibrary>, book_id: String, name: String, person: Option<String>, new: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_book_person(&book_id, &name, person.as_deref(), new)).await
}

/// An author's pen names, from their own screen (author_names.rs).
#[tauri::command]
async fn set_pen_names(state: State<'_, AppLibrary>, name: String, pens: Vec<String>) -> CommandResult<tbv_core::author_names::AuthorName> {
    with_library(state, move |library| library.set_pen_names(&name, &pens)).await
}

/// An author's name as Edit author shows it: how it sorts, and who they're the same person as (author_names.rs).
#[tauri::command]
async fn author_name(state: State<'_, AppLibrary>, name: String) -> CommandResult<tbv_core::author_names::AuthorName> {
    with_reader(state, move |library| library.author_name(&name)).await
}

/// Edit author: how a name sorts (empty: TBV's guess) and who they're the same person as (empty: themselves).
#[tauri::command]
async fn set_author_name(state: State<'_, AppLibrary>, name: String, sort_as: Option<String>, same_as: Option<String>) -> CommandResult<tbv_core::author_names::AuthorName> {
    with_library(state, move |library| library.set_author_name(&name, sort_as.as_deref(), same_as.as_deref())).await
}

/// The Archive filter for the person a book means by this name.
#[tauri::command]
async fn author_filter(state: State<'_, AppLibrary>, book_id: String, name: String) -> CommandResult<String> {
    with_reader(state, move |library| library.author_filter(&book_id, &name)).await
}

#[tauri::command]
async fn detail_suggestions(state: State<'_, AppLibrary>, field: String) -> CommandResult<Vec<String>> {
    with_reader(state, move |library| library.detail_suggestions(&field)).await
}

#[tauri::command]
async fn add_tag(
    state: State<'_, AppLibrary>,
    book_ids: Vec<String>,
    tag: String,
) -> CommandResult<String> {
    with_library(state, move |library| library.add_tag(&book_ids, &tag)).await
}

#[tauri::command]
async fn remove_tag(
    state: State<'_, AppLibrary>,
    book_ids: Vec<String>,
    tag: String,
) -> CommandResult<()> {
    with_library(state, move |library| library.remove_tag(&book_ids, &tag)).await
}

#[tauri::command]
async fn set_book_tags(
    state: State<'_, AppLibrary>,
    book_id: String,
    tags: Vec<String>,
) -> CommandResult<Vec<String>> {
    with_library(state, move |library| library.set_book_tags(&book_id, &tags)).await
}

#[tauri::command]
async fn book_details(
    state: State<'_, AppLibrary>,
    book_id: String,
) -> CommandResult<tbv_core::details::BookDetails> {
    // Asked for by the person (View info, a book's page): never behind a
    // background read (embre's log, 11 December).
    with_page_reader(state, true, move |library| library.book_details(&book_id)).await
}

#[tauri::command]
async fn edit_details(
    state: State<'_, AppLibrary>,
    book_ids: Vec<String>,
    changes: Vec<tbv_core::details::DetailChange>,
) -> CommandResult<()> {
    with_library(state, move |library| library.edit_details(&book_ids, &changes)).await
}

#[tauri::command]
async fn reset_details(state: State<'_, AppLibrary>, book_id: String, fetched: bool) -> CommandResult<()> {
    with_library(state, move |library| library.reset_details(&book_id, fetched)).await
}

#[tauri::command]
async fn save_fetched(
    state: State<'_, AppLibrary>,
    book_id: String,
    source: String,
    values: std::collections::BTreeMap<String, String>,
) -> CommandResult<()> {
    with_library(state, move |library| library.save_fetched(&book_id, &source, &values)).await
}

#[tauri::command]
async fn delete_book(app: tauri::AppHandle, state: State<'_, AppLibrary>, book_id: String, only_if_single_file: Option<bool>) -> CommandResult<()> {
    // Check the current links on the writer immediately before binning;
    // another device may have added a format while confirmation was open.
    with_library(state, move |library| {
        if only_if_single_file.unwrap_or(false) && library.book_files(&book_id)?.len() != 1 {
            return Err(tbv_core::Error::Unsuitable("this book’s files have changed; review them in Book details".into()));
        }
        library.bin_book(&book_id)
    }).await?;
    let _ = app.emit("library-changed", ());
    Ok(())
}

#[tauri::command]
async fn restore_deleted(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.restore_binned(&book_id)).await
}

#[tauri::command]
async fn delete_now(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.delete_binned_now(&book_id)).await
}

/// Delete all: every book in the bin, for good now.
#[tauri::command]
async fn delete_bin_all(state: State<'_, AppLibrary>) -> CommandResult<usize> {
    with_library(state, move |library| library.delete_bin_all()).await
}

#[tauri::command]
async fn deleted_books(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::manage::DeletedBook>> {
    with_reader(state, move |library| library.deleted_books()).await
}

#[tauri::command]
async fn forget_deleted(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.forget_deleted(&book_id)).await
}

/// "Add anyway" on a book left out for its blocked author: lets it in once.
#[tauri::command]
async fn allow_blocked_once(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.allow_blocked_once(&book_id)).await
}

#[tauri::command]
async fn forget_deleted_many(state: State<'_, AppLibrary>, book_ids: Vec<String>) -> CommandResult<usize> {
    with_library(state, move |library| library.forget_deleted_many(&book_ids)).await
}

/// Saves copies of books, named "Title - Author", into a folder. Cloud-only
/// books are fetched first; the library's own copies are only read.
#[tauri::command]
async fn save_copies(state: State<'_, AppLibrary>, book_ids: Vec<String>, folder: String) -> CommandResult<usize> {
    let folder = PathBuf::from(folder);
    let mut saved = 0;
    for id in book_ids {
        let book = outgoing(state.clone(), id).await?;
        let to = folder.clone();
        tauri::async_runtime::spawn_blocking(move || tbv_core::ereaders::save_copy(&book, &to))
            .await
            .map_err(|e| e.to_string())?
            .map_err(|e| e.to_string())?;
        saved += 1;
    }
    Ok(saved)
}

/// Moves everything of yours from a copy of a book that's about to go to the one that stays.
#[tauri::command]
async fn merge_reading(state: State<'_, AppLibrary>, keep_id: String, from_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.merge_reading_into(&keep_id, &from_id)).await
}

/// Makes copies more files of one book, listed as that book.
#[tauri::command]
async fn keep_together(state: State<'_, AppLibrary>, main_id: String, other_ids: Vec<String>) -> CommandResult<()> {
    with_library(state, move |library| library.keep_together(&main_id, &other_ids)).await
}

#[tauri::command]
async fn keep_apart(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    with_library(state, move |library| library.keep_apart(&book_id)).await
}

#[tauri::command]
async fn book_files(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<Vec<tbv_core::model::BookFile>> {
    with_reader(state, move |library| library.book_files(&book_id)).await
}

/// Offload inactive (Attunement): idle downloads, or with no `days` every one (Free up now).
#[tauri::command]
async fn offload_inactive(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    days: Option<u32>,
    kinds: Vec<tbv_core::model::ItemKind>,
    dry_run: bool,
) -> CommandResult<tbv_core::offload::OffloadReport> {
    if !dry_run {
        // Each one's cloud copy is checked byte for byte first; the rest stay.
        let library = state.0.clone();
        let picked = kinds.clone();
        tauri::async_runtime::spawn_blocking(move || {
            let ids = library.lock().map_err(|_| "library is unavailable".to_string())?.offload_candidates(days, &picked).map_err(|e| e.to_string())?;
            sync::check_before_removing(&library, &ids).map(|_| ()).map_err(|e| e.to_string())
        })
        .await
        .map_err(|e| e.to_string())??;
    }
    let report = with_library(state, move |library| library.offload_inactive(days, &kinds, dry_run)).await?;
    if !dry_run && report.count > 0 {
        let _ = app.emit("library-changed", ());
    }
    Ok(report)
}

#[tauri::command]
async fn remove_download(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    // Its cloud copy is checked byte for byte first (embre, 17 December).
    let library = state.0.clone();
    let id = book_id.clone();
    let report = tauri::async_runtime::spawn_blocking(move || sync::check_before_removing(&library, &[id]).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    let result = with_library(state, move |library| library.remove_download(&book_id)).await;
    match (result, report.problems.first()) {
        (Err(e), Some(problem)) => Err(format!("{e} ({problem})")),
        (result, _) => result,
    }
}

/// What removing each book's download would free on this device, in bytes.
#[tauri::command]
async fn download_sizes(state: State<'_, AppLibrary>, book_ids: Vec<String>) -> CommandResult<std::collections::BTreeMap<String, u64>> {
    with_reader(state, move |library| library.download_sizes(&book_ids)).await
}

#[tauri::command]
async fn find_duplicates(
    state: State<'_, AppLibrary>,
) -> CommandResult<Vec<tbv_core::manage::DuplicateGroup>> {
    with_library(state, |library| library.find_duplicates()).await
}

#[tauri::command]
async fn share_best_cover(state: State<'_, AppLibrary>, book_ids: Vec<String>) -> CommandResult<u32> {
    with_library(state, move |library| library.share_best_cover(&book_ids)).await
}

#[tauri::command]
async fn dismiss_duplicates(state: State<'_, AppLibrary>, key: String) -> CommandResult<()> {
    with_library(state, move |library| library.dismiss_duplicates(&key)).await
}

/// E-readers plugged in by cable. Looking at the drives can take a moment,
/// so it happens off the UI thread, and never holds the library.
#[tauri::command]
async fn list_ereaders() -> CommandResult<Vec<ereaders::Ereader>> {
    tauri::async_runtime::spawn_blocking(ereaders::connected).await.map_err(|e| e.to_string())
}

/// Lets go of an e-reader's drive so it can be unplugged safely.
#[tauri::command]
async fn eject_ereader(root: String, name: String) -> CommandResult<()> {
    tauri::async_runtime::spawn_blocking(move || eject::eject(&root, &name)).await.map_err(|e| e.to_string())?
}

/// What sending a book needs, fetching it first if it's only in the cloud.
/// The library is held just while the book is looked up.
async fn outgoing(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<ereaders::Outgoing> {
    let library = state.0.clone();
    let id = book_id.clone();
    match with_library(state, move |library| library.outgoing_book(&id)).await {
        Ok(book) => Ok(book),
        Err(_) => tauri::async_runtime::spawn_blocking(move || {
            sync::download(&library, &book_id)?;
            library
                .lock()
                .map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?
                .outgoing_book(&book_id)
        })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string()),
    }
}

/// Copies a book onto the reader plugged in at `root`. The library's own
/// copy is only read.
#[tauri::command]
async fn copy_to_ereader(state: State<'_, AppLibrary>, book_id: String, root: String) -> CommandResult<ereaders::Copied> {
    let book = outgoing(state, book_id).await?;
    tauri::async_runtime::spawn_blocking(move || {
        let reader = ereaders::at(std::path::Path::new(&root))
            .ok_or_else(|| tbv_core::Error::Unsuitable("That reader isn't connected any more. Plug it in again and try once more.".into()))?;
        ereaders::copy_to(&reader, &book)
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn kindle_email_settings(state: State<'_, AppLibrary>) -> CommandResult<Option<email::KindleEmailView>> {
    with_library(state, |library| library.kindle_email_view()).await
}

#[tauri::command]
async fn save_kindle_email(state: State<'_, AppLibrary>, settings: email::KindleEmailInput) -> CommandResult<email::KindleEmailView> {
    with_library(state, move |library| library.save_kindle_email(&settings)).await
}

#[tauri::command]
async fn forget_kindle_email(state: State<'_, AppLibrary>) -> CommandResult<()> {
    with_library(state, |library| library.forget_kindle_email()).await
}

async fn kindle_settings(state: State<'_, AppLibrary>) -> CommandResult<email::KindleEmail> {
    with_library(state, |library| library.kindle_email())
        .await?
        .ok_or_else(|| "Set up Kindle by email first, in Attune › E-readers.".to_string())
}

/// Emails a book to the person's Kindle. The email service is waited on
/// away from the library's lock.
#[tauri::command]
async fn send_to_kindle(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<()> {
    let settings = kindle_settings(state.clone()).await?;
    let book = outgoing(state, book_id).await?;
    tauri::async_runtime::spawn_blocking(move || email::send_book(&settings, &book))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Sends a small test document to the Kindle with the saved settings.
#[tauri::command]
async fn send_kindle_test(state: State<'_, AppLibrary>) -> CommandResult<()> {
    let settings = kindle_settings(state).await?;
    tauri::async_runtime::spawn_blocking(move || email::send_test(&settings))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn list_servers(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::servers::ServerView>> {
    with_library(state, |library| library.server_views()).await
}

#[tauri::command]
async fn save_server(
    state: State<'_, AppLibrary>,
    queue: State<'_, Arc<servers::ServerImports>>,
    server: tbv_core::servers::ServerInput,
) -> CommandResult<tbv_core::servers::ServerView> {
    let saved = with_library(state, move |library| library.save_server(&server)).await?;
    queue.forget(&saved.id);
    Ok(saved)
}

#[tauri::command]
async fn remove_server(
    state: State<'_, AppLibrary>,
    queue: State<'_, Arc<servers::ServerImports>>,
    id: String,
) -> CommandResult<()> {
    queue.forget(&id);
    with_library(state, move |library| library.remove_server(&id)).await
}

/// Remembers an SFTP server's key once the person has said it's theirs.
#[tauri::command]
async fn trust_server_key(
    state: State<'_, AppLibrary>,
    id: String,
    fingerprint: String,
) -> CommandResult<tbv_core::servers::ServerView> {
    with_library(state, move |library| library.trust_server_key(&id, &fingerprint)).await
}

/// Runs `work` against a saved server, off the UI thread and without the
/// library held while the server is waited on.
async fn on_server<T, F>(state: State<'_, AppLibrary>, id: String, work: F) -> CommandResult<T>
where
    T: Send + 'static,
    F: FnOnce(&tbv_core::servers::Server) -> tbv_core::Result<T> + Send + 'static,
{
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || work(&servers::saved(&library, &id)?))
        .await
        .map_err(|e| e.to_string())?
        .map_err(servers::problem)
}

/// Connects to a saved server and says what's there.
#[tauri::command]
async fn test_server(state: State<'_, AppLibrary>, id: String) -> CommandResult<String> {
    let library = state.0.clone();
    on_server(state, id, move |server| tbv_core::servers::test_on(servers::connect(&library, server)?.as_mut(), server)).await
}

/// A folder on a server: its folders and the files TBV can import. No path
/// means where browsing starts. The connection stays open for the next folder.
#[tauri::command]
async fn browse_server(
    state: State<'_, AppLibrary>,
    queue: State<'_, Arc<servers::ServerImports>>,
    id: String,
    path: Option<String>,
) -> CommandResult<tbv_core::servers::Listing> {
    let queue = queue.inner().clone();
    let library = state.0.clone();
    on_server(state, id, move |server| queue.browse(&library, server, path)).await
}

/// Lists every file in what was ticked and starts bringing them down; each
/// joins the import queue as it arrives.
#[tauri::command]
async fn download_from_server(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    queue: State<'_, Arc<servers::ServerImports>>,
    id: String,
    chosen: Vec<tbv_core::servers::Chosen>,
    anyway: Option<bool>,
) -> CommandResult<()> {
    if chosen.is_empty() {
        return Err("Tick the files or folders to bring in first.".into());
    }
    let library = state.0.clone();
    let server = {
        let library = library.clone();
        tauri::async_runtime::spawn_blocking(move || servers::saved(&library, &id))
            .await
            .map_err(|e| e.to_string())?
            .map_err(servers::problem)?
    };
    queue.inner().bring_in(app, library, imports.inner().clone(), server, chosen, anyway.unwrap_or(false));
    Ok(())
}

#[tauri::command]
async fn server_queue(state: State<'_, AppLibrary>, queue: State<'_, Arc<servers::ServerImports>>) -> CommandResult<servers::ServerQueueView> {
    let (library, queue) = (state.0.clone(), queue.inner().clone());
    tauri::async_runtime::spawn_blocking(move || queue.view(&library)).await.map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn server_queue_page(
    queue: State<'_, Arc<servers::ServerImports>>,
    offset: usize,
    limit: usize,
) -> Vec<tbv_core::servers::queue::QueuedFile> {
    queue.page(offset, limit)
}

#[tauri::command]
async fn retry_server_file(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    queue: State<'_, Arc<servers::ServerImports>>,
    id: u64,
) -> CommandResult<()> {
    let (library, imports, queue) = (state.0.clone(), imports.inner().clone(), queue.inner().clone());
    tauri::async_runtime::spawn_blocking(move || queue.retry(&app, &library, &imports, id)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn remove_server_file(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    queue: State<'_, Arc<servers::ServerImports>>,
    ids: Vec<u64>,
) -> CommandResult<()> {
    let (library, imports, queue) = (state.0.clone(), imports.inner().clone(), queue.inner().clone());
    tauri::async_runtime::spawn_blocking(move || queue.remove(&app, &library, &imports, ids)).await.map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn cancel_server_queue(app: tauri::AppHandle, queue: State<'_, Arc<servers::ServerImports>>) {
    queue.cancel(&app);
}

#[tauri::command(async)]
fn clear_server_finished(app: tauri::AppHandle, queue: State<'_, Arc<servers::ServerImports>>) {
    queue.clear_finished(&app);
}

/// How many files come down from servers at once, 1 to 5.
#[tauri::command]
async fn set_server_connections(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    queue: State<'_, Arc<servers::ServerImports>>,
    count: usize,
) -> CommandResult<()> {
    let (library, imports, queue) = (state.0.clone(), imports.inner().clone(), queue.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        let count = count.clamp(1, servers::MAX_CONNECTIONS);
        library.lock().map_err(|_| "TBV is busy. Try again.".to_string())?.set_setting(servers::CONNECTIONS_KEY, &count.to_string()).map_err(|e| e.to_string())?;
        servers::connections_changed(count);
        // Fewer: downloads under way finish, and the extra ones stop after.
        queue.start_workers(&app, &library, &imports);
        Ok(())
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Looks a book up in Audible's catalogue, or on Hardcover when it's
/// connected (nothing otherwise), for Find details online.
#[tauri::command]
async fn search_details_more(
    state: State<'_, AppLibrary>,
    source: String,
    title: String,
    author: String,
) -> CommandResult<Vec<tbv_core::lookup::Found>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        // Only the providers in use (Attunement › Nexus); Hardcover always.
        let kind = match source.as_str() {
            "applemusic" => "apple",
            other => other,
        };
        if !hardcover::lock(&library)?.providers()?.uses(kind) {
            return Ok(Vec::new());
        }
        match source.as_str() {
        "audible" => tbv_core::lookup::search_audible(&title, &author),
        "apple" => tbv_core::lookup::search_apple(&title, &author),
        "musicbrainz" => tbv_core::lookup::search_musicbrainz(&title, &author),
        "applemusic" => tbv_core::lookup::search_apple_music(&title, &author),
        "hardcover" => hardcover::lookup(&library, &title, &author).map(Option::unwrap_or_default),
        other => Err(tbv_core::Error::Unsuitable(format!("unknown source {other}"))),
        }
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// A watched author's books, out or coming, leaving out those already in
/// the library (Attune › Compendium › Watching).
#[tauri::command]
async fn watch_author_books(state: State<'_, AppLibrary>, author: String) -> CommandResult<Vec<tbv_core::watch::WatchedBook>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let token = hardcover::watch_token(&library);
        let providers = hardcover::lock(&library)?.providers()?;
        let found = tbv_core::watch::author_books(&author, token.as_deref().map(|t| (&tbv_core::hardcover::Http as &dyn tbv_core::hardcover::Transport, t)), &providers)?;
        // Books the library has already aren't news (by title and author, embre 4 December).
        let probes: Vec<tbv_core::watch::WatchProbe> =
            found.iter().map(|b| tbv_core::watch::WatchProbe { title: b.title.clone(), authors: b.authors.clone(), ..Default::default() }).collect();
        let owned = library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?.has_watched_books(&probes)?;
        Ok(found.into_iter().zip(owned).filter(|(_, owned)| !owned).map(|(b, _)| b).collect())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e: tbv_core::Error| e.to_string())
}

/// An author's books on Hardcover that the library doesn't have, for Sanctum's
/// Suggested reading (empty when Hardcover isn't connected).
#[tauri::command]
async fn suggest_hardcover_books(state: State<'_, AppLibrary>, author: String) -> CommandResult<Vec<tbv_core::watch::WatchedBook>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(token) = hardcover::watch_token(&library) else { return Ok(Vec::new()) };
        let found = tbv_core::watch::hardcover_author_books(&tbv_core::hardcover::Http, &token, &author)?;
        let probes: Vec<tbv_core::watch::WatchProbe> =
            found.iter().map(|b| tbv_core::watch::WatchProbe { title: b.title.clone(), authors: b.authors.clone(), ..Default::default() }).collect();
        let owned = library.lock().map_err(|_| tbv_core::Error::Unsuitable("the library is unavailable".into()))?.has_watched_books(&probes)?;
        Ok(found.into_iter().zip(owned).filter(|(_, owned)| !owned).map(|(b, _)| b).collect())
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e: tbv_core::Error| e.to_string())
}

/// For each book, whether the library has it (watch news and books watched by hand).
#[tauri::command]
async fn watch_in_library(state: State<'_, AppLibrary>, books: Vec<tbv_core::watch::WatchProbe>) -> CommandResult<Vec<bool>> {
    with_reader(state, move |library| library.has_watched_books(&books)).await
}

/// A watched book as Google Books, Audible and Hardcover know it, with its release date.
#[tauri::command]
async fn watch_find_book(state: State<'_, AppLibrary>, title: String, author: String) -> CommandResult<Option<tbv_core::watch::WatchedBook>> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let token = hardcover::watch_token(&library);
        let providers = hardcover::lock(&library)?.providers()?;
        tbv_core::watch::find_book(&title, &author, token.as_deref().map(|t| (&tbv_core::hardcover::Http as &dyn tbv_core::hardcover::Transport, t)), &providers)
    })
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Looks the books of a series up online, in every source at once
/// (Hardcover when it's connected, Wikidata, the ISFDB, Audible and Google
/// Books), and keeps the merged list, for showing what's missing.
#[tauri::command]
async fn find_series_books(state: State<'_, AppLibrary>, name: String, author: String) -> CommandResult<tbv_core::series::SeriesReview> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let books = search_series_online(&library, &name, &author)?;
        let waiting = std::time::Instant::now();
        let guard = hardcover::lock(&library)?;
        let acquired = std::time::Instant::now();
        let saved = guard.save_series_found(&name, books);
        note_slow("series list save (holds the library)", "find_series_books", acquired - waiting, acquired.elapsed());
        saved
    })
    .await
    .map_err(|e| e.to_string())?
    .map_err(|e| e.to_string())
}

/// A series' books as listed online, from every provider in use at once (Hardcover,
/// then those added in Attunement › Nexus); earlier providers' numbers win when
/// they disagree. An error when no provider lists any.
pub(crate) fn search_series_online(library: &Arc<Mutex<Library>>, name: &str, author: &str) -> tbv_core::Result<Vec<tbv_core::series::SeriesEntry>> {
    use tbv_core::series::{search_audible_series, SeriesEntry};
    use tbv_core::series_sources::{keep_main_author, search_google_series, search_isfdb_series, search_wikidata_series};
    type Found = tbv_core::Result<Vec<SeriesEntry>>;
    let (providers, connected) = {
        let guard = hardcover::lock(library)?;
        (guard.providers()?, guard.hardcover_account()?.is_some())
    };
    if !connected && !providers.uses_others() {
        return Err(tbv_core::Error::Unsuitable(tbv_core::providers::NOWHERE.into()));
    }
    // Some(key) when Google Books is asked; the key itself is None on the owner's devices.
    let google_key = providers.uses("google").then(|| providers.google_key());
    let results: Vec<Found> = std::thread::scope(|scope| {
        let hardcover = scope.spawn(|| hardcover::series(library, name).map(|found| keep_main_author(found.unwrap_or_default(), author)));
        let mut others: Vec<std::thread::ScopedJoinHandle<'_, Found>> = Vec::new();
        for (kind, search) in [
            ("wikidata", search_wikidata_series as fn(&str, &str) -> Found),
            ("isfdb", search_isfdb_series),
            ("audible", search_audible_series),
        ] {
            if providers.uses(kind) {
                others.push(scope.spawn(move || search(name, author)));
            }
        }
        if let Some(key) = google_key {
            others.push(scope.spawn(move || search_google_series(name, author, key)));
        }
        std::iter::once(hardcover)
            .chain(others)
            .map(|h| h.join().unwrap_or_else(|_| Err(tbv_core::Error::Offline("a search stopped unexpectedly".into()))))
            .collect()
    });
    let problem = results.iter().all(Result::is_err).then(|| results.iter().find_map(|r| r.as_ref().err().map(ToString::to_string))).flatten();
    let lists: Vec<Vec<SeriesEntry>> = results.into_iter().map(Result::unwrap_or_default).collect();
    let books = tbv_core::series::merge(lists);
    if books.is_empty() {
        return Err(tbv_core::Error::Unsuitable(problem.unwrap_or_else(|| format!("No list of the books in {name} was found online."))));
    }
    Ok(books)
}

#[tauri::command]
async fn series_review(state: State<'_, AppLibrary>, name: String) -> CommandResult<tbv_core::series::SeriesReview> {
    with_reader(state, move |library| library.series_review(&name)).await
}

/// New in your series: several series at once, each reading only its own books.
#[tauri::command]
async fn series_news_review(state: State<'_, AppLibrary>, names: Vec<String>) -> CommandResult<Vec<Option<tbv_core::series::SeriesReview>>> {
    with_scan_reader(state, move |library| Ok(library.series_news_review(&names))).await
}

/// Every series' books in the library that may belong to it, to approve in one place.
#[tauri::command]
async fn series_suggestions(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::series::SeriesSuggestion>> {
    with_scan_reader(state, |library| library.series_suggestions()).await
}

#[tauri::command]
async fn match_imported_series_listings(state: State<'_, AppLibrary>, book_id: String, candidates: Vec<tbv_core::series::ImportListing>) -> CommandResult<Vec<usize>> {
    with_reader(state, move |library| library.match_imported_series_listings(&book_id, &candidates)).await
}

#[tauri::command]
async fn remove_listed_series_book(state: State<'_, AppLibrary>, name: String, key: String, removed: bool) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.remove_listed_series_book(&name, &key, removed)).await
}

#[tauri::command]
async fn favourite_series(state: State<'_, AppLibrary>) -> CommandResult<Vec<String>> {
    with_reader(state, |library| library.favourite_series()).await
}

#[tauri::command]
async fn set_series_favourite(state: State<'_, AppLibrary>, name: String, favourite: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_series_favourite(&name, favourite)).await
}

#[tauri::command]
async fn top_favourites(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::model::TopFavourite>> {
    with_reader(state, |library| library.top_favourites()).await
}

#[tauri::command]
async fn set_top_favourite(state: State<'_, AppLibrary>, key: String, label: String, top: bool) -> CommandResult<()> {
    with_library(state, move |library| library.set_top_favourite(&key, &label, top)).await
}

#[tauri::command]
async fn hide_series_book(state: State<'_, AppLibrary>, name: String, key: String, hidden: bool) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.hide_series_book(&name, &key, hidden)).await
}

#[tauri::command]
async fn mark_series_book_read(state: State<'_, AppLibrary>, name: String, key: String, read: bool) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.mark_series_book_read(&name, &key, read)).await
}

#[tauri::command]
async fn link_series_book(state: State<'_, AppLibrary>, name: String, key: String, book_id: Option<String>) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.link_series_book(&name, &key, book_id.as_deref())).await
}

#[tauri::command]
async fn add_series_book(
    state: State<'_, AppLibrary>,
    name: String,
    title: String,
    position: Option<f64>,
    authors: Vec<String>,
) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.add_series_book(&name, &title, position, authors)).await
}

#[tauri::command]
async fn remove_series_book(state: State<'_, AppLibrary>, name: String, key: String) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.remove_series_book(&name, &key)).await
}

#[tauri::command]
async fn approve_series_matches(
    state: State<'_, AppLibrary>,
    name: String,
    approvals: Vec<tbv_core::series::Approval>,
) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.approve_series_matches(&name, &approvals)).await
}

/// Approve on a page of many books: only the edit, nothing read back.
#[tauri::command]
async fn place_in_series(state: State<'_, AppLibrary>, name: String, approvals: Vec<tbv_core::series::Approval>) -> CommandResult<()> {
    with_library(state, move |library| library.place_in_series(&name, &approvals)).await
}

/// Deny on a page of many books: only the note, nothing read back.
#[tauri::command]
async fn deny_in_series(state: State<'_, AppLibrary>, name: String, book_ids: Vec<String>) -> CommandResult<()> {
    with_library(state, move |library| library.deny_in_series(&name, &book_ids)).await
}

/// What the book's saved series lists say about it, for Find details.
#[tauri::command]
async fn series_listings_of(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<Vec<tbv_core::series::BookListing>> {
    with_page_reader(state, true, move |library| library.series_listings_of(&book_id)).await
}

/// A few random books for Sanctum's Random shelf, in one quick read.
#[tauri::command]
async fn random_books(state: State<'_, AppLibrary>, count: usize, exclude: Vec<String>) -> CommandResult<Vec<tbv_core::model::BookPreview>> {
    with_page_reader(state, true, move |library| library.random_books(count, &exclude)).await
}

#[tauri::command]
async fn deny_series_matches(state: State<'_, AppLibrary>, name: String, book_ids: Vec<String>) -> CommandResult<tbv_core::series::SeriesReview> {
    with_library(state, move |library| library.deny_series_matches(&name, &book_ids)).await
}

#[tauri::command]
async fn home_status(app: tauri::AppHandle, home: State<'_, Arc<home::Home>>) -> CommandResult<home::HomeStatus> {
    let home = home.inner().clone();
    tauri::async_runtime::spawn_blocking(move || home.status(&app)).await.map_err(|e| e.to_string())
}

/// Turns "Use on your phone at home" on or off.
#[tauri::command]
async fn set_home(app: tauri::AppHandle, home: State<'_, Arc<home::Home>>, on: bool) -> CommandResult<home::HomeStatus> {
    let home = home.inner().clone();
    tauri::async_runtime::spawn_blocking(move || home.set(&app, on)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn new_home_code(app: tauri::AppHandle, home: State<'_, Arc<home::Home>>) -> CommandResult<home::HomeStatus> {
    let home = home.inner().clone();
    tauri::async_runtime::spawn_blocking(move || home.new_code(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn forget_home_phones(app: tauri::AppHandle, home: State<'_, Arc<home::Home>>) -> CommandResult<home::HomeStatus> {
    let home = home.inner().clone();
    tauri::async_runtime::spawn_blocking(move || home.forget_phones(&app)).await.map_err(|e| e.to_string())
}

fn localsend_inbox(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("LocalSend inbox"))
}

#[tauri::command]
async fn localsend_status(state: State<'_, AppLibrary>, localsend: State<'_, Arc<localsend::LocalSend>>) -> CommandResult<localsend::LocalSendStatus> {
    let (library, localsend) = (state.0.clone(), localsend.inner().clone());
    tauri::async_runtime::spawn_blocking(move || localsend.status(&library)).await.map_err(|e| e.to_string())
}

/// Switches receiving from LocalSend on or off.
#[tauri::command]
async fn set_localsend(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    localsend: State<'_, Arc<localsend::LocalSend>>,
    on: bool,
) -> CommandResult<localsend::LocalSendStatus> {
    let (library, imports, localsend) = (state.0.clone(), imports.inner().clone(), localsend.inner().clone());
    let inbox = localsend_inbox(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        localsend.set(&app, &library, &imports, inbox, on).map_err(|e| e.to_string())?;
        Ok(localsend.status(&library))
    })
    .await
    .map_err(|e| e.to_string())?
}

/// Accepts or turns down what someone is sending with LocalSend.
/// Every file sent with LocalSend this run, for the Imports page.
#[tauri::command(async)]
fn localsend_files(localsend: State<'_, Arc<localsend::LocalSend>>) -> Vec<tbv_core::localsend::SentFile> {
    localsend.rows()
}

#[tauri::command(async)]
fn clear_localsend_finished(app: tauri::AppHandle, localsend: State<'_, Arc<localsend::LocalSend>>) {
    localsend.clear_finished(&app);
}

#[tauri::command(async)]
fn answer_localsend(localsend: State<'_, Arc<localsend::LocalSend>>, session: String, accept: bool) {
    localsend.answer(&session, accept);
}

/// Devices nearby with LocalSend open, to send books to.
#[tauri::command]
async fn localsend_nearby(state: State<'_, AppLibrary>, localsend: State<'_, Arc<localsend::LocalSend>>) -> CommandResult<Vec<tbv_core::localsend::Nearby>> {
    let (library, localsend) = (state.0.clone(), localsend.inner().clone());
    tauri::async_runtime::spawn_blocking(move || localsend.nearby(&library)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

/// The device at an address LocalSend shows, typed in by hand.
#[tauri::command]
async fn localsend_device_at(localsend: State<'_, Arc<localsend::LocalSend>>, address: String) -> CommandResult<tbv_core::localsend::Nearby> {
    let localsend = localsend.inner().clone();
    tauri::async_runtime::spawn_blocking(move || localsend.device_at(&address)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string())
}

/// What sending with LocalSend did.
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct SentWithLocalSend {
    sent: usize,
    /// Books that couldn't go, and why.
    skipped: Vec<(String, String)>,
}

/// The details sent with books over Grimoire, as JSON for the offer. Another
/// TBV reads at most 4 MB of an offer, so covers stay behind once they'd go
/// past that, the biggest first; the series and edits always fit.
fn grimoire_details(library: &Mutex<Library>, ids: &[String]) -> Option<serde_json::Value> {
    const ROOM: usize = 3 * 1024 * 1024;
    let mut sent = {
        let library = library.lock().ok()?;
        let books = ids.iter().filter_map(|id| library.details_to_send(id).ok().map(|d| (id.clone(), d))).collect();
        tbv_core::sent::SentBooks { version: tbv_core::sent::VERSION, books }
    };
    let size = |sent: &tbv_core::sent::SentBooks| serde_json::to_vec(sent).map(|b| b.len()).unwrap_or(usize::MAX);
    while size(&sent) > ROOM {
        let biggest = sent
            .books
            .values_mut()
            .filter(|d| !d.covers.is_empty() || d.filled_cover.is_some())
            .max_by_key(|d| d.covers.iter().map(|c| c.picture.len()).sum::<usize>() + d.filled_cover.as_ref().map_or(0, String::len))?;
        biggest.covers.clear();
        biggest.filled_cover = None;
    }
    serde_json::to_value(&sent).ok()
}

/// Sends books to a device nearby with LocalSend. Cloud-only books are
/// fetched first; the library's own copies are only read. `collection`:
/// the name of the collection they're sent as, which another TBV makes
/// for them (embre, 27 December); other apps just get the files.
#[tauri::command]
async fn localsend_send(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    localsend: State<'_, Arc<localsend::LocalSend>>,
    device: tbv_core::localsend::Nearby,
    book_ids: Vec<String>,
    collection: Option<String>,
) -> CommandResult<SentWithLocalSend> {
    let stop = localsend.begin();
    let mut books = Vec::new();
    let mut sending_ids = Vec::new();
    let mut skipped = Vec::new();
    let total = book_ids.len();
    for (at, id) in book_ids.into_iter().enumerate() {
        if stop.load(std::sync::atomic::Ordering::SeqCst) {
            return Err("Sending was stopped.".into());
        }
        let library = state.0.clone();
        let look = id.clone();
        let title = tauri::async_runtime::spawn_blocking(move || library.lock().ok().and_then(|l| l.book_facts(&look).ok().flatten()).map(|f| f.title))
            .await
            .ok()
            .flatten()
            .unwrap_or_else(|| "A book".into());
        // A whole collection can take a while to get ready when its books
        // aren't downloaded here, so each one is shown as it's fetched.
        let _ = app.emit("localsend-sending", localsend::Sending { book: at + 1, books: total, title: title.clone(), bytes: 0, size: 0, getting: true });
        match outgoing(state.clone(), id.clone()).await {
            Ok(book) => {
                sending_ids.push(id.clone());
                books.push((book.title, tbv_core::localsend::ToSend { path: book.path, name: book.file_name, size: book.size }))
            }
            Err(e) => skipped.push((title, e)),
        }
    }
    if books.is_empty() {
        return Ok(SentWithLocalSend { sent: 0, skipped });
    }
    let (library, localsend) = (state.0.clone(), localsend.inner().clone());
    let to = device.alias.clone();
    let count = books.len();
    // To another TBV, each book's series, edits and covers go along, as they
    // do to Oathkin (embre, 3 December), and the collection they're sent as.
    // A book whose details can't be read still goes, with its file alone.
    let tbv = device.is_tbv();
    let details = if tbv {
        let ids: Vec<String> = sending_ids;
        let library = library.clone();
        tauri::async_runtime::spawn_blocking(move || grimoire_details(&library, &ids)).await.ok().flatten()
    } else {
        None
    };
    let collection = collection.map(|c| c.trim().to_string()).filter(|c| tbv && !c.is_empty());
    let what = match (&collection, count) {
        (Some(name), _) => format!("Sharing {name} ({count} {}) with {to} in Grimoire", if count == 1 { "book" } else { "books" }),
        (None, 1) => format!("Sharing 1 book with {to} in Grimoire"),
        (None, _) => format!("Sharing {count} books with {to} in Grimoire"),
    };
    let sent = tauri::async_runtime::spawn_blocking(move || localsend.send(&app, &library, &device, &books, details, collection, stop)).await.map_err(|e| e.to_string())?.map_err(|e| e.to_string());
    crate::activity::note(what, sent.as_ref().err().cloned());
    Ok(SentWithLocalSend { sent: sent?, skipped })
}

#[tauri::command(async)]
fn localsend_stop_sending(localsend: State<'_, Arc<localsend::LocalSend>>) {
    localsend.stop_sending();
}

/// Where a book's file is on this computer, for "Find on device".
#[tauri::command]
async fn book_file_places(state: State<'_, AppLibrary>, book_id: String) -> CommandResult<sync::BookFilePlaces> {
    let library = state.0.clone();
    tauri::async_runtime::spawn_blocking(move || sync::book_file_places(&library, &book_id))
        .await
        .map_err(|e| e.to_string())?
        .map_err(|e| e.to_string())
}

/// Opens File Explorer at a file or folder TBV keeps.
#[tauri::command]
fn show_folder(path: String) -> CommandResult<()> {
    tauri_plugin_opener::reveal_item_in_dir(path).map_err(|e| e.to_string())
}

/// Asks for a folder in the iPhone's Files app (the iCloud Drive library
/// folder). TBV can open it again after a restart. None if cancelled.
#[tauri::command]
async fn ios_pick_folder() -> CommandResult<Option<String>> {
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(tauri_plugin_tbv_ios::pick_folder).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    Err("Choosing a folder this way only works on iPhone.".into())
}

/// Asks for files in the iPhone's Files app, copied into TBV's own folder so
/// they're there to import. Empty if cancelled.
#[tauri::command]
async fn ios_pick_files(keep: Option<bool>) -> CommandResult<Vec<String>> {
    #[cfg(target_os = "ios")]
    {
        let keep = keep.unwrap_or(false);
        tauri::async_runtime::spawn_blocking(move || tauri_plugin_tbv_ios::pick_files(keep)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = keep;
        Err("Choosing files this way only works on iPhone.".into())
    }
}

/// A picture from Photos on iPhone and iPad; None if cancelled.
#[tauri::command]
async fn ios_pick_photo() -> CommandResult<Option<String>> {
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(tauri_plugin_tbv_ios::pick_photo).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    Err("Choosing from Photos only works on iPhone and iPad.".into())
}

/// Scan QR code on iPhone and iPad: what the code says; None if cancelled.
#[tauri::command]
async fn ios_scan_code() -> CommandResult<Option<String>> {
    #[cfg(target_os = "ios")]
    {
        tauri::async_runtime::spawn_blocking(tauri_plugin_tbv_ios::scan_code).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(target_os = "ios"))]
    Err("Scanning a QR code only works on iPhone and iPad.".into())
}

/// A file chosen in the page's own picker (on Android), copied into TBV's
/// folder so it can be imported or read again. Gives where it is. `keep`
/// files (a key file) stay; others go with the cache.
#[tauri::command]
async fn keep_picked_file(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> CommandResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err("expected the file".into());
    };
    let header = |name: &str| request.headers().get(name).and_then(|v| v.to_str().ok()).map(writing::percent_decode);
    let name = header("file-name").unwrap_or_default();
    let name = std::path::Path::new(&name).file_name().and_then(|n| n.to_str()).filter(|n| !n.starts_with('.')).unwrap_or("Picked file").to_string();
    let base = if header("keep").as_deref() == Some("1") { app.path().app_data_dir().map(|d| d.join("Picked files")) } else { app.path().app_cache_dir().map(|d| d.join("Picked")) };
    let dir = base.map_err(|e| e.to_string())?.join(uuid::Uuid::new_v4().to_string());
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let path = dir.join(name);
        std::fs::write(&path, bytes).map_err(|e| e.to_string())?;
        Ok(path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // iOS wants background tasks booked before the app has opened.
    #[cfg(target_os = "ios")]
    tauri_plugin_tbv_ios::register_background_tasks();
    let builder = tauri::Builder::default();
    // First, so a second copy stops before doing anything (embre, 2 December):
    // opening TBV again brings the running one forward instead.
    #[cfg(windows)]
    tray::let_running_copy_come_forward();
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, args, _cwd| tray::opened_again(app, &args)));
    let builder = builder
        .plugin(tauri_plugin_dialog::init())
        // Its own click catcher is off: it ran in Discover's pages too, where the
        // opener isn't allowed, so every link that opens a new tab did nothing.
        // TBV's own screens send outside links on themselves (src/lib/outsideLinks.ts).
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build());
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    let builder = builder.plugin(tauri_plugin_updater::Builder::new().build()).manage(updates::Found::default());
    #[cfg(target_os = "ios")]
    let builder = builder.plugin(tauri_plugin_tbv_ios::init());
    builder
        .register_asynchronous_uri_scheme_protocol("tbvaudio", audio::serve)
        .register_asynchronous_uri_scheme_protocol("tbvvideo", video_proxy::serve)
        .setup(|app| {
            // The main window (on a computer hidden behind the splash card until its first screen is drawn).
            splash::open(app)?;
            // Back into the folders chosen on the Mac (the sandbox), before anything reads them.
            folder_access::reopen(app.handle());
            // iCloud on iPhone keeps only stand-ins for files until asked.
            #[cfg(target_os = "ios")]
            tbv_core::sync::files::set_fetcher(tauri_plugin_tbv_ios::fetch);
            #[cfg(target_os = "ios")]
            tbv_core::sync::files::set_refresher(tauri_plugin_tbv_ios::refresh);
            // Whether a synced folder's cloud app has uploaded a file (sync step 2).
            #[cfg(target_os = "ios")]
            tbv_core::sync::files::set_upload_checker(ios_upload_states);
            #[cfg(target_os = "ios")]
            tbv_core::sync::files::set_upload_detailer(tauri_plugin_tbv_ios::upload_details);
            #[cfg(windows)]
            tbv_core::sync::files::set_upload_checker(cloud_uploads::upload_states);
            // An iPad says it's an iPad, not an iPhone.
            #[cfg(target_os = "ios")]
            std::thread::spawn(|| {
                if let Some(kind) = tauri_plugin_tbv_ios::device_kind() {
                    tbv_core::profile::set_device_kind(&kind);
                }
            });
            let data_dir = app.path().app_data_dir()?;
            let cache_dir = app.path().app_cache_dir()?;
            // Before anything else, so whatever goes wrong is written down (embre, 2 December).
            errlog::start(&data_dir, &app.package_info().version.to_string());
            // Whether the last update went in (and not to try a failed one again by itself).
            #[cfg(not(any(target_os = "ios", target_os = "android")))]
            updates::note_opening(app.handle());
            #[cfg(not(any(target_os = "ios", target_os = "android")))]
            updates::test_run(app.handle());
            // Discover's shared block lists, kept fresh in the background (Android has no browser yet).
            #[cfg(not(target_os = "android"))]
            blocklists::start(cache_dir.join("Block lists"));
            let library = Arc::new(Mutex::new(Library::open(LibraryPaths::new(&data_dir, &cache_dir))?));
            // TBV installed again: the same place in sync, name and sign-ins as before.
            if let Ok(l) = library.lock() {
                if remember::bring_back(&l) {
                    WELCOMED_BACK.store(true, std::sync::atomic::Ordering::Relaxed);
                }
            }
            remember::keep(library.clone());
            // Audiobooks and ebooks already here find their other half.
            let linking = library.clone();
            std::thread::spawn(move || {
                if let Ok(library) = linking.lock() {
                    let _ = library.auto_link_audiobooks();
                }
            });
            // Audio from before Resonance's tabs is sorted once, in the
            // background: a moment after starting, one item at a time.
            let rechecking = library.clone();
            let telling = app.handle().clone();
            std::thread::spawn(move || {
                std::thread::sleep(std::time::Duration::from_secs(20));
                let waiting = match rechecking.lock() {
                    Ok(library) => library.audio_recheck_list().unwrap_or_default(),
                    Err(_) => return,
                };
                if waiting.is_empty() {
                    return;
                }
                for (id, path, format) in waiting {
                    if let Ok(metadata) = tbv_core::formats::read_metadata(&path, &format) {
                        if let Ok(library) = rechecking.lock() {
                            let _ = library.apply_audio_recheck(&id, &metadata);
                        }
                    }
                    std::thread::sleep(std::time::Duration::from_millis(40));
                }
                if let Ok(library) = rechecking.lock() {
                    let _ = library.finish_audio_recheck();
                }
                let _ = telling.emit("library-changed", ());
            });
            // Sorting suggestions (no AI): the rules over the library, then a
            // few series' lists online for missing numbers, in the background.
            suggest::start(library.clone(), app.handle().clone());
            // A phone keeps room: books fetched just to open go after a
            // while unopened, and covers share a set amount of room.
            #[cfg(mobile)]
            {
                let tidying = library.clone();
                std::thread::spawn(move || {
                    let days = tidying.lock().ok().map(|library| {
                        let _ = library.adopt_cover_cache();
                        library.sync_options().map(|o| o.phone_keep_days).unwrap_or(0)
                    });
                    if let Some(days) = days.filter(|d| *d > 0) {
                        let old = tidying.lock().ok().and_then(|library| library.old_visits(days).ok()).unwrap_or_default();
                        let _ = sync::check_before_removing(&tidying, &old);
                        if let Ok(library) = tidying.lock() {
                            let _ = library.drop_old_visits(days);
                        }
                    }
                });
            }
            // Offload inactive (embre, 2 December): a little after opening, then every
            // few hours, idle downloads go when the switch is on. Each pass is short.
            {
                let offloading = library.clone();
                let telling = app.handle().clone();
                std::thread::spawn(move || {
                    std::thread::sleep(std::time::Duration::from_secs(120));
                    loop {
                        let due = offloading.lock().ok().and_then(|library| library.offload_if_on_candidates().ok()).unwrap_or_default();
                        let _ = sync::check_before_removing(&offloading, &due);
                        let done = offloading.lock().ok().and_then(|library| library.offload_if_on().ok());
                        if done.is_some_and(|d| d.count > 0) {
                            let _ = telling.emit("library-changed", ());
                        }
                        std::thread::sleep(std::time::Duration::from_secs(6 * 60 * 60));
                    }
                });
            }
            let worker = Arc::new(sync::SyncWorker::start(app.handle().clone(), library.clone()));
            #[cfg(desktop)]
            folder_watch::start(library.clone(), worker.clone());
            cloud_watch::start(library.clone(), worker.clone());
            #[cfg(target_os = "ios")]
            background_sync::ready(worker.clone());
            app.manage(worker);
            #[cfg(desktop)]
            app.manage(menu_popup::Showing::default());
            // Paired books and audiobooks lined up word by word, in the background.
            lining::start(app.handle(), library.clone(), data_dir.clone());
            // Reuse a bounded set of read-only connections to the same WAL database.
            let readers = library.lock().ok().map(|main| {
                (0..3).filter_map(|_| main.open_reader().ok()).collect()
            }).unwrap_or_default();
            app.manage(AppLibrary(library, Arc::new(read_pool::ReadPool::new(readers))));
            // Nexus's Downloads list, one record per download, kept in the library.
            downloads::start(app.handle());
            app.manage(Arc::new(hardcover::Sends::default()));
            let imports = Arc::new(imports::Imports::default());
            app.manage(imports.clone());
            app.manage(Arc::new(moving::Mover::default()));
            // Files from servers that were coming down, or waiting to be
            // added, when TBV last closed carry on where they were.
            let server_imports = Arc::new(servers::ServerImports::open(&tbv_core::servers::downloads_dir(&data_dir)));
            app.manage(server_imports.clone());
            let library = app.state::<AppLibrary>().0.clone();
            server_imports.resume(app.handle(), &library, &imports);
            let receiving = Arc::new(localsend::LocalSend::default());
            app.manage(receiving.clone());
            // iPhones and iPads take books with Grimoire too, while TBV is open.
            receiving.start(app.handle(), &library, &imports, data_dir.join("LocalSend inbox"));
            #[cfg(mobile)]
            browser::listen(app.handle().clone());
            // A book half brought down from a catalog when TBV closed isn't kept.
            let _ = std::fs::remove_dir_all(writing::downloads_dir(&data_dir));
            let home = Arc::new(home::Home::default());
            app.manage(home.clone());
            #[cfg(desktop)]
            home.resume(app.handle());
            // Books shared from another app while TBV was starting.
            shared::ready(app.handle(), &data_dir);
            // And books from TBV's own share-sheet add-on, now and each time
            // TBV comes back on screen, when iCloud's changes are read too.
            #[cfg(any(target_os = "ios", target_os = "macos"))]
            {
                let app = app.handle().clone();
                std::thread::spawn(move || shared::check(&app));
            }
            #[cfg(target_os = "ios")]
            cloud_events::listen(app.handle().clone());
            // New Kobo books come in by themselves while signed in here.
            app.manage(Arc::new(kobo::Kobo::default()));
            kobo::start_looking(app.handle());
            locks::start_looking(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            downloads::downloads_list,
            downloads::download_update,
            downloads::downloads_remove,
            downloads::downloads_adopt,
            widgets::widget_links,
            widgets::widget_refresh,
            native_read_aloud,
            look_up::look_up_word,
            look_up::translate_text,
            look_up::apple_translate_ready,
            look_up::apple_translate,
            translate::ai_providers,
            translate::ai_setup,
            translate::save_ai_setup,
            translate::forget_ai_setup,
            translate::ai_models,
            translate::ai_translate,
            translate::save_translation,
            translate::translation_section,
            translate::translated_sections,
            translate::book_translations,
            suggest::suggestions,
            suggest::suggestion_count,
            suggest::answer_suggestions,
            suggest::look_for_suggestions,
            ios_pick_folder,
            folder_access::keep_folder_access,
            ios_pick_files,
            ios_pick_photo,
            ios_scan_code,
            keep_picked_file,
            browser::browser_show,
            browser::browser_place,
            browser::browser_layout,
            browser::browser_hide,
            browser::browser_act,
            browser::browser_clear,
            browser::browser_find,
            browser::browser_protect,
            browser::browser_search_name,
            browser::browser_read,
            browser::browser_log_stuck,
            browser::browser_pip,
            browser::browser_video,
            browser::browser_keep_playing,
            browser::browser_tab_keys,
            browser::browser_form_memory,
            browser::browser_clear_forms,
            browser::browser_cancel_download,
            browser::browser_download_status,
            browser::browser_download_progress,
            browser::browser_fetch_picture,
            browser::browser_zoom,
            browser::browser_desktop_sites,
            browser::browser_clear_site,
            browser::browser_share,
            browser::share_text,
            browser::share_book_files,
            browser::send_to_friend,
            browser::check_deliveries,
            browser::swear_oath,
            browser::check_oaths,
            browser::answer_oath,
            browser::browser_open_app,
            browser::browser_travelled,
            browser::browser_report,
            browser::browser_history,
            browser::put_browser_history,
            browser::remove_browser_history,
            browser::clear_browser_history,
            browser::trim_browser_history,
            browser::set_browser_open_tabs,
            browser::browser_other_tabs,
            browser::browser_sessions,
            browser::put_browser_session,
            browser::update_live_session,
            browser::remove_browser_session,
            browser::browser_add_download,
            browser::browser_keep_download,
            browser::browser_download_kind,
            browser::browser_temporary_downloads,
            browser::browser_discard_download,
            browser::download_web_book,
            browser::bookmarks,
            browser::add_bookmark,
            browser::quick_links,
            browser::add_quick_link,
            browser::update_quick_link,
            browser::remove_quick_link,
            browser::move_quick_link,
            browser::site_icon,
            browser::rename_bookmark,
            browser::edit_bookmark,
            browser::move_bookmark,
            browser::remove_bookmark,
            browser::bookmark_folders,
            browser::create_bookmark_folder,
            browser::rename_bookmark_folder,
            browser::delete_bookmark_folder,
            browser::move_bookmarks,
            browser::move_bookmark_folder,
            browser::sort_bookmark_folder,
            browser::remove_bookmarks,
            browser::undo_bookmarks,
            writing::catalogs,
            writing::save_catalog,
            writing::remove_catalog,
            writing::save_abs_server,
            writing::sign_out_abs_server,
            writing::catalog_feed,
            writing::catalog_search,
            writing::download_from_catalog,
            writing::writing_projects,
            writing::writing_project,
            writing::create_writing_project,
            writing::update_writing_details,
            writing::set_writing_export,
            writing::set_writing_cover,
            writing::set_writing_cover_bytes,
            writing::set_writing_chapter_role,
            writing::delete_writing_project,
            writing::record_writing_import,
            writing::keep_writing_source,
            writing::keep_writing_sound,
            writing::writing_sound,
            writing::writing_provenance,
            writing::delete_writing_source,
            writing::duplicate_writing_project,
            writing::add_writing_chapter,
            writing::save_writing_chapter,
            writing::order_writing_chapters,
            writing::delete_writing_chapter,
            writing::restore_writing_chapter,
            writing::writing_cover,
            writing::save_writing_epub,
            writing::save_writing_draft,
            writing::writing_drafts,
            writing::delete_writing_draft,
            writing::restore_writing_draft,
            writing::set_writing_cover_page,
            writing::set_writing_chapter_part,
            writing::add_writing_section,
            writing::set_writing_chapter_page,
            writing::custom_themes,
            writing::save_custom_theme,
            writing::remove_custom_theme,
            writing::reading_history,
            writing::undated_finished,
            writing::unmark_undated_finished,
            writing::forget_reading,
            writing::rate_in_history,
            writing::mark_suggestion,
            get_home,
            owned_titles,
            owned_or_owned_series,
            sanctum_links,
            reading_goal,
            set_reading_goal,
            kept_lists,
            set_kept_list,
            heat_counters,
            add_sanctum_link,
            update_sanctum_link,
            set_sanctum_link_picture_file,
            remove_sanctum_link,
            move_sanctum_link,
            all_tags,
            detail_suggestions,
            author_books,
            person_books,
            set_book_person,
            set_pen_names,
            author_name,
            set_author_name,
            author_filter,
            add_tag,
            remove_tag,
            set_book_tags,
            delete_book,
            remove_download,
            offload_inactive,
            download_sizes,
            deleted_books,
            restore_deleted,
            delete_now,
            delete_bin_all,
            forget_deleted,
            allow_blocked_once,
            errlog::log_error,
            errlog::log_file,
            errlog::heat_log,
            forget_deleted_many,
            hidden::set_hidden,
            hidden::hidden_count,
            hidden::hidden_lock,
            hidden::set_hidden_lock,
            hidden::device_unlock_kind,
            hidden::device_unlock,
            hidden::series_here,
            alike::find_alike,
            alike::keep_out_of_alike,
            alike::kept_out_of_alike,
            alike::include_in_alike,
            alike::kept_out_books,
            alike::ignore_alike,
            alike::alike_ignored,
            alike::unignore_alike,
            alike::series_list_online,
            save_copies,
            merge_reading,
            keep_together,
            keep_apart,
            book_files,
            find_duplicates,
            find_series_books,
            watch_author_books,
            suggest_hardcover_books,
            watch_find_book,
            watch_in_library,
            prepare_stream,
            abs_stream::server_audiobook,
            abs_stream::server_listening,
            print::print_book,
            copycheck::copy_check,
            copycheck::copy_check_stop,
            print::print_job,
            print::print_laid_out,
            lining::lining_up_status,
            lining::lining_up_pause,
            lining::lining_up_paused,
            lining::lining_up_pause_after,
            lining::lining_up_wake,
            lining::save_book_words,
            lining::speech_models,
            lining::remove_speech_models,
            read_along_timing,
            save_read_along_timing,
            read_along_pieces,
            save_read_along_piece,
            clear_read_along_pieces,
            read_along_pairs,
            set_read_along_queued,
            order_read_along_queue,
            home_status,
            set_home,
            new_home_code,
            forget_home_phones,
            series_review,
            series_news_review,
            series_suggestions,
            match_imported_series_listings,
            hide_series_book,
            remove_listed_series_book,
            favourite_series,
            set_series_favourite,
            top_favourites,
            set_top_favourite,
            mark_series_book_read,
            link_series_book,
            add_series_book,
            remove_series_book,
            approve_series_matches,
            deny_series_matches,
            place_in_series,
            deny_in_series,
            random_books,
            series_listings_of,
            dismiss_duplicates,
            share_best_cover,
            book_details,
            edit_details,
            reset_details,
            save_fetched,
            page_picture,
            queue_imports,
            import_queue,
            import_again,
            take_pdf_covers,
            cancel_imports,
            clear_finished_imports,
            export_goodreads,
            hardcover_status,
            hardcover_set_sending,
            hardcover_sign_in,
            cloud_sign_in,
            updates::update_check,
            updates::update_install,
            updates::update_saved,
            cloud_services,
            license_status,
            license_buy,
            license_restore,
            license_unlock,
            license_activate,
            hardcover_sign_out,
            kobo::kobo_status,
            kobo::kobo_begin_sign_in,
            kobo::kobo_open_activate,
            kobo::kobo_finish_sign_in,
            kobo::kobo_cancel_sign_in,
            kobo::kobo_sign_out,
            kobo::kobo_check_now,
            kobo::kobo_stop,
            kobo::kobo_locked_books,
            locks::adobe_locked_books,
            canva_status,
            canva_sign_in,
            canva_sign_out,
            canva_new_design,
            canva_design,
            canva_import,
            canva_import_file,
            canva_export,
            canva_open,
            hardcover_send_all,
            book_text,
            fill_cover,
            fetch_cover,
            book_covers,
            add_book_cover_file,
            add_online_book_cover,
            add_book_cover_picture,
            choose_book_cover,
            rename_book_cover,
            remove_book_cover,
            keep_cover_from,
            set_omnibus_part_done,
            set_omnibus_part_rating,
            set_omnibus_part_start,
            omnibus_contents,
            omnibus_reached,
            fill_omnibus_covers,
            audiobook,
            save_listening,
            add_time,
            time_spent,
            link_ebook,
            audiobook_for_ebook,
            set_book_status,
            get_library,
            get_collections,
            set_favorite,
            set_pinned,
            set_audio_type,
            archive_series_pins,
            set_archive_series_pin,
            resonance_series_pins,
            set_resonance_series_pin,
            set_want_to_read,
            set_phone_wanted,
            set_rating,
            import_goodreads,
            import_kindle,
            kindle_review,
            apply_kindle,
            kindle_summary,
            kindle_missing,
            match_kindle_manually,
            set_kindle_removed,
            get_profile,
            set_avatar,
            clear_avatar,
            set_account_name,
            friends,
            save_friend,
            remove_friend,
            set_device_name,
            supported_formats,
            quit_app,
            open_book,
            reader_book,
            check_book_file,
            book_file_places,
            read_book_file,
            save_position,
            get_annotations,
            save_annotation,
            delete_annotation,
            backup_book,
            set_backup_book,
            get_setting,
            set_setting,
            get_collections_overview,
            note_downloads,
            get_collection,
            create_collection,
            count_rule_matches,
            update_collection,
            delete_collection,
            set_collection_picture,
            set_collection_picture_file,
            add_to_collection,
            merge_collections,
            remove_from_collection,
            move_collection,
            move_in_collection,
            collections_for_book,
            get_notes,
            save_book_note,
            save_personal_note,
            set_note_pinned,
            set_note_tags,
            set_note_project,
            set_annotation_note,
            delete_note,
            library_info,
            export_library,
            export_notes_markdown,
            export_notes_archive,
            create_backup,
            restore_backup,
            cover_accent,
            show_folder,
            sync_overview,
            sync_now,
            sync_soon,
            #[cfg(desktop)]
            menu_popup::menu_popup_open,
            #[cfg(desktop)]
            menu_popup::menu_popup_request,
            #[cfg(desktop)]
            menu_popup::menu_popup_fit,
            #[cfg(desktop)]
            menu_popup::menu_popup_choose,
            splash::startup_progress,
            splash::startup_done,
            splash::startup_painted,
            splash::splash_finished,
            tray::set_close_to_tray,
            tray::set_start_with_windows,
            tray::start_with_windows,
            sync_sign_in,
            sync_sign_out,
            set_supabase_project,
            set_sync_provider,
            would_restart_sync,
            set_also_sync,
            sync_activity,
            clear_sync_changes,
            retry_sync_file,
            suggest_sync_folder,
            welcomed_back,
            resolve_sync_conflict,
            download_book,
            stop_download,
            book_locations,
            keep_download,
            cover_on_view,
            plan_tidy_cloud,
            tidy_cloud,
            supabase_usage,
            device_space,
            cloud_space,
            supabase_contents,
            book_places,
            remove_supabase_files,
            list_ereaders,
            eject_ereader,
            copy_to_ereader,
            kindle_email_settings,
            save_kindle_email,
            forget_kindle_email,
            send_to_kindle,
            send_kindle_test,
            move_status,
            move_sign_in,
            move_sign_out,
            start_move,
            retry_move,
            cancel_move,
            clear_move,
            list_servers,
            save_server,
            remove_server,
            trust_server_key,
            test_server,
            browse_server,
            download_from_server,
            server_queue,
            server_queue_page,
            retry_server_file,
            remove_server_file,
            cancel_server_queue,
            clear_server_finished,
            set_server_connections,
            search_details_more,
            localsend_status,
            set_localsend,
            answer_localsend,
            localsend_nearby,
            localsend_device_at,
            localsend_send,
            localsend_stop_sending,
            localsend_files,
            clear_localsend_finished,
        ])
        // Alt+F4 or closing from the taskbar ends the app the same way. The
        // page gets a moment to save the reading position first; then ratings
        // on their way to Hardcover and the last sync get their chance, and
        // the app quits regardless after that.
        // Only the main window ends it: closing the hidden print window
        // after a PDF is saved once quit the whole app (embre, 3 November).
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            // Its size and place, kept for next time (embre, 1 December).
            #[cfg(desktop)]
            if matches!(event, tauri::WindowEvent::Resized(_) | tauri::WindowEvent::Moved(_)) {
                window_place::note(window);
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                #[cfg(desktop)]
                window_place::keep(window.app_handle());
                api.prevent_close();
                // Close to system tray (embre, 28 November): the window hides, and TBV keeps running.
                if tray::hides_on_close() {
                    let _ = window.hide();
                    return;
                }
                #[cfg(windows)]
                windows_quit::request(window);
                #[cfg(not(windows))]
                {
                    let _ = window.emit("tbv://quit-requested", ());
                    let app = window.app_handle().clone();
                    std::thread::spawn(move || {
                        std::thread::sleep(Duration::from_secs(2));
                        for window in app.webview_windows().values() {
                            let _ = window.hide();
                        }
                        let sends = app.try_state::<Arc<hardcover::Sends>>().map(|s| s.inner().clone());
                        let ratings = std::thread::spawn(move || {
                            if let Some(sends) = sends {
                                sends.finish(Duration::from_secs(5));
                            }
                        });
                        if let Some(worker) = app.try_state::<Arc<sync::SyncWorker>>() {
                            worker.finish(Duration::from_secs(8));
                        }
                        let _ = ratings.join();
                        app.exit(0);
                    });
                }
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running The Bound Vigil")
        .run(|_app, _event| {
            // Every way TBV ends, in the error log.
            match &_event {
                tauri::RunEvent::ExitRequested { code, .. } => errlog::write("close", &format!("exit requested (code {code:?})")),
                tauri::RunEvent::Exit => errlog::write("close", "TBV ended"),
                _ => {}
            }
            // A book shared to TBV from another app, on iPhone and iPad.
            #[cfg(target_os = "ios")]
            if let tauri::RunEvent::Opened { urls } = &_event {
                widgets::opened(_app, urls);
                shared::opened(_app, urls);
            }
        });
}

/// iCloud's answer on iPhone for each file (see the plugin's `upload_states`).
#[cfg(target_os = "ios")]
fn ios_upload_states(paths: &[std::path::PathBuf]) -> Vec<tbv_core::sync::files::UploadState> {
    use tbv_core::sync::files::UploadState;
    match tauri_plugin_tbv_ios::upload_states(paths) {
        Some(states) => states
            .iter()
            .map(|s| match s.as_str() {
                "uploaded" => UploadState::Uploaded,
                "waiting" => UploadState::Waiting,
                "notCloud" => UploadState::NotCloud,
                _ => UploadState::Unknown,
            })
            .collect(),
        None => vec![UploadState::Unknown; paths.len()],
    }
}
