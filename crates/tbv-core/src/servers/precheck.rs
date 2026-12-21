//! Is it in the Archive already? Asked before a book comes down from a
//! server or Kobo, so a 200 MB comic TBV already has isn't brought down only
//! to be told so afterwards (embre, 13 December).
//!
//! What's known before downloading, from surest to weakest:
//! 1. The server works out the file's SHA-256 itself (an SFTP server with a
//!    shell, an FTP server with HASH). That is the book's TBV id, so a match
//!    is the very same file, and no match means it isn't here.
//! 2. The book's own details, read off the server a few pieces at a time
//!    (EPUB, CBZ, MOBI/AZW): the same ISBN, or the same title and author,
//!    in the same format.
//! 3. The listing alone: the same size and format as a book here, and a
//!    name that gives its title.
//!
//! Only 1–3 skip a download. A name or size alone is shown as a hint while
//! browsing, never acted on. Whatever gets through is still checked by
//! the import after it comes down, as before.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Seek, SeekFrom};
use std::path::Path;

use rusqlite::params;
use serde::Serialize;

use super::Connection;
use crate::epub::BookMetadata;
use crate::error::Result;
use crate::library::Library;
use crate::manage::{author_key, duplicate_kind, number_of_title, whole_title_key};

/// How a file on a server was found to be in the Archive already.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InArchive {
    pub book_id: String,
    pub title: String,
    /// Sure enough to skip the download. Otherwise only a hint to show.
    pub sure: bool,
    /// In a few words, why: "Same file", "Same title and author".
    pub how: String,
}

#[derive(Debug, Clone)]
struct Known {
    id: String,
    title: String,
    format: String,
    /// Its numbers in a series: its own, edited and found online, and any
    /// its titles give ("Volume IV").
    numbers: Numbers,
}

/// A book's numbers in a series: those set as its series number, and those
/// with the numbers its titles give added.
#[derive(Debug, Clone, Default)]
struct Numbers {
    set: Vec<f64>,
    all: Vec<f64>,
}

/// The numbers a book has in a series, from its series numbers and titles.
fn numbers_of<'a>(series: impl IntoIterator<Item = Option<f64>>, titles: impl IntoIterator<Item = &'a str>) -> Numbers {
    fn push(out: &mut Vec<f64>, n: f64) {
        if n.is_finite() && !out.iter().any(|o| (o - n).abs() < 1e-6) {
            out.push(n);
        }
    }
    let mut numbers = Numbers::default();
    for n in series.into_iter().flatten() {
        push(&mut numbers.set, n);
    }
    numbers.all = numbers.set.clone();
    for n in titles.into_iter().filter_map(number_of_title) {
        push(&mut numbers.all, n as f64);
    }
    numbers
}

fn disjoint(a: &[f64], b: &[f64]) -> bool {
    !a.is_empty() && !b.is_empty() && !a.iter().any(|x| b.iter().any(|y| (x - y).abs() < 1e-6))
}

/// Two books numbered apart in a series (embre, 21 December: Volume IV
/// isn't Volume I): their set series numbers differ, or, counting the
/// numbers their titles give, none agree. A title gives whole numbers only,
/// so "Book 1.5" set as 1.5 stays apart from Book 1.
fn numbered_apart(a: &Numbers, b: &Numbers) -> bool {
    disjoint(&a.set, &b.set) || disjoint(&a.all, &b.all)
}

/// A series number as edited or found online ("4", "4.5").
fn series_number(raw: Option<String>) -> Option<f64> {
    raw?.trim().trim_matches('"').parse().ok()
}

/// The Archive, looked up the ways above. Built once and kept for a while
/// (see the app's servers.rs): a library of 12,000 books builds in moments.
#[derive(Debug, Default)]
pub struct ArchiveIndex {
    books: Vec<Known>,
    ids: HashMap<String, usize>,
    sizes: HashMap<(String, u64), Vec<usize>>,
    isbns: HashMap<String, Vec<usize>>,
    /// "kind|title|surname" and "format|title|surname".
    titles: HashMap<String, Vec<usize>>,
    /// "format|title", for names.
    names: HashMap<String, Vec<usize>>,
    /// Books taken out since it was built.
    gone: std::collections::HashSet<usize>,
    /// Books added on their way in, not yet written down.
    pending: std::collections::HashSet<String>,
}

