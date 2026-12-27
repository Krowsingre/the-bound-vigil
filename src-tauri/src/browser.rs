//! Discover: the browser's web pages in tabs, books brought down from any
//! web address (the Bible), and bookmarks.
//!
//! Each tab's page shows in a web view of its own laid over Discover's
//! space; only the tab in front is shown. Sites there are never TBV's own
//! pages, so they can't call TBV's commands or reach the library. On the
//! computer each tab is a view in TBV's window; on iPhone and iPad it's
//! Apple's web view, from the Swift plugin. Either way what the pages do
//! (where they are, what they bring down, a link that wants a new tab)
//! reaches TBV's page as "browser-event".

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

static STAGING_IN_USE: Mutex<Vec<String>> = Mutex::new(Vec::new());
static FINISHED_TRANSFERS: Mutex<std::collections::VecDeque<serde_json::Value>> = Mutex::new(std::collections::VecDeque::new());

fn remember_transfer(event: &serde_json::Value) {
    if !matches!(event.get("kind").and_then(serde_json::Value::as_str), Some("download" | "downloadImport")) {
        return;
    }
    if let Ok(mut finished) = FINISHED_TRANSFERS.lock() {
        finished.push_back(event.clone());
        if finished.len() > 100 {
            finished.pop_front();
        }
    }
}

/// A download's address written as Tauri writes it (parsed, then printed), so
/// WebView2's own copy of it and Tauri's are the same key.
#[cfg_attr(not(windows), allow(dead_code))]
fn download_address(raw: &str) -> String {
    tauri::Url::parse(raw).map(|url| url.to_string()).unwrap_or_else(|_| raw.to_string())
}

#[derive(Serialize)]
pub struct DownloadStatus {
    active: Vec<String>,
    finished: Vec<serde_json::Value>,
}

/// Check saved in-progress transfers against the current native process.
#[tauri::command]
pub async fn browser_download_status(ids: Vec<String>) -> CommandResult<DownloadStatus> {
    #[allow(unused_mut)]
    let mut active = STAGING_IN_USE.lock().map_err(|e| e.to_string())?.clone();
    #[cfg(target_os = "ios")]
    active.extend(tauri_plugin_tbv_ios::browser_active_downloads().ok_or("Couldn't check for active downloads.")?);
    let finished = FINISHED_TRANSFERS.lock().map_err(|e| e.to_string())?.iter()
        .filter(|event| event.get("id").and_then(serde_json::Value::as_str)
            .is_some_and(|id| ids.iter().any(|requested| requested == id)))
        .cloned().collect();
    active.retain(|id| ids.contains(id));
    Ok(DownloadStatus { active, finished })
}

/// How far the web view's downloads have come, by tab and address (Windows).
type WebProgress = HashMap<(String, String), (u64, Option<u64>)>;
static WEB_PROGRESS: Mutex<Option<WebProgress>> = Mutex::new(None);

#[cfg_attr(not(windows), allow(dead_code))]
fn note_progress(key: (String, String), got: u64, whole: Option<u64>) {
    if let Ok(mut all) = WEB_PROGRESS.lock() {
        all.get_or_insert_with(HashMap::new).insert(key, (got, whole));
    }
}

#[cfg_attr(not(windows), allow(dead_code))]
fn forget_progress(key: &(String, String)) {
    if let Ok(mut all) = WEB_PROGRESS.lock() {
        if let Some(all) = all.as_mut() {
            all.remove(key);
        }
    }
}

/// How far one download has come: bytes so far, and the whole size when the site gave it.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DownloadProgress {
    id: String,
    received: u64,
    total: Option<u64>,
    /// Waiting for its turn (TBV's own downloads go three at a time).
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    waiting: bool,
}

/// How far each of these downloads has come, for the bars in Downloads.
/// Those with nothing to tell are left out.
#[tauri::command]
pub async fn browser_download_progress(app: tauri::AppHandle, ids: Vec<String>) -> CommandResult<Vec<DownloadProgress>> {
    let folder = downloads_dir(&app)?;
    #[cfg(target_os = "ios")]
    let folder = tauri_plugin_tbv_ios::browser_downloads_dir().unwrap_or(folder);
    #[cfg(target_os = "ios")]
    let native: Vec<DownloadProgress> = tauri::async_runtime::spawn_blocking(tauri_plugin_tbv_ios::browser_download_progress)
        .await
        .map_err(|e| e.to_string())?
        .into_iter()
        .map(|(id, received, total)| DownloadProgress { id, received, total, waiting: false })
        .collect();
    let mut found = Vec::new();
    let waiting = WAITING_TURN.lock().map(|w| w.clone()).unwrap_or_default();
    for id in ids {
        if waiting.contains(&id) {
            found.push(DownloadProgress { id, received: 0, total: None, waiting: true });
            continue;
        }
        // Fetched by TBV itself (when the page's own download failed, or the Bible).
        if let Some((received, total)) = tbv_core::opds::download_progress(&folder.join(&id)) {
            found.push(DownloadProgress { id, received, total, waiting: false });
            continue;
        }
        #[cfg(target_os = "ios")]
        if let Some(p) = native.iter().find(|p| p.id == id) {
            found.push(DownloadProgress { id, received: p.received, total: p.total, waiting: false });
            continue;
        }
        #[cfg(desktop)]
        if let Some(key) = view::download_key(&id) {
            if let Some((received, total)) = WEB_PROGRESS.lock().ok().and_then(|all| all.as_ref()?.get(&key).copied()) {
                found.push(DownloadProgress { id, received, total, waiting: false });
            }
        }
    }
    Ok(found)
}

pub(crate) struct DownloadHold(String);

impl DownloadHold {
    fn new(id: &str) -> CommandResult<Self> {
        let mut active = STAGING_IN_USE.lock().map_err(|e| e.to_string())?;
        if active.iter().any(|item| item.eq_ignore_ascii_case(id)) {
            return Err("That download is busy.".into());
        }
        active.push(id.to_owned());
        Ok(Self(id.to_owned()))
    }

    fn for_path(path: &Path) -> CommandResult<Self> {
        let id = path.parent().and_then(Path::file_name).and_then(|name| name.to_str())
            .ok_or("That isn't one of the browser's downloads.")?;
        Self::new(id)
    }
}

impl Drop for DownloadHold {
    fn drop(&mut self) {
        if let Ok(mut active) = STAGING_IN_USE.lock() {
            active.retain(|item| item != &self.0);
        }
    }
}

use serde::{Deserialize, Serialize};
use tauri::{Emitter, EventTarget, Manager, State};
use tbv_core::bookmarks::{Bookmark, BookmarkFolder, BookmarkUndo};
use tbv_core::browser_history::HistoryEntry;
use tbv_core::quick_links::QuickLink;

use crate::protection::Protection;
use crate::{with_reader, imports, with_library, AppLibrary, CommandResult};

/// Where the browser's downloads wait to be added or kept.
fn downloads_dir(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    Ok(app.path().app_data_dir().map_err(|e| e.to_string())?.join("Browser downloads"))
}

/// The space Discover keeps for pages, in the window's points.
#[derive(Debug, Clone, Copy, Deserialize)]
pub struct Frame {
    x: f64,
    y: f64,
    width: f64,
    height: f64,
}

#[derive(Debug, Deserialize)]
pub struct BrowserPane {
    tab: String,
    frame: Frame,
    #[cfg(desktop)]
    #[serde(default, rename = "leftScrollbar")]
    left_scrollbar: bool,
}

/// Something a tab did, for TBV's page.
#[derive(Debug, Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
#[cfg_attr(mobile, allow(dead_code))]
pub(crate) enum Event {
    Focus { tab: String },
    /// The page it's on, and whether it's still loading.
    #[serde(rename_all = "camelCase")]
    Page { tab: String, url: String, title: Option<String>, loading: bool },
    /// A file started coming down.
    #[serde(rename_all = "camelCase")]
    DownloadStart { tab: String, id: String, name: String, url: String },
    #[serde(rename_all = "camelCase")]
    DirectDownloadStart { id: String, name: String, url: String, source_url: Option<String>, tab: Option<String> },
    /// How adding a download went. `in_archive`: left out as a copy of this
    /// book already in the Archive, until "Add anyway".
    #[serde(rename_all = "camelCase")]
    DownloadImport { id: String, book_id: Option<String>, error: Option<String>, in_archive: Option<String> },
    /// "Add anyway" on a download that was left out: being added again.
    #[serde(rename_all = "camelCase")]
    DownloadImportAgain { id: String },
    /// A file finished coming down (or failed, or was cancelled).
    #[serde(rename_all = "camelCase")]
    Download { tab: String, id: String, path: String, name: String, ok: bool, error: Option<String>, security_blocked: bool },
    /// A link that opens a new window: it opens in a new tab instead.
    /// `tab`: the new tab's page is made already, carrying the page's own
    /// request (a form's details, where it came from, its opener), as on iPhone.
    #[serde(rename_all = "camelCase")]
    NewTab {
        url: String,
        from: String,
        foreground: bool,
        #[serde(skip_serializing_if = "Option::is_none")]
        tab: Option<String>,
    },
    /// The page closed itself (window.close()). Told by Windows' web view.
    #[serde(rename_all = "camelCase")]
    #[cfg_attr(not(windows), allow(dead_code))]
    Closed { tab: String },
    /// The page couldn't open (no connection, no such site, a bad
    /// certificate): TBV shows its own page saying why, with Try again.
    #[serde(rename_all = "camelCase")]
    #[cfg_attr(not(windows), allow(dead_code))]
    Failed { tab: String, url: String, reason: String },
    /// A link for another app (mail, a phone number, an app's own link):
    /// TBV's page asks first, if chosen, then opens it with `browser_open_app`.
    #[serde(rename_all = "camelCase")]
    External { tab: String, url: String },
    #[cfg_attr(not(windows), allow(dead_code))]
    Redirect { tab: String, from: String, url: String, ask: bool },
    /// Chosen from a link's own menu (right-click, or holding it): `newTab`
    /// (open it in a new tab) or `addBook` (bring the book it links to into the library).
    #[serde(rename_all = "camelCase")]
    #[cfg_attr(not(windows), allow(dead_code))]
    Menu { tab: String, action: String, url: String },
    /// A tab shortcut pressed while a page has the keyboard, which keeps keys
    /// from reaching TBV's page on Windows: `newTab`, `closeTab`, `nextTab`,
    /// `previousTab`, `reopenTab`, `focusAddress`, or app/page Back and Forward.
    #[serde(rename_all = "camelCase")]
    #[cfg_attr(not(windows), allow(dead_code))]
    Key { tab: String, key: String },
    /// A page tried to open a new window or tab without a click, or to a
    /// site on the block lists (`listed`): it didn't open.
    #[serde(rename_all = "camelCase")]
    PopupBlocked { tab: String, url: String, listed: bool },
    /// The web view's own engine stopped or stopped answering: this tab's
    /// page (or, with `whole`, every tab's) is made again (embre, 5 December:
    /// pages stopped loading until TBV was restarted).
    #[serde(rename_all = "camelCase")]
    #[cfg_attr(not(windows), allow(dead_code))]
    Stuck { tab: String, whole: bool, why: String },
    /// The page was zoomed with Ctrl + mouse wheel: kept as the site's zoom.
    #[cfg_attr(not(windows), allow(dead_code))]
    Zoom { tab: String, zoom: f64 },
    /// Whether the tab's page is playing sound (or, muted, trying to): its
    /// tab shows a speaker that mutes it (Windows, Mac and iPad).
    #[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
    Sound { tab: String, playing: bool },
}

/// A page the tab went through, for the Back and Forward buttons' menus.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Visited {
    pub title: String,
    pub url: String,
    /// How many steps away it is, when pages between were left out of the list.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub step: Option<i64>,
}

/// The pages behind and ahead of the one a tab shows, nearest first.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Travelled {
    pub back: Vec<Visited>,
    pub forward: Vec<Visited>,
    /// False where the web view can't list its history (Mac desktop), so an
    /// empty list there says nothing about what's behind.
    #[serde(default)]
    pub known: bool,
}

/// TBV's own items for a link's menu: a new tab, and the library for a book file.
#[cfg_attr(not(windows), allow(dead_code))]
fn link_menu(url: &str) -> Vec<(&'static str, &'static str)> {
    let mut items = vec![("Open link in new tab", "newTab")];
    let path = tauri::Url::parse(url).map(|u| u.path().to_ascii_lowercase()).unwrap_or_default();
    let book = ["epub", "kepub", "pdf", "mobi", "azw", "azw3", "fb2", "cbz", "cbr", "djvu", "m4b", "mp3"];
    if path.rsplit_once('.').is_some_and(|(_, ext)| book.contains(&ext)) {
        items.push(("Add to TBV library", "addBook"));
    }
    items
}

/// What each tab's page did lately, as TBV saw it, for "Copy page report".
static REPORT: std::sync::Mutex<Option<std::collections::HashMap<String, std::collections::VecDeque<String>>>> = std::sync::Mutex::new(None);

/// Adds a line to a tab's page report (the newest 200 are kept).
#[cfg_attr(mobile, allow(dead_code))]
pub(crate) fn note(tab: &str, line: impl Into<String>) {
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() % 100_000_000).unwrap_or(0);
    if let Ok(mut all) = REPORT.lock() {
        let lines = all.get_or_insert_with(std::collections::HashMap::new).entry(tab.to_string()).or_default();
        lines.push_back(format!("{:>9.2}s {}", stamp as f64 / 1000.0, line.into()));
        while lines.len() > 200 {
            lines.pop_front();
        }
    }
}

/// A tab's page report, oldest first.
#[tauri::command]
pub async fn browser_report(tab: String) -> CommandResult<Vec<String>> {
    let tab = tab_name(&tab)?;
    Ok(REPORT.lock().ok().and_then(|all| all.as_ref()?.get(&tab).map(|l| l.iter().cloned().collect())).unwrap_or_default())
}

#[cfg_attr(mobile, allow(dead_code))]
pub(crate) fn tell(app: &tauri::AppHandle, event: Event) {
    if matches!(&event, Event::Download { .. } | Event::DownloadImport { .. }) {
        if let Ok(value) = serde_json::to_value(&event) { remember_transfer(&value); }
    }
    if matches!(&event, Event::DownloadStart { .. } | Event::DirectDownloadStart { .. } | Event::Download { .. } | Event::DownloadImport { .. } | Event::DownloadImportAgain { .. }) {
        if let Ok(value) = serde_json::to_value(&event) { crate::downloads::note(&value); }
    }
    let _ = app.emit_to(EventTarget::webview("main"), "browser-event", event);
}

/// Only web pages open in the browser.
fn web_url(url: &str) -> CommandResult<tauri::Url> {
    let parsed = tauri::Url::parse(url.trim()).map_err(|_| "That isn't a web address.".to_string())?;
    match parsed.scheme() {
        "http" | "https" => Ok(parsed),
        _ => Err("Only web addresses (http or https) open in the browser.".into()),
    }
}

/// Whether two addresses are on the same site: the same registrable domain (amazon.com and
/// www.amazon.com), whatever the scheme or subdomain. A redirect within one site never asks.
#[cfg_attr(not(any(windows, target_os = "macos")), allow(dead_code))]
fn same_site(a: &tauri::Url, b: &tauri::Url) -> bool {
    fn site(u: &tauri::Url) -> Option<String> {
        let host = u.host_str()?.trim_end_matches('.').to_ascii_lowercase();
        Some(psl::domain_str(&host).map(str::to_owned).unwrap_or(host))
    }
    matches!((site(a), site(b)), (Some(x), Some(y)) if x == y)
}

#[cfg(test)]
mod same_site_tests {
    use super::same_site;
    use tauri::Url;
    fn u(s: &str) -> Url {
        Url::parse(s).unwrap()
    }
    #[test]
    fn same_site_redirects() {
        assert!(same_site(&u("https://amazon.com/x"), &u("https://www.amazon.com/y")));
        assert!(same_site(&u("http://example.org/"), &u("https://example.org/")));
        assert!(same_site(&u("https://a.b.bbc.co.uk/"), &u("https://www.bbc.co.uk/")));
        assert!(!same_site(&u("https://amazon.com/"), &u("https://amazon.co.uk/")));
        assert!(!same_site(&u("https://foo.github.io/"), &u("https://bar.github.io/")));
        assert!(!same_site(&u("https://example.com/"), &u("https://evil.com/")));
    }
}

/// A tab's name, from TBV's page: letters, digits and dashes only.
fn tab_name(tab: &str) -> CommandResult<String> {
    if tab.is_empty() || tab.len() > 40 || !tab.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("That isn't one of the browser's tabs.".into());
    }
    Ok(tab.to_string())
}

#[cfg(desktop)]
mod view {
    use std::collections::{HashMap, HashSet};
    use std::sync::Mutex;
    use std::time::Duration;

    use tauri::webview::{DownloadEvent as Download, NewWindowResponse, PageLoadEvent, WebviewBuilder};
    use tauri::{LogicalPosition, LogicalSize, Manager, WebviewUrl};

    use super::{downloads_dir, tell, Event, Frame};
    use crate::protection::Protection;
    use crate::CommandResult;

    const PREFIX: &str = "browser-";

    /// The level chosen in Attune, and the sites it's lowered for.
    static PROTECTION: Mutex<Option<Protection>> = Mutex::new(None);
    /// The host of the page each tab shows, so a site's own requests aren't blocked.
    static SITES: Mutex<Option<HashMap<String, String>>> = Mutex::new(None);
    /// The tab in front.
    static ACTIVE: Mutex<Option<String>> = Mutex::new(None);
    /// A page showing something full screen (a video's full-screen button), and
    /// whether TBV's window was full screen already, to leave it that way after.
    static FULL_SCREEN: Mutex<Option<(String, bool)>> = Mutex::new(None);
    /// Where Discover last put the tabs it shows, to go back to after full screen.
    static PLACED: Mutex<Vec<(String, Frame)>> = Mutex::new(Vec::new());
    /// Downloads under way, by address: their id, where they're saved, and the tab.
    static SAVING: Mutex<Option<HashMap<(String, String), Saving>>> = Mutex::new(None);
    /// Downloads cancelled before they finished; what arrives is thrown away.
    static CANCELLED: Mutex<Option<HashSet<String>>> = Mutex::new(None);

    /// A download's id, where it's being saved, and its tab.
    type Saving = (String, std::path::PathBuf, String, super::DownloadHold);

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn protection() -> Protection {
        PROTECTION.lock().ok().and_then(|p| p.clone()).unwrap_or_default()
    }

    /// A page address for a site, for the block lists (which only need its host).
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn page_of(site: &str) -> String {
        if site.is_empty() { String::new() } else { format!("https://{site}/") }
    }

    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn site_of(tab: &str) -> String {
        SITES.lock().ok().and_then(|s| s.as_ref().and_then(|s| s.get(tab).cloned())).unwrap_or_default()
    }

    #[cfg(any(windows, target_os = "macos"))]
    static APP_NAVIGATIONS: Mutex<Option<HashMap<String, tauri::Url>>> = Mutex::new(None);

    #[cfg(any(windows, target_os = "macos"))]
    pub(super) fn consume_app_navigation(tab: &str, url: &tauri::Url) -> bool {
        APP_NAVIGATIONS.lock().ok().and_then(|mut pending| pending.as_mut()?.remove(tab))
            .is_some_and(|expected| expected == *url)
    }

    fn navigate(view: &tauri::Webview, tab: &str, url: tauri::Url) -> tauri::Result<()> {
        #[cfg(any(windows, target_os = "macos"))]
        if let Ok(mut pending) = APP_NAVIGATIONS.lock() {
            pending.get_or_insert_with(HashMap::new).insert(tab.to_owned(), url.clone());
        }
        let _ = tab;
        let result = view.navigate(url);
        #[cfg(any(windows, target_os = "macos"))]
        if result.is_err() {
            if let Ok(mut pending) = APP_NAVIGATIONS.lock() {
                if let Some(pending) = pending.as_mut() { pending.remove(tab); }
            }
        }
        result
    }

    /// Hides the parts of a page the block lists name (advert boxes and the
    /// like): the page's own rules, then the general ones that match its
    /// classes and ids. Once more a few seconds on, for parts that came late.
    #[cfg(windows)]
    fn hide_listed(view: &tauri::Webview, url: tauri::Url, again: bool) {
        if !matches!(url.scheme(), "http" | "https") {
            return;
        }
        let site = url.host_str().unwrap_or_default().to_ascii_lowercase();
        let level = protection().level_for(&site);
        if level == crate::protection::Level::Off {
            return;
        }
        let Some((css, general, exceptions)) = crate::blocklists::page_hiding(level, url.as_str()) else { return };
        let hide = |view: &tauri::Webview, css: &str| {
            if css.is_empty() {
                return;
            }
            let css = serde_json::to_string(css).unwrap_or_default();
            // A sheet of its own, which pages' content rules don't stop.
            let _ = view.eval(format!("(()=>{{try{{const s=new CSSStyleSheet();s.replaceSync({css});document.adoptedStyleSheets=[...document.adoptedStyleSheets,s]}}catch(e){{}}}})()"));
        };
        if again {
            hide(view, &css);
        }
        if general {
            let later = view.clone();
            let collect = "(()=>{const c=new Set(),i=new Set();for(const el of document.querySelectorAll('[class],[id]')){if(el.id)i.add(el.id);for(const k of el.classList)c.add(k);if(c.size>5000)break}return JSON.stringify({c:[...c],i:[...i]})})()";
            let _ = view.eval_with_callback(collect, move |answer| {
                let text = serde_json::from_str::<String>(&answer).unwrap_or_default();
                let found: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
                let list = |key: &str| -> Vec<String> { found[key].as_array().map(|a| a.iter().filter_map(|v| v.as_str().map(str::to_owned)).collect()).unwrap_or_default() };
                let css = crate::blocklists::general_hiding(level, &list("c"), &list("i"), &exceptions);
                hide(&later, &css);
            });
        }
        if again {
            let view = view.clone();
            std::thread::spawn(move || {
                std::thread::sleep(Duration::from_secs(3));
                if view.url().ok().as_ref() == Some(&url) {
                    hide_listed(&view, url, false);
                }
            });
        }
    }

