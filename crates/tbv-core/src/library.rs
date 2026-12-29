//! The local library: a SQLite cache in the app-data folder plus the book
//! files TBV manages. Book files are never modified after import.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use rusqlite::{params, Connection, OptionalExtension};

use crate::formats::read_metadata;
use crate::error::{Error, Result};
use crate::ids::{book_id_for_file, book_id_hex};
use crate::model::{BookId, ImportResult};
use crate::time::now_utc;

/// Formats TBV accepts on import. Only EPUB metadata is read today; the rest
/// are titled from their file name until their readers land.
pub const SUPPORTED_FORMATS: &[&str] = &[
    "epub", "pdf", "mobi", "azw", "azw3", "fb2", "fbz", "cbz", "cbr", "txt", "docx", "doc",
    "m4b", "m4a", "mp3", "aac", "ogg", "oga", "opus", "flac", "tbvaudio",
];

/// Where this device keeps TBV's files.
#[derive(Debug, Clone)]
pub struct LibraryPaths {
    /// SQLite database (OS app-data folder).
    pub database: PathBuf,
    /// Book files TBV imported (app-data folder by default).
    pub books_dir: PathBuf,
    /// Extracted covers (OS cache folder; safe to delete).
    pub covers_dir: PathBuf,
    /// This device's profile picture (app-data folder).
    pub profile_dir: PathBuf,
    /// Pictures the user added for collections, named by content hash so
    /// every device agrees on the name (app-data folder).
    pub pictures_dir: PathBuf,
}

impl LibraryPaths {
    pub fn new(data_dir: &Path, cache_dir: &Path) -> Self {
        Self {
            database: data_dir.join("library.sqlite3"),
            books_dir: data_dir.join("Library"),
            covers_dir: cache_dir.join("covers"),
            profile_dir: data_dir.join("Profile"),
            pictures_dir: data_dir.join("Pictures"),
        }
    }
}

pub struct Library {
    pub(crate) conn: Connection,
    pub(crate) paths: LibraryPaths,
    /// False while changes from another device are written, so they aren't
    /// stamped as this device's own.
    pub(crate) sync_live: Arc<AtomicBool>,
    /// Goes up each time sync starts over, so a run that began before then
    /// stops instead of writing what it learned from the old place.
    pub(crate) sync_epoch: u64,
}