fn authors_of(raw: &str) -> Vec<String> {
    serde_json::from_str::<Vec<String>>(raw).unwrap_or_else(|_| if raw.trim().is_empty() { Vec::new() } else { vec![raw.to_string()] })
}

fn digits(isbn: &str) -> String {
    isbn.chars().filter(char::is_ascii_alphanumeric).collect::<String>().to_ascii_uppercase()
}

/// The title a file's name gives, as titles compare.
fn name_key(name: &str) -> String {
    let (title, _) = crate::library::name_and_author(Path::new(name));
    whole_title_key(&title)
}

fn format_of(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

impl Library {
    /// Every book in the Archive, ready to be looked up before a download.
    pub fn archive_index(&self) -> Result<ArchiveIndex> {
        let mut statement = self.conn.prepare(
            "SELECT b.id, b.title, b.authors, b.format, b.file_size, b.isbn, b.series_index,
                    (SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'title'),
                    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'title'),
                    (SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'authors'),
                    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'authors'),
                    (SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'isbn'),
                    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'isbn'),
                    (SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'series_index'),
                    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'series_index')
             FROM books b WHERE b.deleted_at IS NULL AND (b.same_as IS NULL OR b.same_as NOT LIKE 'draft:%')",
        )?;
        let rows = statement.query_map(params![], |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, i64>(4)?,
                [r.get::<_, Option<String>>(5)?, r.get(11)?, r.get(12)?],
                [r.get::<_, Option<f64>>(6)?, series_number(r.get(13)?), series_number(r.get(14)?)],
                [r.get::<_, Option<String>>(7)?, r.get(8)?],
                [r.get::<_, Option<String>>(9)?, r.get(10)?],
            ))
        })?;
        let mut index = ArchiveIndex::default();
        for row in rows {
            let (id, title, authors, format, size, isbns, series, titles, more_authors) = row?;
            let all_authors: Vec<&str> = std::iter::once(authors.as_str()).chain(more_authors.iter().flatten().map(String::as_str)).collect();
            let all_titles: Vec<&str> = titles.iter().flatten().map(String::as_str).collect();
            let isbns: Vec<&str> = isbns.iter().flatten().map(String::as_str).collect();
            index.insert(id, &title, &all_titles, &all_authors, &format, size.max(0) as u64, &isbns, &series);
        }
        Ok(index)
    }
}

impl ArchiveIndex {
    /// Adds one book. `titles` are its edited and found-online titles, shown
    /// first; `authors` each a JSON list or a plain name.
    #[allow(clippy::too_many_arguments)]
    fn insert(&mut self, id: String, title: &str, titles: &[&str], authors: &[&str], format: &str, size: u64, isbns: &[&str], series: &[Option<f64>]) {
        let format = format.to_ascii_lowercase();
        let shown = titles.first().map(|t| t.to_string()).unwrap_or_else(|| title.to_string());
        let at = self.books.len();
        self.ids.insert(id.clone(), at);
        self.sizes.entry((format.clone(), size)).or_default().push(at);
        for isbn in isbns.iter().map(|i| digits(i)).filter(|i| i.len() >= 10) {
            let list = self.isbns.entry(isbn).or_default();
            if !list.contains(&at) {
                list.push(at);
            }
        }
        let kind = duplicate_kind(&format);
        let mut surnames: Vec<String> = authors.iter().map(|a| author_key(&authors_of(a))).collect();
        surnames.sort();
        surnames.dedup();
        let mut keys: Vec<String> = std::iter::once(&title).chain(titles.iter()).map(|t| whole_title_key(t)).filter(|k| !k.is_empty()).collect();
        keys.sort();
        keys.dedup();
        for key in &keys {
            self.names.entry(format!("{format}|{key}")).or_default().push(at);
            for surname in surnames.iter().filter(|s| !s.is_empty()) {
                self.titles.entry(format!("{kind}|{key}|{surname}")).or_default().push(at);
                self.titles.entry(format!("{format}|{key}|{surname}")).or_default().push(at);
            }
        }
        let numbers = numbers_of(series.iter().copied(), std::iter::once(title).chain(titles.iter().copied()));
        self.books.push(Known { id, title: shown, format, numbers });
    }

