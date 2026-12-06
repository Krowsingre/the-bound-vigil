//! Opening TBV on a computer: a small card with the splash shows at once,
//! while the main window gets ready out of sight. The page says how far it
//! has got (the card's bar) and when its first screen is drawn; then the
//! main window shows behind the card, already finished, and once it has
//! drawn itself on screen the card breaks up into specks (or fades, with
//! Reduce motion on), the pages falling only inside the card (embre, 27 November).
//! The window is bigger than the card, with clear room round it for its shadow.
//!
//! The hidden window is made the size of the screen from the start, so the
//! page lays itself out once, at its real size. (Made at its normal size and
//! maximised when shown, Windows stretched the smaller picture into place
//! and the page redrew, which looked like a blur settling.) Windows' own
//! opening animation is turned off for it too.

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget, Manager};

const LABEL: &str = "splash";
/// The main window shows by itself after this long, whatever the page says.
#[cfg(desktop)]
const AT_MOST: Duration = Duration::from_secs(25);

static SHOWN: AtomicBool = AtomicBool::new(false);
static REVEALED: AtomicBool = AtomicBool::new(false);
/// The card goes after this long once the main window shows, if the page never says it has drawn.
#[cfg(desktop)]
const DRAWN_AT_MOST: Duration = Duration::from_millis(1500);
/// The card's size, and the clear room round it for its specks to drift into.
#[cfg(desktop)]
const CARD: (f64, f64) = (420.0, 630.0);
#[cfg(desktop)]
const ROOM: f64 = 130.0;

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct Splash {
    progress: f64,
    label: Option<String>,
    done: bool,
    /// Fade instead of breaking up (Reduce motion, or Fade chosen).
    still: bool,
    /// Pop like a bubble instead of breaking up (embre, 30 November).
    pop: bool,
}

/// Makes the main window, hidden on a computer behind the splash card.
pub fn open(app: &tauri::App) -> tauri::Result<()> {
    let config = app.config().app.windows.iter().find(|w| w.label == "main").cloned().ok_or(tauri::Error::WindowNotFound)?;
    #[cfg(desktop)]
    {
        // The card opens on the screen TBV was last on (embre, 6 December),
        // with as much room round it as that screen allows.
        let screen = crate::window_place::last_screen(app.handle())
            .or_else(|| app.primary_monitor().ok().flatten().as_ref().map(crate::window_place::work_area));
        let (width, height) = screen
            .map(|(_, (w, h))| ((CARD.0 + 2.0 * ROOM).min(w), (CARD.1 + 2.0 * ROOM).min(h)))
            .unwrap_or((CARD.0 + 36.0, CARD.1 + 36.0));
        let card = build_card(app.handle(), width, height, screen)?;
        let main = tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.visible(false);
        // The Mac keeps its own window buttons, over the top of the sidebar.
        #[cfg(target_os = "macos")]
        let main = main
            .decorations(true)
            .title_bar_style(tauri::TitleBarStyle::Overlay)
            .hidden_title(true)
            .traffic_light_position(tauri::LogicalPosition::new(14.0, 20.0));
        // Every screen's working area (without the taskbar), the card's first.
        let logical = crate::window_place::work_area;
        let first = card.current_monitor().ok().flatten().or_else(|| app.primary_monitor().ok().flatten());
        let mut areas: Vec<_> = first.iter().map(logical).collect();
        let lead = areas.first().copied();
        areas.extend(app.available_monitors().unwrap_or_default().iter().map(logical).filter(|a| Some(*a) != lead));
        // The size it had last time when not maximised, and whether it was (embre, 1 December).
        let place = crate::window_place::choose(
            crate::window_place::saved(app.handle()),
            &areas,
            (config.min_width.unwrap_or(0.0), config.min_height.unwrap_or(0.0)),
            config.maximized,
        );
        crate::window_place::set_opens_maximized(place.map_or(config.maximized, |p| p.maximized));
        // Opening maximised, the hidden window is made the size of the screen it
        // will fill (see above); otherwise at its own size and place.
        let fill = place.filter(|p| p.maximized).and_then(|p| {
            areas
                .iter()
                .copied()
                .find(|((ax, ay), (aw, ah))| p.x + 100.0 >= *ax && p.x + 100.0 < ax + aw && p.y + 10.0 >= *ay && p.y + 10.0 < ay + ah)
                .or(areas.first().copied())
        });
        let main = match (place, fill) {
            (_, Some(((x, y), (w, h)))) => main.position(x, y).inner_size(w, h),
            (Some(p), None) => main.maximized(false).position(p.x, p.y).inner_size(p.width, p.height),
            (None, None) => main,
        };
        let main = main.build()?;
        #[cfg(windows)]
        transitions(&main, false);
        // Restore down goes back to the normal size, not the whole screen.
        #[cfg(windows)]
        if let (Some(p), Some(_)) = (place, fill) {
            normal_place(&main, p);
        }
        #[cfg(not(windows))]
        let _ = main;
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            std::thread::sleep(AT_MOST);
            show_main(&handle);
        });
    }
    #[cfg(mobile)]
    tauri::WebviewWindowBuilder::from_config(app.handle(), &config)?.build()?;
    Ok(())
}

