//! TBV's error log (embre, 2 December): TBV closed itself with nothing on
//! record, so it now writes down what goes wrong, and every way it closes,
//! in a small text file beside the library ("Logs/TBV log.txt" in TBV's
//! data folder). Errors from the pages (sent with `log_error`), crashes in
//! TBV's own code, and each start and close go in, one line each with the
//! time. The file is kept under 2 MB: when it's full it becomes
//! "TBV log (older).txt" and a fresh one starts.
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::sync::{Mutex, OnceLock};

static FILE: OnceLock<PathBuf> = OnceLock::new();
static WRITING: Mutex<()> = Mutex::new(());
const MOST_BYTES: u64 = 2 * 1024 * 1024;
/// One entry's longest text (a page error with its whole stack fits).
const MOST_CHARS: usize = 20_000;

/// Starts the log in `data_dir`, and records crashes in TBV's own code.
pub fn start(data_dir: &std::path::Path, version: &str) {
    let dir = data_dir.join("Logs");
    let _ = fs::create_dir_all(&dir);
    let _ = FILE.set(dir.join("TBV log.txt"));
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

/// The log file, once started.
pub fn path() -> Option<PathBuf> {
    FILE.get().cloned()
}

/// Adds one entry. Never fails: a log that can't be written is skipped.
pub fn write(kind: &str, text: &str) {
    let Some(file) = FILE.get() else { return };
    let Ok(_writing) = WRITING.lock() else { return };
    if fs::metadata(file).is_ok_and(|m| m.len() > MOST_BYTES) {
        let _ = fs::rename(file, file.with_file_name("TBV log (older).txt"));
    }
    let text: String = text.chars().take(MOST_CHARS).collect();
    if let Ok(mut out) = OpenOptions::new().create(true).append(true).open(file) {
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

/// Where the log is, for Attunement › About.
#[tauri::command]
pub fn log_file() -> Option<String> {
    path().map(|p| p.display().to_string())
}