    fn set_site(tab: &str, url: &tauri::Url) {
        if let (Ok(mut sites), Some(host)) = (SITES.lock(), url.host_str()) {
            sites.get_or_insert_with(HashMap::new).insert(tab.to_string(), host.to_ascii_lowercase());
        }
    }

    /// Windows' own tracking prevention is one setting shared by every tab, so
    /// it follows the tab in front: off while that tab's site has protection lowered.
    fn follow_front(app: &tauri::AppHandle) {
        #[cfg(windows)]
        if let Some(tab) = ACTIVE.lock().ok().and_then(|a| a.clone()) {
            if let Some(view) = app.get_webview(&label(&tab)) {
                super::windows::tracking(&view, protection().level_for(&site_of(&tab)));
            }
        }
        let _ = app;
    }

    pub(super) fn label(tab: &str) -> String {
        format!("{PREFIX}{tab}")
    }

    pub(super) fn tabs(app: &tauri::AppHandle) -> Vec<tauri::Webview> {
        app.webviews().into_iter().filter(|(l, _)| l.starts_with(PREFIX) && !l.starts_with("browser-popup-")).map(|(_, v)| v).collect()
    }

    /// The tab and address of the download with this id, while it comes down.
    pub fn download_key(id: &str) -> Option<(String, String)> {
        SAVING.lock().ok()?.as_ref()?.iter().find(|(_, (saving, ..))| saving == id).map(|(key, _)| key.clone())
    }

    fn track_download(downloads: &tauri::AppHandle, download_tab: &str, saves: &std::path::Path, event: Download<'_>) -> bool {
        match event {
            Download::Requested { url, destination } => {
                let address = url.to_string();
                let key = (download_tab.to_owned(), address.clone());
                if SAVING.lock().ok().is_some_and(|saving| saving.as_ref().is_some_and(|items| items.contains_key(&key))) {
                    crate::browser::note(download_tab, format!("download refused, already coming down: {address}"));
                    return false;
                }
                crate::browser::note(download_tab, format!("download starting: {address}"));
                let name = destination
                    .file_name()
                    .map(|n| n.to_string_lossy().into_owned())
                    .filter(|n| !n.is_empty())
                    .or_else(|| url.path_segments().and_then(|mut s| s.next_back()).map(str::to_string).filter(|n| !n.is_empty()))
                    .unwrap_or_else(|| "download".into());
                let id = tbv_core::ids::new_record_id();
                let Ok(hold) = super::DownloadHold::new(&id) else { return false };
                let folder = saves.join(&id);
                if let Err(error) = std::fs::create_dir_all(&folder) {
                    tell(downloads, Event::DownloadStart { tab: download_tab.to_owned(), id: id.clone(), name: name.clone(), url: address });
                    tell(downloads, Event::Download { tab: download_tab.to_owned(), id, name, path: String::new(), ok: false, error: Some(error.to_string()), security_blocked: false });
                    return false;
                }
                *destination = folder.join(&name);
                if let Ok(mut saving) = SAVING.lock() {
                    saving.get_or_insert_with(HashMap::new).insert(key, (id.clone(), destination.clone(), download_tab.to_owned(), hold));
                }
                tell(downloads, Event::DownloadStart { tab: download_tab.to_owned(), id, name, url: address });
            }
            Download::Finished { url, path, success } => {
                let key = (download_tab.to_owned(), url.to_string());
                crate::browser::note(download_tab, format!("download ended ({}): {url}", if success { "finished" } else { "failed" }));
                let kept = SAVING.lock().ok().and_then(|mut saving| {
                    let items = saving.as_mut()?;
                    let by_path = path.as_ref().and_then(|path| items.iter().find(|(_, (_, saved, _, _))| saved == path).map(|(key, _)| key.clone()));
                    items.remove(by_path.as_ref().unwrap_or(&key))
                });
                if let Some((id, saved, tab, hold)) = kept {
                    let folder = saved.parent().map(std::path::Path::to_path_buf);
                    let path = path.filter(|path| path.parent() == saved.parent()).unwrap_or(saved);
                    #[cfg(windows)]
                    let (error, security_blocked) = super::windows::finish_download(&tab, url.as_str(), success);
                    #[cfg(not(windows))]
                    let (error, security_blocked) = (None, false);
                    let cancelled = CANCELLED.lock().ok().is_some_and(|mut c| c.as_mut().is_some_and(|c| c.remove(&id)));
                    if cancelled {
                        if let Some(folder) = folder.as_ref() {
                            let _ = std::fs::remove_dir_all(folder);
                        }
                        return true;
                    }
                    let name = path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                    let ok = success && path.is_file();
                    if !ok {
                        if let Some(folder) = folder.as_ref() {
                            let _ = std::fs::remove_dir_all(folder);
                        }
                    }
                    let path = if ok { path.to_string_lossy().into_owned() } else { String::new() };
                    // The receiver can classify and import immediately after this event.
                    drop(hold);
                    tell(downloads, Event::Download { tab, id, path, name, ok, error, security_blocked });
                }
            }
            _ => {}
        }
        true
    }

    /// Run first on every page: stands in for blocked trackers' answers, and
    /// lets parts of a page be removed (browser_stand_ins.js, browser_page_tools.js).
    const STAND_INS: &str = super::PAGE_SCRIPTS;
    const LEFT_SCROLLBAR: &str = include_str!("browser_left_scrollbar.js");
    static SCROLLBAR_PANE: Mutex<Option<String>> = Mutex::new(None);

    fn place_scrollbar(view: &tauri::Webview, enabled: bool) {
        // Failure must not prevent Nexus from showing its normal page.
        let _ = view.eval(format!("({LEFT_SCROLLBAR})({enabled})"));
    }

    fn set_scrollbar_pane(app: &tauri::AppHandle, next: Option<String>) {
        let previous = {
            let Ok(mut pane) = SCROLLBAR_PANE.lock() else { return };
            if *pane == next { return; }
            std::mem::replace(&mut *pane, next.clone())
        };
        if let Some(view) = previous.and_then(|label| app.get_webview(&label)) {
            place_scrollbar(&view, false);
        }
        if let Some(view) = next.and_then(|label| app.get_webview(&label)) {
            place_scrollbar(&view, true);
        }
    }

    pub fn show(app: &tauri::AppHandle, tab: &str, url: Option<tauri::Url>, frame: Frame, protection: Option<Protection>, private: bool, background: bool) -> CommandResult<()> {
        make(app, tab, url, frame, protection, private, background, false)
    }

    /// Makes a tab's page for a page's own new window, left blank: the web
    /// engine fills it with the request the page made (see windows::adopt).
    #[cfg(windows)]
    pub(super) fn show_for_new_window(app: &tauri::AppHandle, tab: &str, frame: Frame, private: bool) -> CommandResult<()> {
        make(app, tab, None, frame, None, private, true, true)
    }

