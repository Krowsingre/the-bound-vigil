//! Kobo in Discover › Commune (embre, 30 November 2026): signing in with
//! Kobo's code, and bringing the account's books and audiobooks in, in the
//! background. Each one is downloaded into a folder of its own and handed to
//! the import queue, which deletes the folder once the book is in, so the
//! import never gets in the way of anything else. A copy-protected book is
//! never unlocked: it's listed in Compendium as locked by Kobo.
//!
//! The library is only locked for a moment at a time, never while waiting on Kobo.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tbv_core::kobo::{self, Activation, Client, Fetch, KoboItem, KoboStatus, LockedBook};
use tbv_core::servers::TempFolder;
use tbv_core::{Error, Library};

use crate::hardcover::lock;
use crate::imports::{Hold, Imports};
use crate::AppLibrary;

/// How long a sign-in code is waited on before it's given up.
const SIGN_IN_WAIT: Duration = Duration::from_secs(15 * 60);
const POLL: Duration = Duration::from_secs(5);
/// TBV looks at the Kobo library by itself this often, while it's open.
const LOOK_EVERY: Duration = Duration::from_secs(12 * 60 * 60);
const TELL_EVERY: Duration = Duration::from_millis(250);

#[derive(Default)]
pub struct Kobo {
    signing: Mutex<Option<Activation>>,
    cancel_sign_in: AtomicBool,
    running: AtomicBool,
    stop: AtomicBool,
    progress: Mutex<Option<(usize, usize)>>,
    problem: Mutex<Option<String>>,
    told: Mutex<Option<Instant>>,
    /// Books handed to the import queue and not done there yet.
    queued: Mutex<std::collections::HashSet<String>>,
    /// Books the last look left on Kobo because the Archive has them already.
    in_archive: Mutex<usize>,
}

/// What Commune shows.
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KoboView {
    #[serde(flatten)]
    pub status: KoboStatus,
    /// Looking at the Kobo library right now.
    pub checking: bool,
    /// Books brought down so far, of how many, while downloading.
    pub downloading: Option<(usize, usize)>,
    pub problem: Option<String>,
    /// Books the last look didn't download because they're in the Archive already.
    pub in_archive: usize,
}

impl Kobo {
    fn view(&self, library: &Mutex<Library>) -> tbv_core::Result<KoboView> {
        let status = lock(library)?.kobo_status()?;
        Ok(KoboView {
            status,
            checking: self.running.load(Ordering::SeqCst),
            downloading: *self.progress.lock().map_err(|_| busy())?,
            problem: self.problem.lock().map_err(|_| busy())?.clone(),
            in_archive: *self.in_archive.lock().map_err(|_| busy())?,
        })
    }

    fn tell(&self, app: &AppHandle, now: bool) {
        if !now {
            let Ok(mut told) = self.told.lock() else { return };
            if told.is_some_and(|t| t.elapsed() < TELL_EVERY) {
                return;
            }
            *told = Some(Instant::now());
        }
        let library = app.state::<AppLibrary>().0.clone();
        if let Ok(view) = self.view(&library) {
            let _ = app.emit("kobo-changed", view);
        }
    }

    fn set_problem(&self, problem: Option<String>) {
        if let Ok(mut p) = self.problem.lock() {
            *p = problem;
        }
    }

    /// Looks at the Kobo library and brings in what isn't here yet, in the
    /// background. Nothing happens if a look is going already or nobody's signed in.
    pub fn start(self: &Arc<Self>, app: &AppHandle) {
        if self.running.swap(true, Ordering::SeqCst) {
            return;
        }
        self.stop.store(false, Ordering::SeqCst);
        let (me, app) = (self.clone(), app.clone());
        thread::spawn(move || {
            me.tell(&app, true);
            let library = app.state::<AppLibrary>().0.clone();
            let imports = app.state::<Arc<Imports>>().inner().clone();
            let result = me.run(&app, &library, &imports);
            if let Ok(mut p) = me.progress.lock() {
                *p = None;
            }
            match result {
                Ok(()) => {}
                Err(Error::SignedOut) => me.set_problem(Some("Kobo signed TBV out. Sign in to Kobo again.".into())),
                Err(e) => me.set_problem(Some(e.to_string())),
            }
            me.running.store(false, Ordering::SeqCst);
            me.tell(&app, true);
        });
    }

