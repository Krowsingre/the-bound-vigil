//! A book's details travelling with it to Oathkin (embre, 3 December). Only
//! the file used to go, so a book arrived with nothing but what its file
//! says: a series named by hand, or found online, was lost, and the books of
//! a series didn't come together on the other side.
//!
//! Now each book takes its layers along, as they are: the details found
//! online (with where from) and the person's own edits, and the covers added
//! to it. They're kept in the same layers on arrival, so "Reset to the
//! file's details" there still goes back to what the file says. The file
//! itself is never changed.
//!
//! Books are matched by their id, which is the hash of the file, so the
//! receiving library finds the same id for the same file.

use std::collections::BTreeMap;

use base64::engine::general_purpose::STANDARD;
use base64::Engine;
use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::details::{clean_value, FIELDS};
use crate::error::Result;
use crate::library::Library;
use crate::time::now_utc;

/// What goes with one send, by book id.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
pub struct SentBooks {
    /// Raised if the layout ever changes in a way older TBVs can't read.
    pub version: u32,
    pub books: BTreeMap<String, SentDetails>,
}

/// One book's details beyond its file.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentDetails {
    /// Found online (or by hand from a search), by field: the value and where from.
    #[serde(default)]
    pub fetched: BTreeMap<String, SentValue>,
    /// The person's own edits, by field. An empty value hides the others.
    #[serde(default)]
    pub edited: BTreeMap<String, String>,
    /// Covers added to the book.
    #[serde(default)]
    pub covers: Vec<SentCover>,
    /// The cover shown, for a book whose file has none (filled from online).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filled_cover: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SentValue {
    pub value: String,
    pub source: String,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SentCover {
    /// "" for the book itself, or a book inside an omnibus ("4").
    #[serde(default)]
    pub part: String,
    #[serde(default)]
    pub label: String,
    /// The picture, base64.
    pub picture: String,
    /// The one picked for its group.
    #[serde(default)]
    pub picked: bool,
}

pub const VERSION: u32 = 1;
/// Covers past this (each, as sent) stay behind, so one huge picture can't hold up a send.
const MAX_COVER: usize = 6 * 1024 * 1024;
/// And all of a book's covers together.
const MAX_COVERS: usize = 24 * 1024 * 1024;
/// Where fetched details may say they came from (as `Library::save_fetched`).
const SOURCES: &[&str] = &["google", "openlibrary", "audible", "apple", "hardcover", "musicbrainz", "applemusic", "page"];

impl Library {
    /// A book's details to send along with its file.
    pub fn details_to_send(&self, book_id: &str) -> Result<SentDetails> {
        let mut details = SentDetails::default();
        // What the file says is read again from the file there, so only the rest goes.
        let mut statement = self.conn.prepare("SELECT field, value, source FROM metadata_fetched WHERE book_id = ?1 AND source != 'file'")?;
        let fetched = statement.query_map(params![book_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?, r.get::<_, String>(2)?)))?;
        for row in fetched {
            let (field, value, source) = row?;
            if let Some(value) = value.filter(|_| FIELDS.contains(&field.as_str())) {
                details.fetched.insert(field, SentValue { value, source });
            }
        }
        let mut statement = self.conn.prepare("SELECT field, value FROM metadata_overrides WHERE book_id = ?1")?;
        let edited = statement.query_map(params![book_id], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?;
        for row in edited {
            let (field, value) = row?;
            // Only details of the book (not, say, being kept out of a Find alike group).
            if FIELDS.contains(&field.as_str()) {
                details.edited.insert(field, value.unwrap_or_default());
            }
        }
        let mut total = 0;
        for (part, label, bytes, picked) in self.covers_to_send(book_id)? {
            if bytes.len() > MAX_COVER || total + bytes.len() > MAX_COVERS {
                continue;
            }
            total += bytes.len();
            details.covers.push(SentCover { part, label, picture: STANDARD.encode(&bytes), picked });
        }
        if details.covers.is_empty() && self.original_cover(book_id)?.is_none() {
            // A cover filled in from online for a book that came without one.
            if let Some(bytes) = self.cover_of(&book_id.to_string())?.and_then(|c| std::fs::read(c).ok()).filter(|b| b.len() <= MAX_COVER) {
                details.filled_cover = Some(STANDARD.encode(&bytes));
            }
        }
        Ok(details)
    }