    /// A book on its way in, so a second copy of it in the same import is
    /// caught before the first is written down.
    pub fn add(&mut self, id: &str, format: &str, details: &BookMetadata, title: &str) {
        if self.ids.contains_key(id) {
            return;
        }
        let authors = serde_json::to_string(&details.authors).unwrap_or_default();
        let isbns: Vec<&str> = details.isbn.as_deref().into_iter().collect();
        let titles: Vec<&str> = details.title.as_deref().filter(|t| *t != title).into_iter().collect();
        self.insert(id.to_string(), title, &titles, &[authors.as_str()], format, 0, &isbns, &[details.series_index]);
        self.pending.insert(id.to_string());
    }

    /// Added with `add` and still on its way in.
    pub fn is_pending(&self, id: &str) -> bool {
        self.pending.contains(id)
    }

    /// A book added with `add` that's in the library now: it stays in the
    /// lookup, checked like any other.
    pub fn settle(&mut self, id: &str) {
        self.pending.remove(id);
    }

    /// A book added with `add` that didn't get in after all.
    pub fn forget_pending(&mut self, id: &str) {
        if self.pending.remove(id) {
            self.remove(id);
        }
    }

    /// Takes a book out (it's gone from the Archive since this was built).
    pub fn remove(&mut self, id: &str) {
        if let Some(at) = self.ids.remove(id) {
            self.gone.insert(at);
        }
    }

    fn found(&self, at: usize, sure: bool, how: &str) -> InArchive {
        let book = &self.books[at];
        InArchive { book_id: book.id.clone(), title: book.title.clone(), sure, how: how.to_string() }
    }

    pub fn len(&self) -> usize {
        self.books.len()
    }

    pub fn is_empty(&self) -> bool {
        self.books.is_empty()
    }

    /// The book whose TBV id this is ("sha256:…").
    pub fn exact(&self, book_id: &str) -> Option<InArchive> {
        self.ids.get(book_id).map(|&at| self.found(at, true, "Same file"))
    }

    /// What the listing alone says: the same size and format and a name
    /// giving its title is sure; the same size, or the same name, is a hint.
    pub fn from_listing(&self, name: &str, size: u64) -> Option<InArchive> {
        let format = format_of(name);
        if format.is_empty() {
            return None;
        }
        let key = name_key(name);
        let named: &[usize] = if key.is_empty() { &[] } else { self.names.get(&format!("{format}|{key}")).map(Vec::as_slice).unwrap_or(&[]) };
        let sized: &[usize] = if size == 0 { &[] } else { self.sizes.get(&(format.clone(), size)).map(Vec::as_slice).unwrap_or(&[]) };
        let sized: Vec<usize> = sized.iter().copied().filter(|at| !self.gone.contains(at)).collect();
        let named: Vec<usize> = named.iter().copied().filter(|at| !self.gone.contains(at)).collect();
        if let Some(&at) = sized.iter().find(|at| named.contains(at)) {
            return Some(self.found(at, true, "Same file name and size"));
        }
        if let [at] = sized[..] {
            return Some(self.found(at, false, "Same size"));
        }
        if let Some(&at) = named.first() {
            return Some(self.found(at, false, "Same name"));
        }
        None
    }

    /// What a book's own details say: the same ISBN, or the same title and
    /// author (and the same number, where both have one), in any format of
    /// the same kind. An EPUB of a book here as a MOBI is the same book;
    /// an audiobook of it is its pair, and a document is never a copy of a
    /// book (embre, 18 December: "why would i want the same book in a
    /// different format?").
    pub fn from_details(&self, format: &str, details: &BookMetadata) -> Option<InArchive> {
        self.from_details_named(format, details, "")
    }