    fn run(self: &Arc<Self>, app: &AppHandle, library: &Arc<Mutex<Library>>, imports: &Arc<Imports>) -> tbv_core::Result<()> {
        let Some(account) = lock(library)?.kobo_account()? else { return Ok(()) };
        self.set_problem(None);
        if let Ok(mut n) = self.in_archive.lock() {
            *n = 0;
        }
        let mut client = Client::new(account)?;
        let items = client.library();
        self.keep_renewed(library, &mut client)?;
        let items = items?;
        let (wanted, folder) = {
            let library = lock(library)?;
            library.save_kobo_items(&items)?;
            (library.kobo_to_fetch()?, kobo::downloads_dir(&library))
        };
        // The listing carries the download addresses an audiobook needs.
        // Books still in the import queue from an earlier look aren't fetched twice.
        let queued = self.queued.lock().map_err(|_| busy())?.clone();
        let wanted: Vec<KoboItem> = wanted
            .into_iter()
            .filter(|w| !queued.contains(&w.id))
            .map(|w| items.iter().find(|i| i.id == w.id).cloned().unwrap_or(w))
            .collect();
        self.tell(app, true);
        if wanted.is_empty() {
            return Ok(());
        }
        std::fs::create_dir_all(&folder)?;
        // A book the Archive has already (bought on Kobo, but brought in from
        // elsewhere too) is left on Kobo, never downloaded (embre, 13 December).
        let index = {
            let reader = lock(library)?.open_reader()?;
            reader.archive_index()?
        };
        let total = wanted.len();
        let mut failed = 0;
        let mut found = 0;
        for (done, item) in wanted.iter().enumerate() {
            if self.stop.load(Ordering::SeqCst) {
                break;
            }
            let number = item.series_number.as_deref().and_then(|n| n.trim().parse::<f64>().ok());
            if index.from_title(item.audiobook, &item.title, &item.author, number).is_some() {
                lock(library)?.kobo_fetched(&item.id)?;
                found += 1;
                if let Ok(mut n) = self.in_archive.lock() {
                    *n = found;
                }
                continue;
            }
            if let Ok(mut p) = self.progress.lock() {
                *p = Some((done, total));
            }
            self.tell(app, false);
            match self.bring(app, library, imports, &mut client, item, &folder) {
                Ok(()) => {}
                Err(e @ (Error::SignedOut | Error::Offline(_))) => return Err(e),
                Err(_) if self.stop.load(Ordering::SeqCst) => break,
                Err(_) => failed += 1,
            }
            self.keep_renewed(library, &mut client)?;
        }
        if failed > 0 {
            self.set_problem(Some(format!(
                "{failed} {} from Kobo couldn't be downloaded. Check now tries again.",
                if failed == 1 { "book" } else { "books" }
            )));
        }
        Ok(())
    }

    /// Brings one Kobo book in: downloaded to a folder of its own, then
    /// handed to the import queue, which deletes the folder once it's in.
    fn bring(
        self: &Arc<Self>,
        app: &AppHandle,
        library: &Arc<Mutex<Library>>,
        imports: &Arc<Imports>,
        client: &mut Client,
        item: &KoboItem,
        folder: &std::path::Path,
    ) -> tbv_core::Result<()> {
        let mut keep_going = |_: u64, _: u64| !self.stop.load(Ordering::SeqCst);
        let source = match client.fetch(item)? {
            Fetch::Locked => return lock(library)?.kobo_locked(&item.id),
            Fetch::Nothing => return Ok(()),
            Fetch::File { url, extension } => {
                let hold = TempFolder::new(folder)?;
                let path = hold.path().join(format!("{}.{extension}", kobo::file_name(item)));
                client.download(&url, &path, &mut keep_going)?;
                (path, hold)
            }
            Fetch::Audiobook { url } => {
                let hold = TempFolder::new(folder)?;
                let path = hold.path().join(kobo::file_name(item));
                client.download_audiobook(&url, &path, &mut keep_going)?;
                (path, hold)
            }
        };
        let (path, hold) = source;
        let hold: Hold = Arc::new(hold);
        // It counts as brought in only once the import is over, so a book whose
        // import fails, is cancelled, or never finishes is fetched again later.
        let (me, shared, id) = (self.clone(), library.clone(), item.id.clone());
        if let Ok(mut queued) = self.queued.lock() {
            queued.insert(id.clone());
        }
        let settled = Box::new(move |_: u64, result: &tbv_core::model::ImportResult| {
            if !matches!(result, tbv_core::model::ImportResult::Failed { .. }) {
                if let Err(e) = lock(&shared).and_then(|l| l.kobo_fetched(&id)) {
                    eprintln!("couldn't note a Kobo book as brought in: {e}");
                }
            }
            if let Ok(mut queued) = me.queued.lock() {
                queued.remove(&id);
            }
        });
        imports.queue_settled(app, library, path, hold, settled);
        Ok(())
    }

    /// Keeps Kobo's renewed sign-in, unless this device signed out meanwhile.
    fn keep_renewed(&self, library: &Mutex<Library>, client: &mut Client) -> tbv_core::Result<()> {
        if !client.renewed {
            return Ok(());
        }
        client.renewed = false;
        let library = lock(library)?;
        let same = library.kobo_account()?.is_some_and(|a| a.user_id == client.account.user_id);
        if same && !self.stop.load(Ordering::SeqCst) {
            library.save_kobo_account(Some(&client.account))?;
        }
        Ok(())
    }
}

fn busy() -> Error {
    Error::Unsuitable("TBV is busy; try again in a moment".into())
}

/// Brings in what's new on Kobo once TBV has been open a little while, and
/// again every so often, while signed in on this device.
pub fn start_looking(app: &AppHandle) {
    let app = app.clone();
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(45));
        loop {
            let library = app.state::<AppLibrary>().0.clone();
            let due = lock(&library).and_then(|l| l.kobo_due(LOOK_EVERY)).unwrap_or(false);
            if due {
                app.state::<Arc<Kobo>>().start(&app);
            }
            thread::sleep(Duration::from_secs(60 * 60));
        }
    });
}

