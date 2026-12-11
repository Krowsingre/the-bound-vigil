//! Attunement › Accessibility › Windows (embre, 28 November): starting TBV with Windows, and
//! closing to the system tray. Started with Windows, TBV goes through its splash and then waits
//! minimized (see splash.rs). With Close to system tray on, closing the window hides it, and the
//! tray icon brings it back (Open TBV) or ends it (Quit).

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::AppHandle;
#[cfg(desktop)]
use tauri::Manager;

/// What Windows passes when it starts TBV at sign-in.
pub const MINIMIZED_ARG: &str = "--minimized";

static CLOSE_TO_TRAY: AtomicBool = AtomicBool::new(false);
/// Opened by hand while starting minimized with Windows: it opens as usual instead.
static OPENED_BY_HAND: AtomicBool = AtomicBool::new(false);

/// Whether someone opened TBV themselves since it started (so a start at sign-in shouldn't stay minimized).
pub fn opened_by_hand() -> bool {
    OPENED_BY_HAND.load(Ordering::SeqCst) || std::env::var_os(OPENED_BY_HAND_ENV).is_some()
}

/// Carries "opened by hand" into the TBV started afresh below, which keeps this one's
/// arguments (a `--minimized` from Windows sign-in included).
const OPENED_BY_HAND_ENV: &str = "TBV_OPENED_BY_HAND";
/// Quit from the tray: the close that follows really ends TBV.
static QUITTING: AtomicBool = AtomicBool::new(false);

#[cfg(desktop)]
const TRAY_ID: &str = "tbv-tray";

/// Whether closing the main window should hide it in the tray instead of ending TBV.
pub fn hides_on_close() -> bool {
    CLOSE_TO_TRAY.load(Ordering::SeqCst) && !QUITTING.load(Ordering::SeqCst)
}

/// Close to system tray, on or off: the page says so as it opens, and whenever it changes.
#[tauri::command]
pub fn set_close_to_tray(app: AppHandle, on: bool) -> Result<(), String> {
    CLOSE_TO_TRAY.store(on, Ordering::SeqCst);
    #[cfg(desktop)]
    {
        if on {
            if app.tray_by_id(TRAY_ID).is_none() {
                build_tray(&app).map_err(|e| e.to_string())?;
            }
        } else {
            let _ = app.remove_tray_by_id(TRAY_ID);
        }
    }
    #[cfg(not(desktop))]
    let _ = app;
    Ok(())
}

#[cfg(desktop)]
fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem};
    use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
    let open_item = MenuItem::with_id(app, "tbv-tray-open", "Open TBV", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "tbv-tray-quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open_item, &quit_item])?;
    let mut tray = TrayIconBuilder::with_id(TRAY_ID).tooltip("The Bound Vigil").menu(&menu).show_menu_on_left_click(false);
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.on_menu_event(|app, event| match event.id().as_ref() {
        "tbv-tray-open" => show(app),
        "tbv-tray-quit" => quit(app),
        _ => {}
    })
    .on_tray_icon_event(|tray, event| {
        if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
            show(tray.app_handle());
        }
    })
    .build(app)?;
    Ok(())
}

/// TBV was opened again while running (Windows): the running one comes
/// forward, from the tray or minimized. Windows starting it at sign-in while
/// it's already running does nothing. During the splash, the splash comes
/// forward and TBV opens as usual (not minimized) when it's done.
#[cfg(windows)]
pub fn opened_again(app: &AppHandle, args: &[String]) {
    if args.iter().any(|a| a == MINIMIZED_ARG) {
        return;
    }
    OPENED_BY_HAND.store(true, Ordering::SeqCst);
    crate::errlog::write("open", "opened again while running: bringing the window forward");
    // A TBV that was closing but never finished ending (its windows gone, its tray icon
    // still there) took the new launch and showed nothing, until Quit in the tray
    // (embre, 3 December). It starts afresh instead, as the launch meant.
    if crate::windows_quit::ending() || app.get_webview_window("main").is_none() {
        crate::errlog::write("open", "opened again while TBV was ending: starting afresh");
        std::env::set_var(OPENED_BY_HAND_ENV, "1");
        app.restart();
    }
    let app = app.clone();
    // On the window's own thread: the call comes from the single-instance helper's.
    let _ = app.clone().run_on_main_thread(move || {
        if let Some(splash) = app.get_webview_window("splash") {
            let _ = splash.unminimize();
            bring_forward(&splash);
            return;
        }
        show(&app);
    });
}

/// Shows a window in front of the others. Windows only lets the app the person last used take
/// the front, so a window brought back from the tray by a second launch (or a click in the tray)
/// could open behind everything, or only flash in the taskbar, and TBV seemed not to open
/// (embre, 3 December). Briefly topmost puts it in front whatever Windows decides about focus.
#[cfg(desktop)]
fn bring_forward(window: &tauri::WebviewWindow) {
    let _ = window.set_always_on_top(true);
    if let Err(error) = window.set_focus() {
        crate::errlog::write("open", &format!("couldn't focus the window: {error}"));
    }
    let _ = window.set_always_on_top(false);
}