/// The splash card's window, the size given (with room round it for its
/// specks), centred on the screen given (its working area), else the main one.
#[cfg(desktop)]
fn build_card(app: &AppHandle, width: f64, height: f64, screen: Option<((f64, f64), (f64, f64))>) -> tauri::Result<tauri::WebviewWindow> {
    let card = tauri::WebviewWindowBuilder::new(app, LABEL, tauri::WebviewUrl::App("splash.html".into()))
        .title("The Bound Vigil")
        .inner_size(width, height);
    let card = centred(card, (width, height), screen)
        .resizable(false)
        .maximizable(false)
        .decorations(false)
        .shadow(false);
    #[cfg(not(target_os = "macos"))]
    let card = card.transparent(true);
    // A see-through window needs Apple's private API, which the Mac App Store
    // refuses, so on a Mac the window is the card itself, dark to its edges.
    #[cfg(target_os = "macos")]
    let card = {
        let _ = (width, height);
        centred(card.inner_size(CARD.0, CARD.1), CARD, screen).background_color(tauri::window::Color(11, 12, 14, 255))
    };
    let card = card.build()?;
    to_front(&card);
    Ok(card)
}

/// Centres a window of the size given on the screen given (its working area), else on the main screen.
#[cfg(desktop)]
fn centred<'a, R: tauri::Runtime, M: Manager<R>>(
    builder: tauri::WebviewWindowBuilder<'a, R, M>,
    (w, h): (f64, f64),
    screen: Option<((f64, f64), (f64, f64))>,
) -> tauri::WebviewWindowBuilder<'a, R, M> {
    match screen {
        Some(((ax, ay), (aw, ah))) => builder.position(ax + (aw - w).max(0.0) / 2.0, ay + (ah - h).max(0.0) / 2.0),
        None => builder.center(),
    }
}

/// Brings the card in front of other windows once as it opens, without
/// keeping it there (embre, 6 December): on for a moment and straight off
/// again, which is how Windows lets a window just started come to the front.
#[cfg(desktop)]
fn to_front(card: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        let _ = card.set_always_on_top(true);
        let _ = card.set_always_on_top(false);
    }
    let _ = card.set_focus();
}

/// Ties the card to the main window, as a dialog is to its app: it stays in
/// front of TBV's window while that draws behind it, but other apps can still
/// go over it (embre, 6 December). None takes the tie off again.
#[cfg(windows)]
fn tie_to(card: &tauri::WebviewWindow, main: Option<&tauri::WebviewWindow>) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{SetWindowLongPtrW, GWLP_HWNDPARENT};
    let Ok(hwnd) = card.hwnd() else { return };
    let owner = main.and_then(|m| m.hwnd().ok()).map_or(0, |h| h.0 as isize);
    // SAFETY: the card's window handle is alive (the card is), and the owner
    // is the main window's live handle or none.
    unsafe {
        let _ = SetWindowLongPtrW(HWND(hwnd.0 as _), GWLP_HWNDPARENT, owner);
    }
}

