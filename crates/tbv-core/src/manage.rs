//! Looking after the library's books: your own tags, deleting a book,
//! removing the copy on this device when the cloud has one, and finding
//! books that look like the same book twice.

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::Path;

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::error::{Error, Result};
use crate::home::{book_from_row, BOOK_COLUMNS, BOOK_FROM};
use crate::library::Library;
use crate::model::{BookId, BookPreview};
use crate::time::now_utc;

/// A book TBV remembers as deleted (Attune › Library › Deleted books).
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletedBook {
    pub id: String,
    pub title: String,
    pub authors: Vec<String>,
    pub format: String,
    pub deleted_at: String,
    /// Whole days left in the bin before it's deleted for good.
    pub days_left: u32,
}

/// How long a deleted book waits in the bin (embre, 28 November).
pub const BIN_DAYS: i64 = 15;

const MAX_TAG_CHARS: usize = 40;
const MAX_TAGS: usize = 50;
const DISMISSED: &str = "duplicates.dismissed";

/// A tag and how many books carry it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TagCount {
    pub name: String,
    pub count: u32,
}

/// Books that look like the same book.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateGroup {
    /// Stays the same for the same books, so a group marked "not duplicates" stays hidden.
    pub key: String,
    /// Why they look alike, in words.
    pub reason: String,
    pub books: Vec<DuplicateBook>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateBook {
    #[serde(flatten)]
    pub book: BookPreview,
    pub file_size: u64,
    pub notes: u32,
    /// The collections and shelves it's on, Up next included.
    pub collections: u32,
    /// The cover's width and height in pixels, when there is one.
    pub cover_size: Option<[u32; 2]>,
}

/// A cover picture's width and height, read from its header only.
fn cover_size(path: Option<&str>) -> Option<[u32; 2]> {
    image::image_dimensions(path?).ok().map(|(w, h)| [w, h])
}

fn clean_tag(tag: &str) -> Option<String> {
    let tag: String = tag.split_whitespace().collect::<Vec<_>>().join(" ");
    let tag: String = tag.chars().take(MAX_TAG_CHARS).collect();
    (!tag.is_empty()).then_some(tag)
}

/// A title as it compares with others: lowercase, letters and digits only,
/// without a leading article or a subtitle.
/** Which books can be copies of each other: audio, documents and ebooks each only among themselves. */
pub(crate) fn duplicate_kind(format: &str) -> &'static str {
    let format = format.to_ascii_lowercase();
    if crate::audio::is_audio(&format) {
        "audio"
    } else if crate::home::DOCUMENT_FORMATS.contains(&format.as_str()) {
        "document"
    } else {
        "text"
    }
}

pub(crate) fn title_key(title: &str) -> String {
    let main = title.split([':', '(', '[']).next().unwrap_or(title);
    let words: Vec<String> = main
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    let skip = usize::from(words.len() > 1 && matches!(words[0].as_str(), "the" | "a" | "an"));
    words[skip..].join(" ")
}

/// The number a title gives a book of a series: the main title's last word
/// ("Dark City Girls 3"), and, as `tagged`, one marked anywhere ("Book 2",
/// "Vol. 4", "#1").
pub(crate) struct TitleNumber {
    pub(crate) main: Option<u64>,
    pub(crate) tagged: Option<u64>,
}

pub(crate) fn title_number(title: &str) -> TitleNumber {
    let lower = title.to_lowercase();
    // The last word of the first part (before a colon or bracket) that ends
    // in a number: "Dark City Girls 3", or "Hero of Another World: Summoner
    // of Legend 3" when the first part has none (embre, 10 December).
    let unbracketed = strip_bracket_tags(&lower);
    let main = unbracketed
        .split(':')
        .find_map(|part| part.split(|c: char| !c.is_alphanumeric()).rfind(|w| !w.is_empty()).and_then(|w| w.parse().ok()));
    let words: Vec<&str> = lower.split(|c: char| !c.is_alphanumeric() && c != '#').filter(|w| !w.is_empty()).collect();
    let mut tagged = None;
    for (i, word) in words.iter().enumerate() {
        if let Some(n) = word.strip_prefix('#').and_then(|n| n.parse().ok()) {
            tagged = Some(n);
        } else if matches!(*word, "book" | "volume" | "vol" | "part" | "no" | "tome" | "episode") {
            let next = words.get(i + 1).map(|n| n.trim_start_matches('#'));
            if let Some(n) = next.and_then(|n| n.parse().ok()) {
                tagged = Some(n);
            } else if let Some(n) = next.filter(|_| *word != "no").and_then(roman) {
                // "Volume IV", "Book II" (embre, 21 December).
                tagged = Some(n);
            }
        }
    }
    TitleNumber { main, tagged: tagged.or(main) }
}

/// A Roman numeral ("iv", "xii"), lowercase, up to 399. Only read after a
/// word like "Volume", so "I" alone is never a number; D and M are left out
/// so words like "mix" or "dim" aren't read as numbers.
fn roman(word: &str) -> Option<u64> {
    if word.is_empty() || word.len() > 15 {
        return None;
    }
    let value = |c: char| match c {
        'i' => Some(1),
        'v' => Some(5),
        'x' => Some(10),
        'l' => Some(50),
        'c' => Some(100),
        _ => None,
    };
    let values: Option<Vec<u64>> = word.chars().map(value).collect();
    let values = values?;
    let mut total = 0;
    for (i, v) in values.iter().enumerate() {
        if values.get(i + 1).is_some_and(|next| next > v) {
            total -= *v as i64;
        } else {
            total += *v as i64;
        }
    }
    let total = u64::try_from(total).ok().filter(|t| (1..400).contains(t))?;
    // Only a numeral written the usual way: "iiii" or "ic" isn't one.
    (to_roman(total) == word).then_some(total)
}

