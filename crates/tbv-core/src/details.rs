//! A book's details as the Book details page shows them, in their three
//! layers: your own edits, details fetched online (or read from the file
//! beyond the basics), and the book's own metadata. The book file is never
//! changed. Editing many books at once is the same edit applied to each.

use std::collections::BTreeMap;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::library::Library;
use crate::model::{BookId, BookPreview};
use crate::time::now_utc;

/// Where a fetched cover may come from: the services the details search
/// uses, and the archive Open Library keeps its pictures in.
fn cover_host_allowed(host: &str) -> bool {
    matches!(
        host,
        "books.google.com" | "books.googleusercontent.com" | "covers.openlibrary.org" | "m.media-amazon.com" | "assets.hardcover.app"
            // Album covers from MusicBrainz, kept by the Cover Art Archive.
            | "coverartarchive.org"
    )
        || host.ends_with(".archive.org")
        || host == "archive.org"
        // Apple Books' pictures (is1-ssl.mzstatic.com and its siblings).
        || host.ends_with(".mzstatic.com")
}

fn checked_cover_url(url: url::Url) -> Result<url::Url> {
    let Some(host) = url.host_str() else {
        return Err(Error::Unsuitable("the cover URL has no host".into()));
    };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return Err(Error::Unsuitable("covers require a standard HTTPS URL with no credentials".into()));
    }
    if !cover_host_allowed(host) {
        return Err(Error::Unsuitable(format!("covers aren't fetched from {host}")));
    }
    Ok(url)
}

/// Downloads a cover picture found online, without holding the library.
/// Check the real URL and every redirect against the same cover allowlist.
pub fn download_cover(url: &str) -> Result<Vec<u8>> {
    download_checked(url, &checked_cover_url)
}

/// A host that is a plain address (an IP or this machine), never a website's name.
fn is_address(host: &str) -> bool {
    let bare = host.trim_start_matches('[').trim_end_matches(']');
    bare.parse::<std::net::IpAddr>().is_ok() || bare == "localhost" || bare.ends_with(".localhost") || bare.ends_with(".local") || !bare.contains('.')
}

/// Whether an address the host names is one of this machine's or this home
/// network's (or otherwise not out on the internet).
fn private_ip(ip: std::net::IpAddr) -> bool {
    match ip {
        std::net::IpAddr::V4(v4) => v4.is_private() || v4.is_loopback() || v4.is_link_local() || v4.is_unspecified() || v4.is_broadcast()
            // Carrier-grade NAT (100.64.0.0/10).
            || (v4.octets()[0] == 100 && (v4.octets()[1] & 0xC0) == 64),
        std::net::IpAddr::V6(v6) => {
            let first = v6.segments()[0];
            v6.is_loopback() || v6.is_unspecified() || (first & 0xFE00) == 0xFC00 || (first & 0xFFC0) == 0xFE80
                || v6.to_ipv4_mapped().is_some_and(|v4| private_ip(std::net::IpAddr::V4(v4)))
        }
    }
}

/// A cover from a web page (Nexus's Extract metadata, or Set as book cover):
/// any website the page or the person names, since shops often keep pictures
/// on an address of their own (embre, 26 December), but standard https only and
/// never a plain address, this machine or the home network.
fn checked_page_cover_url(url: url::Url) -> Result<url::Url> {
    let Some(host) = url.host_str() else {
        return Err(Error::Unsuitable("the cover URL has no host".into()));
    };
    if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() || url.port().is_some() {
        return Err(Error::Unsuitable("covers require a standard HTTPS URL with no credentials".into()));
    }
    if is_address(host) {
        return Err(Error::Unsuitable("covers aren't fetched from plain addresses or this network".into()));
    }
    Ok(url)
}

/// And the name must lead out to the internet, not back into the home network.
fn resolves_outside(url: &url::Url) -> Result<()> {
    use std::net::ToSocketAddrs;
    let host = url.host_str().unwrap_or_default();
    let found: Vec<_> = (host, 443).to_socket_addrs().map_err(|e| Error::Offline(format!("{host} couldn't be found: {e}")))?.collect();
    if found.is_empty() || found.iter().any(|a| private_ip(a.ip())) {
        return Err(Error::Unsuitable(format!("{host} leads into this network, so its pictures aren't fetched")));
    }
    Ok(())
}

