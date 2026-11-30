//! The reader's Define and Translate. iPhone, iPad and Mac show Apple's own
//! dictionary and translation over TBV; Windows and Android answer from the
//! offline dictionary in tbv-core, and translate in Discover instead.

use serde::{Deserialize, Serialize};
use tbv_core::dictionary::Definition;

/// Where the selected words are on screen, in the page's own units (used by Apple's).
#[cfg_attr(not(any(target_os = "ios", target_os = "macos")), allow(dead_code))]
#[derive(Debug, Clone, Copy, Deserialize, Default)]
pub struct Spot {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LookedUp {
    /// The system showed its own dictionary; there's nothing more to show.
    shown: bool,
    definitions: Vec<Definition>,
}

#[tauri::command]
pub async fn look_up_word(text: String, spot: Spot) -> Result<LookedUp, String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Ok(LookedUp { shown: false, definitions: Vec::new() });
    }
    #[cfg(target_os = "ios")]
    {
        let shown = tauri::async_runtime::spawn_blocking(move || tauri_plugin_tbv_ios::look_up(&text, spot.x, spot.y, spot.width, spot.height))
            .await
            .map_err(|e| e.to_string())??;
        return Ok(LookedUp { shown, definitions: Vec::new() });
    }
    #[cfg(target_os = "macos")]
    {
        mac::look_up(&text, spot);
        return Ok(LookedUp { shown: true, definitions: Vec::new() });
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = spot;
        let definitions = tauri::async_runtime::spawn_blocking(move || tbv_core::dictionary::define(&text)).await.map_err(|e| e.to_string())?;
        Ok(LookedUp { shown: false, definitions })
    }
}

/// True when Apple's translation was shown; false where it isn't there
/// (Windows, Android, and older iPhones and Macs), so TBV translates in Discover.
#[tauri::command]
pub async fn translate_text(text: String, spot: Spot) -> Result<bool, String> {
    let text = text.trim().to_string();
    if text.is_empty() {
        return Ok(false);
    }
    #[cfg(target_os = "ios")]
    {
        return tauri::async_runtime::spawn_blocking(move || tauri_plugin_tbv_ios::translate(&text, spot.x, spot.y, spot.width, spot.height))
            .await
            .map_err(|e| e.to_string())?;
    }
    #[cfg(target_os = "macos")]
    {
        return Ok(mac::translate(&text, spot));
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = spot;
        Ok(false)
    }
}

/// The Mac app's own Swift (src-tauri/mac, LookUp.swift).
#[cfg(target_os = "macos")]
mod mac {
    use std::ffi::{c_char, CString};

    use super::Spot;

    extern "C" {
        fn tbv_mac_look_up(text: *const c_char, x: f64, y: f64, width: f64, height: f64);
        fn tbv_mac_translate(text: *const c_char, x: f64, y: f64, width: f64, height: f64) -> bool;
        fn tbv_mac_book_translate_ready() -> bool;
        fn tbv_mac_book_translate(texts: *const c_char, from: *const c_char, into: *const c_char) -> *mut c_char;
        fn free(pointer: *mut std::ffi::c_void);
    }

    pub fn look_up(text: &str, spot: Spot) {
        let Ok(text) = CString::new(text) else { return };
        unsafe { tbv_mac_look_up(text.as_ptr(), spot.x, spot.y, spot.width, spot.height) }
    }

    pub fn translate(text: &str, spot: Spot) -> bool {
        let Ok(text) = CString::new(text) else { return false };
        unsafe { tbv_mac_translate(text.as_ptr(), spot.x, spot.y, spot.width, spot.height) }
    }

    pub fn book_translate_ready() -> bool {
        unsafe { tbv_mac_book_translate_ready() }
    }

