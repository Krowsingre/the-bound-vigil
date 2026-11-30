//! Archives of books (.zip, .rar, .7z) chosen to import (embre, 30
//! November). What's inside decides what comes in:
//! - book files: each is imported, however deep in folders;
//! - one book's own parts (an unpacked EPUB): that one book;
//! - only pictures: one comic, as a CBZ.
//!
//! Archives inside an archive are opened too. Nothing is written outside the
//! folder an archive is opened into, whatever names its entries carry.

use std::fs;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

use crate::error::{Error, Result};

/// The archives TBV opens on import.
pub const ARCHIVE_FORMATS: &[&str] = &["zip", "rar", "7z"];

/// How deep archives inside archives are opened.
const DEEPEST: usize = 3;

/// The most an archive may hold, so a broken or hostile one can't fill the disk.
const MOST_FILES: usize = 200_000;
const MOST_BYTES: u64 = 200 * 1024 * 1024 * 1024;

/// Pictures that make a comic's pages.
const PICTURES: &[&str] = &["jpg", "jpeg", "png", "gif", "webp"];

fn extension(path: &Path) -> Option<String> {
    path.extension().map(|e| e.to_string_lossy().to_ascii_lowercase())
}

/// Whether this is an archive TBV opens (by its name).
pub fn is_archive(path: &Path) -> bool {
    path.is_file() && extension(path).is_some_and(|e| ARCHIVE_FORMATS.contains(&e.as_str()))
}

/// What came of the archives among some chosen files and folders.
#[derive(Debug, Default)]
pub struct Opened {
    /// The sources to look through for books: the chosen ones, with each
    /// archive replaced by what it held.
    pub sources: Vec<PathBuf>,
    /// Archives that couldn't be opened, and why.
    pub problems: Vec<(PathBuf, String)>,
    /// Whether any archive was opened (into `into`).
    pub any: bool,
}

/// Opens the archives among `chosen` (and inside chosen folders) into
/// folders under `into`, which the caller deletes once the books are in.
pub fn open_archives(chosen: Vec<PathBuf>, into: &Path) -> Opened {
    let mut opened = Opened::default();
    let mut count = 0usize;
    for source in chosen {
        if is_archive(&source) {
            open_one(&source, into, 0, &mut count, &mut opened);
        } else {
            if source.is_dir() {
                for archive in archives_in(&source) {
                    open_one(&archive, into, 0, &mut count, &mut opened);
                }
            }
            opened.sources.push(source);
        }
    }
    opened
}

fn open_one(archive: &Path, into: &Path, depth: usize, count: &mut usize, opened: &mut Opened) {
    *count += 1;
    let folder = into.join(format!("{}", count));
    let unpacked = fs::create_dir_all(&folder).map_err(Error::from).and_then(|()| unpack(archive, &folder));
    if let Err(e) = unpacked {
        let _ = fs::remove_dir_all(&folder);
        opened.problems.push((archive.to_path_buf(), e.to_string()));
        return;
    }
    opened.any = true;
    // Archives inside, opened in turn, then taken out so they aren't looked at as books.
    if depth < DEEPEST {
        for inner in archives_in(&folder) {
            open_one(&inner, into, depth + 1, count, opened);
            let _ = fs::remove_file(&inner);
        }
    }
    let name = archive.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_else(|| "Comic".into());
    match comic_from(&folder, &name) {
        Some(comic) => opened.sources.push(comic),
        None => opened.sources.push(folder),
    }
}

/// The archives in a folder, however deep.
fn archives_in(dir: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut walk = vec![dir.to_path_buf()];
    while let Some(dir) = walk.pop() {
        let Ok(entries) = fs::read_dir(&dir) else { continue };
        for entry in entries.flatten() {
            let path = entry.path();
            let hidden = entry.file_name().to_string_lossy().starts_with('.');
            match entry.file_type() {
                Ok(t) if t.is_dir() && !hidden && !crate::epub::is_epub_folder(&path) => walk.push(path),
                Ok(t) if t.is_file() && !hidden && is_archive(&path) => found.push(path),
                _ => {}
            }
        }
    }
    found.sort();
    found
}