/// Updating: the splash card comes back in place of the window, and says how
/// the download is going, so updating happens inside it (Windows' installer
/// runs out of sight). True when the card was made for this, rather than
/// still up from opening.
#[cfg(desktop)]
pub fn show_for_update(app: &AppHandle) -> bool {
    if app.get_webview_window(LABEL).is_some() {
        return false;
    }
    // On the screen the window is on.
    let screen = app.get_webview_window("main").and_then(|m| m.current_monitor().ok().flatten()).as_ref().map(crate::window_place::work_area);
    let made = build_card(app, CARD.0 + 36.0, CARD.1 + 36.0, screen).is_ok();
    if made {
        if let Some(main) = app.get_webview_window("main") {
            let _ = main.hide();
        }
    }
    made
}

/// The update's progress on the card.
#[cfg(desktop)]
pub fn say(app: &AppHandle, progress: f64, label: &str) {
    let _ = app.emit_to(EventTarget::webview_window(LABEL), "tbv://splash", Splash { progress, label: Some(label.into()), done: false, still: false, pop: false });
}

/// The update didn't go ahead: the window comes back and the card goes.
#[cfg(desktop)]
pub fn end_update(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.show();
        let _ = main.set_focus();
    }
    if let Some(card) = app.get_webview_window(LABEL) {
        let _ = card.destroy();
    }
}

/// How far opening has got, for the card's bar.
#[tauri::command]
pub fn startup_progress(app: AppHandle, progress: f64, label: Option<String>) {
    let _ = app.emit_to(EventTarget::webview_window(LABEL), "tbv://splash", Splash { progress, label, done: false, still: false, pop: false });
}

/// The first screen is ready: show it behind the card.
#[tauri::command]
pub fn startup_done(app: AppHandle) {
    show_main(&app);
}

/// The main window has drawn itself on screen: let the card go, breaking
/// up unless `still` (Reduce motion).
#[tauri::command]
pub fn startup_painted(app: AppHandle, still: Option<bool>, pop: Option<bool>) {
    reveal(&app, still.unwrap_or(false), pop.unwrap_or(false));
}

fn show_main(app: &AppHandle) {
    if SHOWN.swap(true, Ordering::SeqCst) {
        return;
    }
    // The card stays in front of the window while it draws behind it: tied
    // to it on Windows (not over other apps), kept on top elsewhere.
    #[cfg(windows)]
    if let Some(card) = app.get_webview_window(LABEL) {
        tie_to(&card, app.get_webview_window("main").as_ref());
    }
    #[cfg(all(desktop, not(windows)))]
    if let Some(card) = app.get_webview_window(LABEL) {
        let _ = card.set_always_on_top(true);
    }
    if let Some(main) = app.get_webview_window("main") {
        // It opens filling the screen; a window made hidden doesn't always keep that.
        #[cfg(desktop)]
        let fills = crate::window_place::opens_maximized();
        #[cfg(desktop)]
        if fills && !main.is_maximized().unwrap_or(false) {
            let _ = main.maximize();
        }
        let _ = main.show();
        #[cfg(desktop)]
        crate::window_place::settle();
    }
    #[cfg(desktop)]
    {
        let app = app.clone();
        std::thread::spawn(move || {
            std::thread::sleep(DRAWN_AT_MOST);
            reveal(&app, true, false);
        });
    }
}

fn reveal(app: &AppHandle, still: bool, pop: bool) {
    if !SHOWN.load(Ordering::SeqCst) || REVEALED.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(main) = app.get_webview_window("main") {
        // Started with Windows: the card plays as usual, and the window waits minimized.
        // Minimizing exists only on computers; phones always focus.
        #[cfg(desktop)]
        if started_minimized() {
            // Untied first, or the card would go down with the window and its pages never fall.
            #[cfg(windows)]
            if let Some(card) = app.get_webview_window(LABEL) {
                tie_to(&card, None);
            }
            let _ = main.minimize();
        } else {
            let _ = main.set_focus();
        }
        #[cfg(not(desktop))]
        let _ = main.set_focus();
    }
    let _ = app.emit_to(EventTarget::webview_window(LABEL), "tbv://splash", Splash { progress: 1.0, label: None, done: true, still, pop });
    let app = app.clone();
    std::thread::spawn(move || {
        // The card's fade; or, breaking up, the card says when its last page has
        // fallen (splash_finished), and this is only in case it never does.
        std::thread::sleep(if still { Duration::from_millis(400) } else { CARD_AT_MOST });
        card_gone(&app);
    });
}