    #[allow(clippy::too_many_arguments)]
    fn make(app: &tauri::AppHandle, tab: &str, url: Option<tauri::Url>, frame: Frame, protection: Option<Protection>, private: bool, background: bool, blank: bool) -> CommandResult<()> {
        let _ = blank;
        if let Some(p) = protection {
            set_protection(app, p);
        }
        let x = if background { -10000.0 } else { frame.x };
        let (at, size) = (LogicalPosition::new(x, frame.y), LogicalSize::new(frame.width.max(1.0), frame.height.max(1.0)));
        if !background {
            if let Ok(mut active) = ACTIVE.lock() {
                *active = Some(tab.to_string());
            }
            placed(vec![(tab.to_string(), frame)]);
            if full_screen_tab().is_some_and(|full| full != tab) {
                leave_full_screen(app);
            }
            for other in tabs(app).into_iter().filter(|v| v.label() != label(tab)) {
                let _ = other.hide();
            }
        }
        if let Some(view) = app.get_webview(&label(tab)) {
            if !background && full_screen_tab().as_deref() != Some(tab) {
                view.set_position(at).map_err(|e| e.to_string())?;
                view.set_size(size).map_err(|e| e.to_string())?;
                view.show().map_err(|e| e.to_string())?;
            }
            if let Some(url) = url {
                set_site(tab, &url);
                navigate(&view, tab, url).map_err(|e| e.to_string())?;
            }
            follow_front(app);
            return Ok(());
        }
        let start = url.unwrap_or_else(|| tauri::Url::parse("about:blank").expect("a fixed address"));
        set_site(tab, &start);
        let window = app.get_window("main").ok_or("TBV's window isn't open.")?;
        let data = data_dir(app)?;
        let (pages, titles, windows, downloads, others) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());
        let (page_tab, title_tab, window_tab, download_tab, other_tab) = (tab.to_string(), tab.to_string(), tab.to_string(), tab.to_string(), tab.to_string());
        let saves = downloads_dir(app)?;
        let popup_saves = saves.clone();
        let popup_data = data.clone();
        #[cfg(any(windows, target_os = "macos"))]
        let initial = tauri::Url::parse("about:blank").expect("a fixed address");
        #[cfg(not(any(windows, target_os = "macos")))]
        let initial = start;
        let builder = WebviewBuilder::new(label(tab), WebviewUrl::External(initial))
            // Its own cookies, saved logins and storage, so clearing them leaves TBV's alone.
            .data_directory(data)
            // A private tab keeps nothing once it's closed.
            .incognito(private)
            // Buttons that wait on a blocked tracker still work.
            .initialization_script(STAND_INS)
            // The Mac's web view has no address box for links: TBV's own (Windows uses Edge's).
            .initialization_script(if cfg!(target_os = "macos") { super::LINK_HOVER } else { "" })
            // A Picture in picture button on videos, and keeping them playing
            // in the background when chosen, in embedded players too.
            .initialization_script_for_all_frames(super::all_frames_script())
            .on_page_load(move |page_view, payload| {
                if matches!(payload.event(), PageLoadEvent::Finished)
                    && SCROLLBAR_PANE.lock().ok().is_some_and(|pane| pane.as_deref() == Some(page_view.label()))
                {
                    place_scrollbar(&page_view, true);
                }
                super::note(&page_tab, format!("page {} {}", if matches!(payload.event(), PageLoadEvent::Started) { "started" } else { "finished" }, payload.url()));
                if matches!(payload.event(), PageLoadEvent::Started) {
                    set_site(&page_tab, payload.url());
                    follow_front(&pages);
                }
                #[cfg(windows)]
                if matches!(payload.event(), PageLoadEvent::Finished) {
                    hide_listed(&page_view, payload.url().clone(), true);
                }
                tell(
                    &pages,
                    Event::Page { tab: page_tab.clone(), url: payload.url().to_string(), title: None, loading: matches!(payload.event(), PageLoadEvent::Started) },
                );
            })
            .on_document_title_changed(move |view, title| {
                let url = view.url().map(|u| u.to_string()).unwrap_or_default();
                tell(&titles, Event::Page { tab: title_tab.clone(), url, title: Some(title), loading: false });
            })
            // Mail and other links that aren't web pages go to the computer's own
            // apps, once TBV's page has asked (if chosen).
            .on_navigation(move |url| {
                let web = matches!(url.scheme(), "http" | "https" | "about" | "blob" | "data");
                super::note(&other_tab, format!("going to {url}{}", if web { "" } else { " (not a web page: TBV didn't open it here)" }));
                if !web && super::app_link(url.as_str()) {
                    tell(&others, Event::External { tab: other_tab.clone(), url: url.to_string() });
                }
                web
            })
            .on_new_window(move |url, features| {
                super::note(&window_tab, format!("page asked for a new window: {url} (sized: {})", features.size().is_some()));
                // A pop-up to a site on the block lists never opens.
                let site = site_of(&window_tab);
                if self::protection().blocks(url.as_str(), &site, &page_of(&site), "popup") {
                    super::note(&window_tab, "  blocked: it goes to a site on the block lists");
                    #[cfg(windows)]
                    super::windows::let_go(&windows, window_tab.clone(), url.to_string());
                    tell(&windows, Event::PopupBlocked { tab: window_tab.clone(), url: url.to_string(), listed: true });
                    return NewWindowResponse::Deny;
                }
                // A window the page sized itself is a pop-up (usually a sign-in): it opens
                // as a small window of its own, still joined to the page, and closes when done.
                // A blob address also needs its opener; a fresh tab cannot recreate it.
                if features.size().is_some() || url.scheme() == "blob" {
                    let popup_tab = format!("popup-{}", tbv_core::ids::new_record_id());
                    let download_tab = popup_tab.clone();
                    let downloads = windows.clone();
                    let saves = popup_saves.clone();
                    let popup = tauri::WebviewWindowBuilder::new(
                        &windows,
                        label(&popup_tab),
                        WebviewUrl::External(tauri::Url::parse("about:blank").expect("a fixed address")),
                    )
                    .window_features(features)
                    // The same browser store as its page: Windows' web view won't
                    // join a pop-up to a page from another store (it just doesn't open).
                    .data_directory(popup_data.clone())
                    .incognito(private)
                    .initialization_script(STAND_INS)
                    .on_download(move |_, event| track_download(&downloads, &download_tab, &saves, event))
                    .title(url.host_str().unwrap_or("Sign in"))
                    .on_document_title_changed(|window, title| {
                        let _ = window.set_title(&title);
                    })
                    .build();
                    match popup {
                        Ok(window) => {
                            super::note(&window_tab, "  opened it as a pop-up window");
                            #[cfg(windows)]
                            {
                                let label = window.label().to_string();
                                super::windows::popup(&window, popup_tab);
                                super::windows::unless_clicked(&windows, window_tab.clone(), url.to_string(), super::windows::Opening::Popup { label });
                            }
                            return NewWindowResponse::Create { window };
                        }
                        Err(e) => super::note(&window_tab, format!("  couldn't make the pop-up window: {e}")),
                    }
                }
                // Any other link that wants a new window opens in a new tab.
                // Like other browsers, it comes to the front, unless Ctrl or the middle button sent it behind.
                let foreground = !super::sent_behind();
                super::note(&window_tab, format!("  opening it as a new tab ({})", if foreground { "in front" } else { "behind" }));
                // Only once it's clear you clicked something (Windows says so just after this).
                #[cfg(windows)]
                super::windows::unless_clicked(&windows, window_tab.clone(), url.to_string(), super::windows::Opening::Tab { foreground });
                #[cfg(not(windows))]
                tell(&windows, Event::NewTab { url: url.to_string(), from: window_tab.clone(), foreground, tab: None });
                NewWindowResponse::Deny
            })
            .on_download(move |_, event| track_download(&downloads, &download_tab, &saves, event));
        // A page's own new window has to be made in the same web engine as the page.
        #[cfg(windows)]
        let builder = match blank.then(|| super::windows::opener_engine(tab)).flatten() {
            Some(environment) => builder.with_environment(environment),
            None => builder,
        };
        let view = window.add_child(builder, at, size).map_err(|e| e.to_string())?;
        #[cfg(windows)]
        {
            super::windows::tab(&view, app.clone(), tab.to_string());
            // A page's own new window must not be sent anywhere before the engine fills it.
            if !blank {
                navigate(&view, tab, start).map_err(|e| e.to_string())?;
            }
        }
        #[cfg(target_os = "macos")]
        {
            super::mac_redirects::attach(&view, app.clone(), tab.to_owned()).map_err(|e| e.to_string())?;
            super::mac_redirects::hear_sound(&view, app.clone(), tab.to_owned()).map_err(|e| e.to_string())?;
            navigate(&view, tab, start).map_err(|e| e.to_string())?;
        }
        if background {
            view.hide().map_err(|e| e.to_string())?;
        }
        follow_front(app);
        // With a second view in it, TBV's own page has to be told to keep filling the window.
        if let Some(main) = app.get_webview("main") {
            let _ = main.set_auto_resize(true);
        }
        Ok(())
    }

    pub fn place(app: &tauri::AppHandle, frame: Frame) -> CommandResult<()> {
        let Some(tab) = ACTIVE.lock().ok().and_then(|a| a.clone()) else { return Ok(()) };
        if let Ok(mut placed) = PLACED.lock() {
            match placed.iter_mut().find(|(t, _)| *t == tab) {
                Some(entry) => entry.1 = frame,
                None => *placed = vec![(tab.clone(), frame)],
            }
        }
        // A page full screen keeps the whole window until it's done.
        if full_screen_tab().as_deref() == Some(tab.as_str()) {
            return Ok(());
        }
        if let Some(view) = app.get_webview(&label(&tab)) {
            view.set_position(LogicalPosition::new(frame.x, frame.y)).map_err(|e| e.to_string())?;
            view.set_size(LogicalSize::new(frame.width.max(1.0), frame.height.max(1.0))).map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    pub fn layout(app: &tauri::AppHandle, panes: &[super::BrowserPane], active: &str) -> CommandResult<()> {
        set_scrollbar_pane(app, panes.iter().find(|pane| pane.left_scrollbar).map(|pane| label(&pane.tab)));
        if let Ok(mut front) = ACTIVE.lock() {
            *front = Some(active.to_string());
        }
        placed(panes.iter().map(|pane| (pane.tab.clone(), pane.frame)).collect());
        // A page full screen keeps the whole window while it's still shown;
        // anything else (another tab chosen) brings TBV back first.
        match full_screen_tab() {
            Some(full) if panes.iter().any(|pane| pane.tab == full) => return Ok(()),
            Some(_) => leave_full_screen(app),
            None => {}
        }
        for view in tabs(app) {
            if let Some(pane) = panes.iter().find(|pane| view.label() == label(&pane.tab)) {
                let frame = pane.frame;
                view.set_position(LogicalPosition::new(frame.x, frame.y)).map_err(|e| e.to_string())?;
                view.set_size(LogicalSize::new(frame.width, frame.height)).map_err(|e| e.to_string())?;
                view.show().map_err(|e| e.to_string())?;
            } else {
                view.hide().map_err(|e| e.to_string())?;
            }
        }
        follow_front(app);
        Ok(())
    }

    pub fn hide(app: &tauri::AppHandle) -> CommandResult<()> {
        set_scrollbar_pane(app, None);
        placed(Vec::new());
        leave_full_screen(app);
        for view in tabs(app) {
            view.hide().map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    fn placed(next: Vec<(String, Frame)>) {
        if let Ok(mut placed) = PLACED.lock() {
            *placed = next;
        }
    }

    pub(super) fn full_screen_tab() -> Option<String> {
        FULL_SCREEN.lock().ok()?.as_ref().map(|(tab, _)| tab.clone())
    }

    /// A page asked for full screen (a video's full-screen button), or is done
    /// with it: TBV's window goes full screen with that page filling it, then
    /// comes back as it was (embre, 26 December). Windows tells TBV; the Mac's
    /// web view makes its own full-screen window.
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn full_screen(app: &tauri::AppHandle, tab: &str, on: bool) {
        let (Some(window), Some(view)) = (app.get_window("main"), app.get_webview(&label(tab))) else { return };
        let Ok(mut full) = FULL_SCREEN.lock() else { return };
        if on {
            if full.as_ref().is_some_and(|(t, _)| t == tab) {
                return;
            }
            let was = match full.as_ref() {
                Some((_, was)) => *was,
                None => window.is_fullscreen().unwrap_or(false),
            };
            *full = Some((tab.to_string(), was));
            drop(full);
            super::note(tab, "the page went full screen");
            let _ = window.set_fullscreen(true);
            for other in tabs(app).into_iter().filter(|v| v.label() != view.label()) {
                let _ = other.hide();
            }
            // The whole screen: the window's size once it's full screen.
            let size = window.current_monitor().ok().flatten().map(|monitor| *monitor.size()).or_else(|| window.inner_size().ok());
            let _ = view.set_position(tauri::PhysicalPosition::new(0, 0));
            if let Some(size) = size {
                let _ = view.set_size(size);
            }
            let _ = view.show();
            let _ = view.set_focus();
        } else {
            if full.as_ref().is_none_or(|(t, _)| t != tab) {
                return;
            }
            let was = full.take().is_some_and(|(_, was)| was);
            drop(full);
            super::note(tab, "the page left full screen");
            if !was {
                let _ = window.set_fullscreen(false);
            }
            // Back where Discover had the tabs.
            let placed = PLACED.lock().map(|p| p.clone()).unwrap_or_default();
            for view in tabs(app) {
                match placed.iter().find(|(t, _)| view.label() == label(t)) {
                    Some((_, frame)) => {
                        let _ = view.set_position(LogicalPosition::new(frame.x, frame.y));
                        let _ = view.set_size(LogicalSize::new(frame.width.max(1.0), frame.height.max(1.0)));
                        let _ = view.show();
                    }
                    None => {
                        let _ = view.hide();
                    }
                }
            }
            follow_front(app);
        }
    }

    /// Brings TBV back from a page's full screen without the page asking
    /// (another tab chosen, Discover left): the page is told to leave it too.
    pub(super) fn leave_full_screen(app: &tauri::AppHandle) {
        let Some(tab) = full_screen_tab() else { return };
        if let Some(view) = app.get_webview(&label(&tab)) {
            let _ = view.eval("document.fullscreenElement && document.exitFullscreen().catch(() => {})");
        }
        full_screen(app, &tab, false);
    }

    /// The browser's own cookies and storage, kept apart from TBV's.
    fn data_dir(app: &tauri::AppHandle) -> CommandResult<std::path::PathBuf> {
        Ok(app.path().app_local_data_dir().map_err(|e| e.to_string())?.join("Browser"))
    }

    pub fn clear(app: &tauri::AppHandle) -> CommandResult<()> {
        let open = tabs(app);
        let Some(view) = open.first() else {
            // Cleared from Attune before the browser was opened: its folder can simply go.
            let data = data_dir(app)?;
            if data.exists() {
                std::fs::remove_dir_all(&data).map_err(|e| e.to_string())?;
            }
            return Ok(());
        };
        // Every tab shares the one store, so clearing it once clears them all.
        view.clear_all_browsing_data().map_err(|e| e.to_string())
    }

    pub fn act(app: &tauri::AppHandle, tab: &str, action: &str, url: Option<tauri::Url>, referrer: Option<tauri::Url>) -> CommandResult<()> {
        let Some(view) = app.get_webview(&label(tab)) else {
            return if action == "close" { Ok(()) } else { Err("That tab isn't open.".into()) };
        };
        match (action, url) {
            // A redirect allowed by hand: it still says which page sent you, as it would have.
            #[cfg(windows)]
            ("go", Some(url)) if referrer.is_some() => {
                set_site(tab, &url);
                if let Ok(mut pending) = APP_NAVIGATIONS.lock() {
                    pending.get_or_insert_with(HashMap::new).insert(tab.to_owned(), url.clone());
                }
                super::windows::navigate_from(&view, url, referrer.expect("checked just above"))
            }
            ("go", Some(url)) => {
                let _ = referrer;
                set_site(tab, &url);
                navigate(&view, tab, url)
            }
            #[cfg(windows)]
            ("back" | "forward", _) => super::windows::travel_one(&view, action == "forward"),
            #[cfg(not(windows))]
            ("back", _) => view.eval("history.back()"),
            #[cfg(not(windows))]
            ("forward", _) => view.eval("history.forward()"),
            ("reload", _) => view.reload(),
            #[cfg(windows)]
            ("reloadFresh", _) => super::windows::reload_fresh(&view),
            #[cfg(not(windows))]
            ("reloadFresh", _) => view.reload(),
            ("stop", _) => view.eval("window.stop()"),
            // Tab sound: Edge's own mute on Windows; on the Mac, the page's players.
            #[cfg(windows)]
            ("mute" | "unmute", _) => super::windows::mute(&view, action == "mute"),
            #[cfg(not(windows))]
            ("mute" | "unmute", _) => view.eval(format!("window.__tbvSound && window.__tbvSound.mute({})", action == "mute")),
            ("close", _) => {
                if let Ok(mut sites) = SITES.lock() {
                    sites.get_or_insert_with(HashMap::new).remove(tab);
                }
                view.close()
            }
            _ => return Err("The browser can't do that.".into()),
        }
        .map_err(|e| e.to_string())
    }

    pub fn find(app: &tauri::AppHandle, tab: &str, text: &str, backwards: bool) -> CommandResult<()> {
        let view = app.get_webview(&label(tab)).ok_or("That tab isn't open.")?;
        let text = serde_json::to_string(text).map_err(|e| e.to_string())?;
        view.eval(format!("window.find({text}, false, {backwards}, true)")).map_err(|e| e.to_string())
    }

    pub fn set_protection(app: &tauri::AppHandle, protection: Protection) {
        crate::blocklists::want(protection.level);
        if let Ok(mut p) = PROTECTION.lock() {
            *p = Some(protection);
        }
        follow_front(app);
    }

    /// Pops out the video playing in the tab (see browser_pip.js).
    pub fn pip(app: &tauri::AppHandle, tab: &str) -> CommandResult<String> {
        #[cfg(windows)]
        {
            let view = app.get_webview(&label(tab)).ok_or("That tab isn't open.")?;
            super::windows::pip(&view, tab)
        }
        #[cfg(not(windows))]
        {
            // The page's answer can't be waited for here: what it will do is told from what's there.
            let found = run(app, tab, "(() => { const vs = Array.from(document.querySelectorAll('video')); const out = document.pictureInPictureElement || vs.some((v) => v.webkitPresentationMode === 'picture-in-picture'); const playing = vs.some((v) => !v.paused); if (window.__tbvPipNow) window.__tbvPipNow(); return JSON.stringify(out ? 'exited' : playing ? 'popped' : 'none'); })()")?;
            Ok(found.as_str().unwrap_or("none").to_owned())
        }
    }

    /// Changes the background choice on every page open now (Windows: in
    /// every frame of each; elsewhere the page itself, and frames as they load).
    pub fn keep_playing(app: &tauri::AppHandle, on: bool) -> CommandResult<()> {
        everywhere(app, &super::keep_playing_now(on))
    }

    /// Runs a script on every page open now (Windows: in every frame of each).
    pub fn everywhere(app: &tauri::AppHandle, script: &str) -> CommandResult<()> {
        let script = script.to_owned();
        for view in tabs(app) {
            #[cfg(windows)]
            {
                let tab = view.label().trim_start_matches(PREFIX).to_owned();
                super::windows::everywhere(&view, &tab, &script);
            }
            #[cfg(not(windows))]
            {
                let _ = view.eval(&script);
            }
        }
        Ok(())
    }

    /// Runs `script` in the tab and answers what it returned (as JSON).
    pub fn run(app: &tauri::AppHandle, tab: &str, script: &str) -> CommandResult<serde_json::Value> {
        let view = app.get_webview(&label(tab)).ok_or("That tab isn't open.")?;
        let (send, receive) = std::sync::mpsc::channel();
        view.eval_with_callback(script.to_string(), move |answer| {
            let _ = send.send(answer);
        })
        .map_err(|e| e.to_string())?;
        let answer = receive.recv_timeout(Duration::from_secs(20)).map_err(|_| "The page took too long to answer.".to_string())?;
        // The page answers with JSON text, which comes back as JSON once more.
        let value: serde_json::Value = serde_json::from_str(&answer).unwrap_or(serde_json::Value::Null);
        Ok(match value {
            serde_json::Value::String(text) => serde_json::from_str(&text).unwrap_or(serde_json::Value::Null),
            other => other,
        })
    }

    pub fn cancel(app: &tauri::AppHandle, id: &str) -> CommandResult<()> {
        let found = SAVING.lock().ok().and_then(|s| s.as_ref().and_then(|s| s.iter().find(|(_, (i, _, _, _))| i == id).map(|((_, url), (_, _, tab, _))| (url.clone(), tab.clone()))));
        let Some((url, tab)) = found else { return Ok(()) };
        CANCELLED.lock().map_err(|error| error.to_string())?
            .get_or_insert_with(HashSet::new).insert(id.to_string());
        #[cfg(windows)]
        if let Err(error) = super::windows::cancel(app, tab.clone(), url.clone()) {
            // WebView2 refuses to cancel a transfer that is no longer running
            // (it ended or was interrupted without telling TBV), which showed
            // as "Class not registered (0x8007139F)". Stop still means stop:
            // the row goes and whatever came down is deleted.
            crate::browser::note(&tab, format!("download {id}: the browser couldn't cancel it ({error}), so TBV dropped it"));
            forget(id);
        }
        #[cfg(not(windows))]
        let _ = (app, url, tab);
        Ok(())
    }

    /// Lets go of a download TBV was waiting on, deleting its folder.
    #[cfg_attr(not(windows), allow(dead_code))]
    fn forget(id: &str) {
        let kept = SAVING.lock().ok().and_then(|mut saving| {
            let items = saving.as_mut()?;
            let key = items.iter().find(|(_, (i, _, _, _))| i == id).map(|(key, _)| key.clone())?;
            items.remove(&key)
        });
        if let Ok(mut cancelled) = CANCELLED.lock() {
            if let Some(cancelled) = cancelled.as_mut() { cancelled.remove(id); }
        }
        if let Some((_, saved, _, hold)) = kept {
            if let Some(folder) = saved.parent() {
                let _ = std::fs::remove_dir_all(folder);
            }
            drop(hold);
        }
    }

    /// How large the tab's page is drawn: 1 is the site's own size.
    pub fn zoom(app: &tauri::AppHandle, tab: &str, zoom: f64) -> CommandResult<()> {
        let view = app.get_webview(&label(tab)).ok_or("That tab isn't open.")?;
        // Noted first, so the web view's "zoom changed" isn't taken for the person's.
        if let Ok(mut zooms) = ZOOMS.lock() {
            zooms.get_or_insert_with(HashMap::new).insert(tab.to_owned(), zoom);
        }
        view.set_zoom(zoom).map_err(|e| e.to_string())
    }

    /// How large each tab is drawn (1 unless changed).
    static ZOOMS: Mutex<Option<HashMap<String, f64>>> = Mutex::new(None);

    #[cfg_attr(not(windows), allow(dead_code))]
    #[cfg_attr(not(windows), allow(dead_code))]
    pub(super) fn note_zoom(tab: &str, zoom: f64) {
        if let Ok(mut zooms) = ZOOMS.lock() {
            zooms.get_or_insert_with(HashMap::new).insert(tab.to_owned(), zoom);
        }
    }

    pub(super) fn zoom_of(tab: &str) -> f64 {
        ZOOMS.lock().ok().and_then(|z| z.as_ref()?.get(tab).copied()).unwrap_or(1.0)
    }

    /// Computers are always given a site's desktop version.
    pub fn desktop_sites(_app: &tauri::AppHandle, _hosts: Vec<String>) -> CommandResult<()> {
        Ok(())
    }

    /// Clears one site's cookies and storage. Every tab shares the one store,
    /// so any open tab can do it.
    pub fn clear_site(app: &tauri::AppHandle, host: &str) -> CommandResult<()> {
        let open = tabs(app);
        let Some(view) = open.first() else { return Ok(()) };
        #[cfg(windows)]
        super::windows::clear_site(view, host.to_string());
        #[cfg(not(windows))]
        let _ = (view, host);
        Ok(())
    }

    pub fn share(app: &tauri::AppHandle, url: &str, title: &str, _anchor: Option<Frame>) -> CommandResult<()> {
        #[cfg(windows)]
        return super::windows::share(app, url.to_string(), title.to_string());
        #[cfg(target_os = "macos")]
        {
            let _ = (app, title);
            return super::mac_share(url, true);
        }
        #[cfg(not(any(windows, target_os = "macos")))]
        {
            let _ = (app, url, title);
            Err("Sharing isn't available on this computer. Copy the link instead.".into())
        }
    }

    pub fn open_app(_app: &tauri::AppHandle, url: &str) -> CommandResult<()> {
        tauri_plugin_opener::open_url(url, None::<&str>).map_err(|_| "No app on this computer opens that link.".to_string())
    }

    pub fn travelled(app: &tauri::AppHandle, tab: &str) -> CommandResult<super::Travelled> {
        let view = app.get_webview(&label(tab)).ok_or("That tab isn't open.")?;
        #[cfg(windows)]
        return super::windows::travelled(&view);
        #[cfg(not(windows))]
        {
            let _ = view;
            Ok(super::Travelled::default())
        }
    }
}

/// The parts that need Windows' own web view (WebView2): tracking prevention,
/// blocking by the protection level, saved logins, pages closing themselves,
/// and cancelling a download.
#[cfg(windows)]
mod windows {
    use std::cell::RefCell;
    use std::collections::{HashMap, VecDeque};

    use tauri::Manager;

    use webview2_com::Microsoft::Web::WebView2::Win32::*;
    use webview2_com::{
        take_pwstr, AcceleratorKeyPressedEventHandler, BytesReceivedChangedEventHandler, CallDevToolsProtocolMethodCompletedHandler, ContainsFullScreenElementChangedEventHandler, ContextMenuRequestedEventHandler, IsDocumentPlayingAudioChangedEventHandler, CustomItemSelectedEventHandler, DevToolsProtocolEventReceivedEventHandler, DownloadStartingEventHandler, FocusChangedEventHandler,
        NavigationCompletedEventHandler, NavigationStartingEventHandler, NewWindowRequestedEventHandler, PermissionRequestedEventHandler, ProcessFailedEventHandler, WebResourceRequestedEventHandler, WindowCloseRequestedEventHandler, ZoomFactorChangedEventHandler,
    };
    use windows_core::{Interface, BOOL, HSTRING, PWSTR};

    use super::{tell, view, Event};
    use crate::protection::{Level, RedirectMode};

    thread_local! {
        /// Downloads under way, by address, so one can be cancelled. Kept on
        /// the window's own thread, where the web view lives.
        static OPERATIONS: RefCell<HashMap<(String, String), ICoreWebView2DownloadOperation>> = RefCell::new(HashMap::new());
    }

    thread_local! {
        /// The address each tab's page is going to (its main frame), so its
        /// own document isn't mistaken for a frame inside it.
        static MAIN_NAVIGATIONS: RefCell<HashMap<String, String>> = RefCell::new(HashMap::new());
    }

    fn main_navigation(tab: &str) -> Option<String> {
        MAIN_NAVIGATIONS.with(|m| m.borrow().get(tab).cloned())
    }

    /// The embedded pages (frames from other sites) in each tab, by their
    /// DevTools session, so Picture in picture can reach a video in one.
    static FRAME_SESSIONS: std::sync::Mutex<Option<HashMap<String, Vec<String>>>> = std::sync::Mutex::new(None);

    /// Keeps track of each tab's frames from other sites, as they come and go.
    unsafe fn watch_frames(core: &ICoreWebView2, tab: String) -> windows_core::Result<()> {
        let mut token = 0i64;
        for (event, joined) in [(windows_core::w!("Target.attachedToTarget"), true), (windows_core::w!("Target.detachedFromTarget"), false)] {
            let tab = tab.clone();
            core.GetDevToolsProtocolEventReceiver(event)?.add_DevToolsProtocolEventReceived(
                &DevToolsProtocolEventReceivedEventHandler::create(Box::new(move |_, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut json = PWSTR::null();
                    args.ParameterObjectAsJson(&mut json)?;
                    let found: serde_json::Value = serde_json::from_str(&take_pwstr(json)).unwrap_or_default();
                    let Some(session) = found["sessionId"].as_str() else { return Ok(()) };
                    if let Ok(mut all) = FRAME_SESSIONS.lock() {
                        let list = all.get_or_insert_with(HashMap::new).entry(tab.clone()).or_default();
                        if joined && found["targetInfo"]["type"] == "iframe" {
                            list.push(session.to_owned());
                        } else if !joined {
                            list.retain(|s| s != session);
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
        core.CallDevToolsProtocolMethod(windows_core::w!("Target.setAutoAttach"), windows_core::w!(r#"{"autoAttach":true,"waitForDebuggerOnStart":false,"flatten":true}"#), &done)
    }

    /// Discover's Picture in picture button: asks the page, then each frame
    /// in it, to pop out its playing video (or bring back one popped out),
    /// as if it had been clicked there. Answers popped, exited, refused or none.
    /// Runs a script in a tab's page and every frame in it, not waiting for answers.
    pub fn everywhere(view: &tauri::Webview, tab: &str, script: &str) {
        let frames = FRAME_SESSIONS.lock().ok().and_then(|all| all.as_ref()?.get(tab).cloned()).unwrap_or_default();
        let params = serde_json::json!({ "expression": script }).to_string();
        let _ = view.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let method = windows_core::w!("Runtime.evaluate");
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
            let _ = core.CallDevToolsProtocolMethod(method, &HSTRING::from(params.as_str()), &done);
            if let Ok(core) = core.cast::<ICoreWebView2_11>() {
                for id in frames {
                    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                    let _ = core.CallDevToolsProtocolMethodForSession(&HSTRING::from(id.as_str()), method, &HSTRING::from(params.as_str()), &done);
                }
            }
        });
    }

    pub fn pip(view: &tauri::Webview, tab: &str) -> Result<String, String> {
        let frames = FRAME_SESSIONS.lock().ok().and_then(|all| all.as_ref()?.get(tab).cloned()).unwrap_or_default();
        let params = serde_json::json!({ "expression": "window.__tbvPipNow ? window.__tbvPipNow() : 'none'", "userGesture": true, "awaitPromise": true, "returnByValue": true }).to_string();
        let mut refused = false;
        for session in std::iter::once(None).chain(frames.into_iter().map(Some)) {
            let (send, receive) = std::sync::mpsc::channel::<String>();
            let params = params.clone();
            view.with_webview(move |platform| unsafe {
                let Ok(core) = platform.controller().CoreWebView2() else { return };
                let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, answer| {
                    let _ = send.send(answer);
                    Ok(())
                }));
                let method = windows_core::w!("Runtime.evaluate");
                let _ = match &session {
                    None => core.CallDevToolsProtocolMethod(method, &HSTRING::from(params), &done),
                    Some(id) => match core.cast::<ICoreWebView2_11>() {
                        Ok(core) => core.CallDevToolsProtocolMethodForSession(&HSTRING::from(id.as_str()), method, &HSTRING::from(params), &done),
                        Err(e) => Err(e),
                    },
                };
            })
            .map_err(|e| e.to_string())?;
            let Ok(answer) = receive.recv_timeout(std::time::Duration::from_secs(4)) else { continue };
            let answer: serde_json::Value = serde_json::from_str(&answer).unwrap_or_default();
            match answer["result"]["value"].as_str() {
                Some(done @ ("popped" | "exited")) => return Ok(done.to_owned()),
                Some("refused") => refused = true,
                _ => {}
            }
        }
        Ok(if refused { "refused" } else { "none" }.to_owned())
    }

    thread_local! {
        /// Whether each tab's latest new-window request came from a click,
        /// as Windows reports it (read straight after TBV decides how to open it).
        static CLICKED: RefCell<HashMap<String, bool>> = RefCell::new(HashMap::new());
    }

    /// A page's request for a new window, held open (by Windows' deferral)
    /// until TBV has made the tab for it. Letting it go without a tab tells
    /// Windows not to open it.
    pub(super) struct Waiting {
        args: ICoreWebView2NewWindowRequestedEventArgs,
        deferral: ICoreWebView2Deferral,
        private: bool,
        url: String,
        /// The page's web engine: Windows joins a new window only to a view made in it.
        environment: Option<ICoreWebView2Environment>,
    }

    impl Drop for Waiting {
        fn drop(&mut self) {
            unsafe {
                let _ = self.deferral.Complete();
            }
        }
    }

    thread_local! {
        /// Each tab's new-window requests not yet answered, oldest first.
        static WAITING: RefCell<HashMap<String, VecDeque<Waiting>>> = RefCell::new(HashMap::new());
        /// Requests whose new tab is being made, by the new tab.
        static ADOPTING: RefCell<HashMap<String, Waiting>> = RefCell::new(HashMap::new());
    }

    /// The tab's request for this address (the oldest, if none matches it).
    /// The web engine of the page whose new window becomes this tab, while it's made.
    pub(super) fn opener_engine(tab: &str) -> Option<ICoreWebView2Environment> {
        ADOPTING.with(|a| a.borrow().get(tab).and_then(|waiting| waiting.environment.clone()))
    }

    fn take_waiting(tab: &str, url: &str) -> Option<Waiting> {
        let same = |a: &str| a == url || tauri::Url::parse(a).is_ok_and(|a| a.as_str() == url);
        WAITING.with(|w| {
            let mut w = w.borrow_mut();
            let queue = w.get_mut(tab)?;
            let at = queue.iter().position(|waiting| same(&waiting.url)).unwrap_or(0);
            let first = queue.remove(at);
            if queue.is_empty() {
                w.remove(tab);
            }
            first
        })
    }

    /// A request TBV turned down (a site on the block lists): Windows is told now.
    pub(super) fn let_go(app: &tauri::AppHandle, tab: String, url: String) {
        let _ = app.run_on_main_thread(move || drop(take_waiting(&tab, &url)));
    }

    /// Makes the new tab for a page's new window and hands it to the web
    /// engine, which loads the page's own request in it. Returns the new tab.
    fn adopt(app: &tauri::AppHandle, from: &str, url: &str, waiting: Waiting) -> Option<String> {
        let opener = app.get_webview(&view::label(from))?;
        let scale = opener.window().scale_factor().unwrap_or(1.0);
        let size = opener.size().ok()?.to_logical::<f64>(scale);
        let id = format!("w{}", &tbv_core::ids::new_record_id().replace('-', "")[20..]);
        let private = waiting.private;
        ADOPTING.with(|a| a.borrow_mut().insert(id.clone(), waiting));
        let frame = super::Frame { x: 0.0, y: 0.0, width: size.width, height: size.height };
        if let Err(e) = view::show_for_new_window(app, &id, frame, private) {
            crate::browser::note(from, format!("  couldn't make the new tab for it ({e}), so it opens afresh"));
            ADOPTING.with(|a| a.borrow_mut().remove(&id));
            return None;
        }
        let Some(made) = app.get_webview(&view::label(&id)) else {
            ADOPTING.with(|a| a.borrow_mut().remove(&id));
            return None;
        };
        let (tab, from, url) = (id.clone(), from.to_owned(), url.to_owned());
        let handed = made.with_webview(move |platform| unsafe {
            let Some(waiting) = ADOPTING.with(|a| a.borrow_mut().remove(&tab)) else { return };
            let joined = platform.controller().CoreWebView2().and_then(|core| {
                waiting.args.SetNewWindow(&core)?;
                waiting.args.SetHandled(true)
            });
            match joined {
                Ok(()) => crate::browser::note(&from, format!("  the new tab {tab} carries the page's own request for {url}")),
                Err(e) => {
                    // Not left blank: the tab opens the address itself, as before.
                    crate::browser::note(&from, format!("  Windows wouldn't join the new tab {tab} to the page ({e}), so it opens the address afresh"));
                    drop(waiting);
                    if let Ok(core) = platform.controller().CoreWebView2() {
                        let _ = core.Navigate(&HSTRING::from(url.as_str()));
                    }
                    return;
                }
            }
            drop(waiting);
        });
        if handed.is_err() {
            ADOPTING.with(|a| a.borrow_mut().remove(&id));
        }
        Some(id)
    }

    /// How a new window was going to open.
    pub(super) enum Opening {
        Tab { foreground: bool },
        Popup { label: String },
    }

    /// Opens a page's new window only if you clicked something: other
    /// browsers block windows a page opens on its own, and so does TBV.
    /// Runs once the window request is fully answered, when Windows has said
    /// whether it came from a click.
    pub(super) fn unless_clicked(app: &tauri::AppHandle, tab: String, url: String, opening: Opening) {
        let later = app.clone();
        let _ = app.run_on_main_thread(move || {
            let clicked = CLICKED.with(|c| c.borrow_mut().remove(&tab)).unwrap_or(true);
            let waiting = take_waiting(&tab, &url);
            if clicked {
                if let Opening::Tab { foreground } = opening {
                    // The new tab takes over the window the page asked for, so what the
                    // page sent with it (a form's details, where it came from) arrives,
                    // as in other browsers. Only if that can't be done is the address
                    // opened afresh, as before.
                    let made = waiting.and_then(|waiting| adopt(&later, &tab, &url, waiting));
                    tell(&later, Event::NewTab { url, from: tab, foreground, tab: made });
                }
                return;
            }
            drop(waiting);
            crate::browser::note(&tab, "  blocked: the page opened it without a click");
            if let Opening::Popup { label } = opening {
                if let Some(window) = later.get_webview_window(&label) {
                    let _ = window.close();
                }
            }
            tell(&later, Event::PopupBlocked { tab, url, listed: false });
        });
    }

    /// A request's kind, in the block lists' own words.
    fn kind_of(context: COREWEBVIEW2_WEB_RESOURCE_CONTEXT) -> &'static str {
        match context {
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT => "subdocument",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_STYLESHEET => "stylesheet",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE => "image",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_MEDIA => "media",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FONT => "font",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_SCRIPT => "script",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_XML_HTTP_REQUEST | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_FETCH | COREWEBVIEW2_WEB_RESOURCE_CONTEXT_EVENT_SOURCE => "xmlhttprequest",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_WEBSOCKET => "websocket",
            COREWEBVIEW2_WEB_RESOURCE_CONTEXT_PING => "ping",
            _ => "other",
        }
    }

    fn level(level: Level) -> COREWEBVIEW2_TRACKING_PREVENTION_LEVEL {
        match level {
            Level::Strict => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_STRICT,
            Level::Balanced => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_BALANCED,
            Level::Off => COREWEBVIEW2_TRACKING_PREVENTION_LEVEL_NONE,
        }
    }

    unsafe fn set_tracking(core: &ICoreWebView2, chosen: Level) -> windows_core::Result<()> {
        let profile = core.cast::<ICoreWebView2_13>()?.Profile()?;
        profile.cast::<ICoreWebView2Profile3>()?.SetPreferredTrackingPreventionLevel(level(chosen))
    }

    pub fn tracking(view: &tauri::Webview, chosen: Level) {
        let _ = view.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = set_tracking(&core, chosen);
            }
        });
    }

    /// A tab: everything above.
    pub fn tab(view: &tauri::Webview, app: tauri::AppHandle, tab: String) {
        let _ = view.with_webview(move |platform| unsafe {
            let _ = set_up(&platform, app, tab);
        });
    }

    unsafe fn set_up(platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle, tab: String) -> windows_core::Result<()> {
        let core = platform.controller().CoreWebView2()?;
        let environment = platform.environment();
        // Logins are remembered, in the browser's own store on this computer.
        // What's typed in forms only when chosen (Attune › Discover):
        // its suggestions get in the way of typing.
        if let Ok(settings) = core.Settings()?.cast::<ICoreWebView2Settings4>() {
            let _ = settings.SetIsPasswordAutosaveEnabled(true);
            let _ = settings.SetIsGeneralAutofillEnabled(super::FORM_MEMORY.load(std::sync::atomic::Ordering::Relaxed));
        }
        if let Some(marker) = super::clear_forms_marker(&app).filter(|m| m.exists()) {
            if clear_forms_now(&core).is_ok() {
                let _ = std::fs::remove_file(marker);
            }
        }
        let _ = set_tracking(&core, view::protection().level);
        let mut token = 0i64;
        let _ = context_menu(&core, environment.clone(), app.clone(), tab.clone());
        let _ = tab_keys(platform, app.clone(), tab.clone());
        let _ = zoom_control(&core, platform, app.clone(), tab.clone());
        let (focus_app, focus_tab) = (app.clone(), tab.clone());
        let _ = platform.controller().add_GotFocus(
            &FocusChangedEventHandler::create(Box::new(move |_, _| {
                crate::menu_popup::dismiss_from_browser(&focus_app);
                tell(&focus_app, Event::Focus { tab: focus_tab.clone() });
                Ok(())
            })),
            &mut token,
        );
        let _ = redirects(&core, app.clone(), tab.clone());
        let _ = watch_frames(&core, tab.clone());
        // A page playing sound (or trying to, muted): its tab shows a speaker.
        if let Ok(core8) = core.cast::<ICoreWebView2_8>() {
            let (sound_app, sound_tab) = (app.clone(), tab.clone());
            let _ = core8.add_IsDocumentPlayingAudioChanged(
                &IsDocumentPlayingAudioChangedEventHandler::create(Box::new(move |sender, _| {
                    let Some(core) = sender.and_then(|core| core.cast::<ICoreWebView2_8>().ok()) else { return Ok(()) };
                    let mut playing = BOOL::default();
                    core.IsDocumentPlayingAudio(&mut playing)?;
                    tell(&sound_app, Event::Sound { tab: sound_tab.clone(), playing: playing.as_bool() });
                    Ok(())
                })),
                &mut token,
            );
        }
        // A site's full-screen button (a video's): TBV's window goes full screen with the page filling it.
        let (full_app, full_tab) = (app.clone(), tab.clone());
        let _ = core.add_ContainsFullScreenElementChanged(
            &ContainsFullScreenElementChangedEventHandler::create(Box::new(move |sender, _| {
                let Some(sender) = sender else { return Ok(()) };
                let mut on = BOOL::default();
                sender.ContainsFullScreenElement(&mut on)?;
                let (app, tab, on) = (full_app.clone(), full_tab.clone(), on.as_bool());
                let _ = full_app.run_on_main_thread(move || view::full_screen(&app, &tab, on));
                Ok(())
            })),
            &mut token,
        );
        // Whether a new window came from a click (see unless_clicked).
        let clicked_tab = tab.clone();
        core.add_NewWindowRequested(
            &NewWindowRequestedEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut user = BOOL::default();
                args.IsUserInitiated(&mut user)?;
                CLICKED.with(|c| c.borrow_mut().insert(clicked_tab.clone(), user.as_bool()));
                // Held until TBV decides (see Waiting): a new tab then takes it over.
                let mut private = BOOL::default();
                if let Some(profile) = sender.as_ref().and_then(|core| core.cast::<ICoreWebView2_13>().ok()).and_then(|core| core.Profile().ok()) {
                    let _ = profile.IsInPrivateModeEnabled(&mut private);
                }
                let mut uri = PWSTR::null();
                args.Uri(&mut uri)?;
                let url = take_pwstr(uri);
                let environment = sender.as_ref().and_then(|core| core.cast::<ICoreWebView2_2>().ok()).and_then(|core| core.Environment().ok());
                let deferral = args.GetDeferral()?;
                let waiting = Waiting { args: args.clone(), deferral, private: private.as_bool(), url, environment };
                WAITING.with(|w| w.borrow_mut().entry(clicked_tab.clone()).or_default().push_back(waiting));
                Ok(())
            })),
            &mut token,
        )?;
        let (failed_app, failing) = (app.clone(), tab.clone());
        // A page that couldn't open: TBV says why on a page of its own.
        core.add_NavigationCompleted(
            &NavigationCompletedEventHandler::create(Box::new(move |sender, args| {
                let Some(args) = args else { return Ok(()) };
                let mut ok = BOOL::default();
                args.IsSuccess(&mut ok)?;
                if ok.as_bool() {
                    return Ok(());
                }
                let mut status = COREWEBVIEW2_WEB_ERROR_STATUS::default();
                args.WebErrorStatus(&mut status)?;
                crate::browser::note(&failing, format!("page didn't open (Windows web error {})", status.0));
                // Stopped by going on to another page is normal; anything else goes in TBV's log.
                if status != COREWEBVIEW2_WEB_ERROR_STATUS_OPERATION_CANCELED {
                    crate::errlog::write("nexus", &format!("tab {failing}: a page didn't open (Windows web error {})", status.0));
                }
                let Some(reason) = failure(status) else { return Ok(()) };
                let url = sender
                    .and_then(|core| {
                        let mut uri = PWSTR::null();
                        core.Source(&mut uri).ok()?;
                        Some(take_pwstr(uri))
                    })
                    .unwrap_or_default();
                tell(&failed_app, Event::Failed { tab: failing.clone(), url, reason: reason.into() });
                Ok(())
            })),
            &mut token,
        )?;
        // The engine behind the page stopped, or stopped answering: the page is made
        // again rather than left blank until TBV restarts (embre, 5 December).
        let (stuck_app, stuck_tab) = (app.clone(), tab.clone());
        core.add_ProcessFailed(
            &ProcessFailedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
                args.ProcessFailedKind(&mut kind)?;
                let (what, rebuild, whole) = match kind {
                    COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED => ("the web engine closed", true, true),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED => ("the page's process closed", true, false),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_UNRESPONSIVE => ("the page stopped answering", true, false),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_FRAME_RENDER_PROCESS_EXITED => ("a frame inside the page closed", false, false),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_GPU_PROCESS_EXITED => ("the web engine's graphics process closed", false, false),
                    COREWEBVIEW2_PROCESS_FAILED_KIND_UTILITY_PROCESS_EXITED => ("one of the web engine's helper processes (such as the network) closed", false, false),
                    _ => ("one of the web engine's processes closed", false, false),
                };
                crate::browser::note(&stuck_tab, format!("web engine trouble: {what}"));
                crate::errlog::write("nexus", &format!("tab {stuck_tab}: {what} (kind {}){}", kind.0, if rebuild { "; making the page again" } else { "" }));
                if rebuild {
                    tell(&stuck_app, Event::Stuck { tab: stuck_tab.clone(), whole, why: what.into() });
                }
                Ok(())
            })),
            &mut token,
        )?;
        let closing = tab.clone();
        core.add_WindowCloseRequested(
            &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                tell(&app, Event::Closed { tab: closing.clone() });
                Ok(())
            })),
            &mut token,
        )?;
        // Every request passes the protection level; a refused one gets an empty answer.
        let download_tab = tab.clone();
        core.AddWebResourceRequestedFilter(windows_core::w!("*"), COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL)?;
        core.add_WebResourceRequested(
            &WebResourceRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut uri = PWSTR::null();
                args.Request()?.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                let mut context = COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL;
                args.ResourceContext(&mut context)?;
                // The page itself loads (what you open is yours to open; pop-ups
                // and redirects to listed sites are stopped before they get here).
                let top = context == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_DOCUMENT && main_navigation(&tab).as_deref() == Some(uri.as_str());
                if top {
                    return Ok(());
                }
                let site = view::site_of(&tab);
                if view::protection().blocks(&uri, &site, &view::page_of(&site), kind_of(context)) {
                    crate::browser::note(&tab, format!("blocked by protection: {}", uri.chars().take(200).collect::<String>()));
                    let refused = environment.CreateWebResourceResponse(None, 403, &HSTRING::from("Blocked"), &HSTRING::new())?;
                    args.SetResponse(&refused)?;
                }
                Ok(())
            })),
            &mut token,
        )?;
        watch_downloads(&core, download_tab)?;
        Ok(())
    }

    unsafe fn watch_downloads(core: &ICoreWebView2, download_tab: String) -> windows_core::Result<()> {
        let mut token = 0;
        if let Ok(core4) = core.cast::<ICoreWebView2_4>() {
            core4.add_DownloadStarting(
                &DownloadStartingEventHandler::create(Box::new(move |_, args| {
                    if let Some(operation) = args.and_then(|a| a.DownloadOperation().ok()) {
                        let mut uri = PWSTR::null();
                        if operation.Uri(&mut uri).is_ok() {
                            // Keyed as Tauri hands the address to track_download (parsed and
                            // written out again), or an address with a space or an accent never
                            // matched: no progress, no reason when it failed, and Stop couldn't
                            // find it (embre, 3 December: "downloads appear to stall").
                            let uri = super::download_address(&take_pwstr(uri));
                            // How far it has come, for the progress bar in Downloads.
                            let key = (download_tab.clone(), uri.clone());
                            let mut progress_token = 0;
                            let _ = operation.add_BytesReceivedChanged(
                                &BytesReceivedChangedEventHandler::create(Box::new(move |sender, _| {
                                    if let Some(operation) = sender {
                                        let (mut got, mut whole) = (0i64, 0i64);
                                        let _ = operation.BytesReceived(&mut got);
                                        let _ = operation.TotalBytesToReceive(&mut whole);
                                        super::note_progress(key.clone(), got.max(0) as u64, (whole > 0).then_some(whole as u64));
                                    }
                                    Ok(())
                                })),
                                &mut progress_token,
                            );
                            OPERATIONS.with(|o| o.borrow_mut().insert((download_tab.clone(), uri), operation));
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )?;
        }
        // Many files from one page (a list of books queued together): allowed, never
        // left waiting on a prompt nobody sees in a hidden tab (embre, 3 December:
        // "downloads get dropped entirely"). Every file still lands in Downloads to answer.
        let mut permission_token = 0;
        core.add_PermissionRequested(
            &PermissionRequestedEventHandler::create(Box::new(|_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_PERMISSION_KIND::default();
                args.PermissionKind(&mut kind)?;
                if kind == COREWEBVIEW2_PERMISSION_KIND_MULTIPLE_AUTOMATIC_DOWNLOADS {
                    args.SetState(COREWEBVIEW2_PERMISSION_STATE_ALLOW)?;
                }
                Ok(())
            })),
            &mut permission_token,
        )?;
        Ok(())
    }

    /// Ctrl+Shift+R: the page again from the site, skipping saved copies.
    /// Mutes or unmutes everything the tab's page plays (it stays so on other pages).
    pub fn mute(view: &tauri::Webview, on: bool) -> tauri::Result<()> {
        view.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2().and_then(|core| core.cast::<ICoreWebView2_8>()) {
                let _ = core.SetIsMuted(on);
            }
        })
    }

    pub fn reload_fresh(view: &tauri::Webview) -> tauri::Result<()> {
        view.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                let _ = core.CallDevToolsProtocolMethod(windows_core::w!("Page.reload"), windows_core::w!("{\"ignoreCache\":true}"), &done);
            }
        })
    }

    pub fn travel_one(view: &tauri::Webview, forward: bool) -> tauri::Result<()> {
        view.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = if forward { core.GoForward() } else { core.GoBack() };
            }
        })
    }

    fn redirects(core: &ICoreWebView2, app: tauri::AppHandle, tab: String) -> windows_core::Result<()> {
        let previous = RefCell::new(None::<(u64, String)>);
        let mut token = 0;
        unsafe {
            core.add_NavigationStarting(
                &NavigationStartingEventHandler::create(Box::new(move |sender, args| {
                    let Some(args) = args else { return Ok(()) };
                    let mut redirected = BOOL::default();
                    let mut user = BOOL::default();
                    let mut nav = 0u64;
                    let mut target = PWSTR::null();
                    args.IsRedirected(&mut redirected)?;
                    args.IsUserInitiated(&mut user)?;
                    args.NavigationId(&mut nav)?;
                    args.Uri(&mut target)?;
                    let url = take_pwstr(target);
                    let Ok(to) = super::web_url(&url) else { return Ok(()) };
                    let explicit = !redirected.as_bool() && view::consume_app_navigation(&tab, &to);
                    crate::browser::note(&tab, format!("navigation starting: {url} (by a click: {}, redirect: {}, asked by TBV: {explicit})", user.as_bool(), redirected.as_bool()));
                    let from = if redirected.as_bool() {
                        previous.borrow().as_ref().filter(|(id, _)| *id == nav).map(|(_, uri)| uri.clone())
                    } else if !user.as_bool() && !explicit {
                        sender.and_then(|view| {
                            let mut source = PWSTR::null();
                            view.Source(&mut source).ok()?;
                            Some(take_pwstr(source))
                        })
                    } else { None };
                    previous.replace(Some((nav, url.clone())));
                    MAIN_NAVIGATIONS.with(|m| m.borrow_mut().insert(tab.clone(), url.clone()));
                    // A page sending you on, without a click, to a site on the block lists.
                    if !user.as_bool() && !explicit {
                        let site = view::site_of(&tab);
                        if view::protection().blocks(&url, &site, &view::page_of(&site), "document") {
                            crate::browser::note(&tab, "  stopped: the page tried to send you to a site on the block lists");
                            args.SetCancel(true)?;
                            tell(&app, Event::Redirect { tab: tab.clone(), from: view::page_of(&site), url, ask: false });
                            return Ok(());
                        }
                    }
                    if let Some(from) = from {
                        let Ok(mut source) = super::web_url(&from) else { return Ok(()) };
                        source.set_fragment(None);
                        let mut target = to;
                        target.set_fragment(None);
                        if !redirected.as_bool() && source == target {
                            return Ok(());
                        }
                        if super::same_site(&source, &target) {
                            return Ok(());
                        }
                        let mode = view::protection().redirect_mode(source.host_str().unwrap_or(""));
                        if mode != RedirectMode::Allow {
                            crate::browser::note(&tab, format!("  stopped by the Automatic redirects setting ({mode:?})"));
                            args.SetCancel(true)?;
                            tell(&app, Event::Redirect { tab: tab.clone(), from, url, ask: mode == RedirectMode::Ask });
                        }
                    }
                    Ok(())
                })),
                &mut token,
            )
        }
    }

    /// Ctrl + mouse wheel and touchscreen pinch zoom the page, and a link's
    /// address shows while the pointer is on it (embre, 22 December).
    /// Ctrl + plus/minus/0 go through TBV's steps instead (tab_keys). A zoom the
    /// page got this way is told to TBV, which keeps it as the site's zoom.
    unsafe fn zoom_control(core: &ICoreWebView2, platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle, tab: String) -> windows_core::Result<()> {
        let settings = core.Settings()?;
        settings.SetIsZoomControlEnabled(true)?;
        // A link's address shows at the bottom left while the pointer is on it, as in Edge.
        let _ = settings.SetIsStatusBarEnabled(true);
        if let Ok(settings) = settings.cast::<ICoreWebView2Settings5>() {
            let _ = settings.SetIsPinchZoomEnabled(true);
        }
        let mut token = 0i64;
        platform.controller().add_ZoomFactorChanged(
            &ZoomFactorChangedEventHandler::create(Box::new(move |controller, _| {
                let Some(controller) = controller else { return Ok(()) };
                let mut zoom = 1.0f64;
                controller.ZoomFactor(&mut zoom)?;
                // TBV's own change (the site's saved zoom) needs no telling.
                if (zoom - view::zoom_of(&tab)).abs() < 0.005 {
                    return Ok(());
                }
                view::note_zoom(&tab, zoom);
                tell(&app, Event::Zoom { tab: tab.clone(), zoom });
                Ok(())
            })),
            &mut token,
        )
    }

    /// Tab shortcuts and Alt navigation work while a native page has the keyboard.
    /// Shift separates the app's screen history from the webpage's history.
    unsafe fn tab_keys(platform: &tauri::webview::PlatformWebview, app: tauri::AppHandle, tab: String) -> windows_core::Result<()> {
        use windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_ESCAPE, VK_LEFT, VK_LWIN, VK_MENU, VK_RIGHT, VK_RWIN, VK_SHIFT, VK_TAB};
        let mut token = 0i64;
        platform.controller().add_AcceleratorKeyPressed(
            &AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let mut kind = COREWEBVIEW2_KEY_EVENT_KIND::default();
                args.KeyEventKind(&mut kind)?;
                if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                    return Ok(());
                }
                let shift = GetKeyState(VK_SHIFT.0 as i32) < 0;
                let ctrl = GetKeyState(VK_CONTROL.0 as i32) < 0;
                let alt = GetKeyState(VK_MENU.0 as i32) < 0;
                let meta = GetKeyState(VK_LWIN.0 as i32) < 0 || GetKeyState(VK_RWIN.0 as i32) < 0;
                let mut key = 0u32;
                args.VirtualKey(&mut key)?;
                if key == VK_ESCAPE.0 as u32 && !ctrl && !alt && !meta && crate::menu_popup::dismiss_from_browser(&app) {
                    args.SetHandled(true)?;
                    return Ok(());
                }
                // Esc brings a full-screen page back, as in other browsers.
                if key == VK_ESCAPE.0 as u32 && !ctrl && !alt && !meta && view::full_screen_tab().as_deref() == Some(tab.as_str()) {
                    args.SetHandled(true)?;
                    let app = app.clone();
                    let _ = app.clone().run_on_main_thread(move || view::leave_full_screen(&app));
                    return Ok(());
                }
                if meta {
                    return Ok(());
                }
                let what = if ctrl && alt {
                    // Ctrl+Alt+T: a new private tab. Ctrl+Alt+arrows: TBV's own
                    // screens, as everywhere else (embre, 12 December).
                    // Ctrl+Alt+Shift+R refreshes all of TBV (embre, 22 December).
                    match (key, shift) {
                        (0x54, false) => "newPrivateTab",
                        (0x52, true) => "refreshApp",
                        (k, false) if k == VK_LEFT.0 as u32 => "appBack",
                        (k, false) if k == VK_RIGHT.0 as u32 => "appForward",
                        _ => return Ok(()),
                    }
                } else if !ctrl && !alt {
                    return Ok(());
                } else if alt {
                    match (key, shift) {
                        (k, false) if k == VK_LEFT.0 as u32 => "pageBack",
                        (k, false) if k == VK_RIGHT.0 as u32 => "pageForward",
                        _ => return Ok(()),
                    }
                } else {
                    match (key, shift) {
                        // Ctrl+L, as in other browsers (Ctrl+K retired, embre 22 December).
                        (0x4C, false) => "focusAddress",
                        // Ctrl+F: TBV's Find on page, with its count, not Edge's own bar.
                        (0x46, false) => "find",
                        // Ctrl + plus / minus / 0 (and the number pad's): zoom, by TBV's steps.
                        (0xBB | 0x6B, _) => "zoomIn",
                        (0xBD | 0x6D, false) => "zoomOut",
                        (0x30 | 0x60, false) => "zoomReset",
                        (0x52, true) => "reloadPage",
                        (0x44, false) => "bookmarkPage",
                        (0x54, false) => "newTab",
                        (0x54, true) => "reopenTab",
                        (0x57, false) => "closeTab",
                        (k, false) if k == VK_TAB.0 as u32 => "nextTab",
                        (k, true) if k == VK_TAB.0 as u32 => "previousTab",
                        _ => return Ok(()),
                    }
                };
                args.SetHandled(true)?;
                if what == "reloadPage" {
                    if let Some(view) = app.get_webview(&view::label(&tab)) {
                        let _ = reload_fresh(&view);
                    }
                    return Ok(());
                }
                if matches!(what, "focusAddress" | "find" | "newTab" | "newPrivateTab" | "bookmarkPage") {
                    let (app, tab) = (app.clone(), tab.clone());
                    let dispatcher = app.clone();
                    let _ = dispatcher.run_on_main_thread(move || {
                        if let Some(main) = app.get_webview("main") {
                            let _ = main.set_focus();
                        }
                        tell(&app, Event::Key { tab, key: what.into() });
                    });
                } else {
                    tell(&app, Event::Key { tab: tab.clone(), key: what.into() });
                }
                Ok(())
            })),
            &mut token,
        )
    }

    /// A link's right-click menu gets TBV's own items at the top.
    unsafe fn context_menu(core: &ICoreWebView2, environment: ICoreWebView2Environment, app: tauri::AppHandle, tab: String) -> windows_core::Result<()> {
        let core = core.cast::<ICoreWebView2_11>()?;
        let environment = environment.cast::<ICoreWebView2Environment9>()?;
        let mut token = 0i64;
        core.add_ContextMenuRequested(
            &ContextMenuRequestedEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()) };
                let target = args.ContextMenuTarget()?;
                let items = args.MenuItems()?;
                // Any part of a page can be taken off it (an advert, a sign-up box).
                {
                    let mut count = 0u32;
                    items.Count(&mut count)?;
                    let remove = environment.CreateContextMenuItem(windows_core::w!("Remove from page"), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
                    // Where the right-click was: a part of the page that comes
                    // from another site (most adverts) is a page of its own.
                    let mut main_frame = BOOL::default();
                    target.IsRequestedForMainFrame(&mut main_frame)?;
                    let mut frame_uri = PWSTR::null();
                    target.FrameUri(&mut frame_uri)?;
                    let frame_uri = take_pwstr(frame_uri);
                    let mut spot = windows::Win32::Foundation::POINT::default();
                    args.Location(&mut spot)?;
                    let (app, tab) = (app.clone(), tab.clone());
                    let mut chosen = 0i64;
                    remove.add_CustomItemSelected(
                        &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                            if main_frame.as_bool() {
                                crate::browser::note(&tab, "remove from page chosen on the page itself");
                            } else {
                                crate::browser::note(&tab, format!("remove from page chosen inside a page within the page: {frame_uri}"));
                            }
                            if let Some(view) = app.get_webview(&view::label(&tab)) {
                                // Inside a frame, the page can't see the click: TBV says where it was.
                                let _ = if main_frame.as_bool() {
                                    view.eval("window.__tbvRemoveLast && window.__tbvRemoveLast()")
                                } else {
                                    view.eval(format!("window.__tbvRemoveAt && window.__tbvRemoveAt({}, {}, {})", spot.x, spot.y, view::zoom_of(&tab)))
                                };
                            }
                            Ok(())
                        })),
                        &mut chosen,
                    )?;
                    if count > 0 {
                        let separator = environment.CreateContextMenuItem(windows_core::w!(""), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)?;
                        items.InsertValueAtIndex(count, &separator)?;
                    }
                    items.Count(&mut count)?;
                    items.InsertValueAtIndex(count, &remove)?;
                }
                // Selected words: Translate "…" and Search <engine> for "…" at the top (embre, 22 December).
                let mut selected = BOOL::default();
                target.HasSelection(&mut selected)?;
                if selected.as_bool() {
                    let mut text = PWSTR::null();
                    target.SelectionText(&mut text)?;
                    let text = take_pwstr(text).split_whitespace().collect::<Vec<_>>().join(" ");
                    if !text.is_empty() {
                        let shown = super::short_quote(&text);
                        let engine = super::search_name();
                        let mut at = 0u32;
                        for (label, action) in [(format!("Translate \u{201c}{shown}\u{201d}"), "translate"), (format!("Search {engine} for \u{201c}{shown}\u{201d}"), "search")] {
                            let item = environment.CreateContextMenuItem(&HSTRING::from(label), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
                            let (app, tab, text) = (app.clone(), tab.clone(), text.clone());
                            let mut chosen = 0i64;
                            item.add_CustomItemSelected(
                                &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                                    tell(&app, Event::Menu { tab: tab.clone(), action: action.into(), url: text.clone() });
                                    Ok(())
                                })),
                                &mut chosen,
                            )?;
                            items.InsertValueAtIndex(at, &item)?;
                            at += 1;
                        }
                        let separator = environment.CreateContextMenuItem(windows_core::w!(""), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)?;
                        items.InsertValueAtIndex(at, &separator)?;
                    }
                }
                // A video's menu gets Video reader view, just below Picture in picture.
                let mut kind = COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND::default();
                target.Kind(&mut kind)?;
                if kind == COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_VIDEO {
                    let item = environment.CreateContextMenuItem(windows_core::w!("Video reader view"), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
                    let (app, tab) = (app.clone(), tab.clone());
                    let mut chosen = 0i64;
                    item.add_CustomItemSelected(
                        &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                            tell(&app, Event::Menu { tab: tab.clone(), action: "videoReader".into(), url: String::new() });
                            Ok(())
                        })),
                        &mut chosen,
                    )?;
                    let mut count = 0u32;
                    items.Count(&mut count)?;
                    let mut at = 0u32;
                    for i in 0..count {
                        let mut name = PWSTR::null();
                        items.GetValueAtIndex(i)?.Name(&mut name)?;
                        if take_pwstr(name).to_ascii_lowercase().contains("pictureinpicture") {
                            at = i + 1;
                        }
                    }
                    items.InsertValueAtIndex(at, &item)?;
                }
                // A picture's menu gets Set as book cover, at the top (embre, 26 December:
                // the computer only; the phone's press-and-hold menu can't offer it).
                if kind == COREWEBVIEW2_CONTEXT_MENU_TARGET_KIND_IMAGE {
                    let mut has_source = BOOL::default();
                    target.HasSourceUri(&mut has_source)?;
                    if has_source.as_bool() {
                        let mut source = PWSTR::null();
                        target.SourceUri(&mut source)?;
                        let source = take_pwstr(source);
                        if source.starts_with("https://") {
                            let item = environment.CreateContextMenuItem(windows_core::w!("Set as book cover"), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
                            let (app, tab) = (app.clone(), tab.clone());
                            let mut chosen = 0i64;
                            item.add_CustomItemSelected(
                                &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                                    tell(&app, Event::Menu { tab: tab.clone(), action: "cover".into(), url: source.clone() });
                                    Ok(())
                                })),
                                &mut chosen,
                            )?;
                            items.InsertValueAtIndex(0, &item)?;
                            let separator = environment.CreateContextMenuItem(windows_core::w!(""), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_SEPARATOR)?;
                            items.InsertValueAtIndex(1, &separator)?;
                        }
                    }
                }
                let mut has = BOOL::default();
                target.HasLinkUri(&mut has)?;
                if !has.as_bool() {
                    return Ok(());
                }
                let mut uri = PWSTR::null();
                target.LinkUri(&mut uri)?;
                let link = take_pwstr(uri);
                if !(link.starts_with("https://") || link.starts_with("http://")) {
                    return Ok(());
                }
                // WebView2's own "Open link in new window" would open a tab anyway; TBV's says so.
                let mut count = 0u32;
                items.Count(&mut count)?;
                for i in (0..count).rev() {
                    let mut name = PWSTR::null();
                    items.GetValueAtIndex(i)?.Name(&mut name)?;
                    if take_pwstr(name) == "openLinkInNewWindow" {
                        items.RemoveValueAtIndex(i)?;
                    }
                }
                for (at, (label, action)) in super::link_menu(&link).into_iter().enumerate() {
                    let item = environment.CreateContextMenuItem(&HSTRING::from(label), None::<&windows::Win32::System::Com::IStream>, COREWEBVIEW2_CONTEXT_MENU_ITEM_KIND_COMMAND)?;
                    let (app, tab, link) = (app.clone(), tab.clone(), link.clone());
                    let mut chosen = 0i64;
                    item.add_CustomItemSelected(
                        &CustomItemSelectedEventHandler::create(Box::new(move |_, _| {
                            tell(&app, Event::Menu { tab: tab.clone(), action: action.into(), url: link.clone() });
                            Ok(())
                        })),
                        &mut chosen,
                    )?;
                    items.InsertValueAtIndex(at as u32, &item)?;
                }
                Ok(())
            })),
            &mut token,
        )
    }

    /// The page's cookies for `url` and the web view's user agent, so TBV's own
    /// download of a file the page offered is signed in as the page was.
    pub fn sign_in(view: &tauri::Webview, url: &str) -> tbv_core::opds::PageSignIn {
        let ask = |method: &'static str, params: String| -> Option<serde_json::Value> {
            let (send, receive) = std::sync::mpsc::channel::<String>();
            view.with_webview(move |platform| unsafe {
                let Ok(core) = platform.controller().CoreWebView2() else { return };
                let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, answer| {
                    let _ = send.send(answer);
                    Ok(())
                }));
                let _ = core.CallDevToolsProtocolMethod(&HSTRING::from(method), &HSTRING::from(params), &done);
            })
            .ok()?;
            serde_json::from_str(&receive.recv_timeout(std::time::Duration::from_secs(5)).ok()?).ok()
        };
        let cookie = ask("Network.getCookies", serde_json::json!({ "urls": [url] }).to_string())
            .and_then(|answer| {
                let pairs: Vec<String> = answer["cookies"].as_array()?.iter().filter_map(|c| Some(format!("{}={}", c["name"].as_str()?, c["value"].as_str()?))).collect();
                (!pairs.is_empty()).then(|| pairs.join("; "))
            });
        let user_agent = ask("Browser.getVersion", "{}".into()).and_then(|answer| answer["userAgent"].as_str().map(str::to_string));
        tbv_core::opds::PageSignIn { cookie, user_agent }
    }

    /// The pages behind and ahead, from the web view's own history.
    pub fn travelled(view: &tauri::Webview) -> crate::CommandResult<super::Travelled> {
        let (send, receive) = std::sync::mpsc::channel::<String>();
        view.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(move |_, answer| {
                let _ = send.send(answer);
                Ok(())
            }));
            let _ = core.CallDevToolsProtocolMethod(windows_core::w!("Page.getNavigationHistory"), windows_core::w!("{}"), &done);
        })
        .map_err(|e| e.to_string())?;
        let answer = receive.recv_timeout(std::time::Duration::from_secs(5)).map_err(|_| "The page took too long to answer.".to_string())?;
        #[derive(serde::Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct History {
            current_index: usize,
            entries: Vec<super::Visited>,
        }
        let history: History = serde_json::from_str(&answer).map_err(|e| e.to_string())?;
        let at = history.current_index.min(history.entries.len());
        // Blank and data pages are left out, so each keeps its real distance.
        let web = |(step, v): (usize, &super::Visited)| v.url.starts_with("http").then(|| super::Visited { step: Some(step as i64 + 1), ..v.clone() });
        Ok(super::Travelled {
            back: history.entries[..at].iter().rev().enumerate().filter_map(web).collect(),
            forward: history.entries.iter().skip(at + 1).enumerate().filter_map(web).collect(),
            known: true,
        })
    }

    /// Why a page couldn't open, for TBV's page; None for what isn't a real
    /// failure (stopped, or a link that became a download).
    fn failure(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> Option<&'static str> {
        Some(match status {
            COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED => "You're not connected to the internet.",
            COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED => "TBV couldn't find this site. Check the address, or your internet connection.",
            COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT => "The site took too long to answer.",
            COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT | COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE | COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET => {
                "TBV couldn't reach this site. It may be down, or your connection may have dropped."
            }
            COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_EXPIRED | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_IS_INVALID | COREWEBVIEW2_WEB_ERROR_STATUS_CERTIFICATE_REVOKED => {
                "This site's security certificate isn't valid, so TBV didn't open it. Someone could be pretending to be the site."
            }
            COREWEBVIEW2_WEB_ERROR_STATUS_REDIRECT_FAILED => "The site kept sending TBV somewhere else, so it stopped.",
            _ => return None,
        })
    }

    /// Clears one site's cookies and storage, at its secure and plain addresses.
    pub fn clear_site(view: &tauri::Webview, host: String) {
        let _ = view.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let bare = host.strip_prefix("www.").unwrap_or(&host).to_string();
            let mut hosts = vec![host.clone()];
            if bare != host {
                hosts.push(bare.clone());
            } else {
                hosts.push(format!("www.{host}"));
            }
            for host in hosts {
                for scheme in ["https", "http"] {
                    let params = serde_json::json!({ "origin": format!("{scheme}://{host}"), "storageTypes": "all" }).to_string();
                    let done = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(|_, _| Ok(())));
                    let _ = core.CallDevToolsProtocolMethod(windows_core::w!("Storage.clearDataForOrigin"), &HSTRING::from(params), &done);
                }
            }
        });
    }

    /// Turns form memory on or off for a tab open now.
    pub fn form_memory(view: &tauri::Webview, on: bool) {
        let _ = view.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            if let Ok(settings) = core.Settings().and_then(|s| s.cast::<ICoreWebView2Settings4>()) {
                let _ = settings.SetIsGeneralAutofillEnabled(on);
            }
        });
    }

    /// Forgets what was typed in sites' forms. Saved passwords stay.
    pub fn clear_forms(view: &tauri::Webview) {
        let _ = view.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = clear_forms_now(&core);
            }
        });
    }

    unsafe fn clear_forms_now(core: &ICoreWebView2) -> windows_core::Result<()> {
        let profile = core.cast::<ICoreWebView2_13>()?.Profile()?.cast::<ICoreWebView2Profile2>()?;
        let done = webview2_com::ClearBrowsingDataCompletedHandler::create(Box::new(|_| Ok(())));
        profile.ClearBrowsingData(COREWEBVIEW2_BROWSING_DATA_KINDS_GENERAL_AUTOFILL, &done)
    }

    thread_local! {
        /// What the last Share asked for, taken away before the next one.
        static SHARING: std::cell::Cell<Option<i64>> = const { std::cell::Cell::new(None) };
    }

    /// Windows' own Share panel, for the page in front.
    pub fn share(app: &tauri::AppHandle, url: String, title: String) -> crate::CommandResult<()> {
        share_on_main(app, Shared::Link(url), title)
    }

    /// Windows' own Share panel for a few words, like a Signet (Attunement › Account).
    pub fn share_text(app: &tauri::AppHandle, text: String, title: String) -> crate::CommandResult<()> {
        share_on_main(app, Shared::Text(text), title)
    }

    enum Shared {
        Link(String),
        Text(String),
    }

    fn share_on_main(app: &tauri::AppHandle, what: Shared, title: String) -> crate::CommandResult<()> {
        use tauri::Manager;
        let window = app.get_window("main").ok_or("TBV's window isn't open.")?;
        let hwnd = window.hwnd().map_err(|e| e.to_string())?.0 as isize;
        let (send, receive) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let _ = send.send(unsafe { show_share(hwnd, what, title) }.map_err(|e| e.message()));
        })
        .map_err(|e| e.to_string())?;
        receive
            .recv_timeout(std::time::Duration::from_secs(10))
            .map_err(|_| "Windows didn't open its Share panel.".to_string())?
            .map_err(|_| "Windows couldn't open its Share panel. Copy the link instead.".to_string())
    }

    unsafe fn show_share(hwnd: isize, what: Shared, title: String) -> windows_core::Result<()> {
        use windows::ApplicationModel::DataTransfer::{DataRequestedEventArgs, DataTransferManager};
        use windows::Foundation::{TypedEventHandler, Uri};
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::Shell::IDataTransferManagerInterop;
        let hwnd = HWND(hwnd as _);
        let interop = windows_core::factory::<DataTransferManager, IDataTransferManagerInterop>()?;
        let manager: DataTransferManager = interop.GetForWindow(hwnd)?;
        if let Some(token) = SHARING.with(|s| s.take()) {
            let _ = manager.RemoveDataRequested(token);
        }
        let token = manager.DataRequested(&TypedEventHandler::<DataTransferManager, DataRequestedEventArgs>::new(move |_, args| {
            if let Some(args) = args.as_ref() {
                let data = args.Request()?.Data()?;
                data.Properties()?.SetTitle(&HSTRING::from(title.as_str()))?;
                match &what {
                    Shared::Link(url) => data.SetWebLink(&Uri::CreateUri(&HSTRING::from(url.as_str()))?)?,
                    Shared::Text(text) => data.SetText(&HSTRING::from(text.as_str()))?,
                }
            }
            Ok(())
        }))?;
        SHARING.with(|s| s.set(Some(token)));
        interop.ShowShareUIForWindow(hwnd)
    }

    /// A sign-in pop-up: it closes itself when the site is done with it.
    /// Opens `url` saying it came from `referrer`, as the page's own redirect
    /// would have (some sites only hand over a download that way). Without
    /// Windows' way to do that, it opens plainly.
    pub fn navigate_from(view: &tauri::Webview, url: tauri::Url, referrer: tauri::Url) -> tauri::Result<()> {
        view.with_webview(move |platform| unsafe {
            let Ok(core) = platform.controller().CoreWebView2() else { return };
            let to = HSTRING::from(url.as_str());
            let sent = (|| -> windows_core::Result<()> {
                let request = platform.environment().cast::<ICoreWebView2Environment2>()?.CreateWebResourceRequest(
                    &to,
                    &HSTRING::from("GET"),
                    None::<&::windows::Win32::System::Com::IStream>,
                    // Only the site, as browsers send it when going on to another site.
                    &HSTRING::from(format!("Referer: {}/", referrer.origin().ascii_serialization())),
                )?;
                core.cast::<ICoreWebView2_2>()?.NavigateWithWebResourceRequest(&request)
            })();
            if sent.is_err() {
                let _ = core.Navigate(&to);
            }
        })
    }

    pub fn popup(window: &tauri::WebviewWindow, tab: String) {
        let closing = window.clone();
        let _ = window.with_webview(move |platform| unsafe {
            if let Ok(core) = platform.controller().CoreWebView2() {
                let _ = watch_downloads(&core, tab);
                let mut token = 0i64;
                let _ = core.add_WindowCloseRequested(
                    &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                        let _ = closing.close();
                        Ok(())
                    })),
                    &mut token,
                );
            }
        });
    }

    pub fn finish_download(tab: &str, url: &str, success: bool) -> (Option<String>, bool) {
        super::forget_progress(&(tab.to_string(), url.to_string()));
        let operation = OPERATIONS.with(|items| items.borrow_mut().remove(&(tab.to_string(), url.to_string())));
        if success { return (None, false) }
        let mut reason = COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON::default();
        let Some(operation) = operation else { return (None, false) };
        if unsafe { operation.InterruptReason(&mut reason) }.is_err() { return (None, false) }
        // Every reason Windows' browser gives is named, so a failed download says why (embre, 21 November).
        let (message, security) = match reason {
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_MALICIOUS => ("Windows reported the file as potentially unsafe.", true),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_BLOCKED_BY_POLICY => ("A Windows policy blocked this download.", true),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_SECURITY_CHECK_FAILED => ("A Windows security check stopped the download.", true),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_ACCESS_DENIED => ("TBV wasn't allowed to save the file in its downloads folder.", true),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_FAILED => ("The file couldn't be saved on this computer.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_NO_SPACE => ("The device ran out of disk space.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_NAME_TOO_LONG => ("The file's name was too long to save.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_TOO_LARGE => ("The file is too large to save on this computer.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_TRANSIENT_ERROR => ("Saving the file briefly failed. Trying again may work.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_TOO_SHORT => ("The file arrived shorter than the site said it would be.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_FILE_HASH_MISMATCH => ("The file arrived damaged: it didn't match what the site sent.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_FAILED => ("The network connection failed during the download.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_TIMEOUT => ("The download timed out.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_DISCONNECTED => ("The internet connection dropped during the download.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_SERVER_DOWN => ("The site's server stopped answering.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NETWORK_INVALID_REQUEST => ("The site wouldn't accept the download request.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FAILED => ("The site's server had an error.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_NO_RANGE => ("The site couldn't carry on the download from where it stopped.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_BAD_CONTENT => ("The site doesn't have the file any more, or sent something else.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNAUTHORIZED => ("The site asked for a sign-in before it would send the file.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CERTIFICATE_PROBLEM => ("The site's security certificate had a problem.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_FORBIDDEN => ("The site refused to send the file.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_UNEXPECTED_RESPONSE => ("The site sent an answer the browser didn't expect.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CONTENT_LENGTH_MISMATCH => ("The site sent a different amount of data than it said it would.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_SERVER_CROSS_ORIGIN_REDIRECT => ("The site sent the download on to another site, which the browser doesn't allow.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED => ("The download was cancelled.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_SHUTDOWN => ("TBV closed before the download finished.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_PAUSED => ("The download was paused.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_DOWNLOAD_PROCESS_CRASHED => ("The browser's download process crashed.", false),
            COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_NONE => ("The download stopped without the browser giving a reason.", false),
            other => return (Some(format!("The browser stopped the download (reason {}).", other.0)), false),
        };
        (Some(message.into()), security)
    }

    pub fn cancel(app: &tauri::AppHandle, tab: String, url: String) -> crate::CommandResult<()> {
        let (send, receive) = std::sync::mpsc::channel();
        app.run_on_main_thread(move || {
            let operation = OPERATIONS.with(|items| items.borrow().get(&(tab, url)).cloned());
            let result = operation
                .ok_or_else(|| "The browser no longer has this transfer.".to_string())
                .and_then(|operation| unsafe { operation.Cancel() }.map_err(|error| error.to_string()));
            let _ = send.send(result);
        }).map_err(|error| error.to_string())?;
        receive.recv_timeout(std::time::Duration::from_secs(5))
            .map_err(|_| "The browser did not confirm cancellation.".to_string())?
    }
}

#[cfg(target_os = "macos")]
#[path = "browser_mac_redirects.rs"]
mod mac_redirects;

#[cfg(mobile)]
mod view {
    use super::Frame;
    use crate::protection::Protection;
    use crate::CommandResult;

    #[cfg(target_os = "ios")]
    fn ask(args: serde_json::Value) -> CommandResult<serde_json::Value> {
        tauri_plugin_tbv_ios::browser(args)
    }

    /// Android's test version has no browser yet.
    #[cfg(target_os = "android")]
    fn ask(_args: serde_json::Value) -> CommandResult<serde_json::Value> {
        Err("The browser isn't in the Android version yet.".into())
    }

    fn frame_of(frame: Frame) -> serde_json::Value {
        serde_json::json!({ "x": frame.x, "y": frame.y, "width": frame.width, "height": frame.height })
    }

    fn rules(protection: &Protection) -> serde_json::Value {
        use crate::protection::Level;
        crate::blocklists::want(protection.level);
        let mut args = serde_json::json!({ "level": protection.level_name(), "redirects": protection.redirects, "redirectAllowlist": protection.redirect_allowlist });
        // The shared lists, once they're on the phone: a file the phone
        // compiles once per version. Until then, TBV's own list.
        match (protection.level != Level::Off).then(|| crate::blocklists::apple_rules(protection.level, &protection.lowered, protection.level == Level::Strict)).flatten() {
            Some((id, path)) => {
                args["rules"] = serde_json::Value::String(String::new());
                args["rulesId"] = id.into();
                args["rulesFile"] = path.to_string_lossy().to_string().into();
            }
            None => args["rules"] = protection.apple_rules().into(),
        }
        args
    }

    pub fn show(_app: &tauri::AppHandle, tab: &str, url: Option<tauri::Url>, frame: Frame, protection: Option<Protection>, private: bool, background: bool) -> CommandResult<()> {
        let mut args = serde_json::json!({ "action": if background { "prepare" } else { "show" }, "tab": tab, "url": url.map(|u| u.to_string()), "frame": frame_of(frame), "incognito": private, "standIns": super::PAGE_SCRIPTS, "pip": super::all_frames_script() });
        if let Some(p) = protection {
            args["protection"] = rules(&p);
        }
        ask(args).map(|_| ())
    }

    pub fn place(_app: &tauri::AppHandle, frame: Frame) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "place", "frame": frame_of(frame) })).map(|_| ())
    }

    pub fn layout(_app: &tauri::AppHandle, panes: &[super::BrowserPane], active: &str) -> CommandResult<()> {
        let panes: Vec<_> = panes.iter().map(|pane| serde_json::json!({ "tab": pane.tab, "frame": frame_of(pane.frame) })).collect();
        ask(serde_json::json!({ "action": "layout", "panes": panes, "tab": active })).map(|_| ())
    }

    pub fn hide(_app: &tauri::AppHandle) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "hide" })).map(|_| ())
    }

    pub fn clear(_app: &tauri::AppHandle) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "clear" })).map(|_| ())
    }

    pub fn act(_app: &tauri::AppHandle, tab: &str, action: &str, url: Option<tauri::Url>, _referrer: Option<tauri::Url>) -> CommandResult<()> {
        // Apple's web view has no "skip saved copies" reload of its own here: a normal reload.
        let action = if action == "reloadFresh" { "reload" } else { action };
        ask(serde_json::json!({ "action": action, "tab": tab, "url": url.map(|u| u.to_string()) })).map(|_| ())
    }

    pub fn find(_app: &tauri::AppHandle, tab: &str, text: &str, backwards: bool) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "find", "tab": tab, "text": text, "backwards": backwards })).map(|_| ())
    }

    pub fn set_protection(_app: &tauri::AppHandle, protection: Protection) {
        let _ = ask(serde_json::json!({ "action": "protect", "protection": rules(&protection) }));
    }

    pub fn pip(_app: &tauri::AppHandle, tab: &str) -> CommandResult<String> {
        let answer = ask(serde_json::json!({ "action": "pip", "tab": tab }))?;
        Ok(answer.get("result").and_then(|r| r.as_str()).unwrap_or("none").to_owned())
    }

    pub fn keep_playing(_app: &tauri::AppHandle, on: bool) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "keepPlaying", "on": on, "pip": super::all_frames_script(), "script": super::keep_playing_now(on) })).map(|_| ())
    }

    /// Runs a script on every page open now, and gives new pages the latest
    /// first-run script (Apple's views keep their choices there).
    pub fn everywhere(_app: &tauri::AppHandle, script: &str) -> CommandResult<()> {
        let on = super::KEEP_PLAYING.load(std::sync::atomic::Ordering::Relaxed);
        ask(serde_json::json!({ "action": "keepPlaying", "on": on, "pip": super::all_frames_script(), "script": script })).map(|_| ())
    }

    pub fn run(_app: &tauri::AppHandle, tab: &str, script: &str) -> CommandResult<serde_json::Value> {
        let answer = ask(serde_json::json!({ "action": "run", "tab": tab, "script": script }))?;
        let text = answer.get("result").and_then(|r| r.as_str()).unwrap_or("null");
        Ok(serde_json::from_str(text).unwrap_or(serde_json::Value::Null))
    }

    pub fn cancel(_app: &tauri::AppHandle, id: &str) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "cancel", "id": id })).map(|_| ())
    }

    /// The text menu's own items: "<engine>\n<AI name or nothing>".
    #[cfg(target_os = "ios")]
    pub fn text_menu(text: &str) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "textMenu", "text": text })).map(|_| ())
    }

    pub fn zoom(_app: &tauri::AppHandle, tab: &str, zoom: f64) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "zoom", "tab": tab, "zoom": zoom })).map(|_| ())
    }

    /// The sites shown as on a computer, not their phone version.
    pub fn desktop_sites(_app: &tauri::AppHandle, hosts: Vec<String>) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "desktopSites", "text": hosts.join("\n") })).map(|_| ())
    }

    pub fn clear_site(_app: &tauri::AppHandle, host: &str) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "clearSite", "text": host })).map(|_| ())
    }

    pub fn share(_app: &tauri::AppHandle, url: &str, title: &str, anchor: Option<Frame>) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "share", "url": url, "text": title, "frame": anchor.map(frame_of) })).map(|_| ())
    }

    /// The Share sheet with plain words, such as a Signet.
    pub fn share_text(text: &str) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "shareText", "text": text })).map(|_| ())
    }

    /// The Share sheet with files on this phone, such as a book's own file.
    pub fn share_files(paths: &[std::path::PathBuf], anchor: Option<Frame>) -> CommandResult<()> {
        let text = paths.iter().map(|p| p.to_string_lossy()).collect::<Vec<_>>().join("\n");
        ask(serde_json::json!({ "action": "shareFiles", "text": text, "frame": anchor.map(frame_of) })).map(|_| ())
    }

    pub fn open_app(_app: &tauri::AppHandle, url: &str) -> CommandResult<()> {
        ask(serde_json::json!({ "action": "openApp", "url": url })).map(|_| ())
    }

    pub fn travelled(_app: &tauri::AppHandle, tab: &str) -> CommandResult<super::Travelled> {
        let answer = ask(serde_json::json!({ "action": "history", "tab": tab }))?;
        Ok(serde_json::from_value::<super::Travelled>(answer).map(|t| super::Travelled { known: true, ..t }).unwrap_or_default())
    }
}

