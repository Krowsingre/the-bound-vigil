//! Nothing is removed on a size match alone (embre, 17 December). Before
//! TBV lets go of a book's own copy (Remove download, Offload), a sync place
//! must be known to hold the very same bytes:
//!
//! - Dropbox, OneDrive and Google Drive: their own fingerprint of the file
//!   (content hash, QuickXorHash, SHA-256 or MD5), compared with the same
//!   fingerprint of this device's copy. No download.
//! - A synced folder (iCloud Drive, MEGA, a folder of your own): the folder
//!   copy's SHA-256, which is the book's id; one the cloud app keeps online
//!   only is in the cloud already. Either way the place must also be known to
//!   hold it (its cloud app said it's uploaded, here or on another device).
//! - Supabase and WebDAV, which keep no fingerprint: the file is fetched back
//!   and its SHA-256 checked.
//!
//! A fingerprint that doesn't match is checked once more by fetching the file
//! back, so a fingerprint worked out differently never removes anything and
//! never calls a good copy bad. A book checked this way is noted in
//! `verified_copies`, which counts only while the place still holds it.

use std::fs::{self, File};
use std::io::Read;
use std::path::Path;
use std::sync::Mutex;

use base64::Engine;
use md5::Md5;
use rusqlite::{params, OptionalExtension};
use sha2::{Digest, Sha256};

use super::{Lane, Remote};
use crate::error::{Error, Result};
use crate::ids::{book_id_hex, cloud_name};
use crate::library::Library;
use crate::time::now_utc;

/// A place's own fingerprint of a file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Fingerprint {
    /// SHA-256, hex: the book's id when it's the book.
    Sha256(String),
    /// Dropbox's content hash, hex.
    DropboxHash(String),
    /// OneDrive's QuickXorHash, base64.
    QuickXor(String),
    /// MD5, hex (Google Drive).
    Md5(String),
    /// Kept online only by a synced folder's cloud app: in the cloud, its
    /// bytes not here to check.
    CloudOnly,
    /// Not there.
    Missing,
}

/// What a check found.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Verdict {
    /// The place holds the very same bytes; how it was found out.
    Same(&'static str),
    /// The place's copy isn't this book.
    Differs,
    /// The place doesn't have it.
    Missing,
}

/// Dropbox's content hash: SHA-256 of each 4 MiB block, then SHA-256 of those.
pub fn dropbox_hash(file: &Path) -> Result<String> {
    const BLOCK: usize = 4 * 1024 * 1024;
    let mut input = File::open(file)?;
    let mut overall = Sha256::new();
    let mut block = vec![0u8; BLOCK];
    loop {
        let mut filled = 0;
        while filled < BLOCK {
            let read = input.read(&mut block[filled..])?;
            if read == 0 {
                break;
            }
            filled += read;
        }
        if filled == 0 {
            break;
        }
        overall.update(Sha256::digest(&block[..filled]));
        if filled < BLOCK {
            break;
        }
    }
    Ok(hex::encode(overall.finalize()))
}

/// OneDrive's QuickXorHash, as Microsoft describes it.
#[derive(Default)]
pub struct QuickXor {
    data: [u64; 3],
    shift_so_far: usize,
    length: u64,
}

impl QuickXor {
    const WIDTH: usize = 160;
    const SHIFT: usize = 11;

    pub fn update(&mut self, bytes: &[u8]) {
        let size = bytes.len();
        let mut index = self.shift_so_far / 64;
        let mut offset = self.shift_so_far % 64;
        let iterations = size.min(Self::WIDTH);
        for i in 0..iterations {
            let last = index == self.data.len() - 1;
            let cell_bits = if last { Self::WIDTH % 64 } else { 64 };
            if offset + 8 <= cell_bits {
                let mut j = i;
                while j < size {
                    self.data[index] ^= (bytes[j] as u64) << offset;
                    j += Self::WIDTH;
                }
            } else {
                let next = if last { 0 } else { index + 1 };
                let low = cell_bits - offset;
                let mut xored = 0u8;
                let mut j = i;
                while j < size {
                    xored ^= bytes[j];
                    j += Self::WIDTH;
                }
                self.data[index] ^= (xored as u64) << offset;
                self.data[next] ^= (xored as u64) >> low;
            }
            offset += Self::SHIFT;
            while offset >= cell_bits {
                index = if last { 0 } else { index + 1 };
                offset -= cell_bits;
            }
        }
        self.shift_so_far = (self.shift_so_far + Self::SHIFT * (size % Self::WIDTH)) % Self::WIDTH;
        self.length += size as u64;
    }