    /// Apple Translate on the Mac (BookTranslate.swift), waiting for it.
    pub fn book_translate(texts: &[String], from: &str, into: &str) -> Result<Vec<String>, String> {
        let list = CString::new(serde_json::to_string(texts).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
        let from = CString::new(from).map_err(|e| e.to_string())?;
        let into = CString::new(into).map_err(|e| e.to_string())?;
        let answer = unsafe { tbv_mac_book_translate(list.as_ptr(), from.as_ptr(), into.as_ptr()) };
        if answer.is_null() {
            return Err("Apple Translate didn't answer.".into());
        }
        // SAFETY: a NUL-terminated string from strdup, freed here once read.
        let text = unsafe { std::ffi::CStr::from_ptr(answer) }.to_string_lossy().into_owned();
        unsafe { free(answer.cast()) };
        let value: serde_json::Value = serde_json::from_str(&text).map_err(|e| e.to_string())?;
        if let Some(error) = value.get("error").and_then(|e| e.as_str()) {
            return Err(error.to_string());
        }
        serde_json::from_value(value.get("texts").cloned().unwrap_or_default()).map_err(|e| e.to_string())
    }
}

/// Whether Apple Translate can translate whole books here: iOS 18 and
/// macOS 15 and newer, read from the system's own version number. The
/// older check through Apple's Swift said no on iOS 27.2 for an unknown
/// reason (embre, 30 November), so it only goes to Activity › Translate,
/// once a run, to find out why.
#[tauri::command]
pub async fn apple_translate_ready() -> Result<bool, String> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        let version = os_version();
        let major = version.as_deref().and_then(|v| v.split('.').next()).and_then(|m| m.parse::<u32>().ok());
        let (system, needed) = if cfg!(target_os = "ios") { ("iOS", 18) } else { ("macOS", 15) };
        // Unknown version: offered anyway; a failure then says why.
        let ready = major.is_none_or(|m| m >= needed);
        static CHECKED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        if !CHECKED.swap(true, std::sync::atomic::Ordering::Relaxed) {
            let shown = version.clone().unwrap_or_else(|| "unknown".into());
            #[cfg(target_os = "ios")]
            let check = tauri::async_runtime::spawn_blocking(tauri_plugin_tbv_ios::book_translate_check).await.map_err(|e| e.to_string()).and_then(|c| c);
            #[cfg(target_os = "macos")]
            let check: Result<(bool, String), String> = Ok((mac::book_translate_ready(), String::new()));
            let what = format!("Apple Translate on {system} {shown}: {}", if ready { "offered".to_string() } else { format!("needs {system} {needed}") });
            let problem = match check {
                Ok((true, _)) => None,
                Ok((false, why)) if why.is_empty() => Some("Apple's own check said no.".to_string()),
                Ok((false, why)) => Some(format!("Apple's own check said no: {why}")),
                Err(e) => Some(format!("Apple's own check failed: {e}")),
            };
            crate::activity::translate(what, problem);
        }
        Ok(ready)
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    Ok(false)
}

/// The system's version, such as "27.2" (kern.osproductversion).
#[cfg(any(target_os = "ios", target_os = "macos"))]
fn os_version() -> Option<String> {
    let name = c"kern.osproductversion";
    let mut buffer = [0u8; 64];
    let mut size = buffer.len();
    // SAFETY: the buffer and its size are passed together; sysctl writes at most `size` bytes.
    let done = unsafe { libc::sysctlbyname(name.as_ptr(), buffer.as_mut_ptr().cast(), &mut size, std::ptr::null_mut(), 0) };
    if done != 0 || size == 0 {
        return None;
    }
    let text = std::ffi::CStr::from_bytes_until_nul(&buffer[..size.min(buffer.len())]).ok()?.to_string_lossy().trim().to_string();
    (!text.is_empty()).then_some(text)
}

/// Translates a batch of a book's text blocks with Apple Translate, keeping their order.
#[tauri::command]
pub async fn apple_translate(texts: Vec<String>, from: String, into: String) -> Result<Vec<String>, String> {
    #[cfg(any(target_os = "ios", target_os = "macos"))]
    {
        let pair = format!("{} to {into}", if from.is_empty() { "the book's language" } else { from.as_str() });
        #[cfg(target_os = "ios")]
        let done = tauri::async_runtime::spawn_blocking(move || tauri_plugin_tbv_ios::book_translate(&texts, &from, &into)).await.map_err(|e| e.to_string())?;
        #[cfg(target_os = "macos")]
        let done = tauri::async_runtime::spawn_blocking(move || mac::book_translate(&texts, &from, &into)).await.map_err(|e| e.to_string())?;
        if let Err(e) = &done {
            crate::activity::translate(format!("Translating {pair} with Apple"), Some(e.clone()));
        }
        return done;
    }
    #[cfg(not(any(target_os = "ios", target_os = "macos")))]
    {
        let _ = (texts, from, into);
        Err("Apple Translate isn't on this device.".into())
    }
}