/// Ctrl (Cmd on a Mac) or the middle button held as a link asked for a new
/// window: it opens behind, as in other browsers.
#[cfg(windows)]
fn sent_behind() -> bool {
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_MBUTTON};
    unsafe { GetKeyState(VK_CONTROL.0 as i32) < 0 || GetKeyState(VK_MBUTTON.0 as i32) < 0 }
}
/// The Mac's web view doesn't say which keys were held, so a new window
/// opens behind there as it always has.
#[cfg(all(desktop, not(windows)))]
fn sent_behind() -> bool {
    true
}

/// Run first on every page in Discover (see the two files).
/// Picture in picture on any video; runs in every frame (browser_pip.js).
const PIP_SCRIPT: &str = include_str!("browser_pip.js");
/// Keeps videos playing in the background, when chosen (browser_keep_playing.js).
const KEEP_PLAYING_SCRIPT: &str = include_str!("browser_keep_playing.js");
/// Tab sound where the web view has none of its own (Mac, iPad).
const SOUND_SCRIPT: &str = include_str!("browser_sound.js");

/// Attune › Discover › Keep videos playing in the background.
static KEEP_PLAYING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Fills TBV's Kobo sign-in code into kobo.com/activate (browser_kobo_code.js).
const KOBO_CODE_SCRIPT: &str = include_str!("browser_kobo_code.js");
/// A link's address at the bottom left while the pointer is on it (browser_link_hover.js), on the Mac.
const LINK_HOVER: &str = include_str!("browser_link_hover.js");