/// A folder holding only pictures (and nothing TBV reads as a book) is one
/// comic: its pictures are packed, in order, into `<name>.cbz` beside it.
fn comic_from(folder: &Path, name: &str) -> Option<PathBuf> {
    if crate::epub::is_epub_folder(folder) {
        return None;
    }
    let mut pictures = Vec::new();
    let mut walk = vec![folder.to_path_buf()];
    while let Some(dir) = walk.pop() {
        for entry in fs::read_dir(&dir).ok()?.flatten() {
            let path = entry.path();
            let file_name = entry.file_name().to_string_lossy().to_string();
            if file_name.starts_with('.') || file_name.eq_ignore_ascii_case("__MACOSX") {
                continue;
            }
            match entry.file_type() {
                Ok(t) if t.is_dir() => {
                    if crate::epub::is_epub_folder(&path) {
                        return None;
                    }
                    walk.push(path);
                }
                Ok(t) if t.is_file() => match extension(&path) {
                    Some(e) if PICTURES.contains(&e.as_str()) => pictures.push(path),
                    Some(e) if crate::library::SUPPORTED_FORMATS.contains(&e.as_str()) => return None,
                    Some(e) if e == "xml" && file_name.eq_ignore_ascii_case("comicinfo.xml") => pictures.push(path),
                    _ => {}
                },
                _ => {}
            }
        }
    }
    if !pictures.iter().any(|p| extension(p).is_some_and(|e| PICTURES.contains(&e.as_str()))) {
        return None;
    }
    let relative = |p: &PathBuf| p.strip_prefix(folder).unwrap_or(p).to_string_lossy().replace('\\', "/");
    pictures.sort_by(|a, b| crate::formats::natural_cmp(&relative(a), &relative(b)));
    // In a folder of its own, so two archives with the same name don't meet.
    let home = folder.with_extension("comic");
    let comic = home.join(format!("{}.cbz", safe_name(name)));
    let made = (|| -> Result<()> {
        fs::create_dir_all(&home)?;
        let mut zip = zip::ZipWriter::new(fs::File::create(&comic)?);
        let stored = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored).large_file(true);
        for picture in &pictures {
            zip.start_file(relative(picture), stored).map_err(|e| Error::BadBook(e.to_string()))?;
            std::io::copy(&mut fs::File::open(picture)?, &mut zip)?;
        }
        zip.finish().map_err(|e| Error::BadBook(e.to_string()))?;
        Ok(())
    })();
    match made {
        Ok(()) => {
            let _ = fs::remove_dir_all(folder);
            Some(comic)
        }
        Err(_) => {
            let _ = fs::remove_dir_all(&home);
            None
        }
    }
}

/// A file name with nothing a file system would refuse.
fn safe_name(name: &str) -> String {
    let cleaned: String = name.chars().map(|c| if c.is_control() || r#"<>:"/\|?*"#.contains(c) { '_' } else { c }).collect();
    let cleaned = cleaned.trim().trim_end_matches('.').to_string();
    if cleaned.is_empty() { "Comic".into() } else { cleaned }
}

/// Where an entry goes inside `folder`, or None when its name would lead
/// outside it (or is empty).
fn inside(folder: &Path, name: &str) -> Option<PathBuf> {
    let mut path = folder.to_path_buf();
    let mut any = false;
    for part in Path::new(&name.replace('\\', "/")).components() {
        match part {
            Component::Normal(p) => {
                path.push(p);
                any = true;
            }
            Component::CurDir => {}
            _ => return None,
        }
    }
    any.then_some(path)
}

/// Copies one entry out, keeping count against the limits.
fn write_entry(path: &Path, from: &mut dyn Read, files: &mut usize, bytes: &mut u64) -> Result<()> {
    *files += 1;
    if *files > MOST_FILES {
        return Err(Error::BadBook("this archive holds too many files".into()));
    }
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let mut out = fs::File::create(path)?;
    let mut buffer = vec![0u8; 256 * 1024];
    loop {
        let n = from.read(&mut buffer)?;
        if n == 0 {
            break;
        }
        *bytes += n as u64;
        if *bytes > MOST_BYTES {
            return Err(Error::BadBook("this archive is too big to open".into()));
        }
        out.write_all(&buffer[..n])?;
    }
    Ok(())
}

/// Unpacks an archive into `folder`.
pub fn unpack(archive: &Path, folder: &Path) -> Result<()> {
    match extension(archive).as_deref() {
        Some("zip") => unpack_zip(archive, folder),
        Some("rar") => unpack_rar(archive, folder),
        Some("7z") => unpack_7z(archive, folder),
        _ => Err(Error::Unsuitable("TBV doesn't open this kind of archive.".into())),
    }
}

fn zip_problem(e: zip::result::ZipError) -> Error {
    match e {
        zip::result::ZipError::UnsupportedArchive(why) if why.contains("ncrypt") || why.contains("assword") => {
            Error::BadBook("this zip is locked with a password".into())
        }
        e => Error::BadBook(format!("this zip couldn't be opened ({e})")),
    }
}

fn unpack_zip(archive: &Path, folder: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(archive)?).map_err(zip_problem)?;
    let (mut files, mut bytes) = (0, 0);
    for i in 0..zip.len() {
        let mut entry = zip.by_index(i).map_err(zip_problem)?;
        if entry.is_dir() {
            continue;
        }
        let Some(path) = inside(folder, entry.name()) else { continue };
        write_entry(&path, &mut entry, &mut files, &mut bytes)?;
    }
    Ok(())
}

