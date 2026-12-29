//! Builds the Home screen's view model in one query pass, so the UI never
//! makes a database call per card.

use std::path::Path;

use rusqlite::{params, Row};

use crate::error::Result;
use crate::library::Library;
use crate::model::*;
use crate::time::now_utc;

const RECENTLY_ADDED_LIMIT: u32 = 5;
/** How many newest books are looked at to fill Recently added's cards. */
const RECENTLY_ADDED_LOOK: u32 = 200;

/// The newest books for `cards` cards, a series' books stacked into one card
/// as Sanctum shows them (embre, 2 December): every book of a series that
/// has a card comes along, so the stack is whole, and counts once.
fn first_cards(books: Vec<BookPreview>, cards: usize) -> Vec<BookPreview> {
    let key = |b: &BookPreview| b.series.as_deref().map(str::trim).filter(|s| !s.is_empty()).map(str::to_lowercase);
    let mut chosen: Vec<Option<String>> = Vec::new();
    let mut out = Vec::new();
    for book in books {
        let k = key(&book);
        let has_card = k.is_some() && chosen.contains(&k);
        if !has_card {
            if chosen.len() >= cards {
                continue;
            }
            chosen.push(k);
        }
        out.push(book);
    }
    out
}
/// How long a book counts as recently added (embre, 2026-10-23).
pub(crate) const RECENT_DAYS: i64 = 7;

/// When a book added now stops counting as recently added, as stored.
fn recent_since() -> String {
    (chrono::Utc::now() - chrono::Duration::days(RECENT_DAYS)).to_rfc3339_opts(chrono::SecondsFormat::Millis, true)
}
const IN_PROGRESS_LIMIT: u32 = 4;
const COLLECTIONS_LIMIT: u32 = 4;
const ANNOTATIONS_LIMIT: u32 = 2;
const SUGGESTED_LIMIT: usize = 6;

/// Effective metadata: your edit if there is one, else details fetched online
/// (or read from the file beyond the basics), else the book's own.
pub(crate) const BOOK_COLUMNS: &str = concat!(r#"
    SELECT b.id,
           COALESCE(o_title.value, f_title.value, b.title),
           COALESCE(o_authors.value, f_authors.value, b.authors),
           b.format,
           COALESCE(o_synopsis.value, f_synopsis.value, b.synopsis),
           b.added_at, b.last_opened_at, b.status, b.total_progression, b.resume_locator,
           lf.path, lf.cover_path,
           COALESCE(o_series.value, f_series.value, b.series),
           CASE WHEN o_series_index.value = '' THEN NULL ELSE COALESCE(CAST(o_series_index.value AS REAL), CAST(NULLIF(f_series_index.value, '') AS REAL), b.series_index) END,
           b.favorite, b.want_to_read,
           COALESCE(b.stars, b.rating), b.finished_at,
           (SELECT json_group_array(tag) FROM (SELECT t.tag FROM book_tags t
             WHERE t.book_id = b.id AND t.removed_at IS NULL ORDER BY t.tag COLLATE NOCASE)),
           "#, crate::in_cloud_sql!(), r#",
           COALESCE(o_genres.value, f_genres.value),
           (SELECT ab.duration_ms FROM audiobooks ab WHERE ab.book_id = b.id),
           COALESCE((SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'narrators'),
                    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'narrators'),
                    (SELECT ab.narrators FROM audiobooks ab WHERE ab.book_id = b.id)),
           tbv_language(COALESCE(o_language.value, f_language.value, b.language)),
           (EXISTS (SELECT 1 FROM audiobooks ab JOIN books e ON e.id = ab.ebook_id
             WHERE ab.book_id = b.id AND e.deleted_at IS NULL)
            OR EXISTS (SELECT 1 FROM audiobooks ab JOIN books a ON a.id = ab.book_id
             WHERE ab.ebook_id = b.id AND a.deleted_at IS NULL)),
           b.phone_wanted, b.phone_has, b.pinned_at, b.audio_type,
           COALESCE((SELECT e.total_progression FROM audiobooks ab JOIN books e ON e.id = ab.ebook_id
                      WHERE ab.book_id = b.id AND e.deleted_at IS NULL),
                    (SELECT a.total_progression FROM audiobooks ab JOIN books a ON a.id = ab.book_id
                      WHERE ab.ebook_id = b.id AND a.deleted_at IS NULL LIMIT 1)),
           o_series_list.value
"#);

/// Whether an audiobook has its ebook, or an ebook its audiobook: the same
/// test as the paired column above, for Resonance's switch.
pub(crate) const PAIRED: &str = "(EXISTS (SELECT 1 FROM audiobooks ab JOIN books e ON e.id = ab.ebook_id
     WHERE ab.book_id = b.id AND e.deleted_at IS NULL)
    OR EXISTS (SELECT 1 FROM audiobooks ab JOIN books a ON a.id = ab.book_id
     WHERE ab.ebook_id = b.id AND a.deleted_at IS NULL))";

/// Leaves out a book when a newer copy of it (same title and first author,
/// in another file) is in the library, so lists of what's new show each
/// book once. Asked book by book, so quick for a short list (Sanctum's).
pub(crate) const NEWEST_COPY: &str = "NOT EXISTS (SELECT 1 FROM books d
    WHERE d.id != b.id AND d.deleted_at IS NULL AND d.same_as IS NULL
      AND tbv_fold(d.title) = tbv_fold(b.title)
      AND lower(COALESCE(json_extract(d.authors, '$[0]'), '')) = lower(COALESCE(json_extract(b.authors, '$[0]'), ''))
      AND (d.added_at > b.added_at OR (d.added_at = b.added_at AND d.id > b.id)))";