/// Keeps Tab out of sites' text boxes, when chosen (browser_tab_keys.js).
const TAB_KEYS_SCRIPT: &str = include_str!("browser_tab_keys.js");
/// Whether tabs remember what's typed in sites' forms (off unless chosen).
#[cfg_attr(not(windows), allow(dead_code))]
static FORM_MEMORY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
/// A file saying form entries are to be forgotten when the next tab opens
/// (none was open when asked). A file, so closing TBV first doesn't lose it.
#[cfg_attr(not(windows), allow(dead_code))]
fn clear_forms_marker(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    use tauri::Manager;
    app.path().app_local_data_dir().ok().map(|dir| dir.join("clear-form-entries"))
}
/// Attune › Discover › Tab doesn't fill in sites' suggestions.
static TAB_KEYS: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// What runs first in every frame of a page, with the choices in it.
fn all_frames_script() -> String {
    let start = |script: &str, on: &std::sync::atomic::AtomicBool| {
        let on = on.load(std::sync::atomic::Ordering::Relaxed);
        script.replacen("const ON = false;", if on { "const ON = true;" } else { "const ON = false;" }, 1)
    };
    let keep = start(KEEP_PLAYING_SCRIPT, &KEEP_PLAYING);
    let tab = start(TAB_KEYS_SCRIPT, &TAB_KEYS);
    let sound = if cfg!(windows) { "" } else { SOUND_SCRIPT };
    format!("{keep}\n{tab}\n{PIP_SCRIPT}\n{KOBO_CODE_SCRIPT}\n{sound}")
}

