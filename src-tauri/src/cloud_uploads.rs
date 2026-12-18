//! Whether book files in a synced folder are uploaded, on Windows (sync plan
//! step 2, 16 December). iCloud for Windows and OneDrive (and newer Dropbox)
//! keep each file in their folder as a Cloud Files placeholder with an "in
//! sync" state: Explorer's "Sync pending" is one that isn't in sync yet. A
//! plain file the app hasn't taken in yet is waiting too. When a file can't
//! be looked at, the answer is Unknown, so its copy here is kept.
//!
//! Only the files TBV is waiting on are asked about, each with one open of
//! its attributes (never its contents, so nothing is brought down).

use std::os::windows::fs::MetadataExt;
use std::path::{Path, PathBuf};

use tbv_core::sync::files::UploadState;
use windows::core::HSTRING;
use windows::Win32::Foundation::CloseHandle;
use windows::Win32::Storage::CloudFilters::{
    CfGetPlaceholderInfo, CfGetSyncRootInfoByPath, CF_IN_SYNC_STATE_IN_SYNC, CF_PLACEHOLDER_BASIC_INFO, CF_PLACEHOLDER_INFO_BASIC,
    CF_SYNC_ROOT_INFO_BASIC,
};
use windows::Win32::Storage::FileSystem::{
    CreateFileW, FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN, FILE_ATTRIBUTE_REPARSE_POINT,
    FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE,
    OPEN_EXISTING,
};

/// The answer was cut short for room: the fixed part is still filled in.
const MORE_DATA: u32 = 0x8007_00EA;
/// The path isn't inside any cloud app's sync root.
const NOT_UNDER_SYNC_ROOT: u32 = 0x8007_0185;

/// Windows hides cloud placeholders from apps unless they ask to see them
/// (the "disguise" default): a file iCloud keeps on this computer then looks
/// like a plain file, which is why nothing kept here was ever confirmed
/// (embre, 18 December: Explorer showed a green tick, TBV said waiting).
const PHCM_EXPOSE_PLACEHOLDERS: i8 = 2;
windows_core::link!("ntdll.dll" "system" fn RtlSetThreadPlaceholderCompatibilityMode(mode: i8) -> i8);
/// The file isn't a cloud placeholder at all.
const NOT_A_CLOUD_FILE: u32 = 0x8007_0178;

/// Why a file got the answer it did, for the Sync log.
#[derive(Default)]
struct Reasons {
    plain: usize,
    not_in_sync: usize,
    unreadable: usize,
}

/// One answer for each file, in order.
pub fn upload_states(paths: &[PathBuf]) -> Vec<UploadState> {
    let Some(folder) = paths.first().and_then(|p| p.parent()) else { return Vec::new() };
    match sync_root(folder) {
        Some(true) => {
            // SAFETY: changes only this thread's view, put back below.
            let before = unsafe { RtlSetThreadPlaceholderCompatibilityMode(PHCM_EXPOSE_PLACEHOLDERS) };
            let mut reasons = Reasons::default();
            let out = paths.iter().map(|p| state(p, &mut reasons)).collect();
            if before >= 0 {
                // SAFETY: as above.
                unsafe { RtlSetThreadPlaceholderCompatibilityMode(before) };
            }
            let mut parts = Vec::new();
            if reasons.plain > 0 {
                parts.push(format!("{} not taken in by the cloud app yet", reasons.plain));
            }
            if reasons.not_in_sync > 0 {
                parts.push(format!("{} not in sync", reasons.not_in_sync));
            }
            if reasons.unreadable > 0 {
                parts.push(format!("{} couldn't be read", reasons.unreadable));
            }
            tbv_core::sync::files::note_upload_check(if parts.is_empty() { String::new() } else { format!("Windows said {}", parts.join(", ")) });
            out
        }
        // No cloud app keeps this folder.
        Some(false) => vec![UploadState::NotCloud; paths.len()],
        None => vec![UploadState::Unknown; paths.len()],
    }
}

/// Whether a cloud app keeps the folder; None when Windows wouldn't say.
fn sync_root(folder: &Path) -> Option<bool> {
    let mut buffer = vec![0u8; 4096];
    let path = HSTRING::from(folder.as_os_str());
    let mut length = 0u32;
    // SAFETY: the buffer outlives the call and its size is passed.
    match unsafe { CfGetSyncRootInfoByPath(&path, CF_SYNC_ROOT_INFO_BASIC, buffer.as_mut_ptr().cast(), buffer.len() as u32, Some(&mut length)) } {
        Ok(()) => Some(true),
        Err(e) if e.code().0 as u32 == MORE_DATA => Some(true),
        Err(e) if e.code().0 as u32 == NOT_UNDER_SYNC_ROOT => Some(false),
        Err(_) => None,
    }
}

fn state(path: &Path, reasons: &mut Reasons) -> UploadState {
    let Ok(meta) = std::fs::symlink_metadata(path) else {
        reasons.unreadable += 1;
        return UploadState::Unknown;
    };
    let attributes = meta.file_attributes();
    // Only online (taken off this computer): the cloud has it for certain.
    if attributes & (FILE_ATTRIBUTE_OFFLINE.0 | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS.0 | FILE_ATTRIBUTE_RECALL_ON_OPEN.0) != 0 {
        return UploadState::Uploaded;
    }
    // Asked even without the placeholder mark on its attributes: Windows can
    // still hide it, and the cloud app's own answer is what Explorer shows.
    let wide = HSTRING::from(path.as_os_str());
    // SAFETY: opens only the file's attributes; closed below.
    let Ok(handle) = (unsafe {
        CreateFileW(
            &wide,
            FILE_READ_ATTRIBUTES.0,
            FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
            None,
            OPEN_EXISTING,
            FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS,
            None,
        )
    }) else {
        reasons.unreadable += 1;
        return UploadState::Unknown;
    };
    let mut buffer = vec![0u8; 1024];
    // SAFETY: the buffer outlives the call; the fixed part of the answer fits
    // even when the file's identity doesn't (MORE_DATA).
    let answer = unsafe { CfGetPlaceholderInfo(handle, CF_PLACEHOLDER_INFO_BASIC, buffer.as_mut_ptr().cast(), buffer.len() as u32, None) };
    // SAFETY: the handle came from CreateFileW.
    let _ = unsafe { CloseHandle(handle) };
    if let Err(e) = answer {
        let code = e.code().0 as u32;
        if code == NOT_A_CLOUD_FILE || (attributes & FILE_ATTRIBUTE_REPARSE_POINT.0 == 0 && code != MORE_DATA) {
            // A plain file the cloud app hasn't made its own yet.
            reasons.plain += 1;
            return UploadState::Waiting;
        }
        if code != MORE_DATA {
            reasons.unreadable += 1;
            return UploadState::Unknown;
        }
    }
    // SAFETY: the buffer is bigger than the struct and was filled by the call.
    let info = unsafe { std::ptr::read_unaligned(buffer.as_ptr().cast::<CF_PLACEHOLDER_BASIC_INFO>()) };
    if info.InSyncState == CF_IN_SYNC_STATE_IN_SYNC {
        UploadState::Uploaded
    } else {
        reasons.not_in_sync += 1;
        UploadState::Waiting
    }
}
