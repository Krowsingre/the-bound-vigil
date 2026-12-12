//! Where Finished marks come from (embre, 12 December: books marked
//! Finished that they never marked, with no finished date).
//!
//! A trigger on `books` (migration v64) records every change to Finished in
//! `status_marks`, with the source that the code doing it set in
//! `status_mark_source` through [`Library::marking`]. Kept on this device
//! only. Also the list of Finished books with no date, for tidying them up.

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::error::Result;
use crate::library::Library;
use crate::model::BookId;

/// What marked a book Finished, as `status_marks.source` keeps it.
pub mod source {
    /// You, from a book's menu, the reader or a selection.
    pub const YOU: &str = "you";
    /// An omnibus you marked Finished, which marks the books it holds.
    pub const OMNIBUS: &str = "omnibus";
    pub const GOODREADS: &str = "goodreads";
    pub const KINDLE: &str = "kindle";
    /// Two copies merged as duplicates; the kept one took the other's mark.
    pub const MERGE: &str = "merge";
    /// Another device's change, arriving by sync.
    pub const SYNC: &str = "sync";
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusMark {
    /// One of [`source`], or `unknown`.
    pub source: String,
    /// More about it: the Goodreads row matched, the omnibus's title.
    pub detail: String,
    pub at: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UndatedFinished {
    pub book_id: BookId,
    pub title: String,
    pub authors: Vec<String>,
    /// None for books marked before TBV kept track.
    pub mark: Option<StatusMark>,
}

impl Library {
    /// Runs `work` with any book it marks Finished recorded as marked by
    /// `source`. The innermost one counts, so an omnibus marked by you
    /// records its books as marked by the omnibus.
    pub(crate) fn marking<T>(&self, source: &str, detail: &str, work: impl FnOnce() -> Result<T>) -> Result<T> {
        let outer: Option<(String, String)> =
            self.conn.query_row("SELECT source, detail FROM status_mark_source LIMIT 1", [], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
        self.set_mark_source(Some((source, detail)))?;
        let done = work();
        self.set_mark_source(outer.as_ref().map(|(s, d)| (s.as_str(), d.as_str())))?;
        done
    }

    fn set_mark_source(&self, to: Option<(&str, &str)>) -> Result<()> {
        self.conn.execute("DELETE FROM status_mark_source", [])?;
        if let Some((source, detail)) = to {
            self.conn.execute("INSERT INTO status_mark_source (source, detail) VALUES (?1, ?2)", params![source, detail])?;
        }
        Ok(())
    }

    /// Clears a source left behind by a run that stopped part way.
    pub(crate) fn forget_mark_source(&self) -> Result<()> {
        self.set_mark_source(None)
    }

    /// What marked this book Finished, when TBV knows.
    pub fn status_mark(&self, book_id: &str) -> Result<Option<StatusMark>> {
        Ok(self
            .conn
            .query_row(
                "SELECT m.source, m.detail, m.at FROM status_marks m JOIN books b ON b.id = m.book_id
                 WHERE m.book_id = ?1 AND b.status = 'read'",
                params![book_id],
                |r| Ok(StatusMark { source: r.get(0)?, detail: r.get(1)?, at: r.get(2)? }),
            )
            .optional()?)
    }

    /// Books in the library marked Finished with no finished date, by title.
    /// Marking a book Finished yourself always gives it a date, so these were
    /// marked some other way.
    pub fn undated_finished(&self) -> Result<Vec<UndatedFinished>> {
        let mut statement = self.conn.prepare(
            "SELECT b.id, b.title, b.authors, m.source, m.detail, m.at FROM books b
             LEFT JOIN status_marks m ON m.book_id = b.id
             WHERE b.status = 'read' AND b.finished_at IS NULL AND b.deleted_at IS NULL AND b.same_as IS NULL
             ORDER BY b.title COLLATE NOCASE",
        )?;
        let rows = statement.query_map([], |r| {
            let authors: String = r.get(2)?;
            let source: Option<String> = r.get(3)?;
            Ok(UndatedFinished {
                book_id: r.get(0)?,
                title: r.get(1)?,
                authors: serde_json::from_str(&authors).unwrap_or_default(),
                mark: match source {
                    Some(source) => Some(StatusMark { source, detail: r.get(4)?, at: r.get(5)? }),
                    None => None,
                },
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Takes the Finished mark off these books, if they're still Finished
    /// with no date. A book with reading progress goes back to In progress,
    /// keeping its place; others go back to Unread. Returns how many changed.
    pub fn unmark_undated_finished(&self, book_ids: &[BookId]) -> Result<u32> {
        let tx = self.conn.unchecked_transaction()?;
        let mut changed = 0;
        for id in book_ids {
            changed += tx.execute(
                "UPDATE books SET status = CASE WHEN COALESCE(total_progression, 0) > 0 THEN 'in_progress' ELSE 'unread' END
                 WHERE id = ?1 AND status = 'read' AND finished_at IS NULL AND deleted_at IS NULL",
                params![id],
            )? as u32;
        }
        tx.commit()?;
        for id in book_ids {
            self.remember_reading(id)?;
        }
        Ok(changed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;
    use crate::model::{ImportResult, ReadStatus};

    fn library_with_books(titles: &[&str]) -> (tempfile::TempDir, Library, Vec<BookId>) {
        let (dir, mut library) = open_temp_library();
        let ids = titles
            .iter()
            .enumerate()
            .map(|(i, title)| {
                let path = dir.path().join(format!("{i}.epub"));
                write_test_epub_with(&path, title, "Someone", false, "");
                let ImportResult::Imported { book_id, .. } = library.import_files(&[path]).remove(0) else { panic!() };
                book_id
            })
            .collect();
        (dir, library, ids)
    }

    #[test]
    fn records_who_marked_a_book_finished() {
        let (_dir, library, ids) = library_with_books(&["One", "Two", "Three"]);
        library.set_status(&ids[0], ReadStatus::Read).unwrap();
        assert_eq!(library.status_mark(&ids[0]).unwrap().unwrap().source, source::YOU);

        library.marking(source::GOODREADS, "Two by Someone", || {
            library.conn.execute("UPDATE books SET status = 'read' WHERE id = ?1", params![ids[1]])?;
            Ok(())
        })
        .unwrap();
        let mark = library.status_mark(&ids[1]).unwrap().unwrap();
        assert_eq!((mark.source.as_str(), mark.detail.as_str()), (source::GOODREADS, "Two by Someone"));

        // Nothing set: unknown, so a missed path still shows up.
        library.conn.execute("UPDATE books SET status = 'read' WHERE id = ?1", params![ids[2]]).unwrap();
        assert_eq!(library.status_mark(&ids[2]).unwrap().unwrap().source, "unknown");

        // Unmarked: forgotten.
        library.set_status(&ids[0], ReadStatus::Unread).unwrap();
        assert_eq!(library.status_mark(&ids[0]).unwrap(), None);
    }

    #[test]
    fn lists_and_unmarks_finished_books_with_no_date() {
        let (_dir, library, ids) = library_with_books(&["Alpha", "Beta", "Gamma"]);
        library.set_status(&ids[0], ReadStatus::Read).unwrap(); // dated
        library.conn.execute("UPDATE books SET status = 'read', total_progression = 0.4 WHERE id = ?1", params![ids[1]]).unwrap();
        library.conn.execute("UPDATE books SET status = 'read' WHERE id = ?1", params![ids[2]]).unwrap();
        let undated: Vec<_> = library.undated_finished().unwrap().into_iter().map(|u| u.book_id).collect();
        assert_eq!(undated, vec![ids[1].clone(), ids[2].clone()]);

        assert_eq!(library.unmark_undated_finished(&[ids[0].clone(), ids[1].clone(), ids[2].clone()]).unwrap(), 2);
        assert_eq!(library.book(&ids[0]).unwrap().unwrap().status, ReadStatus::Read);
        let beta = library.book(&ids[1]).unwrap().unwrap();
        assert_eq!(beta.status, ReadStatus::InProgress);
        assert_eq!(library.book(&ids[2]).unwrap().unwrap().status, ReadStatus::Unread);
        assert!(library.undated_finished().unwrap().is_empty());
    }
}
