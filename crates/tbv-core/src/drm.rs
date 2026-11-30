//! Locked by Adobe (embre, 30 November 2026): EPUBs that came from an .acsm
//! carry Adobe's copy protection inside, and open blank. TBV looks inside
//! each EPUB once for Adobe's lock, notes the ones that have it (synced, so
//! every device knows), and lists them in Compendium. Files are only read,
//! never changed, and a lock is never removed.

use std::fs::File;
use std::io::Read;
use std::path::Path;

use rusqlite::{params, OptionalExtension};
use zip::ZipArchive;

use crate::error::Result;
use crate::library::Library;
use crate::model::BookPreview;
use crate::time::now_utc;

/// The reader's message for a locked book; the page shows "Locked by Adobe" as its heading.
pub const ADOBE_LOCKED: &str = "Locked by Adobe: this copy is protected by Adobe's DRM, so TBV can't open it. \
Read it in Adobe Digital Editions, or in the app of the store you bought it from.";

/// How many books one look checks before letting the library go for a moment.
const AT_ONCE: usize = 25;

/// Whether an EPUB carries Adobe's lock (ADEPT). A font scrambled to keep it
/// in the book doesn't count: that's not copy protection.
pub fn adobe_locked(path: &Path) -> bool {
    let Ok(file) = File::open(path) else { return false };
    let Ok(mut zip) = ZipArchive::new(file) else { return false };
    let mut text = |name: &str| -> Option<String> {
        let mut entry = zip.by_name(name).ok()?;
        let mut bytes = Vec::new();
        entry.by_ref().take(1 << 20).read_to_end(&mut bytes).ok()?;
        Some(String::from_utf8_lossy(&bytes).into_owned())
    };
    let adept = |s: &str| s.contains("ns.adobe.com/adept");
    text("META-INF/rights.xml").is_some_and(|s| adept(&s)) || text("META-INF/encryption.xml").is_some_and(|s| adept(&s))
}

/// Whether a file is an EPUB (or Kobo's kind of one) by its name.
pub fn is_epub(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    lower.ends_with(".epub") || lower.ends_with(".kepub")
}

impl Library {
    /// Whether this book is known to be locked by Adobe.
    pub fn adobe_locked_book(&self, book_id: &str) -> Result<bool> {
        Ok(self.conn.query_row("SELECT 1 FROM locked_books WHERE book_id = ?1", params![book_id], |_| Ok(())).optional()?.is_some())
    }

    fn note_adobe_check(&self, book_id: &str, locked: bool) -> Result<()> {
        let at = now_utc();
        self.conn.execute("INSERT OR REPLACE INTO lock_checked (book_id, checked_at) VALUES (?1, ?2)", params![book_id, at])?;
        if locked {
            self.conn.execute(
                "INSERT INTO locked_books (book_id, kind, added_at, updated_at) VALUES (?1, 'adobe', ?2, ?2)
                 ON CONFLICT(book_id) DO NOTHING",
                params![book_id, at],
            )?;
        } else {
            self.conn.execute("DELETE FROM locked_books WHERE book_id = ?1", params![book_id])?;
        }
        Ok(())
    }

    /// EPUBs here not looked inside yet, a few at a time, as (book, file).
    pub fn lock_unchecked(&self) -> Result<Vec<(String, String)>> {
        let mut statement = self.conn.prepare(
            "SELECT lf.book_id, lf.path FROM local_files lf
             WHERE lf.path <> '' AND NOT EXISTS (SELECT 1 FROM lock_checked c WHERE c.book_id = lf.book_id)
               AND (lower(lf.path) LIKE '%.epub' OR lower(lf.path) LIKE '%.kepub')
             LIMIT ?1",
        )?;
        let rows = statement.query_map(params![AT_ONCE as i64], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Notes what a look found, for books checked away from the library.
    pub fn note_adobe_checks(&self, found: &[(String, bool)]) -> Result<()> {
        for (book_id, locked) in found {
            self.note_adobe_check(book_id, *locked)?;
        }
        Ok(())
    }

    /// The books locked by Adobe that are still in the library, A to Z.
    pub fn adobe_locked_books(&self) -> Result<Vec<BookPreview>> {
        let ids: Vec<String> = {
            let mut statement = self.conn.prepare("SELECT book_id FROM locked_books WHERE kind = 'adobe'")?;
            let rows = statement.query_map([], |r| r.get(0))?;
            rows.collect::<rusqlite::Result<_>>()?
        };
        let mut books = Vec::new();
        for id in ids {
            if let Some(book) = self.book(&id)? {
                books.push(book);
            }
        }
        books.sort_by_key(|b| b.title.to_lowercase());
        Ok(books)
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;

    use super::*;
    use crate::library::tests::open_temp_library;

    fn epub(dir: &Path, name: &str, extra: &[(&str, &str)]) -> std::path::PathBuf {
        let path = dir.join(name);
        let mut zip = zip::ZipWriter::new(File::create(&path).unwrap());
        let options = zip::write::SimpleFileOptions::default();
        zip.start_file("mimetype", options).unwrap();
        zip.write_all(b"application/epub+zip").unwrap();
        for (entry, body) in extra {
            zip.start_file(*entry, options).unwrap();
            zip.write_all(body.as_bytes()).unwrap();
        }
        zip.finish().unwrap();
        path
    }

    #[test]
    fn finds_adobes_lock_but_not_scrambled_fonts() {
        let dir = tempfile::tempdir().unwrap();
        let rights = r#"<adept:rights xmlns:adept="http://ns.adobe.com/adept"><adept:licenseToken/></adept:rights>"#;
        assert!(adobe_locked(&epub(dir.path(), "a.epub", &[("META-INF/rights.xml", rights)])));
        let fonts = r#"<encryption xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><EncryptedData><EncryptionMethod Algorithm="http://www.idpf.org/2008/embedding"/></EncryptedData></encryption>"#;
        assert!(!adobe_locked(&epub(dir.path(), "b.epub", &[("META-INF/encryption.xml", fonts)])));
        assert!(!adobe_locked(&epub(dir.path(), "c.epub", &[])));
        assert!(!adobe_locked(&dir.path().join("missing.epub")));
    }

    #[test]
    fn notes_and_forgets_a_lock() {
        let (_dir, library) = open_temp_library();
        library.note_adobe_checks(&[("x".into(), true), ("y".into(), false)]).unwrap();
        assert!(library.adobe_locked_book("x").unwrap());
        assert!(!library.adobe_locked_book("y").unwrap());
        // Not in the library, so not listed.
        assert!(library.adobe_locked_books().unwrap().is_empty());
        library.note_adobe_checks(&[("x".into(), false)]).unwrap();
        assert!(!library.adobe_locked_book("x").unwrap());
    }
}