    /// As `from_details`, with the title the file goes by (its name, when
    /// it has no title inside): a number there keeps it apart too.
    pub fn from_details_named(&self, format: &str, details: &BookMetadata, name: &str) -> Option<InArchive> {
        let numbers = numbers_of([details.series_index], details.title.as_deref().into_iter().chain(Some(name).filter(|n| !n.is_empty())));
        let apart = |at: &usize| numbered_apart(&self.books[*at].numbers, &numbers);
        let kind = duplicate_kind(&format.to_ascii_lowercase());
        let here = |at: &&usize| !self.gone.contains(*at);
        let same_kind = |at: &&usize| duplicate_kind(&self.books[**at].format) == kind;
        if let Some(isbn) = details.isbn.as_deref().map(digits).filter(|i| i.len() >= 10) {
            if let Some(&at) = self.isbns.get(&isbn).and_then(|l| l.iter().filter(here).filter(|at| !apart(at)).find(same_kind)) {
                return Some(self.found(at, true, "Same ISBN"));
            }
        }
        let title = details.title.as_deref().map(whole_title_key).unwrap_or_default();
        let surname = author_key(&details.authors);
        if title.is_empty() || surname.is_empty() {
            return None;
        }
        let numbered_alike = |at: &&usize| !apart(at);
        self.titles
            .get(&format!("{kind}|{title}|{surname}"))
            .and_then(|l| l.iter().filter(here).find(numbered_alike))
            .map(|&at| self.found(at, true, "Same title and author"))
    }

    /// For a store's list (Kobo): the same title and author, as an
    /// audiobook or not, and the same number in a series where both say.
    pub fn from_title(&self, audiobook: bool, title: &str, author: &str, number: Option<f64>) -> Option<InArchive> {
        let original = title;
        let (title, surname) = (whole_title_key(title), author_key(&[author.to_string()]));
        if title.is_empty() || surname.is_empty() {
            return None;
        }
        let numbers = numbers_of([number], [original]);
        let kinds: &[&str] = if audiobook { &["audio"] } else { &["text", "document"] };
        kinds.iter().find_map(|kind| {
            self.titles.get(&format!("{kind}|{title}|{surname}")).and_then(|l| {
                l.iter()
                    .filter(|at| !self.gone.contains(*at))
                    .find(|&&at| !numbered_apart(&self.books[at].numbers, &numbers))
                    .map(|&at| self.found(at, true, "Same title and author"))
            })
        })
    }
}

/// Files smaller than this simply come down: reading their details would
/// take about as long.
pub const LOOK_INSIDE_FROM: u64 = 8 * 1024 * 1024;
/// The most read from one file to learn its details.
const LOOK_BUDGET: u64 = 6 * 1024 * 1024;
const PIECE: u64 = 64 * 1024;

/// A file on a server, read a piece at a time as a reader seeks about in it.
struct RemoteFile<'a> {
    connection: &'a mut dyn Connection,
    path: &'a str,
    size: u64,
    at: u64,
    pieces: BTreeMap<u64, Vec<u8>>,
    read: u64,
}

impl RemoteFile<'_> {
    fn piece(&mut self, index: u64) -> std::io::Result<&[u8]> {
        if !self.pieces.contains_key(&index) {
            let from = index * PIECE;
            let len = PIECE.min(self.size.saturating_sub(from));
            if self.read + len > LOOK_BUDGET {
                return Err(std::io::Error::other("read enough of it"));
            }
            let bytes = self.connection.read_part(self.path, from, len).map_err(|e| std::io::Error::other(e.to_string()))?;
            self.read += len;
            self.pieces.insert(index, bytes);
        }
        Ok(&self.pieces[&index])
    }
}

impl Read for RemoteFile<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        if self.at >= self.size || buf.is_empty() {
            return Ok(0);
        }
        let (index, offset) = (self.at / PIECE, (self.at % PIECE) as usize);
        let piece = self.piece(index)?;
        if offset >= piece.len() {
            return Ok(0);
        }
        let n = buf.len().min(piece.len() - offset);
        buf[..n].copy_from_slice(&piece[offset..offset + n]);
        self.at += n as u64;
        Ok(n)
    }
}

impl Seek for RemoteFile<'_> {
    fn seek(&mut self, to: SeekFrom) -> std::io::Result<u64> {
        let next = match to {
            SeekFrom::Start(n) => n as i128,
            SeekFrom::End(n) => self.size as i128 + n as i128,
            SeekFrom::Current(n) => self.at as i128 + n as i128,
        };
        if next < 0 {
            return Err(std::io::Error::new(std::io::ErrorKind::InvalidInput, "before the start"));
        }
        self.at = next as u64;
        Ok(self.at)
    }
}