/// The same, worked out once for the whole library, for counting every
/// new book: asked book by book, that took 17 seconds with 8,000 new books.
pub(crate) const NEWEST_COPY_ALL: &str = "b.id IN (SELECT id FROM (
    SELECT id, ROW_NUMBER() OVER (
      PARTITION BY tbv_fold(title), lower(COALESCE(json_extract(authors, '$[0]'), ''))
      ORDER BY added_at DESC, id DESC) AS newest
    FROM books WHERE deleted_at IS NULL AND same_as IS NULL) WHERE newest = 1)";

/// Effective narrators, for filters.
pub(crate) const NARRATORS: &str = "COALESCE((SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'narrators'),
    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'narrators'),
    (SELECT ab.narrators FROM audiobooks ab WHERE ab.book_id = b.id))";

/// The joins that make the effective metadata available to WHERE and ORDER BY.
pub(crate) const BOOK_FROM: &str = r#"
    FROM books b
    LEFT JOIN local_files lf ON lf.book_id = b.id
    LEFT JOIN metadata_overrides o_title ON o_title.book_id = b.id AND o_title.field = 'title'
    LEFT JOIN metadata_overrides o_authors ON o_authors.book_id = b.id AND o_authors.field = 'authors'
    LEFT JOIN metadata_overrides o_synopsis ON o_synopsis.book_id = b.id AND o_synopsis.field = 'synopsis'
    LEFT JOIN metadata_overrides o_series ON o_series.book_id = b.id AND o_series.field = 'series'
    LEFT JOIN metadata_overrides o_series_index ON o_series_index.book_id = b.id AND o_series_index.field = 'series_index'
    LEFT JOIN metadata_overrides o_series_list ON o_series_list.book_id = b.id AND o_series_list.field = 'series_list'
    LEFT JOIN metadata_overrides o_publisher ON o_publisher.book_id = b.id AND o_publisher.field = 'publisher'
    LEFT JOIN metadata_overrides o_language ON o_language.book_id = b.id AND o_language.field = 'language'
    LEFT JOIN metadata_overrides o_genres ON o_genres.book_id = b.id AND o_genres.field = 'genres'
    LEFT JOIN metadata_fetched f_title ON f_title.book_id = b.id AND f_title.field = 'title'
    LEFT JOIN metadata_fetched f_authors ON f_authors.book_id = b.id AND f_authors.field = 'authors'
    LEFT JOIN metadata_fetched f_synopsis ON f_synopsis.book_id = b.id AND f_synopsis.field = 'synopsis'
    LEFT JOIN metadata_fetched f_series ON f_series.book_id = b.id AND f_series.field = 'series'
    LEFT JOIN metadata_fetched f_series_index ON f_series_index.book_id = b.id AND f_series_index.field = 'series_index'
    LEFT JOIN metadata_fetched f_publisher ON f_publisher.book_id = b.id AND f_publisher.field = 'publisher'
    LEFT JOIN metadata_fetched f_language ON f_language.book_id = b.id AND f_language.field = 'language'
    LEFT JOIN metadata_fetched f_genres ON f_genres.book_id = b.id AND f_genres.field = 'genres'
    WHERE b.deleted_at IS NULL AND b.same_as IS NULL AND b.hidden_at IS NULL
"#;

/// What `BOOK_FROM` asks of a book (aliased `b`) for it to show, for queries
/// that join books themselves. Keep the two alike.
pub(crate) const SHOWN: &str = "b.deleted_at IS NULL AND b.same_as IS NULL AND b.hidden_at IS NULL";

/// `BOOK_FROM` that also finds Scribe's drafts, which only the reader opens,
/// and hidden books, which open from the Hidden collection.
pub(crate) fn book_from_with_drafts() -> String {
    BOOK_FROM
        .replace("b.same_as IS NULL", "(b.same_as IS NULL OR b.same_as LIKE 'draft:%')")
        .replace(" AND b.hidden_at IS NULL", "")
}

/// `BOOK_FROM` for "does the library have this book?": every book kept,
/// hidden ones too. Showing a book uses `BOOK_FROM`; owning one doesn't
/// depend on whether it shows (embre's spec, 28 December), so a hidden or
/// (later) dropped book is never offered as a book to get. What comes back
/// must not be listed to the person as it is: leave out `hidden_book_ids`.
pub(crate) fn book_from_owned() -> String {
    BOOK_FROM.replace(" AND b.hidden_at IS NULL", "")
}

impl Library {
    /// The books kept but hidden, to leave out of anything shown from
    /// `book_from_owned`.
    pub(crate) fn hidden_book_ids(&self) -> Result<std::collections::HashSet<String>> {
        let mut statement = self.conn.prepare("SELECT id FROM books WHERE hidden_at IS NOT NULL AND deleted_at IS NULL")?;
        let ids = statement.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<_>>()?;
        Ok(ids)
    }
}

/// `BOOK_FROM` for the Hidden collection: only hidden books.
pub(crate) fn book_from_hidden() -> String {
    BOOK_FROM.replace("b.hidden_at IS NULL", "b.hidden_at IS NOT NULL")
}