/// The script that changes the background choice on a page already open.
fn keep_playing_now(on: bool) -> String {
    format!("window.__tbvKeepPlaying ? window.__tbvKeepPlaying({on}) : 'null'")
}

const PAGE_SCRIPTS: &str = concat!(include_str!("browser_stand_ins.js"), "\n", include_str!("browser_page_tools.js"), "\n", include_str!("browser_page_report.js"), "\n", include_str!("browser_translate_card.js"), "\n", include_str!("browser_translate_page.js"));

/// A link for another app that TBV may open: never the computer's own files or a page's script.
fn app_link(url: &str) -> bool {
    let scheme = url.split(':').next().unwrap_or_default().to_ascii_lowercase();
    !scheme.is_empty() && !matches!(scheme.as_str(), "http" | "https" | "about" | "blob" | "data" | "file" | "javascript" | "vbscript" | "tauri" | "ipc" | "asset")
}

/// On iPhone and iPad: hears what Apple's web views did and passes it on to
/// TBV's page, as the computer's views do by themselves.
#[cfg(target_os = "android")]
pub fn listen(_app: tauri::AppHandle) {}

#[cfg(target_os = "ios")]
pub fn listen(app: tauri::AppHandle) {
    std::thread::spawn(move || loop {
        match tauri_plugin_tbv_ios::browser_event() {
            Some(event) => {
                remember_transfer(&event);
                crate::downloads::note(&event);
                let _ = app.emit_to(EventTarget::webview("main"), "browser-event", event);
            }
            // Not ready yet, or nothing happened: ask again shortly.
            None => std::thread::sleep(std::time::Duration::from_millis(500)),
        }
    });
}

/// Shows tab `tab` in `frame` (making it, at `url`, if it's new) and hides
/// the others. A new `private` tab keeps no cookies, storage or history.
#[tauri::command]
pub async fn browser_show(app: tauri::AppHandle, tab: String, url: Option<String>, frame: Frame, protection: Option<Protection>, private: Option<bool>, background: Option<bool>) -> CommandResult<()> {
    let tab = tab_name(&tab)?;
    let url = url.as_deref().map(web_url).transpose()?;
    view::show(&app, &tab, url, frame, protection, private.unwrap_or(false), background.unwrap_or(false))
}

/// Places only the named panes. Other tabs keep their pages while hidden.
#[tauri::command]
pub async fn browser_layout(app: tauri::AppHandle, panes: Vec<BrowserPane>, active: String) -> CommandResult<()> {
    let active = tab_name(&active)?;
    if panes.len() > 2 || (panes.len() == 2 && panes[0].tab == panes[1].tab) {
        return Err("Discover can show up to two different tabs.".into());
    }
    for pane in &panes {
        tab_name(&pane.tab)?;
        let Frame { x, y, width, height } = pane.frame;
        if ![x, y, width, height].iter().all(|value| value.is_finite()) || width <= 0.0 || height <= 0.0 {
            return Err("That browser pane has an invalid size.".into());
        }
    }
    view::layout(&app, &panes, &active)
}

/// Moves the tab in front when the space for it moves or changes size.
#[tauri::command]
pub async fn browser_place(app: tauri::AppHandle, frame: Frame) -> CommandResult<()> {
    view::place(&app, frame)
}

/// Hides every tab (another page is showing, or a dialog is open). They keep their pages.
#[tauri::command]
pub async fn browser_hide(app: tauri::AppHandle) -> CommandResult<()> {
    view::hide(&app)
}

/// `go` (to `url`), `back`, `forward`, `reload`, `stop` or `close`, in tab `tab`.
#[tauri::command]
pub async fn browser_act(app: tauri::AppHandle, tab: String, action: String, url: Option<String>, referrer: Option<String>) -> CommandResult<()> {
    let tab = tab_name(&tab)?;
    let url = url.as_deref().map(web_url).transpose()?;
    let referrer = referrer.as_deref().and_then(|r| web_url(r).ok());
    view::act(&app, &tab, &action, url, referrer)
}

/// Clears every site's cookies, saved logins and storage.
#[tauri::command]
pub async fn browser_clear(app: tauri::AppHandle) -> CommandResult<()> {
    view::clear(&app)
}

/// Finds `text` on the tab's page, the next one each time (or the one before).
#[tauri::command]
pub async fn browser_find(app: tauri::AppHandle, tab: String, text: String, backwards: bool) -> CommandResult<()> {
    let tab = tab_name(&tab)?;
    view::find(&app, &tab, &text, backwards)
}

/// The search engine's name for the page menu's "Search <engine> for", as chosen in Attune › Discover.
static SEARCH_NAME: Mutex<String> = Mutex::new(String::new());

#[cfg_attr(not(windows), allow(dead_code))]
fn search_name() -> String {
    SEARCH_NAME.lock().ok().map(|n| n.clone()).filter(|n| !n.is_empty()).unwrap_or_else(|| "DuckDuckGo".into())
}

/// The start of selected words for a menu item, cut with "…" past 24 letters.
#[cfg_attr(not(windows), allow(dead_code))]
fn short_quote(text: &str) -> String {
    const MOST: usize = 24;
    if text.chars().count() <= MOST {
        return text.to_owned();
    }
    format!("{}\u{2026}", text.chars().take(MOST).collect::<String>().trim_end())
}

/// Also the AI set up in Attunement, by its name, for iPhone and iPad's text
/// menu ("Search <engine>", "Translate with <AI>").
#[tauri::command]
pub async fn browser_search_name(name: String, ai: Option<String>) -> CommandResult<()> {
    let name: String = name.chars().take(40).collect();
    if let Ok(mut kept) = SEARCH_NAME.lock() {
        kept.clone_from(&name);
    }
    #[cfg(target_os = "ios")]
    {
        let ai: String = ai.unwrap_or_default().chars().take(40).collect();
        let text = format!("{name}\n{ai}");
        tauri::async_runtime::spawn_blocking(move || view::text_menu(&text)).await.map_err(|e| e.to_string())??;
    }
    #[cfg(not(target_os = "ios"))]
    let _ = ai;
    Ok(())
}

/// The protection level changed, or a site's was lowered.
#[tauri::command]
pub async fn browser_protect(app: tauri::AppHandle, protection: Protection) -> CommandResult<()> {
    view::set_protection(&app, protection);
    Ok(())
}

/// Reader mode: runs TBV's article finder (Readability, sent by TBV's page)
/// on the tab's page and answers the article, or null when there's none.
/// Reload Nexus, or a stuck page made again: what each tab did lately goes in
/// TBV's log first, so what happened can still be read after (embre, 5 December).
#[tauri::command]
pub async fn browser_log_stuck(reason: String) -> CommandResult<()> {
    let reports: Vec<(String, Vec<String>)> = REPORT
        .lock()
        .ok()
        .and_then(|all| all.as_ref().map(|all| all.iter().map(|(tab, lines)| (tab.clone(), lines.iter().rev().take(25).rev().cloned().collect())).collect()))
        .unwrap_or_default();
    let mut text = format!("{}\n", reason.chars().take(300).collect::<String>());
    for (tab, lines) in reports {
        text.push_str(&format!("tab {tab}:\n"));
        for line in lines {
            text.push_str(&format!("  {}\n", line.chars().take(300).collect::<String>()));
        }
    }
    crate::errlog::write("nexus", text.trim_end());
    Ok(())
}

#[tauri::command]
pub async fn browser_read(app: tauri::AppHandle, tab: String, script: String) -> CommandResult<serde_json::Value> {
    let tab = tab_name(&tab)?;
    tauri::async_runtime::spawn_blocking(move || view::run(&app, &tab, &script)).await.map_err(|e| e.to_string())?
}

/// Attune › Discover › Tab doesn't take sites' suggestions: for the
/// tabs opened from now on, and the pages open now.
#[tauri::command]
pub async fn browser_tab_keys(app: tauri::AppHandle, on: bool) -> CommandResult<()> {
    TAB_KEYS.store(on, std::sync::atomic::Ordering::Relaxed);
    let script = format!("window.__tbvTabKeys ? window.__tbvTabKeys({on}) : 'null'");
    tauri::async_runtime::spawn_blocking(move || view::everywhere(&app, &script)).await.map_err(|e| e.to_string())?
}

/// Attune › Discover › Remember what I type in forms (Windows; off
/// unless chosen): for the tabs open now and those opened from now on.
#[tauri::command]
pub async fn browser_form_memory(app: tauri::AppHandle, on: bool) -> CommandResult<()> {
    FORM_MEMORY.store(on, std::sync::atomic::Ordering::Relaxed);
    #[cfg(windows)]
    for view in view::tabs(&app) {
        windows::form_memory(&view, on);
    }
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

/// Attune › Discover › Clear saved form entries. Passwords stay. With
/// no tab open, it's done as the next one opens.
#[tauri::command]
pub async fn browser_clear_forms(app: tauri::AppHandle) -> CommandResult<()> {
    #[cfg(windows)]
    match view::tabs(&app).first() {
        Some(view) => windows::clear_forms(view),
        None => {
            let marker = clear_forms_marker(&app).ok_or("TBV's data folder couldn't be found.")?;
            if let Some(dir) = marker.parent() {
                std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
            }
            std::fs::write(&marker, b"").map_err(|e| e.to_string())?;
        }
    }
    #[cfg(not(windows))]
    let _ = app;
    Ok(())
}

/// Attune › Discover › Keep videos playing in the background.
#[tauri::command]
pub async fn browser_keep_playing(app: tauri::AppHandle, on: bool) -> CommandResult<()> {
    KEEP_PLAYING.store(on, std::sync::atomic::Ordering::Relaxed);
    tauri::async_runtime::spawn_blocking(move || view::keep_playing(&app, on)).await.map_err(|e| e.to_string())?
}

/// Discover's Picture in picture button: popped, exited, refused or none.
#[tauri::command]
pub async fn browser_pip(app: tauri::AppHandle, tab: String) -> CommandResult<String> {
    let tab = tab_name(&tab)?;
    tauri::async_runtime::spawn_blocking(move || view::pip(&app, &tab)).await.map_err(|e| e.to_string())?
}

/// Eidolon: the video playing in the tab (or in a page within it), and the
/// page's other videos, each with an address TBV's own player can play it from; the page's own
/// copy is paused. None when there's no video, and kind "dash" or "none" when
/// TBV can't play the one there.
#[tauri::command]
pub async fn browser_video(app: tauri::AppHandle, tab: String) -> CommandResult<Option<serde_json::Value>> {
    let tab = tab_name(&tab)?;
    let found = tauri::async_runtime::spawn_blocking(move || {
        view::run(&app, &tab, "window.__tbvVideoNow ? window.__tbvVideoNow(true) : 'none'")
    })
    .await
    .map_err(|e| e.to_string())??;
    let Some(found) = found.as_object() else { return Ok(None) };
    let mut video = playable_video(found);
    // The page's other videos, for Eidolon's Previous and Next.
    if let Some(queue) = found.get("queue").and_then(|q| q.as_array()) {
        let queue: Vec<serde_json::Value> = queue.iter().filter_map(|v| v.as_object()).map(playable_video).collect();
        video["at"] = found.get("at").cloned().unwrap_or(serde_json::json!(0));
        video["queue"] = serde_json::Value::Array(queue);
    }
    Ok(Some(video))
}

/// One of the page's videos as TBV's player gets it: an address it can play
/// it from (through TBV), or none when it can't.
fn playable_video(found: &serde_json::Map<String, serde_json::Value>) -> serde_json::Value {
    let text = |name: &str| found.get(name).and_then(|v| v.as_str()).unwrap_or_default().to_owned();
    let (src, kind, page) = (text("src"), text("kind"), text("page"));
    let playable = (kind == "hls" || kind == "file") && (src.starts_with("https://") || src.starts_with("http://"));
    serde_json::json!({
        "src": if playable { crate::video_proxy::address(&src, &page) } else { String::new() },
        "kind": if playable || kind == "dash" { kind } else { "none".into() },
        "title": text("title"),
        "poster": text("poster"),
        "page": text("top"),
        "time": found.get("time").and_then(|v| v.as_f64()).unwrap_or(0.0),
    })
}

/// Stops a download that's coming down; nothing of it is kept.
#[tauri::command]
pub async fn browser_cancel_download(app: tauri::AppHandle, id: String) -> CommandResult<()> {
    view::cancel(&app, &id)
}

/// How large the tab's page is drawn, from 0.3 to 3 (1 is the site's own size).
#[tauri::command]
pub async fn browser_zoom(app: tauri::AppHandle, tab: String, zoom: f64) -> CommandResult<()> {
    let tab = tab_name(&tab)?;
    if !zoom.is_finite() {
        return Err("That isn't a size.".into());
    }
    view::zoom(&app, &tab, zoom.clamp(0.3, 3.0))
}

/// iPhone and iPad: the sites given their computer version (Request desktop site).
#[tauri::command]
pub async fn browser_desktop_sites(app: tauri::AppHandle, hosts: Vec<String>) -> CommandResult<()> {
    view::desktop_sites(&app, hosts.into_iter().filter(|h| site_name(h).is_ok()).collect())
}

/// A site's name from TBV's page, such as "www.example.com".
fn site_name(host: &str) -> CommandResult<String> {
    let host = host.trim().to_ascii_lowercase();
    if host.is_empty() || host.len() > 253 || !host.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '[' | ']')) {
        return Err("That isn't a site's name.".into());
    }
    Ok(host)
}

