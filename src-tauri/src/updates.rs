//! TBV updating itself on a computer: it asks GitHub whether there's a newer
//! version, and with a yes, downloads it, checks it was signed by TBV's own
//! key, installs it and starts again. Phones update from their app store.

use serde::Serialize;

/// What Attune › About shows.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInfo {
    /// False where updates come from somewhere else (an app store).
    pub can_update: bool,
    pub current: String,
    /// The newer version, if there is one.
    pub version: Option<String>,
    pub notes: Option<String>,
    /// This same update was tried and didn't go in, so it isn't installed
    /// by itself at opening; About offers Try again.
    pub failed_before: bool,
}

#[cfg(desktop)]
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Progress {
    downloaded: u64,
    total: Option<u64>,
}

/// A copy from the Microsoft Store is updated by the Store.
/// The Mac app comes from the Mac App Store, which updates it.
#[cfg(desktop)]
const STORE_BUILD: bool = cfg!(target_os = "macos") || option_env!("TBV_STORE_BUILD").is_some();

#[cfg(not(any(target_os = "ios", target_os = "android")))]
mod desktop {
    use super::*;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Mutex;
    use tauri::{AppHandle, Emitter, Manager};
    use tauri_plugin_updater::{Update, UpdaterExt};

    /// Whether `remote` should replace `current`. TBV was numbered 1.x before
    /// launch and moved to 0.x (embre, 31 October 2026), so a 0.x release also
    /// replaces any 1.x install; 1.0.0 is kept for launch.
    pub(super) fn is_newer(current: &semver::Version, remote: &semver::Version) -> bool {
        remote > current || (current.major == 1 && remote.major == 0)
    }

    /// Kept for the app's state list; installing always looks again (an
    /// About page left open could otherwise install an update that's no
    /// longer the newest, then update a second time).
    #[derive(Default)]
    pub struct Found(pub Mutex<Option<Update>>);

    /// One update at a time, from opening or from About alike.
    static INSTALLING: AtomicBool = AtomicBool::new(false);

    fn log(text: &str) {
        crate::errlog::write("update", text);
    }

    /// The update being tried, in TBV's data folder, so the next opening can
    /// tell whether it went in. A TBV that opens still on the old version
    /// doesn't try the same update again by itself (embre's PC tried the same
    /// one seven times in a row on 27 December).
    #[derive(Debug, Clone, Default, Serialize, serde::Deserialize, PartialEq)]
    #[serde(rename_all = "camelCase")]
    pub(super) struct Attempt {
        pub from: String,
        pub to: String,
        /// When it was started (UTC, RFC 3339).
        pub at: String,
        /// How far it got: "downloaded", "saving", "installer started".
        pub stage: String,
        /// Set once an opening found it didn't go in.
        #[serde(default)]
        pub failed: bool,
    }

    fn attempt_path(app: &AppHandle) -> Option<std::path::PathBuf> {
        app.path().app_data_dir().ok().map(|d| d.join("update-attempt.json"))
    }

    pub(super) fn read_attempt(app: &AppHandle) -> Option<Attempt> {
        let text = std::fs::read_to_string(attempt_path(app)?).ok()?;
        serde_json::from_str(&text).ok()
    }

    fn write_attempt(app: &AppHandle, attempt: &Attempt) {
        let Some(path) = attempt_path(app) else { return };
        let Ok(text) = serde_json::to_string_pretty(attempt) else { return };
        let partial = path.with_extension("json.partial");
        if std::fs::write(&partial, text).is_ok() {
            let _ = std::fs::rename(&partial, &path);
        }
    }

    fn clear_attempt(app: &AppHandle) {
        if let Some(path) = attempt_path(app) {
            let _ = std::fs::remove_file(path);
        }
    }

    /// What an opening makes of the last update tried.
    #[derive(Debug, PartialEq)]
    pub(super) enum Outcome {
        None,
        Installed(Attempt),
        /// Still on the version it was updating from (or older than the one it went for).
        Failed(Attempt),
    }

    pub(super) fn judge(current: &str, attempt: Option<Attempt>) -> Outcome {
        let Some(attempt) = attempt else { return Outcome::None };
        let parse = |v: &str| semver::Version::parse(v).ok();
        match (parse(current), parse(&attempt.to)) {
            (Some(now), Some(to)) if now == to || is_newer(&to, &now) => Outcome::Installed(attempt),
            _ => Outcome::Failed(attempt),
        }
    }

    /// At opening: notes whether the last update went in.
    pub fn note_opening(app: &AppHandle) {
        let current = app.package_info().version.to_string();
        match judge(&current, read_attempt(app)) {
            Outcome::None => {}
            Outcome::Installed(a) => {
                log(&format!("updated from {} to {current} (started {})", a.from, a.at));
                clear_attempt(app);
            }
            Outcome::Failed(a) if a.failed => {}
            Outcome::Failed(mut a) => {
                log(&format!(
                    "the update to {} didn't go in: TBV opened on {current} again (it got as far as \"{}\", started {}). It won't be tried again by itself; see Logs\\Install.txt",
                    a.to, a.stage, a.at
                ));
                a.failed = true;
                write_attempt(app, &a);
            }
        }
    }

