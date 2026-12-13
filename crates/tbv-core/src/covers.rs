//! A book's covers, and the books inside an omnibus (embre, 2 December).
//!
//! Any book can keep several covers (a comic's variant covers, say) and show
//! whichever one the person picks. They're kept in groups: an ordinary book
//! has one group, its own; an omnibus has one more for each book inside it
//! ("Book 4"), filled from the person's own copies of those books, the
//! series list found online, or pictures of their own. The pictures are
//! copied into TBV's pictures folder and sync like collection pictures, so
//! they stay even when the copies they came from are deleted.
//!
//! An omnibus also remembers which of its books have been read. Its cover
//! follows the book being read: the first one not ticked off, in the cover
//! chosen for it. The arrows beside a cover only go through the covers of
//! the group being shown, never from one book inside to the next.
//!
//! The cover shown is still the book's one cover file, so everything else
//! (cards, widgets, the cloud's copy) keeps working as before. The book's
//! own cover is kept aside the first time another is shown (see
//! `Library::show_cover`), and is always first in the book's group.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::ids::new_record_id;
use crate::manage::title_key;
use crate::model::{BookId, BookPreview, ReadStatus};
use crate::series::{number_text, places_in, SeriesPlace};
use crate::time::now_utc;
use crate::{Error, Library, Result};

/// The id of a book's own cover among its covers.
fn original_id(book_id: &str) -> String {
    format!("orig:{book_id}")
}

/// Which cover is showing now, on this device (not synced: each device
/// works it out from the synced choices).
fn shown_key(book_id: &str) -> String {
    format!("covers.shown.{book_id}")
}

/// An omnibus's contents as the reader last saw them, kept on this device so
/// Book details can offer them when choosing where a book starts.
fn contents_key(book_id: &str) -> String {
    format!("omnibus.contents.{book_id}")
}

/// A cover going with a book to Oathkin: its group, label, picture, and
/// whether it's the one picked for its group.
pub(crate) type CoverToSend = (String, String, Vec<u8>, bool);

/// One of a book's covers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCoverChoice {
    pub id: String,
    pub label: String,
    /// The picture on this device; None while it's still on its way.
    pub path: Option<String>,
    /// The one showing for its group.
    pub chosen: bool,
    /// The book's own cover, which can't be removed.
    pub original: bool,
}

/// The covers of one book: the book itself (`part` empty) or one book inside
/// an omnibus (`part` "4").
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCoverGroup {
    pub part: String,
    pub label: String,
    pub covers: Vec<BookCoverChoice>,
}

/// One book inside an omnibus.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OmnibusPart {
    pub part: String,
    pub number: f64,
    /// Its title: as the person typed it, from their own copy, or from the
    /// series list found online. Empty when nothing says.
    pub title: String,
    /// Where it starts, as a fraction of the omnibus, and the chapter there.
    pub start: Option<f64>,
    pub start_label: String,
    /// Read: ticked here, or read as its own book, or the whole omnibus is.
    pub done: bool,
    /// Why it counts as read: "ticked", "own copy" or "whole book".
    pub done_by: Option<String>,
    /// Your rating for this part only, in quarter stars.
    pub rating: Option<f64>,
    /// The person's own copy of it, if the library has one.
    pub own_book_id: Option<BookId>,
}

/// A chapter of an omnibus, for choosing where a book inside starts.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentsEntry {
    pub label: String,
    pub fraction: f64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Omnibus {
    pub series: String,
    pub parts: Vec<OmnibusPart>,
    /// Its chapters, once the reader has opened it on this device.
    pub contents: Vec<ContentsEntry>,
}

/// Everything Book details shows about a book's covers.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookCovers {
    pub groups: Vec<BookCoverGroup>,
    /// The group showing now: a book inside the omnibus being read, or "".
    pub current: String,
    pub omnibus: Option<Omnibus>,
}