const MIGRATIONS: &[&str] = &[
    // v1: books keyed by content hash, device-local file paths kept apart.
    r#"
    CREATE TABLE books (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        authors TEXT NOT NULL DEFAULT '[]',
        format TEXT NOT NULL,
        file_size INTEGER NOT NULL,
        synopsis TEXT,
        publisher TEXT,
        language TEXT,
        added_at TEXT NOT NULL,
        last_opened_at TEXT,
        status TEXT NOT NULL DEFAULT 'unread',
        total_progression REAL,
        resume_locator TEXT,
        deleted_at TEXT
    );
    CREATE INDEX idx_books_added ON books(added_at);
    CREATE INDEX idx_books_opened ON books(last_opened_at);

    -- Only on this device; never synced.
    CREATE TABLE local_files (
        book_id TEXT PRIMARY KEY REFERENCES books(id),
        path TEXT NOT NULL,
        cover_path TEXT
    );

    -- The user's edits, layered over the metadata read from the book.
    CREATE TABLE metadata_overrides (
        book_id TEXT NOT NULL REFERENCES books(id),
        field TEXT NOT NULL,
        value TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, field)
    );

    CREATE TABLE collections (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        created_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE TABLE collection_books (
        collection_id TEXT NOT NULL REFERENCES collections(id),
        book_id TEXT NOT NULL REFERENCES books(id),
        added_at TEXT NOT NULL,
        PRIMARY KEY (collection_id, book_id)
    );

    CREATE TABLE annotations (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL REFERENCES books(id),
        kind TEXT NOT NULL,
        excerpt TEXT NOT NULL DEFAULT '',
        note TEXT,
        locator TEXT NOT NULL,
        color TEXT,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX idx_annotations_updated ON annotations(updated_at);
    "#,
    // v2: series, shelves the user picks (favourites, want to read), and
    // settings that belong to this device only.
    r#"
    ALTER TABLE books ADD COLUMN series TEXT;
    ALTER TABLE books ADD COLUMN series_index REAL;
    ALTER TABLE books ADD COLUMN favorite INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE books ADD COLUMN want_to_read INTEGER NOT NULL DEFAULT 0;

    CREATE TABLE device_settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    "#,
    // v3: the reader. Highlights and bookmarks remember when they were made
    // and how far into the book they sit, for "sort by position".
    r#"
    ALTER TABLE annotations ADD COLUMN created_at TEXT;
    UPDATE annotations SET created_at = updated_at WHERE created_at IS NULL;
    CREATE INDEX idx_annotations_book ON annotations(book_id);
    "#,
    // v4: the Collections page. Collections gain a description, a badge, a
    // picture, pinning and an order; reading lists keep their books in order.
    // Removing a book leaves a tombstone so sync can pass the removal on. The
    // built-in Up Next shelf gets a fixed id so every device agrees on it.
    r#"
    ALTER TABLE collections ADD COLUMN description TEXT;
    ALTER TABLE collections ADD COLUMN kind TEXT NOT NULL DEFAULT 'collection';
    ALTER TABLE collections ADD COLUMN badge TEXT;
    ALTER TABLE collections ADD COLUMN picture TEXT;
    ALTER TABLE collections ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE collections ADD COLUMN position REAL;
    ALTER TABLE collections ADD COLUMN updated_at TEXT;
    UPDATE collections SET updated_at = created_at;

    ALTER TABLE collection_books ADD COLUMN position REAL;
    ALTER TABLE collection_books ADD COLUMN removed_at TEXT;
    ALTER TABLE collection_books ADD COLUMN updated_at TEXT;
    UPDATE collection_books SET updated_at = added_at;

    INSERT OR IGNORE INTO collections (id, name, created_at, updated_at, kind, badge, picture, pinned, position) VALUES
        ('shelf:want_to_read', 'Up Next', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'shelf', 'bookmark', 'gallery:forest', 1, 1);
    "#,
    // v5: the Notes page. Book notes (about a whole book) live with the
    // other annotations as kind 'book_note'. Personal notes belong to no
    // book, so they get their own table.
    r#"
    CREATE TABLE personal_notes (
        id TEXT PRIMARY KEY,
        title TEXT,
        body TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX idx_personal_notes_updated ON personal_notes(updated_at);
    "#,
    // v6: sync. Every change to something that travels between devices
    // stamps `sync_clock` (see sync.rs, which adds the triggers), and
    // `pushed` says whether the cloud has it yet. Existing data is stamped
    // with its own dates, so a device that joins later doesn't overrule newer
    // changes made elsewhere. A book can now be known here only by its cover,
    // so `local_files.path` may be empty.
    r#"
    CREATE TABLE sync_clock (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        pushed INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (kind, key)
    );
    CREATE INDEX idx_sync_clock_waiting ON sync_clock(pushed) WHERE pushed = 0;

    -- Changes from another device that waited for something they belong to
    -- (a note before its book arrived, say).
    CREATE TABLE sync_waiting (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        record TEXT NOT NULL,
        PRIMARY KEY (kind, key)
    );

    -- Both devices changed the same thing and the user asked to choose.
    CREATE TABLE sync_conflicts (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        remote TEXT NOT NULL,
        found_at TEXT NOT NULL,
        PRIMARY KEY (kind, key)
    );

    -- Files this device has put in the cloud, or failed to.
    CREATE TABLE sync_files (
        path TEXT PRIMARY KEY,
        uploaded_at TEXT,
        failed_at TEXT,
        error TEXT
    );

    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'book', json_array(id), added_at FROM books;
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'book_progress', json_array(id), COALESCE(last_opened_at, added_at) FROM books
        WHERE status != 'unread' OR resume_locator IS NOT NULL OR last_opened_at IS NOT NULL;
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'book_shelves', json_array(id), added_at FROM books WHERE favorite = 1 OR want_to_read = 1;
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'override', json_array(book_id, field), updated_at FROM metadata_overrides;
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'collection', json_array(id), COALESCE(updated_at, created_at) FROM collections
        WHERE kind != 'shelf' OR updated_at > '2026-01-01T00:00:00.000Z';
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'collection_book', json_array(collection_id, book_id), COALESCE(updated_at, added_at) FROM collection_books;
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'annotation', json_array(id), updated_at FROM annotations;
    INSERT INTO sync_clock (kind, key, changed_at)
        SELECT 'personal_note', json_array(id), updated_at FROM personal_notes;

    CREATE TABLE local_files_v6 (
        book_id TEXT PRIMARY KEY REFERENCES books(id),
        path TEXT,
        cover_path TEXT
    );
    INSERT INTO local_files_v6 SELECT book_id, path, cover_path FROM local_files;
    DROP TABLE local_files;
    ALTER TABLE local_files_v6 RENAME TO local_files;
    "#,
    // v7: your own star rating (1 to 5) and the day you finished a book, and
    // the ISBN printed in it, which lets a Goodreads export find the book.
    r#"
    ALTER TABLE books ADD COLUMN rating INTEGER CHECK (rating BETWEEN 1 AND 5);
    ALTER TABLE books ADD COLUMN finished_at TEXT;
    ALTER TABLE books ADD COLUMN isbn TEXT;
    "#,
    // v8: rules that fill a collection by themselves, as JSON (see rules.rs).
    r#"
    ALTER TABLE collections ADD COLUMN rules TEXT;
    "#,
    // v9: your own tags on books. A removed tag is kept as a tombstone so
    // sync can pass the removal on.
    r#"
    CREATE TABLE book_tags (
        book_id TEXT NOT NULL REFERENCES books(id),
        tag TEXT NOT NULL,
        added_at TEXT NOT NULL,
        removed_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, tag)
    );
    CREATE INDEX idx_book_tags_tag ON book_tags(tag) WHERE removed_at IS NULL;
    "#,
    // v10: details from outside your own edits: fetched online (Google Books,
    // Open Library) or read from the file beyond the basics (genres, date).
    // They sit between your edits and the book's own metadata.
    r#"
    CREATE TABLE metadata_fetched (
        book_id TEXT NOT NULL REFERENCES books(id),
        field TEXT NOT NULL,
        value TEXT,
        source TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, field)
    );
    "#,
    // v11: audiobooks. The book row holds what every book has; this holds
    // what only audio has, read from its files, so a device without the file
    // can still show chapters and length. `ebook_id` is the ebook it's linked
    // to for reading along.
    r#"
    CREATE TABLE audiobooks (
        book_id TEXT PRIMARY KEY REFERENCES books(id),
        narrators TEXT NOT NULL DEFAULT '[]',
        duration_ms INTEGER NOT NULL DEFAULT 0,
        chapters TEXT NOT NULL DEFAULT '[]',
        parts TEXT NOT NULL DEFAULT '[]',
        ebook_id TEXT,
        updated_at TEXT NOT NULL
    );
    "#,
    // v12: a second place to sync with (iCloud for every file and Supabase
    // for a phone, say). `sync_clock.pushed` and `sync_files` stay the first
    // place's; these say what the second has. Records waiting or in conflict
    // remember which place they came from.
    r#"
    CREATE TABLE sync_clock_also (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        PRIMARY KEY (kind, key)
    );
    CREATE TABLE sync_files_also (
        path TEXT PRIMARY KEY,
        uploaded_at TEXT,
        failed_at TEXT,
        error TEXT
    );
    ALTER TABLE sync_waiting ADD COLUMN lane TEXT NOT NULL DEFAULT 'main';
    ALTER TABLE sync_conflicts ADD COLUMN lane TEXT NOT NULL DEFAULT 'main';

    -- The profile picture, synced so every device signed in to the same
    -- library shows it. One row, 'me'; `avatar` is the picture's file name.
    CREATE TABLE profile (
        id TEXT PRIMARY KEY,
        avatar TEXT,
        updated_at TEXT NOT NULL
    );
    "#,
    // v13: the books of a series as looked up online, per series (its
    // name in lower case), for showing what's missing. `hidden` holds the
    // missing books the person doesn't want shown, `denied` the books in
    // the library they said aren't in it. Synced.
    r#"
    CREATE TABLE series_lists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        books TEXT NOT NULL DEFAULT '[]',
        hidden TEXT NOT NULL DEFAULT '[]',
        denied TEXT NOT NULL DEFAULT '[]',
        checked_at TEXT,
        updated_at TEXT NOT NULL
    );
    "#,
    // v14: books and the phone (web version), synced. `phone_wanted`: sent
    // to Supabase for the phone even when only chosen books go there.
    // `phone_has`: downloaded on a phone, so tidying keeps its cloud copy.
    // `from_phone`: added on a phone, so a computer fetches it and passes
    // it on to its other places; cleared once a computer has it.
    r#"
    ALTER TABLE books ADD COLUMN phone_wanted INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE books ADD COLUMN phone_has INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE books ADD COLUMN from_phone INTEGER NOT NULL DEFAULT 0;
    "#,
    // v15: read-along timing, worked out once on a computer by hearing the
    // audiobook: when the narrator reaches which word of the ebook (see
    // src/readAlong/timing.ts for the JSON). Synced, so phones follow too.
    r#"
    CREATE TABLE read_along (
        ebook_id TEXT NOT NULL,
        audiobook_id TEXT NOT NULL,
        timing TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (ebook_id, audiobook_id)
    );
    "#,
    // v16: a second built-in shelf, Send to device: the books chosen for the
    // phone (`phone_wanted`), next to Up Next. Every device adds the same row,
    // so its sync stamp is dropped and none of them overrules another's edits.
    r#"
    INSERT OR IGNORE INTO collections (id, name, created_at, updated_at, kind, badge, picture, pinned, position) VALUES
        ('shelf:send_to_device', 'Send to device', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'shelf', 'phone', 'gallery:stormlight-beacon', 1, 1.5);
    DELETE FROM sync_clock WHERE kind = 'collection' AND key = json_array('shelf:send_to_device');
    "#,
    // v17: books of a series the person has read elsewhere (keys of
    // `series_lists.books`, like `hidden`), so a missing book can be marked read.
    r#"
    ALTER TABLE series_lists ADD COLUMN read TEXT NOT NULL DEFAULT '[]';
    "#,
    // v18: books being written on the Writing page (see writing.rs), each a
    // project of chapters. `cover` is a picture (`picture:<file>`), `export`
    // the EPUB settings as JSON. Synced with notes.
    r#"
    CREATE TABLE writing_projects (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT,
        series TEXT,
        series_index REAL,
        language TEXT,
        description TEXT,
        cover TEXT,
        export TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE TABLE writing_chapters (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        body TEXT NOT NULL DEFAULT '',
        position REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX idx_writing_chapters_project ON writing_chapters(project_id, position);
    "#,
    // v19: time spent reading and listening, in seconds per day (the
    // device's own date). Each device adds only to its own rows, so synced
    // rows never overrule each other; totals add up every device's.
    r#"
    CREATE TABLE time_log (
        device_id TEXT NOT NULL,
        day TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('read', 'listen')),
        seconds INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (device_id, day, kind)
    );
    "#,
    // v20: a written book's front matter (dedication, foreword) and back
    // matter (acknowledgements, about the author) apart from its chapters.
    r#"
    ALTER TABLE writing_chapters ADD COLUMN role TEXT NOT NULL DEFAULT 'chapter';
    "#,
    // v21: copies of one book kept together. A copy with `same_as` set is
    // another file of that book and isn't listed on its own.
    r#"
    ALTER TABLE books ADD COLUMN same_as TEXT;
    "#,
    // v22: the account's name, shown with the profile picture on every device.
    r#"
    ALTER TABLE profile ADD COLUMN name TEXT;
    "#,
    // v23: websites saved in Browse › Browser, synced so every device has them.
    r#"
    CREATE TABLE bookmarks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        position REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    "#,
    // v24: Quick Links on Discover's start page, each with a gallery painting,
    // synced so every device has the same ones.
    r#"
    CREATE TABLE quick_links (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        url TEXT NOT NULL,
        picture TEXT NOT NULL DEFAULT '',
        position REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    "#,
    // v25: Discover's history (pages visited and searches), so it can sync
    // when that's chosen. Before, it was kept by TBV's page alone.
    r#"
    CREATE TABLE browser_history (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT,
        at INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX browser_history_at ON browser_history (at);
    "#,
    // v26: read-along lining up, a piece at a time. Each piece is about a
    // minute of the audiobook and when the narrator reaches each word of it
    // (see src/readAlong/lineUp.ts). A piece is written once and never
    // changed, so a long book syncs bit by bit instead of all over again,
    // and any device can carry on from the last piece another one finished.
    r#"
    CREATE TABLE read_along_pieces (
        ebook_id TEXT NOT NULL,
        audiobook_id TEXT NOT NULL,
        piece INTEGER NOT NULL,
        anchors TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (ebook_id, audiobook_id, piece)
    );
    "#,
    // v27: ratings in quarter stars (`stars`, 0.25 to 5; `rating` keeps the
    // whole stars older devices read). Scribe: a book's cover page, story
    // parts (`part` is the part's own row, `role` = 'part'), and drafts, each
    // a locked EPUB in the library kept out of the Archive (`same_as` =
    // 'draft:<project>'). Reading history: books finished, dropped or rated,
    // kept after they leave the library until taken off by hand.
    r#"
    ALTER TABLE books ADD COLUMN stars REAL CHECK (stars > 0 AND stars <= 5);
    UPDATE books SET stars = rating WHERE rating IS NOT NULL;
    ALTER TABLE writing_projects ADD COLUMN cover_page TEXT;
    ALTER TABLE writing_chapters ADD COLUMN part TEXT;
    CREATE TABLE writing_drafts (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        number INTEGER NOT NULL,
        book_id TEXT NOT NULL,
        words INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX idx_writing_drafts_project ON writing_drafts(project_id, number);
    CREATE TABLE reading_history (
        book_id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        authors TEXT NOT NULL DEFAULT '[]',
        status TEXT,
        stars REAL,
        finished_at TEXT,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    INSERT OR IGNORE INTO reading_history (book_id, title, authors, status, stars, finished_at, updated_at)
        SELECT id, title, authors, CASE WHEN status = 'read' THEN 'read' END, stars, finished_at,
               strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        FROM books WHERE deleted_at IS NULL AND same_as IS NULL AND (status = 'read' OR stars IS NOT NULL);
    "#,
    // v28: Sanctum's own Quick Links, apart from Discover's websites. A link
    // goes to a website, a TBV page or panel, a book or a collection
    // (`target`, see sanctum_links.rs), with one of TBV's icons.
    r#"
    CREATE TABLE sanctum_links (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL DEFAULT '',
        target TEXT NOT NULL,
        icon TEXT NOT NULL DEFAULT '',
        position REAL NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    "#,
    // v29: a picture on each Sanctum link: `gallery:<name>`, a copied
    // `picture:<file>` (synced like collection pictures) or `cover:<book id>`.
    r#"
    ALTER TABLE sanctum_links ADD COLUMN picture TEXT NOT NULL DEFAULT '';
    "#,
    // v30: Scribe's ready-made pages. `page` says what kind of page a
    // section is (copyright, dedication, contents…) and how it's set out,
    // as JSON the UI reads (src/writing/pages.ts). Custom themes: four
    // colours of the person's own, named and synced.
    r#"
    ALTER TABLE writing_chapters ADD COLUMN page TEXT NOT NULL DEFAULT '{}';
    CREATE TABLE custom_themes (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        page TEXT NOT NULL,
        surface TEXT NOT NULL,
        accent TEXT NOT NULL,
        highlight TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    "#,
    // v31: books pinned to the top of the Archive, synced (book_pin).
    r#"
    ALTER TABLE books ADD COLUMN pinned_at TEXT;
    "#,
    // v32: the order read-along pairs line up in, and which are left out,
    // synced (read_along_queue). A pair with no row is queued, after the
    // ones given a place.
    r#"
    CREATE TABLE read_along_queue (
        ebook_id TEXT NOT NULL,
        audiobook_id TEXT NOT NULL,
        position REAL,
        queued INTEGER NOT NULL DEFAULT 1,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (ebook_id, audiobook_id)
    );
    "#,
    // v33: which devices have both halves of a read-along pair downloaded,
    // one row per device, synced (read_along_holder). A pair no device holds
    // can't converge anywhere, so it waits outside the queue.
    r#"
    CREATE TABLE read_along_holders (
        device_id TEXT NOT NULL,
        ebook_id TEXT NOT NULL,
        audiobook_id TEXT NOT NULL,
        held INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (device_id, ebook_id, audiobook_id)
    );
    "#,
    // v34: notes pinned above the rest in Scribe, and tags on notes, synced
    // (annotation_mark, personal_note_mark).
    r#"
    ALTER TABLE annotations ADD COLUMN pinned_at TEXT;
    ALTER TABLE annotations ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE personal_notes ADD COLUMN pinned_at TEXT;
    ALTER TABLE personal_notes ADD COLUMN tags TEXT NOT NULL DEFAULT '[]';
    "#,
    // v35: where each book is downloaded. `devices`: every device and sync
    // place by name, synced (device). `book_holders`: which of them has each
    // book's file, synced (book_holder), for Book details and so tidying
    // keeps what a phone has. `phone_visits`: books this phone fetched just
    // to open, removed again after a while unless kept. `cover_cache`: covers
    // this phone fetched when shown, the oldest let go past a size. Those two
    // stay on the device. Personal notes can also belong to a Scribe book.
    r#"
    CREATE TABLE devices (
        device_id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE book_holders (
        device_id TEXT NOT NULL,
        book_id TEXT NOT NULL,
        held INTEGER NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (device_id, book_id)
    );
    CREATE INDEX book_holders_book ON book_holders (book_id);
    CREATE TABLE phone_visits (
        book_id TEXT PRIMARY KEY,
        fetched_at TEXT NOT NULL
    );
    CREATE TABLE cover_cache (
        book_id TEXT PRIMARY KEY,
        bytes INTEGER NOT NULL,
        fetched_at TEXT NOT NULL
    );
    -- A personal note can belong to a book you're writing in Scribe, as its
    -- research and plans, synced (personal_note_project).
    ALTER TABLE personal_notes ADD COLUMN project_id TEXT;
    "#,
    // v36: where a book in Scribe came from (see provenance.rs).
    // `writing_provenance`: each signed record of the person confirming they
    // may publish a manuscript they imported, or of a book being duplicated,
    // synced (writing_provenance) and never changed once made.
    // `provenance_log`: this device's own history of those events, and of
    // records that failed their check. `writing_sources`: the original file
    // of each import, kept on the device that imported it. `signing_key`:
    // this device's key for signing records. The last three stay on the device.
    r#"
    CREATE TABLE writing_provenance (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        event TEXT NOT NULL,
        record TEXT NOT NULL,
        signature TEXT NOT NULL,
        public_key TEXT NOT NULL,
        key_id TEXT NOT NULL,
        apple_stamp TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX writing_provenance_project ON writing_provenance (project_id);
    CREATE TABLE provenance_log (
        id INTEGER PRIMARY KEY,
        at TEXT NOT NULL,
        event TEXT NOT NULL,
        project_id TEXT NOT NULL,
        record_id TEXT,
        detail TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE writing_sources (
        project_id TEXT NOT NULL,
        sha256 TEXT NOT NULL,
        name TEXT NOT NULL,
        bytes INTEGER NOT NULL,
        file TEXT NOT NULL,
        kept_at TEXT NOT NULL,
        PRIMARY KEY (project_id, sha256)
    );
    CREATE TABLE signing_key (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        pkcs8 BLOB NOT NULL,
        created_at TEXT NOT NULL
    );
    "#,
    // v37: books bought on Kindle, from a KindLogger export (see kindle.rs),
    // synced (kindle_purchase). `book_id` is the library book it was matched
    // to; `match_state` is 'auto' or 'probable' while waiting for review,
    // then 'confirmed' or 'rejected'. `dismissed_at`: taken off the
    // "Kindle, not in library" list by hand, so a new import leaves it off.
    r#"
    CREATE TABLE kindle_purchases (
        asin TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        acquired_at TEXT,
        borrowed INTEGER NOT NULL DEFAULT 0,
        read INTEGER NOT NULL DEFAULT 0,
        link TEXT NOT NULL DEFAULT '',
        cover_url TEXT NOT NULL DEFAULT '',
        book_id TEXT,
        match_state TEXT,
        dismissed_at TEXT,
        added_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE INDEX kindle_purchases_book ON kindle_purchases (book_id);
    "#,
    // v38: optional folders for browser bookmarks.
    "ALTER TABLE bookmarks ADD COLUMN folder TEXT;",
    // v39: optional additional Archive matches for a Kindle box set.
    "ALTER TABLE kindle_purchases ADD COLUMN matched_books TEXT;",
    r#"
    ALTER TABLE books ADD COLUMN audio_type TEXT;
    CREATE TABLE archive_series_pins (
        name TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        pinned_at TEXT
    );
    "#,
    // v41: Discover across devices. `browser_history.device_id`: the device
    // each visit was made on (empty for visits from before). `browser_device_tabs`:
    // the tabs open on each device (never private ones), as a JSON list,
    // synced (browser_device_tabs) with Discover history.
    r#"
    ALTER TABLE browser_history ADD COLUMN device_id TEXT;
    CREATE TABLE browser_device_tabs (
        device_id TEXT PRIMARY KEY,
        tabs TEXT NOT NULL DEFAULT '[]',
        updated_at TEXT NOT NULL
    );
    "#,
    // v42: Discover's saved sessions, synced, each noting the device it was first saved on.
    r#"
    CREATE TABLE browser_sessions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        tabs TEXT NOT NULL DEFAULT '[]',
        active INTEGER NOT NULL DEFAULT 0,
        device_id TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    "#,
    // From 0.107 a book's file in the cloud is named by the
    // first 16 characters of its hash. What was sent is noted under that name.
    r#"
    INSERT OR IGNORE INTO sync_files (path, uploaded_at, failed_at, error)
        SELECT 'books/' || substr(path, 7, 16) || substr(path, 71), uploaded_at, failed_at, error FROM sync_files
        WHERE path LIKE 'books/%' AND substr(path, 71, 1) = '.' AND instr(substr(path, 7, 64), '.') = 0;
    DELETE FROM sync_files
        WHERE path LIKE 'books/%' AND substr(path, 71, 1) = '.' AND instr(substr(path, 7, 64), '.') = 0;
    INSERT OR IGNORE INTO sync_files_also (path, uploaded_at, failed_at, error)
        SELECT 'books/' || substr(path, 7, 16) || substr(path, 71), uploaded_at, failed_at, error FROM sync_files_also
        WHERE path LIKE 'books/%' AND substr(path, 71, 1) = '.' AND instr(substr(path, 7, 64), '.') = 0;
    DELETE FROM sync_files_also
        WHERE path LIKE 'books/%' AND substr(path, 71, 1) = '.' AND instr(substr(path, 7, 64), '.') = 0;
    "#,
    // v44: real folders for Discover bookmarks, which can hold folders too.
    // `bookmarks.folder` stays as the folder's name for older TBVs.
    r#"
    CREATE TABLE bookmark_folders (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        parent_id TEXT,
        position REAL NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    ALTER TABLE bookmarks ADD COLUMN folder_id TEXT;
    "#,
    // v45: finds an ebook's audiobook without reading every audiobook, for
    // the paired marks on every book in a list.
    "CREATE INDEX IF NOT EXISTS audiobooks_ebook ON audiobooks(ebook_id);",
    // v46: favourite series (the stack, not each book in it), and the Top
    // five: up to five favourite books or series, keyed "book:<id>" or
    // "series:<name>". Both sync; a removal keeps its row with a NULL time.
    // `series_lists.removed`: keys of listed books the person said aren't in
    // the series (a wrong match online), kept off the list and its count.
    r#"
    CREATE TABLE series_favourites (
        name TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        favourite_at TEXT
    );
    CREATE TABLE top_favourites (
        key TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        top_at TEXT
    );
    ALTER TABLE series_lists ADD COLUMN removed TEXT NOT NULL DEFAULT '[]';
    "#,
    // v47: the library's friend code (like TBV-7K3Q-9F2M), shown on Profile so
    // friends can add you. Made once and synced on its own, apart from the
    // profile, so a new device making one never outranks the name and picture.
    "CREATE TABLE friend_code (id TEXT PRIMARY KEY, code TEXT NOT NULL, made_at TEXT NOT NULL);",
    // v48: Oathkin, the friend codes saved here (embre, 20 November), by code.
    // A removed friend keeps its row with removed_at, so the removal syncs.
    "CREATE TABLE friends (code TEXT PRIMARY KEY, name TEXT, added_at TEXT NOT NULL, removed_at TEXT);",
    // v49: a deleted book can be forgotten (embre, 21 November): importing its
    // file again is then a plain import, neither skipped nor put in Previously
    // deleted. Synced with the book, so every device forgets it.
    "ALTER TABLE books ADD COLUMN forgotten_at TEXT;",
    // v50: hidden books (embre, 21 November), synced (book_hidden), and the
    // Hidden collection's password as a salted hash, synced (hidden_lock).
    r#"
    ALTER TABLE books ADD COLUMN hidden_at TEXT;
    CREATE TABLE hidden_lock (id TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL, rounds INTEGER NOT NULL, updated_at TEXT NOT NULL);
    "#,
    // v51: deleted books wait in a bin for 15 days (embre, 28 November):
    // `binned_at` is when, synced with the book; restoring clears it, and
    // once the days have passed the book is deleted for good.
    "ALTER TABLE books ADD COLUMN binned_at TEXT;",
    // v52: Find alike groups ignored (embre, 28 November), for some hours or
    // for good (`until` empty), by the keys the group was found by. Synced.
    r#"
    CREATE TABLE alike_ignored (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        name TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        keys TEXT NOT NULL,
        until TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    "#,
    // v53: whole-book translations (embre, 28 November), one row per
    // section, made by Apple Translate or the reader's own AI. `blocks` is
    // the section's translated text blocks in reading order. Synced, so a
    // book translated once reads translated on every device.
    r#"
    CREATE TABLE book_translations (
        book_id TEXT NOT NULL,
        engine TEXT NOT NULL,
        lang TEXT NOT NULL,
        section INTEGER NOT NULL,
        blocks TEXT NOT NULL,
        sections INTEGER NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, engine, lang, section)
    );
    "#,
    // v54: sorting suggestions found without AI (embre, 28 November), each
    // waiting for Approve or Deny. Synced, so a denied one stays denied on
    // every device; `before` holds the edits an approval replaced, for Undo.
    r#"
    CREATE TABLE suggestions (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL,
        reason TEXT NOT NULL,
        was TEXT NOT NULL,
        now TEXT NOT NULL,
        changes TEXT NOT NULL,
        state TEXT NOT NULL DEFAULT 'open',
        before TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    "#,
    // v55: the reading goal (embre, 30 November): books to finish in a day,
    // week, month or year. One row, 'me'. Synced.
    r#"
    CREATE TABLE reading_goal (
        id TEXT PRIMARY KEY,
        books INTEGER NOT NULL,
        period TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    "#,
    // v56: the books in a Kobo account (embre, 30 November; see kobo.rs).
    // Synced, so a book one device brought in isn't fetched by another, and
    // locked (copy-protected) ones are listed everywhere. Never unlocked.
    r#"
    CREATE TABLE kobo_items (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        author TEXT NOT NULL DEFAULT '',
        series TEXT,
        series_number TEXT,
        cover_url TEXT,
        link TEXT,
        audiobook INTEGER NOT NULL DEFAULT 0,
        archived INTEGER NOT NULL DEFAULT 0,
        locked INTEGER NOT NULL DEFAULT 0,
        fetched_at TEXT,
        added_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    "#,
    // v57: books locked by Adobe (embre, 30 November; see drm.rs). The lock
    // found inside a book's file is synced, so every device lists it; which
    // files this device has looked inside stays here.
    r#"
    CREATE TABLE locked_books (
        book_id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        added_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    CREATE TABLE lock_checked (
        book_id TEXT PRIMARY KEY,
        checked_at TEXT NOT NULL
    );
    "#,
    // v58: small lists that lived only in the app window's storage, which an
    // update could empty (embre, 1 December; see kept.rs). One row per kind
    // of list, synced, merged item by item.
    r#"
    CREATE TABLE kept_lists (
        name TEXT PRIMARY KEY,
        items TEXT NOT NULL,
        updated_at TEXT NOT NULL
    );
    "#,
    // v59: changes from a newer TBV, of a kind this one doesn't know yet,
    // set aside (the latest of each) and taken in once TBV is updated, so an
    // update never has to read every change file again (embre, 2 December).
    r#"
    CREATE TABLE sync_parked (
        lane TEXT NOT NULL,
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        changed_at TEXT NOT NULL,
        record TEXT NOT NULL,
        PRIMARY KEY (lane, kind, key)
    );
    "#,
    // v60: a book's covers (variant covers, and one group for each book
    // inside an omnibus: `part` "4", "" for the book itself), and the books
    // inside an omnibus: where each starts and whether it's read (embre,
    // 2 December; see covers.rs). Both synced.
    r#"
    CREATE TABLE book_covers (
        id TEXT PRIMARY KEY,
        book_id TEXT NOT NULL,
        part TEXT NOT NULL DEFAULT '',
        label TEXT NOT NULL DEFAULT '',
        picture TEXT NOT NULL,
        chosen_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        deleted_at TEXT
    );
    CREATE INDEX book_covers_book ON book_covers (book_id);
    CREATE TABLE omnibus_parts (
        book_id TEXT NOT NULL,
        part TEXT NOT NULL,
        title TEXT NOT NULL DEFAULT '',
        start REAL,
        start_label TEXT NOT NULL DEFAULT '',
        done_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (book_id, part)
    );
    "#,
    // v61: Nexus's Downloads, one record per download (embre, 3 December; see
    // downloads.rs). Kept on this device only, never synced.
    r#"
    CREATE TABLE downloads (
        id TEXT PRIMARY KEY,
        at INTEGER NOT NULL,
        record TEXT NOT NULL
    );
    CREATE INDEX downloads_at ON downloads (at);
    "#,
    // v62: authors' names (embre, 4 December; see author_names.rs): how each
    // sorts, and which names are one person. Synced.
    r#"
    CREATE TABLE author_names (
        key TEXT PRIMARY KEY,
        sort_as TEXT NOT NULL DEFAULT '',
        same_as TEXT NOT NULL DEFAULT '',
        from_book INTEGER NOT NULL DEFAULT 0,
        updated_at TEXT NOT NULL
    );
    "#,
    // v63: ratings of individual books in an omnibus. Synced separately
    // so changing a rating doesn't replace a tick or chapter on another device.
    r#"
    CREATE TABLE omnibus_part_ratings (
        book_id TEXT NOT NULL,
        part TEXT NOT NULL,
        rating REAL CHECK (rating IS NULL OR (rating BETWEEN 0.25 AND 5 AND rating * 4 = CAST(rating * 4 AS INTEGER))),
        PRIMARY KEY (book_id, part)
    );
    "#,
    // v64: where each Finished mark came from (embre, 12 December: books
    // marked Finished that they never marked). Kept on this device only.
    // Code that marks books sets `status_mark_source` first (see
    // `Library::marking`); anything that doesn't is recorded as unknown.
    r#"
    CREATE TABLE status_marks (
        book_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        at TEXT NOT NULL
    );
    CREATE TABLE status_mark_source (
        source TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT ''
    );
    CREATE TRIGGER status_marked AFTER UPDATE OF status ON books
    WHEN NEW.status = 'read' AND OLD.status IS NOT 'read'
    BEGIN
        INSERT OR REPLACE INTO status_marks (book_id, source, detail, at) VALUES (
            NEW.id,
            COALESCE((SELECT source FROM status_mark_source LIMIT 1), 'unknown'),
            COALESCE((SELECT detail FROM status_mark_source LIMIT 1), ''),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;
    CREATE TRIGGER status_marked_new AFTER INSERT ON books
    WHEN NEW.status = 'read'
    BEGIN
        INSERT OR REPLACE INTO status_marks (book_id, source, detail, at) VALUES (
            NEW.id,
            COALESCE((SELECT source FROM status_mark_source LIMIT 1), 'unknown'),
            COALESCE((SELECT detail FROM status_mark_source LIMIT 1), ''),
            strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
    END;
    CREATE TRIGGER status_unmarked AFTER UPDATE OF status ON books
    WHEN NEW.status IS NOT 'read'
    BEGIN
        DELETE FROM status_marks WHERE book_id = NEW.id;
    END;
    "#,
    // v65: what each sync place really holds, listed at the end of a sync
    // (sync plan step 1, 16 December). Only watched and logged for now.
    r#"
    CREATE TABLE sync_inventory (
        lane TEXT NOT NULL,
        path TEXT NOT NULL,
        bytes INTEGER,
        PRIMARY KEY (lane, path)
    );
    CREATE TABLE sync_inventory_runs (
        lane TEXT PRIMARY KEY,
        listed_at TEXT NOT NULL,
        complete INTEGER NOT NULL,
        files INTEGER NOT NULL,
        problem TEXT
    );
    "#,
    // v66: copied vs confirmed (sync plan step 2, 16 December). `uploaded_at`
    // only says TBV finished copying a file to the place; `confirmed_at` says
    // the place really has it: listed by the service, or, for a synced
    // folder, its cloud app says it's uploaded ('listed', 'uploaded', or
    // 'folder' for a plain folder with no cloud app, 'fetched' when downloaded
    // from a service; 'differs' with no date: the listing found it missing or at
    // another size, so a cloud app's word alone can't confirm it; 'wrong': its
    // fingerprint wasn't the book's when fetched, 0.251.13). Every
    // place is listed again at the next sync so what's already there is confirmed.
    r#"
    ALTER TABLE sync_files ADD COLUMN confirmed_at TEXT;
    ALTER TABLE sync_files ADD COLUMN confirmed_how TEXT;
    ALTER TABLE sync_files_also ADD COLUMN confirmed_at TEXT;
    ALTER TABLE sync_files_also ADD COLUMN confirmed_how TEXT;
    DELETE FROM sync_inventory_runs;
    "#,
    // v67: book copies checked byte for byte in a sync place before this
    // device's own copy may go (embre, 17 December: nothing is removed on a
    // size match alone; sync/verify.rs). Kept on this device only.
    r#"
    CREATE TABLE verified_copies (
        place TEXT NOT NULL,
        book_id TEXT NOT NULL,
        how TEXT NOT NULL,
        verified_at TEXT NOT NULL,
        PRIMARY KEY (place, book_id)
    );
    "#,
    // v68: listed books of a series the person said are already in the
    // library ("Already in my Archive", embre 18 December): a JSON object of
    // list key to book id. Synced with the rest of the series list.
    "ALTER TABLE series_lists ADD COLUMN owned TEXT NOT NULL DEFAULT '{}';",
    // v69: changes that can wait to be sent like a reading place (heat while
    // reading, embre 23 December): what the series check found online and
    // the "New in your series" list it keeps. The person's own changes to
    // the same series go at once. Kept on this device only.
    r#"
    CREATE TABLE sync_can_wait (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        PRIMARY KEY (kind, key)
    );
    "#,    // v70: change files of other devices this one is missing: found empty or
    // broken and passed over (Phase 0A, 24 December). Kept apart from the
    // sync position, which a restart or a category turned on empties, and
    // never forgotten with time: a gap closes only when this device reads
    // the file whole. One row per sync place, library (its wake-up name),
    // device and file. Kept on this device only.
    r#"
    CREATE TABLE sync_gaps (
        lane TEXT NOT NULL,
        library TEXT NOT NULL,
        device TEXT NOT NULL,
        batch INTEGER NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        failure TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_checked INTEGER,
        checks INTEGER NOT NULL DEFAULT 0,
        state TEXT NOT NULL DEFAULT 'open',
        resolution TEXT,
        resolved_at TEXT,
        PRIMARY KEY (lane, library, device, batch)
    );
    "#,
    // v71: marking a book Unread forgets when it was last opened (embre, 26
    // December: an unread book isn't the last one read). `unread_marks` keeps
    // when it was marked, here or on another device (that change's own time,
    // set in `status_mark_source.at` while sync writes it), so
    // Audiobookshelf's older place doesn't win over "Unplayed" now that the
    // book has no opened time. Kept on this device only.
    //
    // Books marked Unread before this still have their opened time; with no
    // place left they're cleared the same way, that time kept as the mark. The sync trigger is dropped
    // first (it comes back as the library opens), so this tidy-up stays on
    // each device and can't send an old Unread over newer reading elsewhere.
    r#"
    CREATE TABLE unread_marks (
        book_id TEXT PRIMARY KEY,
        at TEXT NOT NULL
    );
    ALTER TABLE status_mark_source ADD COLUMN at TEXT;
    CREATE TRIGGER unread_marked AFTER UPDATE OF status ON books
    WHEN NEW.status = 'unread' AND OLD.status IS NOT 'unread'
    BEGIN
        INSERT OR REPLACE INTO unread_marks (book_id, at) VALUES (
            NEW.id,
            COALESCE((SELECT at FROM status_mark_source LIMIT 1), strftime('%Y-%m-%dT%H:%M:%fZ', 'now')));
    END;
    INSERT OR REPLACE INTO unread_marks (book_id, at)
    SELECT id, last_opened_at FROM books
    WHERE status = 'unread' AND last_opened_at IS NOT NULL AND resume_locator IS NULL AND total_progression IS NULL;
    DROP TRIGGER IF EXISTS sync_book_progress_upd;
    UPDATE books SET last_opened_at = NULL
    WHERE status = 'unread' AND last_opened_at IS NOT NULL AND resume_locator IS NULL AND total_progression IS NULL;
    "#,
    // v72: Resonance's pinned series (embre, 28 December), kept apart from the
    // Archive's so a series name in both places is pinned in each on its own.
    r#"
    CREATE TABLE IF NOT EXISTS resonance_series_pins (
        name TEXT PRIMARY KEY,
        label TEXT NOT NULL,
        pinned_at TEXT
    );
    "#,
    // v73: foundations for Dropped (embre's spec, 28 December; update 2 of 3,
    // nothing switched on yet).
    // - books.status_changed_at: when this book's reading status was last
    //   changed on purpose. It travels in its own sync record (book_status),
    //   so a reading-place save from a device that hadn't heard of a Drop
    //   can't undo it. Left empty for statuses set before now.
    // - reading_history: the book's series and number, kept after the book
    //   leaves the library, and whether it's hidden (Hidden comes first, even
    //   once the book is deleted).
    // - omnibus_parts.dropped_at: a book inside an omnibus can be dropped on
    //   its own (stored, not used until update 3).
    r#"
    ALTER TABLE books ADD COLUMN status_changed_at TEXT;
    ALTER TABLE reading_history ADD COLUMN series TEXT;
    ALTER TABLE reading_history ADD COLUMN series_index REAL;
    ALTER TABLE reading_history ADD COLUMN hidden INTEGER NOT NULL DEFAULT 0;
    UPDATE reading_history SET hidden = 1
        WHERE book_id IN (SELECT id FROM books WHERE hidden_at IS NOT NULL AND deleted_at IS NULL);
    UPDATE reading_history SET
        series = (SELECT NULLIF(TRIM(COALESCE(
                    (SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'series'),
                    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'series'),
                    b.series)), '') FROM books b WHERE b.id = reading_history.book_id),
        series_index = (SELECT COALESCE(
                    CAST(NULLIF((SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'series_index'), '') AS REAL),
                    CAST(NULLIF((SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'series_index'), '') AS REAL),
                    b.series_index) FROM books b WHERE b.id = reading_history.book_id)
        WHERE book_id IN (SELECT id FROM books);
    ALTER TABLE omnibus_parts ADD COLUMN dropped_at TEXT;
    "#,
];

/// Early builds had four built-in shelves, but three of them repeated smart
/// collections (Favourites, In progress, Read). Only Up Next is kept
/// (Sent to device came later, in v16). Run at
/// every open, so it also tidies a library restored from an old backup.
const RETIRED_SHELVES: &str = r#"
    DELETE FROM collection_books WHERE collection_id IN ('shelf:favorites', 'shelf:reading', 'shelf:completed');
    DELETE FROM collections WHERE id IN ('shelf:favorites', 'shelf:reading', 'shelf:completed');
    UPDATE collections SET name = 'Queue Shelf' WHERE id = 'shelf:want_to_read' AND name IS NOT 'Queue Shelf';
    UPDATE collections SET name = 'Sent to device' WHERE id = 'shelf:send_to_device' AND name = 'Send to device';
"#;

/// Brings a database up to the current schema, one step at a time.
pub(crate) fn migrate(conn: &mut Connection) -> Result<()> {
    let version: usize = conn.pragma_query_value(None, "user_version", |r| r.get(0))?;
    for (index, sql) in MIGRATIONS.iter().enumerate().skip(version) {
        let tx = conn.transaction()?;
        tx.execute_batch(sql)?;
        tx.pragma_update(None, "user_version", index + 1)?;
        tx.commit()?;
    }
    Ok(())
}

/// SQLite's own `lower()` only folds A–Z, so "Émile" would never match "émile".
/// `tbv_fold` lowercases with Rust's Unicode-aware rules instead.
///
/// `tbv_language` turns a language as books spell it into a short code.
///
/// `tbv_file_name` is the last part of a path, so a search for a folder's name doesn't find every book in it.
///
/// `tbv_sync_live` tells the sync triggers whether a change is this device's own.
/// Whether `error` is a write tried on the reading connection ([`Library::open_reader`]).
pub fn is_read_only(error: &crate::error::Error) -> bool {
    let text = error.to_string();
    text.contains("readonly database") || text.contains("read-only") || text.contains("query_only")
}

/// How long a look at whether a book's file is on this device is trusted.
const FILE_CHECK_FOR: std::time::Duration = std::time::Duration::from_secs(60);
/// Book files looked for lately, and whether they were there.
static FILE_CHECKS: std::sync::Mutex<Option<std::collections::HashMap<String, (bool, std::time::Instant)>>> = std::sync::Mutex::new(None);

/// Whether a book's file is on this device. With Downloaded on, the Archive
/// asked the disk about every book in the library several times for each
/// page it showed, which took 20 to 30 seconds on a big library (embre,
/// 4 December). Each file is looked for once a minute at most; a download
/// or removal TBV makes forgets what was seen (the local_files triggers).
fn file_is_here(path: &str) -> bool {
    let now = std::time::Instant::now();
    if let Ok(checks) = FILE_CHECKS.lock() {
        if let Some((here, at)) = checks.as_ref().and_then(|c| c.get(path)) {
            if now.duration_since(*at) < FILE_CHECK_FOR {
                return *here;
            }
        }
    }
    let here = std::path::Path::new(path).is_file();
    if let Ok(mut checks) = FILE_CHECKS.lock() {
        let checks = checks.get_or_insert_with(Default::default);
        if checks.len() > 500_000 {
            checks.clear();
        }
        checks.insert(path.to_string(), (here, now));
    }
    here
}

/// Forgets every file looked for, so the next look goes to the disk.
pub(crate) fn forget_file_checks() {
    if let Ok(mut checks) = FILE_CHECKS.lock() {
        *checks = None;
    }
}

/// This device's list of the books it holds (sync/holdings.rs) follows every
/// book file TBV adds or takes away here, straight away, so Downloaded and
/// the devices' smart compendiums don't wait for a sync (embre, 4 December).
const KEEP_HELD: &str = "
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_held_added AFTER INSERT ON main.local_files WHEN NEW.path IS NOT NULL BEGIN
        INSERT INTO book_holders (device_id, book_id, held, updated_at)
        SELECT value, NEW.book_id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM device_settings WHERE key = 'sync.device_id'
        ON CONFLICT (device_id, book_id) DO UPDATE SET held = 1, updated_at = excluded.updated_at WHERE held != 1;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_held_now AFTER UPDATE OF path ON main.local_files
    WHEN NEW.path IS NOT NULL BEGIN
        INSERT INTO book_holders (device_id, book_id, held, updated_at)
        SELECT value, NEW.book_id, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now') FROM device_settings WHERE key = 'sync.device_id'
        ON CONFLICT (device_id, book_id) DO UPDATE SET held = 1, updated_at = excluded.updated_at WHERE held != 1;
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_held_no_more AFTER UPDATE OF path ON main.local_files
    WHEN OLD.path IS NOT NULL AND NEW.path IS NULL BEGIN
        UPDATE book_holders SET held = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE book_id = OLD.book_id AND held = 1 AND device_id = (SELECT value FROM device_settings WHERE key = 'sync.device_id');
    END;
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_held_gone AFTER DELETE ON main.local_files BEGIN
        UPDATE book_holders SET held = 0, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
        WHERE book_id = OLD.book_id AND held = 1 AND device_id = (SELECT value FROM device_settings WHERE key = 'sync.device_id');
    END;
";

/// Book files TBV adds, moves or removes are looked for again (see `file_is_here`).
const FORGET_FILE_CHECKS: &str = "
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_files_added AFTER INSERT ON main.local_files BEGIN SELECT tbv_forget_file_checks(); END;
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_files_changed AFTER UPDATE ON main.local_files BEGIN SELECT tbv_forget_file_checks(); END;
    CREATE TEMP TRIGGER IF NOT EXISTS tbv_files_gone AFTER DELETE ON main.local_files BEGIN SELECT tbv_forget_file_checks(); END;
";

fn register_functions(conn: &Connection, sync_live: &Arc<AtomicBool>) -> Result<()> {
    use rusqlite::functions::FunctionFlags;
    conn.create_scalar_function(
        "tbv_fold",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(ctx.get::<Option<String>>(0)?.map(|s| s.to_lowercase())),
    )?;
    // One key for a person however the name is written, and whichever of their names it is (people.rs).
    conn.create_scalar_function("tbv_person", 1, FunctionFlags::SQLITE_UTF8, |ctx| {
        Ok(ctx.get::<Option<String>>(0)?.map(|s| crate::people::key(&s)))
    })?;
    // One key for a name however it's written, but never another name's.
    conn.create_scalar_function(
        "tbv_written",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(ctx.get::<Option<String>>(0)?.map(|s| crate::people::written_key(&s))),
    )?;
    // How a name sorts, surname first (author_names.rs).
    conn.create_scalar_function("tbv_author_sort", 1, FunctionFlags::SQLITE_UTF8, |ctx| {
        Ok(ctx.get::<Option<String>>(0)?.map(|s| crate::author_names::sort_name(&s)))
    })?;
    // The name a person shows as when other names are the same as them, or null.
    conn.create_scalar_function("tbv_main_name", 1, FunctionFlags::SQLITE_UTF8, |ctx| {
        Ok(ctx.get::<Option<String>>(0)?.and_then(|key| crate::author_names::main_name(key.split('\u{1f}').next().unwrap_or_default())))
    })?;
    // A JSON list of names, each both ways round, for searching.
    conn.create_scalar_function(
        "tbv_people",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(ctx.get::<Option<String>>(0)?.map(|s| crate::people::search_text(&s))),
    )?;
    conn.create_scalar_function(
        "tbv_language",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| Ok(ctx.get::<Option<String>>(0)?.and_then(|s| crate::browse::language_code(&s))),
    )?;
    conn.create_scalar_function(
        "tbv_file_name",
        1,
        FunctionFlags::SQLITE_UTF8 | FunctionFlags::SQLITE_DETERMINISTIC,
        |ctx| {
            Ok(ctx.get::<Option<String>>(0)?.map(|path| path.rsplit(['/', '\\']).next().unwrap_or_default().to_string()))
        },
    )?;
    let live = sync_live.clone();
    conn.create_scalar_function("tbv_file_exists", 1, FunctionFlags::SQLITE_UTF8, |ctx| {
        Ok(ctx.get::<Option<String>>(0)?.is_some_and(|path| file_is_here(&path)))
    })?;
    conn.create_scalar_function("tbv_forget_file_checks", 0, FunctionFlags::SQLITE_UTF8, |_| {
        forget_file_checks();
        Ok(None::<i64>)
    })?;
    conn.create_scalar_function("tbv_sync_live", 0, FunctionFlags::SQLITE_UTF8, move |_| {
        Ok(live.load(Ordering::Relaxed))
    })?;
    Ok(())
}

impl Library {
    pub fn open(paths: LibraryPaths) -> Result<Self> {
        if let Some(parent) = paths.database.parent() {
            fs::create_dir_all(parent)?;
        }
        fs::create_dir_all(&paths.books_dir)?;
        fs::create_dir_all(&paths.covers_dir)?;
        let conn = Connection::open(&paths.database)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        let sync_live = Arc::new(AtomicBool::new(true));
        register_functions(&conn, &sync_live)?;
        let mut library = Self { conn, paths, sync_live, sync_epoch: 0 };
        library.migrate()?;
        library.load_names()?;
        crate::sync::install_triggers(&library.conn)?;
        library.conn.execute_batch(FORGET_FILE_CHECKS)?;
        library.conn.execute_batch(KEEP_HELD)?;
        library.conn.execute_batch(RETIRED_SHELVES)?;
        library.adopt_device_avatar()?;
        library.sync_discover_history_once()?;
        library.sent_to_device_to_up_next_once()?;
        library.split_ranged_series_once()?;
        library.keep_unspoken_supabase_once()?;
        library.name_placeholder_downloads_once()?;
        library.follow_moved_folders()?;
        library.forget_mark_source()?;
        // A library that syncs empties its bin after a sync instead (run_lanes),
        // so a book restored on another device meanwhile isn't deleted here.
        if !library.has_synced()? {
            library.empty_bin()?;
        }
        Ok(library)
    }

    /// A second connection to the same library for reading only (embre, 3 December),
    /// so pages and lists never wait while sync or an import writes. It can't
    /// change anything: a write through it fails with [`is_read_only`], and the
    /// caller does that work on the main connection instead.
    pub fn open_reader(&self) -> Result<Self> {
        let conn = Connection::open(&self.paths.database)?;
        conn.pragma_update(None, "foreign_keys", "ON")?;
        conn.pragma_update(None, "query_only", "ON")?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        register_functions(&conn, &self.sync_live)?;
        Ok(Self { conn, paths: self.paths.clone(), sync_live: self.sync_live.clone(), sync_epoch: 0 })
    }

    /// Keep all queries supplying one view on the same committed SQLite
    /// snapshot, without freezing readers of other pages or the WAL writer.
    pub fn read_snapshot<T>(&self, work: impl FnOnce(&Self) -> Result<T>) -> Result<T> {
        let transaction = self.conn.unchecked_transaction()?;
        let result = work(self)?;
        transaction.commit()?;
        Ok(result)
    }

    /// Discover's history syncs like any browser's (0.92). Libraries from
    /// before had it off unless someone turned it on, so it's turned on once.
    fn sync_discover_history_once(&self) -> Result<()> {
        const DONE: &str = "once.discoverHistorySync";
        if self.setting(DONE)?.is_some() {
            return Ok(());
        }
        if let Some(saved) = self.setting(crate::sync::APP_SETTINGS)? {
            if let Ok(serde_json::Value::Object(mut app)) = serde_json::from_str::<serde_json::Value>(&saved) {
                let sync = app.entry("sync").or_insert_with(|| serde_json::json!({}));
                if let Some(sync) = sync.as_object_mut() {
                    sync.insert("browserHistory".into(), serde_json::Value::Bool(true));
                    self.set_setting(crate::sync::APP_SETTINGS, &serde_json::Value::Object(app).to_string())?;
                }
            }
        }
        self.set_setting(DONE, "1")
    }

    /// Box sets imported before TBV read "Name 1-3" as a range are put right, once.
    pub(crate) fn split_ranged_series_once(&self) -> Result<()> {
        const DONE: &str = "once.rangedSeries";
        if self.setting(DONE)?.is_some() {
            return Ok(());
        }
        self.split_ranged_series(None)?;
        self.set_setting(DONE, "1")
    }

    /// Books downloaded before TBV saw through placeholder titles ("temp2" by
    /// Unknown, embre 3 December) take the title, and author, from the
    /// download's file name, once. Kept as an edit so other devices get it.
    pub(crate) fn name_placeholder_downloads_once(&self) -> Result<()> {
        const DONE: &str = "once.placeholderTitles";
        if self.setting(DONE)?.is_some() {
            return Ok(());
        }
        let mut named: Vec<(String, String, Vec<String>)> = Vec::new();
        {
            // Only the details as shown: a title or author already put right,
            // by hand or by a lookup online, is left as it is.
            let mut statement = self.conn.prepare(&format!(
                "SELECT b.id, {title}, {authors}, json_extract(d.record, '$.name')
                 FROM books b JOIN downloads d ON json_extract(d.record, '$.bookId') = b.id
                 WHERE b.deleted_at IS NULL
                 ORDER BY d.at DESC",
                title = crate::details::shown_sql("title"),
                authors = crate::details::shown_sql("authors"),
            ))?;
            let rows = statement.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?))
            })?;
            for row in rows {
                let (id, title, authors, name) = row?;
                let Some(name) = name.filter(|_| is_placeholder_title(&title)) else { continue };
                if named.iter().any(|(seen, _, _)| *seen == id) {
                    continue;
                }
                let shown: Vec<String> = authors.and_then(|a| serde_json::from_str(&a).ok()).unwrap_or_default();
                let mut metadata = crate::epub::BookMetadata { title: Some(title), authors: shown.clone(), ..Default::default() };
                drop_placeholders(&mut metadata, Path::new(&name));
                // The authors change only when what's shown was a placeholder too.
                let authors = if metadata.authors != shown && shown.iter().all(|a| PLACEHOLDER_AUTHORS.contains(&a.trim().to_lowercase().as_str())) {
                    metadata.authors
                } else {
                    Vec::new()
                };
                named.push((id, metadata.title.unwrap_or_default(), authors));
            }
        }
        for (id, title, authors) in named {
            let mut changes = vec![crate::details::DetailChange { field: "title".into(), value: Some(title) }];
            if !authors.is_empty() {
                changes.push(crate::details::DetailChange { field: "authors".into(), value: Some(serde_json::to_string(&authors)?) });
            }
            self.edit_details(&[id], &changes)?;
        }
        self.set_setting(DONE, "1")
    }

    /// Sent to device is gone from the smart compendiums (embre, 28 November):
    /// the books in it go into Up Next instead, once.
    pub(crate) fn sent_to_device_to_up_next_once(&self) -> Result<()> {
        const DONE: &str = "once.sentToUpNext";
        if self.setting(DONE)?.is_some() {
            return Ok(());
        }
        self.conn.execute(
            "UPDATE books SET want_to_read = 1
             WHERE phone_wanted = 1 AND want_to_read = 0 AND deleted_at IS NULL AND same_as IS NULL",
            [],
        )?;
        self.set_setting(DONE, "1")
    }

    /// The iPhone gives an app a new folder path whenever it's updated, so
    /// the paths kept for downloaded books and covers point at a folder
    /// that's gone. When TBV's own folders have moved, the kept paths move
    /// with them.
    fn follow_moved_folders(&self) -> Result<()> {
        for (key, now, column) in [
            ("paths.books_dir", &self.paths.books_dir, "path"),
            ("paths.covers_dir", &self.paths.covers_dir, "cover_path"),
        ] {
            let now = now.to_string_lossy().into_owned();
            let before: Option<String> =
                self.conn.query_row("SELECT value FROM device_settings WHERE key = ?1", params![key], |r| r.get(0)).optional()?;
            if let Some(before) = before.filter(|b| *b != now) {
                // Only paths inside the old folder, with a separator after it.
                self.conn.execute(
                    &format!(
                        "UPDATE local_files SET {column} = ?2 || substr({column}, length(?1) + 1)
                         WHERE substr({column}, 1, length(?1)) = ?1 AND substr({column}, length(?1) + 1, 1) IN ('/', '\\')"
                    ),
                    params![before, now],
                )?;
            }
            self.conn.execute(
                "INSERT INTO device_settings (key, value) VALUES (?1, ?2) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                params![key, now],
            )?;
        }
        Ok(())
    }

    /// The schema this version of TBV writes.
    pub(crate) fn schema_version() -> usize {
        MIGRATIONS.len()
    }

    pub(crate) fn migrate(&mut self) -> Result<()> {
        migrate(&mut self.conn)
    }

    pub fn paths(&self) -> &LibraryPaths {
        &self.paths
    }

    /// Imports each file: copies it into the library folder (the original is
    /// left untouched), reads its metadata, and records it under its content hash.
    /// Imports files and folders. Folders are searched (including subfolders)
    /// for book files; other files inside them are skipped without a report.
    pub fn import_files(&mut self, sources: &[PathBuf]) -> Vec<ImportResult> {
        let files = find_book_files(sources, &self.paths.books_dir);
        files.iter().map(|source| self.import_one(source, false)).collect()
    }

    /// Takes in a downloaded file for a book that was only in the cloud.
    pub(crate) fn import_download(&mut self, file: &Path) -> ImportResult {
        self.import_one(file, true)
    }

    /// Where TBV keeps its own copies, which `find_book_files` skips.
    pub fn books_dir(&self) -> &Path {
        &self.paths.books_dir
    }

    fn import_one(&mut self, source: &Path, adopt: bool) -> ImportResult {
        let path = source.display().to_string();
        if !source.is_dir()
            && crate::audio::parse_group(source).is_none()
            && !extension_of(source).is_some_and(|ext| SUPPORTED_FORMATS.contains(&ext.as_str()))
        {
            return ImportResult::Unsupported { path };
        }
        let staged = match stage_source(&self.paths, source) {
            Ok(staged) => staged,
            Err(error) => return ImportResult::Failed { path, reason: error.to_string() },
        };
        let result = book_id_for_file(&staged.file).and_then(|id| self.try_import(&staged.file, &staged.format, id, adopt));
        staged.clean_up();
        match result {
            // Reported by the folder the person chose, not TBV's bundle of it.
            Ok(result) => result.from_path(path),
            Err(error) => ImportResult::Failed {
                path,
                reason: error.to_string(),
            },
        }
    }

    fn try_import(&mut self, source: &Path, format: &str, book_id: BookId, adopt: bool) -> Result<ImportResult> {
        let plan = match self.plan_import(source, format, book_id, adopt)? {
            ImportPlan::Finished(result) => return Ok(result),
            ImportPlan::Prepare(plan) => plan,
        };
        let prepared = plan.prepare(&self.paths)?;
        self.finish_import(prepared)
    }

    /// The quick first look at a hashed file: is there anything to do?
    pub fn import_plan(&self, source: &Path, format: &str, book_id: BookId) -> Result<ImportPlan> {
        self.plan_import(source, format, book_id, false)
    }

    /// As `import_plan`. `take` keeps this file for a book only in the cloud
    /// (one sent from another device, which sync had already listed).
    pub fn import_plan_taking(&self, source: &Path, format: &str, book_id: BookId, take: bool) -> Result<ImportPlan> {
        self.plan_import(source, format, book_id, take)
    }

    /// As `import_plan`. `adopt` takes the file in for a book only in the
    /// cloud, as a download does; an import leaves that book where it is.
    fn plan_import(&self, source: &Path, format: &str, book_id: BookId, adopt: bool) -> Result<ImportPlan> {
        let path = source.display().to_string();
        let known = self.title_of(&book_id)?;
        if let Some(title) = &known {
            // Checked against the whole library, books only in the cloud too.
            // A book whose copy here went missing does take the file back.
            let only_in_cloud = !self.had_local_file(&book_id)?;
            if self.has_local_file(&book_id)? || (only_in_cloud && !adopt) {
                return Ok(ImportPlan::Finished(ImportResult::AlreadyInLibrary { path, book_id, title: title.clone() }));
            }
        }
        if known.is_none() && self.skips_deleted()? && !self.deleted_for_a_document(&book_id)? {
            if let Some(title) = self.deleted_title(&book_id)? {
                return Ok(ImportPlan::Finished(ImportResult::SkippedDeleted { path, book_id, title }));
            }
        }
        let cover = if known.is_some() { self.cover_of(&book_id)? } else { None };
        // "Add anyway" lets one book in, once: by a blocked author, or
        // looking like one already in the Archive.
        let allowed = known.is_none() && self.take_allowed_once(&book_id)?;
        let blocked = if known.is_some() || allowed { Vec::new() } else { self.blocked_authors()? };
        Ok(ImportPlan::Prepare(ImportJob { source: source.to_path_buf(), format: format.to_string(), book_id, known, cover, blocked, allowed }))
    }

    /// Records a book whose file has been copied in. Quick: the library is
    /// only needed for this part.
    pub fn finish_import(&mut self, done: PreparedImport) -> Result<ImportResult> {
        let PreparedImport { job, title, metadata, stored, cover, blocked_by, in_archive } = done;
        let path = job.source.display().to_string();
        let book_id = job.book_id;
        if let Some(author) = blocked_by {
            return Ok(ImportResult::SkippedBlocked { path, book_id, title, author });
        }
        if let Some(found) = in_archive {
            return Ok(ImportResult::SkippedInArchive {
                path,
                book_id,
                title,
                format: job.format,
                archive_id: found.book_id,
                archive_title: found.title,
                how: found.how,
            });
        }
        let stored_path = stored.display().to_string();
        // Known already (maybe synced from elsewhere, or the same file twice
        // in one import): adopt this copy if there's none here.
        if let Some(title) = self.title_of(&book_id)? {
            if !self.has_local_file(&book_id)? {
                let cover = match self.cover_of(&book_id)? {
                    Some(cover) => Some(cover),
                    None => cover,
                };
                self.conn.execute(
                    "INSERT INTO local_files (book_id, path, cover_path) VALUES (?1, ?2, ?3)
                     ON CONFLICT(book_id) DO UPDATE SET path = excluded.path, cover_path = excluded.cover_path",
                    params![book_id, stored_path, cover],
                )?;
                if self.added_on_phone(&book_id)? {
                    self.take_details_from_file(&book_id, metadata.title.as_deref().unwrap_or(&title), &metadata)?;
                }
            }
            return Ok(ImportResult::AlreadyInLibrary { path, book_id, title });
        }

        let returned = self.deleted_title(&book_id)?.is_some();
        // A forgotten book's highlights, notes and bookmarks, deleted with it,
        // come back with it (its reading place never left the book).
        let forgotten: Option<String> = self
            .conn
            .query_row(
                "SELECT deleted_at FROM books WHERE id = ?1 AND deleted_at IS NOT NULL AND forgotten_at IS NOT NULL",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?;
        let tx = self.conn.transaction()?;
        if let Some(deleted_at) = &forgotten {
            tx.execute(
                "UPDATE annotations SET deleted_at = NULL, updated_at = ?3 WHERE book_id = ?1 AND deleted_at = ?2",
                params![book_id, deleted_at, now_utc()],
            )?;
        }
        tx.execute(
            // A book deleted earlier comes back when its file is imported again.
            "INSERT INTO books (id, title, authors, format, file_size, synopsis, publisher, language, added_at, series, series_index, isbn)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12)
             ON CONFLICT(id) DO UPDATE SET
                title = excluded.title, authors = excluded.authors, format = excluded.format, file_size = excluded.file_size,
                synopsis = excluded.synopsis, publisher = excluded.publisher, language = excluded.language,
                added_at = excluded.added_at, series = excluded.series, series_index = excluded.series_index,
                isbn = excluded.isbn, deleted_at = NULL, forgotten_at = NULL, binned_at = NULL",
            params![
                book_id,
                title,
                serde_json::to_string(&metadata.authors)?,
                job.format,
                fs::metadata(&stored)?.len() as i64,
                metadata.synopsis,
                metadata.publisher,
                metadata.language,
                now_utc(),
                metadata.series,
                metadata.series_index,
                metadata.isbn,
            ],
        )?;
        tx.execute(
            "INSERT INTO local_files (book_id, path, cover_path) VALUES (?1, ?2, ?3)
             ON CONFLICT(book_id) DO UPDATE SET path = excluded.path, cover_path = excluded.cover_path",
            params![book_id, stored_path, cover],
        )?;
        tx.commit()?;
        // Genres and a date are extras; a book still imports without them.
        let _ = self.keep_file_details(&book_id, &metadata.subjects, metadata.published.as_deref());
        let _ = self.split_ranged_series(Some(&book_id));
        // How its authors' names sort, as the book says (author_names.rs).
        let _ = self.note_book_sorts(&metadata.author_sorts);
        if let Some(audio) = &metadata.audio {
            self.keep_audio_details(&book_id, audio)?;
            self.keep_audio_kind(&book_id, audio)?;
        }
        if returned {
            self.add_to_previously_deleted(&book_id)?;
        } else if forgotten.is_some() {
            // Brought back on purpose ("Add anyway"): it goes in the Archive like
            // any book, never left in Previously deleted from an earlier return
            // (a book put in the bin keeps its collections; embre, 2 December).
            self.remove_from_collection(crate::collections::PREVIOUSLY_DELETED, &book_id)?;
        }
        Ok(ImportResult::Imported { path, book_id, title, returned })
    }

    /// The title of a book that was in the library and has been deleted
    /// (here, or on another device and synced).
    fn deleted_title(&self, book_id: &BookId) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT title FROM books WHERE id = ?1 AND deleted_at IS NOT NULL AND forgotten_at IS NULL",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// An ebook or audiobook deleted as the "duplicate" of a document with the
    /// same title and author (before documents were told apart) comes back
    /// when imported again: a document never stands in for it.
    fn deleted_for_a_document(&self, book_id: &BookId) -> Result<bool> {
        let Some((format, title, authors)) = self
            .conn
            .query_row(
                "SELECT format, title, authors FROM books WHERE id = ?1 AND deleted_at IS NOT NULL",
                params![book_id],
                |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)),
            )
            .optional()?
        else {
            return Ok(false);
        };
        if crate::manage::duplicate_kind(&format) == "document" {
            return Ok(false);
        }
        let key = |title: &str, authors: Option<String>| {
            let authors: Vec<String> = authors.and_then(|a| serde_json::from_str(&a).ok()).unwrap_or_default();
            (crate::manage::title_key(title), crate::manage::author_key(&authors))
        };
        let wanted = key(&title, authors);
        let docs: Vec<String> = crate::home::DOCUMENT_FORMATS.iter().map(|f| format!("'{f}'")).collect();
        let mut statement = self.conn.prepare(&format!(
            "SELECT title, authors FROM books WHERE deleted_at IS NULL AND lower(format) IN ({})",
            docs.join(", ")
        ))?;
        let rows = statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?;
        for row in rows {
            let (title, authors) = row?;
            if key(&title, authors) == wanted {
                return Ok(true);
            }
        }
        Ok(false)
    }

    /// Attune › Library › Skip books I've deleted.
    fn skips_deleted(&self) -> Result<bool> {
        #[derive(serde::Deserialize, Default)]
        #[serde(default, rename_all = "camelCase")]
        struct App {
            skip_deleted_imports: bool,
        }
        let saved = self.setting(crate::sync::APP_SETTINGS)?;
        Ok(saved.and_then(|s| serde_json::from_str::<App>(&s).ok()).unwrap_or_default().skip_deleted_imports)
    }

    /// The authors whose new books imports leave out, as `author_block_key`s
    /// (Attune › Management › Blocked authors, a synced kept list).
    pub fn blocked_authors(&self) -> Result<Vec<String>> {
        let items: Option<String> = self
            .conn
            .query_row("SELECT items FROM kept_lists WHERE name = 'blocked_authors'", [], |r| r.get(0))
            .optional()?;
        let all: serde_json::Value = items.and_then(|i| serde_json::from_str(&i).ok()).unwrap_or_default();
        let Some(list) = all.get(BLOCKED_AUTHORS_STORE).and_then(|l| l.as_object()) else {
            return Ok(Vec::new());
        };
        Ok(list
            .values()
            .filter_map(|item| item.get("v").and_then(|v| v.as_str()))
            .map(author_block_key)
            .filter(|k| !k.is_empty())
            .collect())
    }

    /// "Add anyway" on a book left out for its author: the next import of
    /// that file lets it in (this device only, and only once).
    pub fn allow_blocked_once(&self, book_id: &str) -> Result<()> {
        self.set_setting(&format!("imports.allow.{book_id}"), "1")
    }

    fn take_allowed_once(&self, book_id: &BookId) -> Result<bool> {
        Ok(self.conn.execute("DELETE FROM device_settings WHERE key = ?1", params![format!("imports.allow.{book_id}")])? > 0)
    }

    fn added_on_phone(&self, book_id: &BookId) -> Result<bool> {
        Ok(self
            .conn
            .query_row("SELECT from_phone FROM books WHERE id = ?1", params![book_id], |r| r.get::<_, bool>(0))
            .optional()?
            .unwrap_or(false))
    }

    /// A phone only reads a book's title and author; the computer reads the
    /// rest from the file once it has it. Details the phone found and this
    /// file lacks are kept.
    fn take_details_from_file(&mut self, book_id: &BookId, title: &str, metadata: &crate::epub::BookMetadata) -> Result<()> {
        let authors = (!metadata.authors.is_empty()).then(|| serde_json::to_string(&metadata.authors)).transpose()?;
        self.conn.execute(
            "UPDATE books SET title = ?2, authors = COALESCE(?3, authors), synopsis = COALESCE(?4, synopsis),
                publisher = COALESCE(?5, publisher), language = COALESCE(?6, language), series = COALESCE(?7, series),
                series_index = COALESCE(?8, series_index), isbn = COALESCE(?9, isbn)
             WHERE id = ?1",
            params![
                book_id,
                title,
                authors,
                metadata.synopsis,
                metadata.publisher,
                metadata.language,
                metadata.series,
                metadata.series_index,
                metadata.isbn,
            ],
        )?;
        let _ = self.keep_file_details(book_id, &metadata.subjects, metadata.published.as_deref());
        let _ = self.split_ranged_series(Some(book_id));
        if let Some(audio) = &metadata.audio {
            self.keep_audio_details(book_id, audio)?;
            self.keep_audio_kind(book_id, audio)?;
        }
        Ok(())
    }

    /// Whether the library has this book now (not deleted or in the bin).
    pub fn has_book(&self, book_id: &str) -> Result<bool> {
        Ok(self.title_of(&book_id.to_string())?.is_some())
    }

    pub(crate) fn title_of(&self, book_id: &BookId) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row(
                "SELECT title FROM books WHERE id = ?1 AND deleted_at IS NULL",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?)
    }

    /// The cover this device has for a book, if it is still there.
    /// Gives a book a cover drawn by the reader (a PDF's first page, which
    /// only the PDF engine can draw), unless it already has one. Returns
    /// whether the picture was kept.
    pub fn fill_cover(&self, book_id: &str, picture: &[u8]) -> Result<bool> {
        let book_id = book_id.to_string();
        if self.title_of(&book_id)?.is_none() || self.cover_of(&book_id)?.is_some() {
            return Ok(false);
        }
        let bytes = jpeg_cover(picture)?;
        let metadata = crate::epub::BookMetadata {
            cover: Some(crate::epub::Cover { bytes, extension: "jpg".into() }),
            ..Default::default()
        };
        let cover = save_cover(&self.paths, &book_id, &metadata)?;
        self.conn.execute(
            "INSERT INTO local_files (book_id, path, cover_path) VALUES (?1, NULL, ?2)
             ON CONFLICT(book_id) DO UPDATE SET cover_path = excluded.cover_path",
            params![book_id, cover],
        )?;
        Ok(true)
    }

    /// Where a book's own cover waits while one found online is used.
    fn originals_dir(&self) -> PathBuf {
        self.paths.covers_dir.join("originals")
    }

    /// The kept original of a book's cover: its file, or a `.none` marker
    /// when the book had no cover.
    pub(crate) fn original_cover(&self, book_id: &str) -> Result<Option<PathBuf>> {
        let prefix = format!("{}.", book_id_hex(book_id));
        let Ok(entries) = fs::read_dir(self.originals_dir()) else { return Ok(None) };
        Ok(entries.flatten().map(|e| e.path()).find(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(&prefix))))
    }

    fn put_cover_path(&self, book_id: &str, cover: Option<&str>) -> Result<()> {
        self.conn.execute(
            "INSERT INTO local_files (book_id, path, cover_path) VALUES (?1, NULL, ?2)
             ON CONFLICT(book_id) DO UPDATE SET cover_path = excluded.cover_path",
            params![book_id, cover],
        )?;
        Ok(())
    }

    /// Uses a cover found online in place of the book's own (or none),
    /// which is kept so resetting the book's details brings it back. It's
    /// kept among the book's covers too, so switching away never loses it.
    pub fn replace_cover(&self, book_id: &str, picture: &[u8]) -> Result<bool> {
        if self.title_of(&book_id.to_string())?.is_none() {
            return Ok(false);
        }
        self.add_book_cover(book_id, "", "Found online", picture, true)?;
        Ok(true)
    }

    /// Shows a picture as the book's cover, keeping the book's own (or none)
    /// aside the first time, so a reset brings it back.
    pub(crate) fn show_cover(&self, book_id: &str, picture: &[u8]) -> Result<bool> {
        let id = book_id.to_string();
        if self.title_of(&id)?.is_none() {
            return Ok(false);
        }
        let bytes = jpeg_cover(picture)?;
        let hex = book_id_hex(book_id).to_string();
        let current = self.cover_of(&id)?;
        if self.original_cover(book_id)?.is_none() {
            let originals = self.originals_dir();
            fs::create_dir_all(&originals)?;
            match current.as_deref().map(Path::new) {
                Some(path) => fs::rename(path, originals.join(path.file_name().unwrap_or_default()))?,
                None => fs::write(originals.join(format!("{hex}.none")), b"")?,
            }
        } else if let Some(path) = &current {
            let _ = fs::remove_file(path);
        }
        // A new name each time, so the picture shown is never an old one.
        let file = self.paths.covers_dir.join(format!("{hex}.{}.jpg", chrono::Utc::now().timestamp_millis()));
        fs::write(&file, bytes)?;
        let file = file.display().to_string();
        self.put_cover_path(book_id, Some(&file))?;
        self.cover_changed(book_id, current.as_deref(), Some(&file))?;
        Ok(true)
    }

    /// Brings back the cover a book came with, if one found online replaced
    /// it. Returns whether anything changed.
    pub fn restore_cover(&self, book_id: &str) -> Result<bool> {
        self.covers_back_to_original(book_id)?;
        self.show_original_cover(book_id)
    }

    /// Puts the kept original back, without touching the book's covers list.
    pub(crate) fn show_original_cover(&self, book_id: &str) -> Result<bool> {
        let Some(original) = self.original_cover(book_id)? else { return Ok(false) };
        let current = self.cover_of(&book_id.to_string())?;
        if let Some(path) = &current {
            let _ = fs::remove_file(path);
        }
        let restored = if original.extension().is_some_and(|e| e == "none") {
            fs::remove_file(&original)?;
            None
        } else {
            let back = self.paths.covers_dir.join(original.file_name().unwrap_or_default());
            fs::rename(&original, &back)?;
            Some(back.display().to_string())
        };
        self.put_cover_path(book_id, restored.as_deref())?;
        self.cover_changed(book_id, current.as_deref(), restored.as_deref())?;
        Ok(true)
    }

    pub(crate) fn cover_of(&self, book_id: &BookId) -> Result<Option<String>> {
        let cover: Option<String> = self
            .conn
            .query_row(
                "SELECT cover_path FROM local_files WHERE book_id = ?1",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        Ok(cover.filter(|c| Path::new(c).exists()))
    }

    /// Whether this device has (or had, before it went missing) its own copy.
    fn had_local_file(&self, book_id: &BookId) -> Result<bool> {
        let path: Option<Option<String>> =
            self.conn.query_row("SELECT path FROM local_files WHERE book_id = ?1", params![book_id], |r| r.get(0)).optional()?;
        Ok(path.flatten().is_some())
    }

    pub(crate) fn has_local_file(&self, book_id: &BookId) -> Result<bool> {
        let path: Option<String> = self
            .conn
            .query_row(
                "SELECT path FROM local_files WHERE book_id = ?1",
                params![book_id],
                |r| r.get(0),
            )
            .optional()?
            .flatten();
        Ok(path.is_some_and(|p| Path::new(&p).exists()))
    }
}

/// Every book file in `sources`: files as given, folders searched through.
/// TBV's own copies in `books_dir` are never picked up again.
pub fn find_book_files(sources: &[PathBuf], books_dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    for source in sources {
        if source.is_dir() {
            collect_books(source, books_dir, &mut files);
        } else {
            files.push(source.clone());
        }
    }
    files
}

fn collect_books(dir: &Path, books_dir: &Path, out: &mut Vec<PathBuf>) {
    if dir.starts_with(books_dir) {
        return;
    }
    // An EPUB kept unpacked is one book, packed up when it's imported.
    if crate::epub::is_epub_folder(dir) {
        out.push(dir.to_path_buf());
        return;
    }
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    let mut entries: Vec<_> = entries.flatten().collect();
    entries.sort_by_key(|e| e.file_name());
    // A folder of audio files (one per chapter or CD) is one audiobook, unless
    // it holds several: then each is its own, and a book in one file is just that file.
    let audio_folder = crate::audio::folder_parts(dir).len() > 1;
    if audio_folder {
        let books = crate::audio::folder_books(dir);
        if books.len() == 1 {
            out.push(dir.to_path_buf());
        } else {
            for (name, parts) in books {
                if parts.len() == 1 {
                    out.push(parts[0].clone());
                } else {
                    out.push(crate::audio::group_path(dir, &name));
                }
            }
        }
    }
    for entry in entries {
        if audio_folder && crate::audio::is_part(&entry.path()) {
            continue;
        }
        let path = entry.path();
        let hidden = entry.file_name().to_string_lossy().starts_with('.');
        // file_type() does not follow symlinks, so link loops cannot trap the walk.
        match entry.file_type() {
            Ok(t) if t.is_dir() && !hidden => collect_books(&path, books_dir, out),
            Ok(t) if t.is_file() && !hidden && extension_of(&path).is_some_and(|ext| SUPPORTED_FORMATS.contains(&ext.as_str())) => {
                out.push(path);
            }
            _ => {}
        }
    }
}

/// What gets imported for a source: the file itself, or for a folder of
/// audio files a bundle of them made first (and removed afterwards).
pub struct Staged {
    pub file: PathBuf,
    pub format: String,
    temp_dir: Option<PathBuf>,
}

impl Staged {
    pub fn clean_up(&self) {
        if let Some(dir) = &self.temp_dir {
            let _ = fs::remove_dir_all(dir);
        }
    }
}

/// Readies a file or folder for import. Bundling a folder copies its audio,
/// so it runs without the library like the rest of the slow work.
pub fn stage_source(paths: &LibraryPaths, source: &Path) -> Result<Staged> {
    let group = crate::audio::parse_group(source);
    if !source.is_dir() && group.is_none() {
        let format = extension_of(source)
            .filter(|ext| SUPPORTED_FORMATS.contains(&ext.as_str()))
            .ok_or_else(|| Error::Unsuitable("TBV can't read this kind of file".into()))?;
        return Ok(Staged { file: source.to_path_buf(), format, temp_dir: None });
    }
    // Named after the folder, so a book without tags is titled by it.
    let temp_dir = paths.books_dir.join(".incoming").join(crate::ids::new_record_id());
    fs::create_dir_all(&temp_dir)?;
    let name = crate::audio::display_name(source);
    if crate::epub::is_epub_folder(source) {
        let stem = name.strip_suffix(".epub").or_else(|| name.strip_suffix(".EPUB")).unwrap_or(&name);
        let file = temp_dir.join(format!("{}.epub", safe_file_stem(stem)));
        if let Err(e) = crate::epub::pack_folder(source, &file) {
            let _ = fs::remove_dir_all(&temp_dir);
            return Err(e);
        }
        return Ok(Staged { file, format: "epub".into(), temp_dir: Some(temp_dir) });
    }
    let file = temp_dir.join(format!("{}.{}", safe_file_stem(&name), crate::audio::BUNDLE));
    let written = match &group {
        Some((dir, _)) => crate::audio::write_parts_bundle(&crate::audio::source_parts(source), dir, &file),
        None => crate::audio::write_bundle(source, &file),
    };
    if let Err(e) = written {
        let _ = fs::remove_dir_all(&temp_dir);
        return Err(e);
    }
    Ok(Staged { file, format: crate::audio::BUNDLE.into(), temp_dir: Some(temp_dir) })
}

/// A hashed file that needs copying in. `prepare` does the slow part
/// without the library.
#[derive(Debug)]
pub struct ImportJob {
    source: PathBuf,
    format: String,
    book_id: BookId,
    /// The title, if the library already knows this book.
    known: Option<String>,
    /// The cover this device already has for it.
    cover: Option<String>,
    /// Blocked authors (as `author_block_key`): a new book by one of them is
    /// left out (embre, 2 December).
    blocked: Vec<String>,
    /// "Add anyway" was pressed for it: nothing leaves it out this time.
    allowed: bool,
}

pub enum ImportPlan {
    Finished(ImportResult),
    Prepare(ImportJob),
}

pub struct PreparedImport {
    job: ImportJob,
    title: String,
    metadata: crate::epub::BookMetadata,
    stored: PathBuf,
    cover: Option<String>,
    /// The blocked author it's by, when it was left out.
    blocked_by: Option<String>,
    /// The book in the Archive it looks like, when it was left out for that.
    in_archive: Option<crate::servers::precheck::InArchive>,
}

impl ImportJob {
    /// Reads the book's details, copies it into TBV's folder and saves its
    /// cover. Needs only the folders, so the library stays free meanwhile.
    pub fn prepare(self, paths: &LibraryPaths) -> Result<PreparedImport> {
        self.prepare_checking(paths, |_, _, _| None)
    }

    /// Whether a look for the same book in the Archive applies: a book new
    /// to the library, with no "Add anyway" pressed for it.
    pub fn is_new(&self) -> bool {
        self.known.is_none() && !self.allowed
    }

    /// As `prepare`, first asking `same_book` (with the book's format, its
    /// details and title) whether the Archive has this book already, in
    /// another copy or format. If it says so, nothing is copied in.
    pub fn prepare_checking(
        self,
        paths: &LibraryPaths,
        same_book: impl FnOnce(&str, &crate::epub::BookMetadata, &str) -> Option<crate::servers::precheck::InArchive>,
    ) -> Result<PreparedImport> {
        let metadata = if self.known.is_some() && self.cover.is_some() {
            crate::epub::BookMetadata::default()
        } else {
            let mut metadata = read_metadata(&self.source, &self.format)?;
            // A song from an album folder takes the folder's picture when it has none inside.
            if metadata.cover.is_none() {
                metadata.cover = crate::audio::sibling_cover(&self.source, &self.format);
            }
            drop_placeholders(&mut metadata, &self.source);
            metadata
        };
        let title = self.known.clone().or_else(|| metadata.title.clone()).unwrap_or_else(|| title_from_file_name(&self.source));
        // By a blocked author: nothing is copied in.
        if self.known.is_none() {
            let blocked_by = metadata.authors.iter().find(|a| self.blocked.contains(&author_block_key(a))).cloned();
            if blocked_by.is_some() {
                let stored = self.source.clone();
                return Ok(PreparedImport { job: self, title, metadata, stored, cover: None, blocked_by, in_archive: None });
            }
        }
        if self.is_new() {
            if let Some(found) = same_book(&self.format, &metadata, &title) {
                let stored = self.source.clone();
                return Ok(PreparedImport { job: self, title, metadata, stored, cover: None, blocked_by: None, in_archive: Some(found) });
            }
        }
        let stored = copy_into_library(paths, &self.source, &title, &self.book_id, &self.format)?;
        let cover = match &self.cover {
            Some(cover) => Some(cover.clone()),
            None => save_cover(paths, &self.book_id, &metadata)?,
        };
        Ok(PreparedImport { job: self, title, metadata, stored, cover, blocked_by: None, in_archive: None })
    }
}

/// The kept list's stored value holding blocked authors (see src/lib/keptStore.ts).
const BLOCKED_AUTHORS_STORE: &str = "tbv.blocked.authors";

/// An author's name for blocking: case, punctuation and word order don't
/// matter, so "Stoker, Bram" and "bram stoker" are one author.
pub fn author_block_key(name: &str) -> String {
    let mut words: Vec<String> = name
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_lowercase)
        .collect();
    words.sort();
    words.join(" ")
}

/// A picture as a cover file: a JPEG no taller than covers are shown.
pub(crate) fn jpeg_cover(picture: &[u8]) -> Result<Vec<u8>> {
    let image = image::load_from_memory(picture).map_err(|e| Error::Unsuitable(format!("That picture couldn't be read: {e}")))?;
    // A JPEG already small enough is kept as it is, so copying a cover never blurs it.
    if image.height() <= 900 && image::guess_format(picture).is_ok_and(|f| f == image::ImageFormat::Jpeg) {
        return Ok(picture.to_vec());
    }
    // Covers are shown small; a page drawn at full size would be wasted space.
    let image = if image.height() > 900 { image.resize(900, 900, image::imageops::FilterType::Triangle) } else { image };
    let mut bytes = Vec::new();
    image
        .to_rgb8()
        .write_to(&mut std::io::Cursor::new(&mut bytes), image::ImageFormat::Jpeg)
        .map_err(|e| Error::Unsuitable(e.to_string()))?;
    Ok(bytes)
}

fn save_cover(paths: &LibraryPaths, book_id: &BookId, metadata: &crate::epub::BookMetadata) -> Result<Option<String>> {
    let Some(cover) = &metadata.cover else {
        return Ok(None);
    };
    let cover_file = paths.covers_dir.join(format!("{}.{}", book_id_hex(book_id), cover.extension));
    fs::write(&cover_file, &cover.bytes)?;
    Ok(Some(cover_file.display().to_string()))
}

/// Copies via a temporary file and a rename, so a crash never leaves a
/// half-written book in the library folder.
fn copy_into_library(paths: &LibraryPaths, source: &Path, title: &str, book_id: &str, format: &str) -> Result<PathBuf> {
    let short = &book_id_hex(book_id)[..8];
    let name = format!("{} [{short}].{format}", safe_file_stem(title));
    let target = paths.books_dir.join(name);
    if target.exists() {
        return Ok(target);
    }
    // Unique per copy, so two imports of one book never share a temp file.
    let partial = target.with_extension(format!("{format}.{}.partial", crate::ids::new_record_id()));
    fs::copy(source, &partial)?;
    if let Err(e) = fs::rename(&partial, &target) {
        let _ = fs::remove_file(&partial);
        if !target.exists() {
            return Err(e.into());
        }
    }
    Ok(target)
}

fn extension_of(path: &Path) -> Option<String> {
    path.extension()
        .map(|e| e.to_string_lossy().to_ascii_lowercase())
}

/// Titles a converter leaves when nobody filled them in: calibre's "temp2"
/// on a downloaded Berserk volume showed as a book nobody had added
/// (embre, 3 December). Numbers after them don't matter.
const PLACEHOLDER_TITLES: &[&str] = &[
    "temp", "tmp", "untitled", "untitled document", "unknown", "unknown title", "no title", "noname", "document", "new document", "output",
];
const PLACEHOLDER_AUTHORS: &[&str] = &["unknown", "unknown author", "<unknown>"];

fn is_placeholder_title(title: &str) -> bool {
    let plain = title.trim().trim_end_matches(|c: char| c.is_ascii_digit() || " _-().".contains(c)).trim().to_lowercase();
    // "1984" is a title; only an empty one is nothing.
    title.trim().is_empty() || PLACEHOLDER_TITLES.contains(&plain.as_str())
}

/// A placeholder title or author in a book's own details gives way to what
/// the file's name says. Names from download sites, like "Berserk_1 (Kentaro
/// Miura) (z-library.sk, 1lib.sk, z-lib.sk)", give the author too.
pub(crate) fn drop_placeholders(metadata: &mut crate::epub::BookMetadata, source: &Path) {
    metadata.authors.retain(|a| !PLACEHOLDER_AUTHORS.contains(&a.trim().to_lowercase().as_str()));
    if !metadata.title.as_deref().is_some_and(is_placeholder_title) {
        return;
    }
    let (title, author) = name_and_author(source);
    metadata.title = Some(title);
    if metadata.authors.is_empty() {
        metadata.authors.extend(author);
    }
}

/// The title from a file's name, and the author when a download site put
/// it in brackets before its own name.
pub(crate) fn name_and_author(path: &Path) -> (String, Option<String>) {
    let stem = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let mut rest = stem.trim();
    let mut author = None;
    if let Some(open) = rest.rfind(" (").filter(|_| rest.ends_with(')')) {
        let inside = &rest[open + 2..rest.len() - 1];
        // Every part a web address with no spaces: "z-library.sk, 1lib.sk".
        let sites = inside.split(',').map(str::trim).all(|p| !p.is_empty() && !p.contains(' ') && p.contains('.'));
        if sites {
            rest = rest[..open].trim_end();
            if let Some(open) = rest.rfind(" (").filter(|_| rest.ends_with(')')) {
                let name = rest[open + 2..rest.len() - 1].trim();
                if !name.is_empty() && name.chars().any(char::is_alphabetic) {
                    author = Some(name.to_string());
                    rest = rest[..open].trim_end();
                }
            }
        }
    }
    (title_from_file_name(Path::new(&format!("{rest}.x"))), author)
}

fn title_from_file_name(path: &Path) -> String {
    path.file_stem()
        .map(|s| {
            s.to_string_lossy()
                .replace(['_', '.'], " ")
                .trim()
                .to_string()
        })
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Untitled".into())
}

/// A file name that is valid on Windows, macOS and Linux.
fn safe_file_stem(title: &str) -> String {
    let cleaned: String = title
        .chars()
        .map(|c| {
            if "<>:\"/\\|?*".contains(c) || c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = cleaned.split_whitespace().collect::<Vec<_>>().join(" ");
    let trimmed: String = collapsed
        .trim_end_matches(['.', ' '])
        .chars()
        .take(80)
        .collect();
    if trimmed.is_empty() {
        "Untitled".into()
    } else {
        trimmed
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub;

    pub fn open_temp_library() -> (tempfile::TempDir, Library) {
        let dir = tempfile::tempdir().unwrap();
        let paths = LibraryPaths::new(&dir.path().join("data"), &dir.path().join("cache"));
        let library = Library::open(paths).unwrap();
        (dir, library)
    }

    #[test]
    fn separate_connections_see_committed_library_snapshots() {
        let (_dir, writer) = open_temp_library();
        writer.set_setting("test.library_revision", "old").unwrap();
        let reading = writer.open_reader().unwrap();
        let foreground = writer.open_reader().unwrap();

        reading.read_snapshot(|view| {
            assert_eq!(view.setting("test.library_revision")?.as_deref(), Some("old"));
            writer.set_setting("test.library_revision", "new")?;
            assert_eq!(view.setting("test.library_revision")?.as_deref(), Some("old"));
            assert_eq!(foreground.read_snapshot(|page| page.setting("test.library_revision"))?.as_deref(), Some("new"));
            Ok(())
        }).unwrap();

        assert_eq!(reading.read_snapshot(|view| view.setting("test.library_revision")).unwrap().as_deref(), Some("new"));
    }

    const SIDECAR_SILENCE: &[u8] = include_bytes!("../tests/fixtures/sidecar-silence.m4b");
    const SIDECAR_EMBEDDED: &[u8] = include_bytes!("../tests/fixtures/sidecar-embedded.m4b");
    const SIDECAR_CUE: &str = r#"REM GENERATED TEST CUE
FILE "Sample Book.m4b" WAVE
  TRACK 01 AUDIO
    TITLE "Opening"
    INDEX 01 00:00:00
  TRACK 02 AUDIO
    TITLE "Next chapter"
    INDEX 00 00:00:74
    INDEX 01 00:01:38
"#;

    fn import_sidecar_book(library: &mut Library, sources: &[PathBuf], original: &[u8]) -> BookId {
        let results = library.import_files(sources);
        let [ImportResult::Imported { book_id, .. }] = results.as_slice() else {
            panic!("expected only the M4B to import, got {results:?}");
        };
        let (path, format) = library.audio_file(book_id).unwrap();
        assert_eq!(format, "m4b");
        assert_eq!(fs::read(path).unwrap(), original);
        book_id.clone()
    }

    #[test]
    fn m4b_import_uses_sibling_cue_and_ignores_it_as_a_book() {
        let (dir, mut library) = open_temp_library();
        let book = dir.path().join("Sample Book.m4b");
        let cue = dir.path().join("Sample Book.CUE");
        fs::write(&book, SIDECAR_SILENCE).unwrap();
        fs::write(&cue, SIDECAR_CUE).unwrap();
        let id = import_sidecar_book(&mut library, &[book], SIDECAR_SILENCE);
        let chapters = library.audiobook(&id).unwrap().chapters;
        assert_eq!(chapters.iter().map(|c| (c.title.as_str(), c.start_ms)).collect::<Vec<_>>(),
                   [("Opening", 0), ("Next chapter", 1506)]);
        assert!(matches!(library.import_files(&[cue]).as_slice(), [ImportResult::Unsupported { .. }]));
    }

    #[test]
    fn m4b_zip_uses_matching_jpeg_and_preserves_embedded_chapters() {
        let (dir, mut library) = open_temp_library();
        let mut cover = Vec::new();
        image::codecs::jpeg::JpegEncoder::new(&mut cover)
            .encode(&[255, 0, 0], 1, 1, image::ExtendedColorType::Rgb8).unwrap();
        let archive = dir.path().join("delivery.zip");
        let mut zip = zip::ZipWriter::new(fs::File::create(&archive).unwrap());
        for (name, bytes) in [
            ("nested/Sample Book.m4b", SIDECAR_EMBEDDED),
            ("nested/Sample Book.cue", SIDECAR_CUE.as_bytes()),
            ("nested/Sample Book.JPG", cover.as_slice()),
            ("nested/cover.jpg", b"not a cover".as_slice()),
        ] {
            zip.start_file(name, zip::write::SimpleFileOptions::default()).unwrap();
            std::io::Write::write_all(&mut zip, bytes).unwrap();
        }
        zip.finish().unwrap();

        let opened = crate::archives::open_archives(vec![archive], &dir.path().join("opened"));
        assert!(opened.any && opened.problems.is_empty());
        let source = opened.sources[0].join("nested/Sample Book.m4b");
        let original = dir.path().join("embedded-only.m4b");
        fs::copy(source, &original).unwrap();
        let embedded = crate::audio::read(&original, "m4b").unwrap().0.cover.unwrap().bytes;
        assert_ne!(embedded, cover);
        let id = import_sidecar_book(&mut library, &opened.sources, SIDECAR_EMBEDDED);
        let chapters = library.audiobook(&id).unwrap().chapters;
        assert_eq!(chapters.iter().map(|c| (c.title.as_str(), c.start_ms)).collect::<Vec<_>>(),
                   [("Embedded Introduction", 0), ("Embedded Conclusion", 1500)]);
        assert_eq!(fs::read(library.cover_of(&id).unwrap().unwrap()).unwrap(), cover);
    }

    #[test]
    fn m4b_import_ignores_invalid_or_mismatched_cue() {
        for invalid in [
            SIDECAR_CUE.replace("Sample Book.m4b", "Unrelated.m4b"),
            SIDECAR_CUE.replace("00:01:38", "00:01:75"),
            SIDECAR_CUE.replace("00:01:38", "00:00:00"),
            SIDECAR_CUE.replace("00:01:38", "00:10:00"),
            SIDECAR_CUE.replace("INDEX 01 00:01:38", "REM missing index"),
        ] {
            let (dir, mut library) = open_temp_library();
            let book = dir.path().join("Sample Book.m4b");
            fs::write(&book, SIDECAR_SILENCE).unwrap();
            fs::write(dir.path().join("Sample Book.cue"), invalid).unwrap();
            let id = import_sidecar_book(&mut library, &[book], SIDECAR_SILENCE);
            let chapters = library.audiobook(&id).unwrap().chapters;
            assert_eq!(chapters, [crate::audio::Chapter { title: "Sample Book".into(), start_ms: 0 }]);
        }
    }

    #[test]
    fn placeholder_titles_give_way_to_the_file_name() {
        assert!(is_placeholder_title("temp2"));
        assert!(is_placeholder_title(" Untitled-3 "));
        assert!(is_placeholder_title(""));
        assert!(!is_placeholder_title("Temptress"));
        assert!(!is_placeholder_title("1984"));
        assert!(!is_placeholder_title("The Unknown Soldier"));
        let mut m = crate::epub::BookMetadata { title: Some("temp2".into()), authors: vec!["Unknown".into()], ..Default::default() };
        drop_placeholders(&mut m, Path::new("/d/Berserk_1 (Kentaro Miura) (z-library.sk, 1lib.sk, z-lib.sk).mobi"));
        assert_eq!(m.title.as_deref(), Some("Berserk 1"));
        assert_eq!(m.authors, ["Kentaro Miura"]);
        // A real title stays; brackets that aren't a site's name stay in the title.
        let mut m = crate::epub::BookMetadata { title: Some("Dracula".into()), authors: vec!["Unknown".into()], ..Default::default() };
        drop_placeholders(&mut m, Path::new("/d/whatever.epub"));
        assert_eq!(m.title.as_deref(), Some("Dracula"));
        assert!(m.authors.is_empty());
        let mut m = crate::epub::BookMetadata { title: Some("tmp".into()), ..Default::default() };
        drop_placeholders(&mut m, Path::new("/d/Dune (Book 1).epub"));
        assert_eq!(m.title.as_deref(), Some("Dune (Book 1)"));
        assert!(m.authors.is_empty());
    }

    #[test]
    fn placeholder_titles_already_downloaded_take_the_download_name_once() {
        let (dir, mut library) = open_temp_library();
        let file = dir.path().join("b.epub");
        write_test_epub(&file, "temp2", "Unknown", false);
        let ImportResult::Imported { book_id, .. } = library.import_files(&[file]).remove(0) else { panic!() };
        // Imported before the fix: the placeholder went in as it was.
        library.conn.execute("UPDATE books SET title = 'temp2', authors = '[\"Unknown\"]' WHERE id = ?1", params![book_id]).unwrap();
        let record = serde_json::json!({ "bookId": book_id, "name": "Berserk_1 (Kentaro Miura) (z-library.sk, 1lib.sk, z-lib.sk).mobi" });
        library.conn.execute("INSERT INTO downloads (id, at, record) VALUES ('d1', 1, ?1)", params![record.to_string()]).unwrap();
        library.conn.execute("DELETE FROM device_settings WHERE key = 'once.placeholderTitles'", []).unwrap();
        library.name_placeholder_downloads_once().unwrap();
        let shown = |field: &str| -> String {
            library.conn.query_row(&format!("SELECT {} FROM books b WHERE id = ?1", crate::details::shown_sql(field)), params![book_id], |r| r.get(0)).unwrap()
        };
        assert_eq!(shown("title"), "Berserk 1");
        assert_eq!(shown("authors"), "[\"Kentaro Miura\"]");

        // A title found online already, or an author put right by hand, stays.
        library.reset_details(&book_id, true).unwrap();
        library.conn.execute("INSERT INTO metadata_fetched (book_id, field, value, source, updated_at) VALUES (?1, 'title', 'Berserk, Vol. 1', 'x', 'now')", params![book_id]).unwrap();
        library.edit_details(std::slice::from_ref(&book_id), &[crate::details::DetailChange { field: "authors".into(), value: Some("[\"Miura\"]".into()) }]).unwrap();
        library.conn.execute("DELETE FROM device_settings WHERE key = 'once.placeholderTitles'", []).unwrap();
        library.name_placeholder_downloads_once().unwrap();
        assert_eq!(shown("title"), "Berserk, Vol. 1");
        assert_eq!(shown("authors"), "[\"Miura\"]");
    }

    #[test]
    fn books_by_a_blocked_author_are_left_out_until_added_anyway() {
        let (dir, mut library) = open_temp_library();
        library
            .set_kept_list(
                "blocked_authors",
                &serde_json::json!({ "tbv.blocked.authors": { "bram stoker": { "at": 1, "v": "Stoker, Bram" } } }).to_string(),
            )
            .unwrap();
        assert_eq!(author_block_key("Bram  STOKER."), author_block_key("Stoker, Bram"));
        let blocked = dir.path().join("dracula.epub");
        write_test_epub(&blocked, "Dracula", "Bram Stoker", false);
        let other = dir.path().join("carmilla.epub");
        write_test_epub(&other, "Carmilla", "Sheridan Le Fanu", false);
        let results = library.import_files(&[blocked.clone(), other]);
        let ImportResult::SkippedBlocked { book_id, author, .. } = &results[0] else { panic!("{:?}", results[0]) };
        assert_eq!(author, "Bram Stoker");
        assert!(library.title_of(book_id).unwrap().is_none(), "nothing added");
        assert!(matches!(results[1], ImportResult::Imported { .. }), "{:?}", results[1]);
        // Nothing copied into the library's folder for it.
        assert!(!fs::read_dir(&library.paths().books_dir).unwrap().any(|e| e.unwrap().file_name().to_string_lossy().starts_with("Dracula")));

        library.allow_blocked_once(book_id).unwrap();
        let again = library.import_files(std::slice::from_ref(&blocked)).remove(0);
        assert!(matches!(again, ImportResult::Imported { .. }), "{again:?}");
        // Once only: the author stays blocked.
        let next = dir.path().join("guest.epub");
        write_test_epub(&next, "Dracula's Guest", "Bram Stoker", false);
        assert!(matches!(library.import_files(&[next]).remove(0), ImportResult::SkippedBlocked { .. }));
    }

    #[test]
    fn another_copy_of_a_book_here_waits_for_add_anyway() {
        let (dir, mut library) = open_temp_library();
        let first = dir.path().join("dracula.epub");
        write_test_epub(&first, "Dracula", "Bram Stoker", false);
        assert!(matches!(library.import_files(&[first]).remove(0), ImportResult::Imported { .. }));
        // Another file of the same book (different bytes).
        let second = dir.path().join("dracula-other.epub");
        write_test_epub(&second, "Dracula", "Stoker, Bram", true);
        let check = |library: &Library| {
            let index = library.archive_index().unwrap();
            let book_id = crate::ids::book_id_for_file(&second).unwrap();
            let ImportPlan::Prepare(job) = library.import_plan(&second, "epub", book_id).unwrap() else { panic!("planned") };
            job.prepare_checking(library.paths(), |format, details, _| index.from_details(format, details)).unwrap()
        };
        let prepared = check(&library);
        let result = library.finish_import(prepared).unwrap();
        let ImportResult::SkippedInArchive { book_id, archive_title, how, .. } = &result else { panic!("{result:?}") };
        assert_eq!((archive_title.as_str(), how.as_str()), ("Dracula", "Same title and author"));
        assert!(!library.has_book(book_id).unwrap(), "nothing added");
        let copies = fs::read_dir(&library.paths().books_dir).unwrap().filter(|e| e.as_ref().unwrap().file_name().to_string_lossy().starts_with("Dracula")).count();
        assert_eq!(copies, 1, "nothing copied in for it");
        // "Add anyway" lets it in, once.
        library.allow_blocked_once(book_id).unwrap();
        assert!(matches!(library.finish_import(check(&library)).unwrap(), ImportResult::Imported { .. }));
    }

    #[test]
    fn downloaded_books_are_still_found_after_the_app_folder_moves() {
        let dir = tempfile::tempdir().unwrap();
        let (old, new) = (dir.path().join("Application-A"), dir.path().join("Application-B"));
        {
            let mut library = Library::open(LibraryPaths::new(&old.join("data"), &old.join("cache"))).unwrap();
            let source = dir.path().join("Carmilla.epub");
            write_test_epub(&source, "Carmilla", "J. Sheridan Le Fanu", true);
            library.import_files(&[source]);
            assert_eq!(library.home().unwrap().recently_added[0].availability, crate::model::Availability::Local);
        }
        // What an iPhone app update does: the same files, under a new folder.
        fs::rename(&old, &new).unwrap();
        let library = Library::open(LibraryPaths::new(&new.join("data"), &new.join("cache"))).unwrap();
        let book = library.home().unwrap().recently_added[0].clone();
        assert_eq!(book.availability, crate::model::Availability::Local);
        assert!(book.cover_path.is_some_and(|c| c.starts_with(new.to_str().unwrap())));
    }

    #[test]
    fn one_book_imported_twice_at_once_is_added_once() {
        let (dir, mut library) = open_temp_library();
        let source = dir.path().join("Carmilla.epub");
        write_test_epub(&source, "Carmilla", "J. Sheridan Le Fanu", true);
        let id = book_id_for_file(&source).unwrap();
        let job = |library: &Library| match library.import_plan(&source, "epub", id.clone()).unwrap() {
            ImportPlan::Prepare(job) => job,
            ImportPlan::Finished(_) => panic!("nothing to do"),
        };
        // Both are planned before either finishes, as with two import threads.
        let (first, second) = (job(&library), job(&library));
        let paths = library.paths().clone();
        let (first, second) = (first.prepare(&paths).unwrap(), second.prepare(&paths).unwrap());
        assert!(matches!(library.finish_import(first).unwrap(), ImportResult::Imported { .. }));
        assert!(matches!(library.finish_import(second).unwrap(), ImportResult::AlreadyInLibrary { .. }));
        assert_eq!(library.title_of(&id).unwrap().as_deref(), Some("Carmilla"));
        assert!(library.has_local_file(&id).unwrap());
        assert!(matches!(library.import_plan(&source, "epub", id).unwrap(), ImportPlan::Finished(_)));
        let leftovers = fs::read_dir(&paths.books_dir).unwrap().flatten().filter(|e| e.path().to_string_lossy().ends_with(".partial")).count();
        assert_eq!(leftovers, 0);
    }

    #[test]
    fn shelves_that_repeat_smart_collections_are_retired() {
        let dir = tempfile::tempdir().unwrap();
        let paths = || LibraryPaths::new(&dir.path().join("data"), &dir.path().join("cache"));
        let library = Library::open(paths()).unwrap();
        library
            .conn
            .execute_batch(
                "INSERT INTO collections (id, name, created_at, updated_at, kind, pinned, position) VALUES
                    ('shelf:favorites', 'Favourites', '2026-01-01', '2026-01-01', 'shelf', 1, 1),
                    ('shelf:completed', 'Completed', '2026-01-01', '2026-01-01', 'shelf', 1, 4);
                 UPDATE collections SET name = 'To be read' WHERE id = 'shelf:want_to_read';",
            )
            .unwrap();
        drop(library);

        let library = Library::open(paths()).unwrap();
        let shelves: Vec<(String, String)> = library
            .conn
            .prepare("SELECT id, name FROM collections WHERE kind = 'shelf' AND id != 'shelf:send_to_device'")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(shelves, [("shelf:want_to_read".to_string(), "Queue Shelf".to_string())]);
    }

    #[test]
    fn an_unpacked_epub_folder_imports_as_one_book() {
        let (dir, mut library) = open_temp_library();
        let packed = dir.path().join("packed.epub");
        write_test_epub(&packed, "Carmilla", "Sheridan Le Fanu", true);
        let shelf = dir.path().join("shelf");
        let folder = shelf.join("Carmilla.epub");
        zip::ZipArchive::new(fs::File::open(&packed).unwrap()).unwrap().extract(&folder).unwrap();

        let results = library.import_files(std::slice::from_ref(&shelf));
        assert_eq!(results.len(), 1, "one book, not each file inside: {results:?}");
        let ImportResult::Imported { title, .. } = &results[0] else {
            panic!("unexpected {results:?}");
        };
        assert_eq!(title, "Carmilla");
        assert!(folder.join("META-INF/container.xml").exists(), "the folder is left as it was");
    }

    #[test]
    fn import_copies_file_and_leaves_original_untouched() {
        let (dir, mut library) = open_temp_library();
        let source = dir.path().join("dracula.epub");
        write_test_epub(&source, "Dracula", "Bram Stoker", true);
        let before = fs::read(&source).unwrap();

        let results = library.import_files(std::slice::from_ref(&source));
        let ImportResult::Imported { book_id, title, .. } = &results[0] else {
            panic!("unexpected {results:?}");
        };
        assert_eq!(title, "Dracula");
        assert!(book_id.starts_with("sha256:"));
        assert_eq!(fs::read(&source).unwrap(), before, "source must not change");

        let stored: String = library
            .conn
            .query_row(
                "SELECT path FROM local_files WHERE book_id = ?1",
                params![book_id],
                |r| r.get(0),
            )
            .unwrap();
        assert!(stored.starts_with(&library.paths.books_dir.display().to_string()));
        assert_eq!(fs::read(&stored).unwrap(), before);
    }

    #[test]
    fn importing_the_same_bytes_twice_is_one_book() {
        let (dir, mut library) = open_temp_library();
        let a = dir.path().join("a.epub");
        write_test_epub(&a, "Carmilla", "J. Sheridan Le Fanu", false);
        let b = dir.path().join("renamed copy.epub");
        fs::copy(&a, &b).unwrap();

        let results = library.import_files(&[a, b]);
        assert!(matches!(results[0], ImportResult::Imported { .. }));
        assert!(matches!(results[1], ImportResult::AlreadyInLibrary { .. }));
        let count: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM books", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn a_drawn_cover_fills_in_once() {
        let (dir, mut library) = open_temp_library();
        let pdf = dir.path().join("Plain.pdf");
        fs::write(&pdf, "%PDF-1.4 fake").unwrap();
        let ImportResult::Imported { book_id, .. } = library.import_files(&[pdf]).remove(0) else {
            panic!()
        };
        let mut png = Vec::new();
        image::RgbImage::from_pixel(60, 1200, image::Rgb([200, 30, 30]))
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        assert!(library.fill_cover(&book_id, &png).unwrap());
        let cover = library.cover_of(&book_id).unwrap().unwrap();
        assert!(cover.ends_with(".jpg"));
        assert_eq!(image::open(&cover).unwrap().height(), 900);
        // A cover that's already there stays.
        assert!(!library.fill_cover(&book_id, &png).unwrap());
        assert!(library.fill_cover("nope", &png).is_ok_and(|kept| !kept));
        assert!(library.fill_cover(&book_id, b"junk").is_ok());
    }

    #[test]
    fn every_kind_of_book_imports_with_its_details() {
        let (dir, mut library) = open_temp_library();
        let mobi = dir.path().join("x.azw3");
        fs::write(&mobi, crate::formats::mobi_sample("Bleak House", "Charles Dickens")).unwrap();
        let doc = dir.path().join("y.doc");
        fs::copy(Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/fixtures/lamps.doc"), &doc).unwrap();
        let txt = dir.path().join("Night_Thoughts.txt");
        fs::write(&txt, "Chapter 1\n\nIt was night.").unwrap();
        let results = library.import_files(&[mobi, doc, txt]);
        let titles: Vec<_> = results
            .iter()
            .map(|r| match r {
                ImportResult::Imported { title, .. } => title.clone(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(titles, ["Bleak House", "Lamps at Dusk", "Night Thoughts"]);
        let ImportResult::Imported { book_id, .. } = &results[0] else { panic!() };
        assert!(library.cover_of(book_id).unwrap().is_some());
        let ImportResult::Imported { book_id, .. } = &results[1] else { panic!() };
        assert!(library.book_text(book_id).unwrap().contains("harbour wall"));
    }

    #[test]
    fn unsupported_and_broken_files_are_reported_not_fatal() {
        let (dir, mut library) = open_temp_library();
        let rtf = dir.path().join("notes.rtf");
        fs::write(&rtf, "hi").unwrap();
        let broken = dir.path().join("broken.epub");
        fs::write(&broken, "not a zip").unwrap();
        let pdf = dir.path().join("The_Night_Watch.pdf");
        fs::write(&pdf, "%PDF-1.4 fake").unwrap();

        let results = library.import_files(&[rtf, broken, pdf]);
        assert!(matches!(results[0], ImportResult::Unsupported { .. }));
        assert!(matches!(results[1], ImportResult::Failed { .. }));
        let ImportResult::Imported { title, .. } = &results[2] else {
            panic!("{results:?}")
        };
        assert_eq!(title, "The Night Watch");
    }

    #[test]
    fn a_library_from_before_sync_is_ready_to_send() {
        let dir = tempfile::tempdir().unwrap();
        let paths = LibraryPaths::new(&dir.path().join("data"), &dir.path().join("cache"));
        fs::create_dir_all(dir.path().join("data")).unwrap();
        {
            let conn = Connection::open(&paths.database).unwrap();
            for (i, sql) in MIGRATIONS.iter().take(5).enumerate() {
                conn.execute_batch(sql).unwrap();
                conn.pragma_update(None, "user_version", i + 1).unwrap();
            }
            conn.execute_batch(
                "INSERT INTO books (id, title, format, file_size, added_at, favorite, last_opened_at, status)
                 VALUES ('sha256:aa', 'Old', 'epub', 1, '2020-01-01T00:00:00.000Z', 1, '2021-01-01T00:00:00.000Z', 'in_progress');
                 INSERT INTO local_files (book_id, path) VALUES ('sha256:aa', '/books/old.epub');",
            )
            .unwrap();
        }
        let library = Library::open(paths).unwrap();
        let stamps: Vec<(String, String)> = library
            .conn
            // (Built-in shelves renamed since are sent too.)
            .prepare("SELECT kind, changed_at FROM sync_clock WHERE pushed = 0 AND kind != 'collection' ORDER BY kind")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .collect::<rusqlite::Result<_>>()
            .unwrap();
        assert_eq!(
            stamps,
            [
                ("book".into(), "2020-01-01T00:00:00.000Z".into()),
                ("book_progress".into(), "2021-01-01T00:00:00.000Z".into()),
                ("book_shelves".into(), "2020-01-01T00:00:00.000Z".into()),
            ]
        );
        // The file path survived the table's rebuild, and may now be empty.
        let path: Option<String> = library.conn.query_row("SELECT path FROM local_files", [], |r| r.get(0)).unwrap();
        assert_eq!(path.as_deref(), Some("/books/old.epub"));
        library.conn.execute("UPDATE local_files SET path = NULL", []).unwrap();
    }

    #[test]
    fn books_marked_unread_before_v71_stop_being_last_read_without_syncing_it() {
        let dir = tempfile::tempdir().unwrap();
        let paths = LibraryPaths::new(&dir.path().join("data"), &dir.path().join("cache"));
        {
            let library = Library::open(paths.clone()).unwrap();
            library
                .conn
                .execute_batch(
                    "INSERT INTO books (id, title, format, file_size, added_at, last_opened_at, status, resume_locator)
                     VALUES ('sha256:aa', 'Marked unread', 'epub', 1, '2020-01-01T00:00:00.000Z', '2026-12-01T00:00:00.000Z', 'unread', NULL),
                            ('sha256:bb', 'Pressed play', 'm4b', 1, '2020-01-01T00:00:00.000Z', '2026-12-02T00:00:00.000Z', 'unread', '{}'),
                            ('sha256:cc', 'Reading', 'epub', 1, '2020-01-01T00:00:00.000Z', '2026-12-03T00:00:00.000Z', 'in_progress', NULL);
                     DELETE FROM sync_clock;
                     DROP TRIGGER unread_marked; DROP TABLE unread_marks; ALTER TABLE status_mark_source DROP COLUMN at;
                     DROP TRIGGER status_changed_upd; DROP TRIGGER sync_book_status_upd; DROP TRIGGER sync_reading_history_upd;
                     DROP TRIGGER sync_omnibus_part_upd; ALTER TABLE books DROP COLUMN status_changed_at;
                     ALTER TABLE reading_history DROP COLUMN series; ALTER TABLE reading_history DROP COLUMN series_index;
                     ALTER TABLE reading_history DROP COLUMN hidden; ALTER TABLE omnibus_parts DROP COLUMN dropped_at;
                     PRAGMA user_version = 70;",
                )
                .unwrap();
        }
        let library = Library::open(paths).unwrap();
        let opened = |id: &str| -> Option<String> { library.conn.query_row("SELECT last_opened_at FROM books WHERE id = ?1", [id], |r| r.get(0)).unwrap() };
        assert_eq!(opened("sha256:aa"), None);
        let mark: Option<String> = library.conn.query_row("SELECT at FROM unread_marks WHERE book_id = 'sha256:aa'", [], |r| r.get(0)).optional().unwrap();
        assert_eq!(mark.as_deref(), Some("2026-12-01T00:00:00.000Z"), "its opened time stays as the Unplayed mark");
        assert!(opened("sha256:bb").is_some(), "an audiobook with a place was listened to");
        assert!(opened("sha256:cc").is_some());
        let stamped: u32 = library.conn.query_row("SELECT COUNT(*) FROM sync_clock", [], |r| r.get(0)).unwrap();
        assert_eq!(stamped, 0, "each device tidies its own; nothing is sent");
        // The sync trigger is back for what comes next.
        library.conn.execute("UPDATE books SET last_opened_at = '2026-12-04T00:00:00.000Z' WHERE id = 'sha256:aa'", []).unwrap();
        let stamped: u32 = library.conn.query_row("SELECT COUNT(*) FROM sync_clock WHERE kind = 'book_progress'", [], |r| r.get(0)).unwrap();
        assert_eq!(stamped, 1);
    }

    #[test]
    fn a_book_file_is_looked_for_once_a_minute_unless_tbv_changes_it() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("here.epub");
        fs::write(&file, b"x").unwrap();
        let path = file.to_string_lossy().into_owned();
        assert!(file_is_here(&path));
        fs::remove_file(&file).unwrap();
        // Still the answer from a moment ago.
        assert!(file_is_here(&path));
        forget_file_checks();
        assert!(!file_is_here(&path));
    }

    #[test]
    fn reopening_keeps_data_and_does_not_rerun_migrations() {
        let dir = tempfile::tempdir().unwrap();
        let paths = LibraryPaths::new(&dir.path().join("data"), &dir.path().join("cache"));
        let source = dir.path().join("b.epub");
        write_test_epub(&source, "Dracula", "Bram Stoker", false);
        Library::open(paths.clone())
            .unwrap()
            .import_files(&[source]);
        let library = Library::open(paths).unwrap();
        let count: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM books", [], |r| r.get(0))
            .unwrap();
        assert_eq!(count, 1);
    }

    #[test]
    fn folders_are_searched_for_books_and_other_files_skipped() {
        let (dir, mut library) = open_temp_library();
        let folder = dir.path().join("Downloads");
        fs::create_dir_all(folder.join("Series/Book 2")).unwrap();
        fs::create_dir_all(folder.join(".hidden")).unwrap();
        write_test_epub(&folder.join("One.epub"), "One", "A", false);
        write_test_epub(&folder.join("Series/Book 2/Two.EPUB"), "Two", "A", false);
        write_test_epub(&folder.join(".hidden/Secret.epub"), "Secret", "A", false);
        fs::write(folder.join("cover.jpg"), b"not a book").unwrap();

        let results = library.import_files(&[folder]);
        let titles: Vec<_> = results
            .iter()
            .map(|r| match r {
                ImportResult::Imported { title, .. } => title.as_str(),
                other => panic!("{other:?}"),
            })
            .collect();
        assert_eq!(titles, ["One", "Two"]);

        // Importing TBV's own library folder adds nothing.
        let books_dir = library.paths().books_dir.clone();
        assert!(library.import_files(&[books_dir]).is_empty());
    }

    #[test]
    fn file_names_are_safe_everywhere() {
        assert_eq!(
            safe_file_stem("What? A: Story/Part 1."),
            "What A Story Part 1"
        );
        assert_eq!(safe_file_stem("   "), "Untitled");
    }
}