    pub async fn check(app: &AppHandle) -> Result<UpdateInfo, String> {
        let current = app.package_info().version.to_string();
        if STORE_BUILD {
            return Ok(UpdateInfo { can_update: false, current, ..Default::default() });
        }
        let found = look(app).await?;
        let failed_before = match (&found, read_attempt(app)) {
            (Some(u), Some(a)) => a.failed && a.to == u.version,
            _ => false,
        };
        Ok(UpdateInfo {
            can_update: true,
            current,
            version: found.as_ref().map(|u| u.version.clone()),
            notes: found.as_ref().and_then(|u| u.body.clone()).filter(|b| !b.trim().is_empty()),
            failed_before,
        })
    }

    async fn look(app: &AppHandle) -> Result<Option<Update>, String> {
        app.updater_builder()
            .version_comparator(|current, remote| is_newer(&current, &remote.version))
            // The installer opens this TBV again after a failed update only
            // when it's told this TBV won't retry by itself.
            .installer_arg("/TBVGUARD")
            .build()
            .map_err(|e| e.to_string())?
            .check()
            .await
            .map_err(|e| format!("TBV couldn't check for updates ({e})."))
    }

    /// Lets go of INSTALLING however `install` ends, unless the installer took over.
    struct Busy;
    impl Drop for Busy {
        fn drop(&mut self) {
            INSTALLING.store(false, Ordering::Release);
        }
    }

    /// `retry`: asked for by hand (About's Install / Try again), so an update
    /// that didn't go in last time is tried again.
    pub async fn install(app: AppHandle, retry: bool) -> Result<(), String> {
        if STORE_BUILD {
            return Err("This copy of TBV is updated by its app store.".into());
        }
        if INSTALLING.swap(true, Ordering::AcqRel) {
            log("asked to update while already updating: ignored");
            return Err("TBV is already updating.".into());
        }
        let _busy = Busy;
        let current = app.package_info().version.to_string();
        // Always the newest there is now, not what an earlier look found.
        let update = look(&app).await?.ok_or("TBV is already up to date.")?;
        let to = update.version.clone();
        if !retry {
            if let Some(a) = read_attempt(&app).filter(|a| a.failed && a.to == to) {
                log(&format!("not trying {to} again by itself: it didn't go in at {}", a.at));
                return Err(format!("The update to {to} didn't install last time. Try again in Attunement › About."));
            }
        }
        log(&format!("updating {current} to {to}{}", if retry { " (asked by hand)" } else { "" }));
        let mut attempt = Attempt { from: current, to: to.clone(), at: now(), stage: "downloading".into(), failed: false };

        // Updating happens inside the splash card: it comes back in place of
        // the window (unless it's still up from opening) and shows the download.
        let card = crate::splash::show_for_update(&app);
        let mut downloaded = 0u64;
        let progress = app.clone();
        let label = to.clone();
        let bytes = update
            .download(
                move |chunk, total| {
                    downloaded += chunk as u64;
                    let _ = progress.emit("update-progress", Progress { downloaded, total });
                    if card {
                        let share = total.map(|t| downloaded as f64 / t.max(1) as f64).unwrap_or(0.0);
                        crate::splash::say(&progress, share * 0.8, &format!("Updating to {label}… {}%", (share * 100.0).round()));
                    }
                },
                || {},
            )
            .await;
        // The download checks it was signed with TBV's key; nothing has been
        // closed yet, so a failure just leaves TBV as it was.
        let bytes = match bytes {
            Ok(bytes) => bytes,
            Err(e) => {
                log(&format!("download or signature check of {to} failed: {e}"));
                if card {
                    crate::splash::end_update(&app);
                }
                return Err(format!("The update couldn't be downloaded ({e})."));
            }
        };
        log(&format!("downloaded {to} ({} bytes) and checked its signature", bytes.len()));
        attempt.stage = "saving".into();
        write_attempt(&app, &attempt);

        if card {
            crate::splash::say(&app, 0.85, "Saving before updating…");
        }
        // Everything is saved and sync is wound down the way closing does,
        // before the installer starts, so it never has to replace a TBV that
        // is still busy.
        #[cfg(windows)]
        crate::windows_quit::prepare_for_update(&app);

        attempt.stage = "installer started".into();
        write_attempt(&app, &attempt);
        if card {
            crate::splash::say(&app, 0.95, "Installing…");
        }
        log(&format!("starting the installer for {to}; TBV closes now and the installer waits for it"));
        // On Windows this starts the installer and ends TBV: the installer
        // waits for it to be gone, puts the new version in, checks it, and
        // opens it.
        if let Err(e) = update.install(bytes) {
            log(&format!("the installer for {to} couldn't be started: {e}"));
            attempt.failed = true;
            write_attempt(&app, &attempt);
            // Sync was wound down for the update: start TBV afresh.
            app.restart();
        }
        log(&format!("installed {to}: restarting"));
        clear_attempt(&app);
        app.restart();
    }