/// Clears one site's cookies and stored data (signing it out); other sites keep theirs.
#[tauri::command]
pub async fn browser_clear_site(app: tauri::AppHandle, site: String) -> CommandResult<()> {
    let site = site_name(&site)?;
    view::clear_site(&app, &site)
}

/// The system's Share panel for a page. `anchor` is the button it opens from (for iPad).
#[tauri::command]
pub async fn browser_share(app: tauri::AppHandle, url: String, title: String, anchor: Option<Frame>) -> CommandResult<()> {
    let url = web_url(&url)?;
    view::share(&app, url.as_str(), title.trim(), anchor)
}

/// The Mac's own Share menu (src-tauri/mac, Share.swift): a link or a few words.
#[cfg(target_os = "macos")]
fn mac_share(text: &str, is_link: bool) -> CommandResult<()> {
    extern "C" {
        fn tbv_mac_share(text: *const std::ffi::c_char, is_link: bool) -> bool;
    }
    let text = std::ffi::CString::new(text.replace('\0', "")).map_err(|e| e.to_string())?;
    if unsafe { tbv_mac_share(text.as_ptr(), is_link) } {
        Ok(())
    } else {
        Err("TBV's window isn't open.".into())
    }
}

/// The system's Share panel for a few words, like a Signet.
#[tauri::command]
pub async fn share_text(app: tauri::AppHandle, text: String, title: String) -> CommandResult<()> {
    #[cfg(windows)]
    return windows::share_text(&app, text, title);
    #[cfg(target_os = "ios")]
    {
        let _ = (app, title);
        return view::share_text(&text);
    }
    #[cfg(target_os = "macos")]
    {
        let _ = (app, title);
        return mac_share(&text, false);
    }
    #[cfg(not(any(windows, target_os = "ios", target_os = "macos")))]
    {
        let _ = (app, text, title);
        Err("Sharing isn't available on this computer. Copy it instead.".into())
    }
}

/// Oathkin's CloudKit work (FriendShare.swift): the iOS plugin on iPhone
/// and iPad, the Mac app's own Swift on the Mac.
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn friend_share(args: serde_json::Value) -> Result<serde_json::Value, String> {
    #[cfg(target_os = "ios")]
    return tauri_plugin_tbv_ios::friend_share(args);
    #[cfg(target_os = "macos")]
    {
        extern "C" {
            fn tbv_mac_friend_share(json: *const std::ffi::c_char) -> *mut std::ffi::c_char;
            fn free(pointer: *mut std::ffi::c_void);
        }
        let json = std::ffi::CString::new(args.to_string()).map_err(|e| e.to_string())?;
        let answer = unsafe {
            let raw = tbv_mac_friend_share(json.as_ptr());
            if raw.is_null() {
                return Err("iCloud didn't answer.".into());
            }
            let text = std::ffi::CStr::from_ptr(raw).to_string_lossy().into_owned();
            free(raw.cast());
            text
        };
        let mut answer: serde_json::Value = serde_json::from_str(&answer).map_err(|e| e.to_string())?;
        if let Some(error) = answer.get("error").and_then(|e| e.as_str()) {
            return Err(error.to_string());
        }
        Ok(answer.get_mut("ok").map(serde_json::Value::take).unwrap_or_default())
    }
}

/// Copies of books' own files, under readable names, for sending: each
/// fetched from the cloud first if it's only there. Each send has a folder
/// of its own, so a second one started while the first still fetches leaves
/// the first one's copies alone. Folders from sends over an hour old go.
#[cfg(any(target_os = "ios", target_os = "macos"))]
async fn copies_to_send(
    app: &tauri::AppHandle,
    state: &tauri::State<'_, crate::AppLibrary>,
    book_ids: Vec<String>,
) -> CommandResult<(Vec<(PathBuf, String)>, Vec<(String, String)>)> {
    use tauri::Manager;
    let shares = app.path().temp_dir().map_err(|e| e.to_string())?.join("tbv-share");
    if let Ok(old) = std::fs::read_dir(&shares) {
        let hour = std::time::Duration::from_secs(3600);
        for entry in old.flatten() {
            let stale = entry.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > hour);
            if stale {
                let _ = std::fs::remove_dir_all(entry.path());
            }
        }
    }
    let stamp = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or_default();
    let folder = shares.join(stamp.to_string());
    std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
    let mut copies = Vec::new();
    let mut skipped = Vec::new();
    for id in book_ids {
        match crate::outgoing(state.clone(), id.clone()).await {
            Ok(book) => {
                let to = shared_name(&folder, &book.file_name);
                let from = book.path.clone();
                let copied = tauri::async_runtime::spawn_blocking({
                    let to = to.clone();
                    move || std::fs::copy(&from, &to)
                })
                .await
                .map_err(|e| e.to_string())?;
                match copied {
                    Ok(_) => copies.push((to, book.title)),
                    Err(e) => skipped.push((id, e.to_string())),
                }
            }
            Err(e) => skipped.push((id, e)),
        }
    }
    Ok((copies, skipped))
}

/// iPhone and iPad: the Share sheet with books' files, so they can go by
/// AirDrop, Messages, Mail or any app (embre, 19 November). Each is a copy
/// named "Title - Author.epub"; the library's own file is only read.
#[tauri::command]
pub(crate) async fn share_book_files(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppLibrary>,
    book_ids: Vec<String>,
    anchor: Option<Frame>,
) -> CommandResult<SharedFiles> {
    #[cfg(target_os = "ios")]
    {
        let (copies, skipped) = copies_to_send(&app, &state, book_ids).await?;
        let paths: Vec<PathBuf> = copies.into_iter().map(|(path, _)| path).collect();
        if !paths.is_empty() {
            view::share_files(&paths, anchor)?;
        }
        Ok(SharedFiles { shared: paths.len(), skipped })
    }
    #[cfg(not(target_os = "ios"))]
    {
        let _ = (app, state, book_ids, anchor);
        Err("Sharing a book's file is on the iPhone and iPad.".into())
    }
}

/// Send to Oathkin: the books go into the person's own iCloud, shared with
/// the one person whose Signet is `to`, who finds them waiting
/// (FriendShare.swift). Sends last 30 days. With `collection`, the books go
/// as a collection by that name, made new in their Compendium (embre, 30 November).
#[tauri::command]
pub(crate) async fn send_to_friend(
    app: tauri::AppHandle,
    state: tauri::State<'_, crate::AppLibrary>,
    book_ids: Vec<String>,
    to: String,
    collection: Option<String>,
) -> CommandResult<SharedFiles> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        let from = signets(&state)?.0;
        let (copies, skipped) = copies_to_send(&app, &state, book_ids.clone()).await?;
        if copies.is_empty() {
            return Ok(SharedFiles { shared: 0, skipped });
        }
        // Each book's series, edits and covers go with it, so it arrives as it
        // is here (embre, 3 December). A book whose details can't be read
        // still goes, with its file alone.
        let sending: Vec<String> = book_ids.into_iter().filter(|id| !skipped.iter().any(|(s, _)| s == id)).collect();
        let library = state.0.clone();
        let details = tauri::async_runtime::spawn_blocking(move || {
            let library = library.lock().map_err(|_| "library is unavailable".to_string())?;
            let books = sending.iter().filter_map(|id| library.details_to_send(id).ok().map(|d| (id.clone(), d))).collect();
            Ok::<_, String>(tbv_core::sent::SentBooks { version: tbv_core::sent::VERSION, books })
        })
        .await
        .map_err(|e| e.to_string())??;
        let details_path = copies[0].0.parent().map(|folder| folder.join(SENT_DETAILS)).filter(|path| {
            serde_json::to_vec(&details).ok().is_some_and(|bytes| std::fs::write(path, bytes).is_ok())
        });
        let count = copies.len();
        let collection = collection.map(|c| c.trim().to_string()).filter(|c| !c.is_empty());
        let args = serde_json::json!({
            "action": "send",
            "collection": collection,
            "paths": copies.iter().map(|(p, _)| p.to_string_lossy().into_owned()).collect::<Vec<_>>(),
            "titles": copies.iter().map(|(_, t)| t.clone()).collect::<Vec<_>>(),
            "details": details_path.map(|p| p.to_string_lossy().into_owned()),
            "to": to,
            "from": from,
        });
        let sent = tauri::async_runtime::spawn_blocking(move || friend_share(args)).await.map_err(|e| e.to_string())?;
        // iCloud has its own copy now (or nothing was sent).
        if let Some(folder) = copies[0].0.parent() {
            let _ = std::fs::remove_dir_all(folder);
        }
        let titles = match &collection {
            Some(name) => format!("the collection “{name}”"),
            None => copies.iter().map(|(_, t)| format!("“{t}”")).collect::<Vec<_>>().join(", "),
        };
        match sent {
            Ok(_) => crate::activity::note(format!("Shared {titles} to {to}"), None),
            Err(e) => {
                crate::activity::note(format!("Sharing {titles} to {to}"), Some(e.clone()));
                return Err(e);
            }
        }
        Ok(SharedFiles { shared: count, skipped })
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = (app, state, book_ids, to, collection);
        Err("Sending to Oathkin is on the iPhone, iPad and Mac.".into())
    }
}

/// The file a send's details go in, beside its books. FriendShare.swift
/// knows it by this name, so it's never taken for a book.
#[cfg(any(target_os = "ios", target_os = "macos"))]
const SENT_DETAILS: &str = "tbv-sent-details.json";

/// This library's Signet and the Signets saved in Oathkin.
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn signets(state: &tauri::State<'_, crate::AppLibrary>) -> CommandResult<(String, Vec<String>)> {
    let library = state.0.lock().map_err(|_| "library is unavailable".to_string())?;
    let mine = library.friend_code().map_err(|e| e.to_string())?;
    let oathkin = library.friends().map_err(|e| e.to_string())?.into_iter().map(|f| f.code).collect();
    Ok((mine, oathkin))
}

/// Books Oathkin sent to this iCloud account are brought down and added like
/// shared books; sends from anyone else are left alone. Also puts this
/// library's Signet where Oathkin can find it. Answers how many books came
/// and what went wrong, each also on the Sync activity page.
#[tauri::command]
pub(crate) async fn check_deliveries(app: tauri::AppHandle) -> CommandResult<Deliveries> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        tauri::async_runtime::spawn_blocking(move || deliveries_now(&app)).await.map_err(|e| e.to_string())?
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = app;
        Ok(Deliveries { count: 0, problems: Vec::new() })
    }
}

/// One look for books from Oathkin, waited for (not on the main thread).
#[cfg(any(target_os = "ios", target_os = "macos"))]
pub(crate) fn deliveries_now(app: &tauri::AppHandle) -> CommandResult<Deliveries> {
    if let Ok(mut last) = LAST_LOOK.lock() {
        *last = Some(std::time::Instant::now());
    }
    // Woken from closed, the library may not be open yet.
    let Some(state) = app.try_state::<crate::AppLibrary>() else {
        return Err("The library isn't open yet.".into());
    };
    let (from, oathkin) = signets(&state)?;
    let args = serde_json::json!({ "action": "inbox", "from": from, "oathkin": oathkin, "inbox": crate::shared::mac_inbox(app) });
    let answer = match friend_share(args) {
        Ok(answer) => answer,
        Err(e) => {
            crate::activity::note("Looking for books from Oathkin", Some(e.clone()));
            return Err(e);
        }
    };
    let count = answer.get("count").and_then(|c| c.as_u64()).unwrap_or(0) as usize;
    let problems: Vec<String> = answer.get("problems").and_then(|p| serde_json::from_value(p.clone()).ok()).unwrap_or_default();
    for problem in &problems {
        crate::activity::note("Bringing in books from Oathkin", Some(problem.clone()));
    }
    if count > 0 {
        crate::activity::note(if count == 1 { "1 book came from Oathkin".to_string() } else { format!("{count} books came from Oathkin") }, None);
        crate::shared::check(app);
    }
    Ok(Deliveries { count, problems })
}

/// When books from Oathkin were last looked for.
#[cfg(any(target_os = "ios", target_os = "macos"))]
static LAST_LOOK: Mutex<Option<std::time::Instant>> = Mutex::new(None);

/// A sync that runs anyway also looks for books from Oathkin (embre, 27
/// December: no checks of their own, to spare the battery), at most once in
/// `LOOK_EVERY`, since iCloud's silent notice brings a send in at once.
#[cfg(any(target_os = "ios", target_os = "macos"))]
pub(crate) fn deliveries_after_sync(app: &tauri::AppHandle) {
    const LOOK_EVERY: std::time::Duration = std::time::Duration::from_secs(5 * 60);
    let due = LAST_LOOK.lock().map(|last| last.is_none_or(|at| at.elapsed() >= LOOK_EVERY)).unwrap_or(false);
    if !due {
        return;
    }
    // In iOS's background time, the look is part of the sync, so iOS isn't
    // told it's over (and TBV put to sleep) while books are coming down.
    if crate::sync::in_background() {
        let _ = deliveries_now(app);
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = deliveries_now(&app);
    });
}

/// Called by the iOS plugin when iCloud's silent notice says a send is
/// waiting (Push.swift): looks at once, and tells `done` whether books came.
#[cfg(target_os = "ios")]
#[no_mangle]
pub extern "C" fn tbv_check_deliveries(done: extern "C" fn(bool)) {
    std::thread::spawn(move || {
        // Woken from closed, TBV may still be opening.
        let began = std::time::Instant::now();
        let app = loop {
            if let Some(app) = crate::activity::app().filter(|app| app.try_state::<crate::AppLibrary>().is_some()) {
                break Some(app);
            }
            if began.elapsed() > std::time::Duration::from_secs(8) {
                break None;
            }
            std::thread::sleep(std::time::Duration::from_millis(100));
        };
        let came = app.is_some_and(|app| deliveries_now(&app).is_ok_and(|d| d.count > 0));
        done(came);
    });
}

/// What a look for books from Oathkin found.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Deliveries {
    pub count: usize,
    pub problems: Vec<String>,
}

/// An oath someone asked of this library, waiting for Accept or Decline.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OathAsked {
    /// Their Signet.
    pub code: String,
    /// What they're called.
    pub moniker: String,
    /// Passed back with the answer.
    pub key: String,
}

/// Asks the holder of a Signet to bind oaths (embre, 29 November). They're
/// shown as waiting in Oathkin until they accept; then both are bound.
#[tauri::command]
pub(crate) async fn swear_oath(state: tauri::State<'_, crate::AppLibrary>, code: String, name: String) -> CommandResult<Vec<tbv_core::model::Friend>> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        let (from, moniker, to) = {
            let library = state.0.lock().map_err(|_| "library is unavailable".to_string())?;
            let to = library.ask_oath(&code, &name).map_err(|e| e.to_string())?;
            (library.friend_code().map_err(|e| e.to_string())?, library.profile().map_err(|e| e.to_string())?.name.unwrap_or_default(), to)
        };
        let args = serde_json::json!({ "action": "swear", "from": from, "to": to, "moniker": moniker, "answer": "" });
        let sworn = tauri::async_runtime::spawn_blocking(move || friend_share(args)).await.map_err(|e| e.to_string())?;
        let library = state.0.lock().map_err(|_| "library is unavailable".to_string())?;
        if let Err(e) = sworn {
            crate::activity::note(format!("Asking {to} to bind oaths"), Some(e.clone()));
            let _ = library.settle_oath(&to, false, "");
            return Err(e);
        }
        crate::activity::note(format!("Asked {to} to bind oaths"), None);
        library.oathkin().map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = (state, code, name);
        Err("Binding oaths is on the iPhone, iPad and Mac.".into())
    }
}

/// Oaths answered or asked of this library. Answers are settled here: an
/// accepted one binds both. An asking from someone already bound, or from
/// someone this library asked too, is accepted at once; the rest wait for
/// Accept or Decline and are answered.
#[tauri::command]
pub(crate) async fn check_oaths(state: tauri::State<'_, crate::AppLibrary>) -> CommandResult<Vec<OathAsked>> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        let mine = state.0.lock().map_err(|_| "library is unavailable".to_string())?.friend_code().map_err(|e| e.to_string())?;
        let args = serde_json::json!({ "action": "oaths", "from": mine });
        let answer = match tauri::async_runtime::spawn_blocking(move || friend_share(args)).await.map_err(|e| e.to_string())? {
            Ok(answer) => answer,
            Err(e) => {
                crate::activity::note("Looking for oaths", Some(e.clone()));
                return Err(e);
            }
        };
        let found: Vec<std::collections::HashMap<String, String>> = answer.get("oaths").and_then(|o| serde_json::from_value(o.clone()).ok()).unwrap_or_default();
        let mut waiting = Vec::new();
        for oath in found {
            let field = |k: &str| oath.get(k).cloned().unwrap_or_default();
            let (code, moniker, key, said) = (field("from"), field("moniker"), field("key"), field("answer"));
            let (bound, asked) = {
                let library = state.0.lock().map_err(|_| "library is unavailable".to_string())?;
                (
                    library.friends().map_err(|e| e.to_string())?.iter().any(|f| f.code == code),
                    library.pending_oaths().map_err(|e| e.to_string())?.iter().any(|f| f.code == code),
                )
            };
            let who = if moniker.is_empty() { code.clone() } else { moniker.clone() };
            match said.as_str() {
                "accepted" | "declined" => {
                    if asked {
                        let accepted = said == "accepted";
                        state.0.lock().map_err(|_| "library is unavailable".to_string())?.settle_oath(&code, accepted, &moniker).map_err(|e| e.to_string())?;
                        crate::activity::note(if accepted { format!("{who} accepted your oath") } else { format!("{who} declined your oath") }, None);
                    }
                    seen(&key).await;
                }
                _ if bound || asked => {
                    answer_oath_inner(&state, &code, &moniker, &key, true).await?;
                }
                _ => waiting.push(OathAsked { code, moniker, key }),
            }
        }
        Ok(waiting)
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = state;
        Ok(Vec::new())
    }
}

/// Accept or Decline an oath asked of this library.
#[tauri::command]
pub(crate) async fn answer_oath(
    state: tauri::State<'_, crate::AppLibrary>,
    code: String,
    moniker: String,
    key: String,
    accept: bool,
) -> CommandResult<Vec<tbv_core::model::Friend>> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        answer_oath_inner(&state, &code, &moniker, &key, accept).await?;
        state.0.lock().map_err(|_| "library is unavailable".to_string())?.oathkin().map_err(|e| e.to_string())
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = (state, code, moniker, key, accept);
        Err("Binding oaths is on the iPhone, iPad and Mac.".into())
    }
}

#[cfg(any(target_os = "ios", target_os = "macos"))]
async fn answer_oath_inner(state: &tauri::State<'_, crate::AppLibrary>, code: &str, moniker: &str, key: &str, accept: bool) -> CommandResult<()> {
    let (from, mine_name) = {
        let library = state.0.lock().map_err(|_| "library is unavailable".to_string())?;
        (library.friend_code().map_err(|e| e.to_string())?, library.profile().map_err(|e| e.to_string())?.name.unwrap_or_default())
    };
    let args = serde_json::json!({ "action": "swear", "from": from, "to": code, "moniker": mine_name, "answer": if accept { "accepted" } else { "declined" } });
    let who = if moniker.is_empty() { code.to_string() } else { moniker.to_string() };
    if let Err(e) = tauri::async_runtime::spawn_blocking(move || friend_share(args)).await.map_err(|e| e.to_string())? {
        crate::activity::note(format!("Answering {who}'s oath"), Some(e.clone()));
        return Err(e);
    }
    {
        let library = state.0.lock().map_err(|_| "library is unavailable".to_string())?;
        if accept {
            library.settle_oath(code, true, moniker).map_err(|e| e.to_string())?;
        }
    }
    crate::activity::note(if accept { format!("Bound oaths with {who}") } else { format!("Declined {who}'s oath") }, None);
    seen(key).await;
    Ok(())
}

/// An oath taken care of, so it isn't brought up again.
#[cfg(any(target_os = "ios", target_os = "macos"))]
async fn seen(key: &str) {
    let args = serde_json::json!({ "action": "seen", "from": "", "key": key });
    let _ = tauri::async_runtime::spawn_blocking(move || friend_share(args)).await;
}

/// What sharing books' files did.
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SharedFiles {
    pub shared: usize,
    /// A book that couldn't be shared (its id), and why.
    pub skipped: Vec<(String, String)>,
}

/// A free name in `folder`: "Title - Author.epub", then "Title - Author (2).epub".
#[cfg_attr(not(target_os = "ios"), allow(dead_code))]
fn shared_name(folder: &std::path::Path, name: &str) -> std::path::PathBuf {
    let first = folder.join(name);
    if !first.exists() {
        return first;
    }
    let path = std::path::Path::new(name);
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| name.to_string());
    let ext = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    (2..).map(|n| folder.join(format!("{stem} ({n}){ext}"))).find(|p| !p.exists()).expect("a free name")
}

/// Opens a link for another app (mail, a phone number), told by `External`.
#[tauri::command]
pub async fn browser_open_app(app: tauri::AppHandle, url: String) -> CommandResult<()> {
    let url = url.trim();
    if !app_link(url) || tauri::Url::parse(url).is_err() {
        return Err("TBV doesn't open that kind of link.".into());
    }
    view::open_app(&app, url)
}

/// The pages behind and ahead of the tab's page, for the Back and Forward buttons' menus.
#[tauri::command]
pub async fn browser_travelled(app: tauri::AppHandle, tab: String) -> CommandResult<Travelled> {
    let tab = tab_name(&tab)?;
    tauri::async_runtime::spawn_blocking(move || view::travelled(&app, &tab)).await.map_err(|e| e.to_string())?
}

/// A picture from a web page, for an article saved from reader mode. At most 10 MB.
#[tauri::command]
pub async fn browser_fetch_picture(url: String) -> CommandResult<tauri::ipc::Response> {
    let url = web_url(&url)?.to_string();
    let bytes = tauri::async_runtime::spawn_blocking(move || tbv_core::opds::fetch_picture(&url).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())??;
    Ok(tauri::ipc::Response::new(bytes))
}

