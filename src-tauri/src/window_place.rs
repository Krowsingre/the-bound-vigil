//! Where the computer's main window goes, and how big it is when not
//! maximised (embre, 1 December). It used to be made the size of the whole
//! screen and then maximised, so "Restore down" brought back a window that
//! was still nearly the whole screen, and a size dragged by hand was
//! forgotten. Now the last normal size and place are kept on this computer,
//! with whether it was maximised, and TBV opens the same way. The first time,
//! the normal size is three quarters of the screen, centred, and it opens
//! maximised as before.

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};

/// The window's normal place and size (logical pixels), and whether it was maximised.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct Place {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

static LATEST: Mutex<Option<Place>> = Mutex::new(None);
/// Set once the window is shown as it opens. Before that it's made the size
/// of the screen it will fill and then maximised, and that size was kept as
/// its normal one, so Restore down hardly changed it (embre, 4 December).
static SETTLED: AtomicBool = AtomicBool::new(false);

/// The window is shown as it opens: from now on its moves and sizes are kept.
pub fn settle() {
    std::thread::spawn(|| {
        // Maximising sends its own size changes a moment later.
        std::thread::sleep(Duration::from_millis(1500));
        SETTLED.store(true, Ordering::SeqCst);
    });
}
static WAITING: AtomicBool = AtomicBool::new(false);
/// Whether the window opens maximised, settled once it's made.
static OPENS_MAXIMIZED: AtomicBool = AtomicBool::new(true);

fn file(app: &AppHandle) -> Option<PathBuf> {
    Some(app.path().app_local_data_dir().ok()?.join("window.json"))
}

/// The place kept from last time, if it was kept.
pub fn saved(app: &AppHandle) -> Option<Place> {
    let place: Place = serde_json::from_slice(&std::fs::read(file(app)?).ok()?).ok()?;
    (place.width.is_finite()
        && place.height.is_finite()
        && place.x.is_finite()
        && place.y.is_finite())
    .then_some(place)
}

/// The place to open at, given the screens' working areas (position, size; logical)
/// and the smallest size the window may be. The place kept from last time is
/// used if its top still lands on a screen; otherwise three quarters of the
/// first screen, centred.
pub fn choose(
    saved: Option<Place>,
    areas: &[((f64, f64), (f64, f64))],
    min: (f64, f64),
    maximized_first: bool,
) -> Option<Place> {
    let kept_maximized = saved.map(|p| p.maximized);
    let fits = |p: &Place, ((ax, ay), (aw, ah)): &((f64, f64), (f64, f64))| {
        let (cx, cy) = (p.x + p.width.min(200.0) / 2.0, p.y + 10.0);
        cx >= *ax && cx < ax + aw && cy >= *ay && cy < ay + ah
    };
    // A normal size that fills the screen was the opening size kept by
    // mistake (before 0.234): it's left out, so Restore down gives three quarters.
    // Only the screen it opens on counts, not a smaller second screen.
    let saved = saved.filter(|p| {
        !(p.maximized
            && areas
                .iter()
                .find(|a| fits(p, a))
                .is_some_and(|(_, (aw, ah))| p.width >= aw * 0.95 && p.height >= ah * 0.95))
    });
    if let Some(p) = saved {
        if let Some(((_, _), (aw, ah))) = areas.iter().find(|a| fits(&p, a)) {
            return Some(Place {
                width: p.width.clamp(min.0.min(*aw), *aw),
                height: p.height.clamp(min.1.min(*ah), *ah),
                ..p
            });
        }
    }
    let ((ax, ay), (aw, ah)) = *areas.first()?;
    let (width, height) = (
        (aw * 0.75).max(min.0).min(aw),
        (ah * 0.75).max(min.1).min(ah),
    );
    Some(Place {
        x: ax + (aw - width) / 2.0,
        y: ay + (ah - height) / 2.0,
        width,
        height,
        maximized: kept_maximized.unwrap_or(maximized_first),
    })
}

pub fn set_opens_maximized(on: bool) {
    OPENS_MAXIMIZED.store(on, Ordering::SeqCst);
}

pub fn opens_maximized() -> bool {
    OPENS_MAXIMIZED.load(Ordering::SeqCst)
}

/// Notes the window's size and place after it moves or changes size, and
/// keeps them a moment later (once a drag has settled).
pub fn note(window: &tauri::Window) {
    if !SETTLED.load(Ordering::SeqCst) {
        return;
    }
    let maximized = window.is_maximized().unwrap_or(false);
    if window.is_minimized().unwrap_or(false)
        || window.is_fullscreen().unwrap_or(false)
        || !window.is_visible().unwrap_or(false)
    {
        return;
    }
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    let mut latest = LATEST.lock().unwrap_or_else(|e| e.into_inner());
    // Maximised, Windows still knows the size and place it goes back to, and
    // moves that along when the window goes to another screen (Win+Shift+Arrow),
    // so it opens on that screen next time (embre, 6 December).
    #[cfg(windows)]
    let restored = maximized.then(|| restored_place(window)).flatten();
    #[cfg(not(windows))]
    let restored: Option<Place> = None;
    let place = if let Some(p) = restored {
        p
    } else if maximized {
        // Only that it's maximised: the normal size stays what it was.
        match *latest {
            Some(p) => Place {
                maximized: true,
                ..p
            },
            None => match saved(window.app_handle()) {
                Some(p) => Place {
                    maximized: true,
                    ..p
                },
                None => return,
            },
        }
    } else {
        let (Ok(at), Ok(size)) = (window.outer_position(), window.inner_size()) else {
            return;
        };
        let (at, size) = (at.to_logical::<f64>(scale), size.to_logical::<f64>(scale));
        Place {
            x: at.x,
            y: at.y,
            width: size.width,
            height: size.height,
            maximized: false,
        }
    };
    if *latest == Some(place) {
        return;
    }
    *latest = Some(place);
    drop(latest);
    if WAITING.swap(true, Ordering::SeqCst) {
        return;
    }
    let app = window.app_handle().clone();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(800));
        WAITING.store(false, Ordering::SeqCst);
        keep(&app);
    });
}