/// Effective publisher and language, for rules and the reader.
pub(crate) const PUBLISHER: &str = "COALESCE(o_publisher.value, f_publisher.value, b.publisher)";
pub(crate) const LANGUAGE: &str = "COALESCE(o_language.value, f_language.value, b.language)";

/// The kinds of file the Documents page holds. Audio is on the Audiobooks
/// page, and everything else is a book in the Library.
pub const DOCUMENT_FORMATS: &[&str] = &["pdf", "doc", "docx", "txt"];

impl Library {
    pub fn home(&self) -> Result<HomeViewModel> {
        // Home is for reading; audiobooks have their own page and Continue listening.
        let audio = crate::audio::AUDIO_FORMATS.iter().map(|f| format!("'{f}'")).collect::<Vec<_>>().join(", ");
        let in_progress = self.books(
            &format!("AND b.status = 'in_progress' AND b.format NOT IN ({audio}) AND {} ORDER BY b.last_opened_at IS NULL, b.last_opened_at DESC", crate::reader::NOT_BACKUP_BOOK),
            IN_PROGRESS_LIMIT,
        )?;
        Ok(HomeViewModel {
            resume_book: in_progress.first().cloned(),
            recently_added: first_cards(
                self.books(&format!("AND b.format NOT IN ({audio}) AND b.added_at >= '{}' AND {NEWEST_COPY} ORDER BY b.added_at DESC", recent_since()), RECENTLY_ADDED_LOOK)?,
                RECENTLY_ADDED_LIMIT as usize,
            ),
            in_progress,
            collections: self.collection_previews()?,
            annotations: self.annotation_previews()?,
            library_counts: self.counts()?,
            activity: None,
            finished_dates: self.finished_dates()?,
            suggested: self.suggested_from_shelves()?,
            read_authors: self.read_authors()?,
            archive_counts: self.shelf_counts_of(Some(crate::model::ItemKind::Books))?,
            resonance_counts: self.shelf_counts_of(Some(crate::model::ItemKind::Audiobooks))?,
            reading_goal: self.reading_goal()?,
            sync: self.sync_status()?,
        })
    }

    /// Books you own and haven't started, for Suggested reading when nothing
    /// comes from online: Up Next first, then the rest, a new few each day.
    fn suggested_from_shelves(&self) -> Result<Vec<BookPreview>> {
        let audio = crate::audio::AUDIO_FORMATS.iter().map(|f| format!("'{f}'")).collect::<Vec<_>>().join(", ");
        let mut statement = self.conn.prepare(&format!(
            "SELECT id, want_to_read FROM books WHERE deleted_at IS NULL AND same_as IS NULL AND hidden_at IS NULL
               AND status = 'unread' AND last_opened_at IS NULL AND format NOT IN ({audio})"
        ))?;
        let mut picks: Vec<(String, bool)> = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
        // The same few all day, so the row doesn't change each time Sanctum opens.
        let day = chrono::Utc::now().date_naive().to_string();
        let mix = |id: &str| id.bytes().chain(day.bytes()).fold(0xcbf29ce484222325u64, |h, b| (h ^ b as u64).wrapping_mul(0x100000001b3));
        picks.sort_by_key(|(id, up_next)| (!*up_next, mix(id)));
        let ids: Vec<String> = picks.into_iter().take(SUGGESTED_LIMIT).map(|(id, _)| id).collect();
        if ids.is_empty() {
            return Ok(Vec::new());
        }
        let list = ids.iter().map(|id| format!("'{}'", id.replace('\'', "''"))).collect::<Vec<_>>().join(", ");
        let mut books = self.books(&format!("AND b.id IN ({list})"), SUGGESTED_LIMIT as u32)?;
        books.sort_by_key(|b| ids.iter().position(|id| *id == b.id));
        Ok(books)
    }

    /// The authors you read most, for suggestions of their other books.
    fn read_authors(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare(
            "SELECT json_extract(authors, '$[0]') AS author, COUNT(*) AS n FROM books
             WHERE deleted_at IS NULL AND same_as IS NULL AND hidden_at IS NULL AND status IN ('read', 'in_progress')
               AND author IS NOT NULL AND trim(author) != '' AND lower(author) NOT IN ('unknown', 'unknown author', 'various')
             GROUP BY lower(author) ORDER BY n DESC, MAX(COALESCE(last_opened_at, finished_at, added_at)) DESC LIMIT 4",
        )?;
        let rows = statement.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// For each title, whether a book of that name is in the library, so
    /// suggestions from online leave out books you already have.
    pub fn owned_titles(&self, titles: &[String]) -> Result<Vec<bool>> {
        let mut statement = self.conn.prepare(
            "SELECT EXISTS (SELECT 1 FROM books b
               LEFT JOIN metadata_overrides o ON o.book_id = b.id AND o.field = 'title'
               WHERE b.deleted_at IS NULL AND tbv_fold(COALESCE(o.value, b.title)) = tbv_fold(?1))",
        )?;
        titles.iter().map(|t| Ok(statement.query_row([t.trim()], |r| r.get(0))?)).collect()
    }