/// Downloads a picture a web page shows, for Extract metadata and Set as book
/// cover, telling the site which page it's for (as the page itself would).
pub fn download_page_cover(url: &str, page: &str) -> Result<Vec<u8>> {
    let page = url::Url::parse(page).map_err(|_| Error::Unsuitable("the page's address isn't valid".into()))?;
    if !matches!(page.scheme(), "https" | "http") {
        return Err(Error::Unsuitable("the page's address isn't a website".into()));
    }
    let picture = download_with(url, Some(page.as_str()), &|at| {
        let at = checked_page_cover_url(at)?;
        resolves_outside(&at)?;
        Ok(at)
    })?;
    if !is_picture(&picture) {
        return Err(Error::Unsuitable("that isn't a picture TBV can use as a cover".into()));
    }
    Ok(picture)
}

/// JPEG, PNG, GIF or WebP, by their first bytes.
fn is_picture(bytes: &[u8]) -> bool {
    bytes.starts_with(&[0xFF, 0xD8, 0xFF])
        || bytes.starts_with(b"\x89PNG")
        || bytes.starts_with(b"GIF8")
        || (bytes.len() > 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP")
}

fn download_checked(url: &str, check: &dyn Fn(url::Url) -> Result<url::Url>) -> Result<Vec<u8>> {
    download_with(url, None, check)
}

fn download_with(url: &str, referer: Option<&str>, check: &dyn Fn(url::Url) -> Result<url::Url>) -> Result<Vec<u8>> {
    use std::time::{Duration, Instant};
    let unsafe_url = || Error::Unsuitable("the cover URL isn't valid".into());
    let failed = |e| Error::Offline(format!("the cover couldn't be downloaded: {e}"));
    let mut at = check(url::Url::parse(url).map_err(|_| unsafe_url())?)?;
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .max_redirects(0)
        .user_agent(concat!("The Bound Vigil/", env!("CARGO_PKG_VERSION"), " (desktop eBook reader)"))
        .build()
        .into();
    let deadline = Instant::now() + Duration::from_secs(30);
    for _ in 0..5 {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return Err(Error::Offline("the cover download timed out".into()));
        }
        let mut request = agent.get(at.as_str());
        if let Some(page) = referer {
            request = request.header("Referer", page);
        }
        let mut response = request.config().timeout_global(Some(remaining)).build().call()
            .map_err(|e| failed(e.to_string()))?;
        if response.status().is_redirection() {
            let next = response.headers().get("location").and_then(|value| value.to_str().ok())
                .and_then(|target| at.join(target).ok()).ok_or_else(unsafe_url)?;
            at = check(next)?;
            continue;
        }
        return response.body_mut().with_config().limit(8 * 1024 * 1024).read_to_vec()
            .map_err(|e| failed(e.to_string()));
    }
    Err(Error::Offline("the cover link redirected too many times".into()))
}

#[cfg(test)]
#[test]
fn page_covers_come_from_websites_never_this_network() {
    for (value, allowed) in [
        ("https://www.inkwell-ember.example/covers/a.jpg", true),
        ("https://cdn.elsewhere.example/a.jpg", true),
        ("http://www.inkwell-ember.example/a.jpg", false),
        ("https://192.168.1.4/a.jpg", false),
        ("https://[::1]/a.jpg", false),
        ("https://localhost/a.jpg", false),
        ("https://nas.local/a.jpg", false),
        ("https://printer/a.jpg", false),
        ("https://www.inkwell-ember.example:8443/a.jpg", false),
        ("https://user:pw@www.inkwell-ember.example/a.jpg", false),
    ] {
        assert_eq!(checked_page_cover_url(url::Url::parse(value).unwrap()).is_ok(), allowed, "{value}");
    }
    for (ip, private) in [("10.0.0.2", true), ("172.16.4.1", true), ("100.64.1.1", true), ("169.254.1.1", true), ("8.8.8.8", false), ("fd00::1", true), ("fe80::1", true), ("::ffff:192.168.0.1", true), ("2606:4700::1111", false)] {
        assert_eq!(private_ip(ip.parse().unwrap()), private, "{ip}");
    }
    assert!(is_picture(&[0xFF, 0xD8, 0xFF, 0xE0]));
    assert!(!is_picture(b"<html>"));
}