fn library_of(state: &State<'_, AppLibrary>) -> Arc<Mutex<Library>> {
    state.0.clone()
}

async fn off_thread<T: Send + 'static>(work: impl FnOnce() -> tbv_core::Result<T> + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || work().map_err(|e| e.to_string())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn kobo_status(state: State<'_, AppLibrary>, kobo: State<'_, Arc<Kobo>>) -> Result<KoboView, String> {
    let (library, kobo) = (library_of(&state), kobo.inner().clone());
    off_thread(move || kobo.view(&library)).await
}

/// Asks Kobo for a sign-in code.
#[tauri::command]
pub async fn kobo_begin_sign_in(kobo: State<'_, Arc<Kobo>>) -> Result<Activation, String> {
    let kobo = kobo.inner().clone();
    off_thread(move || {
        let activation = kobo::begin_sign_in()?;
        *kobo.signing.lock().map_err(|_| busy())? = Some(activation.clone());
        kobo.cancel_sign_in.store(false, Ordering::SeqCst);
        Ok(activation)
    })
    .await
}

/// Opens kobo.com/activate. On iPhone it opens over TBV, so TBV stays awake
/// to hear that the code was typed.
#[tauri::command]
pub async fn kobo_open_activate() -> Result<(), String> {
    #[cfg(target_os = "ios")]
    tauri_plugin_tbv_ios::open_sign_in(kobo::ACTIVATE_URL).map_err(|e| e.to_string())?;
    #[cfg(not(target_os = "ios"))]
    tauri_plugin_opener::open_url(kobo::ACTIVATE_URL, None::<&str>).map_err(|e| format!("The browser couldn't be opened: {e}"))?;
    Ok(())
}

/// Waits for the code to be typed at kobo.com/activate, then finishes
/// signing in and starts bringing the books in.
#[tauri::command]
pub async fn kobo_finish_sign_in(app: AppHandle, state: State<'_, AppLibrary>, kobo: State<'_, Arc<Kobo>>) -> Result<KoboView, String> {
    let (library, kobo) = (library_of(&state), kobo.inner().clone());
    let result = off_thread({
        let (library, kobo) = (library.clone(), kobo.clone());
        move || {
            let activation = kobo.signing.lock().map_err(|_| busy())?.clone().ok_or_else(|| Error::Unsuitable("Start signing in to Kobo again.".into()))?;
            let started = Instant::now();
            let found = loop {
                if kobo.cancel_sign_in.load(Ordering::SeqCst) {
                    return Err(Error::Unsuitable("Signing in was cancelled.".into()));
                }
                if started.elapsed() > SIGN_IN_WAIT {
                    return Err(Error::Unsuitable("The code ran out. Start signing in to Kobo again.".into()));
                }
                if let Some(found) = kobo::poll_sign_in(&activation)? {
                    break found;
                }
                thread::sleep(POLL);
            };
            let (email, user_id, user_key) = found;
            let account = kobo::finish_sign_in(&activation, email, user_id, user_key)?;
            lock(&library)?.save_kobo_account(Some(&account))?;
            *kobo.signing.lock().map_err(|_| busy())? = None;
            kobo.set_problem(None);
            kobo.view(&library)
        }
    })
    .await;
    #[cfg(target_os = "ios")]
    tauri_plugin_tbv_ios::close_sign_in();
    if result.is_ok() {
        kobo.start(&app);
    }
    result
}

#[tauri::command]
pub fn kobo_cancel_sign_in(kobo: State<'_, Arc<Kobo>>) {
    kobo.cancel_sign_in.store(true, Ordering::SeqCst);
    if let Ok(mut s) = kobo.signing.lock() {
        *s = None;
    }
}

/// Forgets this device's Kobo sign-in. The books already brought in stay.
#[tauri::command]
pub async fn kobo_sign_out(app: AppHandle, state: State<'_, AppLibrary>, kobo: State<'_, Arc<Kobo>>) -> Result<KoboView, String> {
    let (library, kobo) = (library_of(&state), kobo.inner().clone());
    kobo.stop.store(true, Ordering::SeqCst);
    let view = off_thread(move || {
        lock(&library)?.save_kobo_account(None)?;
        kobo.set_problem(None);
        kobo.view(&library)
    })
    .await;
    app.state::<Arc<Kobo>>().tell(&app, true);
    view
}

#[tauri::command]
pub fn kobo_check_now(app: AppHandle, kobo: State<'_, Arc<Kobo>>) {
    kobo.start(&app);
}

#[tauri::command]
pub fn kobo_stop(kobo: State<'_, Arc<Kobo>>) {
    kobo.stop.store(true, Ordering::SeqCst);
}

#[tauri::command]
pub async fn kobo_locked_books(state: State<'_, AppLibrary>) -> Result<Vec<LockedBook>, String> {
    let library = library_of(&state);
    off_thread(move || lock(&library)?.kobo_locked_books()).await
}