    pub fn finish(&self) -> String {
        let mut out = [0u8; 20];
        out[..8].copy_from_slice(&self.data[0].to_le_bytes());
        out[8..16].copy_from_slice(&self.data[1].to_le_bytes());
        out[16..20].copy_from_slice(&self.data[2].to_le_bytes()[..4]);
        for (i, b) in self.length.to_le_bytes().iter().enumerate() {
            out[Self::WIDTH / 8 - 8 + i] ^= b;
        }
        base64::engine::general_purpose::STANDARD.encode(out)
    }
}

fn read_through(file: &Path, mut each: impl FnMut(&[u8])) -> Result<()> {
    let mut input = File::open(file)?;
    let mut buffer = vec![0u8; 1024 * 1024];
    loop {
        let read = input.read(&mut buffer)?;
        if read == 0 {
            return Ok(());
        }
        each(&buffer[..read]);
    }
}

pub fn quick_xor_hash(file: &Path) -> Result<String> {
    let mut hash = QuickXor::default();
    read_through(file, |bytes| hash.update(bytes))?;
    Ok(hash.finish())
}

pub fn md5_hash(file: &Path) -> Result<String> {
    let mut hash = Md5::new();
    read_through(file, |bytes| hash.update(bytes))?;
    Ok(hex::encode(hash.finalize()))
}

/// Whether the place at `remote` holds the very same bytes as book
/// `book_id` at `path`. `local` is this device's own copy, for working out
/// a service's fingerprint of it; `temp` a file to fetch into when needed.
pub fn check_copy(remote: &mut dyn Remote, path: &str, book_id: &str, local: Option<&Path>, temp: &Path) -> Result<Verdict> {
    let hex = book_id_hex(book_id);
    let theirs = remote.fingerprint(path)?;
    let mine = |how: fn(&Path) -> Result<String>| local.map(how).transpose();
    let matched = match &theirs {
        Some(Fingerprint::Missing) => return Ok(Verdict::Missing),
        Some(Fingerprint::CloudOnly) => return Ok(Verdict::Same("cloud-only")),
        Some(Fingerprint::Sha256(h)) => return Ok(if h.eq_ignore_ascii_case(hex) { Verdict::Same("sha256") } else { Verdict::Differs }),
        Some(Fingerprint::DropboxHash(h)) => mine(dropbox_hash)?.is_some_and(|m| m.eq_ignore_ascii_case(h)),
        Some(Fingerprint::QuickXor(h)) => mine(quick_xor_hash)?.is_some_and(|m| m == *h),
        Some(Fingerprint::Md5(h)) => mine(md5_hash)?.is_some_and(|m| m.eq_ignore_ascii_case(h)),
        None => false,
    };
    if matched {
        return Ok(Verdict::Same("service"));
    }
    // No fingerprint, or one that didn't match: fetched back and checked.
    let _ = fs::remove_file(temp);
    let fetched = remote.download(path, temp);
    let verdict = match fetched {
        Ok(false) => Ok(Verdict::Missing),
        Ok(true) => crate::ids::book_id_for_file(temp).map(|id| if book_id_hex(&id) == hex { Verdict::Same("fetched") } else { Verdict::Differs }),
        Err(e) => Err(e),
    };
    let _ = fs::remove_file(temp);
    verdict
}

/// Right after a book file is sent: where the place keeps a fingerprint,
/// it's compared with the file sent, so the copy counts as checked without
/// asking again later (embre, 17 December). Places without one are checked
/// before anything is removed. Never fails the sync.
pub(crate) fn after_upload(lock: super::Lock, remote: &mut dyn Remote, lane: Lane, path: &str, sent: &Path) {
    let _ = (|| -> Result<()> {
        if !path.starts_with("books/") {
            return Ok(());
        }
        let Some(theirs) = remote.fingerprint(path)? else { return Ok(()) };
        let (id, place) = {
            let l = lock()?;
            let Some((id, _)) = l.book_for_cloud_path(path)? else { return Ok(()) };
            let Some((_, place, _)) = l.check_places()?.into_iter().find(|(at, ..)| *at == lane) else { return Ok(()) };
            (id, place)
        };
        let verdict = match theirs {
            Fingerprint::Sha256(h) if h.eq_ignore_ascii_case(book_id_hex(&id)) => Verdict::Same("sha256"),
            Fingerprint::Sha256(_) => Verdict::Differs,
            Fingerprint::DropboxHash(h) if dropbox_hash(sent)?.eq_ignore_ascii_case(&h) => Verdict::Same("service"),
            Fingerprint::QuickXor(h) if quick_xor_hash(sent)? == h => Verdict::Same("service"),
            Fingerprint::Md5(h) if md5_hash(sent)?.eq_ignore_ascii_case(&h) => Verdict::Same("service"),
            // Worked out differently, online only, or not there yet: checked
            // again before anything is removed.
            _ => return Ok(()),
        };
        let l = lock()?;
        match verdict {
            Verdict::Same(how) => l.note_verified(&place, &id, how),
            _ => l.note_not_the_book(&place, &id, path, lane),
        }
    })();
}