fn rar_problem(e: unrar::error::UnrarError) -> Error {
    Error::BadBook(format!("this rar couldn't be opened ({e})"))
}

fn unpack_rar(archive: &Path, folder: &Path) -> Result<()> {
    let mut open = unrar::Archive::new(archive).open_for_processing().map_err(rar_problem)?;
    let (mut files, mut bytes) = (0, 0);
    while let Some(header) = open.read_header().map_err(rar_problem)? {
        let entry = header.entry();
        let target = entry.is_file().then(|| inside(folder, &entry.filename.to_string_lossy())).flatten();
        open = match target {
            Some(path) => {
                let (data, rest) = header.read().map_err(rar_problem)?;
                write_entry(&path, &mut data.as_slice(), &mut files, &mut bytes)?;
                rest
            }
            None => header.skip().map_err(rar_problem)?,
        };
    }
    Ok(())
}

fn unpack_7z(archive: &Path, folder: &Path) -> Result<()> {
    let problem = |e: sevenz_rust2::Error| Error::BadBook(format!("this 7z couldn't be opened ({e})"));
    let (mut files, mut bytes) = (0, 0);
    let mut failed: Option<Error> = None;
    sevenz_rust2::decompress_file_with_extract_fn(archive, folder, |entry, reader, _| {
        if entry.is_directory() {
            return Ok(true);
        }
        let Some(path) = inside(folder, entry.name()) else { return Ok(true) };
        match write_entry(&path, reader, &mut files, &mut bytes) {
            Ok(()) => Ok(true),
            Err(e) => {
                failed = Some(e);
                Ok(false)
            }
        }
    })
    .map_err(problem)?;
    match failed {
        Some(e) => Err(e),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn zip_of(path: &Path, files: &[(&str, &[u8])]) {
        let mut zip = zip::ZipWriter::new(fs::File::create(path).unwrap());
        let options = zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Stored);
        for (name, data) in files {
            zip.start_file(*name, options).unwrap();
            zip.write_all(data).unwrap();
        }
        zip.finish().unwrap();
    }

    fn files_under(dir: &Path) -> Vec<String> {
        let mut out = Vec::new();
        let mut walk = vec![dir.to_path_buf()];
        while let Some(d) = walk.pop() {
            for e in fs::read_dir(&d).unwrap().flatten() {
                if e.path().is_dir() {
                    walk.push(e.path());
                } else {
                    out.push(e.path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/"));
                }
            }
        }
        out.sort();
        out
    }

    #[test]
    fn a_zip_of_books_opens_to_its_books_with_nested_archives() {
        let dir = tempfile::tempdir().unwrap();
        let inner = dir.path().join("inner.zip");
        zip_of(&inner, &[("Third.epub", b"c")]);
        let outer = dir.path().join("Books.zip");
        let inner_bytes = fs::read(&inner).unwrap();
        zip_of(&outer, &[("Series/First.epub", b"a"), ("Second.pdf", b"b"), ("more/inner.zip", &inner_bytes), ("../escape.epub", b"x")]);
        let into = dir.path().join("open");
        let opened = open_archives(vec![outer], &into);
        assert!(opened.problems.is_empty(), "{:?}", opened.problems);
        assert!(opened.any);
        let books = crate::library::find_book_files(&opened.sources, &dir.path().join("library"));
        let mut names: Vec<String> = books.iter().map(|b| b.file_name().unwrap().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["First.epub", "Second.pdf", "Third.epub"]);
        assert!(!dir.path().join("escape.epub").exists() && !into.join("escape.epub").exists(), "nothing lands outside");
        assert!(files_under(&into).iter().all(|f| !f.ends_with(".zip")), "inner archives are taken out once opened");
    }

    #[test]
    fn an_unpacked_epub_is_one_book() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("Book.zip");
        zip_of(
            &archive,
            &[
                ("mimetype", b"application/epub+zip"),
                ("META-INF/container.xml", br#"<?xml version="1.0"?><container xmlns="urn:oasis:names:tc:opendocument:xmlns:container" version="1.0"><rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>"#),
                ("OEBPS/content.opf", b"<package/>"),
                ("OEBPS/cover.jpg", b"jpg"),
            ],
        );
        let opened = open_archives(vec![archive], &dir.path().join("open"));
        let books = crate::library::find_book_files(&opened.sources, &dir.path().join("library"));
        assert_eq!(books.len(), 1);
        assert!(crate::epub::is_epub_folder(&books[0]));
    }

    #[test]
    fn pictures_only_make_one_comic_in_page_order() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("Issue 1.zip");
        zip_of(&archive, &[("p10.png", b"10"), ("p2.png", b"2"), ("p1.jpg", b"1"), ("readme.txt.nfo", b"x")]);
        let opened = open_archives(vec![archive], &dir.path().join("open"));
        assert_eq!(opened.sources.len(), 1);
        let comic = &opened.sources[0];
        assert_eq!(comic.file_name().unwrap(), "Issue 1.cbz");
        let mut zip = zip::ZipArchive::new(fs::File::open(comic).unwrap()).unwrap();
        let names: Vec<String> = (0..zip.len()).map(|i| zip.by_index(i).unwrap().name().to_string()).collect();
        assert_eq!(names, ["p1.jpg", "p2.png", "p10.png"]);
    }

    #[test]
    fn comics_with_the_same_name_both_come_in() {
        let dir = tempfile::tempdir().unwrap();
        for volume in ["Volume A", "Volume B"] {
            fs::create_dir_all(dir.path().join(volume)).unwrap();
            zip_of(&dir.path().join(volume).join("Issue.zip"), &[("p1.png", volume.as_bytes())]);
        }
        let opened = open_archives(vec![dir.path().join("Volume A/Issue.zip"), dir.path().join("Volume B/Issue.zip")], &dir.path().join("open"));
        assert_eq!(opened.sources.len(), 2);
        assert_ne!(opened.sources[0], opened.sources[1]);
        let page = |comic: &Path| {
            let mut zip = zip::ZipArchive::new(fs::File::open(comic).unwrap()).unwrap();
            let mut text = String::new();
            zip.by_index(0).unwrap().read_to_string(&mut text).unwrap();
            text
        };
        assert_eq!([page(&opened.sources[0]), page(&opened.sources[1])], ["Volume A", "Volume B"]);
    }

    #[test]
    fn a_rar_of_books_opens() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("Books.rar");
        fs::write(&archive, crate::formats::comic::tests::sample_rar(&[("One.epub", b"1"), ("Two.mobi", b"2")])).unwrap();
        let opened = open_archives(vec![archive], &dir.path().join("open"));
        assert!(opened.problems.is_empty(), "{:?}", opened.problems);
        let books = crate::library::find_book_files(&opened.sources, &dir.path().join("library"));
        assert_eq!(books.len(), 2);
    }

    #[test]
    fn a_7z_of_books_opens() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("Books.7z");
        fs::write(&archive, SEVEN_ZIP_TWO_BOOKS).unwrap();
        let opened = open_archives(vec![archive], &dir.path().join("open"));
        assert!(opened.problems.is_empty(), "{:?}", opened.problems);
        let books = crate::library::find_book_files(&opened.sources, &dir.path().join("library"));
        let mut names: Vec<String> = books.iter().map(|b| b.file_name().unwrap().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["One.epub", "Two.pdf"]);
    }

    #[test]
    fn a_broken_archive_is_a_problem_not_a_book() {
        let dir = tempfile::tempdir().unwrap();
        let archive = dir.path().join("Broken.zip");
        fs::write(&archive, b"not a zip").unwrap();
        let opened = open_archives(vec![archive.clone()], &dir.path().join("open"));
        assert!(opened.sources.is_empty());
        assert_eq!(opened.problems.len(), 1);
        assert_eq!(opened.problems[0].0, archive);
    }

    #[test]
    fn archives_in_a_chosen_folder_are_opened_too() {
        let dir = tempfile::tempdir().unwrap();
        let chosen = dir.path().join("Downloads");
        fs::create_dir_all(&chosen).unwrap();
        fs::write(chosen.join("Loose.epub"), b"a").unwrap();
        zip_of(&chosen.join("Pack.zip"), &[("Packed.epub", b"b")]);
        let opened = open_archives(vec![chosen], &dir.path().join("open"));
        let books = crate::library::find_book_files(&opened.sources, &dir.path().join("library"));
        let mut names: Vec<String> = books.iter().map(|b| b.file_name().unwrap().to_string_lossy().into_owned()).collect();
        names.sort();
        assert_eq!(names, ["Loose.epub", "Packed.epub"]);
    }

    /// A 7z holding One.epub ("1") and Two.pdf ("2"), LZMA2, made with sevenz-rust2.
    const SEVEN_ZIP_TWO_BOOKS: &[u8] = include_bytes!("../tests/fixtures/two-books.7z");
}