#[cfg(test)]
#[test]
fn only_trusted_https_cover_urls_can_be_fetched() {
    for (value, allowed) in [
        ("https://m.media-amazon.com/images/book.jpg", true),
        ("https://is1-ssl.mzstatic.com/book.jpg", true),
        ("http://m.media-amazon.com/images/book.jpg", false),
        ("https://unrelated.example/book.jpg", false),
        ("https://m.media-amazon.com:444/images/book.jpg", false),
    ] {
        assert_eq!(checked_cover_url(url::Url::parse(value).unwrap()).is_ok(), allowed, "{value}");
    }
}

/// Every detail that can be edited or fetched, in the order the page shows them.
pub const FIELDS: &[&str] = &[
    "title", "subtitle", "authors", "series", "series_index", "synopsis", "genres", "publisher", "published", "language", "isbn",
    "asin", "narrators", "series_list",
    // Music and other audio (embre, 19 November): a song's album is its
    // series and its track the number; these are the rest.
    "album_artist", "disc", "composer", "episode",
];

/// Fields held as a JSON list of names.
const LISTS: &[&str] = &["authors", "genres", "narrators"];
const MAX_LIST: usize = 20;
const MAX_TEXT: usize = 500;
const MAX_SYNOPSIS: usize = 20_000;

/// One detail in its layers. Lists (authors, genres) are JSON arrays.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailField {
    pub field: String,
    /// From the book file.
    pub own: Option<String>,
    /// Fetched online, or read from the file beyond the basics.
    pub fetched: Option<String>,
    /// Where `fetched` came from: "google", "openlibrary" or "file".
    pub fetched_from: Option<String>,
    /// Your own edit.
    pub edited: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct NamedRef {
    pub id: String,
    pub name: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookDetails {
    pub book: BookPreview,
    pub fields: Vec<DetailField>,
    pub file_size: u64,
    /// The file on this device, if it's here.
    pub file_path: Option<String>,
    /// The collections and reading lists it's in.
    pub collections: Vec<NamedRef>,
    /// Highlights, notes and bookmarks in it.
    pub annotations: u32,
    /// What marked it Finished, when it's Finished and TBV knows.
    pub finished_by: Option<crate::marks::StatusMark>,
}

/// Sets a detail to `value`, or with `None` takes your edit away so the
/// fetched or own value shows again.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DetailChange {
    pub field: String,
    pub value: Option<String>,
}

/// A layer of details by field: the value, and where it came from.
type Layer = BTreeMap<String, (Option<String>, Option<String>)>;

fn label(field: &str) -> &str {
    match field {
        "series_index" => "number in series",
        "series_list" => "series",
        "isbn" => "ISBN",
        "asin" => "ASIN",
        other => other,
    }
}

/// A value as it's kept, or an error saying what's wrong with it.
/// `Ok(None)` is an empty value, kept as an empty edit so it hides the others.
pub(crate) fn clean_value(field: &str, value: &str) -> Result<String> {
    if !FIELDS.contains(&field) {
        return Err(Error::Unsuitable(format!("TBV doesn't keep a detail called {field}")));
    }
    let collapse = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ");
    if field == "series_list" {
        return crate::series::clean_series_list(value);
    }
    if LISTS.contains(&field) {
        let items: Vec<String> = serde_json::from_str(value)
            .map_err(|_| Error::Unsuitable(format!("the {} should be a list of names", label(field))))?;
        let mut kept: Vec<String> = Vec::new();
        for item in items.iter().map(|i| collapse(i)).filter(|i| !i.is_empty()) {
            let item: String = item.chars().take(MAX_TEXT).collect();
            if kept.len() < MAX_LIST && !kept.iter().any(|k| k.eq_ignore_ascii_case(&item)) {
                kept.push(item);
            }
        }
        if field == "authors" && kept.is_empty() {
            return Err(Error::Unsuitable("a book needs at least one author".into()));
        }
        return Ok(serde_json::to_string(&kept)?);
    }
    let text = if field == "synopsis" {
        value.trim().chars().take(MAX_SYNOPSIS).collect::<String>()
    } else {
        collapse(value).chars().take(MAX_TEXT).collect()
    };
    match field {
        "title" if text.is_empty() => Err(Error::Unsuitable("a book needs a title".into())),
        "series_index" if !text.is_empty() => text
            .replace(',', ".")
            .parse::<f64>()
            .ok()
            .filter(|n| n.is_finite() && *n >= 0.0 && *n < 100_000.0)
            .map(|n| n.to_string())
            .ok_or_else(|| Error::Unsuitable("the number in series should be a number, like 2 or 2.5".into())),
        "isbn" if !text.is_empty() => {
            let digits: String = text.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase();
            if digits.len() == 10 || digits.len() == 13 {
                Ok(digits)
            } else {
                Err(Error::Unsuitable("an ISBN has 10 or 13 digits".into()))
            }
        }
        // Amazon's own number: ten letters and digits, like B0D1XYZ234.
        "asin" if !text.is_empty() => {
            let asin: String = text.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_uppercase();
            if asin.len() == 10 {
                Ok(asin)
            } else {
                Err(Error::Unsuitable("an ASIN has 10 letters and digits".into()))
            }
        }
        _ => Ok(text),
    }
}