/// A file the browser brought down: added to the library, or let go.
fn in_downloads(app: &tauri::AppHandle, path: &str) -> CommandResult<PathBuf> {
    let path = PathBuf::from(path);
    let ours = staging_root(app)?;
    let real = path.canonicalize().map_err(|_| "That download is gone.".to_string())?;
    let ours = ours.canonicalize().unwrap_or(ours);
    if !real.is_file() || real.parent().and_then(Path::parent) != Some(ours.as_path()) {
        return Err("That isn't one of the browser's downloads.".into());
    }
    Ok(real)
}

/// Adds a file the browser brought down to the library, through the import
/// queue. The import result is reported separately.
#[tauri::command]
pub async fn browser_add_download(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    path: String,
    id: String,
) -> CommandResult<()> {
    let path = in_downloads(&app, &path)?;
    let (library, imports) = (state.0.clone(), imports.inner().clone());
    // Left out as already in the Archive (or deleted before, or by a blocked
    // author): the Imports list still holds the file, so this is its "Add
    // anyway" (embre, 21 December: Add to Archive said "That download is busy").
    if let Some((item, book_id, deleted)) = imports.kept_browser_download(&id) {
        return tauri::async_runtime::spawn_blocking(move || {
            {
                let library = library.lock().map_err(|e| e.to_string())?;
                if deleted { library.forget_deleted(&book_id) } else { library.allow_blocked_once(&book_id) }.map_err(|e| e.to_string())?;
            }
            if imports.import_again(&app, &library, item) { Ok(()) } else { Err("Couldn't queue that download.".into()) }
        })
        .await
        .map_err(|e| e.to_string())?;
    }
    let hold = DownloadHold::for_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        if imports.queue_browser_download(&app, &library, path, id, hold) {
            Ok(())
        } else {
            Err("Couldn't queue that download.".into())
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

fn staging_root(app: &tauri::AppHandle) -> CommandResult<PathBuf> {
    #[cfg(target_os = "ios")]
    if let Some(root) = tauri_plugin_tbv_ios::browser_downloads_dir() {
        return Ok(root);
    }
    downloads_dir(app)
}

#[tauri::command]
pub async fn browser_download_kind(app: tauri::AppHandle, path: String) -> CommandResult<&'static str> {
    let path = in_downloads(&app, &path)?;
    let hold = DownloadHold::for_path(&path)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _hold = hold;
        let format = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
        match format.as_str() {
            f if tbv_core::formats::is_downloaded_ebook(&path, f) => "ebook",
            "pdf" | "cbz" | "cbr" | "djvu" | "txt" | "doc" | "docx" | "rtf" => "document",
            f if tbv_core::audio::is_audio(f) => "audio",
            _ => "other",
        }
    }).await.map_err(|e| e.to_string())
}

/// Holds a download's file for Save or Remove. One the Imports list keeps for
/// "Add anyway" is taken off that list first, so these work on it too.
fn take_back(app: &tauri::AppHandle, imports: &imports::Imports, path: &Path) -> CommandResult<DownloadHold> {
    DownloadHold::for_path(path).or_else(|busy| {
        let id = path.parent().and_then(Path::file_name).and_then(|name| name.to_str()).unwrap_or_default();
        if imports.release_browser_download(app, id) { DownloadHold::for_path(path) } else { Err(busy) }
    })
}

/// Save a completed download to a user-visible folder.
#[tauri::command]
pub async fn browser_keep_download(app: tauri::AppHandle, imports: State<'_, Arc<imports::Imports>>, path: String, folder: Option<String>) -> CommandResult<String> {
    let path = in_downloads(&app, &path)?;
    let hold = take_back(&app, &imports, &path)?;
    let downloads = match folder {
        Some(folder) => PathBuf::from(folder),
        None => {
            let dir = app.path().download_dir().or_else(|_| app.path().document_dir().map(|dir| dir.join("Downloads")))
                .map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            dir
        }
    }.canonicalize().map_err(|e| e.to_string())?;
    let staging = staging_root(&app)?.canonicalize().map_err(|e| e.to_string())?;
    if downloads.starts_with(staging) {
        return Err("Choose a folder outside TBV's temporary downloads.".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let name = path.file_name().ok_or("That download is gone.")?;
        let stem = path.file_stem().unwrap_or(name).to_string_lossy();
        let extension = path.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
        let _hold = hold;
        for n in 1.. {
            let target = if n == 1 { downloads.join(name) } else { downloads.join(format!("{stem} ({n}){extension}")) };
            let destination = match std::fs::OpenOptions::new().write(true).create_new(true).open(&target) {
                Ok(file) => file,
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e.to_string()),
            };
            drop(destination);
            let copied = std::fs::copy(&path, &target).and_then(|_| std::fs::OpenOptions::new().write(true).open(&target)?.sync_all());
            if let Err(error) = copied {
                let _ = std::fs::remove_file(&target);
                return Err(error.to_string());
            }
            if std::fs::remove_file(&path).is_ok() {
                if let Some(folder) = path.parent() {
                    let _ = std::fs::remove_dir(folder);
                }
            }
            return Ok(shown_path(&target.to_string_lossy()));
        }
        unreachable!()
    }).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn browser_discard_download(app: tauri::AppHandle, imports: State<'_, Arc<imports::Imports>>, path: String) -> CommandResult<()> {
    if !Path::new(&path).try_exists().map_err(|e| e.to_string())? {
        return Ok(());
    }
    let path = in_downloads(&app, &path)?;
    let _hold = take_back(&app, &imports, &path)?;
    std::fs::remove_file(&path).map_err(|e| e.to_string())?;
    if let Some(folder) = path.parent() {
        let _ = std::fs::remove_dir(folder);
    }
    Ok(())
}

#[derive(serde::Serialize, Default)]
pub struct TemporaryDownloads {
    files: usize,
    bytes: u64,
    removed: Vec<String>,
    failed: usize,
}

#[tauri::command]
pub async fn browser_temporary_downloads(app: tauri::AppHandle, active: Vec<String>, remove: bool) -> CommandResult<TemporaryDownloads> {
    let root = staging_root(&app)?;
    #[cfg(target_os = "ios")]
    let active: Vec<String> = active.into_iter().chain(tauri_plugin_tbv_ios::browser_active_downloads()
        .ok_or("Couldn't check for active downloads.")?).collect();
    #[cfg(target_os = "ios")]
    let started = std::time::SystemTime::now();
    tauri::async_runtime::spawn_blocking(move || {
        let held = STAGING_IN_USE.lock().map_err(|e| e.to_string())?;
        let mut result = TemporaryDownloads::default();
        let entries = match std::fs::read_dir(root) {
            Ok(entries) => entries,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(result),
            Err(e) => return Err(e.to_string()),
        };
        for entry in entries {
            let Ok(entry) = entry else { result.failed += 1; continue };
            let id = entry.file_name().to_string_lossy().into_owned();
            if uuid::Uuid::parse_str(&id).is_err() || active.iter().chain(held.iter()).any(|item| item.eq_ignore_ascii_case(&id))
                || !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            #[cfg(target_os = "ios")]
            if entry.metadata().and_then(|info| info.created()).map_or(true, |created| {
                started.duration_since(created).map_or(true, |age| age < std::time::Duration::from_secs(2))
            }) {
                continue;
            }
            let children = match std::fs::read_dir(entry.path()) {
                Ok(children) => children,
                Err(_) => { result.failed += 1; continue; }
            };
            let mut complete = true;
            for child in children {
                let Ok(child) = child else { result.failed += 1; complete = false; continue };
                let Ok(info) = std::fs::symlink_metadata(child.path()) else { result.failed += 1; complete = false; continue };
                if !info.is_file() { complete = false; continue; }
                result.files += 1;
                result.bytes += info.len();
                if remove && std::fs::remove_file(child.path()).is_err() {
                    result.failed += 1;
                    complete = false;
                }
            }
            if remove && complete {
                match std::fs::remove_dir(entry.path()) {
                    Ok(()) => result.removed.push(id),
                    Err(_) => result.failed += 1,
                }
            }
        }
        Ok(result)
    }).await.map_err(|e| e.to_string())?
}

/// Brings a book down from a web address (a Bible from the Bible tab, or
/// the book a browser page shows) and adds it through the import queue.
/// TBV's own downloads (Retry, a book whose page download failed, the Bible)
/// take turns: six at a time, and three to any one site, so a long list queued
/// together doesn't have a site refuse or stall them all (embre, 3 December).
static WEB_TURNS: crate::stops::Turns = crate::stops::Turns::new(6, 3);
/// How long a download may go with nothing new before it counts as stalled.
const WEB_STALL: std::time::Duration = std::time::Duration::from_secs(60);
/// A stalled download is paused and carried on from where it got to this many
/// times before it's marked as not finished.
const WEB_STALL_TRIES: usize = 3;
/// TBV's own downloads still waiting for their turn, for "Waiting…" in Downloads.
static WAITING_TURN: Mutex<Vec<String>> = Mutex::new(Vec::new());

fn not_waiting(id: &str) {
    if let Ok(mut waiting) = WAITING_TURN.lock() {
        waiting.retain(|item| item != id);
    }
}

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn download_web_book(
    app: tauri::AppHandle,
    state: State<'_, AppLibrary>,
    imports: State<'_, Arc<imports::Imports>>,
    url: String,
    title: String,
    source_url: Option<String>,
    again: Option<String>,
    tab: Option<String>,
) -> CommandResult<()> {
    let url = web_url(&url)?.to_string();
    let source_url = source_url.and_then(|source| web_url(&source).ok()).map(|source| source.to_string());
    let downloads = downloads_dir(&app)?;
    #[cfg(target_os = "ios")]
    let downloads = tauri_plugin_tbv_ios::browser_downloads_dir().unwrap_or(downloads);
    let (library, imports) = (state.0.clone(), imports.inner().clone());
    tauri::async_runtime::spawn_blocking(move || {
        // Asked for again (Retry, or cut off by TBV closing): the same download, carrying on
        // from what came before if that was kept.
        let id = again.filter(|id| !id.is_empty() && id.len() <= 80 && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).unwrap_or_else(tbv_core::ids::new_record_id);
        let hold = DownloadHold::new(&id)?;
        let folder = downloads.join(&id);
        std::fs::create_dir_all(&folder).map_err(|e| e.to_string())?;
        tell(&app, Event::DirectDownloadStart { id: id.clone(), name: title.clone(), url: url.clone(), source_url, tab: tab.clone() });
        if let Ok(mut waiting) = WAITING_TURN.lock() {
            waiting.push(id.clone());
        }
        // Signed in as the page it came from was (its cookies, its browser), on a computer.
        #[cfg(windows)]
        let sign_in = tab
            .as_deref()
            .and_then(|tab| tab_name(tab).ok())
            .and_then(|tab| app.get_webview(&view::label(&tab)))
            .map(|view| windows::sign_in(&view, &url))
            .unwrap_or_default();
        #[cfg(not(windows))]
        let sign_in = {
            let _ = &tab;
            tbv_core::opds::PageSignIn::default()
        };
        let site = tauri::Url::parse(&url).ok().and_then(|u| u.host_str().map(str::to_ascii_lowercase)).unwrap_or_default();
        let stalled = crate::stops::stalled_message(WEB_STALL.as_secs());
        let mut tries = 0;
        let ran = loop {
            let (fetch_url, fetch_title, fetch_folder, watched, sign_in) = (url.clone(), title.clone(), folder.clone(), folder.clone(), sign_in.clone());
            let ran = crate::stops::run_in_turn(
                &format!("web:{id}"),
                &WEB_TURNS,
                &site,
                WEB_STALL,
                || not_waiting(&id),
                move || tbv_core::opds::download_progress(&watched).map(|(received, _)| received),
                move || tbv_core::opds::download_book_signed_in(&fetch_url, &fetch_title, &fetch_folder, &sign_in),
                // A transfer given up on as stalled stops writing; its folder is the next try's.
                || (),
            );
            tries += 1;
            // Stalled: paused and carried on from where it got to, a few times (embre, 3 December).
            match &ran {
                Err(e) if e.to_string() == stalled && tries < WEB_STALL_TRIES => {
                    crate::errlog::write("downloads", &format!("{title}: nothing came for {}s, carrying on (try {})", WEB_STALL.as_secs(), tries + 1));
                    std::thread::sleep(std::time::Duration::from_secs(2));
                }
                _ => break ran,
            }
        };
        not_waiting(&id);
        match ran {
            Ok(path) => {
                tell(&app, Event::Download { tab: String::new(), id: id.clone(), path: path.to_string_lossy().into_owned(), name: title, ok: true, error: None, security_blocked: false });
                if imports.queue_browser_download(&app, &library, path, id.clone(), hold) {
                    Ok(())
                } else {
                    let error = "Couldn't queue that download.".to_string();
                    tell(&app, Event::DownloadImport { id, book_id: None, error: Some(error.clone()), in_archive: None });
                    Err(error)
                }
            }
            Err(e) => {
                // Stopped: nothing is kept. Otherwise what came is kept, to carry on from.
                if crate::stops::was_stopped(&e.to_string()) {
                    let _ = std::fs::remove_dir_all(folder);
                    return Err(e.to_string());
                }
                if !tbv_core::opds::has_partial_download(&folder) {
                    let _ = std::fs::remove_dir_all(&folder);
                }
                tell(&app, Event::Download { tab: String::new(), id, path: String::new(), name: title, ok: false, error: Some(e.to_string()), security_blocked: false });
                Err(e.to_string())
            }
        }
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn bookmarks(state: State<'_, AppLibrary>) -> CommandResult<Vec<Bookmark>> {
    with_library(state, |library| library.bookmarks()).await
}

#[tauri::command]
pub async fn add_bookmark(state: State<'_, AppLibrary>, title: String, url: String, folder_id: Option<String>) -> CommandResult<Bookmark> {
    with_library(state, move |library| library.add_bookmark_to(&title, &url, folder_id.as_deref())).await
}

#[tauri::command]
pub async fn edit_bookmark(state: State<'_, AppLibrary>, id: String, title: String, url: String, folder_id: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.edit_bookmark(&id, &title, &url, folder_id.as_deref())).await
}

#[tauri::command]
pub async fn move_bookmark(state: State<'_, AppLibrary>, id: String, direction: i32) -> CommandResult<()> {
    with_library(state, move |library| library.move_bookmark(&id, direction)).await
}

#[tauri::command]
pub async fn bookmark_folders(state: State<'_, AppLibrary>) -> CommandResult<Vec<BookmarkFolder>> {
    with_library(state, |library| library.bookmark_folders()).await
}

#[tauri::command]
pub async fn create_bookmark_folder(state: State<'_, AppLibrary>, name: String, parent_id: Option<String>) -> CommandResult<BookmarkFolder> {
    with_library(state, move |library| library.create_bookmark_folder(&name, parent_id.as_deref())).await
}

#[tauri::command]
pub async fn rename_bookmark_folder(state: State<'_, AppLibrary>, id: String, name: String) -> CommandResult<()> {
    with_library(state, move |library| library.rename_bookmark_folder(&id, &name)).await
}

#[tauri::command]
pub async fn delete_bookmark_folder(state: State<'_, AppLibrary>, id: String, keep_contents: bool) -> CommandResult<BookmarkUndo> {
    with_library(state, move |library| library.delete_bookmark_folder(&id, keep_contents)).await
}

#[tauri::command]
pub async fn move_bookmarks(state: State<'_, AppLibrary>, ids: Vec<String>, folder_id: Option<String>, before: Option<String>) -> CommandResult<BookmarkUndo> {
    with_library(state, move |library| library.move_bookmarks(&ids, folder_id.as_deref(), before.as_deref())).await
}

#[tauri::command]
pub async fn move_bookmark_folder(state: State<'_, AppLibrary>, id: String, parent_id: Option<String>, before: Option<String>) -> CommandResult<BookmarkUndo> {
    with_library(state, move |library| library.move_bookmark_folder(&id, parent_id.as_deref(), before.as_deref())).await
}

#[tauri::command]
pub async fn sort_bookmark_folder(state: State<'_, AppLibrary>, folder_id: Option<String>, by: String) -> CommandResult<BookmarkUndo> {
    with_library(state, move |library| library.sort_bookmark_folder(folder_id.as_deref(), &by)).await
}

#[tauri::command]
pub async fn remove_bookmarks(state: State<'_, AppLibrary>, ids: Vec<String>) -> CommandResult<BookmarkUndo> {
    with_library(state, move |library| library.remove_bookmarks(&ids)).await
}

#[tauri::command]
pub async fn undo_bookmarks(state: State<'_, AppLibrary>, undo: BookmarkUndo) -> CommandResult<()> {
    with_library(state, move |library| library.undo_bookmarks(&undo)).await
}

#[tauri::command]
pub async fn rename_bookmark(state: State<'_, AppLibrary>, id: String, title: String) -> CommandResult<()> {
    with_library(state, move |library| library.rename_bookmark(&id, &title)).await
}

#[tauri::command]
pub async fn remove_bookmark(state: State<'_, AppLibrary>, id: String) -> CommandResult<()> {
    with_library(state, move |library| library.remove_bookmark(&id)).await
}

#[tauri::command]
pub async fn quick_links(state: State<'_, AppLibrary>) -> CommandResult<Vec<QuickLink>> {
    with_reader(state, |library| library.quick_links()).await
}

#[tauri::command]
pub async fn add_quick_link(state: State<'_, AppLibrary>, title: String, url: String, picture: String) -> CommandResult<QuickLink> {
    with_library(state, move |library| library.add_quick_link(&title, &url, &picture)).await
}

#[tauri::command]
pub async fn update_quick_link(state: State<'_, AppLibrary>, id: String, title: String, url: String, picture: String) -> CommandResult<()> {
    with_library(state, move |library| library.update_quick_link(&id, &title, &url, &picture)).await
}

#[tauri::command]
pub async fn remove_quick_link(state: State<'_, AppLibrary>, id: String) -> CommandResult<()> {
    with_library(state, move |library| library.remove_quick_link(&id)).await
}

#[tauri::command]
pub async fn move_quick_link(state: State<'_, AppLibrary>, id: String, to: usize) -> CommandResult<()> {
    with_library(state, move |library| library.move_quick_link(&id, to)).await
}

/// A website's own small icon, as a data address, for the start page.
#[tauri::command]
pub async fn site_icon(url: String) -> CommandResult<String> {
    let url = web_url(&url)?.to_string();
    tauri::async_runtime::spawn_blocking(move || tbv_core::site_icon::site_icon(&url).map_err(|e| e.to_string()))
        .await
        .map_err(|e| e.to_string())?
}

/// Discover's history, newest first.
#[tauri::command]
pub async fn browser_history(state: State<'_, AppLibrary>) -> CommandResult<Vec<HistoryEntry>> {
    with_reader(state, |library| library.browser_history()).await
}

#[tauri::command]
pub async fn put_browser_history(state: State<'_, AppLibrary>, entries: Vec<HistoryEntry>) -> CommandResult<()> {
    with_library(state, move |library| library.put_browser_history(&entries)).await
}

#[tauri::command]
pub async fn remove_browser_history(state: State<'_, AppLibrary>, ids: Vec<String>) -> CommandResult<()> {
    with_library(state, move |library| library.remove_browser_history(&ids)).await
}

/// Clears what's from `since` (milliseconds since 1970) on, or everything.
#[tauri::command]
pub async fn clear_browser_history(state: State<'_, AppLibrary>, since: Option<i64>, kind: Option<String>) -> CommandResult<()> {
    with_library(state, move |library| library.clear_browser_history(since, kind.as_deref())).await
}

/// The tabs open in Discover here, for the other devices (never private ones).
#[tauri::command]
pub async fn set_browser_open_tabs(state: State<'_, AppLibrary>, tabs: Vec<tbv_core::browser_history::OpenTab>) -> CommandResult<()> {
    with_library(state, move |library| library.set_open_tabs(&tabs)).await
}

/// The tabs open in Discover on the other devices.
#[tauri::command]
pub async fn browser_other_tabs(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::browser_history::DeviceTabs>> {
    with_reader(state, |library| library.other_devices_tabs()).await
}

/// Discover's saved sessions, from every device.
#[tauri::command]
pub async fn browser_sessions(state: State<'_, AppLibrary>) -> CommandResult<Vec<tbv_core::browser_sessions::BrowserSession>> {
    with_reader(state, |library| library.browser_sessions()).await
}

/// Saves a session, or saves over one.
#[tauri::command]
pub async fn put_browser_session(state: State<'_, AppLibrary>, session: tbv_core::browser_sessions::BrowserSession) -> CommandResult<()> {
    with_library(state, move |library| library.put_browser_session(&session)).await
}

/// Keeps an open session's tabs as they change; false once it's gone.
#[tauri::command]
pub async fn update_live_session(state: State<'_, AppLibrary>, session: tbv_core::browser_sessions::BrowserSession) -> CommandResult<bool> {
    with_library(state, move |library| library.update_live_session(&session)).await
}

#[tauri::command]
pub async fn remove_browser_session(state: State<'_, AppLibrary>, id: String) -> CommandResult<()> {
    with_library(state, move |library| library.remove_browser_session(&id)).await
}

/// Lets go of what's older than `before` on this device only.
#[tauri::command]
pub async fn trim_browser_history(state: State<'_, AppLibrary>, before: i64) -> CommandResult<()> {
    with_library(state, move |library| library.trim_browser_history(before)).await
}

/// A Windows path as people write it: without the `\\?\` that canonicalising
/// puts in front (embre, 4 December: "Saved to \\?\C:\Users\…").
pub(crate) fn shown_path(path: &str) -> String {
    if let Some(rest) = path.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{rest}")
    } else if let Some(rest) = path.strip_prefix(r"\\?\") {
        rest.to_string()
    } else {
        path.to_string()
    }
}

#[cfg(test)]
mod shown_path_tests {
    use super::shown_path;

    #[test]
    fn drops_the_long_path_prefix() {
        assert_eq!(shown_path(r"\\?\C:\Users\a\Downloads\b.epub"), r"C:\Users\a\Downloads\b.epub");
        assert_eq!(shown_path(r"\\?\UNC\server\share\b.epub"), r"\\server\share\b.epub");
        assert_eq!(shown_path("/home/a/b.epub"), "/home/a/b.epub");
    }
}