/// TBV was started by Windows at sign-in (Attunement › Accessibility › Start with Windows,
/// embre 28 November): it goes through the splash, then waits minimized.
#[cfg(desktop)]
pub fn started_minimized() -> bool {
    std::env::args().any(|a| a == crate::tray::MINIMIZED_ARG) && !crate::tray::opened_by_hand()
}

/// The longest the card waits for its pages to finish falling.
const CARD_AT_MOST: Duration = Duration::from_millis(15_000);
static CARD_GONE: AtomicBool = AtomicBool::new(false);

/// The card's last page has fallen out of it: it can go now (embre, 28 November).
#[tauri::command]
pub fn splash_finished(app: AppHandle) {
    card_gone(&app);
}

fn card_gone(app: &AppHandle) {
    if CARD_GONE.swap(true, Ordering::SeqCst) {
        return;
    }
    if let Some(card) = app.get_webview_window(LABEL) {
        let _ = card.destroy();
    }
    // Minimising and restoring animate as usual from now on.
    #[cfg(windows)]
    if let Some(main) = app.get_webview_window("main") {
        transitions(&main, true);
    }
}

/// Sets the size and place the window goes back to from maximised. The
/// window is still at its full-screen size here and not yet maximised, so
/// its placement's normal rectangle compared with where it is gives the
/// offset Windows keeps it in (from the taskbar, when that's at the top or left).
#[cfg(windows)]
fn normal_place(window: &tauri::WebviewWindow, place: crate::window_place::Place) {
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowPlacement, GetWindowRect, SetWindowPlacement, SW_HIDE, WINDOWPLACEMENT};
    let (Ok(hwnd), Ok(scale)) = (window.hwnd(), window.scale_factor()) else { return };
    let hwnd = HWND(hwnd.0 as _);
    let mut placement = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    let mut now = RECT::default();
    // SAFETY: the window handle is alive (the window is), and both are plain structs Windows fills in.
    unsafe {
        if GetWindowPlacement(hwnd, &mut placement).is_err() || GetWindowRect(hwnd, &mut now).is_err() {
            return;
        }
    }
    let (dx, dy) = (placement.rcNormalPosition.left - now.left, placement.rcNormalPosition.top - now.top);
    let px = |v: f64| (v * scale).round() as i32;
    let (left, top) = (px(place.x) + dx, px(place.y) + dy);
    placement.rcNormalPosition = RECT { left, top, right: left + px(place.width), bottom: top + px(place.height) };
    // Leaves it hidden; it's maximised and shown with the rest (show_main).
    placement.showCmd = SW_HIDE.0 as u32;
    // SAFETY: as above.
    unsafe {
        let _ = SetWindowPlacement(hwnd, &placement);
    }
}

/// Turns Windows' own animations for showing, hiding and resizing a window off or back on.
#[cfg(windows)]
fn transitions(window: &tauri::WebviewWindow, on: bool) {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_TRANSITIONS_FORCEDISABLED};
    let Ok(hwnd) = window.hwnd() else { return };
    let disabled: i32 = if on { 0 } else { 1 };
    // SAFETY: the window handle is alive (the window is), and the value is the
    // 4-byte BOOL this attribute takes.
    unsafe {
        let _ = DwmSetWindowAttribute(
            HWND(hwnd.0 as _),
            DWMWA_TRANSITIONS_FORCEDISABLED,
            (&disabled as *const i32).cast(),
            std::mem::size_of::<i32>() as u32,
        );
    }
}