/// SQL for one detail as shown (your edit, else fetched, else the book's own
/// `b.<field>`), for queries on the books table as `b`.
pub(crate) fn shown_sql(field: &str) -> String {
    format!(
        "COALESCE(NULLIF((SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = '{field}'), ''), \
                  NULLIF((SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = '{field}'), ''), b.{field})"
    )
}

impl Library {
    pub fn book_details(&self, book_id: &str) -> Result<BookDetails> {
        let book = self
            .book(book_id)?
            .ok_or_else(|| Error::Unsuitable("This book is no longer in your library.".into()))?;
        let (own, file_size, file_path): (BTreeMap<String, Option<String>>, i64, Option<String>) = self.conn.query_row(
            "SELECT b.title, b.authors, b.series, b.series_index, b.synopsis, b.publisher, b.language, b.isbn,
                    b.file_size, lf.path, ab.narrators
             FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id LEFT JOIN audiobooks ab ON ab.book_id = b.id
             WHERE b.id = ?1",
            params![book_id],
            |r| {
                let mut own = BTreeMap::new();
                own.insert("title".to_string(), r.get(0)?);
                own.insert("authors".to_string(), r.get(1)?);
                own.insert("series".to_string(), r.get(2)?);
                own.insert("series_index".to_string(), r.get::<_, Option<f64>>(3)?.map(|n| n.to_string()));
                own.insert("synopsis".to_string(), r.get(4)?);
                own.insert("publisher".to_string(), r.get(5)?);
                own.insert("language".to_string(), r.get(6)?);
                own.insert("isbn".to_string(), r.get(7)?);
                own.insert("narrators".to_string(), r.get(10)?);
                Ok((own, r.get(8)?, r.get(9)?))
            },
        )?;
        let layer = |table: &str| -> Result<Layer> {
            let source = if table == "metadata_fetched" { "source" } else { "NULL" };
            let mut statement =
                self.conn.prepare(&format!("SELECT field, value, {source} FROM {table} WHERE book_id = ?1"))?;
            let rows = statement.query_map(params![book_id], |r| Ok((r.get::<_, String>(0)?, (r.get(1)?, r.get(2)?))))?;
            Ok(rows.collect::<std::result::Result<_, _>>()?)
        };
        let edited = layer("metadata_overrides")?;
        let fetched = layer("metadata_fetched")?;
        let fields = FIELDS
            .iter()
            .map(|&f| DetailField {
                field: f.to_string(),
                own: own.get(f).cloned().flatten(),
                fetched: fetched.get(f).and_then(|v| v.0.clone()),
                fetched_from: fetched.get(f).and_then(|v| v.1.clone()),
                edited: edited.get(f).and_then(|v| v.0.clone()),
            })
            .collect();

        let mut statement = self.conn.prepare(
            "SELECT c.id, c.name FROM collection_books cb JOIN collections c ON c.id = cb.collection_id
             WHERE cb.book_id = ?1 AND cb.removed_at IS NULL AND c.deleted_at IS NULL AND c.kind != 'shelf'
             ORDER BY c.name COLLATE NOCASE",
        )?;
        let collections = statement
            .query_map(params![book_id], |r| Ok(NamedRef { id: r.get(0)?, name: r.get(1)? }))?
            .collect::<std::result::Result<_, _>>()?;
        let annotations = self.conn.query_row(
            "SELECT COUNT(*) FROM annotations WHERE book_id = ?1 AND deleted_at IS NULL",
            params![book_id],
            |r| r.get(0),
        )?;
        let finished_by = self.status_mark(book_id)?;
        Ok(BookDetails { book, fields, file_size: file_size.max(0) as u64, file_path, collections, annotations, finished_by })
    }