    /// Details that came with a book from Oathkin, kept in the same layers
    /// as they were sent in. What this library already has of its own for
    /// the book (it was here before, say) stays as it is.
    pub fn apply_sent_details(&self, book_id: &str, details: &SentDetails) -> Result<()> {
        let here = self
            .conn
            .query_row("SELECT 1 FROM books WHERE id = ?1 AND deleted_at IS NULL", params![book_id], |_| Ok(()))
            .optional()?
            .is_some();
        if !here {
            return Ok(());
        }
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for (field, sent) in &details.fetched {
            if !SOURCES.contains(&sent.source.as_str()) {
                continue;
            }
            let Ok(value) = clean_value(field, &sent.value) else { continue };
            if value.is_empty() || value == "[]" {
                continue;
            }
            // Over what the file says, never over what was found here.
            tx.execute(
                "INSERT INTO metadata_fetched (book_id, field, value, source, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)
                 ON CONFLICT(book_id, field) DO UPDATE SET value = excluded.value, source = excluded.source,
                    updated_at = excluded.updated_at
                 WHERE metadata_fetched.source = 'file'",
                params![book_id, field, value, sent.source, now],
            )?;
        }
        for (field, value) in &details.edited {
            // An empty edit is kept empty: it hides the others, as it did there.
            let value = if value.is_empty() {
                if !FIELDS.contains(&field.as_str()) || matches!(field.as_str(), "title" | "authors") {
                    continue;
                }
                String::new()
            } else {
                match clean_value(field, value) {
                    Ok(v) => v,
                    Err(_) => continue,
                }
            };
            tx.execute(
                "INSERT OR IGNORE INTO metadata_overrides (book_id, field, value, updated_at) VALUES (?1, ?2, ?3, ?4)",
                params![book_id, field, value, now],
            )?;
        }
        tx.commit()?;

        if !details.covers.is_empty() && !self.has_added_covers(book_id)? {
            for cover in &details.covers {
                let Ok(bytes) = STANDARD.decode(&cover.picture) else { continue };
                if bytes.len() > MAX_COVER {
                    continue;
                }
                if let Err(e) = self.add_sent_cover(book_id, cover.part.trim(), &cover.label, &bytes, cover.picked) {
                    eprintln!("a cover sent with a book couldn't be kept: {e}");
                }
            }
            self.show_chosen_cover(book_id)?;
        }
        if let Some(bytes) = details.filled_cover.as_deref().and_then(|p| STANDARD.decode(p).ok()) {
            // Only when the file brought no cover of its own.
            let _ = self.fill_cover(book_id, &bytes);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::details::DetailChange;
    use crate::epub::tests::write_test_epub;
    use crate::library::tests::open_temp_library;
    use crate::model::BookId;

    fn import(library: &mut Library, dir: &std::path::Path, title: &str) -> BookId {
        let path = dir.join(format!("{title}.epub"));
        write_test_epub(&path, title, "Mary Shelley", false);
        library.import_files(&[path]);
        library.home().unwrap().recently_added.into_iter().find(|b| b.title == title).unwrap().id
    }

    fn png(colour: [u8; 3]) -> Vec<u8> {
        let mut bytes = Vec::new();
        image::RgbImage::from_pixel(4, 6, image::Rgb(colour)).write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Png).unwrap();
        bytes
    }

    fn field<'a>(details: &'a crate::details::BookDetails, name: &str) -> &'a crate::details::DetailField {
        details.fields.iter().find(|f| f.field == name).unwrap()
    }

    #[test]
    fn a_series_set_by_hand_and_found_online_arrives_with_the_book_and_resets_there() {
        let (dir, mut sender) = open_temp_library();
        let id = import(&mut sender, dir.path(), "The Last Man");
        let mut found = BTreeMap::new();
        found.insert("series".to_string(), "Found Series".to_string());
        found.insert("synopsis".to_string(), "Found online.".to_string());
        sender.save_fetched(&id, "hardcover", &found).unwrap();
        sender
            .edit_details(
                std::slice::from_ref(&id),
                &[
                    DetailChange { field: "series".into(), value: Some("Shelley Novels".into()) },
                    DetailChange { field: "series_index".into(), value: Some("2".into()) },
                    DetailChange { field: "title".into(), value: Some("The Last Man (1826)".into()) },
                ],
            )
            .unwrap();
        sender.add_book_cover(&id, "", "Your picture", &png([10, 200, 10]), true).unwrap();
        let sent = SentBooks { version: VERSION, books: [(id.clone(), sender.details_to_send(&id).unwrap())].into() };
        let wire = serde_json::to_string(&sent).unwrap();

        // The same file in another library is the same book.
        let other = tempfile::tempdir().unwrap();
        let (_d2, mut receiver) = open_temp_library();
        let there = import(&mut receiver, other.path(), "The Last Man");
        assert_eq!(there, id);
        let got: SentBooks = serde_json::from_str(&wire).unwrap();
        receiver.apply_sent_details(&there, &got.books[&there]).unwrap();

        let book = receiver.book(&there).unwrap().unwrap();
        assert_eq!(book.title, "The Last Man (1826)");
        assert_eq!(book.series.as_deref(), Some("Shelley Novels"));
        assert_eq!(book.series_index, Some(2.0));
        let details = receiver.book_details(&there).unwrap();
        assert_eq!(field(&details, "series").fetched.as_deref(), Some("Found Series"));
        assert_eq!(field(&details, "series").fetched_from.as_deref(), Some("hardcover"));
        assert_eq!(field(&details, "synopsis").fetched.as_deref(), Some("Found online."));
        assert!(receiver.has_added_covers(&there).unwrap());

        // Reset there goes back to what the file says.
        receiver.reset_details(&there, true).unwrap();
        let book = receiver.book(&there).unwrap().unwrap();
        assert_eq!(book.title, "The Last Man");
        assert_eq!(book.series, None);
    }

    #[test]
    fn a_cover_shown_because_the_own_one_was_removed_goes_as_picked() {
        let (dir, mut library) = open_temp_library();
        let path = dir.path().join("Lodore.epub");
        write_test_epub(&path, "Lodore", "Mary Shelley", true);
        library.import_files(&[path]);
        let id = library.home().unwrap().recently_added[0].id.clone();
        library.add_book_cover(&id, "", "Other", &png([1, 2, 200]), false).unwrap();
        library.remove_book_cover(&id, &format!("orig:{id}")).unwrap();
        let sent = library.details_to_send(&id).unwrap();
        assert_eq!(sent.covers.len(), 1);
        assert!(sent.covers[0].picked);
    }

    #[test]
    fn what_the_receiver_already_has_stays() {
        let (dir, mut sender) = open_temp_library();
        let id = import(&mut sender, dir.path(), "Mathilda");
        sender.edit_details(std::slice::from_ref(&id), &[DetailChange { field: "series".into(), value: Some("Theirs".into()) }]).unwrap();
        let sent = sender.details_to_send(&id).unwrap();

        let other = tempfile::tempdir().unwrap();
        let (_d2, mut receiver) = open_temp_library();
        let there = import(&mut receiver, other.path(), "Mathilda");
        receiver.edit_details(std::slice::from_ref(&there), &[DetailChange { field: "series".into(), value: Some("Mine".into()) }]).unwrap();
        receiver.apply_sent_details(&there, &sent).unwrap();
        assert_eq!(receiver.book(&there).unwrap().unwrap().series.as_deref(), Some("Mine"));
    }

    #[test]
    fn unknown_sources_and_fields_are_left_out() {
        let (dir, mut library) = open_temp_library();
        let id = import(&mut library, dir.path(), "Valperga");
        let mut sent = SentDetails::default();
        sent.fetched.insert("series".into(), SentValue { value: "Nope".into(), source: "elsewhere".into() });
        sent.edited.insert("not_a_field".into(), "x".into());
        sent.edited.insert("series_index".into(), "not a number".into());
        library.apply_sent_details(&id, &sent).unwrap();
        let details = library.book_details(&id).unwrap();
        assert!(field(&details, "series").fetched.is_none());
        assert!(field(&details, "series_index").edited.is_none());
    }
}