/// Where a cover for a book inside an omnibus can be copied from.
#[derive(Debug, Clone, PartialEq)]
pub enum CoverSource {
    /// A cover file on this device (the person's own copy of the book).
    File(PathBuf),
    /// A picture online (the series list found online).
    Online(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct CoverToCopy {
    pub part: String,
    pub label: String,
    pub source: CoverSource,
}

struct Row {
    id: String,
    part: String,
    label: String,
    picture: String,
    chosen_at: Option<String>,
}

/// The place that makes a book an omnibus: the first one holding a range.
fn omnibus_place(book: &BookPreview) -> Option<SeriesPlace> {
    book.series_places
        .iter()
        .find(|p| p.number.is_some() && p.end.is_some())
        .cloned()
}

/// "Book One", "Book 1", "Volume I", "Part one", "First book"…
const WORDS: [&str; 21] = [
    "zero",
    "one",
    "two",
    "three",
    "four",
    "five",
    "six",
    "seven",
    "eight",
    "nine",
    "ten",
    "eleven",
    "twelve",
    "thirteen",
    "fourteen",
    "fifteen",
    "sixteen",
    "seventeen",
    "eighteen",
    "nineteen",
    "twenty",
];
const ORDINALS: [&str; 13] = [
    "", "first", "second", "third", "fourth", "fifth", "sixth", "seventh", "eighth", "ninth",
    "tenth", "eleventh", "twelfth",
];
const ROMAN: [&str; 21] = [
    "", "i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi", "xii", "xiii", "xiv",
    "xv", "xvi", "xvii", "xviii", "xix", "xx",
];

/// The number a heading gives a book ("Book Two: …" is 2), if it does.
fn heading_number(label: &str) -> Option<u32> {
    let words: Vec<String> = label
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_string)
        .collect();
    let number = |w: &str| -> Option<u32> {
        if let Ok(n) = w.parse::<u32>() {
            return Some(n);
        }
        WORDS
            .iter()
            .position(|x| *x == w)
            .or_else(|| ROMAN.iter().skip(1).position(|x| *x == w).map(|i| i + 1))
            .map(|i| i as u32)
    };
    for (i, w) in words.iter().enumerate() {
        if ["book", "volume", "vol", "novel", "part"].contains(&w.as_str()) {
            if let Some(n) = words.get(i + 1).and_then(|next| number(next)) {
                return Some(n);
            }
        }
        if let Some(n) = ORDINALS
            .iter()
            .skip(1)
            .position(|x| *x == w)
            .map(|i| i as u32 + 1)
        {
            if words
                .get(i + 1)
                .is_some_and(|next| ["book", "volume", "novel"].contains(&next.as_str()))
            {
                return Some(n);
            }
        }
    }
    None
}

/// Where each book inside an omnibus starts in its contents: by its title
/// when that's known, else by a heading that numbers it ("Book Two", or
/// "Book Five" in an omnibus of books 4 to 6 that numbers them 1 to 3 is
/// read as its second). Each start comes after the one before.
pub fn match_contents(parts: &[(f64, String)], contents: &[ContentsEntry]) -> Vec<Option<usize>> {
    let mut out = vec![None; parts.len()];
    let first = parts.first().map(|(n, _)| *n).unwrap_or(1.0);
    // Numbered from the series ("Book Four") or from one ("Book One")?
    let numbered = |series: bool| -> Vec<Option<usize>> {
        let mut found = vec![None; parts.len()];
        let mut after: Option<usize> = None;
        for (i, (n, _)) in parts.iter().enumerate() {
            let want = if series { *n } else { (i + 1) as f64 };
            if want.fract() != 0.0 {
                continue;
            }
            let at = contents.iter().enumerate().position(|(j, c)| {
                after.is_none_or(|a| j > a) && heading_number(&c.label) == Some(want as u32)
            });
            if let Some(at) = at {
                found[i] = Some(at);
                after = Some(at);
            }
        }
        found
    };
    let by_series = numbered(true);
    let by_order = if (first - 1.0).abs() < 1e-6 {
        vec![None; parts.len()]
    } else {
        numbered(false)
    };
    let count = |v: &[Option<usize>]| v.iter().filter(|x| x.is_some()).count();
    let by_number = if count(&by_order) > count(&by_series) {
        by_order
    } else {
        by_series
    };
    let mut after: Option<usize> = None;
    for (i, (_, title)) in parts.iter().enumerate() {
        let key = title_key(title);
        let by_title = (key.len() >= 3)
            .then(|| {
                contents.iter().enumerate().position(|(j, c)| {
                    after.is_none_or(|a| j > a) && title_key(&c.label).contains(&key)
                })
            })
            .flatten();
        let at = by_title.or(by_number[i].filter(|j| after.is_none_or(|a| *j > a)));
        if let Some(at) = at {
            out[i] = Some(at);
            after = Some(at);
        }
    }
    out
}

impl Library {
    /// Whether the book's own cover was removed from its covers.
    fn original_hidden(&self, book_id: &str) -> Result<bool> {
        Ok(self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM book_covers WHERE id = ?1 AND deleted_at IS NOT NULL)",
            params![original_id(book_id)],
            |r| r.get(0),
        )?)
    }

    fn cover_rows(&self, book_id: &str) -> Result<Vec<Row>> {
        let mut statement = self.conn.prepare(
            "SELECT id, part, label, picture, chosen_at FROM book_covers WHERE book_id = ?1 AND deleted_at IS NULL ORDER BY created_at, id",
        )?;
        let rows = statement.query_map(params![book_id], |r| {
            Ok(Row {
                id: r.get(0)?,
                part: r.get(1)?,
                label: r.get(2)?,
                picture: r.get(3)?,
                chosen_at: r.get(4)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The picture file of one of a book's covers, on this device.
    fn cover_picture_file(&self, picture: &str) -> Option<PathBuf> {
        let file = picture.strip_prefix("picture:")?;
        if file.contains(['/', '\\']) || file.starts_with('.') {
            return None;
        }
        Some(self.paths.pictures_dir.join(file)).filter(|p| p.exists())
    }

    /// The book's own cover on this device: the one kept aside while another
    /// shows, or the one showing when nothing else ever has.
    fn own_cover_file(&self, book_id: &str) -> Result<Option<PathBuf>> {
        if let Some(original) = self.original_cover(book_id)? {
            return Ok((original.extension().is_none_or(|e| e != "none")).then_some(original));
        }
        Ok(self.cover_of(&book_id.to_string())?.map(PathBuf::from))
    }

    /// Saves a picture among TBV's pictures, as a cover-sized JPEG named by
    /// what's in it, and gives its `picture:` name.
    fn save_cover_picture(&self, bytes: &[u8]) -> Result<String> {
        let jpeg = crate::library::jpeg_cover(bytes)?;
        let name = format!("cover-{}.jpg", hex::encode(&Sha256::digest(&jpeg)[..16]));
        fs::create_dir_all(&self.paths.pictures_dir)?;
        let target = self.paths.pictures_dir.join(&name);
        if !target.exists() {
            fs::write(&target, &jpeg)?;
        }
        Ok(format!("picture:{name}"))
    }

    /// Saves a picture just as it is, named by what's in it.
    fn save_raw_picture(&self, bytes: &[u8], file: &Path) -> Result<String> {
        let extension = file
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .filter(|e| ["jpg", "jpeg", "png", "webp", "gif"].contains(&e.as_str()))
            .unwrap_or_else(|| "jpg".into());
        let name = format!(
            "cover-{}.{extension}",
            hex::encode(&Sha256::digest(bytes)[..16])
        );
        fs::create_dir_all(&self.paths.pictures_dir)?;
        let target = self.paths.pictures_dir.join(&name);
        if !target.exists() {
            fs::write(&target, bytes)?;
        }
        Ok(format!("picture:{name}"))
    }

    /// Keeps the book's own cover as a synced picture, once the book has
    /// covers of its own, so every device has the real one to go back to.
    fn keep_original(&self, book_id: &str) -> Result<()> {
        let id = original_id(book_id);
        let kept: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM book_covers WHERE id = ?1)",
            params![id],
            |r| r.get(0),
        )?;
        if kept {
            return Ok(());
        }
        let Some(file) = self.own_cover_file(book_id)? else {
            return Ok(());
        };
        let Ok(bytes) = fs::read(&file) else {
            return Ok(());
        };
        // Kept as it is when it isn't a picture TBV can redraw.
        let picture = match self.save_cover_picture(&bytes) {
            Ok(picture) => picture,
            Err(_) => self.save_raw_picture(&bytes, &file)?,
        };
        let now = now_utc();
        // A tiny bit earlier than anything added with it, so it's listed first.
        self.conn.execute(
            "INSERT INTO book_covers (id, book_id, part, label, picture, chosen_at, created_at, updated_at) VALUES (?1, ?2, '', 'Original cover', ?3, NULL, '0', ?4)",
            params![id, book_id, picture, now],
        )?;
        // A cover found online before covers were kept is kept too.
        let replaced =
            self.original_cover(book_id)?.is_some() && self.setting(&shown_key(book_id))?.is_none();
        if replaced {
            if let Some(current) = self.cover_of(&book_id.to_string())? {
                if let Ok(bytes) = fs::read(&current) {
                    let picture = self.save_cover_picture(&bytes)?;
                    self.conn.execute(
                        "INSERT INTO book_covers (id, book_id, part, label, picture, chosen_at, created_at, updated_at) VALUES (?1, ?2, '', 'Found online', ?3, ?4, ?4, ?4)",
                        params![new_record_id(), book_id, picture, now],
                    )?;
                }
            }
        }
        Ok(())
    }

    /// Adds a cover to one of a book's groups ("" for the book itself), and
    /// shows it straight away when `choose` is set. Gives its id.
    pub fn add_book_cover(
        &self,
        book_id: &str,
        part: &str,
        label: &str,
        picture: &[u8],
        choose: bool,
    ) -> Result<String> {
        if self.title_of(&book_id.to_string())?.is_none() {
            return Err(Error::Unsuitable("That book isn't in the library.".into()));
        }
        let picture = self.save_cover_picture(picture)?;
        self.add_cover_named(book_id, part, label, &picture, choose)
    }

    /// Keeps the cover showing on `from` as one more cover of `to`, without
    /// showing it: the duplicates review saves a copy's artwork before the
    /// copy goes (embre, 10 December). Gives the new cover's id only once it
    /// is listed among `to`'s covers with its picture on this device, so the
    /// copy is never removed while its artwork isn't safely kept.
    pub fn keep_cover_from(&self, to: &str, from: &str, label: &str) -> Result<String> {
        self.copy_cover_from(to, "", from, label)
    }

    /// Copies the cover another book shows into one of this book's cover
    /// groups (an omnibus's book inside, or "" for its own), as a variant to
    /// switch to; the shown cover stays (embre: "copy a cover from another book").
    pub fn copy_cover_from(&self, to: &str, part: &str, from: &str, label: &str) -> Result<String> {
        if to == from {
            return Err(Error::Unsuitable("That's this book's own cover.".into()));
        }
        let Some(file) = self.cover_of(&from.to_string())? else {
            return Err(Error::Unsuitable("That book has no cover to copy.".into()));
        };
        let bytes = fs::read(&file)?;
        let id = self.add_book_cover(to, part, label, &bytes, false)?;
        let kept = self
            .cover_rows(to)?
            .into_iter()
            .find(|r| r.id == id)
            .and_then(|r| self.cover_picture_file(&r.picture));
        if kept.is_none() {
            return Err(Error::Unsuitable("The cover couldn't be saved, so the copy was left in place.".into()));
        }
        Ok(id)
    }

    /// Adds a picture already among TBV's pictures as one of a book's covers.
    fn add_cover_named(
        &self,
        book_id: &str,
        part: &str,
        label: &str,
        picture: &str,
        choose: bool,
    ) -> Result<String> {
        self.keep_original(book_id)?;
        // The same picture twice in one group is one cover.
        let same: Option<String> = self
            .conn
            .query_row(
                "SELECT id FROM book_covers WHERE book_id = ?1 AND part = ?2 AND picture = ?3 AND deleted_at IS NULL",
                params![book_id, part, picture],
                |r| r.get(0),
            )
            .optional()?;
        let now = now_utc();
        let id = match same {
            Some(id) => id,
            None => {
                let id = new_record_id();
                let label: String = label.trim().chars().take(60).collect();
                self.conn.execute(
                    "INSERT INTO book_covers (id, book_id, part, label, picture, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
                    params![id, book_id, part, label, picture, now],
                )?;
                id
            }
        };
        if choose {
            self.conn.execute(
                "UPDATE book_covers SET chosen_at = ?2, updated_at = ?2 WHERE id = ?1",
                params![id, now],
            )?;
        }
        self.show_chosen_cover(book_id)?;
        Ok(id)
    }

    /// The covers added to a book (not its own), for sending it to Oathkin:
    /// each one's group, label and picture, and whether it's the one picked
    /// for its group.
    pub(crate) fn covers_to_send(&self, book_id: &str) -> Result<Vec<CoverToSend>> {
        let original = original_id(book_id);
        let rows = self.cover_rows(book_id)?;
        // With the book's own cover removed, the first one left shows unpicked;
        // it goes as picked so it shows there too.
        let hidden = self.original_hidden(book_id)?;
        let mut out = Vec::new();
        for row in rows.iter().filter(|r| r.id != original) {
            let Some(bytes) = self.cover_picture_file(&row.picture).and_then(|f| fs::read(f).ok()) else { continue };
            let picked = Self::chosen_in(&rows, &row.part, hidden).is_some_and(|c| c.id == row.id);
            out.push((row.part.clone(), row.label.clone(), bytes, picked));
        }
        Ok(out)
    }

    /// Adds a cover that came with a book from Oathkin, picked as it was
    /// picked there, without showing it yet (see `show_chosen_cover`).
    pub(crate) fn add_sent_cover(&self, book_id: &str, part: &str, label: &str, picture: &[u8], picked: bool) -> Result<()> {
        let picture = self.save_cover_picture(picture)?;
        self.keep_original(book_id)?;
        let exists: bool = self.conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM book_covers WHERE book_id = ?1 AND part = ?2 AND picture = ?3 AND deleted_at IS NULL)",
            params![book_id, part, picture],
            |r| r.get(0),
        )?;
        if exists {
            return Ok(());
        }
        let now = now_utc();
        let label: String = label.trim().chars().take(60).collect();
        self.conn.execute(
            "INSERT INTO book_covers (id, book_id, part, label, picture, chosen_at, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?7)",
            params![new_record_id(), book_id, part, label, picture, picked.then(|| now.clone()), now],
        )?;
        Ok(())
    }

    /// Whether a book has covers of its own besides the one in its file.
    pub(crate) fn has_added_covers(&self, book_id: &str) -> Result<bool> {
        let original = original_id(book_id);
        Ok(self.cover_rows(book_id)?.iter().any(|r| r.id != original))
    }

    /// Adds a picture from this device (the computer's files, or Photos).
    pub fn add_book_cover_file(&self, book_id: &str, part: &str, path: &Path) -> Result<String> {
        if fs::metadata(path)?.len() > 15 * 1024 * 1024 {
            return Err(Error::Unsuitable("that picture is over 15 MB".into()));
        }
        let bytes = fs::read(path)?;
        self.add_book_cover(book_id, part, "Your picture", &bytes, true)
    }

    /// Shows one of a book's covers for its group.
    pub fn choose_book_cover(&self, book_id: &str, cover_id: &str) -> Result<()> {
        self.keep_original(book_id)?;
        self.conn.execute(
            "UPDATE book_covers SET chosen_at = ?3, updated_at = ?3 WHERE id = ?1 AND book_id = ?2",
            params![cover_id, book_id, now_utc()],
        )?;
        self.show_chosen_cover(book_id)
    }

    pub fn rename_book_cover(&self, cover_id: &str, label: &str) -> Result<()> {
        let label: String = label.trim().chars().take(60).collect();
        self.conn.execute(
            "UPDATE book_covers SET label = ?2, updated_at = ?3 WHERE id = ?1",
            params![cover_id, label, now_utc()],
        )?;
        Ok(())
    }

    /// Takes one of a book's covers away. The book's own can go too while it
    /// has another (embre, 2 December): it's only hidden, its picture is kept,
    /// and Reset to the file's details brings it back.
    pub fn remove_book_cover(&self, book_id: &str, cover_id: &str) -> Result<()> {
        if cover_id == original_id(book_id) {
            self.keep_original(book_id)?;
            let others: i64 = self.conn.query_row(
                "SELECT COUNT(*) FROM book_covers WHERE book_id = ?1 AND part = '' AND id != ?2 AND deleted_at IS NULL",
                params![book_id, cover_id],
                |r| r.get(0),
            )?;
            if others == 0 {
                return Err(Error::Unsuitable("It's the only cover this book has. Add another first.".into()));
            }
        }
        self.conn.execute(
            "UPDATE book_covers SET deleted_at = ?3, updated_at = ?3, chosen_at = NULL WHERE id = ?1 AND book_id = ?2",
            params![cover_id, book_id, now_utc()],
        )?;
        self.show_chosen_cover(book_id)?;
        self.forget_unused_pictures()
    }

    /// A reset brings back the book's own cover: nothing else is chosen for
    /// the book itself any more (its other covers stay in the list).
    pub(crate) fn covers_back_to_original(&self, book_id: &str) -> Result<()> {
        // A removed original is back in the list too.
        self.conn.execute(
            "UPDATE book_covers SET deleted_at = NULL, updated_at = ?2 WHERE id = ?1 AND deleted_at IS NOT NULL",
            params![original_id(book_id), now_utc()],
        )?;
        self.conn.execute(
            "UPDATE book_covers SET chosen_at = NULL, updated_at = ?2 WHERE book_id = ?1 AND part = '' AND chosen_at IS NOT NULL",
            params![book_id, now_utc()],
        )?;
        self.set_setting(&shown_key(book_id), &original_id(book_id))
    }

    /// The cover chosen in a group: the last one picked, else the first one
    /// there. For the book itself, its own cover when nothing was picked.
    /// `own_hidden`: the book's own cover was removed, so the first one left
    /// stands in for it.
    fn chosen_in<'a>(rows: &'a [Row], part: &str, own_hidden: bool) -> Option<&'a Row> {
        let group: Vec<&Row> = rows.iter().filter(|r| r.part == part).collect();
        let picked = group
            .iter()
            .filter(|r| r.chosen_at.is_some())
            .max_by(|a, b| a.chosen_at.cmp(&b.chosen_at))
            .copied();
        if part.is_empty() {
            picked.or(if own_hidden { group.first().copied() } else { None })
        } else {
            picked.or(group.first().copied())
        }
    }

    /// The group showing now: the first book inside the omnibus not read
    /// yet, once reading has started; else the book itself.
    fn current_part(&self, book: &BookPreview, parts: &[OmnibusPart]) -> String {
        if parts.is_empty() || book.status == ReadStatus::Read {
            return String::new();
        }
        let started = book.status == ReadStatus::InProgress || parts.iter().any(|p| p.done);
        if !started {
            return String::new();
        }
        parts
            .iter()
            .find(|p| !p.done)
            .map(|p| p.part.clone())
            .unwrap_or_default()
    }

    /// Shows the cover that should show now, if it isn't already.
    pub(crate) fn show_chosen_cover(&self, book_id: &str) -> Result<()> {
        let Some(book) = self.book(book_id)? else {
            return Ok(());
        };
        let rows = self.cover_rows(book_id)?;
        let parts = self.omnibus_parts_of(&book, false)?;
        let current = self.current_part(&book, &parts);
        let hidden = self.original_hidden(book_id)?;
        let chosen = Self::chosen_in(&rows, &current, hidden).or_else(|| {
            if current.is_empty() {
                None
            } else {
                Self::chosen_in(&rows, "", hidden)
            }
        });
        let want = chosen
            .map(|r| r.id.clone())
            .unwrap_or_else(|| original_id(book_id));
        let shown = self.setting(&shown_key(book_id))?;
        if shown.as_deref() == Some(want.as_str()) && self.cover_of(&book_id.to_string())?.is_some()
        {
            return Ok(());
        }
        if want == original_id(book_id) && self.original_cover(book_id)?.is_some() {
            self.show_original_cover(book_id)?;
        } else if want == original_id(book_id) && shown.is_none() {
            // Nothing else has shown here: the cover showing is the book's own.
        } else {
            let file = chosen.and_then(|r| self.cover_picture_file(&r.picture));
            // Not on this device yet: tried again when it arrives.
            let Some(file) = file else { return Ok(()) };
            let bytes = fs::read(file)?;
            // Already showing (it came from the cloud, chosen elsewhere): nothing to send again.
            let current = self
                .cover_of(&book_id.to_string())?
                .and_then(|c| fs::read(c).ok());
            if current.as_deref() != Some(bytes.as_slice()) {
                self.show_cover(book_id, &bytes)?;
            }
        }
        self.set_setting(&shown_key(book_id), &want)
    }

    /// A book's covers in their groups, and its books inside if it's an omnibus.
    pub fn book_covers(&self, book_id: &str) -> Result<BookCovers> {
        let book = self
            .book(book_id)?
            .ok_or_else(|| Error::Unsuitable("That book isn't in the library.".into()))?;
        let rows = self.cover_rows(book_id)?;
        let parts = self.omnibus_parts_of(&book, true)?;
        let current = self.current_part(&book, &parts);
        let mut groups = Vec::new();
        let own = BookCoverGroup {
            part: String::new(),
            label: if parts.is_empty() {
                "This book".into()
            } else {
                "The omnibus".into()
            },
            covers: {
                let hidden = self.original_hidden(book_id)?;
                let chosen = Self::chosen_in(&rows, "", hidden).map(|r| r.id.clone());
                let mut covers = Vec::new();
                // The book's own, before it was kept as a synced picture.
                if !hidden && !rows.iter().any(|r| r.id == original_id(book_id)) {
                    if let Some(file) = self.own_cover_file(book_id)? {
                        covers.push(BookCoverChoice {
                            id: original_id(book_id),
                            label: "Original cover".into(),
                            path: Some(file.display().to_string()),
                            chosen: chosen.is_none(),
                            original: true,
                        });
                    }
                }
                for r in rows.iter().filter(|r| r.part.is_empty()) {
                    let original = r.id == original_id(book_id);
                    covers.push(BookCoverChoice {
                        id: r.id.clone(),
                        label: r.label.clone(),
                        path: self
                            .cover_picture_file(&r.picture)
                            .map(|p| p.display().to_string()),
                        chosen: chosen.as_deref() == Some(r.id.as_str())
                            || (original && chosen.is_none()),
                        original,
                    });
                }
                covers
            },
        };
        groups.push(own);
        for part in &parts {
            let chosen = Self::chosen_in(&rows, &part.part, false).map(|r| r.id.clone());
            groups.push(BookCoverGroup {
                part: part.part.clone(),
                label: format!("Book {}", part.part),
                covers: rows
                    .iter()
                    .filter(|r| r.part == part.part)
                    .map(|r| BookCoverChoice {
                        id: r.id.clone(),
                        label: r.label.clone(),
                        path: self
                            .cover_picture_file(&r.picture)
                            .map(|p| p.display().to_string()),
                        chosen: chosen.as_deref() == Some(r.id.as_str()),
                        original: false,
                    })
                    .collect(),
            });
        }
        let omnibus = omnibus_place(&book).map(|place| -> Result<Omnibus> {
            let contents = self
                .setting(&contents_key(book_id))?
                .and_then(|s| serde_json::from_str(&s).ok())
                .unwrap_or_default();
            Ok(Omnibus {
                series: place.name.clone(),
                parts: parts.clone(),
                contents,
            })
        });
        Ok(BookCovers {
            groups,
            current,
            omnibus: omnibus.transpose()?,
        })
    }

    /// The books inside an omnibus, in order, with what's known of each.
    /// `look` also looks for their titles in the library and the series
    /// list (slower; Book details only).
    fn omnibus_parts_of(&self, book: &BookPreview, look: bool) -> Result<Vec<OmnibusPart>> {
        let Some(place) = omnibus_place(book) else {
            return Ok(Vec::new());
        };
        struct Kept {
            title: String,
            start: Option<f64>,
            start_label: String,
            done_at: Option<String>,
        }
        let mut statement = self.conn.prepare(
            "SELECT part, title, start, start_label, done_at FROM omnibus_parts WHERE book_id = ?1",
        )?;
        let kept: Vec<(String, Kept)> = statement
            .query_map(params![book.id], |r| {
                Ok((
                    r.get(0)?,
                    Kept {
                        title: r.get(1)?,
                        start: r.get(2)?,
                        start_label: r.get(3)?,
                        done_at: r.get(4)?,
                    },
                ))
            })?
            .collect::<std::result::Result<_, _>>()?;
        let ratings: Vec<(String, f64)> = if look {
            self.conn
                .prepare("SELECT part, rating FROM omnibus_part_ratings WHERE book_id = ?1 AND rating IS NOT NULL")?
                .query_map(params![book.id], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?
        } else {
            Vec::new()
        };
        // The whole list found online: the books an omnibus holds are left
        // out of a review's missing ones, as the omnibus stands for them.
        let listed_books = if look { self.series_list(&place.name)? } else { Vec::new() };
        // The person's own copies of the books inside: by their number in the series.
        let own: Vec<BookPreview> = {
            let mut statement = self.conn.prepare(&format!(
                "{} {} AND b.id != ?1 AND {}",
                crate::home::BOOK_COLUMNS,
                crate::home::BOOK_FROM,
                crate::series::in_series_sql("?2")
            ))?;
            let rows =
                statement.query_map(params![book.id, place.name], crate::home::book_from_row)?;
            rows.collect::<std::result::Result<_, _>>()?
        };
        let whole = book.status == ReadStatus::Read;
        Ok(place
            .numbers()
            .into_iter()
            .map(|number| {
                let part = number_text(number);
                let kept = kept.iter().find(|(p, _)| *p == part).map(|(_, k)| k);
                let copy = own.iter().find(|b| {
                    places_in(b, &place.name)
                        .iter()
                        .any(|p| p.end.is_none() && p.holds(number))
                });
                let listed = listed_books.iter().find(|e| e.position.is_some_and(|p| (p - number).abs() < 1e-6));
                let title = kept
                    .map(|k| k.title.clone())
                    .filter(|t| !t.is_empty())
                    .or_else(|| copy.map(|b| b.title.clone()))
                    .or_else(|| listed.map(|e| e.title.clone()))
                    .unwrap_or_default();
                let done_by = if kept.is_some_and(|k| k.done_at.is_some()) {
                    Some("ticked")
                } else if copy.is_some_and(|b| b.status == ReadStatus::Read) {
                    Some("own copy")
                } else if whole {
                    Some("whole book")
                } else {
                    None
                };
                let rating = ratings.iter().find(|(key, _)| key == &part).map(|(_, stars)| *stars);
                OmnibusPart {
                    part,
                    number,
                    title,
                    start: kept.and_then(|k| k.start),
                    start_label: kept.map(|k| k.start_label.clone()).unwrap_or_default(),
                    done: done_by.is_some(),
                    done_by: done_by.map(str::to_string),
                    rating,
                    own_book_id: copy.map(|b| b.id.clone()),
                }
            })
            .collect())
    }

    fn keep_part(&self, book_id: &str, part: &str) -> Result<()> {
        self.conn.execute(
            "INSERT OR IGNORE INTO omnibus_parts (book_id, part, updated_at) VALUES (?1, ?2, ?3)",
            params![book_id, part, now_utc()],
        )?;
        Ok(())
    }

    /// Ticks a book inside an omnibus as read, or takes the tick off.
    pub fn set_omnibus_part_done(&self, book_id: &str, part: &str, done: bool) -> Result<()> {
        self.keep_part(book_id, part)?;
        let now = now_utc();
        self.conn.execute(
            "UPDATE omnibus_parts SET done_at = ?3, updated_at = ?4 WHERE book_id = ?1 AND part = ?2",
            params![book_id, part, done.then(|| now.clone()), now],
        )?;
        self.show_chosen_cover(book_id)
    }

    /// Rates this part alone. Clearing keeps a nullable record, so the
    /// cleared rating syncs just like a new one.
    pub fn set_omnibus_part_rating(&self, book_id: &str, part: &str, rating: Option<f64>) -> Result<()> {
        if rating.is_some_and(|s| !(0.25..=5.0).contains(&s) || (s * 4.0).fract() != 0.0) {
            return Err(Error::Unsuitable("a rating is a quarter star to 5 stars".into()));
        }
        let book = self.book(book_id)?.ok_or_else(|| Error::Unsuitable("the book is unavailable".into()))?;
        if !omnibus_place(&book).is_some_and(|place| place.numbers().into_iter().any(|n| number_text(n) == part)) {
            return Err(Error::Unsuitable("that book isn't part of this omnibus".into()));
        }
        self.conn.execute(
            "INSERT INTO omnibus_part_ratings (book_id, part, rating) VALUES (?1, ?2, ?3)
             ON CONFLICT (book_id, part) DO UPDATE SET rating = excluded.rating
             WHERE omnibus_part_ratings.rating IS NOT excluded.rating",
            params![book_id, part, rating],
        )?;
        Ok(())
    }

    /// Says where a book inside an omnibus starts (None: TBV works it out again).
    pub fn set_omnibus_part_start(
        &self,
        book_id: &str,
        part: &str,
        start: Option<f64>,
        label: &str,
    ) -> Result<()> {
        self.keep_part(book_id, part)?;
        self.conn.execute(
            "UPDATE omnibus_parts SET start = ?3, start_label = ?4, updated_at = ?5 WHERE book_id = ?1 AND part = ?2",
            params![book_id, part, start, if start.is_some() { label } else { "" }, now_utc()],
        )?;
        Ok(())
    }

    /// The reader opened an omnibus: its contents are kept for Book details,
    /// and each book inside that has no start yet gets one from them.
    pub fn omnibus_contents(
        &self,
        book_id: &str,
        contents: Vec<ContentsEntry>,
    ) -> Result<Vec<OmnibusPart>> {
        let Some(book) = self.book(book_id)? else {
            return Ok(Vec::new());
        };
        if omnibus_place(&book).is_none() {
            return Ok(Vec::new());
        }
        let contents: Vec<ContentsEntry> = contents
            .into_iter()
            .filter(|c| c.fraction.is_finite())
            .take(2000)
            .collect();
        self.set_setting(&contents_key(book_id), &serde_json::to_string(&contents)?)?;
        let parts = self.omnibus_parts_of(&book, true)?;
        if parts.iter().any(|p| p.start.is_none()) {
            let found = match_contents(
                &parts
                    .iter()
                    .map(|p| (p.number, p.title.clone()))
                    .collect::<Vec<_>>(),
                &contents,
            );
            for (part, at) in parts.iter().zip(found) {
                if let (None, Some(at)) = (part.start, at) {
                    let entry = &contents[at];
                    self.set_omnibus_part_start(
                        book_id,
                        &part.part,
                        Some(entry.fraction),
                        &entry.label,
                    )?;
                }
            }
        }
        self.omnibus_parts_of(&book, true)
    }

    /// The reader reached `fraction` of an omnibus: every book inside whose
    /// next book has started is ticked off (never taken off). Returns
    /// whether any was.
    pub fn omnibus_reached(&self, book_id: &str, fraction: f64) -> Result<bool> {
        let Some(book) = self.book(book_id)? else {
            return Ok(false);
        };
        let parts = self.omnibus_parts_of(&book, false)?;
        let mut ticked = false;
        for pair in parts.windows(2) {
            let (this, next) = (&pair[0], &pair[1]);
            if this.done || next.start.is_none_or(|s| fraction + 1e-4 < s) {
                continue;
            }
            self.keep_part(book_id, &this.part)?;
            let now = now_utc();
            self.conn.execute(
                "UPDATE omnibus_parts SET done_at = ?3, updated_at = ?3 WHERE book_id = ?1 AND part = ?2 AND done_at IS NULL",
                params![book_id, this.part, now],
            )?;
            ticked = true;
        }
        // The cover follows the book being read, as soon as reading starts.
        self.show_chosen_cover(book_id)?;
        Ok(ticked)
    }

    /// Covers that could be copied in for the books inside an omnibus that
    /// have none yet: from the person's own copies first, else the series
    /// list found online.
    pub fn omnibus_covers_to_copy(&self, book_id: &str) -> Result<Vec<CoverToCopy>> {
        let Some(book) = self.book(book_id)? else {
            return Ok(Vec::new());
        };
        let Some(place) = omnibus_place(&book) else {
            return Ok(Vec::new());
        };
        let parts = self.omnibus_parts_of(&book, false)?;
        let rows = self.cover_rows(book_id)?;
        let listed_books = self.series_list(&place.name)?;
        let mut out = Vec::new();
        for part in parts {
            let own = part
                .own_book_id
                .as_ref()
                .and_then(|id| self.cover_of(id).ok().flatten())
                .map(PathBuf::from);
            let has = |label: &str| rows.iter().any(|r| r.part == part.part && r.label == label);
            if let Some(file) = own {
                let label = "From your copy";
                if !has(label) {
                    out.push(CoverToCopy {
                        part: part.part.clone(),
                        label: label.into(),
                        source: CoverSource::File(file),
                    });
                }
                continue;
            }
            if rows.iter().any(|r| r.part == part.part) {
                continue;
            }
            let online = listed_books
                .iter()
                .find(|e| e.position.is_some_and(|p| (p - part.number).abs() < 1e-6))
                .and_then(|e| e.cover_url.clone());
            if let Some(url) = online {
                out.push(CoverToCopy {
                    part: part.part.clone(),
                    label: "Found online".into(),
                    source: CoverSource::Online(url),
                });
            }
        }
        Ok(out)
    }

    /// Copies the covers of the person's own copies (no network), and gives
    /// how many were added. The online ones are fetched by the app.
    pub fn copy_own_omnibus_covers(&self, book_id: &str) -> Result<usize> {
        let mut added = 0;
        for copy in self.omnibus_covers_to_copy(book_id)? {
            if let CoverSource::File(file) = &copy.source {
                if let Ok(bytes) = fs::read(file) {
                    let picture = match self.save_cover_picture(&bytes) {
                        Ok(picture) => picture,
                        Err(_) => self.save_raw_picture(&bytes, file)?,
                    };
                    self.add_cover_named(book_id, &copy.part, &copy.label, &picture, false)?;
                    added += 1;
                }
            }
        }
        Ok(added)
    }

    /// The book inside an omnibus being read now, as Book details and the
    /// reader name it ("4"), or "" for any other book.
    pub fn omnibus_current_part(&self, book_id: &str) -> Result<String> {
        let Some(book) = self.book(book_id)? else {
            return Ok(String::new());
        };
        let parts = self.omnibus_parts_of(&book, false)?;
        Ok(self.current_part(&book, &parts))
    }

    /// Picture files named in book covers, for sync and tidying.
    pub(crate) fn book_cover_pictures_missing(&self) -> Result<Vec<(String, PathBuf)>> {
        let pictures = self
            .conn
            .prepare("SELECT DISTINCT picture FROM book_covers WHERE deleted_at IS NULL AND picture LIKE 'picture:%'")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(pictures
            .iter()
            .map(|p| p.trim_start_matches("picture:"))
            .filter(|name| !name.contains(['/', '\\']) && !name.starts_with('.'))
            .map(|name| {
                (
                    format!("pictures/{name}"),
                    self.paths.pictures_dir.join(name),
                )
            })
            .filter(|(_, file)| !file.exists())
            .collect())
    }

    /// After a sync: books whose chosen cover (or omnibus ticks) changed
    /// elsewhere, or whose picture just arrived, show the right one.
    pub(crate) fn show_chosen_covers(&self) -> Result<()> {
        let books: Vec<String> = self
            .conn
            .prepare("SELECT DISTINCT book_id FROM book_covers WHERE deleted_at IS NULL UNION SELECT DISTINCT book_id FROM omnibus_parts")?
            .query_map([], |r| r.get(0))?
            .collect::<rusqlite::Result<_>>()?;
        for book_id in books {
            self.show_chosen_cover(&book_id)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;

    fn entry(label: &str, fraction: f64) -> ContentsEntry {
        ContentsEntry {
            label: label.into(),
            fraction,
        }
    }

    fn picture(colour: u8) -> Vec<u8> {
        let image = image::RgbImage::from_pixel(20, 30, image::Rgb([colour, 10, 10]));
        let mut bytes = Vec::new();
        image
            .write_to(
                &mut std::io::Cursor::new(&mut bytes),
                image::ImageFormat::Png,
            )
            .unwrap();
        bytes
    }

    #[test]
    fn headings_say_which_book_they_start() {
        assert_eq!(heading_number("Book Two: The Dark"), Some(2));
        assert_eq!(heading_number("BOOK III"), Some(3));
        assert_eq!(heading_number("Volume 4"), Some(4));
        assert_eq!(heading_number("The Second Book"), Some(2));
        assert_eq!(heading_number("Chapter 2"), None);
    }

    #[test]
    fn contents_are_matched_by_title_then_by_number_in_order() {
        let contents = vec![
            entry("Title Page", 0.0),
            entry("Book One: Mort", 0.01),
            entry("Chapter 1", 0.02),
            entry("Book Two", 0.3),
            entry("Chapter 1", 0.31),
            entry("Sourcery", 0.6),
        ];
        let parts = vec![
            (1.0, String::new()),
            (2.0, String::new()),
            (3.0, "Sourcery".to_string()),
        ];
        assert_eq!(
            match_contents(&parts, &contents),
            vec![Some(1), Some(3), Some(5)]
        );
        // An omnibus of books 4 to 6 that numbers its books from one.
        let contents = vec![
            entry("Book One", 0.0),
            entry("Book Two", 0.4),
            entry("Book Three", 0.7),
        ];
        let parts = vec![
            (4.0, String::new()),
            (5.0, String::new()),
            (6.0, String::new()),
        ];
        assert_eq!(
            match_contents(&parts, &contents),
            vec![Some(0), Some(1), Some(2)]
        );
    }

    fn add(library: &mut Library, dir: &Path, title: &str, cover: bool, extra: &str) -> String {
        let path = dir.join(format!("{title}.epub"));
        write_test_epub_with(&path, title, "Austin Beck", cover, extra);
        library.import_files(&[path]);
        library
            .library_page(&Default::default())
            .unwrap()
            .books
            .into_iter()
            .find(|b| b.title == title)
            .unwrap()
            .id
            .to_string()
    }

    fn omnibus(library: &mut Library, dir: &Path) -> String {
        add(
            library,
            dir,
            "Wild Wastes Omnibus",
            false,
            r#"<meta name="calibre:series" content="Wild Wastes 1-3"/>"#,
        )
    }

    #[test]
    fn an_omnibus_ticks_its_books_and_its_cover_follows_the_one_being_read() {
        let (dir, mut library) = open_temp_library();
        let id = omnibus(&mut library, dir.path());
        let covers = library.book_covers(&id).unwrap();
        let parts = &covers.omnibus.as_ref().unwrap().parts;
        assert_eq!(
            parts.iter().map(|p| p.part.as_str()).collect::<Vec<_>>(),
            ["1", "2", "3"]
        );
        assert_eq!(covers.groups.len(), 4);
        assert_eq!(covers.current, "");

        library.set_status(&id, ReadStatus::InProgress).unwrap();
        let first = library
            .add_book_cover(&id, "1", "Book one's cover", &picture(200), false)
            .unwrap();
        let second = library
            .add_book_cover(&id, "2", "Book two's cover", &picture(100), false)
            .unwrap();
        let parts = library
            .omnibus_contents(
                &id,
                vec![
                    entry("Book One", 0.0),
                    entry("Book Two", 0.4),
                    entry("Book Three", 0.7),
                ],
            )
            .unwrap();
        assert_eq!(
            parts.iter().map(|p| p.start).collect::<Vec<_>>(),
            [Some(0.0), Some(0.4), Some(0.7)]
        );

        // Reading into book two ticks book one, and book two's cover shows.
        assert!(library.omnibus_reached(&id, 0.45).unwrap());
        let covers = library.book_covers(&id).unwrap();
        assert_eq!(covers.current, "2");
        assert!(covers.omnibus.unwrap().parts[0].done);
        let shown = fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap();
        let second_file = library
            .cover_rows(&id)
            .unwrap()
            .into_iter()
            .find(|r| r.id == second)
            .unwrap()
            .picture;
        assert_eq!(
            shown,
            fs::read(library.cover_picture_file(&second_file).unwrap()).unwrap()
        );

        // Taking book one's tick off brings its cover back.
        library.set_omnibus_part_done(&id, "1", false).unwrap();
        assert_eq!(library.book_covers(&id).unwrap().current, "1");
        let first_file = library
            .cover_rows(&id)
            .unwrap()
            .into_iter()
            .find(|r| r.id == first)
            .unwrap()
            .picture;
        assert_eq!(
            fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(),
            fs::read(library.cover_picture_file(&first_file).unwrap()).unwrap()
        );
    }

    #[test]
    fn omnibus_ratings_persist_independently_of_parent_own_copy_and_reading_state() {
        let (dir, mut library) = open_temp_library();
        let id = omnibus(&mut library, dir.path());
        let own = add(&mut library, dir.path(), "First Wild Waste", false,
            r#"<meta name="calibre:series" content="Wild Wastes"/><meta name="calibre:series_index" content="1"/>"#);
        library.set_rating(&id, Some(2.0)).unwrap();
        library.set_rating(&own, Some(3.0)).unwrap();
        library.set_omnibus_part_rating(&id, "1", Some(4.75)).unwrap();
        library.set_omnibus_part_rating(&id, "2", Some(0.25)).unwrap();
        library.set_omnibus_part_done(&id, "1", true).unwrap();
        library.set_omnibus_part_start(&id, "1", Some(0.1), "Book One").unwrap();
        assert!(library.set_omnibus_part_rating(&id, "1", Some(3.3)).is_err());
        assert!(library.set_omnibus_part_rating(&id, "4", Some(5.0)).is_err());
        assert!(library.set_omnibus_part_rating(&own, "1", Some(5.0)).is_err());

        let paths = library.paths.clone();
        drop(library);
        let library = Library::open(paths).unwrap();
        let covers = library.book_covers(&id).unwrap();
        let parts = covers.omnibus.unwrap().parts;
        assert_eq!(parts.iter().map(|p| p.rating).collect::<Vec<_>>(), [Some(4.75), Some(0.25), None]);
        assert!(parts[0].done);
        assert_eq!(parts[0].start, Some(0.1));
        library.set_omnibus_part_rating(&id, "1", None).unwrap();
        let parts = library.book_covers(&id).unwrap().omnibus.unwrap().parts;
        assert_eq!(parts[0].rating, None);
        assert_eq!(parts[1].rating, Some(0.25));
        assert_eq!(library.book(&id).unwrap().unwrap().rating, Some(2.0));
        assert_eq!(library.book(&own).unwrap().unwrap().rating, Some(3.0));
    }

    #[test]
    fn a_removed_copys_cover_is_kept_as_an_alternate() {
        let (dir, mut library) = open_temp_library();
        let keep = add(&mut library, dir.path(), "Survivors", true, "");
        let going = add(&mut library, dir.path(), "Survivors Mobi", true, "");
        library
            .add_book_cover(&going, "", "Its own art", &picture(90), true)
            .unwrap();
        let own = fs::read(library.cover_of(&keep).unwrap().unwrap()).unwrap();
        let theirs = fs::read(library.cover_of(&going).unwrap().unwrap()).unwrap();

        let id = library.keep_cover_from(&keep, &going, "MOBI cover").unwrap();
        // The kept copy still shows its own cover.
        assert_eq!(
            fs::read(library.cover_of(&keep).unwrap().unwrap()).unwrap(),
            own
        );
        let covers = library.book_covers(&keep).unwrap();
        let kept = covers.groups[0]
            .covers
            .iter()
            .find(|c| c.id == id)
            .expect("the alternate is listed under Covers");
        assert_eq!(kept.label, "MOBI cover");
        assert!(!kept.chosen);
        // Choosing it shows the removed copy's artwork.
        library.choose_book_cover(&keep, &id).unwrap();
        assert_eq!(
            fs::read(library.cover_of(&keep).unwrap().unwrap()).unwrap(),
            theirs
        );

        let bare = add(&mut library, dir.path(), "No Art", false, "");
        assert!(library.keep_cover_from(&keep, &bare, "EPUB cover").is_err());
    }

    #[test]
    fn variant_covers_switch_and_the_original_stays() {
        let (dir, mut library) = open_temp_library();
        let id = add(&mut library, dir.path(), "Saga", true, "");
        let own = fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap();
        let variant = library
            .add_book_cover(&id, "", "Variant B", &picture(50), true)
            .unwrap();
        let covers = library.book_covers(&id).unwrap();
        let group = &covers.groups[0];
        assert_eq!(
            group
                .covers
                .iter()
                .map(|c| (c.label.as_str(), c.chosen))
                .collect::<Vec<_>>(),
            [("Original cover", false), ("Variant B", true)]
        );
        assert_ne!(
            fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(),
            own
        );

        // Back to the book's own, and the variant is still there.
        library.choose_book_cover(&id, &original_id(&id)).unwrap();
        assert_eq!(
            fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(),
            own
        );
        library.choose_book_cover(&id, &variant).unwrap();
        library.remove_book_cover(&id, &variant).unwrap();
        assert_eq!(
            fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(),
            own
        );
        // The original can't go while it's the only cover.
        assert!(library.remove_book_cover(&id, &original_id(&id)).is_err());

        // With another, it can: the other shows, and a reset brings it back.
        library.add_book_cover(&id, "", "Variant C", &picture(90), false).unwrap();
        library.remove_book_cover(&id, &original_id(&id)).unwrap();
        let labels = |library: &Library| {
            library.book_covers(&id).unwrap().groups[0]
                .covers
                .iter()
                .map(|c| (c.label.clone(), c.chosen))
                .collect::<Vec<_>>()
        };
        assert_eq!(labels(&library), [("Variant C".to_string(), true)]);
        assert_ne!(fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(), own);
        library.reset_details(&id, true).unwrap();
        assert_eq!(
            labels(&library),
            [("Original cover".to_string(), true), ("Variant C".to_string(), false)]
        );
        assert_eq!(fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(), own);
    }

    #[test]
    fn own_copies_lend_their_covers_and_their_read_marks() {
        let (dir, mut library) = open_temp_library();
        let id = omnibus(&mut library, dir.path());
        let two = add(
            &mut library,
            dir.path(),
            "Wild Wastes Two",
            true,
            r#"<meta name="calibre:series" content="Wild Wastes"/><meta name="calibre:series_index" content="2"/>"#,
        );
        library.set_status(&two, ReadStatus::Read).unwrap();
        assert_eq!(library.copy_own_omnibus_covers(&id).unwrap(), 1);
        let parts = library.book_covers(&id).unwrap().omnibus.unwrap().parts;
        assert_eq!(
            (parts[1].title.as_str(), parts[1].done_by.as_deref()),
            ("Wild Wastes Two", Some("own copy"))
        );
        assert!(!parts[0].done);
        // The copy can go; its cover stays with the omnibus.
        let picture = library
            .cover_rows(&id)
            .unwrap()
            .into_iter()
            .find(|r| r.part == "2")
            .unwrap()
            .picture;
        library.delete_book(&two).unwrap();
        assert!(library.cover_picture_file(&picture).is_some());
        let parts = library.book_covers(&id).unwrap().omnibus.unwrap().parts;
        assert_eq!(parts[1].title, "");
        // Copying twice adds nothing.
        assert_eq!(library.copy_own_omnibus_covers(&id).unwrap(), 0);
    }

    #[test]
    fn the_series_list_found_online_names_the_books_inside_and_lends_covers() {
        let (dir, mut library) = open_temp_library();
        let id = omnibus(&mut library, dir.path());
        let entry = |title: &str, n: f64| crate::series::SeriesEntry {
            title: title.into(),
            position: Some(n),
            authors: vec!["Austin Beck".into()],
            cover_url: Some(format!("https://covers.example/{n}.jpg")),
            source: "test".into(),
            published: None,
            ..Default::default()
        };
        library.save_series_found("Wild Wastes", vec![entry("Eleven", 1.0), entry("Twelve", 2.0), entry("Thirteen", 3.0)]).unwrap();
        let parts = library.book_covers(&id).unwrap().omnibus.unwrap().parts;
        assert_eq!(parts.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["Eleven", "Twelve", "Thirteen"]);
        let copies = library.omnibus_covers_to_copy(&id).unwrap();
        assert_eq!(copies.len(), 3);
        assert_eq!(copies[1].source, CoverSource::Online("https://covers.example/2.jpg".into()));
    }
}