    /// Applies the same changes to each of these books. Nothing is changed if any value is unsuitable.
    pub fn edit_details(&self, book_ids: &[BookId], changes: &[DetailChange]) -> Result<()> {
        let cleaned = changes
            .iter()
            .map(|c| match &c.value {
                Some(v) => clean_value(&c.field, v).map(|v| (c.field.as_str(), Some(v))),
                None if FIELDS.contains(&c.field.as_str()) => Ok((c.field.as_str(), None)),
                None => Err(Error::Unsuitable(format!("TBV doesn't keep a detail called {}", c.field))),
            })
            .collect::<Result<Vec<_>>>()?;
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for id in book_ids {
            let exists = tx
                .query_row("SELECT 1 FROM books WHERE id = ?1 AND deleted_at IS NULL", params![id], |_| Ok(()))
                .optional()?
                .is_some();
            if !exists {
                continue;
            }
            for (field, value) in &cleaned {
                match value {
                    Some(v) => tx.execute(
                        "INSERT INTO metadata_overrides (book_id, field, value, updated_at) VALUES (?1, ?2, ?3, ?4)
                         ON CONFLICT(book_id, field) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                         WHERE value IS NOT excluded.value",
                        params![id, field, v, now],
                    )?,
                    None => tx.execute(
                        "DELETE FROM metadata_overrides WHERE book_id = ?1 AND field = ?2",
                        params![id, field],
                    )?,
                };
            }
        }
        tx.commit()?;
        self.refresh_history(book_ids)?;
        Ok(())
    }

    /// Takes away your edits to a book, and with `fetched` also what was fetched
    /// online, so it shows its own details again.
    pub fn reset_details(&self, book_id: &str, fetched: bool) -> Result<()> {
        // Being kept out of a Find alike group isn't a detail of the book, so it stays.
        self.conn.execute(
            "DELETE FROM metadata_overrides WHERE book_id = ?1 AND field != ?2",
            params![book_id, crate::alike::KEPT_OUT],
        )?;
        if fetched {
            self.conn
                .execute("DELETE FROM metadata_fetched WHERE book_id = ?1 AND source != 'file'", params![book_id])?;
            // Details found online may have replaced what the file itself says;
            // read the file again so its genres and date come back.
            let file: Option<(Option<String>, String)> = self
                .conn
                .query_row(
                    "SELECT lf.path, b.format FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id WHERE b.id = ?1",
                    params![book_id],
                    |r| Ok((r.get(0)?, r.get(1)?)),
                )
                .optional()?;
            if let Some((Some(path), format)) = file {
                if let Ok(metadata) = crate::formats::read_metadata(std::path::Path::new(&path), &format) {
                    self.keep_file_details(book_id, &metadata.subjects, metadata.published.as_deref())?;
                }
            }
            // And the cover it came with, if one found online replaced it.
            self.restore_cover(book_id)?;
        }
        self.refresh_history(&[book_id.to_string()])?;
        Ok(())
    }