fn to_roman(mut n: u64) -> String {
    const PARTS: [(u64, &str); 9] = [(100, "c"), (90, "xc"), (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")];
    let mut out = String::new();
    for (v, s) in PARTS {
        while n >= v {
            out.push_str(s);
            n -= v;
        }
    }
    out
}

/// A title without the bracketed tags at its end: "Mort (Discworld #4)",
/// "Dune [eBook]", "Saga (The Second Son Saga) (Unabridged)".
pub(crate) fn strip_bracket_tags(title: &str) -> String {
    let mut out = title.trim().to_string();
    loop {
        let trimmed = out.trim_end();
        let (open, close) = match trimmed.chars().last() {
            Some(')') => ('(', ')'),
            Some(']') => ('[', ']'),
            _ => break,
        };
        // The matching opening bracket of the last group.
        let mut depth = 0;
        let mut start = None;
        for (i, c) in trimmed.char_indices().rev() {
            if c == close {
                depth += 1;
            } else if c == open {
                depth -= 1;
                if depth == 0 {
                    start = Some(i);
                    break;
                }
            }
        }
        match start {
            // A title that is only a bracket keeps it.
            Some(0) | None => break,
            Some(i) => out = trimmed[..i].trim_end().to_string(),
        }
    }
    out
}

/// Words at the end of a title that don't change which book it is.
const TITLE_NOISE: &[&[&str]] = &[
    &["a", "novel"],
    &["unabridged"],
    &["abridged"],
    &["audiobook"],
    &["ebook"],
    &["deluxe", "edition"],
    &["special", "edition"],
    &["anniversary", "edition"],
    &["collector", "s", "edition"],
    &["collectors", "edition"],
    &["illustrated", "edition"],
    &["revised", "edition"],
    &["expanded", "edition"],
];

/// The whole title as it compares with others (embre, 10 December: "compare
/// the whole title"): lowercase, letters and digits only, without a leading
/// article, bracketed tags at its end ("(Discworld #4)", "(Unabridged)") or
/// edition words ("A Novel", "Deluxe Edition"). The subtitle counts.
pub(crate) fn whole_title_key(title: &str) -> String {
    let base = strip_bracket_tags(&title.to_lowercase());
    let mut words: Vec<&str> = base.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect();
    loop {
        let before = words.len();
        for noise in TITLE_NOISE {
            if words.len() > noise.len() && words.ends_with(noise) {
                words.truncate(words.len() - noise.len());
                break;
            }
        }
        if words.len() == before {
            break;
        }
    }
    let skip = usize::from(words.len() > 1 && matches!(words[0], "the" | "a" | "an"));
    words[skip..].join(" ")
}

/// The whole-title keys of each colon-separated beginning of a title:
/// "Born to Rule: Rise of a Second Son 4: A Kingdom…" gives "born to rule",
/// "born to rule rise of a second son 4", and the whole. Lets a listing that
/// leaves off a marketing subtitle still find the book, as a weaker match.
pub(crate) fn title_beginnings(title: &str) -> Vec<String> {
    let base = strip_bracket_tags(title);
    let mut out: Vec<String> = Vec::new();
    for (i, c) in base.char_indices() {
        if c == ':' {
            let key = whole_title_key(&base[..i]);
            if !key.is_empty() && out.last() != Some(&key) {
                out.push(key);
            }
        }
    }
    let whole = whole_title_key(&base);
    if !whole.is_empty() && out.last() != Some(&whole) {
        out.push(whole);
    }
    out
}

/// The number a title gives its book, when it gives one: marked ("Book 4",
/// "#4", "Vol. 4") or ending a part ("Summoner of Legend 3").
pub(crate) fn number_of_title(title: &str) -> Option<u64> {
    let n = title_number(title);
    n.tagged.or(n.main)
}

/// Whether two titles name different books of a series by their numbers:
/// "Dark City Girls" and "Dark City Girls 3", or "Saga: Book 2" and
/// "Saga: Book 3". A number only one of them marks in brackets ("(Discworld
/// #1)") doesn't count.
pub(crate) fn numbered_apart(a: &str, b: &str) -> bool {
    let (a, b) = (title_number(a), title_number(b));
    a.main != b.main || matches!((a.tagged, b.tagged), (Some(x), Some(y)) if x != y)
}

/// The first author's surname, as it compares with others: from their
/// "Sorted as" (author_names.rs), so "Le Guin, Ursula", "Ursula K. Le Guin"
/// and a pen name set as the same person all compare alike.
pub(crate) fn author_key(authors: &[String]) -> String {
    let first = authors.first().map(String::as_str).unwrap_or_default();
    if first.trim().is_empty() {
        return String::new();
    }
    let sorted = crate::author_names::sort_name(first);
    sorted
        .split(',')
        .next()
        .unwrap_or_default()
        .chars()
        .filter(|c| c.is_alphanumeric())
        .collect::<String>()
        .to_lowercase()
}

/// Device setting: TBV's own copies of books gone from the library that
/// couldn't be erased yet (a JSON list of paths).
const LEFTOVER_COPIES: &str = "files.leftover_copies";

/// Removes a copy of a book from this device. Already gone is fine; any
/// other failure is said plainly, with the reason Windows gave.
fn remove_copy(copy: &std::path::Path) -> Result<()> {
    match fs::remove_file(copy) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(e) => Err(Error::Unsuitable(format!("TBV couldn't delete the downloaded file, so it's still on this device ({e}). Close any program using it and try again."))),
    }
}

impl Library {
    /// Every tag in the library, A to Z, with how many books have it.
    pub fn all_tags(&self) -> Result<Vec<TagCount>> {
        let mut statement = self.conn.prepare(
            "SELECT t.tag, COUNT(*) FROM book_tags t JOIN books b ON b.id = t.book_id
             WHERE t.removed_at IS NULL AND b.deleted_at IS NULL
             GROUP BY t.tag ORDER BY t.tag COLLATE NOCASE",
        )?;
        let rows = statement.query_map([], |r| {
            Ok(TagCount {
                name: r.get(0)?,
                count: r.get(1)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The spelling already used for a tag, so "gothic" joins "Gothic".
    fn tag_spelling(&self, tag: &str) -> Result<String> {
        Ok(self
            .conn
            .query_row(
                "SELECT tag FROM book_tags WHERE lower(tag) = lower(?1) AND removed_at IS NULL
                 GROUP BY tag ORDER BY COUNT(*) DESC LIMIT 1",
                params![tag],
                |r| r.get(0),
            )
            .optional()?
            .unwrap_or_else(|| tag.to_string()))
    }

    fn book_exists(&self, book_id: &str) -> Result<bool> {
        Ok(self
            .conn
            .query_row(
                "SELECT 1 FROM books WHERE id = ?1 AND deleted_at IS NULL",
                params![book_id],
                |_| Ok(()),
            )
            .optional()?
            .is_some())
    }

    /// Gives books a tag. Books that have it already are left alone.
    pub fn add_tag(&self, book_ids: &[BookId], tag: &str) -> Result<String> {
        let tag = clean_tag(tag).ok_or_else(|| Error::Unsuitable("type a tag first".into()))?;
        let tag = self.tag_spelling(&tag)?;
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for id in book_ids {
            if !self.book_exists(id)? {
                continue;
            }
            let count: i64 = tx.query_row(
                "SELECT COUNT(*) FROM book_tags WHERE book_id = ?1 AND removed_at IS NULL",
                params![id],
                |r| r.get(0),
            )?;
            if count as usize >= MAX_TAGS {
                continue;
            }
            // The same tag in another case is the same tag.
            let has: bool = tx
                .query_row(
                    "SELECT 1 FROM book_tags WHERE book_id = ?1 AND lower(tag) = lower(?2) AND removed_at IS NULL",
                    params![id, tag],
                    |_| Ok(()),
                )
                .optional()?
                .is_some();
            if has {
                continue;
            }
            tx.execute(
                "INSERT INTO book_tags (book_id, tag, added_at, updated_at) VALUES (?1, ?2, ?3, ?3)
                 ON CONFLICT(book_id, tag) DO UPDATE SET removed_at = NULL, added_at = excluded.added_at, updated_at = excluded.updated_at",
                params![id, tag, now],
            )?;
        }
        tx.commit()?;
        Ok(tag)
    }

    /// Takes a tag off books, whatever its case.
    pub fn remove_tag(&self, book_ids: &[BookId], tag: &str) -> Result<()> {
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for id in book_ids {
            tx.execute(
                "UPDATE book_tags SET removed_at = ?3, updated_at = ?3
                 WHERE book_id = ?1 AND lower(tag) = lower(?2) AND removed_at IS NULL",
                params![id, tag.trim(), now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Makes a book's tags exactly these.
    pub fn set_book_tags(&self, book_id: &str, tags: &[String]) -> Result<Vec<String>> {
        if !self.book_exists(book_id)? {
            return Err(Error::Unsuitable(
                "This book is no longer in your library.".into(),
            ));
        }
        let wanted: Vec<String> = tags
            .iter()
            .filter_map(|t| clean_tag(t))
            .take(MAX_TAGS)
            .collect();
        let lower: HashSet<String> = wanted.iter().map(|t| t.to_lowercase()).collect();
        let current: Vec<String> = self
            .conn
            .prepare("SELECT tag FROM book_tags WHERE book_id = ?1 AND removed_at IS NULL")?
            .query_map(params![book_id], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let id = vec![book_id.to_string()];
        for tag in &current {
            if !lower.contains(&tag.to_lowercase()) {
                self.remove_tag(&id, tag)?;
            }
        }
        for tag in &wanted {
            self.add_tag(&id, tag)?;
        }
        self.book_tags(book_id)
    }

    pub fn book_tags(&self, book_id: &str) -> Result<Vec<String>> {
        Ok(self
            .conn
            .prepare("SELECT tag FROM book_tags WHERE book_id = ?1 AND removed_at IS NULL ORDER BY tag COLLATE NOCASE")?
            .query_map(params![book_id], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?)
    }

    /// The file TBV keeps for a book, if it's in TBV's own Library folder.
    pub(crate) fn own_copy(&self, book_id: &str) -> Result<Option<String>> {
        let path: Option<String> = self
            .conn
            .query_row(
                "SELECT path FROM local_files WHERE book_id = ?1",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        Ok(path.filter(|p| Path::new(p).starts_with(&self.paths.books_dir)))
    }

    /// Deletes a book for good, on every device. Its highlights and notes go
    /// with it, and its file and cover are erased from the cloud at the next
    /// sync. TBV's own copy on this device is removed; the file you imported
    /// it from is never touched.
    pub fn delete_book(&self, book_id: &str) -> Result<()> {
        if !self.book_exists(book_id)? {
            return Ok(());
        }
        // Copies kept with it are files of the same book, so they go too.
        let kept: Vec<String> = {
            let mut statement = self.conn.prepare("SELECT id FROM books WHERE same_as = ?1 AND deleted_at IS NULL")?;
            let rows = statement.query_map(params![book_id], |r| r.get(0))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        for id in kept {
            self.delete_book(&id)?;
        }
        let copy = self.own_copy(book_id)?;
        self.erase_from_cloud(book_id)?;
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE books SET deleted_at = ?2, forgotten_at = NULL WHERE id = ?1",
            params![book_id, now],
        )?;
        tx.execute(
            "UPDATE annotations SET deleted_at = ?2, updated_at = ?2 WHERE book_id = ?1 AND deleted_at IS NULL",
            params![book_id, now],
        )?;
        tx.execute(
            "UPDATE collection_books SET removed_at = ?2, updated_at = ?2 WHERE book_id = ?1 AND removed_at IS NULL",
            params![book_id, now],
        )?;
        tx.execute(
            "UPDATE book_tags SET removed_at = ?2, updated_at = ?2 WHERE book_id = ?1 AND removed_at IS NULL",
            params![book_id, now],
        )?;
        tx.execute(
            "UPDATE local_files SET path = NULL WHERE book_id = ?1",
            params![book_id],
        )?;
        tx.commit()?;
        if let Some(copy) = copy {
            self.erase_copy(&copy)?;
        }
        Ok(())
    }

    /// The books waiting in the bin, newest first, with the days each has left.
    pub fn deleted_books(&self) -> Result<Vec<DeletedBook>> {
        let mut statement = self.conn.prepare(
            "SELECT id, title, authors, format, binned_at FROM books
             WHERE deleted_at IS NOT NULL AND binned_at IS NOT NULL AND same_as IS NULL
             ORDER BY binned_at DESC, title COLLATE NOCASE",
        )?;
        let now = chrono::Utc::now();
        let rows = statement.query_map([], |r| {
            let authors: Option<String> = r.get(2)?;
            let binned: String = r.get(4)?;
            Ok(DeletedBook {
                id: r.get(0)?,
                title: r.get(1)?,
                authors: authors.and_then(|a| serde_json::from_str(&a).ok()).unwrap_or_default(),
                format: r.get(3)?,
                days_left: days_left(&binned, now),
                deleted_at: binned,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Puts a book in the bin, on every device (embre, 28 November): it leaves
    /// the library at once, but its file, cloud copy, notes, tags and
    /// collections wait for 15 days, when it's deleted for good, unless it's
    /// restored first. Copies kept with it go too.
    pub fn bin_book(&self, book_id: &str) -> Result<()> {
        if !self.book_exists(book_id)? {
            return Ok(());
        }
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        tx.execute(
            "UPDATE books SET deleted_at = ?2, binned_at = ?2, forgotten_at = NULL
             WHERE (id = ?1 OR (same_as = ?1 AND deleted_at IS NULL))",
            params![book_id, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Takes a book out of the bin, back into the library as it was.
    pub fn restore_binned(&self, book_id: &str) -> Result<()> {
        let binned: Option<String> = self
            .conn
            .query_row("SELECT binned_at FROM books WHERE id = ?1 AND binned_at IS NOT NULL", params![book_id], |r| r.get(0))
            .optional()?;
        let Some(binned) = binned else { return Ok(()) };
        self.conn.execute(
            "UPDATE books SET deleted_at = NULL, binned_at = NULL, forgotten_at = NULL
             WHERE id = ?1 OR (same_as = ?1 AND binned_at = ?2)",
            params![book_id, binned],
        )?;
        Ok(())
    }

    /// Deletes a book in the bin for good now (Delete now).
    pub fn delete_binned_now(&self, book_id: &str) -> Result<()> {
        let binned: Option<String> = self
            .conn
            .query_row("SELECT binned_at FROM books WHERE id = ?1 AND binned_at IS NOT NULL", params![book_id], |r| r.get(0))
            .optional()?;
        let Some(binned) = binned else { return Ok(()) };
        let kept: Vec<String> = {
            let mut statement = self.conn.prepare("SELECT id FROM books WHERE same_as = ?1 AND binned_at = ?2")?;
            let rows = statement.query_map(params![book_id, binned], |r| r.get(0))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        for id in kept.iter().map(String::as_str).chain([book_id]) {
            // Back in the library for a moment, so it's deleted the usual way.
            self.conn.execute("UPDATE books SET deleted_at = NULL, binned_at = NULL WHERE id = ?1", params![id])?;
            self.delete_book(id)?;
        }
        Ok(())
    }

    /// Deletes every book in the bin for good now (Delete all, embre 26
    /// December). Each goes the same way as Delete now, so TBV still knows
    /// it was deleted and Never re-import keeps leaving it out. How many went.
    pub fn delete_bin_all(&self) -> Result<usize> {
        let all: Vec<String> = {
            let mut statement = self.conn.prepare(
                "SELECT id FROM books WHERE deleted_at IS NOT NULL AND binned_at IS NOT NULL AND same_as IS NULL",
            )?;
            let rows = statement.query_map([], |r| r.get(0))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        for id in &all {
            self.delete_binned_now(id)?;
        }
        Ok(all.len())
    }

    /// Deletes for good every book that has waited its 15 days in the bin.
    /// Run each time TBV opens; how many went.
    pub fn empty_bin(&self) -> Result<usize> {
        let now = chrono::Utc::now();
        let due: Vec<String> = {
            let mut statement = self.conn.prepare("SELECT id, binned_at FROM books WHERE binned_at IS NOT NULL AND same_as IS NULL")?;
            let rows = statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            rows.collect::<std::result::Result<Vec<_>, _>>()?
                .into_iter()
                .filter(|(_, binned)| days_left(binned, now) == 0)
                .map(|(id, _)| id)
                .collect()
        };
        for id in &due {
            self.delete_binned_now(id)?;
        }
        Ok(due.len())
    }

    /// Forgets that a book was deleted, on every device: importing its file
    /// again is then a plain import, and what was deleted with it comes back.
    pub fn forget_deleted(&self, book_id: &str) -> Result<()> {
        self.conn.execute(
            "UPDATE books SET forgotten_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL AND forgotten_at IS NULL",
            params![book_id, now_utc()],
        )?;
        Ok(())
    }

    /// Forgets several deletions at once (Forget all / Forget shown). How many were forgotten.
    pub fn forget_deleted_many(&self, book_ids: &[String]) -> Result<usize> {
        let tx = self.conn.unchecked_transaction()?;
        let now = now_utc();
        let mut forgotten = 0;
        for id in book_ids {
            forgotten += tx.execute(
                "UPDATE books SET forgotten_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL AND forgotten_at IS NULL",
                params![id, now],
            )?;
        }
        tx.commit()?;
        Ok(forgotten)
    }

    /// The size of each book's copy on this device that removing its download
    /// would delete: TBV's own copy only, so a book kept in the user's own
    /// folder frees nothing (embre, 1 December: say the space truthfully).
    pub fn download_sizes(&self, book_ids: &[String]) -> Result<BTreeMap<String, u64>> {
        let mut sizes = BTreeMap::new();
        for id in book_ids {
            let bytes = match self.own_copy(id)? {
                Some(copy) => fs::metadata(copy).map(|m| m.len()).unwrap_or(0),
                None => 0,
            };
            sizes.insert(id.clone(), bytes);
        }
        Ok(sizes)
    }

    /// Whether a sync place is confirmed to hold the book's file: listed by
    /// the service, or uploaded by a synced folder's cloud app (or copied to
    /// a folder no cloud app keeps). Only copied there isn't enough.
    pub(crate) fn file_in_cloud(&self, book_id: &str) -> Result<bool> {
        let sql = format!("SELECT COALESCE((SELECT {} FROM books b WHERE b.id = ?1), 0)", crate::sync::holdings::IN_CLOUD);
        Ok(self.conn.query_row(&sql, params![book_id], |r| r.get(0))?)
    }

    /// Whether TBV has copied the book's file to a sync place, confirmed or not.
    fn file_copied(&self, book_id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM books b JOIN (SELECT path, uploaded_at FROM sync_files
                  UNION ALL SELECT path, uploaded_at FROM sync_files_also) sf
                ON sf.path = 'books/' || substr(b.id, 8, 16) || '.' || b.format AND sf.uploaded_at IS NOT NULL
              WHERE b.id = ?1)",
            params![book_id],
            |r| r.get(0),
        )?)
    }

    /// Removes the book's file from this device and keeps it in the library,
    /// to download again when it's next opened. Only when the cloud has it.
    pub fn remove_download(&self, book_id: &str) -> Result<()> {
        if self.setting(crate::reader::BACKUP_BOOK)?.as_deref() == Some(book_id) {
            return Err(Error::Unsuitable("This download is protected on this device.".into()));
        }
        if self.file_in_cloud(book_id)? && !self.copy_verified(book_id)? {
            return Err(Error::Unsuitable(
                "TBV hasn't been able to check the cloud copy of this book byte for byte yet, so this device's copy is kept. Try again when your sync place can be reached.".into(),
            ));
        }
        if !self.file_in_cloud(book_id)? {
            if self.file_copied(book_id)? {
                return Err(Error::Unsuitable(
                    "This book's file was copied to your sync place, but the place hasn't confirmed it has it yet (its cloud app may still be uploading it), so this device's copy is kept. Try again after the next sync.".into(),
                ));
            }
            return Err(Error::Unsuitable(
                "This book's file isn't in the cloud yet, so this device's copy is the only one. Turn on Sync book files and sync first.".into(),
            ));
        }
        // The file goes first: if it can't be removed (open in another
        // program, or no permission), the download stays and that's said.
        if let Some(copy) = self.own_copy(book_id)? {
            remove_copy(std::path::Path::new(&copy))?;
        }
        self.conn.execute(
            "UPDATE local_files SET path = NULL WHERE book_id = ?1",
            params![book_id],
        )?;
        Ok(())
    }

    /// Copies of books that are gone from the library but couldn't be
    /// erased at the time: tried again now. How many are still left.
    pub fn erase_leftover_copies(&self) -> Result<usize> {
        let left: Vec<String> = self.setting(LEFTOVER_COPIES)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        // A copy a book uses again (it was added back since) stays.
        let mut in_use = self.conn.prepare("SELECT 1 FROM local_files WHERE path = ?1")?;
        let mut kept = Vec::new();
        for path in left {
            if !in_use.exists(params![path])? && remove_copy(std::path::Path::new(&path)).is_err() {
                kept.push(path);
            }
        }
        drop(in_use);
        let left = kept;
        self.set_setting(LEFTOVER_COPIES, &serde_json::to_string(&left)?)?;
        Ok(left.len())
    }

    /// Erases TBV's own copy of a book that has left the library; one that
    /// can't be erased now is noted and tried again later, so it doesn't
    /// quietly stay on the disk.
    fn erase_copy(&self, copy: &str) -> Result<()> {
        if remove_copy(std::path::Path::new(copy)).is_err() {
            let mut left: Vec<String> = self.setting(LEFTOVER_COPIES)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
            let path = copy.to_string();
            if !left.contains(&path) {
                left.push(path);
            }
            self.set_setting(LEFTOVER_COPIES, &serde_json::to_string(&left)?)?;
        }
        Ok(())
    }

    /// Books that look like the same book: the same ISBN, or the same title
    /// and first author's surname. Groups marked as not duplicates are left out.
    pub fn find_duplicates(&self) -> Result<Vec<DuplicateGroup>> {
        let sql = format!(
            "{BOOK_COLUMNS},
                    COALESCE((SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'isbn'),
                             (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'isbn'), b.isbn) AS duplicate_isbn,
                    b.file_size AS duplicate_file_size,
                    (SELECT COUNT(*) FROM annotations a WHERE a.book_id = b.id AND a.deleted_at IS NULL) AS duplicate_annotations,
                    (SELECT COUNT(*) FROM collection_books c WHERE c.book_id = b.id AND c.removed_at IS NULL) AS duplicate_collections
             {BOOK_FROM} ORDER BY b.added_at"
        );
        let mut statement = self.conn.prepare(&sql)?;
        let rows = statement
            .query_map([], |r| {
                Ok((
                    book_from_row(r)?,
                    r.get::<_, Option<String>>("duplicate_isbn")?,
                    r.get::<_, i64>("duplicate_file_size")?,
                    r.get::<_, u32>("duplicate_annotations")?,
                    r.get::<_, u32>("duplicate_collections")?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;

        let mut by_isbn: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        let mut by_title: BTreeMap<String, Vec<usize>> = BTreeMap::new();
        for (i, (book, isbn, ..)) in rows.iter().enumerate() {
            // An audiobook and the ebook of the same title are a pair, not two copies.
            // A document (PDF, Word, text) is never a copy of an ebook either (embre, 19 November).
            let kind = duplicate_kind(&book.format);
            if let Some(isbn) = isbn
                .as_deref()
                .map(|s| {
                    s.chars()
                        .filter(char::is_ascii_alphanumeric)
                        .collect::<String>()
                })
                .filter(|s| s.len() >= 10)
            {
                by_isbn.entry(format!("{kind}|{isbn}")).or_default().push(i);
            }
            // The whole title, subtitle included: "Hero of Another World:
            // Summoner of Legend 2" and "… 3" aren't copies (embre, 10 December).
            let title = whole_title_key(&book.title);
            if !title.is_empty() {
                by_title
                    .entry(format!("{kind}|{title}|{}", author_key(&book.authors)))
                    .or_default()
                    .push(i);
            }
        }

        let dismissed: HashSet<String> = self
            .setting(DISMISSED)?
            .and_then(|s| serde_json::from_str::<Vec<String>>(&s).ok())
            .unwrap_or_default()
            .into_iter()
            .collect();
        let mut seen: HashSet<Vec<usize>> = HashSet::new();
        let mut groups = Vec::new();
        let candidates = by_isbn.into_values().map(|g| (g, "The same ISBN")).chain(
            by_title
                .into_values()
                .map(|g| (g, "The same title and author")),
        );
        // Books of one series that share a title apart from their number
        // aren't duplicates, so a group splits by number.
        let apart = |i: usize, j: usize| {
            let (a, b) = (&rows[i].0, &rows[j].0);
            numbered_apart(&a.title, &b.title)
                || matches!((a.series_index, b.series_index), (Some(x), Some(y)) if (x - y).abs() > 1e-6)
        };
        let candidates = candidates.flat_map(|(members, reason)| {
            let mut parts: Vec<Vec<usize>> = Vec::new();
            for i in members {
                match parts.iter_mut().find(|p| p.iter().all(|&j| !apart(i, j))) {
                    Some(part) => part.push(i),
                    None => parts.push(vec![i]),
                }
            }
            parts.into_iter().map(move |p| (p, reason))
        });
        for (members, reason) in candidates {
            if members.len() < 2 || !seen.insert(members.clone()) {
                continue;
            }
            let mut ids: Vec<&str> = members.iter().map(|&i| rows[i].0.id.as_str()).collect();
            ids.sort_unstable();
            let key = ids.join("+");
            if dismissed.contains(&key) {
                continue;
            }
            groups.push(DuplicateGroup {
                key,
                reason: reason.into(),
                books: members
                    .iter()
                    .map(|&i| DuplicateBook {
                        book: rows[i].0.clone(),
                        file_size: rows[i].2.max(0) as u64,
                        notes: rows[i].3,
                        collections: rows[i].4,
                        cover_size: cover_size(rows[i].0.cover_path.as_deref()),
                    })
                    .collect(),
            });
        }
        Ok(groups)
    }

    /// Gives every one of these books the largest cover any of them has.
    /// The cover is a copy, so it stays when the other books are deleted, and
    /// resetting a book's details brings back its own. Returns how many changed.
    pub fn share_best_cover(&self, book_ids: &[BookId]) -> Result<u32> {
        let covers = book_ids
            .iter()
            .map(|id| {
                let path = self.cover_of(id)?;
                let size = cover_size(path.as_deref());
                Ok((id, path, size))
            })
            .collect::<Result<Vec<_>>>()?;
        let area = |size: &Option<[u32; 2]>| size.map_or(0, |[w, h]| u64::from(w) * u64::from(h));
        let Some((_, Some(best_path), best_size)) = covers.iter().max_by_key(|(_, _, size)| area(size)).cloned() else {
            return Ok(0);
        };
        let picture = fs::read(&best_path)?;
        let mut changed = 0;
        for (id, path, size) in &covers {
            if path.as_deref() == Some(best_path.as_str()) || area(size) >= area(&best_size) {
                continue;
            }
            if self.replace_cover(id, &picture)? {
                changed += 1;
            }
        }
        Ok(changed)
    }

    /// Remembers that these books aren't duplicates, so they aren't shown again.
    pub fn dismiss_duplicates(&self, key: &str) -> Result<()> {
        let mut list: Vec<String> = self
            .setting(DISMISSED)?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        if !list.iter().any(|k| k == key) {
            list.push(key.to_string());
        }
        self.set_setting(DISMISSED, &serde_json::to_string(&list)?)
    }

    /// Before a copy of a book leaves in a duplicate clean-up, everything of
    /// yours on it moves to the copy that stays: highlights, notes and
    /// bookmarks, your place, status, rating, favourite, Up next, tags,
    /// collections and your own edits to its details (the kept copy's own
    /// win). Your marks belong to the book, not to one file of it. Places
    /// marked in another format keep their page, fraction and words, and say
    /// which format they came from.
    pub fn merge_reading_into(&self, keep: &str, from: &str) -> Result<()> {
        let from_title = self.book(from)?.map(|b| b.title).unwrap_or_default();
        self.marking(crate::marks::source::MERGE, &from_title, || self.merge_reading_here(keep, from))
    }

    fn merge_reading_here(&self, keep: &str, from: &str) -> Result<()> {
        if keep == from || !self.book_exists(keep)? || !self.book_exists(from)? {
            return Ok(());
        }
        struct Copy {
            format: String,
            status: String,
            progression: Option<f64>,
            resume: Option<String>,
            opened: Option<String>,
            rating: Option<u8>,
            finished: Option<String>,
        }
        let read = |id: &str| -> Result<Copy> {
            Ok(self.conn.query_row(
                "SELECT lower(format), status, total_progression, resume_locator, last_opened_at, rating, finished_at FROM books WHERE id = ?1",
                params![id],
                |r| {
                    Ok(Copy {
                        format: r.get(0)?,
                        status: r.get(1)?,
                        progression: r.get(2)?,
                        resume: r.get(3)?,
                        opened: r.get(4)?,
                        rating: r.get(5)?,
                        finished: r.get(6)?,
                    })
                },
            )?)
        };
        let (k, f) = (read(keep)?, read(from)?);
        let elsewhere = k.format != f.format;
        // A place from another format keeps what finds it there, and says where it came from.
        let carry = |locator: &str| -> String {
            if !elsewhere {
                return locator.to_string();
            }
            let Ok(mut place) = serde_json::from_str::<crate::model::ReaderLocator>(locator) else {
                return locator.to_string();
            };
            // The CFI only finds the place in that format's file; the reader checks.
            if place.format.is_none() {
                place.format = Some(f.format.clone());
            }
            serde_json::to_string(&place).unwrap_or_else(|_| locator.to_string())
        };
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;

        let marks: Vec<(String, String)> = {
            let mut statement = tx.prepare("SELECT id, locator FROM annotations WHERE book_id = ?1 AND deleted_at IS NULL")?;
            let rows = statement.query_map(params![from], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        for (id, locator) in marks {
            tx.execute(
                "UPDATE annotations SET book_id = ?2, locator = ?3, updated_at = ?4 WHERE id = ?1",
                params![id, keep, carry(&locator), now],
            )?;
        }

        // The most recently read copy's place is where you are.
        let later = f.opened.is_some() && (k.opened.is_none() || f.opened > k.opened);
        if later || (k.progression.unwrap_or(0.0) == 0.0 && f.progression.unwrap_or(0.0) > 0.0) {
            tx.execute(
                "UPDATE books SET total_progression = ?2, resume_locator = ?3, last_opened_at = COALESCE(?4, last_opened_at) WHERE id = ?1",
                params![keep, f.progression, f.resume.as_deref().map(carry), f.opened],
            )?;
        }
        let rank = |s: &str| match s {
            "read" => 2,
            "in_progress" => 1,
            _ => 0,
        };
        if rank(&f.status) > rank(&k.status) {
            tx.execute("UPDATE books SET status = ?2 WHERE id = ?1", params![keep, f.status])?;
        }
        let finished = match (&k.finished, &f.finished) {
            (Some(a), Some(b)) => Some(a.min(b).clone()),
            (a, b) => a.clone().or_else(|| b.clone()),
        };
        tx.execute(
            "UPDATE books SET rating = COALESCE(rating, ?2), finished_at = ?3,
                 favorite = MAX(favorite, (SELECT favorite FROM books WHERE id = ?4)),
                 want_to_read = MAX(want_to_read, (SELECT want_to_read FROM books WHERE id = ?4)),
                 phone_wanted = MAX(phone_wanted, (SELECT phone_wanted FROM books WHERE id = ?4))
             WHERE id = ?1",
            params![keep, f.rating, finished, from],
        )?;

        tx.execute(
            "INSERT INTO book_tags (book_id, tag, added_at, updated_at)
             SELECT ?1, tag, ?3, ?3 FROM book_tags t WHERE t.book_id = ?2 AND t.removed_at IS NULL
                 AND NOT EXISTS (SELECT 1 FROM book_tags k WHERE k.book_id = ?1 AND lower(k.tag) = lower(t.tag) AND k.removed_at IS NULL)
             ON CONFLICT(book_id, tag) DO UPDATE SET removed_at = NULL, added_at = excluded.added_at, updated_at = excluded.updated_at",
            params![keep, from, now],
        )?;
        tx.execute(
            "INSERT INTO collection_books (collection_id, book_id, added_at, updated_at, position)
             SELECT collection_id, ?1, added_at, ?3, position FROM collection_books WHERE book_id = ?2 AND removed_at IS NULL
             ON CONFLICT(collection_id, book_id) DO UPDATE SET
                 updated_at = CASE WHEN removed_at IS NULL THEN updated_at ELSE excluded.updated_at END,
                 removed_at = NULL",
            params![keep, from, now],
        )?;
        tx.execute(
            "INSERT OR IGNORE INTO metadata_overrides (book_id, field, value, updated_at)
             SELECT ?1, field, value, ?3 FROM metadata_overrides WHERE book_id = ?2",
            params![keep, from, now],
        )?;
        // An audiobook read along with the copy that goes now goes with the one that stays.
        tx.execute(
            "UPDATE audiobooks SET ebook_id = ?1, updated_at = ?3 WHERE ebook_id = ?2",
            params![keep, from, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Makes `others` more files of `main`: their notes, highlights and
    /// places move to it, and they stop being listed on their own.
    pub fn keep_together(&self, main: &str, others: &[BookId]) -> Result<()> {
        if !self.book_exists(main)? {
            return Ok(());
        }
        // A copy kept with another book is kept with that book's main copy.
        let main: String = self
            .conn
            .query_row("SELECT COALESCE(same_as, id) FROM books WHERE id = ?1", params![main], |r| r.get(0))?;
        for other in others {
            if *other == main || !self.book_exists(other)? {
                continue;
            }
            self.merge_reading_into(&main, other)?;
            let tx = self.conn.unchecked_transaction()?;
            // Copies already kept with this one come along.
            tx.execute("UPDATE books SET same_as = ?1 WHERE same_as = ?2 AND deleted_at IS NULL", params![main, other])?;
            tx.execute("UPDATE books SET same_as = ?1 WHERE id = ?2", params![main, other])?;
            tx.execute("UPDATE books SET same_as = NULL WHERE id = ?1", params![main])?;
            tx.commit()?;
        }
        Ok(())
    }

    /// Lists a copy kept with another book on its own again. Notes and
    /// places stay with the book they were moved to.
    pub fn keep_apart(&self, copy: &str) -> Result<()> {
        self.conn.execute("UPDATE books SET same_as = NULL WHERE id = ?1", params![copy])?;
        Ok(())
    }

    /// A book's files: its own first, then the copies kept with it.
    pub fn book_files(&self, book_id: &str) -> Result<Vec<crate::model::BookFile>> {
        let mut statement = self.conn.prepare(
            "SELECT b.id, lower(b.format), b.file_size, lf.path IS NOT NULL AND lf.path != ''
             FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id
             WHERE (b.id = ?1 OR b.same_as = ?1) AND b.deleted_at IS NULL
             ORDER BY b.id != ?1, b.format, b.id",
        )?;
        let rows = statement.query_map(params![book_id], |r| {
            Ok(crate::model::BookFile { id: r.get(0)?, format: r.get(1)?, size: r.get(2)?, downloaded: r.get(3)? })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }
}

/// Whole days a book binned at `binned` has left in the bin: 15 the day
/// it's deleted, 0 once its time is up (or when the date can't be read).
pub(crate) fn days_left(binned: &str, now: chrono::DateTime<chrono::Utc>) -> u32 {
    let Ok(at) = chrono::DateTime::parse_from_rfc3339(binned) else { return 0 };
    let ends = at.with_timezone(&chrono::Utc) + chrono::Duration::days(BIN_DAYS);
    let left = ends - now;
    if left <= chrono::Duration::zero() {
        0
    } else {
        // Part of a day counts as a day, so a book deleted today has 15.
        ((left.num_seconds() + 86_399) / 86_400) as u32
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;
    use crate::model::{CollectionRef, ImportResult, LibraryQuery};

    fn add(
        library: &mut Library,
        dir: &Path,
        file: &str,
        title: &str,
        author: &str,
        extra: &str,
    ) -> String {
        let path = dir.join(format!("{file}.epub"));
        write_test_epub_with(&path, title, author, false, extra);
        match library.import_files(&[path]).remove(0) {
            ImportResult::Imported { book_id, .. } => book_id,
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn copies_kept_together_are_one_book_with_several_files() {
        let (dir, mut library) = open_temp_library();
        let main = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let pdf = add(&mut library, dir.path(), "b", "Carmilla", "Le Fanu", "<p>other</p>");
        library.conn.execute("UPDATE books SET format = 'pdf' WHERE id = ?1", params![pdf]).unwrap();
        let place: crate::model::ReaderLocator =
            serde_json::from_value(serde_json::json!({ "cfi": "epubcfi(/6/4!/4/2)", "totalProgression": 0.4 })).unwrap();
        library.open_book(&pdf).unwrap();
        library.save_position(&pdf, &place).unwrap();

        library.keep_together(&main, std::slice::from_ref(&pdf)).unwrap();

        let page = library.library_page(&LibraryQuery::default()).unwrap();
        assert_eq!((page.total, page.books[0].id.clone()), (1, main.clone()));
        assert_eq!(page.books[0].total_progression, Some(0.4));
        // The place keeps its CFI, marked as the PDF's.
        let resume = page.books[0].resume_locator.clone().unwrap();
        assert_eq!((resume.cfi.as_deref(), resume.format.as_deref()), (Some("epubcfi(/6/4!/4/2)"), Some("pdf")));
        let formats: Vec<String> = library.book_files(&main).unwrap().into_iter().map(|f| f.format).collect();
        assert_eq!(formats, ["epub", "pdf"]);
        // Asking for PDFs finds the book that has one.
        let pdfs = library.library_page(&LibraryQuery { formats: vec!["pdf".into()], ..Default::default() }).unwrap();
        assert_eq!(pdfs.total, 1);
        assert!(library.find_duplicates().unwrap().is_empty());

        library.keep_apart(&pdf).unwrap();
        assert_eq!(library.library_page(&LibraryQuery::default()).unwrap().total, 2);
        library.keep_together(&main, std::slice::from_ref(&pdf)).unwrap();
        // Deleting the book deletes all its files.
        library.delete_book(&main).unwrap();
        let left: i64 = library.conn.query_row("SELECT COUNT(*) FROM books WHERE deleted_at IS NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
    }

    #[test]
    fn a_copy_that_goes_leaves_your_marks_with_the_one_that_stays() {
        let (dir, mut library) = open_temp_library();
        let keep = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let from = add(&mut library, dir.path(), "b", "Carmilla", "Le Fanu", "<p>other</p>");
        library.conn.execute("UPDATE books SET format = 'pdf' WHERE id = ?1", params![from]).unwrap();
        let place: crate::model::ReaderLocator =
            serde_json::from_value(serde_json::json!({ "cfi": "epubcfi(/6/4!/4/2)", "totalProgression": 0.4, "pageIndex": 41, "textHighlight": "a dark night" })).unwrap();
        library
            .save_annotation(&crate::model::AnnotationInput {
                id: None,
                book_id: from.clone(),
                kind: serde_json::from_value(serde_json::json!("highlight")).unwrap(),
                excerpt: "a dark night".into(),
                note: Some("Mine".into()),
                color: Some("rose".into()),
                locator: place.clone(),
            })
            .unwrap();
        library.open_book(&from).unwrap();
        library.save_position(&from, &place).unwrap();
        library.set_rating(&from, Some(4.0)).unwrap();
        library.add_tag(std::slice::from_ref(&from), "Gothic").unwrap();

        library.merge_reading_into(&keep, &from).unwrap();

        let marks = library.book_annotations(&keep).unwrap();
        assert_eq!(marks.len(), 1);
        assert_eq!(marks[0].note.as_deref(), Some("Mine"));
        // Marked in the PDF: the page, fraction and words, and which file the CFI belongs to.
        assert_eq!((marks[0].locator.format.as_deref(), marks[0].locator.page_index), (Some("pdf"), Some(41)));
        assert!(library.book_annotations(&from).unwrap().is_empty());
        let (progress, rating, status): (Option<f64>, Option<u8>, String) = library
            .conn
            .query_row("SELECT total_progression, rating, status FROM books WHERE id = ?1", params![keep], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .unwrap();
        assert_eq!((progress, rating), (Some(0.4), Some(4)));
        assert_eq!(status, "in_progress");
        assert_eq!(library.book_tags(&keep).unwrap(), vec!["Gothic".to_string()]);
    }

    #[test]
    fn tags_join_whatever_their_case_and_filter_the_library() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let b = add(&mut library, dir.path(), "b", "Uncle Silas", "Le Fanu", "");
        assert_eq!(
            library.add_tag(std::slice::from_ref(&a), "  Gothic  ").unwrap(),
            "Gothic"
        );
        assert_eq!(
            library.add_tag(&[a.clone(), b.clone()], "gothic").unwrap(),
            "Gothic"
        );
        assert_eq!(
            library.all_tags().unwrap(),
            vec![TagCount {
                name: "Gothic".into(),
                count: 2
            }]
        );
        library
            .set_book_tags(&a, &["Gothic".into(), "Vampires".into()])
            .unwrap();
        library.set_book_tags(&b, &[]).unwrap();
        let page = library
            .library_page(&LibraryQuery {
                tags: vec!["gothic".into()],
                ..Default::default()
            })
            .unwrap();
        assert_eq!(page.books.len(), 1);
        assert_eq!(page.books[0].tags, vec!["Gothic", "Vampires"]);
        assert!(library
            .library_page(&LibraryQuery::default())
            .unwrap()
            .books
            .iter()
            .any(|x| x.tags.is_empty()));
    }

    #[test]
    fn deleting_a_book_removes_it_and_a_fresh_import_brings_it_back() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        library.add_tag(std::slice::from_ref(&a), "Gothic").unwrap();
        let copy = library.own_copy(&a).unwrap().unwrap();
        library.delete_book(&a).unwrap();
        assert!(!Path::new(&copy).exists());
        assert!(
            dir.path().join("a.epub").exists(),
            "the original file is never touched"
        );
        assert_eq!(
            library
                .library_page(&LibraryQuery::default())
                .unwrap()
                .total,
            0
        );
        assert!(library.all_tags().unwrap().is_empty());
        let again = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(again, ImportResult::Imported { .. }), "{again:?}");
        assert_eq!(
            library
                .library_page(&LibraryQuery::default())
                .unwrap()
                .total,
            1
        );
    }

    #[test]
    fn a_forgotten_book_imports_plainly_with_what_was_deleted_with_it() {
        use crate::collections::PREVIOUSLY_DELETED;
        use crate::model::{AnnotationInput, AnnotationKind, ReaderLocator};
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let mark = library
            .save_annotation(&AnnotationInput {
                id: None,
                book_id: a.clone(),
                kind: AnnotationKind::Highlight,
                excerpt: "the shadow".into(),
                note: Some("kept".into()),
                color: Some("sage".into()),
                locator: ReaderLocator { total_progression: Some(0.2), ..Default::default() },
            })
            .unwrap();
        library.set_setting(crate::sync::APP_SETTINGS, r#"{"skipDeletedImports":true}"#).unwrap();
        library.bin_book(&a).unwrap();
        let listed = library.deleted_books().unwrap();
        assert_eq!(listed.iter().map(|b| b.title.as_str()).collect::<Vec<_>>(), vec!["Carmilla"]);
        assert_eq!(listed[0].authors, vec!["Le Fanu".to_string()]);
        assert_eq!(listed[0].days_left, BIN_DAYS as u32);
        library.delete_binned_now(&a).unwrap();
        assert!(library.deleted_books().unwrap().is_empty(), "deleted for good, it leaves the bin");

        assert_eq!(library.forget_deleted_many(&[a.clone(), "book:none".into()]).unwrap(), 1, "only deleted books are forgotten");
        let again = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(again, ImportResult::Imported { returned: false, .. }), "{again:?}");
        assert!(library.collection(PREVIOUSLY_DELETED).is_err(), "not put in Previously deleted");
        let back = library.book_annotations(&a).unwrap();
        assert_eq!(back.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), vec![mark.id.as_str()]);

        // Deleting it again remembers it again.
        library.delete_book(&a).unwrap();
        let skipped = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(skipped, ImportResult::SkippedDeleted { .. }), "{skipped:?}");
    }

    #[test]
    fn add_anyway_brings_a_book_back_into_the_archive_not_previously_deleted() {
        use crate::collections::PREVIOUSLY_DELETED;
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let in_previously_deleted = |l: &Library| -> bool {
            l.collection_detail(&CollectionRef::Collection { id: PREVIOUSLY_DELETED.into() })
                .map(|d| d.books.iter().any(|b| b.id == a))
                .unwrap_or(false)
        };
        // Deleted, then brought back by an import: it waits in Previously deleted.
        library.delete_book(&a).unwrap();
        library.import_files(&[dir.path().join("a.epub")]);
        assert!(in_previously_deleted(&library));
        // Put in the bin from there, and skipped by the next import.
        library.bin_book(&a).unwrap();
        library.set_setting(crate::sync::APP_SETTINGS, r#"{"skipDeletedImports":true}"#).unwrap();
        let skipped = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(skipped, ImportResult::SkippedDeleted { .. }), "{skipped:?}");
        // "Add anyway": straight into the Archive, out of Previously deleted.
        library.forget_deleted(&a).unwrap();
        let again = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(again, ImportResult::Imported { returned: false, .. }), "{again:?}");
        assert!(!in_previously_deleted(&library), "not left in Previously deleted");
        let archive = library.library_page(&LibraryQuery::default()).unwrap();
        assert!(archive.books.iter().any(|b| b.id == a), "in the Archive");
    }

    #[test]
    fn a_deleted_book_imported_again_goes_into_previously_deleted_or_is_skipped() {
        use crate::collections::PREVIOUSLY_DELETED;
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let b = add(&mut library, dir.path(), "b", "Dracula", "Stoker", "");
        let members = |l: &Library| -> Vec<String> {
            let detail = l.collection_detail(&CollectionRef::Collection { id: PREVIOUSLY_DELETED.into() });
            detail.map(|d| d.books.into_iter().map(|b| b.id).collect()).unwrap_or_default()
        };
        assert!(library.collection(PREVIOUSLY_DELETED).is_err(), "made only when needed");

        library.delete_book(&a).unwrap();
        let again = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(again, ImportResult::Imported { returned: true, .. }), "{again:?}");
        assert_eq!(members(&library), vec![a.clone()]);
        // A book that was never deleted comes in as usual.
        let fresh = dir.path().join("c.epub");
        write_test_epub_with(&fresh, "Laura", "Le Fanu", false, "");
        let c = library.import_files(&[fresh]).remove(0);
        assert!(matches!(c, ImportResult::Imported { returned: false, .. }), "{c:?}");

        // Deleting the collection, then another book returning, starts it afresh.
        library.delete_collection(PREVIOUSLY_DELETED).unwrap();
        library.delete_book(&b).unwrap();
        library.import_files(&[dir.path().join("b.epub")]);
        assert_eq!(members(&library), vec![b.clone()]);

        // With Skip books I've deleted, they stay out.
        library.set_setting(crate::sync::APP_SETTINGS, r#"{"skipDeletedImports":true}"#).unwrap();
        library.delete_book(&a).unwrap();
        let skipped = library.import_files(&[dir.path().join("a.epub")]).remove(0);
        assert!(matches!(&skipped, ImportResult::SkippedDeleted { title, .. } if title == "Carmilla"), "{skipped:?}");
        assert_eq!(library.library_page(&LibraryQuery::default()).unwrap().total, 2);
    }

    #[test]
    fn a_download_is_only_removed_when_the_cloud_has_the_file() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        assert!(library.remove_download(&a).is_err());
        let hex = crate::ids::cloud_name(&a).to_string();
        library
            .conn
            .execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, '2026-10-17T00:00:00.000Z')", params![format!("books/{hex}.epub")])
            .unwrap();
        // Only copied there: the place hasn't confirmed it, so the copy here stays.
        let refused = library.remove_download(&a).unwrap_err().to_string();
        assert!(refused.contains("hasn't confirmed"), "{refused}");
        assert!(!library.library_page(&LibraryQuery::default()).unwrap().books[0].in_cloud);
        library.conn.execute("UPDATE sync_files SET confirmed_at = uploaded_at, confirmed_how = 'listed'", []).unwrap();
        // Confirmed, but not checked byte for byte yet: still kept.
        let refused = library.remove_download(&a).unwrap_err().to_string();
        assert!(refused.contains("byte for byte"), "{refused}");
        library.note_verified("lane:main", &a, "test").unwrap();
        let before = library
            .library_page(&LibraryQuery::default())
            .unwrap()
            .books
            .remove(0);
        assert!(before.in_cloud);
        let copy = library.download_sizes(std::slice::from_ref(&a)).unwrap()[&a];
        assert!(copy > 0, "its own copy has a size");
        library.remove_download(&a).unwrap();
        assert_eq!(library.download_sizes(std::slice::from_ref(&a)).unwrap()[&a], 0, "nothing left to free");
        let after = library
            .library_page(&LibraryQuery::default())
            .unwrap()
            .books
            .remove(0);
        assert_eq!(after.availability, crate::model::Availability::Cloud);
    }

    #[test]
    fn a_copy_that_cannot_be_deleted_is_said_and_tried_again_later() {
        let (dir, library) = open_temp_library();
        // A folder in a file's place can't be removed as a file.
        let stuck = dir.path().join("stuck.epub");
        std::fs::create_dir(&stuck).unwrap();
        let said = remove_copy(&stuck).unwrap_err().to_string();
        assert!(said.contains("couldn't delete the downloaded file"), "{said}");
        assert!(remove_copy(&dir.path().join("gone.epub")).is_ok(), "already gone is fine");

        library.erase_copy(&stuck.to_string_lossy()).unwrap();
        assert_eq!(library.erase_leftover_copies().unwrap(), 1, "still there, still noted");
        std::fs::remove_dir(&stuck).unwrap();
        assert_eq!(library.erase_leftover_copies().unwrap(), 0, "gone, so forgotten");
    }

    #[test]
    fn a_leftover_copy_a_book_uses_again_is_kept() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let copy: String = library.conn.query_row("SELECT path FROM local_files WHERE book_id = ?1", params![a], |r| r.get(0)).unwrap();
        library.set_setting(LEFTOVER_COPIES, &serde_json::to_string(&[&copy]).unwrap()).unwrap();
        assert_eq!(library.erase_leftover_copies().unwrap(), 0, "no longer waiting to be erased");
        assert!(std::path::Path::new(&copy).exists(), "the book's download stays");
    }

    #[test]
    fn duplicates_are_found_by_title_and_author_and_can_be_dismissed() {
        let (dir, mut library) = open_temp_library();
        add(
            &mut library,
            dir.path(),
            "a",
            "The Woman in White",
            "Wilkie Collins",
            "",
        );
        add(
            &mut library,
            dir.path(),
            "b",
            "Woman in White: A Novel",
            "Collins, Wilkie",
            "<p>Another edition.</p>",
        );
        add(
            &mut library,
            dir.path(),
            "c",
            "The Moonstone",
            "Wilkie Collins",
            "",
        );
        let groups = library.find_duplicates().unwrap();
        assert_eq!(groups.len(), 1);
        assert_eq!(groups[0].books.len(), 2);
        library.dismiss_duplicates(&groups[0].key).unwrap();
        assert!(library.find_duplicates().unwrap().is_empty());
    }

    fn png(width: u32, height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        image::RgbImage::new(width, height).write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png).unwrap();
        bytes
    }

    #[test]
    fn duplicates_share_the_largest_cover_and_keep_it_after_the_other_goes() {
        let (dir, mut library) = open_temp_library();
        let small = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let large = add(&mut library, dir.path(), "b", "Carmilla", "Le Fanu", "<p>Another edition.</p>");
        let none = add(&mut library, dir.path(), "c", "Carmilla", "Le Fanu", "<p>A third.</p>");
        library.replace_cover(&small, &png(200, 300)).unwrap();
        library.replace_cover(&large, &png(600, 900)).unwrap();
        let group = library.find_duplicates().unwrap().remove(0);
        let size = |id: &str| group.books.iter().find(|b| b.book.id == id).unwrap().cover_size;
        assert_eq!((size(&small), size(&large), size(&none)), (Some([200, 300]), Some([600, 900]), None));

        assert_eq!(library.share_best_cover(&[small.clone(), large.clone(), none.clone()]).unwrap(), 2);
        let now = |l: &Library, id: &str| cover_size(l.cover_of(&id.to_string()).unwrap().as_deref());
        assert_eq!(now(&library, &small), Some([600, 900]));
        assert_eq!(now(&library, &none), Some([600, 900]));
        // Already the best everywhere: nothing more to do.
        assert_eq!(library.share_best_cover(&[small.clone(), large.clone()]).unwrap(), 0);
        // The larger copy goes; the one kept still has its cover.
        library.delete_book(&large).unwrap();
        assert_eq!(now(&library, &small), Some([600, 900]));
    }

    #[test]
    fn books_of_a_series_with_one_title_before_the_colon_are_not_duplicates() {
        // embre, 10 December: the title was cut at the colon, so books 2 and
        // 3 of a series came up as copies of each other.
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "a", "Hero of Another World: Summoner of Legend 2", "Dante King", "");
        add(&mut library, dir.path(), "b", "Hero of Another World: Summoner of Legend 3", "Dante King", "");
        add(&mut library, dir.path(), "c", "Isle of the Amazonian Elves: A Fateforged Breeder Adventure", "Adam Lance", "");
        add(&mut library, dir.path(), "d", "Isle of the Amazonian Elves: The Second Voyage", "Adam Lance", "");
        assert!(library.find_duplicates().unwrap().is_empty());
        // The same whole title still is.
        add(&mut library, dir.path(), "e", "Hero of Another World: Summoner of Legend 2", "Dante King", "<meta name=\"x\" content=\"y\"/>");
        assert_eq!(library.find_duplicates().unwrap().len(), 1);
    }

    #[test]
    fn an_audiobook_and_its_ebook_are_not_duplicates() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "a", "The Moonstone", "Wilkie Collins", "");
        let mp3 = dir.path().join("moonstone.mp3");
        fs::write(&mp3, crate::audio::tests::silent_mp3(40, "The Moonstone", "The Moonstone", "Wilkie Collins")).unwrap();
        assert!(matches!(library.import_files(&[mp3]).remove(0), ImportResult::Imported { .. }));
        assert!(library.find_duplicates().unwrap().is_empty());
    }

    #[test]
    fn documents_are_only_ever_copies_of_documents() {
        assert_eq!(duplicate_kind("PDF"), "document");
        assert_eq!(duplicate_kind("docx"), "document");
        assert_eq!(duplicate_kind("epub"), "text");
        assert_eq!(duplicate_kind("m4b"), "audio");
    }

    #[test]
    fn book_numbers_keep_a_series_apart() {
        assert!(numbered_apart("Dark City Girls 2", "Dark City Girls 3"));
        assert!(numbered_apart("Dark City Girls", "Dark City Girls 3: An Urban Fantasy"));
        assert!(numbered_apart("Saga: Book 2", "Saga: Book 3"));
        assert!(numbered_apart("Saga (Vol. 1)", "Saga (Vol. 2)"));
        assert!(!numbered_apart("Dark City Girls 3: An Urban Fantasy", "Dark City Girls 3"));
        assert!(!numbered_apart("The Colour of Magic", "The Colour of Magic (Discworld #1)"));
        assert!(!numbered_apart("Dracula", "Dracula (1897)"));
        assert!(!numbered_apart("Catch-22", "Catch-22: A Novel"));
        // A number after the colon counts too (embre, 10 December).
        assert!(numbered_apart("Hero of Another World: Summoner of Legend", "Hero of Another World: Summoner of Legend 3"));
        assert!(numbered_apart("Hero of Another World: Summoner of Legend 2", "Hero of Another World: Summoner of Legend 3"));
        assert_eq!(number_of_title("Exile: De'Vas Chronicles Book 1"), Some(1));
        assert_eq!(number_of_title("Born to Rule: Rise of a Second Son 4: A Kingdom Building Progression Fantasy Adventure (The Second Son Saga)"), Some(4));
        assert_eq!(number_of_title("Mort (Discworld #4)"), Some(4));
        assert_eq!(number_of_title("Mort"), None);
        // Roman numerals after "Volume", "Book" and the like (embre, 21 December).
        assert!(numbered_apart("Path of the Saintess: A Progression Fantasy Novel (Volume I)", "Path of the Saintess: A Progression Fantasy Novel (Volume IV)"));
        assert_eq!(number_of_title("Saga, Book XII"), Some(12));
        assert_eq!(number_of_title("Part II: The Return"), Some(2));
        assert!(!numbered_apart("The Colour of Magic (Volume I)", "The Colour of Magic (Vol. 1)"));
        assert_eq!(number_of_title("I Am Legend"), None);
        assert_eq!(number_of_title("Say No I Won't"), None);
        assert_eq!(number_of_title("A Book Mix"), None);
        assert_eq!(number_of_title("Part Iiii"), None, "not a numeral written the usual way");
    }

    #[test]
    fn whole_titles_keep_their_subtitles() {
        assert_eq!(whole_title_key("The Count of Monte-Cristo: Volume 1"), "count of monte cristo volume 1");
        assert_ne!(whole_title_key("Born to Rule: Rise of a Second Son 4"), whole_title_key("Born to Rule: Rise of a Second Son 6"));
        assert_eq!(whole_title_key("Mort (Discworld #4)"), whole_title_key("Mort"));
        assert_eq!(whole_title_key("Dune: Deluxe Edition"), whole_title_key("Dune"));
        assert_eq!(whole_title_key("Catch-22: A Novel"), whole_title_key("Catch-22"));
        assert_eq!(whole_title_key("Equal Rites (Unabridged)"), whole_title_key("Equal Rites"));
        assert_eq!(whole_title_key("(Untitled)"), "untitled");
        assert_eq!(
            title_beginnings("Born to Rule: Rise of a Second Son 4: A Kingdom Building Adventure (The Second Son Saga)"),
            ["born to rule", "born to rule rise of a second son 4", "born to rule rise of a second son 4 a kingdom building adventure"]
        );
    }

    #[test]
    fn title_keys_ignore_articles_subtitles_and_punctuation() {
        assert_eq!(
            title_key("The Count of Monte-Cristo: Volume 1"),
            "count of monte cristo"
        );
        assert_eq!(title_key("A"), "a");
        assert_eq!(
            author_key(&["Stoker, Bram".into()]),
            author_key(&["Bram Stoker".into()])
        );
        // Surnames of more than one word (embre, 4 December).
        assert_eq!(author_key(&["Le Guin, Ursula".into()]), author_key(&["Ursula K. Le Guin".into()]));
        assert_eq!(author_key(&["van Gogh, Vincent".into()]), author_key(&["Vincent van Gogh".into()]));
        assert_eq!(author_key(&["de la Cruz, Juana".into()]), author_key(&["Juana Inés de la Cruz".into()]));
        assert_eq!(author_key(&["Gore, Al".into()]), author_key(&["Al Gore".into()]));
        assert_eq!(author_key(&["Homer".into()]), "homer");
        assert_eq!(author_key(&["King, Martin Luther, Jr.".into()]), author_key(&["Martin Luther King Jr.".into()]));
        assert_eq!(author_key(&["Martin Luther King Jr.".into()]), "king");
    }

    #[test]
    fn a_binned_book_waits_fifteen_days_and_can_come_back() {
        use crate::model::{AnnotationInput, AnnotationKind, ReaderLocator};
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let mark = library
            .save_annotation(&AnnotationInput {
                id: None,
                book_id: a.clone(),
                kind: AnnotationKind::Highlight,
                excerpt: "the shadow".into(),
                note: None,
                color: Some("sage".into()),
                locator: ReaderLocator { total_progression: Some(0.2), ..Default::default() },
            })
            .unwrap();
        let copy = library.own_copy(&a).unwrap().expect("TBV's own copy");
        library.bin_book(&a).unwrap();
        assert_eq!(library.library_page(&LibraryQuery::default()).unwrap().total, 0, "out of the library at once");
        assert!(Path::new(&copy).is_file(), "its file waits");
        assert_eq!(library.empty_bin().unwrap(), 0, "not yet");

        library.restore_binned(&a).unwrap();
        assert_eq!(library.library_page(&LibraryQuery::default()).unwrap().total, 1);
        assert!(library.deleted_books().unwrap().is_empty());
        assert_eq!(library.book_annotations(&a).unwrap().len(), 1, "its highlight is still there");

        // Fifteen days on, it's gone for good.
        library.bin_book(&a).unwrap();
        let long_ago = (chrono::Utc::now() - chrono::Duration::days(BIN_DAYS) - chrono::Duration::minutes(1)).to_rfc3339();
        library.conn.execute("UPDATE books SET binned_at = ?1, deleted_at = ?1 WHERE id = ?2", params![long_ago, a]).unwrap();
        assert_eq!(library.empty_bin().unwrap(), 1);
        assert!(!Path::new(&copy).exists(), "its file is gone");
        assert!(library.deleted_books().unwrap().is_empty());
        let _ = mark;
    }

    #[test]
    fn delete_all_empties_the_bin_but_remembers_the_deletions() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        let b = add(&mut library, dir.path(), "b", "Dracula", "Stoker", "");
        let kept = add(&mut library, dir.path(), "c", "Frankenstein", "Shelley", "");
        library.bin_book(&a).unwrap();
        library.bin_book(&b).unwrap();
        assert_eq!(library.delete_bin_all().unwrap(), 2);
        assert!(library.deleted_books().unwrap().is_empty());
        assert_eq!(library.library_page(&LibraryQuery::default()).unwrap().total, 1, "books outside the bin stay");
        for id in [&a, &b] {
            let (deleted, forgotten): (Option<String>, Option<String>) = library
                .conn
                .query_row("SELECT deleted_at, forgotten_at FROM books WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?)))
                .unwrap();
            assert!(deleted.is_some() && forgotten.is_none(), "still known as deleted, so Never re-import leaves it out");
        }
        assert_eq!(library.delete_bin_all().unwrap(), 0);
        let _ = kept;
    }

    #[test]
    fn a_synced_library_waits_for_sync_before_emptying_the_bin() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "a", "Carmilla", "Le Fanu", "");
        library.bin_book(&a).unwrap();
        let long_ago = (chrono::Utc::now() - chrono::Duration::days(BIN_DAYS + 1)).to_rfc3339();
        library.conn.execute("UPDATE books SET binned_at = ?1, deleted_at = ?1 WHERE id = ?2", params![long_ago, a]).unwrap();
        library.set_setting("sync.last_success_at", &now_utc()).unwrap();
        let paths = library.paths.clone();
        drop(library);
        let library = Library::open(paths).unwrap();
        assert_eq!(library.deleted_books().unwrap().len(), 1, "kept until a sync has had the chance to bring a restoring");
    }

    #[test]
    fn days_left_counts_part_of_a_day_as_a_day() {
        let now = chrono::Utc::now();
        assert_eq!(days_left(&now.to_rfc3339(), now), 15);
        assert_eq!(days_left(&(now - chrono::Duration::days(14) - chrono::Duration::hours(1)).to_rfc3339(), now), 1);
        assert_eq!(days_left(&(now - chrono::Duration::days(16)).to_rfc3339(), now), 0);
        assert_eq!(days_left("not a date", now), 0);
    }

}