/// What checking found, for the person and the Sync log.
#[derive(Debug, Default, Clone, PartialEq, Eq)]
pub struct VerifyReport {
    pub checked: u32,
    pub same: u32,
    pub differs: u32,
    pub missing: u32,
    /// Places that couldn't be reached or asked, with why.
    pub problems: Vec<String>,
}

impl VerifyReport {
    /// One line for the Sync log, when anything was checked.
    pub fn note(&self) -> Option<String> {
        if self.checked == 0 && self.problems.is_empty() {
            return None;
        }
        let mut line = format!("checked {} cloud copies before removing downloads: {} the same", self.checked, self.same);
        if self.differs > 0 {
            line.push_str(&format!(", {} not the book (sent again at the next sync)", self.differs));
        }
        if self.missing > 0 {
            line.push_str(&format!(", {} not there", self.missing));
        }
        for problem in &self.problems {
            line.push_str(&format!("; {problem}"));
        }
        Some(line)
    }
}

/// A book's file name in a place.
fn book_path(book_id: &str, format: &str) -> String {
    format!("books/{}.{}", cloud_name(book_id), format.to_ascii_lowercase())
}

impl Library {
    /// The places checked copies are noted against: each lane's place as the
    /// Location list names it, or the lane itself when it has no named place.
    pub(crate) fn check_places(&self) -> Result<Vec<(Lane, String, String)>> {
        let named = self.places()?;
        let mut out = Vec::new();
        for lane in [Lane::Main, Lane::Also] {
            if let Some(place) = named.iter().find(|(l, ..)| *l == lane) {
                out.push(place.clone());
            } else if lane == Lane::Main || self.sync_also()?.is_some() {
                out.push((lane, format!("lane:{}", super::inventory::lane_key(lane)), "The sync place".into()));
            }
        }
        Ok(out)
    }

    /// The book a file in a place's books folder is, with this device's own copy of it.
    pub(crate) fn book_for_cloud_path(&self, path: &str) -> Result<Option<(String, Option<String>)>> {
        let key = super::cloud_file_key(path);
        let Some((hex, format)) = key.rsplit_once('.') else { return Ok(None) };
        let id: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM books WHERE substr(id, 8, 16) = ?1 AND lower(format) = ?2 ORDER BY deleted_at IS NOT NULL LIMIT 1",
                params![hex, format],
                |r| r.get(0),
            )
            .optional()?;
        match id {
            Some(id) => {
                let local = self.own_copy(&id)?;
                Ok(Some((id, local)))
            }
            None => Ok(None),
        }
    }

    /// Whether `lane`'s place (named `place` on the Location list) holds the book.
    fn held_in(&self, book_id: &str, lane: Lane, place: &str) -> Result<bool> {
        let sql = format!(
            "SELECT EXISTS (SELECT 1 FROM book_holders WHERE device_id = ?2 AND book_id = ?1 AND held = 1)
                 OR EXISTS (SELECT 1 FROM books b JOIN {} sf ON sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format
                   WHERE b.id = ?1 AND sf.confirmed_at IS NOT NULL)",
            lane.files_table()
        );
        Ok(self.conn.query_row(&sql, params![book_id, place], |r| r.get(0))?)
    }

    /// Whether a place this device syncs with holds the book, checked byte for
    /// byte (`verify_before_removing`), and still holds it.
    pub fn copy_verified(&self, book_id: &str) -> Result<bool> {
        for (lane, place, _) in self.check_places()? {
            let checked: bool = self.conn.query_row(
                "SELECT EXISTS (SELECT 1 FROM verified_copies WHERE place = ?1 AND book_id = ?2)",
                params![place, book_id],
                |r| r.get(0),
            )?;
            if checked && self.held_in(book_id, lane, &place)? {
                return Ok(true);
            }
        }
        Ok(false)
    }

    pub(crate) fn note_verified(&self, place: &str, book_id: &str, how: &str) -> Result<()> {
        self.conn.execute(
            "INSERT INTO verified_copies (place, book_id, how, verified_at) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (place, book_id) DO UPDATE SET how = excluded.how, verified_at = excluded.verified_at",
            params![place, book_id, how, now_utc()],
        )?;
        Ok(())
    }

    /// The place's copy isn't the book: it no longer counts as held there,
    /// and is sent again.
    fn note_not_the_book(&self, place: &str, book_id: &str, path: &str, lane: Lane) -> Result<()> {
        self.conn.execute("DELETE FROM verified_copies WHERE place = ?1 AND book_id = ?2", params![place, book_id])?;
        self.conn.execute(
            "UPDATE book_holders SET held = 0, updated_at = ?3 WHERE device_id = ?1 AND book_id = ?2 AND held = 1",
            params![place, book_id, now_utc()],
        )?;
        self.lane_file_differs(path, lane)
    }
}