    /// Keeps details found online (`source` "google", "openlibrary", "audible",
    /// "apple" or "hardcover"; "series": the book's saved series list). Only the
    /// fields given change; empty values are skipped.
    pub fn save_fetched(&self, book_id: &str, source: &str, values: &BTreeMap<String, String>) -> Result<()> {
        if !matches!(source, "google" | "openlibrary" | "audible" | "apple" | "hardcover" | "musicbrainz" | "applemusic" | "series" | "page" | "file") {
            return Err(Error::Unsuitable(format!("unknown source {source}")));
        }
        let mut cleaned = Vec::new();
        for (field, value) in values {
            let v = clean_value(field, value)?;
            if !v.is_empty() && v != "[]" {
                cleaned.push((field.as_str(), v));
            }
        }
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for (field, value) in cleaned {
            if source != "file" {
                tx.execute("DELETE FROM metadata_overrides WHERE book_id = ?1 AND field = ?2", params![book_id, field])?;
            }
            tx.execute(
                "INSERT INTO metadata_fetched (book_id, field, value, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(book_id, field) DO UPDATE SET value = excluded.value, source = excluded.source,
                    updated_at = excluded.updated_at
                 WHERE value IS NOT excluded.value OR source IS NOT excluded.source",
                params![book_id, field, value, source, now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Genres and the publication date read from a newly imported file, kept
    /// with the fetched details so they sync, unless something is there already.
    pub(crate) fn keep_file_details(&self, book_id: &str, subjects: &[String], published: Option<&str>) -> Result<()> {
        let now = now_utc();
        let put = |field: &str, value: String| -> Result<()> {
            self.conn.execute(
                "INSERT OR IGNORE INTO metadata_fetched (book_id, field, value, source, updated_at) VALUES (?1, ?2, ?3, 'file', ?4)",
                params![book_id, field, value, now],
            )?;
            Ok(())
        };
        if !subjects.is_empty() {
            put("genres", clean_value("genres", &serde_json::to_string(subjects)?)?)?;
        }
        if let Some(date) = published.map(str::trim).filter(|d| !d.is_empty()) {
            put("published", clean_value("published", date)?)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub;
    use crate::library::tests::open_temp_library;
    use crate::model::{ItemKind, LibraryQuery, SortOrder};

    fn png() -> Vec<u8> {
        let mut bytes = Vec::new();
        image::RgbImage::from_pixel(4, 6, image::Rgb([200, 40, 40]))
            .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png)
            .unwrap();
        bytes
    }

    fn cover(library: &Library, id: &BookId) -> Option<String> {
        library.conn.query_row("SELECT cover_path FROM local_files WHERE book_id = ?1", params![id], |r| r.get(0)).unwrap()
    }

    #[test]
    fn a_cover_found_online_replaces_the_books_own_until_a_reset() {
        let (dir, mut library) = open_temp_library();
        let path = dir.path().join("Frankenstein.epub");
        write_test_epub(&path, "Frankenstein", "Mary Shelley", true);
        library.import_files(&[path]);
        let id = library.home().unwrap().recently_added[0].id.clone();
        let own = cover(&library, &id).unwrap();
        let own_bytes = std::fs::read(&own).unwrap();

        assert!(library.replace_cover(&id, &png()).unwrap());
        let fetched = cover(&library, &id).unwrap();
        assert_ne!(fetched, own);
        assert!(!std::path::Path::new(&own).exists());
        // A second one replaces the first, and the book's own is still kept.
        let mut other = Vec::new();
        image::RgbImage::from_pixel(4, 6, image::Rgb([40, 40, 200])).write_to(&mut std::io::Cursor::new(&mut other), image::ImageFormat::Png).unwrap();
        assert!(library.replace_cover(&id, &other).unwrap());
        assert!(!std::path::Path::new(&fetched).exists());

        library.reset_details(&id, true).unwrap();
        assert_eq!(cover(&library, &id).as_deref(), Some(own.as_str()));
        assert_eq!(std::fs::read(&own).unwrap(), own_bytes);
        assert!(!library.restore_cover(&id).unwrap());

        // A book that had none goes back to none.
        let bare = import(&mut library, dir.path(), "Mathilda");
        assert!(library.replace_cover(&bare, &png()).unwrap());
        assert!(cover(&library, &bare).is_some());
        library.reset_details(&bare, true).unwrap();
        assert_eq!(cover(&library, &bare), None);
    }

    fn import(library: &mut Library, dir: &std::path::Path, title: &str) -> BookId {
        let path = dir.join(format!("{title}.epub"));
        write_test_epub(&path, title, "Mary Shelley", false);
        library.import_files(&[path]);
        library.home().unwrap().recently_added.into_iter().find(|b| b.title == title).unwrap().id
    }

    #[test]
    fn edits_sit_over_fetched_details_over_the_books_own() {
        let (dir, mut library) = open_temp_library();
        let id = import(&mut library, dir.path(), "Frankenstein");
        let fetched = BTreeMap::from([
            ("title".to_string(), "Frankenstein; or, The Modern Prometheus".to_string()),
            ("genres".to_string(), r#"["Gothic fiction", "Science fiction"]"#.to_string()),
        ]);
        library.save_fetched(&id, "openlibrary", &fetched).unwrap();
        let book = library.book(&id).unwrap().unwrap();
        assert_eq!(book.title, "Frankenstein; or, The Modern Prometheus");
        assert_eq!(book.genres, ["Gothic fiction", "Science fiction"]);

        library.edit_details(std::slice::from_ref(&id), &[DetailChange { field: "title".into(), value: Some("  My   Frankenstein ".into()) }]).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().title, "My Frankenstein");
        let details = library.book_details(&id).unwrap();
        let title = details.fields.iter().find(|f| f.field == "title").unwrap();
        assert_eq!(title.own.as_deref(), Some("Frankenstein"));
        assert_eq!(title.fetched_from.as_deref(), Some("openlibrary"));
        assert_eq!(title.edited.as_deref(), Some("My Frankenstein"));

        // Taking the edit away shows the fetched title; a full reset, the book's own.
        library.edit_details(std::slice::from_ref(&id), &[DetailChange { field: "title".into(), value: None }]).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().title, "Frankenstein; or, The Modern Prometheus");
        library.reset_details(&id, true).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().title, "Frankenstein");
    }

    #[test]
    fn approving_online_details_replaces_only_the_selected_manual_fields() {
        let (dir, mut library) = open_temp_library();
        let id = import(&mut library, dir.path(), "Frankenstein");
        library.edit_details(std::slice::from_ref(&id), &[
            DetailChange { field: "title".into(), value: Some("Manual title".into()) },
            DetailChange { field: "publisher".into(), value: Some("Manual publisher".into()) },
        ]).unwrap();
        library.save_fetched(&id, "openlibrary", &BTreeMap::from([("title".into(), "Approved title".into())])).unwrap();
        let details = library.book_details(&id).unwrap();
        assert_eq!(details.book.title, "Approved title");
        assert_eq!(details.fields.iter().find(|f| f.field == "title").unwrap().edited, None);
        assert_eq!(details.fields.iter().find(|f| f.field == "publisher").unwrap().edited.as_deref(), Some("Manual publisher"));
    }

    #[test]
    fn genres_and_date_come_from_the_file() {
        let (dir, mut library) = open_temp_library();
        let path = dir.path().join("dracula.epub");
        crate::epub::tests::write_test_epub_with(
            &path,
            "Dracula",
            "Bram Stoker",
            false,
            "<dc:subject>Horror</dc:subject><dc:subject>Vampires</dc:subject><dc:date>1897-05-26T00:00:00Z</dc:date>",
        );
        library.import_files(&[path]);
        let id = library.home().unwrap().recently_added[0].id.clone();
        assert_eq!(library.book(&id).unwrap().unwrap().genres, ["Horror", "Vampires"]);
        let details = library.book_details(&id).unwrap();
        let published = details.fields.iter().find(|f| f.field == "published").unwrap();
        assert_eq!((published.fetched.as_deref(), published.fetched_from.as_deref()), (Some("1897-05-26"), Some("file")));
        // Genres found online replace the file's, and a reset brings the file's back.
        let found = BTreeMap::from([("genres".to_string(), r#"["Classics"]"#.to_string())]);
        library.save_fetched(&id, "google", &found).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().genres, ["Classics"]);
        library.reset_details(&id, true).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().genres, ["Horror", "Vampires"]);

        // A blank number in the series shows no number, not 0.
        library.save_fetched(&id, "google", &BTreeMap::from([("series".to_string(), "Count".to_string())])).unwrap();
        library.conn.execute("INSERT INTO metadata_fetched (book_id, field, value, source, updated_at) VALUES (?1, 'series_index', '', 'google', '')", params![id]).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().series_index, None);

        // A number cleared by hand stays cleared, even when the file has one
        // (a series chosen on import has no number: embre, 30 November).
        library.conn.execute("UPDATE books SET series_index = 3 WHERE id = ?1", params![id]).unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().series_index, Some(3.0));
        library
            .edit_details(std::slice::from_ref(&id), &[DetailChange { field: "series_index".into(), value: Some(String::new()) }])
            .unwrap();
        assert_eq!(library.book(&id).unwrap().unwrap().series_index, None);
    }

    #[test]
    fn unsuitable_values_change_nothing() {
        let (dir, mut library) = open_temp_library();
        let id = import(&mut library, dir.path(), "Dracula");
        let changes = [
            DetailChange { field: "series".into(), value: Some("Gothic".into()) },
            DetailChange { field: "isbn".into(), value: Some("12".into()) },
        ];
        assert!(library.edit_details(std::slice::from_ref(&id), &changes).is_err());
        assert_eq!(library.book(&id).unwrap().unwrap().series, None);
        assert!(clean_value("title", "  ").is_err());
        assert!(clean_value("authors", "[]").is_err());
        assert_eq!(clean_value("series_index", "2,5").unwrap(), "2.5");
        assert_eq!(clean_value("isbn", "978-0-14-143984-6").unwrap(), "9780141439846");
        assert_eq!(clean_value("asin", " b0d1-xyz234 ").unwrap(), "B0D1XYZ234");
        assert!(clean_value("asin", "B0D1").is_err());
        assert_eq!(clean_value("subtitle", "  A  Novel ").unwrap(), "A Novel");
        assert_eq!(clean_value("genres", r#"["Horror", "horror", " Gothic "]"#).unwrap(), r#"["Horror","Gothic"]"#);
    }

    #[test]
    fn many_books_at_once_and_genres_sort_and_filter() {
        let (dir, mut library) = open_temp_library();
        let a = import(&mut library, dir.path(), "Carmilla");
        let b = import(&mut library, dir.path(), "Emma");
        let c = import(&mut library, dir.path(), "Middlemarch");
        library
            .edit_details(&[a.clone(), b.clone()], &[DetailChange { field: "genres".into(), value: Some(r#"["Romance"]"#.into()) }])
            .unwrap();
        library.edit_details(std::slice::from_ref(&a), &[DetailChange { field: "genres".into(), value: Some(r#"["Gothic"]"#.into()) }]).unwrap();
        let query = |genres: Vec<String>, sort| LibraryQuery { genres, sort, page_size: 50, ..Default::default() };
        let page = library.library_page(&query(vec![], SortOrder::Genre)).unwrap();
        assert_eq!(page.books.iter().map(|x| x.id.clone()).collect::<Vec<_>>(), [a.clone(), b.clone(), c.clone()]);
        assert_eq!(page.genres, ["Gothic", "Romance"]);
        let romance = library.library_page(&query(vec!["romance".into()], SortOrder::Title)).unwrap();
        assert_eq!(romance.books.iter().map(|x| x.id.clone()).collect::<Vec<_>>(), [b]);
        let docs = library.library_page(&LibraryQuery { kind: Some(ItemKind::Documents), ..Default::default() }).unwrap();
        assert_eq!((docs.total, docs.counts.all), (0, 0), "EPUBs belong in the Library");
    }

    #[test]
    fn sorts_by_language() {
        let (dir, mut library) = open_temp_library();
        let a = import(&mut library, dir.path(), "Carmilla");
        let b = import(&mut library, dir.path(), "Emma");
        let c = import(&mut library, dir.path(), "Middlemarch");
        let set = |id: &String, value: &str| {
            library.edit_details(std::slice::from_ref(id), &[DetailChange { field: "language".into(), value: Some(value.into()) }]).unwrap()
        };
        set(&b, "fr");
        set(&c, "German");
        let query = LibraryQuery { sort: SortOrder::Language, page_size: 50, ..Default::default() };
        let page = library.library_page(&query).unwrap();
        let order: Vec<String> = page.books.iter().map(|x| x.id.clone()).collect();
        // German (de), English (en, from the book's file), French (fr).
        assert_eq!(order, [c, a, b]);
    }
}