/// A book's details read off the server without bringing the file down,
/// for the formats that allow it. Placeholder titles give way to the
/// file's name, as an import does.
pub fn details_on_server(connection: &mut dyn Connection, path: &str, name: &str, size: u64) -> Option<BookMetadata> {
    let format = format_of(name);
    let file = RemoteFile { connection, path, size, at: 0, pieces: BTreeMap::new(), read: 0 };
    let mut details = crate::formats::details_from_parts(&format, file)?;
    crate::library::drop_placeholders(&mut details, Path::new(name));
    Some(details)
}

/// Whether a file on a server is in the Archive already, sure enough to
/// leave it on the server. Never fails: a check that can't be made just
/// lets the download go ahead.
pub fn look(connection: &mut dyn Connection, index: &ArchiveIndex, path: &str, name: &str, size: u64) -> Option<InArchive> {
    if index.is_empty() || crate::audio::is_audio(&format_of(name)) {
        return None;
    }
    if let Ok(Some(hex)) = connection.fingerprint(path) {
        // The server's own answer settles it either way.
        return index.exact(&format!("{}{}", crate::ids::BOOK_ID_PREFIX, hex.to_ascii_lowercase()));
    }
    if size >= LOOK_INSIDE_FROM {
        if let Some(found) = details_on_server(connection, path, name, size).and_then(|d| index.from_details(&format_of(name), &d)) {
            return Some(found);
        }
    }
    index.from_listing(name, size).filter(|f| f.sure)
}

/// A server's answer to HASH (RFC draft "ftp-hash"): `SHA-256 0-1234 <hex> name`.
pub(crate) fn hex_from_hash_reply(reply: &str) -> Option<String> {
    let mut words = reply.split_whitespace();
    // "213" may lead the line.
    let algorithm = words.find(|w| !w.chars().all(|c| c.is_ascii_digit()))?;
    if !algorithm.eq_ignore_ascii_case("SHA-256") {
        return None;
    }
    let _range = words.next()?;
    let hex = words.next()?;
    (hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| hex.to_ascii_lowercase())
}

/// `sha256sum`'s answer: `<hex>  name`.
pub(crate) fn hex_from_sha256sum(output: &str) -> Option<String> {
    let hex = output.split_whitespace().next()?.trim_start_matches('\\');
    (hex.len() == 64 && hex.chars().all(|c| c.is_ascii_hexdigit())).then(|| hex.to_ascii_lowercase())
}

