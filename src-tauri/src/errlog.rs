//! TBV's logs (embre, 2 December; one file per kind since 17 December): what
//! goes wrong and every way TBV closes, in text files in "Logs" in TBV's data
//! folder, one per function so each is easy to read: Crash, Startup (starts,
//! opening again, closing), Sync, Import, Downloads, Nexus, Commune, Heat
//! and Screen errors (from the pages). One line each with the time. Each file is
//! kept under 2 MB: when it's full it becomes "<name> (older).txt" and a fresh
//! one starts.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static DIR: OnceLock<PathBuf> = OnceLock::new();
static WRITING: Mutex<()> = Mutex::new(());
const MOST_BYTES: u64 = 2 * 1024 * 1024;
/// One entry's longest text (a page error with its whole stack fits).
const MOST_CHARS: usize = 20_000;

/// Starts the log in `data_dir`, and records crashes in TBV's own code.
pub fn start(data_dir: &std::path::Path, version: &str) {
    let dir = data_dir.join("Logs");
    let _ = fs::create_dir_all(&dir);
    let _ = DIR.set(dir);
    let before = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let backtrace = std::backtrace::Backtrace::force_capture();
        write(
            "crash",
            &format!("in thread {}: {info}\n{backtrace}", thread.name().unwrap_or("unnamed")),
        );
        before(info);
    }));
    write("start", &format!("TBV {version} started on {}", std::env::consts::OS));
}

/// Which file a kind of entry goes in.
fn file_for(kind: &str) -> &'static str {
    match kind {
        "crash" => "Crash",
        "start" | "open" | "close" | "update" => "Startup",
        "sync" => "Sync",
        "import" => "Import",
        "downloads" => "Downloads",
        "nexus" => "Nexus",
        "commune" => "Commune",
        // The heat note while a book is open (src/lib/heatLog.ts, 23 December).
        "heat" => "Heat",
        _ => "Screen errors",
    }
}

/// The Startup log, always written first, so the Logs folder can be shown.
pub fn path() -> Option<PathBuf> {
    DIR.get().map(|dir| dir.join("Startup.txt"))
}

/// Adds one entry. Never fails: a log that can't be written is skipped.
pub fn write(kind: &str, text: &str) {
    let Some(dir) = DIR.get() else { return };
    let name = file_for(kind);
    let file = dir.join(format!("{name}.txt"));
    let Ok(_writing) = WRITING.lock() else { return };
    if fs::metadata(&file).is_ok_and(|m| m.len() > MOST_BYTES) {
        let _ = fs::rename(&file, dir.join(format!("{name} (older).txt")));
    }
    let text: String = text.chars().take(MOST_CHARS).collect();
    if let Ok(mut out) = OpenOptions::new().create(true).append(true).open(&file) {
        let _ = writeln!(out, "{} [{kind}] {}", tbv_core::time::now_utc(), text.trim_end());
        let _ = out.sync_data();
    }
}

/// From the pages: an error they hit (kind "page error", "screen error"…).
#[tauri::command]
pub fn log_error(kind: String, message: String) {
    let kind: String = kind.chars().filter(|c| c.is_alphanumeric() || *c == ' ').take(40).collect();
    write(if kind.is_empty() { "page" } else { &kind }, &message);
}

/// A file in the Logs folder, so Attunement › About can show the folder.
#[tauri::command]
pub fn log_file() -> Option<String> {
    path().map(|p| p.display().to_string())
}

/// The heat log's text, newest last, for a phone to share (it has no Logs
/// folder to show): the older file first, then the current one, at most
/// the last 200 KB.
#[tauri::command]
pub fn heat_log() -> String {
    const MOST: usize = 200 * 1024;
    let Some(dir) = DIR.get() else { return String::new() };
    let mut text = String::new();
    for name in ["Heat (older).txt", "Heat.txt"] {
        if let Ok(part) = fs::read_to_string(dir.join(name)) {
            text.push_str(&part);
        }
    }
    if text.len() > MOST {
        let mut from = text.len() - MOST;
        while !text.is_char_boundary(from) {
            from += 1;
        }
        // From the start of a line.
        let from = text[from..].find('\n').map_or(from, |n| from + n + 1);
        text = text[from..].to_string();
    }
    text
}