    /// Only in the builds made by the Windows update test
    /// (.github/workflows/update-test.yml, built with TBV_UPDATE_TEST set):
    /// updates by itself 20 seconds after opening, the way opening does when
    /// installing updates by itself is on. Released builds never have it.
    pub fn test_run(app: &AppHandle) {
        if option_env!("TBV_UPDATE_TEST").is_none() {
            return;
        }
        let app = app.clone();
        tauri::async_runtime::spawn(async move {
            tokio_sleep().await;
            // The test leaves this file to stand for pressing Try again.
            let by_hand = app.path().app_data_dir().map(|d| d.join("update-test-retry")).ok().filter(|f| f.exists());
            if let Some(file) = &by_hand {
                let _ = std::fs::remove_file(file);
            }
            match check(&app).await {
                Ok(info) if info.failed_before && by_hand.is_none() => log("test: the update found didn't install before, so it isn't tried by itself"),
                Ok(info) if info.version.is_some() => {
                    // A second ask at the same moment must be turned away.
                    let again = app.clone();
                    tauri::async_runtime::spawn(async move {
                        std::thread::sleep(std::time::Duration::from_millis(50));
                        if let Err(e) = install(again, false).await {
                            log(&format!("test: second update ask: {e}"));
                        }
                    });
                    if let Err(e) = install(app.clone(), by_hand.is_some()).await {
                        log(&format!("test: update didn't go ahead: {e}"));
                    }
                }
                Ok(_) => log("test: no newer version"),
                Err(e) => log(&format!("test: {e}")),
            }
        });
    }

    async fn tokio_sleep() {
        let (tx, rx) = tauri::async_runtime::channel::<()>(1);
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_secs(20));
            let _ = tx.blocking_send(());
        });
        let mut rx = rx;
        let _ = rx.recv().await;
    }

    fn now() -> String {
        tbv_core::time::now_utc().to_string()
    }
}

#[cfg(not(any(target_os = "ios", target_os = "android")))]
pub use desktop::{note_opening, test_run, Found};

#[tauri::command]
pub async fn update_check(app: tauri::AppHandle) -> Result<UpdateInfo, String> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    return desktop::check(&app).await;
    #[cfg(any(target_os = "ios", target_os = "android"))]
    Ok(UpdateInfo { can_update: false, current: app.package_info().version.to_string(), ..Default::default() })
}

/// `retry`: asked for by hand, so an update that didn't go in last time is tried again.
#[tauri::command]
pub async fn update_install(app: tauri::AppHandle, retry: Option<bool>) -> Result<(), String> {
    #[cfg(not(any(target_os = "ios", target_os = "android")))]
    return desktop::install(app, retry.unwrap_or(false)).await;
    #[cfg(any(target_os = "ios", target_os = "android"))]
    {
        let _ = (app, retry);
        Err("This copy of TBV is updated by the App Store.".into())
    }
}

/// The page has saved everything for an update (src/main.tsx).
#[tauri::command]
pub fn update_saved() {
    #[cfg(windows)]
    crate::windows_quit::update_saved();
}

#[cfg(all(test, not(any(target_os = "ios", target_os = "android"))))]
mod tests {
    use super::desktop::is_newer;
    use semver::Version;

    #[test]
    fn the_move_to_0_x_still_updates_1_x_installs() {
        let v = |s: &str| Version::parse(s).unwrap();
        assert!(is_newer(&v("1.61.0"), &v("0.62.0")));
        assert!(is_newer(&v("0.62.0"), &v("0.63.0")));
        assert!(!is_newer(&v("0.63.0"), &v("0.62.0")));
        assert!(!is_newer(&v("0.62.0"), &v("0.62.0")));
        assert!(is_newer(&v("0.70.0"), &v("1.0.0")), "launch");
    }

    use super::desktop::{judge, Attempt, Outcome};

    fn tried(from: &str, to: &str) -> Option<Attempt> {
        Some(Attempt { from: from.into(), to: to.into(), at: "2026-12-27T02:10:00Z".into(), stage: "installer started".into(), failed: false })
    }

    #[test]
    fn an_update_that_went_in_is_cleared() {
        assert!(matches!(judge("0.251.66", tried("0.251.60", "0.251.66")), Outcome::Installed(_)));
        // Something newer went in by hand meanwhile: also fine.
        assert!(matches!(judge("0.251.70", tried("0.251.60", "0.251.66")), Outcome::Installed(_)));
        assert_eq!(judge("0.251.66", None), Outcome::None);
    }

    #[test]
    fn opening_on_the_old_version_is_a_failed_update() {
        // embre's PC, 27 December: 0.251.60 opened again after trying 0.251.66.
        assert!(matches!(judge("0.251.60", tried("0.251.60", "0.251.66")), Outcome::Failed(_)));
    }
}