/// Lets the TBV already running take the front when this launch hands over to it: Windows gives
/// that right to the app just started, not to the one in the tray.
#[cfg(windows)]
pub fn let_running_copy_come_forward() {
    use windows::Win32::UI::WindowsAndMessaging::{AllowSetForegroundWindow, ASFW_ANY};
    unsafe {
        let _ = AllowSetForegroundWindow(ASFW_ANY);
    }
}

/// Brings the main window back from the tray (or from minimized).
#[cfg(desktop)]
fn show(app: &AppHandle) {
    match app.get_webview_window("main") {
        Some(main) => {
            if let Err(error) = main.show() {
                crate::errlog::write("open", &format!("couldn't show the window: {error}"));
            }
            let _ = main.unminimize();
            bring_forward(&main);
        }
        None => crate::errlog::write("open", "no main window to bring back"),
    }
}

/// Quit from the tray: closes the main window the usual way, so reading places are saved first.
#[cfg(desktop)]
fn quit(app: &AppHandle) {
    let again = QUITTING.load(Ordering::SeqCst);
    QUITTING.store(true, Ordering::SeqCst);
    match app.get_webview_window("main") {
        Some(main) => {
            let shown = main.is_visible().unwrap_or(false);
            crate::errlog::write(
                "close",
                &format!("Quit chosen in the tray{} (window {})", if again { " again" } else { "" }, if shown { "open" } else { "hidden" }),
            );
            let _ = main.show();
            let _ = main.close();
        }
        None => {
            crate::errlog::write("close", "Quit chosen in the tray (no window)");
            app.exit(0)
        }
    }
}

/// Start with Windows, on or off: TBV's entry in Windows' list of apps that start at sign-in.
#[tauri::command]
pub fn set_start_with_windows(on: bool) -> Result<(), String> {
    #[cfg(windows)]
    return run_key::set(on);
    #[cfg(not(windows))]
    {
        let _ = on;
        Err("Starting with the computer works on Windows.".into())
    }
}

/// Whether TBV starts with Windows now.
#[tauri::command]
pub fn start_with_windows() -> bool {
    #[cfg(windows)]
    return run_key::is_on();
    #[cfg(not(windows))]
    false
}

#[cfg(windows)]
mod run_key {
    use windows::core::{w, PCWSTR};
    use windows::Win32::Foundation::ERROR_FILE_NOT_FOUND;
    use windows::Win32::System::Registry::{
        RegCloseKey, RegCreateKeyExW, RegDeleteValueW, RegGetValueW, RegSetValueExW, HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_OPTION_NON_VOLATILE, REG_SZ,
        RRF_RT_REG_SZ,
    };

    const KEY: PCWSTR = w!("Software\\Microsoft\\Windows\\CurrentVersion\\Run");
    const NAME: PCWSTR = w!("The Bound Vigil");

    pub fn set(on: bool) -> Result<(), String> {
        let mut key = HKEY::default();
        // SAFETY: the key and value names are static wide strings, and `key` is closed below.
        unsafe {
            RegCreateKeyExW(HKEY_CURRENT_USER, KEY, None, PCWSTR::null(), REG_OPTION_NON_VOLATILE, KEY_SET_VALUE, None, &mut key, None)
                .ok()
                .map_err(|e| e.to_string())?;
        }
        let result = if on {
            let exe = std::env::current_exe().map_err(|e| e.to_string())?;
            let value = format!("\"{}\" {}", exe.display(), super::MINIMIZED_ARG);
            let wide: Vec<u16> = value.encode_utf16().chain(std::iter::once(0)).collect();
            let bytes: Vec<u8> = wide.iter().flat_map(|c| c.to_le_bytes()).collect();
            // SAFETY: `key` is open for writing, and the data is a NUL-ended UTF-16 string.
            unsafe { RegSetValueExW(key, NAME, None, REG_SZ, Some(&bytes)) }
        } else {
            // SAFETY: `key` is open for writing.
            let removed = unsafe { RegDeleteValueW(key, NAME) };
            if removed == ERROR_FILE_NOT_FOUND { Default::default() } else { removed }
        };
        // SAFETY: `key` was opened above.
        unsafe {
            let _ = RegCloseKey(key);
        }
        result.ok().map_err(|e| e.to_string())
    }

    pub fn is_on() -> bool {
        // SAFETY: static wide strings; nothing is read back but whether the value is there.
        unsafe { RegGetValueW(HKEY_CURRENT_USER, KEY, NAME, RRF_RT_REG_SZ, None, None, None).is_ok() }
    }
}