/// A path quoted for a POSIX shell, so any name is passed as it is.
pub(crate) fn shell_quote(path: &str) -> String {
    format!("'{}'", path.replace('\'', "'\\''"))
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::servers::RemoteEntry;
    use std::io::Write;

    /// A server held in memory, counting what's read from it.
    struct Memory {
        files: HashMap<String, Vec<u8>>,
        read: u64,
        hash: bool,
    }

    impl Connection for Memory {
        fn home(&mut self) -> Result<String> {
            Ok("/".into())
        }
        fn list(&mut self, _: &str) -> Result<Vec<RemoteEntry>> {
            Ok(Vec::new())
        }
        fn fetch(&mut self, path: &str, from: u64, out: &mut dyn Write, progress: &mut dyn FnMut(u64) -> bool) -> Result<u64> {
            let bytes = &self.files[path][from as usize..];
            let mut sent = 0;
            for chunk in bytes.chunks(16 * 1024) {
                out.write_all(chunk)?;
                sent += chunk.len() as u64;
                self.read += chunk.len() as u64;
                if !progress(chunk.len() as u64) {
                    break;
                }
            }
            Ok(sent)
        }
        fn fingerprint(&mut self, path: &str) -> Result<Option<String>> {
            use sha2::{Digest, Sha256};
            Ok(self.hash.then(|| hex::encode(Sha256::digest(&self.files[path]))))
        }
    }

    pub(crate) fn library() -> (tempfile::TempDir, Library) {
        crate::library::tests::open_temp_library()
    }

    pub(crate) fn add(library: &Library, id: &str, title: &str, author: &str, format: &str, size: i64, isbn: Option<&str>) {
        library
            .conn
            .execute(
                "INSERT INTO books (id, title, authors, format, file_size, isbn, added_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, '2026-12-13T00:00:00Z')",
                params![id, title, serde_json::to_string(&[author]).unwrap(), format, size, isbn],
            )
            .unwrap();
    }

    /// An EPUB of `pad` bytes of pictures and a package file at the end.
    pub(crate) fn epub(title: &str, author: &str, pad: usize) -> Vec<u8> {
        let mut out = std::io::Cursor::new(Vec::new());
        let mut zip = zip::ZipWriter::new(&mut out);
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        zip.start_file("mimetype", stored).unwrap();
        zip.write_all(b"application/epub+zip").unwrap();
        zip.start_file("META-INF/container.xml", stored).unwrap();
        zip.write_all(br#"<container><rootfiles><rootfile full-path="OEBPS/content.opf"/></rootfiles></container>"#).unwrap();
        zip.start_file("OEBPS/pictures.bin", stored).unwrap();
        zip.write_all(&vec![7u8; pad]).unwrap();
        zip.start_file("OEBPS/content.opf", stored).unwrap();
        write!(
            zip,
            r#"<package xmlns:dc="http://purl.org/dc/elements/1.1/"><metadata><dc:title>{title}</dc:title><dc:creator>{author}</dc:creator></metadata><manifest/></package>"#
        )
        .unwrap();
        zip.finish().unwrap();
        out.into_inner()
    }

    #[test]
    fn a_big_epub_is_known_by_its_details_after_reading_a_little_of_it() {
        let (_d, library) = library();
        add(&library, "sha256:aa", "Dawn: The Swordmaster's Daughter", "Darkness Empire", "epub", 1, None);
        let index = library.archive_index().unwrap();
        let book = epub("Dawn: The Swordmaster's Daughter", "Darkness Empire", 12 * 1024 * 1024);
        let size = book.len() as u64;
        let mut server = Memory { files: HashMap::from([("/b/dawn.epub".to_string(), book)]), read: 0, hash: false };
        let found = look(&mut server, &index, "/b/dawn.epub", "dawn.epub", size).expect("found by its details");
        assert_eq!((found.book_id.as_str(), found.how.as_str(), found.sure), ("sha256:aa", "Same title and author", true));
        assert!(server.read < 1024 * 1024, "read {} bytes of {size}", server.read);
    }

    #[test]
    fn another_book_by_the_same_name_still_comes_down() {
        let (_d, library) = library();
        add(&library, "sha256:aa", "Dawn", "Someone Else", "epub", 1, None);
        let index = library.archive_index().unwrap();
        let book = epub("Dawn", "Darkness Empire", 9 * 1024 * 1024);
        let size = book.len() as u64;
        let mut server = Memory { files: HashMap::from([("/dawn.epub".to_string(), book)]), read: 0, hash: false };
        assert_eq!(look(&mut server, &index, "/dawn.epub", "dawn.epub", size), None);
        // Only a hint while browsing: the same name, nothing more.
        assert!(index.from_listing("Dawn.epub", size).is_some_and(|h| !h.sure));
    }

    #[test]
    fn the_servers_own_fingerprint_settles_it() {
        use sha2::{Digest, Sha256};
        let (_d, library) = library();
        let book = b"the very same bytes".to_vec();
        let id = format!("sha256:{}", hex::encode(Sha256::digest(&book)));
        add(&library, &id, "Something", "Anyone", "cbz", book.len() as i64, None);
        let index = library.archive_index().unwrap();
        let mut server = Memory { files: HashMap::from([("/x.cbz".to_string(), book.clone())]), read: 0, hash: true };
        assert_eq!(look(&mut server, &index, "/x.cbz", "Other name.cbz", book.len() as u64).map(|f| f.how), Some("Same file".into()));
        // A different file with the same name and size: the fingerprint says no.
        let mut other = Memory { files: HashMap::from([("/x.cbz".to_string(), b"other bytes, same len".to_vec())]), read: 0, hash: true };
        assert_eq!(look(&mut other, &index, "/x.cbz", "Something.cbz", book.len() as u64), None);
    }

    #[test]
    fn the_listing_is_sure_only_with_size_and_name_together() {
        let (_d, library) = library();
        add(&library, "sha256:bb", "The Barbarian's Bride Vol. 6", "Someone", "cbz", 224_000_000, None);
        let index = library.archive_index().unwrap();
        let sure = index.from_listing("The Barbarian's Bride Vol. 6.cbz", 224_000_000).unwrap();
        assert!(sure.sure && sure.book_id == "sha256:bb");
        assert!(!index.from_listing("Random scan.cbz", 224_000_000).unwrap().sure, "size alone is a hint");
        assert!(!index.from_listing("The Barbarian's Bride Vol. 6.cbz", 5).unwrap().sure, "name alone is a hint");
        assert_eq!(index.from_listing("The Barbarian's Bride Vol. 6.epub", 224_000_000), None, "another format isn't it");
    }

    #[test]
    fn kobo_titles_match_by_title_author_and_number() {
        let (_d, library) = library();
        add(&library, "sha256:cc", "The Way of Kings", "Brandon Sanderson", "epub", 1, None);
        add(&library, "sha256:dd", "Dungeon Crawler Carl", "Matt Dinniman", "m4b", 1, None);
        let index = library.archive_index().unwrap();
        assert!(index.from_title(false, "The Way of Kings", "Sanderson, Brandon", None).is_some());
        assert!(index.from_title(true, "The Way of Kings", "Brandon Sanderson", None).is_none(), "the audiobook isn't the ebook");
        assert!(index.from_title(true, "Dungeon Crawler Carl", "Matt Dinniman", None).is_some());
        assert!(index.from_title(false, "Words of Radiance", "Brandon Sanderson", None).is_none());
    }

    #[test]
    fn same_isbn_any_format_of_the_same_kind() {
        let (_d, library) = library();
        add(&library, "sha256:ee", "Old title", "A", "epub", 1, Some("978-0-7653-2635-5"));
        let index = library.archive_index().unwrap();
        let details = BookMetadata { isbn: Some("9780765326355".into()), title: Some("New".into()), ..Default::default() };
        assert_eq!(index.from_details("epub", &details).map(|f| f.how), Some("Same ISBN".into()));
        // Another format of the same book is the same book (embre, 18 December).
        assert_eq!(index.from_details("mobi", &details).map(|f| f.book_id), Some("sha256:ee".into()));
        // An audiobook is its pair, and a document never a copy of it.
        assert_eq!(index.from_details("m4b", &details), None);
        assert_eq!(index.from_details("pdf", &details), None);
    }

    #[test]
    fn same_title_and_author_in_another_format_and_cloud_only() {
        let (_d, library) = library();
        // Only in the cloud: no file on this device.
        add(&library, "sha256:ff", "The Way of Kings", "Brandon Sanderson", "mobi", 1, None);
        let index = library.archive_index().unwrap();
        let details = BookMetadata { title: Some("The Way of Kings".into()), authors: vec!["Sanderson, Brandon".into()], ..Default::default() };
        assert_eq!(index.from_details("epub", &details).map(|f| f.how), Some("Same title and author".into()));
        let other = BookMetadata { title: Some("Words of Radiance".into()), authors: vec!["Brandon Sanderson".into()], ..Default::default() };
        assert_eq!(index.from_details("epub", &other), None);
    }

    #[test]
    fn other_volumes_of_a_series_are_not_copies() {
        // embre, 21 December: Volume IV was held as a copy of Volume I.
        let (_d, library) = library();
        let author = "Marlowe, Lilith";
        add(&library, "sha256:v1", "Path of the Saintess: A Progression Fantasy Novel (Volume I)", author, "epub", 1, None);
        let index = library.archive_index().unwrap();
        let named = |title: &str| BookMetadata { title: Some(title.into()), authors: vec!["Lilith Marlowe".into()], ..Default::default() };
        assert_eq!(index.from_details("epub", &named("Path of the Saintess: A Progression Fantasy Novel (Volume IV)")), None);
        // The same volume again is still caught, in another format too.
        assert!(index.from_details("mobi", &named("Path of the Saintess: A Progression Fantasy Novel (Volume I)")).is_some());
        assert!(index.from_details("epub", &named("Path of the Saintess: A Progression Fantasy Novel (Vol. 1)")).is_some());

        // Numbers only in the edited details, none in the titles.
        add(&library, "sha256:s1", "Saga of Ash", "Someone", "epub", 1, None);
        library
            .conn
            .execute("INSERT INTO metadata_overrides (book_id, field, value, updated_at) VALUES ('sha256:s1', 'series_index', '1', '2026-12-21T00:00:00Z')", [])
            .unwrap();
        let index = library.archive_index().unwrap();
        let ash = |n: Option<f64>| BookMetadata { title: Some("Saga of Ash".into()), authors: vec!["Someone".into()], series_index: n, ..Default::default() };
        assert_eq!(index.from_details("epub", &ash(Some(2.0))), None);
        assert!(index.from_details("epub", &ash(Some(1.0))).is_some());
        assert!(index.from_details("epub", &ash(None)).is_some(), "no number on one side: still the same book");
        // A half volume set as 1.5 isn't Book 1, though its title reads "Book 1".
        let half = BookMetadata { title: Some("Saga of Ash (Book 1.5)".into()), ..ash(Some(1.5)) };
        assert_eq!(index.from_details("epub", &half), None);
        // A number only in the file's name keeps it apart too.
        assert_eq!(index.from_details_named("epub", &ash(None), "Saga of Ash (Book 3) (Someone).epub"), None);

        // Two volumes in one import aren't held as copies of each other.
        let mut index = library.archive_index().unwrap();
        let first = named("Path of the Saintess: A Progression Fantasy Novel (Volume II)");
        assert_eq!(index.from_details("epub", &first), None);
        index.add("sha256:v2", "epub", &first, first.title.as_deref().unwrap());
        assert_eq!(index.from_details("epub", &named("Path of the Saintess: A Progression Fantasy Novel (Volume III)")), None);
        // And Kobo's list goes by the same numbers.
        assert!(index.from_title(false, "Path of the Saintess: A Progression Fantasy Novel (Volume V)", author, None).is_none());
        assert!(index.from_title(false, "Path of the Saintess: A Progression Fantasy Novel (Volume I)", author, None).is_some());
    }

    #[test]
    fn a_second_copy_in_one_import_is_caught_and_a_failed_one_forgotten() {
        let (_d, library) = library();
        let mut index = library.archive_index().unwrap();
        let details = BookMetadata { title: Some("Dawn".into()), authors: vec!["Octavia E. Butler".into()], ..Default::default() };
        assert_eq!(index.from_details("epub", &details), None);
        index.add("sha256:new", "epub", &details, "Dawn");
        let found = index.from_details("azw3", &details).unwrap();
        assert!(found.book_id == "sha256:new" && index.is_pending("sha256:new"));
        index.forget_pending("sha256:new");
        assert_eq!(index.from_details("azw3", &details), None);
        // Once in, it stays in the lookup but is no longer taken on trust.
        index.add("sha256:in", "epub", &details, "Dawn");
        index.settle("sha256:in");
        assert!(!index.is_pending("sha256:in") && index.from_details("epub", &details).is_some());
        // A book taken out since the lookup was built no longer counts.
        add(&library, "sha256:gg", "Kindred", "Octavia E. Butler", "epub", 1, None);
        let mut index = library.archive_index().unwrap();
        let kindred = BookMetadata { title: Some("Kindred".into()), authors: vec!["Octavia Butler".into()], ..Default::default() };
        assert!(index.from_details("epub", &kindred).is_some());
        index.remove("sha256:gg");
        assert_eq!(index.from_details("epub", &kindred), None);
    }

    #[test]
    fn replies_are_read() {
        assert_eq!(
            hex_from_hash_reply("213 SHA-256 0-49 A2C5E2F0D1B3C4D5E6F708192A3B4C5D6E7F8091A2B3C4D5E6F708192A3B4C5D a.epub").as_deref(),
            Some("a2c5e2f0d1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d")
        );
        assert_eq!(hex_from_hash_reply("213 MD5 0-49 abc a.epub"), None);
        assert!(hex_from_sha256sum("a2c5e2f0d1b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708192a3b4c5d  /home/x/a b.epub\n").is_some());
        assert_eq!(hex_from_sha256sum("sha256sum: not found"), None);
        assert_eq!(shell_quote("/a/it's.epub"), r"'/a/it'\''s.epub'");
    }
}