    /// For each title, whether Sanctum's Suggested reading leaves it out
    /// (embre, 3 December): a book of that name is in the library, or it's
    /// one of a series you have any book of, by that series' list from the
    /// series check or by a "(Series #3)" in the title. View all keeps them.
    pub fn owned_or_owned_series(&self, titles: &[String]) -> Result<Vec<bool>> {
        let fold = |t: &str| t.trim().to_lowercase();
        let main = |t: &str| fold(t.split([':', '(']).next().unwrap_or(t));
        // "Dune: Deluxe Edition" is Dune.
        let mains: Vec<String> = titles.iter().map(|t| main(t)).collect();
        let owned: Vec<bool> = self.owned_titles(titles)?.into_iter().zip(self.owned_titles(&mains)?).map(|(a, b)| a || b).collect();
        let mut statement = self.conn.prepare(&format!(
            "SELECT DISTINCT tbv_fold(trim(COALESCE(o_series.value, f_series.value, b.series))) AS name {BOOK_FROM}
               AND name IS NOT NULL AND name != ''"
        ))?;
        let series: std::collections::HashSet<String> = statement.query_map([], |r| r.get::<_, String>(0))?.collect::<std::result::Result<_, _>>()?;
        let mut statement = self.conn.prepare("SELECT sl.id, json_extract(entry.value, '$.title') FROM series_lists sl, json_each(sl.books) entry")?;
        let mut listed = std::collections::HashSet::new();
        for row in statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))? {
            let (id, title) = row?;
            if let Some(title) = title.filter(|_| series.contains(&id)) {
                listed.insert(fold(&title));
            }
        }
        Ok(titles
            .iter()
            .zip(owned)
            .map(|(title, owned)| {
                owned
                    || listed.contains(&fold(title))
                    || listed.contains(&main(title))
                    || crate::suggest::series_in_title(title).is_some_and(|(_, name, _)| series.contains(&fold(&name)))
            })
            .collect())
    }

    /// When books and audiobooks were finished in the last 400 days, newest
    /// first, for the reading goal. Documents aren't counted.
    fn finished_dates(&self) -> Result<Vec<IsoUtc>> {
        let since = (chrono::Utc::now() - chrono::Duration::days(400)).to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        let docs = DOCUMENT_FORMATS.iter().map(|f| format!("'{f}'")).collect::<Vec<_>>().join(", ");
        let mut statement = self.conn.prepare(&format!(
            "SELECT finished_at FROM books
             WHERE deleted_at IS NULL AND same_as IS NULL AND hidden_at IS NULL AND status = 'read' AND finished_at >= ?1
               AND format NOT IN ({docs})
             ORDER BY finished_at DESC",
        ))?;
        let rows = statement.query_map([since], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Sets read status explicitly. Status is never inferred from a percentage.
    pub fn set_status(&self, book_id: &str, status: ReadStatus) -> Result<()> {
        self.marking(crate::marks::source::YOU, "", || self.set_status_here(book_id, status))
    }

    fn set_status_here(&self, book_id: &str, status: ReadStatus) -> Result<()> {
        let now = now_utc();
        match status {
            // An unread book was never read, so it stops being the last one
            // read too (embre, 26 December): the book read before it takes
            // its place everywhere, until it's opened again.
            ReadStatus::Unread => self.conn.execute(
                "UPDATE books SET status = 'unread', total_progression = NULL, resume_locator = NULL, finished_at = NULL,
                     last_opened_at = NULL WHERE id = ?1",
                params![book_id],
            )?,
            ReadStatus::InProgress => self.conn.execute(
                "UPDATE books SET status = 'in_progress', last_opened_at = COALESCE(last_opened_at, ?2) WHERE id = ?1",
                params![book_id, now],
            )?,
            // Marking a book read again keeps the day it was first finished.
            ReadStatus::Read => self.conn.execute(
                "UPDATE books SET status = 'read',
                     finished_at = CASE status WHEN 'read' THEN COALESCE(finished_at, ?2) ELSE ?2 END WHERE id = ?1",
                params![book_id, now],
            )?,
            // `finished_at` is when it was dropped.
            ReadStatus::Dropped => self.conn.execute(
                "UPDATE books SET status = 'dropped', finished_at = CASE status WHEN 'dropped' THEN COALESCE(finished_at, ?2) ELSE ?2 END WHERE id = ?1",
                params![book_id, now],
            )?,
        };
        self.remember_reading(book_id)?;
        // An omnibus finished or dropped marks the books it holds the same (embre, 3 December).
        // Dropping leaves a book already finished as it is.
        if matches!(status, ReadStatus::Read | ReadStatus::Dropped) {
            let held = self.books_held_by(book_id)?;
            if !held.is_empty() {
                let omnibus = self.book(book_id)?.map(|b| b.title).unwrap_or_default();
                for held in held {
                    if held.status != status && !(status == ReadStatus::Dropped && held.status == ReadStatus::Read) {
                        self.marking(crate::marks::source::OMNIBUS, &omnibus, || self.set_status_here(&held.id, status))?;
                    }
                }
            }
        }
        Ok(())
    }

    fn books(&self, tail: &str, limit: u32) -> Result<Vec<BookPreview>> {
        let sql = format!("{BOOK_COLUMNS} {BOOK_FROM} {tail} LIMIT ?1");
        let mut statement = self.conn.prepare(&sql)?;
        let rows = statement.query_map(params![limit], book_from_row)?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    fn counts(&self) -> Result<LibraryCounts> {
        // Every book in the library counts, downloaded here or not.
        Ok(self.conn.query_row(
            "SELECT COUNT(*),
                    COALESCE(SUM(status = 'unread'), 0),
                    COALESCE(SUM(status = 'in_progress'), 0),
                    COALESCE(SUM(status = 'read'), 0)
             FROM books WHERE deleted_at IS NULL AND same_as IS NULL AND hidden_at IS NULL",
            [],
            |r| {
                Ok(LibraryCounts {
                    total: r.get(0)?,
                    unread: r.get(1)?,
                    in_progress: r.get(2)?,
                    read: r.get(3)?,
                })
            },
        )?)
    }

    fn collection_previews(&self) -> Result<Vec<CollectionPreview>> {
        self.collections(COLLECTIONS_LIMIT)
    }

    /// Collections, newest first, each with up to four covers.
    pub fn collections(&self, limit: u32) -> Result<Vec<CollectionPreview>> {
        let mut statement = self.conn.prepare(
            "SELECT c.id, c.name,
                    (SELECT COUNT(*) FROM collection_books cb JOIN books b ON b.id = cb.book_id
                     WHERE cb.collection_id = c.id AND cb.removed_at IS NULL AND b.deleted_at IS NULL AND b.same_as IS NULL AND b.hidden_at IS NULL)
             FROM collections c WHERE c.deleted_at IS NULL AND c.kind != 'shelf'
             ORDER BY c.created_at DESC LIMIT ?1",
        )?;
        let mut covers = self.conn.prepare(
            "SELECT lf.cover_path FROM collection_books cb
             JOIN local_files lf ON lf.book_id = cb.book_id
             JOIN books b ON b.id = cb.book_id AND b.hidden_at IS NULL
             WHERE cb.collection_id = ?1 AND cb.removed_at IS NULL AND lf.cover_path IS NOT NULL
             ORDER BY cb.added_at LIMIT 4",
        )?;
        let rows = statement
            .query_map(params![limit], |r| {
                Ok((r.get::<_, String>(0)?, r.get(1)?, r.get(2)?))
            })?
            .collect::<std::result::Result<Vec<(String, String, u32)>, _>>()?;
        rows.into_iter()
            .map(|(id, name, count)| {
                let cover_paths = covers
                    .query_map(params![id], |r| r.get(0))?
                    .collect::<std::result::Result<_, _>>()?;
                Ok(CollectionPreview {
                    id,
                    name,
                    count,
                    cover_paths,
                })
            })
            .collect()
    }

    fn annotation_previews(&self) -> Result<Vec<AnnotationPreview>> {
        let mut statement = self.conn.prepare(
            "SELECT a.id, a.book_id, COALESCE(o.value, b.title), a.kind, a.excerpt, a.note, a.locator, a.updated_at
             FROM annotations a JOIN books b ON b.id = a.book_id
             LEFT JOIN metadata_overrides o ON o.book_id = b.id AND o.field = 'title'
             WHERE a.deleted_at IS NULL AND b.deleted_at IS NULL AND b.hidden_at IS NULL AND a.kind IN ('note', 'highlight')
             ORDER BY a.updated_at DESC LIMIT ?1",
        )?;
        let rows = statement.query_map(params![ANNOTATIONS_LIMIT], |r| {
            let kind = match r.get::<_, String>(3)?.as_str() {
                "note" => AnnotationKind::Note,
                "bookmark" => AnnotationKind::Bookmark,
                _ => AnnotationKind::Highlight,
            };
            let locator: String = r.get(6)?;
            Ok(AnnotationPreview {
                id: r.get(0)?,
                book_id: r.get(1)?,
                book_title: r.get(2)?,
                kind,
                excerpt: r.get(4)?,
                note: r.get(5)?,
                locator: serde_json::from_str(&locator).unwrap_or_default(),
                updated_at: r.get(7)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }
}

/// How far apart an ebook and its audiobook can be and still count as at
/// the same place: about a chapter's worth of a long book. Their places are
/// measured differently (text against time), so they rarely match exactly.
pub(crate) const PAIR_IN_STEP: f64 = 0.02;

/// For a paired book both sides of which have been started: whether the
/// ebook and the audiobook are at the same place.
fn pair_in_step(own: Option<f64>, partner: Option<f64>) -> Option<bool> {
    match (own, partner) {
        (Some(a), Some(b)) if a > 0.0 && b > 0.0 => Some((a - b).abs() <= PAIR_IN_STEP),
        _ => None,
    }
}

pub(crate) fn book_from_row(r: &Row) -> rusqlite::Result<BookPreview> {
    let authors: String = r.get(2)?;
    let status: String = r.get(7)?;
    let locator: Option<String> = r.get(9)?;
    let local_path: Option<String> = r.get(10)?;
    let series: Option<String> = r.get::<_, Option<String>>(12)?.filter(|s| !s.trim().is_empty());
    let series_index: Option<f64> = r.get(13)?;
    let series_places = crate::series::places_of(series.as_deref(), series_index, r.get::<_, Option<String>>(30)?.as_deref());
    let availability = match &local_path {
        None => Availability::Cloud,
        Some(p) if Path::new(p).exists() => Availability::Local,
        Some(_) => Availability::Missing,
    };
    Ok(BookPreview {
        id: r.get(0)?,
        title: r.get(1)?,
        authors: serde_json::from_str(&authors).unwrap_or_default(),
        cover_path: r.get(11)?,
        format: r.get(3)?,
        synopsis: r.get(4)?,
        added_at: r.get(5)?,
        last_opened_at: r.get(6)?,
        status: ReadStatus::parse(&status),
        total_progression: r.get(8)?,
        resume_locator: locator.and_then(|l| serde_json::from_str(&l).ok()),
        availability,
        // Filled in once sync records other devices' positions.
        remote_positions: Vec::new(),
        // An edit that empties the series takes the book out of it.
        series,
        series_index,
        series_places,
        favorite: r.get(14)?,
        want_to_read: r.get(15)?,
        rating: r.get(16)?,
        finished_at: r.get(17)?,
        tags: r
            .get::<_, Option<String>>(18)?
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default(),
        in_cloud: r.get(19)?,
        genres: r
            .get::<_, Option<String>>(20)?
            .and_then(|g| serde_json::from_str(&g).ok())
            .unwrap_or_default(),
        duration_ms: r.get::<_, Option<i64>>(21)?.map(|d| d.max(0) as u64),
        narrators: r
            .get::<_, Option<String>>(22)?
            .and_then(|n| serde_json::from_str(&n).ok())
            .unwrap_or_default(),
        language: r.get(23)?,
        paired: r.get(24)?,
        phone_wanted: r.get(25)?,
        phone_has: r.get(26)?,
        pinned_at: r.get(27)?,
        audio_type: r.get(28)?,
        pair_in_step: pair_in_step(r.get(8)?, r.get(29)?),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub;
    use crate::library::tests::open_temp_library;
    use std::fs;

    fn import(library: &mut Library, dir: &Path, title: &str) -> String {
        let path = dir.join(format!("{title}.epub"));
        write_test_epub(&path, title, "Author", true);
        match &library.import_files(&[path])[0] {
            ImportResult::Imported { book_id, .. } => book_id.clone(),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn sanctum_suggestions_skip_owned_books_and_owned_series() {
        let (dir, mut library) = open_temp_library();
        let id = import(&mut library, dir.path(), "Golden Son");
        library.conn.execute("UPDATE books SET series = 'Red Rising' WHERE id = ?1", [&id]).unwrap();
        let entry = |title: &str| crate::series::SeriesEntry {
            title: title.into(),
            position: None,
            authors: vec!["Pierce Brown".into()],
            cover_url: None,
            source: "test".into(),
            published: None,
            links: Vec::new(),
        };
        library.save_series_found("Red Rising", vec![entry("Golden Son"), entry("Morning Star")]).unwrap();
        let titles: Vec<String> = ["Golden Son: Deluxe Edition", "Morning Star", "Iron Gold (Red Rising #4)", "Dune"].map(String::from).to_vec();
        assert_eq!(library.owned_or_owned_series(&titles).unwrap(), [true, true, true, false]);
    }

    #[test]
    fn empty_library_has_no_fabricated_content() {
        let (_dir, library) = open_temp_library();
        let home = library.home().unwrap();
        assert!(home.resume_book.is_none());
        assert!(home.recently_added.is_empty());
        assert!(home.activity.is_none());
        assert_eq!(home.library_counts, LibraryCounts::default());
        assert_eq!(home.sync.state, SyncState::Disabled);
    }

    #[test]
    fn recently_added_shows_a_book_once_and_never_a_deleted_one() {
        let (dir, mut library) = open_temp_library();
        let gone = import(&mut library, dir.path(), "Gone");
        library.delete_book(&gone).unwrap();
        let path = dir.path().join("Twice.epub");
        crate::epub::tests::write_test_epub_with(&path, "Carmilla", "Le Fanu", false, "");
        library.import_files(&[path]);
        std::thread::sleep(std::time::Duration::from_millis(3));
        let other = dir.path().join("Twice again.epub");
        crate::epub::tests::write_test_epub_with(&other, "Carmilla", "Le Fanu", false, "<p>another edition</p>");
        library.import_files(&[other]);
        let titles: Vec<String> = library.home().unwrap().recently_added.into_iter().map(|b| b.title).collect();
        assert_eq!(titles, ["Carmilla"]);
    }

    #[test]
    fn recently_added_is_newest_first_and_capped() {
        let (dir, mut library) = open_temp_library();
        for i in 0..7 {
            import(&mut library, dir.path(), &format!("Book {i}"));
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        let home = library.home().unwrap();
        let titles: Vec<_> = home
            .recently_added
            .iter()
            .map(|b| b.title.as_str())
            .collect();
        assert_eq!(titles, ["Book 6", "Book 5", "Book 4", "Book 3", "Book 2"]);
        assert_eq!(home.library_counts.total, 7);
        assert_eq!(home.library_counts.unread, 7);
        assert!(home.recently_added[0].cover_path.is_some());
        assert_eq!(home.recently_added[0].availability, Availability::Local);
    }

    #[test]
    fn a_series_stack_counts_once_in_recently_added() {
        let (dir, mut library) = open_temp_library();
        let mut ids = Vec::new();
        for i in 0..8 {
            ids.push(import(&mut library, dir.path(), &format!("Book {i}")));
            std::thread::sleep(std::time::Duration::from_millis(3));
        }
        // Books 7, 6, 5 and 1 are one series: one card, so the five cards are Saga, 4, 3, 2 and 0.
        let series = crate::details::DetailChange { field: "series".into(), value: Some("Saga".into()) };
        for id in [&ids[7], &ids[6], &ids[5], &ids[1]] {
            library.edit_details(std::slice::from_ref(id), std::slice::from_ref(&series)).unwrap();
        }
        let titles: Vec<String> = library.home().unwrap().recently_added.into_iter().map(|b| b.title).collect();
        assert_eq!(titles, ["Book 7", "Book 6", "Book 5", "Book 4", "Book 3", "Book 2", "Book 1", "Book 0"]);
    }

    #[test]
    fn in_progress_follows_explicit_status_and_counts_add_up() {
        let (dir, mut library) = open_temp_library();
        let a = import(&mut library, dir.path(), "A");
        let b = import(&mut library, dir.path(), "B");
        let _c = import(&mut library, dir.path(), "C");
        library.set_status(&a, ReadStatus::InProgress).unwrap();
        library.set_status(&b, ReadStatus::Read).unwrap();

        let home = library.home().unwrap();
        assert_eq!(home.resume_book.as_ref().unwrap().id, a);
        assert_eq!(home.in_progress.len(), 1);
        let c = home.library_counts;
        assert_eq!((c.total, c.unread, c.in_progress, c.read), (3, 1, 1, 1));
        assert_eq!(c.unread + c.in_progress + c.read, c.total);
    }

    #[test]
    fn sanctum_home_supplies_four_real_reading_rows() {
        let (dir, mut library) = open_temp_library();
        for i in 0..5 {
            let id = import(&mut library, dir.path(), &format!("Book {i}"));
            library.set_status(&id, ReadStatus::InProgress).unwrap();
        }
        let home = library.home().unwrap();
        assert_eq!(home.library_counts.in_progress, 5);
        assert_eq!(home.in_progress.len(), 4);
        assert_eq!(home.resume_book.unwrap().id, home.in_progress[0].id);
    }

    #[test]
    fn user_title_override_wins_and_file_is_untouched() {
        let (dir, mut library) = open_temp_library();
        let a = import(&mut library, dir.path(), "Original");
        library
            .conn
            .execute(
                "INSERT INTO metadata_overrides (book_id, field, value, updated_at) VALUES (?1, 'title', 'Edited', ?2)",
                params![a, now_utc()],
            )
            .unwrap();
        assert_eq!(library.home().unwrap().recently_added[0].title, "Edited");
    }

    #[test]
    fn a_deleted_local_file_shows_as_missing() {
        let (dir, mut library) = open_temp_library();
        let a = import(&mut library, dir.path(), "Gone");
        let path: String = library
            .conn
            .query_row(
                "SELECT path FROM local_files WHERE book_id = ?1",
                params![a],
                |r| r.get(0),
            )
            .unwrap();
        fs::remove_file(path).unwrap();
        assert_eq!(
            library.home().unwrap().recently_added[0].availability,
            Availability::Missing
        );
    }
    #[test]
    fn reimporting_a_missing_book_relinks_it_and_keeps_its_cover() {
        let (dir, mut library) = open_temp_library();
        let source = dir.path().join("Back.epub");
        write_test_epub(&source, "Back", "Author", true);
        library.import_files(std::slice::from_ref(&source));
        let before = library.home().unwrap().recently_added[0].clone();
        fs::remove_file(
            library
                .paths()
                .books_dir
                .join(format!("Back [{}].epub", &before.id[7..15])),
        )
        .unwrap();
        assert_eq!(
            library.home().unwrap().recently_added[0].availability,
            Availability::Missing
        );

        assert!(matches!(
            library.import_files(&[source])[0],
            ImportResult::AlreadyInLibrary { .. }
        ));
        let after = library.home().unwrap().recently_added[0].clone();
        assert_eq!(after.availability, Availability::Local);
        assert!(after.cover_path.is_some());
        assert_eq!(after.cover_path, before.cover_path);
    }
}

#[cfg(test)]
mod speed_check {
    use crate::library::tests::open_temp_library;
    use crate::model::LibraryQuery;
    use rusqlite::params;

    #[test]
    #[ignore]
    fn big_library_page_is_quick() {
        let (_dir, library) = open_temp_library();
        let tx = library.conn.unchecked_transaction().unwrap();
        for i in 0..9000 {
            let format = if i % 10 == 0 { "m4b" } else { "epub" };
            tx.execute(
                "INSERT INTO books (id, title, authors, format, file_size, added_at, status, total_progression) VALUES (?1, ?2, '[]', ?3, 1, '2026-01-01T00:00:00Z', 'in_progress', 0.5)",
                params![format!("sha256:{i:064}"), format!("Book {i}"), format],
            ).unwrap();
            if i % 10 == 0 {
                tx.execute("INSERT INTO audiobooks (book_id, ebook_id, updated_at) VALUES (?1, ?2, 'x')", params![format!("sha256:{i:064}"), format!("sha256:{:064}", i + 1)]).unwrap();
            }
        }
        tx.commit().unwrap();
        let start = std::time::Instant::now();
        let page = library.library_page(&LibraryQuery::default()).unwrap();
        eprintln!("library_page: {} books in {:?}", page.total, start.elapsed());
        let time = |name: &str, f: &dyn Fn()| {
            let start = std::time::Instant::now();
            f();
            eprintln!("{name}: {:?}", start.elapsed());
        };
        time("home", &|| drop(library.home().unwrap()));
        time("collections_overview", &|| drop(library.collections_overview().unwrap()));
        time("in progress compendium", &|| {
            drop(library.collection_detail(&crate::model::CollectionRef::Smart { smart: crate::model::SmartKind::InProgress }).unwrap())
        });
        time("audiobooks page", &|| {
            drop(library.library_page(&LibraryQuery { kind: Some(crate::model::ItemKind::Audiobooks), paired: Some(true), ..Default::default() }).unwrap())
        });
    }

    /// Update 1 (embre, 28 December): Last read, pins and pinned series on a
    /// library of embre's size, the old way (following the Downloaded and
    /// Finished buttons) and the new way. Run with --ignored --nocapture.
    #[test]
    #[ignore]
    fn last_read_and_pins_at_eleven_thousand_books() {
        use crate::model::{Location, SortOrder};
        let (_dir, library) = open_temp_library();
        let tx = library.conn.unchecked_transaction().unwrap();
        for i in 0..11_000 {
            let status = ["unread", "in_progress", "read", "dropped"][i % 4];
            let series = if i % 3 == 0 { Some(format!("Series {}", i / 9)) } else { None };
            tx.execute(
                "INSERT INTO books (id, title, authors, format, file_size, added_at, status, total_progression, series, last_opened_at, pinned_at)
                 VALUES (?1, ?2, '[]', 'epub', 1, '2026-01-01T00:00:00Z', ?3, 0.5, ?4, ?5, ?6)",
                params![
                    format!("sha256:{i:064}"), format!("Book {i}"), status, series,
                    (i % 2 == 0).then(|| format!("2026-12-{:02}T{:02}:{:02}:00Z", 1 + i % 27, i % 24, i % 60)),
                    (i < 8).then_some("2026-12-01T00:00:00Z"),
                ],
            ).unwrap();
        }
        tx.commit().unwrap();
        for s in 0..2 { library.set_archive_series_pin(&format!("Series {s}"), true).unwrap(); }
        let base = LibraryQuery::default();
        let lead = |q: LibraryQuery| LibraryQuery { sort: SortOrder::RecentlyOpened, page_size: 1, ..q };
        let time = |name: &str, q: &LibraryQuery| {
            library.library_page(q).unwrap();
            let start = std::time::Instant::now();
            for _ in 0..5 { library.library_page(q).unwrap(); }
            eprintln!("{name}: {:?} each", start.elapsed() / 5);
        };
        time("Archive page", &base);
        time("Archive page, Downloaded on", &LibraryQuery { location: Some(Location::OnDevice), ..base.clone() });
        time("Last read, old (Downloaded + Finished hidden)", &lead(LibraryQuery { location: Some(Location::OnDevice), hide_read: true, ..base.clone() }));
        time("Last read, new (skip dropped only)", &lead(LibraryQuery { skip_dropped: true, ..base.clone() }));
        time("Pinned books, old (Downloaded on)", &LibraryQuery { pinned: Some(true), location: Some(Location::OnDevice), page_size: 200, ..base.clone() });
        time("Pinned books, new", &LibraryQuery { pinned: Some(true), page_size: 200, ..base.clone() });
        time("Pinned series stack, new", &LibraryQuery { series: vec!["Series 0".into(), "Series 1".into()], group_series: true, page_size: 200, ..base.clone() });
    }

    /// Update 2 (embre, 28 December): what it changed, on 11,000 books with
    /// 100 hidden. Run with --ignored --nocapture.
    #[test]
    #[ignore]
    fn dropped_foundations_at_eleven_thousand_books() {
        use crate::sync::{Record, SyncOptions};
        let (_dir, library) = open_temp_library();
        let tx = library.conn.unchecked_transaction().unwrap();
        for i in 0..11_000 {
            tx.execute(
                "INSERT INTO books (id, title, authors, format, file_size, added_at, status, series, series_index, hidden_at)
                 VALUES (?1, ?2, '[\"A. Writer\"]', 'epub', 1, '2026-01-01T00:00:00Z', ?3, ?4, ?5, ?6)",
                params![
                    format!("sha256:{i:064}"), format!("Book {i}"), ["unread", "in_progress", "read", "dropped"][i % 4],
                    format!("Series {}", i / 10), (i % 10 + 1) as f64, (i % 110 == 0).then_some("2026-12-01T00:00:00Z"),
                ],
            ).unwrap();
        }
        tx.commit().unwrap();
        let time = |name: &str, f: &dyn Fn()| {
            let start = std::time::Instant::now();
            f();
            eprintln!("{name}: {:?}", start.elapsed());
        };
        time("Series suggestions (every series' review)", &|| drop(library.series_suggestions().unwrap()));
        time("One series' review", &|| drop(library.series_review("Series 5").unwrap()));
        let records: Vec<Record> = (0..11_000)
            .map(|i| Record {
                kind: "book_progress".into(),
                key: serde_json::json!([format!("sha256:{i:064}")]).to_string(),
                data: Some(serde_json::json!({ "status": "in_progress", "total_progression": 0.5, "resume_locator": null, "last_opened_at": "2026-12-28T00:00:00Z", "finished_at": null }).as_object().unwrap().clone()),
                changed_at: "2026-12-28T00:00:00.000Z".into(),
            })
            .collect();
        time("Taking in 11,000 reading-place changes", &|| drop(library.sync_apply(&records, &SyncOptions::default()).unwrap()));
        time("Reading history", &|| drop(library.reading_history().unwrap()));
    }
}