/// Before removing these books' own copies: checks that a sync place holds
/// the very same bytes of each, noting those that do (the library is unlocked
/// while places are asked). `open` connects to a lane's place. Books already
/// checked, or that no place is known to hold, aren't asked about.
pub fn verify_before_removing(
    library: &Mutex<Library>,
    book_ids: &[String],
    open: &mut dyn FnMut(Lane) -> Result<Option<Box<dyn Remote>>>,
    temp: &Path,
) -> Result<VerifyReport> {
    let lock = || library.lock().map_err(|_| Error::Unsuitable("TBV is busy. Try again.".into()));
    let mut report = VerifyReport::default();
    let places = lock()?.check_places()?;
    for (lane, place, name) in places {
        // Each book to ask about, with its file here.
        let wanted: Vec<(String, String, Option<std::path::PathBuf>)> = {
            let l = lock()?;
            let mut wanted = Vec::new();
            for id in book_ids {
                if l.copy_verified(id)? || !l.held_in(id, lane, &place)? {
                    continue;
                }
                let Some(book) = l.book(id)? else { continue };
                wanted.push((id.clone(), book_path(id, &book.format), l.own_copy(id)?.map(std::path::PathBuf::from)));
            }
            wanted
        };
        if wanted.is_empty() {
            continue;
        }
        let mut remote = match open(lane) {
            Ok(Some(remote)) => remote,
            Ok(None) => continue,
            Err(e) => {
                report.problems.push(format!("{name} couldn't be reached: {e}"));
                continue;
            }
        };
        let _ = fs::create_dir_all(temp.parent().unwrap_or(temp));
        for (id, path, local) in wanted {
            if crate::stop::stopped() {
                return Err(crate::stop::error());
            }
            report.checked += 1;
            match check_copy(remote.as_mut(), &path, &id, local.as_deref(), temp) {
                Ok(Verdict::Same(how)) => {
                    report.same += 1;
                    lock()?.note_verified(&place, &id, how)?;
                }
                Ok(Verdict::Differs) => {
                    report.differs += 1;
                    lock()?.note_not_the_book(&place, &id, &path, lane)?;
                }
                Ok(Verdict::Missing) => report.missing += 1,
                Err(e) => {
                    report.problems.push(format!("{name} couldn't be asked about {path}: {e}"));
                    break;
                }
            }
        }
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fingerprints_are_worked_out_as_the_services_do() {
        let dir = tempfile::tempdir().unwrap();
        let empty = dir.path().join("empty");
        fs::write(&empty, b"").unwrap();
        // Known answers for an empty file.
        assert_eq!(quick_xor_hash(&empty).unwrap(), "AAAAAAAAAAAAAAAAAAAAAAAAAAA=");
        assert_eq!(md5_hash(&empty).unwrap(), "d41d8cd98f00b204e9800998ecf8427e");
        assert_eq!(dropbox_hash(&empty).unwrap(), hex::encode(Sha256::digest(b"")));
        // Dropbox: one block's hash, hashed again.
        let small = dir.path().join("small");
        fs::write(&small, b"The Bound Vigil").unwrap();
        assert_eq!(dropbox_hash(&small).unwrap(), hex::encode(Sha256::digest(Sha256::digest(b"The Bound Vigil"))));
        // QuickXor: the length goes in at the end, and pieces give the same as one go.
        let mut whole = QuickXor::default();
        let bytes: Vec<u8> = (0..1000u32).map(|i| (i * 7 + 3) as u8).collect();
        whole.update(&bytes);
        let mut pieces = QuickXor::default();
        for chunk in bytes.chunks(37) {
            pieces.update(chunk);
        }
        assert_eq!(whole.finish(), pieces.finish());
        let mut one = QuickXor::default();
        one.update(b"a");
        let raw = base64::engine::general_purpose::STANDARD.decode(one.finish()).unwrap();
        assert_eq!(raw[0], b'a');
        assert_eq!(raw[12], 1, "the length, in the last 8 bytes");
    }
}