/// The size and place a maximised window goes back to, as Windows keeps it.
/// Windows gives it relative to the working area of the screen it's on, so
/// that screen's taskbar offset is added back.
#[cfg(windows)]
fn restored_place(window: &tauri::Window) -> Option<Place> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowPlacement, WINDOWPLACEMENT};
    let hwnd = HWND(window.hwnd().ok()?.0 as _);
    let mut placement = WINDOWPLACEMENT { length: std::mem::size_of::<WINDOWPLACEMENT>() as u32, ..Default::default() };
    // SAFETY: the window handle is alive (the window is), and the struct is one Windows fills in.
    unsafe { GetWindowPlacement(hwnd, &mut placement) }.ok()?;
    let monitor = window.current_monitor().ok()??;
    let (screen, work) = (monitor.position(), monitor.work_area().position);
    let scale = window.scale_factor().ok()?;
    let r = placement.rcNormalPosition;
    let (width, height) = (f64::from(r.right - r.left), f64::from(r.bottom - r.top));
    if width <= 0.0 || height <= 0.0 {
        return None;
    }
    let (x, y) = (f64::from(r.left + work.x - screen.x), f64::from(r.top + work.y - screen.y));
    Some(Place { x: x / scale, y: y / scale, width: width / scale, height: height / scale, maximized: true })
}

/// The working area (position, size; logical) of the screen the window was
/// last on, if it's still there: the splash card opens on it (embre, 6 December).
pub fn last_screen(app: &AppHandle) -> Option<((f64, f64), (f64, f64))> {
    let place = saved(app)?;
    let (cx, cy) = (place.x + place.width.min(200.0) / 2.0, place.y + 10.0);
    app.available_monitors().ok()?.iter().map(work_area).find(|((ax, ay), (aw, ah))| cx >= *ax && cx < ax + aw && cy >= *ay && cy < ay + ah)
}

/// A screen's working area (without the taskbar), in logical pixels.
pub fn work_area(m: &tauri::Monitor) -> ((f64, f64), (f64, f64)) {
    let scale = m.scale_factor();
    let area = m.work_area();
    let (at, size) = (area.position.to_logical::<f64>(scale), area.size.to_logical::<f64>(scale));
    ((at.x, at.y), (size.width, size.height))
}

/// Writes the latest place to disk.
pub fn keep(app: &AppHandle) {
    let Some(place) = *LATEST.lock().unwrap_or_else(|e| e.into_inner()) else {
        return;
    };
    if let (Some(path), Ok(bytes)) = (file(app), serde_json::to_vec(&place)) {
        if let Some(dir) = path.parent() {
            let _ = std::fs::create_dir_all(dir);
        }
        let _ = std::fs::write(path, bytes);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SCREEN: ((f64, f64), (f64, f64)) = ((0.0, 0.0), (1920.0, 1040.0));
    const MIN: (f64, f64) = (960.0, 640.0);

    #[test]
    fn the_first_time_the_normal_size_is_three_quarters_centred_and_it_opens_maximised() {
        let p = choose(None, &[SCREEN], MIN, true).unwrap();
        assert_eq!((p.width, p.height), (1440.0, 780.0));
        assert_eq!((p.x, p.y), (240.0, 130.0));
        assert!(p.maximized);
    }

    #[test]
    fn a_smaller_second_screen_doesnt_throw_away_a_kept_size() {
        let big = ((0.0, 0.0), (2560.0, 1400.0));
        let small = ((2560.0, 0.0), (1280.0, 680.0));
        let kept = Place { x: 100.0, y: 100.0, width: 1600.0, height: 1000.0, maximized: true };
        let p = choose(Some(kept), &[big, small], MIN, false).unwrap();
        assert_eq!((p.x, p.width, p.height), (100.0, 1600.0, 1000.0));
    }

    #[test]
    fn the_kept_size_and_place_come_back() {
        let kept = Place {
            x: 100.0,
            y: 80.0,
            width: 1200.0,
            height: 800.0,
            maximized: false,
        };
        assert_eq!(choose(Some(kept), &[SCREEN], MIN, true), Some(kept));
    }

    #[test]
    fn a_place_on_a_screen_no_longer_there_is_centred_again() {
        let kept = Place {
            x: 2500.0,
            y: 80.0,
            width: 1200.0,
            height: 800.0,
            maximized: true,
        };
        let p = choose(Some(kept), &[SCREEN], MIN, false).unwrap();
        assert_eq!((p.x, p.y), (240.0, 130.0));
        assert!(p.maximized, "maximised or not is still kept");
    }

    #[test]
    fn a_kept_normal_size_filling_the_screen_while_maximised_gives_three_quarters() {
        let kept = Place { x: 0.0, y: 0.0, width: 1920.0, height: 1040.0, maximized: true };
        let p = choose(Some(kept), &[SCREEN], MIN, false).unwrap();
        assert_eq!((p.width, p.height), (1440.0, 780.0));
        assert!(p.maximized);
    }

    #[test]
    fn a_kept_size_too_big_for_the_screen_is_made_to_fit() {
        let kept = Place {
            x: 0.0,
            y: 0.0,
            width: 3000.0,
            height: 300.0,
            maximized: false,
        };
        let p = choose(Some(kept), &[SCREEN], MIN, true).unwrap();
        assert_eq!((p.width, p.height), (1920.0, 640.0));
    }
}
