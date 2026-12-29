//! Sync: how changes travel between devices.
//!
//! Every change to something that travels (a book's details, reading
//! progress, collections, notes) is stamped in `sync_clock` by triggers this
//! module installs, so nothing else in the core has to remember to record
//! changes. A sync run pulls what other devices changed since last time,
//! merges it record by record (the newest change wins unless the user chose
//! another rule), then pushes this device's changes. The cloud only ever
//! holds whole records with the time they changed, so any service that can
//! store them can carry a library.

pub mod contents;
pub mod files;
pub mod holdings;
pub mod inventory;
mod listed;
mod state;
pub mod verify;
pub mod moving;
pub mod places;
pub mod supabase;
pub mod tidy;
pub mod webdav;
pub mod cloud;
pub mod dropbox;
pub mod gdrive;
pub mod onedrive;

use std::thread;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;
use std::sync::Mutex;

use chrono::{DateTime, Duration, SecondsFormat, Utc};
use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::error::{Error, Result};
use crate::ids::book_id_hex;
use crate::library::Library;
use crate::model::{ImportResult, IsoUtc, SyncState, SyncStatus};
use crate::time::now_utc;

/// The groups of things the user can choose to sync (Attune › Sync options).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Category {
    /// Which books are in the library. Always synced, since everything else hangs off it.
    Library,
    Progress,
    Collections,
    Metadata,
    Notes,
    /// Discover's history, only when chosen (off unless turned on).
    History,
}

impl Category {
    const ALL: [Category; 6] =
        [Category::Library, Category::Progress, Category::Collections, Category::Metadata, Category::Notes, Category::History];

    /// As the sync cursor names it.
    fn key(self) -> &'static str {
        match self {
            Category::Library => "library",
            Category::Progress => "progress",
            Category::Collections => "collections",
            Category::Metadata => "metadata",
            Category::Notes => "notes",
            Category::History => "history",
        }
    }

    /// As Attune › Sync names its switch.
    fn words(self) -> &'static str {
        match self {
            Category::Library => "your library",
            Category::Progress | Category::Collections | Category::Notes => "Sync reading",
            Category::Metadata => "Sync library details",
            Category::History => "Sync Nexus history",
        }
    }
}

/// One kind of record: some columns of one table.
pub(crate) struct Kind {
    pub name: &'static str,
    table: &'static str,
    keys: &'static [&'static str],
    cols: &'static [&'static str],
    category: Category,
    /// Whole rows another device can create. The rest only change rows that
    /// already exist here.
    creates: bool,
}

/// In the order they're pushed and merged, so what a record belongs to
/// usually arrives first.
///
/// Changing a kind's columns changes what is sent; old devices ignore
/// columns they don't know and kinds they've never heard of.
pub(crate) const KINDS: &[Kind] = &[
    Kind {
        name: "book",
        table: "books",
        keys: &["id"],
        cols: &[
            "title", "authors", "format", "file_size", "synopsis", "publisher", "language", "series", "series_index",
            "added_at", "deleted_at", "isbn", "forgotten_at", "binned_at",
        ],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "audiobook",
        table: "audiobooks",
        keys: &["book_id"],
        cols: &["narrators", "duration_ms", "chapters", "parts", "ebook_id", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "book_progress",
        table: "books",
        keys: &["id"],
        cols: &["status", "total_progression", "resume_locator", "last_opened_at", "finished_at"],
        category: Category::Progress,
        creates: false,
    },
    // A book's reading status on its own (embre's spec, 28 December): only a
    // status change made on purpose stamps it (`status_changed_at`, set by a
    // trigger whenever the status changes here). `book_progress` still carries
    // the status for devices on 0.251.73 or older, which set this record
    // aside until they update; `merge` keeps those from undoing a Drop.
    Kind {
        name: "book_status",
        table: "books",
        keys: &["id"],
        cols: &["status", "finished_at", "status_changed_at"],
        category: Category::Progress,
        creates: false,
    },
    Kind {
        name: "book_phone",
        table: "books",
        keys: &["id"],
        cols: &["phone_wanted", "phone_has", "from_phone"],
        category: Category::Library,
        creates: false,
    },
    Kind {
        name: "book_audio_type",
        table: "books",
        keys: &["id"],
        cols: &["audio_type"],
        category: Category::Library,
        creates: false,
    },
    Kind {
        name: "archive_series_pin",
        table: "archive_series_pins",
        keys: &["name"],
        cols: &["label", "pinned_at"],
        category: Category::Library,
        creates: true,
    },
    // A device on an older version sets these aside until it updates (`merge`).
    Kind {
        name: "resonance_series_pin",
        table: "resonance_series_pins",
        keys: &["name"],
        cols: &["label", "pinned_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "series_favourite",
        table: "series_favourites",
        keys: &["name"],
        cols: &["label", "favourite_at"],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "top_favourite",
        table: "top_favourites",
        keys: &["key"],
        cols: &["label", "top_at"],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "book_pin",
        table: "books",
        keys: &["id"],
        cols: &["pinned_at"],
        category: Category::Collections,
        creates: false,
    },
    Kind {
        name: "book_hidden",
        table: "books",
        keys: &["id"],
        cols: &["hidden_at"],
        category: Category::Library,
        creates: false,
    },
    Kind {
        name: "hidden_lock",
        table: "hidden_lock",
        keys: &["id"],
        cols: &["salt", "hash", "rounds", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "book_same",
        table: "books",
        keys: &["id"],
        cols: &["same_as"],
        category: Category::Library,
        creates: false,
    },
    Kind {
        name: "book_shelves",
        table: "books",
        keys: &["id"],
        cols: &["favorite", "want_to_read", "rating", "stars"],
        category: Category::Collections,
        creates: false,
    },
    Kind {
        name: "override",
        table: "metadata_overrides",
        keys: &["book_id", "field"],
        cols: &["value", "updated_at"],
        category: Category::Metadata,
        creates: true,
    },
    Kind {
        name: "fetched",
        table: "metadata_fetched",
        keys: &["book_id", "field"],
        cols: &["value", "source", "updated_at"],
        category: Category::Metadata,
        creates: true,
    },
    Kind {
        name: "read_along",
        table: "read_along",
        keys: &["ebook_id", "audiobook_id"],
        cols: &["timing", "updated_at"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "read_along_piece",
        table: "read_along_pieces",
        keys: &["ebook_id", "audiobook_id", "piece"],
        cols: &["anchors", "updated_at"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "read_along_queue",
        table: "read_along_queue",
        keys: &["ebook_id", "audiobook_id"],
        cols: &["position", "queued", "updated_at"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "read_along_holder",
        table: "read_along_holders",
        keys: &["device_id", "ebook_id", "audiobook_id"],
        cols: &["held", "updated_at"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "device",
        table: "devices",
        keys: &["device_id"],
        cols: &["name", "kind", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "book_holder",
        table: "book_holders",
        keys: &["device_id", "book_id"],
        cols: &["held", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "series",
        table: "series_lists",
        keys: &["id"],
        cols: &["name", "books", "hidden", "denied", "checked_at", "updated_at", "read", "removed", "owned"],
        category: Category::Metadata,
        creates: true,
    },
    Kind {
        name: "collection",
        table: "collections",
        keys: &["id"],
        cols: &[
            "name", "created_at", "deleted_at", "description", "kind", "badge", "picture", "pinned", "position", "updated_at", "rules",
        ],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "collection_book",
        table: "collection_books",
        keys: &["collection_id", "book_id"],
        cols: &["added_at", "position", "removed_at", "updated_at"],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "book_tag",
        table: "book_tags",
        keys: &["book_id", "tag"],
        cols: &["added_at", "removed_at", "updated_at"],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "annotation",
        table: "annotations",
        keys: &["id"],
        cols: &["book_id", "kind", "excerpt", "note", "locator", "color", "created_at", "updated_at", "deleted_at"],
        category: Category::Notes,
        creates: true,
    },
    Kind {
        name: "profile",
        table: "profile",
        keys: &["id"],
        cols: &["avatar", "name", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "reading_goal",
        table: "reading_goal",
        keys: &["id"],
        cols: &["books", "period", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "kept_list",
        table: "kept_lists",
        keys: &["name"],
        cols: &["items", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "friend_code",
        table: "friend_code",
        keys: &["id"],
        cols: &["code", "made_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "friend",
        table: "friends",
        keys: &["code"],
        cols: &["name", "added_at", "removed_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "personal_note",
        table: "personal_notes",
        keys: &["id"],
        cols: &["title", "body", "created_at", "updated_at", "deleted_at"],
        category: Category::Notes,
        creates: true,
    },
    Kind {
        name: "annotation_mark",
        table: "annotations",
        keys: &["id"],
        cols: &["pinned_at", "tags"],
        category: Category::Notes,
        creates: false,
    },
    Kind {
        name: "personal_note_mark",
        table: "personal_notes",
        keys: &["id"],
        cols: &["pinned_at", "tags"],
        category: Category::Notes,
        creates: false,
    },
    Kind {
        name: "personal_note_project",
        table: "personal_notes",
        keys: &["id"],
        cols: &["project_id"],
        category: Category::Notes,
        creates: false,
    },
    Kind {
        name: "writing_project",
        table: "writing_projects",
        keys: &["id"],
        cols: &["title", "author", "series", "series_index", "language", "description", "cover", "export", "created_at", "updated_at", "deleted_at", "cover_page"],
        category: Category::Notes,
        creates: true,
    },
    Kind {
        name: "writing_chapter",
        table: "writing_chapters",
        keys: &["id"],
        cols: &["project_id", "title", "body", "position", "created_at", "updated_at", "deleted_at", "role", "part", "page"],
        category: Category::Notes,
        creates: true,
    },
    Kind {
        name: "writing_draft",
        table: "writing_drafts",
        keys: &["id"],
        cols: &["project_id", "number", "book_id", "words", "created_at", "updated_at", "deleted_at"],
        category: Category::Notes,
        creates: true,
    },
    Kind {
        name: "writing_provenance",
        table: "writing_provenance",
        keys: &["id"],
        cols: &["project_id", "event", "record", "signature", "public_key", "key_id", "apple_stamp", "created_at", "updated_at"],
        category: Category::Notes,
        creates: true,
    },
    Kind {
        name: "kindle_purchase",
        table: "kindle_purchases",
        keys: &["asin"],
        cols: &["title", "author", "acquired_at", "borrowed", "read", "link", "cover_url", "book_id", "match_state", "dismissed_at", "added_at", "updated_at", "matched_books"],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "kobo_item",
        table: "kobo_items",
        keys: &["id"],
        cols: &["title", "author", "series", "series_number", "cover_url", "link", "audiobook", "archived", "locked", "fetched_at", "added_at", "updated_at"],
        category: Category::Collections,
        creates: true,
    },
    Kind {
        name: "locked_book",
        table: "locked_books",
        keys: &["book_id"],
        cols: &["kind", "added_at", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "reading_history",
        table: "reading_history",
        keys: &["book_id"],
        // Older versions write only the columns they know, so series, number
        // and hidden survive them.
        cols: &["title", "authors", "status", "stars", "finished_at", "updated_at", "deleted_at", "series", "series_index", "hidden"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "bookmark_folder",
        table: "bookmark_folders",
        keys: &["id"],
        cols: &["name", "parent_id", "position", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "bookmark",
        table: "bookmarks",
        keys: &["id"],
        cols: &["title", "url", "position", "created_at", "updated_at", "deleted_at", "folder", "folder_id"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "browser_history",
        table: "browser_history",
        keys: &["id"],
        cols: &["kind", "url", "title", "at", "updated_at", "deleted_at", "device_id"],
        category: Category::History,
        creates: true,
    },
    Kind {
        name: "browser_device_tabs",
        table: "browser_device_tabs",
        keys: &["device_id"],
        cols: &["tabs", "updated_at"],
        category: Category::History,
        creates: true,
    },
    Kind {
        name: "browser_session",
        table: "browser_sessions",
        keys: &["id"],
        cols: &["name", "tabs", "active", "device_id", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "quick_link",
        table: "quick_links",
        keys: &["id"],
        cols: &["title", "url", "picture", "position", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "author_name",
        table: "author_names",
        keys: &["key"],
        cols: &["sort_as", "same_as", "from_book", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "sanctum_link",
        table: "sanctum_links",
        keys: &["id"],
        cols: &["title", "target", "icon", "picture", "position", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "book_cover",
        table: "book_covers",
        keys: &["id"],
        cols: &["book_id", "part", "label", "picture", "chosen_at", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "omnibus_part",
        table: "omnibus_parts",
        keys: &["book_id", "part"],
        cols: &["title", "start", "start_label", "done_at", "updated_at", "dropped_at"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "omnibus_part_rating",
        table: "omnibus_part_ratings",
        keys: &["book_id", "part"],
        cols: &["rating"],
        category: Category::Progress,
        creates: true,
    },
    Kind {
        name: "custom_theme",
        table: "custom_themes",
        keys: &["id"],
        cols: &["name", "page", "surface", "accent", "highlight", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "alike_ignored",
        table: "alike_ignored",
        keys: &["id"],
        cols: &["kind", "name", "author", "keys", "until", "created_at", "updated_at", "deleted_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "suggestion",
        table: "suggestions",
        keys: &["id"],
        cols: &["book_id", "reason", "was", "now", "changes", "state", "before", "created_at", "updated_at"],
        category: Category::Library,
        creates: true,
    },
    Kind {
        name: "time_log",
        table: "time_log",
        keys: &["device_id", "day", "kind"],
        cols: &["seconds", "updated_at"],
        category: Category::Progress,
        creates: true,
    },
];

/// Kinds that change at every page turn while reading.
const HELD_WHILE_READING: [&str; 2] = ["book_progress", "time_log"];

/// Kinds of change that never need any file work: a light sync (records
/// only, see `sync_records_watched`) is enough for them. Anything else
/// waiting here, or arriving from elsewhere, asks for a full sync, which
/// also checks books, covers and pictures (battery, 20 December).
const NO_FILE_WORK: [&str; 17] = [
    "book_progress",
    "time_log",
    "reading_history",
    "annotation",
    "annotation_mark",
    "bookmark",
    "bookmark_folder",
    "personal_note",
    "personal_note_mark",
    "browser_device_tabs",
    "browser_history",
    "browser_session",
    "book_shelves",
    "book_tag",
    "book_pin",
    "kept_list",
    // A series' list (books found online, hidden, denied, read): words and
    // web addresses only, no files (heat while reading, 23 December: each one
    // the series check sent set off a full sync, here and on every device).
    "series",
];

fn needs_no_file_work(kind: &str) -> bool {
    NO_FILE_WORK.contains(&kind)
}

fn kind_named(name: &str) -> Option<&'static Kind> {
    KINDS.iter().find(|k| k.name == name)
}

/// (Re)creates the triggers that stamp `sync_clock`. Run every time the
/// library opens, so they always match `KINDS`.
/// Kinds that synced once and don't any more. Their triggers go, and changes
/// still waiting to be sent are dropped. Translations stay on the device that
/// made them (embre, 30 November): each device translates for itself.
const RETIRED_KINDS: &[&str] = &["book_translation"];

pub(crate) fn install_triggers(conn: &Connection) -> Result<()> {
    let mut sql = String::new();
    for n in RETIRED_KINDS {
        for when in ["ins", "upd", "del"] {
            sql += &format!("DROP TRIGGER IF EXISTS sync_{n}_{when};\n");
        }
        sql += &format!("DELETE FROM sync_clock WHERE kind = '{n}';\n");
    }
    for kind in KINDS {
        let n = kind.name;
        let t = kind.table;
        for when in ["ins", "upd", "del"] {
            sql += &format!("DROP TRIGGER IF EXISTS sync_{n}_{when};\n");
        }
        let stamp = |row: &str| {
            let key = kind.keys.iter().map(|c| format!("{row}.{c}")).collect::<Vec<_>>().join(", ");
            // An upsert, not INSERT OR REPLACE: a statement's own OR clause
            // (INSERT OR IGNORE, say) would override the trigger's.
            format!(
                "INSERT INTO sync_clock (kind, key, changed_at, pushed)
                 VALUES ('{n}', json_array({key}), strftime('%Y-%m-%dT%H:%M:%fZ', 'now'), 0)
                 ON CONFLICT(kind, key) DO UPDATE SET changed_at = excluded.changed_at, pushed = 0;"
            )
        };
        if kind.creates {
            sql += &format!("CREATE TRIGGER sync_{n}_ins AFTER INSERT ON {t} WHEN tbv_sync_live() BEGIN {} END;\n", stamp("NEW"));
            sql += &format!("CREATE TRIGGER sync_{n}_del AFTER DELETE ON {t} WHEN tbv_sync_live() BEGIN {} END;\n", stamp("OLD"));
        }
        let changed = kind.cols.iter().map(|c| format!("NEW.{c} IS NOT OLD.{c}")).collect::<Vec<_>>().join(" OR ");
        sql += &format!(
            "CREATE TRIGGER sync_{n}_upd AFTER UPDATE OF {} ON {t} WHEN tbv_sync_live() AND ({changed}) BEGIN {} END;\n",
            kind.cols.join(", "),
            stamp("NEW")
        );
    }
    // A book that becomes In progress leaves Up Next (embre, 18 November),
    // however it got there: the reader, another device, an audiobook, by hand
    // or an import. Books already in both are left alone; only the change
    // into In progress moves one. The shelf trigger above stamps the change
    // when it's made here; while another device's changes are applied it
    // isn't stamped, so that device's favourite or rating edits still win.
    // A status changed here, on purpose or by reading, is stamped so it
    // travels as `book_status`. A status taken in from another device isn't
    // (`tbv_sync_live` is off while it's applied): it brings its own stamp.
    sql += "DROP TRIGGER IF EXISTS status_changed_upd;\n";
    sql += "CREATE TRIGGER status_changed_upd AFTER UPDATE OF status ON books
         WHEN tbv_sync_live() AND NEW.status IS NOT OLD.status
         BEGIN UPDATE books SET status_changed_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE id = NEW.id; END;\n";
    let leave = "UPDATE books SET want_to_read = 0 WHERE id = NEW.id;";
    sql += "DROP TRIGGER IF EXISTS up_next_started_upd;\nDROP TRIGGER IF EXISTS up_next_started_ins;\n";
    sql += &format!(
        "CREATE TRIGGER up_next_started_upd AFTER UPDATE OF status ON books
         WHEN NEW.status = 'in_progress' AND OLD.status IS NOT 'in_progress' AND NEW.want_to_read = 1
         BEGIN {leave} END;
         CREATE TRIGGER up_next_started_ins AFTER INSERT ON books
         WHEN NEW.status = 'in_progress' AND NEW.want_to_read = 1
         BEGIN {leave} END;\n"
    );
    conn.execute_batch(&sql)?;
    Ok(())
}

/// What `guard_status` makes of an incoming record.
enum Guard {
    Take,
    /// Take this instead (the record without its status).
    Instead(Record),
    /// The status here is newer: keep it.
    Skip,
}

/// One record as it travels: the row's columns, or `None` once it's gone.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Record {
    pub kind: String,
    /// The row's key columns as a JSON array, e.g. `["sha256:…"]`.
    pub key: String,
    pub data: Option<Map<String, Value>>,
    pub changed_at: IsoUtc,
}

/// What to do when this device and another both changed the same thing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ConflictRule {
    #[default]
    Recent,
    Ask,
    Local,
    Cloud,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Deserialize)]
pub enum Frequency {
    #[default]
    #[serde(rename = "automatic")]
    Automatic,
    #[serde(rename = "15min")]
    Every15Minutes,
    #[serde(rename = "hourly")]
    Hourly,
    #[serde(rename = "manual")]
    Manual,
}

/// The user's choices from Attune › Sync, read from `app.settings`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct SyncOptions {
    pub progress: bool,
    pub notes: bool,
    pub collections: bool,
    pub metadata: bool,
    pub book_files: bool,
    /// Audiobook files are large, so they have a switch of their own.
    pub audio_files: bool,
    pub frequency: Frequency,
    pub on_startup: bool,
    pub on_close: bool,
    pub conflicts: ConflictRule,
    /// What the second place (see `Lane::Also`) is sent: book files…
    pub also_book_files: bool,
    /// …and audiobook files, which may not fit there.
    pub also_audio_files: bool,
    /// Supabase (the phone's place) gets only the books chosen for the
    /// phone, rather than every book on this computer.
    pub phone_chosen_only: bool,
    /// Discover's history (pages visited and searches).
    pub browser_history: bool,
    /// Supabase: files over its free plan's 50 MB limit go up in pieces.
    /// Off, they go up whole, which a paid plan's bigger limit takes.
    pub split_big_files: bool,
    /// A phone removes books it fetched just to open once they've gone this
    /// many days unopened, unless they're kept. 0 keeps them all.
    pub phone_keep_days: u32,
}

impl Default for SyncOptions {
    fn default() -> Self {
        Self {
            progress: true,
            notes: true,
            collections: true,
            metadata: true,
            book_files: false,
            audio_files: false,
            frequency: Frequency::Automatic,
            on_startup: true,
            on_close: true,
            conflicts: ConflictRule::Recent,
            also_book_files: true,
            also_audio_files: false,
            phone_chosen_only: false,
            browser_history: true,
            split_big_files: false,
            phone_keep_days: 14,
        }
    }
}

impl SyncOptions {
    fn includes(&self, category: Category) -> bool {
        match category {
            Category::Library => true,
            Category::Progress => self.progress,
            Category::Collections => self.collections,
            Category::Metadata => self.metadata,
            Category::Notes => self.notes,
            Category::History => self.browser_history,
        }
    }

    /// Which groups are synced, as one string. Only a group turned on since
    /// the cursor was saved makes everything be read again (see
    /// `Library::cursor`); an update that adds or drops a kind doesn't
    /// (embre, 2 December: that read every change file again).
    fn scope(&self) -> String {
        format!("{CATEGORY_SCOPE}{}", Category::ALL.iter().filter(|c| self.includes(**c)).map(|c| c.key()).collect::<Vec<_>>().join(","))
    }

    /// The choices as they apply to one place: the second has its own file switches.
    fn for_lane(&self, lane: Lane) -> SyncOptions {
        match lane {
            Lane::Main => self.clone(),
            Lane::Also => SyncOptions { book_files: self.also_book_files, audio_files: self.also_audio_files, ..self.clone() },
        }
    }
}

/// The places a library syncs with. Most people have one; someone who keeps
/// every file in iCloud and reads on a phone through Supabase has both. Each
/// keeps its own idea of what it has been sent, so a change from either one
/// is passed on to the other.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Lane {
    /// The provider in `sync.provider`.
    Main,
    /// The second place in `sync.also`, if there is one.
    Also,
}

impl Lane {
    fn name(self) -> &'static str {
        match self {
            Lane::Main => "main",
            Lane::Also => "also",
        }
    }

    fn from_name(name: &str) -> Lane {
        if name == "also" {
            Lane::Also
        } else {
            Lane::Main
        }
    }

    fn cursor_key(self) -> &'static str {
        match self {
            Lane::Main => CURSOR,
            Lane::Also => ALSO_CURSOR,
        }
    }

    fn erase_key(self) -> &'static str {
        match self {
            Lane::Main => ERASE,
            Lane::Also => ALSO_ERASE,
        }
    }

    /// Which files this place has been sent.
    fn files_table(self) -> &'static str {
        match self {
            Lane::Main => "sync_files",
            Lane::Also => "sync_files_also",
        }
    }

    fn last_success_key(self) -> &'static str {
        match self {
            Lane::Main => LAST_SUCCESS,
            Lane::Also => ALSO_LAST_SUCCESS,
        }
    }

    fn last_error_key(self) -> &'static str {
        match self {
            Lane::Main => LAST_ERROR,
            Lane::Also => ALSO_LAST_ERROR,
        }
    }

    /// Other devices whose changes haven't all arrived through this place.
    fn behind_key(self) -> &'static str {
        match self {
            Lane::Main => "sync.behind",
            Lane::Also => "sync.also.behind",
        }
    }
}

/// The Supabase project the user set up (Attune › Sync › Supabase).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SupabaseProject {
    pub url: String,
    pub anon_key: String,
}

/// Which service carries the library. Kept in this device's settings only,
/// since a WebDAV one holds a password.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Provider {
    /// The Supabase project in `sync.supabase`, signed in as `sync.session`.
    Supabase,
    /// A folder a cloud app keeps in sync. `service` is which one the person
    /// picked ("icloud", "dropbox", "mega", "custom"…), for Settings to show.
    Folder { service: String, path: String },
    #[serde(rename = "webdav")]
    WebDav(webdav::WebDavAccount),
    /// Dropbox, Google Drive or OneDrive, signed in to directly.
    Cloud(cloud::CloudAccount),
    /// Not syncing anywhere, after "Stop syncing here".
    Off,
}

/// The provider as Settings shows it: never the password.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderView {
    pub kind: &'static str,
    pub service: Option<String>,
    /// The folder, or the server's address.
    pub location: Option<String>,
    pub username: Option<String>,
}

impl Provider {
    pub fn view(&self) -> ProviderView {
        match self {
            Provider::Supabase => ProviderView { kind: "supabase", service: None, location: None, username: None },
            Provider::Folder { service, path } => {
                ProviderView { kind: "folder", service: Some(service.clone()), location: Some(path.clone()), username: None }
            }
            Provider::WebDav(account) => ProviderView {
                kind: "webdav",
                service: None,
                location: Some(account.url.clone()),
                username: Some(account.username.clone()),
            },
            Provider::Cloud(account) => ProviderView {
                kind: "cloud",
                service: Some(account.service.key().to_string()),
                location: None,
                username: Some(account.name.clone()),
            },
            Provider::Off => ProviderView { kind: "off", service: None, location: None, username: None },
        }
    }

    /// The place's name inside a sentence: "iCloud Drive", "your WebDAV server".
    pub fn place_name(&self) -> String {
        match holdings::place_name_of(self) {
            Some(name) if name.starts_with("Your ") => name.replacen("Your ", "your ", 1),
            Some(name) => name,
            None => "nowhere".to_string(),
        }
    }

    /// Whether two choices point at the same cloud library.
    pub fn same_place(&self, other: &Provider) -> bool {
        match (self, other) {
            (Provider::Supabase, Provider::Supabase) | (Provider::Off, Provider::Off) => true,
            (Provider::Folder { path: a, .. }, Provider::Folder { path: b, .. }) => same_folder(a, b),
            (Provider::WebDav(a), Provider::WebDav(b)) => a.url == b.url && a.username == b.username,
            (Provider::Cloud(a), Provider::Cloud(b)) => a.service == b.service && a.account_id == b.account_id,
            _ => false,
        }
    }
}

/// Two spellings of one folder, so choosing it again mustn't start sync over
/// (embre, 28 November). When both exist, the file system says whether
/// they're one folder, capitals and all. Otherwise only what the system
/// itself ignores is: a trailing separator, and on Windows capitals and
/// which slash is used (`iCloudDrive` and `icloudDrive\`).
pub(crate) fn same_folder(a: &str, b: &str) -> bool {
    if a == b {
        return true;
    }
    if let (Ok(x), Ok(y)) = (std::fs::canonicalize(a), std::fs::canonicalize(b)) {
        return x == y;
    }
    fn plain(path: &str) -> String {
        let unified: String = if cfg!(windows) { path.chars().map(|c| if c == '\\' { '/' } else { c }).collect() } else { path.to_string() };
        let trimmed = unified.trim_end_matches('/');
        let kept = if trimmed.is_empty() { unified.as_str() } else { trimmed };
        if cfg!(windows) {
            kept.to_lowercase()
        } else {
            kept.to_string()
        }
    }
    plain(a) == plain(b)
}

/// A connection to wherever the library is kept.
// One is made per sync, so the folder one's size doesn't matter.
#[allow(clippy::large_enum_variant)]
pub enum Cloud {
    Supabase(Box<supabase::Supabase>),
    Files(files::FileRemote<Box<dyn files::Store + Send>>),
}

impl Cloud {
    fn remote(&mut self) -> &mut dyn Remote {
        match self {
            Cloud::Supabase(s) => s.as_mut(),
            Cloud::Files(f) => f,
        }
    }

    /// Part of a file in the cloud, and its size, for streaming. See [`Remote::read_range`].
    pub fn read_range(&mut self, path: &str, start: u64, end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        self.remote().read_range(path, start, end)
    }
}

impl Remote for Cloud {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.remote().push(records)
    }
    fn fingerprint(&mut self, path: &str) -> Result<Option<verify::Fingerprint>> {
        self.remote().fingerprint(path)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.remote().pull(after, limit)
    }
    fn pull_reading(&mut self, after: &str, limit: usize, reading: &mut dyn FnMut(u32, u32)) -> Result<Page> {
        self.remote().pull_reading(after, limit, reading)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        self.remote().upload(path, file)
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.remote().download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.remote().list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        self.remote().list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.remote().remove(path)
    }
    fn covers_follow_files(&self) -> bool {
        matches!(self, Cloud::Supabase(_))
    }
    fn note_this_device(&mut self, books: u64, label: &str) -> Result<()> {
        self.remote().note_this_device(books, label)
    }
    fn behind(&mut self, cursor: &str) -> Result<Vec<Behind>> {
        self.remote().behind(cursor)
    }
    fn sync_notes(&mut self) -> Vec<String> {
        self.remote().sync_notes()
    }
    fn wake_key(&mut self) -> Result<Option<String>> {
        self.remote().wake_key()
    }
    fn shorten_book_names(&mut self) -> Result<u32> {
        self.remote().shorten_book_names()
    }
    fn tidy_changes(&mut self) -> Result<Option<String>> {
        self.remote().tidy_changes()
    }
    fn note_missing(&mut self, path: &str, missing: bool) -> Result<()> {
        self.remote().note_missing(path, missing)
    }
    fn missing_elsewhere(&mut self) -> Result<Vec<String>> {
        self.remote().missing_elsewhere()
    }
    fn library_id(&self) -> String {
        match self {
            Cloud::Supabase(s) => s.library_id(),
            Cloud::Files(f) => f.library_id(),
        }
    }
    fn note_cache(&self) -> Option<String> {
        match self {
            Cloud::Supabase(s) => s.note_cache(),
            Cloud::Files(f) => f.note_cache(),
        }
    }
    fn load_note_cache(&mut self, saved: &str) {
        self.remote().load_note_cache(saved)
    }
    fn watch_gaps(&mut self, gaps: Vec<(String, u64)>) {
        self.remote().watch_gaps(gaps)
    }
    fn recovered_gaps(&mut self) -> Vec<(String, u64)> {
        self.remote().recovered_gaps()
    }
    fn device_labels(&mut self) -> BTreeMap<String, String> {
        self.remote().device_labels()
    }
    fn write_sync_diagnostics(&mut self) -> Result<()> {
        self.remote().write_sync_diagnostics()
    }
    fn cannot_rewrite_for_me(&mut self) -> BTreeMap<String, Vec<u64>> {
        self.remote().cannot_rewrite_for_me()
    }
    fn write_state_list(&mut self, writer: &str, g: u64, bytes: &[u8]) -> Result<()> {
        self.remote().write_state_list(writer, g, bytes)
    }
    fn remove_state_list(&mut self, writer: &str, g: u64) -> Result<()> {
        self.remote().remove_state_list(writer, g)
    }
    fn state_answers(&mut self) -> BTreeMap<String, (u64, u64)> {
        self.remote().state_answers()
    }
    fn state_lists_for_me(&mut self) -> Result<Vec<(String, u64)>> {
        self.remote().state_lists_for_me()
    }
    fn read_state_list(&mut self, reader: &str, g: u64) -> Result<Option<Vec<u8>>> {
        self.remote().read_state_list(reader, g)
    }
    fn answer_state_list(&mut self, reader: &str, g: u64) {
        self.remote().answer_state_list(reader, g)
    }
    fn answered_in_note(&mut self, reader: &str) -> Option<u64> {
        self.remote().answered_in_note(reader)
    }
    fn forget_gaps(&mut self, gaps: &[(String, u64)]) {
        self.remote().forget_gaps(gaps)
    }
}

/// Opens a folder or WebDAV library and makes sure it's one TBV can use.
/// Returns the connection and whether a library was already there.
pub fn open_files(provider: &Provider, device: String) -> Result<(files::FileRemote<Box<dyn files::Store + Send>>, bool)> {
    let mut remote = files::FileRemote::new(open_store(provider)?, device);
    let existing = remote.prepare()?;
    Ok((remote, existing))
}

/// The place itself, as it is: nothing is written to it. For looking out for
/// other devices' changes (`Store::news`) between syncs.
pub fn open_store(provider: &Provider) -> Result<Box<dyn files::Store + Send>> {
    Ok(match provider {
        Provider::Folder { path, .. } => Box::new(files::FolderStore::open(Path::new(path))?),
        Provider::WebDav(account) => Box::new(webdav::WebDav::open(account)?),
        Provider::Cloud(account) => match account.service {
            cloud::Service::Dropbox => Box::new(dropbox::Dropbox::open(account)?),
            cloud::Service::GoogleDrive => Box::new(gdrive::GoogleDrive::open(account)?),
            cloud::Service::OneDrive => Box::new(onedrive::OneDrive::open(account)?),
        },
        Provider::Supabase | Provider::Off => return Err(Error::Unsuitable("that isn't a folder".into())),
    })
}

/// Who is signed in on this device. Kept in this device's settings only.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub user_id: String,
    pub email: String,
    pub access_token: String,
    pub refresh_token: String,
    /// When the access token runs out (seconds since 1970).
    pub expires_at: i64,
}

/// How sync stands, for Attune › Sync and the header circle.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOverview {
    pub status: SyncStatus,
    pub provider: ProviderView,
    pub project: Option<SupabaseProject>,
    pub signed_in_as: Option<String>,
    pub last_error: Option<String>,
    /// Changes on this device the cloud doesn't have yet.
    pub waiting_to_send: u32,
    pub conflicts: Vec<SyncConflict>,
    /// The second place the library syncs with, if there is one.
    pub also: Option<AlsoOverview>,
    /// Each time sync started over, newest first.
    pub restarts: Vec<SyncRestart>,
}

/// Sync started over with a place: everything is sent and read again.
/// Noted with why, so it's never a mystery (embre, 28 November).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncRestart {
    pub at: IsoUtc,
    /// "main" or "also".
    pub place: String,
    pub reason: String,
}

/// How many restarts are kept.
const RESTARTS_KEPT: usize = 20;

/// How the second place stands.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AlsoOverview {
    pub provider: ProviderView,
    pub last_success_at: Option<IsoUtc>,
    pub last_error: Option<String>,
    pub waiting_to_send: u32,
}

/// Both devices changed the same thing; the user picks which to keep.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflict {
    pub kind: String,
    pub key: String,
    /// What it is, in words: "Reading progress in Dracula".
    pub what: String,
    pub here: String,
    pub cloud: String,
    pub cloud_changed_at: IsoUtc,
}

/// What one sync run did.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncReport {
    pub received: u32,
    pub sent: u32,
    pub files_sent: u32,
    pub files_received: u32,
    pub new_conflicts: u32,
    /// Files that couldn't be sent, with why (too big, say).
    pub skipped_files: Vec<String>,
    /// Something arrived that may need file work (a new book, a cover, a
    /// deletion): after a light sync, a full one follows.
    #[serde(skip)]
    pub needs_files: bool,
}

/// Records from the cloud, and where the next pull carries on from.
#[derive(Debug, Default)]
pub struct Page {
    pub records: Vec<Record>,
    /// Opaque to the engine: a number for Supabase, each device's place for
    /// a folder. Empty means from the beginning.
    pub cursor: String,
}

impl Page {
    /// For services that number every record in one order.
    pub fn numbered(rows: Vec<(i64, Record)>, after: &str) -> Page {
        let cursor = rows.last().map(|(seq, _)| seq.to_string()).unwrap_or_else(|| after.to_string());
        Page { records: rows.into_iter().map(|(_, r)| r).collect(), cursor }
    }
}

/// A numbered cursor, as `Page::numbered` writes it.
pub fn seq_after(after: &str) -> i64 {
    after.parse().unwrap_or(0)
}

/// Where records and files are kept in the cloud. `Send`, so the two sync
/// places can each work on their own thread.
pub trait Remote: Send {
    /// Stores records. Ones older than what the cloud already has are ignored.
    fn push(&mut self, records: &[Record]) -> Result<()>;
    /// Records changed since the cursor `after`, oldest first.
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page>;
    /// As `pull`, telling `reading(n, of)` before it reads each of the files
    /// the changes come in, where a place keeps them as files (a folder).
    fn pull_reading(&mut self, after: &str, limit: usize, reading: &mut dyn FnMut(u32, u32)) -> Result<Page> {
        let _ = reading;
        self.pull(after, limit)
    }
    /// Puts a file at `path` (like `books/<hash>.epub`), replacing any there.
    fn upload(&mut self, path: &str, file: &Path) -> Result<()>;
    /// Fetches the file at `path`. False if the cloud doesn't have it.
    fn download(&mut self, path: &str, to: &Path) -> Result<bool>;
    /// Files in a folder, like `covers/`.
    fn list(&mut self, folder: &str) -> Result<Vec<String>>;
    /// As `list`, with each file's size where the service says it.
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        Ok(self.list(folder)?.into_iter().map(|name| (name, None)).collect())
    }
    /// Erases the file at `path`. Fine if it isn't there.
    fn remove(&mut self, path: &str) -> Result<()>;
    /// Bytes `start..=end` of the file at `path` (fewer at its end), and the
    /// whole file's size, for playing it without downloading it. None if
    /// the cloud doesn't have it.
    fn read_range(&mut self, _path: &str, _start: u64, _end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        Err(Error::Unsuitable("This place can't play a file without downloading it.".into()))
    }
    /// The place's own fingerprint of the file at `path`, without bringing
    /// it down (verify.rs). None where the place keeps none: the file is then
    /// fetched back and checked.
    fn fingerprint(&mut self, _path: &str) -> Result<Option<verify::Fingerprint>> {
        Ok(None)
    }
    /// True where room is short (Supabase's free plan): a book's cover is
    /// only sent along with its file, for a phone that can download it.
    /// Elsewhere every cover is sent.
    fn covers_follow_files(&self) -> bool {
        false
    }
    /// Tells other devices how far this one's changes go and how many books
    /// it has. Only a folder needs it; a server numbers changes itself.
    fn note_this_device(&mut self, _books: u64, _label: &str) -> Result<()> {
        Ok(())
    }
    /// Other devices with changes past `cursor` that couldn't be read yet.
    fn behind(&mut self, _cursor: &str) -> Result<Vec<Behind>> {
        Ok(Vec::new())
    }
    /// Lines for the sync log about what the last pull or note did out of
    /// the ordinary (a broken change file passed over or written again).
    fn sync_notes(&mut self) -> Vec<String> {
        Vec::new()
    }
    /// The library's wake-up name: the same on every device that shares
    /// this library, and hard to guess, so the push server can wake the
    /// other devices when this one has sent something. None where there isn't one.
    fn wake_key(&mut self) -> Result<Option<String>> {
        Ok(None)
    }
    /// Renames book files still under their names from before 0.107 (the
    /// whole hash) to their short names, where that's cheap and every device
    /// that synced lately can read short names. How many were renamed.
    fn shorten_book_names(&mut self) -> Result<u32> {
        Ok(0)
    }
    /// Packs this device's old change files into a snapshot, checks it, and
    /// later deletes the packed files once every device has read past them
    /// (sync step 5). Only a place that keeps changes as files needs it; a
    /// server keeps only the latest of each thing already. What it did,
    /// for the log, if anything.
    fn tidy_changes(&mut self) -> Result<Option<String>> {
        Ok(None)
    }
    /// Notes in the place that this device couldn't find the book file at
    /// `path` (`missing` true), or has found it again (false), so a computer
    /// can send it again. Only a folder place keeps these notes.
    fn note_missing(&mut self, _path: &str, _missing: bool) -> Result<()> {
        Ok(())
    }
    /// Book files other devices said they couldn't find, lately.
    fn missing_elsewhere(&mut self) -> Result<Vec<String>> {
        Ok(Vec::new())
    }

    /// The library this place holds (its wake-up name), or empty where
    /// gaps aren't kept (Supabase numbers its changes itself).
    fn library_id(&self) -> String {
        String::new()
    }
    /// What the place's reader keeps between syncs of other devices' notes.
    fn note_cache(&self) -> Option<String> {
        None
    }
    fn load_note_cache(&mut self, _saved: &str) {}
    /// Batches of other devices this device is missing (open gaps), and
    /// which of them were read whole since last asked.
    fn watch_gaps(&mut self, _gaps: Vec<(String, u64)>) {}
    fn recovered_gaps(&mut self) -> Vec<(String, u64)> {
        Vec::new()
    }
    /// The other devices' names, by device id.
    fn device_labels(&mut self) -> BTreeMap<String, String> {
        BTreeMap::new()
    }
    /// The small diagnostics note for this device (Phase 0A).
    fn write_sync_diagnostics(&mut self) -> Result<()> {
        Ok(())
    }
    /// Phase 0B, reading side: devices whose own copy of a file this one
    /// is missing is broken too, with those files.
    fn cannot_rewrite_for_me(&mut self) -> BTreeMap<String, Vec<u64>> {
        BTreeMap::new()
    }
    /// Phase 0B: this device's state list for `writer`, number `g`.
    fn write_state_list(&mut self, _writer: &str, _g: u64, _bytes: &[u8]) -> Result<()> {
        Ok(())
    }
    fn remove_state_list(&mut self, _writer: &str, _g: u64) -> Result<()> {
        Ok(())
    }
    /// Phase 0B, reading side: state lists other devices answered, by
    /// device: the list's number and the last change file the answer needs.
    fn state_answers(&mut self) -> BTreeMap<String, (u64, u64)> {
        BTreeMap::new()
    }
    /// Phase 0B, writing side: state lists other devices sent this one
    /// (device, number), and reading one.
    fn state_lists_for_me(&mut self) -> Result<Vec<(String, u64)>> {
        Ok(Vec::new())
    }
    fn read_state_list(&mut self, _reader: &str, _g: u64) -> Result<Option<Vec<u8>>> {
        Ok(None)
    }
    /// Says in this device's next note that the list is answered.
    fn answer_state_list(&mut self, _reader: &str, _g: u64) {}
    /// The state list number this device's note in the place shows as
    /// answered for `reader`, if any.
    fn answered_in_note(&mut self, _reader: &str) -> Option<u64> {
        None
    }
    /// Gaps closed without the file being read (a state check): no longer
    /// asked for in this device's note.
    fn forget_gaps(&mut self, _gaps: &[(String, u64)]) {}
}

/// Another device whose changes haven't all reached this one.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Behind {
    /// What kind of device: "iPhone", "Windows PC".
    pub label: String,
    /// Its change files read here, and how many it has written.
    pub read: u64,
    pub written: u64,
    /// The books it has.
    pub books: u64,
    /// Since when `read` has stood where it is: when nothing has come
    /// through for long, the sync menu says so rather than "Syncing".
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<String>,
    /// Its change files this device is missing, passed over because they
    /// arrived empty or broken (Phase 0A): "1 update awaiting repair".
    #[serde(default, skip_serializing_if = "is_zero")]
    pub repair: u32,
}

fn is_zero(n: &u32) -> bool {
    *n == 0
}

/// A gap shows in the sync menu once it's been open this long: before that
/// the cloud app may still be bringing the file down.
const GAP_SHOWN_AFTER_SECS: i64 = 15 * 60;

/// What this device is, for others to name it.
pub fn device_label() -> &'static str {
    match std::env::consts::OS {
        "ios" => "iPhone",
        "android" => "Android phone",
        "windows" => "Windows PC",
        "macos" => "Mac",
        "linux" => "Linux computer",
        _ => "Another device",
    }
}

const PAGE: usize = 500;

/// Reads a ranged answer: the bytes asked for and the file's whole size.
/// A server that ignores the range sends the whole file, so only the part
/// asked for is read from it.
pub(crate) fn ranged_answer(answer: &mut ureq::http::Response<ureq::Body>, start: u64, end: u64) -> Result<(Vec<u8>, u64)> {
    let header = |name: &str| answer.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string);
    let total = header("content-range").and_then(|r| r.rsplit('/').next().and_then(|t| t.trim().parse::<u64>().ok()));
    let length = header("content-length").and_then(|l| l.parse::<u64>().ok());
    let status = answer.status().as_u16();
    if status == 416 {
        return Ok((Vec::new(), total.unwrap_or(start)));
    }
    let want = end.saturating_sub(start) + 1;
    let mut reader = answer.body_mut().with_config().limit(u64::MAX).reader();
    let mut bytes = Vec::new();
    if status == 206 {
        std::io::Read::read_to_end(&mut std::io::Read::take(&mut reader, want), &mut bytes).map_err(|e| Error::Offline(e.to_string()))?;
        let total = total.ok_or_else(|| Error::Cloud("the answer didn't say how big the file is".into()))?;
        return Ok((bytes, total));
    }
    std::io::copy(&mut std::io::Read::take(&mut reader, start), &mut std::io::sink()).map_err(|e| Error::Offline(e.to_string()))?;
    std::io::Read::read_to_end(&mut std::io::Read::take(&mut reader, want), &mut bytes).map_err(|e| Error::Offline(e.to_string()))?;
    Ok((bytes, length.unwrap_or(start + want)))
}

/// Set when the app is closing: files still waiting are left for next time,
/// so the last sync only exchanges records and the app can quit promptly.
static WINDING_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Stops file transfers between files, for the rest of this run of the app.
pub fn wind_down() {
    WINDING_DOWN.store(true, Ordering::SeqCst);
}

fn winding_down() -> bool {
    WINDING_DOWN.load(Ordering::SeqCst)
}
/// Cloud files of deleted books, waiting to be erased at the next sync.
const ERASE: &str = "sync.erase";
const BATCH: usize = 200;
/// A file that wouldn't upload is tried again after this long.
const RETRY_FILE_HOURS: i64 = 24;
/// Why a file fetched from a place wasn't taken: its fingerprint isn't the book's.
pub const WRONG_FILE: &str = "the file in the sync place isn't the book that was asked for (its fingerprint doesn't match)";

const DEVICE_ID: &str = "sync.device_id";
const CURSOR: &str = "sync.cursor";
const LAST_SUCCESS: &str = "sync.last_success_at";
/// Each time sync started over, and why: [`SyncRestart`]s, newest first.
const RESTARTS: &str = "sync.restarts";
const LAST_ERROR: &str = "sync.last_error";
/// The second place, as a `Provider`. Kept on this device only, like the first.
pub(crate) const ALSO: &str = "sync.also";
const ALSO_CURSOR: &str = "sync.also.cursor";
const ALSO_ERASE: &str = "sync.also.erase";
const ALSO_LAST_SUCCESS: &str = "sync.also.last_success_at";
const ALSO_LAST_ERROR: &str = "sync.also.last_error";
const SESSION: &str = "sync.session";
const PROJECT: &str = "sync.supabase";
/// Books whose cover another device replaced, so this one's copy is old.
const COVERS_STALE: &str = "sync.coversStale";
/// The detail that says a book's cover changed, so other devices fetch it again.
const COVER_REV: &str = "cover_rev";
pub(crate) const PROVIDER: &str = "sync.provider";
pub(crate) const APP_SETTINGS: &str = "app.settings";

/// How a cursor's scope starts when it lists groups. Before 0.194 it listed
/// every kind by name, so each update that added or dropped one started the
/// reading over.
const CATEGORY_SCOPE: &str = "groups:";

/// The groups a saved scope covers, in either form.
fn scope_categories(scope: &str) -> Vec<Category> {
    match scope.strip_prefix(CATEGORY_SCOPE) {
        Some(keys) => Category::ALL.into_iter().filter(|c| keys.split(',').any(|k| k == c.key())).collect(),
        None => {
            let names: Vec<&str> = scope.split(',').collect();
            Category::ALL.into_iter().filter(|c| KINDS.iter().any(|k| k.category == *c && names.contains(&k.name))).collect()
        }
    }
}

#[derive(Debug, Default, Serialize, Deserialize)]
struct Cursor {
    scope: String,
    /// Where pulls carry on from (see `Page::cursor`).
    #[serde(default)]
    at: Option<String>,
    /// Saved by earlier versions, which only knew Supabase's numbers.
    #[serde(default)]
    seq: i64,
}

/// Puts the sync triggers to sleep while another device's changes are written.
struct Quiet<'a>(&'a Library);

impl<'a> Quiet<'a> {
    fn new(library: &'a Library) -> Self {
        library.sync_live.store(false, Ordering::Relaxed);
        Self(library)
    }
}

impl Drop for Quiet<'_> {
    fn drop(&mut self) {
        self.0.sync_live.store(true, Ordering::Relaxed);
    }
}

fn to_json(value: SqlValue) -> Value {
    match value {
        SqlValue::Null | SqlValue::Blob(_) => Value::Null,
        SqlValue::Integer(i) => Value::from(i),
        SqlValue::Real(f) => Value::from(f),
        SqlValue::Text(s) => Value::String(s),
    }
}

fn to_sql(value: &Value) -> SqlValue {
    match value {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(*b as i64),
        Value::Number(n) => match n.as_i64() {
            Some(i) => SqlValue::Integer(i),
            None => SqlValue::Real(n.as_f64().unwrap_or(0.0)),
        },
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

/// A moment just after `at`, or now if that's later: for a change that must
/// win over one made at `at`.
/// A kept list's name in words, for Sync activity and conflicts.
fn kept_list_name(key: &str) -> &'static str {
    let keys: Vec<Value> = serde_json::from_str(key).unwrap_or_default();
    match keys.first().and_then(Value::as_str).unwrap_or_default() {
        "watch" => "Your watch list",
        "series" => "New in your series",
        "directions" => "Reading direction of your books",
        "reading_list" => "Nexus Reading List",
        "duplicates" => "Duplicates review",
        "scribe_stores" => "Scribe store choices",
        "languages" => "Translate and Bible languages",
        _ => "A saved list",
    }
}

fn after(at: &str) -> IsoUtc {
    let now = now_utc();
    let bumped = DateTime::parse_from_rfc3339(at)
        .map(|t| (t.with_timezone(&Utc) + Duration::milliseconds(1)).to_rfc3339_opts(SecondsFormat::Millis, true))
        .unwrap_or_else(|_| now.clone());
    now.max(bumped)
}

fn is_missing_parent(error: &rusqlite::Error) -> bool {
    matches!(error, rusqlite::Error::SqliteFailure(e, _) if e.extended_code == rusqlite::ffi::SQLITE_CONSTRAINT_FOREIGNKEY)
}

/// A file's row in a lane's sent list: uploaded, failed, error, how it was confirmed.
type SentRow = (Option<String>, Option<String>, Option<String>, Option<String>);

impl Library {
    fn put_setting(&self, key: &str, value: Option<&str>) -> Result<()> {
        match value {
            Some(value) => self.set_setting(key, value),
            None => {
                self.conn.execute("DELETE FROM device_settings WHERE key = ?1", params![key])?;
                Ok(())
            }
        }
    }

    /// The user's sync choices. Defaults when nothing is saved.
    pub fn sync_options(&self) -> Result<SyncOptions> {
        #[derive(Deserialize, Default)]
        #[serde(default)]
        struct App {
            sync: SyncOptions,
        }
        let saved = self.setting(APP_SETTINGS)?;
        let mut options = saved.and_then(|s| serde_json::from_str::<App>(&s).ok()).unwrap_or_default().sync;
        // A phone always sends the books added on it, or other devices list
        // them without being able to open them. Ones it brought down from the
        // cloud are marked as there already (`download_book_from`), so they
        // aren't sent back up.
        if cfg!(any(target_os = "ios", target_os = "android")) {
            options.book_files = true;
        }
        Ok(options)
    }

    pub fn supabase_project(&self) -> Result<Option<SupabaseProject>> {
        let saved = self.setting(PROJECT)?;
        Ok(saved
            .and_then(|s| serde_json::from_str::<Option<SupabaseProject>>(&s).ok().flatten())
            .filter(|p| !p.url.is_empty() && !p.anon_key.is_empty()))
    }

    /// The chosen service. With none chosen, sync is off: Supabase is never
    /// picked for anyone (embre, 28 November).
    pub fn sync_provider(&self) -> Result<Provider> {
        Ok(self.setting(PROVIDER)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or(Provider::Off))
    }

    /// Before there was a choice, a library signed in to Supabase synced
    /// through it without saying so. That's written down once, so it keeps
    /// syncing now that nothing is assumed.
    pub(crate) fn keep_unspoken_supabase_once(&self) -> Result<()> {
        if self.setting(PROVIDER)?.is_none() && self.supabase_project()?.is_some() && self.sync_session()?.is_some() {
            self.put_setting(PROVIDER, Some(&serde_json::to_string(&Provider::Supabase)?))?;
        }
        Ok(())
    }

    /// Saves the chosen service. Moving to a different cloud library starts
    /// sync over with it: everything here is sent there, and all of it read.
    pub fn set_sync_provider(&mut self, provider: &Provider) -> Result<()> {
        let before = self.sync_provider()?;
        if !before.same_place(provider) {
            let reason = match provider {
                Provider::Off => format!("You disconnected from {}", before.place_name()),
                to => format!("You chose {}", to.place_name()),
            };
            self.reset_sync(&reason)?;
        }
        self.put_setting(PROVIDER, Some(&serde_json::to_string(provider)?))?;
        self.drop_also_if_same(provider)?;
        self.note_places()
    }

    /// Saves any newer sign-in a cloud service handed back while syncing,
    /// so it doesn't run out (OneDrive gives a new one each time).
    pub fn keep_cloud_sign_ins(&self) -> Result<()> {
        for key in [PROVIDER, ALSO] {
            let Some(saved) = self.setting(key)? else { continue };
            let Ok(Provider::Cloud(mut account)) = serde_json::from_str::<Provider>(&saved) else { continue };
            if let Some(newer) = cloud::newer_refresh_token(&account) {
                account.refresh_token = newer;
                self.put_setting(key, Some(&serde_json::to_string(&Provider::Cloud(account))?))?;
            }
        }
        Ok(())
    }

    /// The main sync moved to where the second one was: one place is enough.
    pub(crate) fn drop_also_if_same(&mut self, main: &Provider) -> Result<()> {
        if self.sync_also()?.is_some_and(|also| also.same_place(main)) {
            self.set_sync_also(None)?;
        }
        Ok(())
    }

    /// The library folders inside the synced folders a cloud app keeps
    /// (main and second place), for watching. Ones missing just now are left out.
    pub fn synced_folders(&self) -> Vec<PathBuf> {
        let main = self.sync_provider().ok();
        let also = self.sync_also().ok().flatten();
        [main, also]
            .into_iter()
            .flatten()
            .filter_map(|p| match p {
                Provider::Folder { path, .. } => files::library_root(Path::new(&path)),
                _ => None,
            })
            .collect()
    }

    /// The second place the library syncs with, if there is one.
    pub fn sync_also(&self) -> Result<Option<Provider>> {
        Ok(self.setting(ALSO)?.and_then(|s| serde_json::from_str(&s).ok()).filter(|p| *p != Provider::Off))
    }

    /// Saves (or, with `None`, stops) the second place. A new place is sent
    /// everything and all of it read, as the first one was.
    pub fn set_sync_also(&mut self, provider: Option<&Provider>) -> Result<()> {
        let provider = provider.filter(|p| **p != Provider::Off);
        if let Some(provider) = provider {
            if self.sync_provider()?.same_place(provider) {
                return Err(Error::Unsuitable("Your library already syncs there. Choose a different place for the second sync.".into()));
            }
        }
        let before = self.sync_also()?;
        let same = match (&before, provider) {
            (Some(a), Some(b)) => a.same_place(b),
            (None, None) => true,
            _ => false,
        };
        if !same {
            let reason = match (provider, &before) {
                (Some(to), _) => format!("You chose {} for the second sync", to.place_name()),
                (None, Some(was)) => format!("You stopped the second sync with {}", was.place_name()),
                (None, None) => "You stopped the second sync".to_string(),
            };
            self.reset_also_sync(&reason)?;
        }
        let json = provider.map(serde_json::to_string).transpose()?;
        self.put_setting(ALSO, json.as_deref())?;
        self.note_places()
    }

    /// A connection to the chosen service, if it's ready to use.
    pub fn connect(&self) -> Result<Option<Cloud>> {
        self.connect_to(&self.sync_provider()?)
    }

    /// A connection to the second place, if there is one and it's ready.
    pub fn connect_also(&self) -> Result<Option<Cloud>> {
        match self.sync_also()? {
            Some(provider) => self.connect_to(&provider),
            None => Ok(None),
        }
    }

    pub fn connect_to(&self, provider: &Provider) -> Result<Option<Cloud>> {
        match provider {
            Provider::Supabase => {
                let (Some(project), Some(session)) = (self.supabase_project()?, self.sync_session()?) else { return Ok(None) };
                Ok(Some(Cloud::Supabase(Box::new(
                    supabase::Supabase::new(project, session, self.device_id()?).split_big_files(self.sync_options()?.split_big_files),
                ))))
            }
            Provider::Off => Ok(None),
            _ => Ok(Some(Cloud::Files(open_files(provider, self.device_id()?)?.0))),
        }
    }

    pub fn sync_session(&self) -> Result<Option<Session>> {
        Ok(self.setting(SESSION)?.and_then(|s| serde_json::from_str(&s).ok()))
    }

    pub fn set_sync_session(&self, session: Option<&Session>) -> Result<()> {
        let json = session.map(serde_json::to_string).transpose()?;
        self.put_setting(SESSION, json.as_deref())
    }

    /// This device's name in the cloud, made the first time it's needed.
    pub fn device_id(&self) -> Result<String> {
        if let Some(id) = self.setting(DEVICE_ID)? {
            return Ok(id);
        }
        let id = uuid::Uuid::now_v7().to_string();
        self.put_setting(DEVICE_ID, Some(&id))?;
        Ok(id)
    }

    /// Counts each time sync starts over. A run opened at one count stops
    /// writing once it changes.
    pub fn sync_epoch(&self) -> u64 {
        self.sync_epoch
    }

    /// Sync's state as far as the saved data knows. While a run is going,
    /// the app reports Syncing itself.
    pub fn sync_status(&self) -> Result<SyncStatus> {
        let ready = match self.sync_provider()? {
            Provider::Supabase => self.supabase_project()?.is_some() && self.sync_session()?.is_some(),
            Provider::Off => false,
            _ => true,
        };
        let last_error = self.setting(LAST_ERROR)?;
        let conflicts: i64 = self.conn.query_row("SELECT COUNT(*) FROM sync_conflicts", [], |r| r.get(0))?;
        let state = if conflicts > 0 {
            SyncState::Attention
        } else if !ready {
            SyncState::Disabled
        } else if let Some(error) = &last_error {
            if error.starts_with(OFFLINE_PREFIX) {
                SyncState::Offline
            } else {
                SyncState::Error
            }
        } else {
            SyncState::Idle
        };
        Ok(SyncStatus {
            state,
            last_success_at: self.setting(LAST_SUCCESS)?,
            behind: self.behind()?,
            uploads: self.uploads_waiting()?,
            upload_pauses: self.upload_pauses()?,
            unchecked: [Lane::Main, Lane::Also]
                .iter()
                .any(|l| self.setting(&unchecked_key(*l)).ok().flatten().is_some()),
        })
    }

    /// Other devices whose changes haven't all reached this one, through
    /// either place.
    pub fn behind(&self) -> Result<Vec<Behind>> {
        let mut all: Vec<Behind> = Vec::new();
        for lane in [Lane::Main, Lane::Also] {
            if let Some(saved) = self.setting(lane.behind_key())? {
                all.extend(serde_json::from_str::<Vec<Behind>>(&saved).unwrap_or_default());
            }
        }
        // Open gaps, whatever other devices' notes say now (audit, 24 December).
        let shown_before = Utc::now().timestamp() - GAP_SHOWN_AFTER_SECS;
        // Only those of the places synced now: an old place's gaps are kept, but can't close.
        let mut gaps: Vec<(String, String, u32)> = Vec::new();
        for lane in [Lane::Main, Lane::Also] {
            let Some(library) = self.setting(&lane_library_key(lane))? else { continue };
            gaps.extend(
                self.conn
                    .prepare("SELECT device, label, COUNT(*) FROM sync_gaps WHERE state = 'open' AND first_seen <= ?1 AND lane = ?2 AND library = ?3 GROUP BY device, label")?
                    .query_map(params![shown_before, lane.name(), library], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
                    .collect::<rusqlite::Result<Vec<_>>>()?,
            );
        }
        for (device, label, count) in gaps {
            let label = if label.is_empty() {
                format!(
                    "another device ({})",
                    device.chars().take(8).collect::<String>()
                )
            } else {
                label
            };
            match all.iter_mut().find(|b| b.label == label) {
                Some(b) => b.repair += count,
                None => all.push(Behind {
                    label,
                    read: 0,
                    written: 0,
                    books: 0,
                    since: None,
                    repair: count,
                }),
            }
        }
        Ok(all)
    }

    /// Copies every passed-over or unreadable change file named in `lane`'s
    /// saved sync position into the gaps table, with the time stored with
    /// it, before anything can empty that position. Safe to run again: a
    /// gap already there is left as it is (audit, 24 December).
    pub(crate) fn import_gaps(&self, lane: Lane, library: &str, cursor: &str) -> Result<u32> {
        if library.is_empty() {
            return Ok(0);
        }
        let gaps = files::cursor_gaps(cursor);
        if gaps.is_empty() {
            return Ok(0);
        }
        let tx = self.conn.unchecked_transaction()?;
        let mut added = 0;
        for (device, batch, at, failure) in gaps {
            added += tx.execute(
                "INSERT OR IGNORE INTO sync_gaps (lane, library, device, batch, failure, first_seen) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                params![lane.name(), library, device, batch as i64, failure, at as i64],
            )? as u32;
        }
        tx.commit()?;
        Ok(added)
    }

    /// The saved sync position of `lane` as it stands, before any check that might empty it.
    fn saved_cursor_at(&self, lane: Lane) -> Result<String> {
        let saved: Cursor = self
            .setting(lane.cursor_key())?
            .and_then(|s| serde_json::from_str(&s).ok())
            .unwrap_or_default();
        Ok(saved.at.unwrap_or_default())
    }

    /// The open gaps of `lane` in `library`: device, file, first seen.
    pub(crate) fn open_gaps(&self, lane: Lane, library: &str) -> Result<Vec<(String, u64, u64)>> {
        Ok(self
            .conn
            .prepare("SELECT device, batch, first_seen FROM sync_gaps WHERE lane = ?1 AND library = ?2 AND state = 'open' ORDER BY device, batch")?
            .query_map(params![lane.name(), library], |r| Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? as u64, r.get::<_, i64>(2)? as u64)))?
            .collect::<rusqlite::Result<_>>()?)
    }

    /// Closes the gaps this device has now read whole and taken in. Only
    /// that closes a gap: nothing another device writes can.
    fn close_gaps(&self, lane: Lane, library: &str, recovered: &[(String, u64)]) -> Result<()> {
        for (device, batch) in recovered {
            self.conn.execute(
                "UPDATE sync_gaps SET state = 'recovered', resolution = 'read whole here', resolved_at = ?5, last_checked = strftime('%s','now'), checks = checks + 1
                 WHERE lane = ?1 AND library = ?2 AND device = ?3 AND batch = ?4 AND state = 'open'",
                params![lane.name(), library, device, *batch as i64, now_utc()],
            )?;
        }
        Ok(())
    }

    fn label_gaps(
        &self,
        lane: Lane,
        library: &str,
        labels: &BTreeMap<String, String>,
    ) -> Result<()> {
        for (device, label) in labels {
            self.conn.execute(
                "UPDATE sync_gaps SET label = ?4 WHERE lane = ?1 AND library = ?2 AND device = ?3 AND label != ?4",
                params![lane.name(), library, device, label],
            )?;
        }
        Ok(())
    }

    /// Forgets which library a place held, what was learnt of its notes,
    /// and whether it could be checked, once sync starts over or the place
    /// goes. Its gaps stay, kept for the record.
    fn forget_lane_place(&self, lane: Lane) -> Result<()> {
        for key in [lane_library_key(lane), Library::note_cache_key(lane), unchecked_key(lane)] {
            self.put_setting(&key, None)?;
        }
        Ok(())
    }

    fn note_cache_key(lane: Lane) -> String {
        format!("{}.notes_cache", lane.cursor_key())
    }

    fn behind_in(&self, lane: Lane) -> Result<Vec<Behind>> {
        Ok(self.setting(lane.behind_key())?.and_then(|saved| serde_json::from_str(&saved).ok()).unwrap_or_default())
    }

    fn set_behind(&self, lane: Lane, behind: &[Behind]) -> Result<()> {
        let saved = if behind.is_empty() { None } else { Some(serde_json::to_string(behind)?) };
        self.put_setting(lane.behind_key(), saved.as_deref())
    }

    /// The books as they're listed here, for other devices to compare with.
    fn listed_books(&self) -> Result<u64> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM books WHERE deleted_at IS NULL AND same_as IS NULL", [], |r| r.get::<_, i64>(0))?.max(0) as u64)
    }

    pub fn sync_overview(&self) -> Result<SyncOverview> {
        // Only what would actually be sent: kinds switched off keep their
        // stamps for later, but aren't waiting now.
        let options = self.sync_options()?;
        let also = match self.sync_also()? {
            Some(provider) => Some(AlsoOverview {
                provider: provider.view(),
                last_success_at: self.setting(ALSO_LAST_SUCCESS)?,
                last_error: self.setting(ALSO_LAST_ERROR)?.map(|e| e.trim_start_matches(OFFLINE_PREFIX).to_string()),
                waiting_to_send: self.waiting_count(&options, Lane::Also)?,
            }),
            None => None,
        };
        Ok(SyncOverview {
            status: self.sync_status()?,
            provider: self.sync_provider()?.view(),
            project: self.supabase_project()?,
            signed_in_as: self.sync_session()?.map(|s| s.email),
            last_error: self.setting(LAST_ERROR)?.map(|e| e.trim_start_matches(OFFLINE_PREFIX).to_string()),
            waiting_to_send: self.waiting_count(&options, Lane::Main)?,
            conflicts: self.sync_conflicts()?,
            also,
            restarts: self.sync_restarts()?,
        })
    }

    /// Changes one place doesn't have yet. Only what would actually be sent:
    /// kinds switched off keep their stamps for later, but aren't waiting now.
    /// Whether automatic sync has something to send now. Reading places and
    /// time read change at every page turn, so on their own they wait up to
    /// `hold` (other changes, closing the book or leaving TBV send them at
    /// once) and a long read doesn't become hundreds of changes.
    pub fn sync_due_to_send(&self, hold: std::time::Duration) -> Result<bool> {
        let options = self.sync_options()?;
        let cutoff = (chrono::Utc::now() - chrono::Duration::from_std(hold).unwrap_or_default())
            .to_rfc3339_opts(chrono::SecondsFormat::Millis, true);
        let mut lanes = vec![Lane::Main];
        if self.sync_also()?.is_some() {
            lanes.push(Lane::Also);
        }
        for lane in lanes {
            for kind in KINDS.iter().filter(|k| options.includes(k.category)) {
                let reading = HELD_WHILE_READING.contains(&kind.name);
                // Held: reading places and time read, and changes TBV made
                // by itself that can wait (sync_can_wait: the series check).
                let due: i64 = self.conn.query_row(
                    &format!(
                        "SELECT EXISTS (SELECT 1 FROM sync_clock c WHERE c.kind = ?1 AND {}
                           AND ((?2 = 0 AND NOT EXISTS (SELECT 1 FROM sync_can_wait w WHERE w.kind = c.kind AND w.key = c.key))
                                OR c.changed_at <= ?3)
                           AND NOT EXISTS (SELECT 1 FROM sync_conflicts x WHERE x.kind = c.kind AND x.key = c.key))",
                        unsent(lane)
                    ),
                    params![kind.name, reading as i64, cutoff],
                    |r| r.get(0),
                )?;
                if due != 0 {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    /// Whether anything waiting to be sent, in either place, is a kind of
    /// change that may need file work (a new book, a cover, a deletion).
    /// Then a light sync isn't enough and the full one runs instead.
    pub fn sync_waiting_needs_files(&self) -> Result<bool> {
        let options = self.sync_options()?;
        let mut lanes = vec![Lane::Main];
        if self.sync_also()?.is_some() {
            lanes.push(Lane::Also);
        }
        for lane in lanes {
            for kind in KINDS.iter().filter(|k| options.includes(k.category) && !needs_no_file_work(k.name)) {
                let waiting: i64 = self.conn.query_row(
                    &format!("SELECT EXISTS (SELECT 1 FROM sync_clock c WHERE c.kind = ?1 AND {})", unsent(lane)),
                    params![kind.name],
                    |r| r.get(0),
                )?;
                if waiting != 0 {
                    return Ok(true);
                }
            }
        }
        Ok(false)
    }

    fn waiting_count(&self, options: &SyncOptions, lane: Lane) -> Result<u32> {
        let mut waiting: i64 = 0;
        for kind in KINDS.iter().filter(|k| options.includes(k.category)) {
            waiting += self.conn.query_row(
                &format!(
                    "SELECT COUNT(*) FROM sync_clock c WHERE c.kind = ?1 AND {}
                       AND NOT EXISTS (SELECT 1 FROM sync_conflicts x WHERE x.kind = c.kind AND x.key = c.key)",
                    unsent(lane)
                ),
                params![kind.name],
                |r| r.get::<_, i64>(0),
            )?;
        }
        Ok(waiting.max(0) as u32)
    }

    fn record_result(&self, outcome: &Result<SyncReport>, lane: Lane) -> Result<()> {
        match outcome {
            Ok(_) => {
                self.put_setting(lane.last_success_key(), Some(&now_utc()))?;
                self.put_setting(lane.last_error_key(), None)
            }
            Err(error) => self.note_lane_failure(error, lane),
        }
    }

    /// Remembers why sync couldn't run, for Settings and the header circle.
    pub fn note_sync_failure(&self, error: &Error) -> Result<()> {
        self.note_lane_failure(error, Lane::Main)
    }

    /// As `note_sync_failure`, for either place.
    pub fn note_lane_failure(&self, error: &Error, lane: Lane) -> Result<()> {
        match error {
            Error::Offline(why) => self.put_setting(lane.last_error_key(), Some(&format!("{OFFLINE_PREFIX}{why}"))),
            error => self.put_setting(lane.last_error_key(), Some(&error.to_string())),
        }
    }

    /// Forgets everything sync knew about the cloud, after signing out or
    /// switching project. This device's changes are all sent again next time.
    pub fn reset_sync(&mut self, reason: &str) -> Result<()> {
        self.note_restart(Lane::Main, reason)?;
        self.sync_epoch += 1;
        self.conn.execute_batch(
            "UPDATE sync_clock SET pushed = 0;
             DELETE FROM sync_waiting WHERE lane = 'main'; DELETE FROM sync_conflicts WHERE lane = 'main'; DELETE FROM sync_files; DELETE FROM sync_inventory WHERE lane = 'main'; DELETE FROM sync_inventory_runs WHERE lane = 'main';
             DELETE FROM sync_parked WHERE lane = 'main';",
        )?;
        for key in [CURSOR, LAST_SUCCESS, LAST_ERROR, Lane::Main.behind_key(), inventory::uploads_key(Lane::Main), pause_key(Lane::Main)] {
            self.put_setting(key, None)?;
        }
        self.forget_lane_place(Lane::Main)?;
        Ok(())
    }

    /// Notes that sync starts over with a place, and why. Only a place that
    /// had synced is worth noting: a new one has nothing to start over.
    fn note_restart(&self, lane: Lane, reason: &str) -> Result<()> {
        if self.setting(lane.last_success_key())?.is_none() && self.setting(lane.cursor_key())?.is_none() {
            return Ok(());
        }
        let mut all = self.sync_restarts()?;
        all.insert(0, SyncRestart { at: now_utc(), place: if lane == Lane::Main { "main" } else { "also" }.into(), reason: reason.to_string() });
        all.truncate(RESTARTS_KEPT);
        self.put_setting(RESTARTS, Some(&serde_json::to_string(&all)?))
    }

    /// Each time sync started over, newest first.
    pub fn sync_restarts(&self) -> Result<Vec<SyncRestart>> {
        Ok(self.setting(RESTARTS)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Whether choosing `provider` as the main place would start sync over.
    pub fn would_restart_sync(&self, provider: &Provider) -> Result<bool> {
        let now = self.sync_provider()?;
        Ok(now != Provider::Off && !now.same_place(provider) && self.has_synced()?)
    }

    /// Whether this library syncs with somewhere: it has finished a sync
    /// since it was last signed out or moved to another service.
    pub(crate) fn has_synced(&self) -> Result<bool> {
        Ok(self.setting(LAST_SUCCESS)?.is_some() || self.setting(ALSO_LAST_SUCCESS)?.is_some())
    }

    /// Try again (embre, 28 November): a file that failed lately is tried at
    /// the next sync, not a day later. A download is always tried again.
    pub fn retry_sync_file(&self, path: &str) -> Result<()> {
        for lane in [Lane::Main, Lane::Also] {
            self.conn.execute(&format!("DELETE FROM {} WHERE path = ?1 AND uploaded_at IS NULL", lane.files_table()), params![path])?;
        }
        Ok(())
    }

    /// As `reset_sync`, for the second place only.
    pub fn reset_also_sync(&mut self, reason: &str) -> Result<()> {
        self.note_restart(Lane::Also, reason)?;
        self.sync_epoch += 1;
        self.conn.execute_batch(
            "DELETE FROM sync_clock_also; DELETE FROM sync_files_also; DELETE FROM sync_inventory WHERE lane = 'also'; DELETE FROM sync_inventory_runs WHERE lane = 'also';
             DELETE FROM sync_waiting WHERE lane = 'also'; DELETE FROM sync_conflicts WHERE lane = 'also';
             DELETE FROM sync_parked WHERE lane = 'also';",
        )?;
        for key in [ALSO_CURSOR, ALSO_ERASE, ALSO_LAST_SUCCESS, ALSO_LAST_ERROR, Lane::Also.behind_key(), inventory::uploads_key(Lane::Also), pause_key(Lane::Also)] {
            self.put_setting(key, None)?;
        }
        self.forget_lane_place(Lane::Also)?;
        Ok(())
    }

    fn cursor(&self, options: &SyncOptions, lane: Lane) -> Result<String> {
        let saved: Cursor = self.setting(lane.cursor_key())?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let at = saved.at.clone().unwrap_or_else(|| if saved.seq > 0 { saved.seq.to_string() } else { String::new() });
        if at.is_empty() {
            return Ok(at);
        }
        // A group turned on since: its older changes were passed over, so
        // everything is read again, and Sync activity says why. A group
        // turned off, or an update that adds or drops a kind, reads on.
        let before = scope_categories(&saved.scope);
        let turned_on: Vec<&str> =
            Category::ALL.into_iter().filter(|c| options.includes(*c) && !before.contains(c)).map(Category::words).collect();
        // A cursor saved before 0.194 by a TBV that didn't know some kinds
        // yet: it let their changes go by, so they're read again, this once.
        let legacy_missing = !saved.scope.starts_with(CATEGORY_SCOPE) && {
            let names: Vec<&str> = saved.scope.split(',').collect();
            KINDS.iter().any(|k| options.includes(k.category) && before.contains(&k.category) && !names.contains(&k.name))
        };
        if !turned_on.is_empty() || legacy_missing {
            let mut words: Vec<&str> = Vec::new();
            for w in turned_on {
                if !words.contains(&w) {
                    words.push(w);
                }
            }
            let reason = if words.is_empty() {
                "TBV was updated and syncs more than before".to_string()
            } else {
                format!("You turned on {}", words.join(" and "))
            };
            self.note_restart(lane, &reason)?;
            self.put_setting(lane.cursor_key(), None)?;
            self.conn.execute("DELETE FROM sync_parked WHERE lane = ?1", params![lane.name()])?;
            return Ok(String::new());
        }
        Ok(at)
    }

    /// Takes in changes set aside because an older TBV didn't know their
    /// kind, now that it does. Returns how many changed something here.
    pub(crate) fn apply_parked(&self, options: &SyncOptions, lane: Lane) -> Result<u32> {
        let known = KINDS.iter().map(|k| format!("'{}'", k.name)).collect::<Vec<_>>().join(",");
        let records: Vec<Record> = self
            .conn
            .prepare(&format!("SELECT record FROM sync_parked WHERE lane = ?1 AND kind IN ({known}) ORDER BY changed_at"))?
            .query_map(params![lane.name()], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?
            .iter()
            .filter_map(|json| serde_json::from_str(json).ok())
            .collect();
        let applied = if records.is_empty() { 0 } else { self.lane_apply(&records, options, lane)?.0 };
        // Taken in, or a kind TBV has since dropped: either way, done with.
        let done = KINDS.iter().map(|k| k.name).chain(RETIRED_KINDS.iter().copied()).map(|n| format!("'{n}'")).collect::<Vec<_>>().join(",");
        self.conn.execute(&format!("DELETE FROM sync_parked WHERE lane = ?1 AND kind IN ({done})"), params![lane.name()])?;
        Ok(applied)
    }

    fn save_cursor(&self, options: &SyncOptions, at: &str, lane: Lane) -> Result<()> {
        let json = serde_json::to_string(&Cursor { scope: options.scope(), at: Some(at.to_string()), seq: 0 })?;
        self.put_setting(lane.cursor_key(), Some(&json))
    }

    /// The row a record stands for, as it is here now. `None` if it's gone.
    fn snapshot(&self, kind: &Kind, key: &str) -> Result<Option<Map<String, Value>>> {
        let keys: Vec<Value> = serde_json::from_str(key)?;
        if keys.len() != kind.keys.len() {
            return Ok(None);
        }
        let columns: Vec<&str> = kind.keys.iter().chain(kind.cols).copied().collect();
        let filter = kind.keys.iter().enumerate().map(|(i, k)| format!("{k} = ?{}", i + 1)).collect::<Vec<_>>().join(" AND ");
        let sql = format!("SELECT {} FROM {} WHERE {filter}", columns.join(", "), kind.table);
        let values = self
            .conn
            .query_row(&sql, params_from_iter(keys.iter().map(to_sql)), |r| {
                (0..columns.len()).map(|i| r.get::<_, SqlValue>(i)).collect::<rusqlite::Result<Vec<_>>>()
            })
            .optional()?;
        Ok(values.map(|values| columns.iter().map(|c| c.to_string()).zip(values.into_iter().map(to_json)).collect()))
    }

    /// Changes the cloud doesn't have yet, oldest first, in `KINDS` order.
    pub fn sync_outbox(&self, options: &SyncOptions, limit: usize) -> Result<Vec<Record>> {
        self.lane_outbox(options, limit, Lane::Main)
    }

    /// As `sync_outbox`, for either place.
    pub fn lane_outbox(&self, options: &SyncOptions, limit: usize, lane: Lane) -> Result<Vec<Record>> {
        let mut out = Vec::new();
        for kind in KINDS.iter().filter(|k| options.includes(k.category)) {
            let mut statement = self.conn.prepare(&format!(
                "SELECT c.key, c.changed_at FROM sync_clock c
                 WHERE c.kind = ?1 AND {}
                   AND NOT EXISTS (SELECT 1 FROM sync_conflicts x WHERE x.kind = c.kind AND x.key = c.key)
                 ORDER BY c.changed_at LIMIT ?2",
                unsent(lane)
            ))?;
            let waiting = statement
                .query_map(params![kind.name, (limit - out.len()) as i64], |r| Ok((r.get::<_, String>(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<Vec<(String, String)>>>()?;
            for (key, changed_at) in waiting {
                let data = self.snapshot(kind, &key)?;
                out.push(Record { kind: kind.name.into(), key, data, changed_at });
            }
            if out.len() >= limit {
                break;
            }
        }
        Ok(out)
    }

    /// The cloud has these now. Ones changed again meanwhile stay waiting.
    pub fn sync_mark_sent(&self, records: &[Record]) -> Result<()> {
        self.lane_mark_sent(records, Lane::Main)
    }

    /// As `sync_mark_sent`, for either place.
    pub fn lane_mark_sent(&self, records: &[Record], lane: Lane) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        for r in records {
            let params = params![r.kind, r.key, r.changed_at];
            match lane {
                Lane::Main => {
                    let sent = tx.execute("UPDATE sync_clock SET pushed = 1 WHERE kind = ?1 AND key = ?2 AND changed_at = ?3", params)?;
                    // Sent: a later change starts afresh.
                    if sent > 0 {
                        tx.execute("DELETE FROM sync_can_wait WHERE kind = ?1 AND key = ?2", params![r.kind, r.key])?;
                    }
                    sent
                }
                Lane::Also => tx.execute(
                    "INSERT OR REPLACE INTO sync_clock_also (kind, key, changed_at)
                     SELECT kind, key, changed_at FROM sync_clock WHERE kind = ?1 AND key = ?2 AND changed_at = ?3",
                    params,
                )?,
            };
        }
        tx.commit()?;
        Ok(())
    }

    /// The second place has this change, so it isn't sent there again.
    fn also_has(&self, record: &Record, changed_at: &str) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO sync_clock_also (kind, key, changed_at) VALUES (?1, ?2, ?3)",
            params![record.kind, record.key, changed_at],
        )?;
        Ok(())
    }

    /// Merges records from other devices. Returns how many changed something
    /// here and how many need the user to choose.
    pub fn sync_apply(&self, records: &[Record], options: &SyncOptions) -> Result<(u32, u32)> {
        self.lane_apply(records, options, Lane::Main)
    }

    /// As `sync_apply`, for records from either place.
    pub fn lane_apply(&self, records: &[Record], options: &SyncOptions, lane: Lane) -> Result<(u32, u32)> {
        self.lane_apply_noting(records, options, lane, &mut Vec::new())
    }

    /// As `lane_apply`, noting which records (by place in `records`) changed
    /// something here, for Sync activity to name.
    pub fn lane_apply_noting(&self, records: &[Record], options: &SyncOptions, lane: Lane, taken: &mut Vec<usize>) -> Result<(u32, u32)> {
        let _quiet = Quiet::new(self);
        let tx = self.conn.unchecked_transaction()?;
        let mut applied = 0;
        let mut conflicts = 0;
        for (i, record) in records.iter().enumerate() {
            match self.merge(record, options, lane)? {
                Merge::Applied => {
                    applied += 1;
                    taken.push(i);
                }
                Merge::Conflict => conflicts += 1,
                Merge::Kept => {}
            }
        }
        applied += self.retry_waiting(options)?;
        tx.commit()?;
        Ok((applied, conflicts))
    }

    /// A change in words, for Sync activity: "Reading place: Dracula".
    pub fn describe_change(&self, record: &Record) -> String {
        let data = record.data.as_ref();
        let text = |field: &str| data.and_then(|d| d.get(field)).and_then(Value::as_str).filter(|s| !s.trim().is_empty()).map(|s| s.trim().to_string());
        let gone = data.is_none() || data.and_then(|d| d.get("deleted_at")).is_some_and(|v| !v.is_null());
        let keys: Vec<Value> = serde_json::from_str(&record.key).unwrap_or_default();
        let key = |i: usize| keys.get(i).and_then(Value::as_str).unwrap_or("").to_string();
        let title_of = |id: &str| -> String {
            self.conn
                .query_row("SELECT title FROM books WHERE id = ?1", params![id], |r| r.get::<_, String>(0))
                .ok()
                .filter(|t| !t.trim().is_empty())
                .unwrap_or_else(|| "a book".into())
        };
        let book = |i: usize| if record.kind == "book" { text("title").unwrap_or_else(|| title_of(&key(i))) } else { title_of(&key(i)) };
        let named = |label: &str, name: Option<String>| match name {
            Some(name) => format!("{label}: {name}"),
            None => label.to_string(),
        };
        match record.kind.as_str() {
            "book" if gone => format!("Book removed: {}", book(0)),
            "book" => format!("Book: {}", book(0)),
            "audiobook" => format!("Audiobook details: {}", book(0)),
            "book_progress" => format!("Reading place: {}", book(0)),
            "book_status" => format!("Reading status: {}", book(0)),
            "book_phone" => format!("On the phone: {}", book(0)),
            "book_same" => format!("Kept together: {}", book(0)),
            "book_pin" => format!("Pinned in the Archive: {}", book(0)),
            "book_audio_type" => format!("Audiobook, podcast or music: {}", book(0)),
            "archive_series_pin" => named("Pinned series", text("label").or_else(|| Some(key(0)).filter(|k| !k.is_empty()))),
            "resonance_series_pin" => named("Pinned Resonance series", text("label").or_else(|| Some(key(0)).filter(|k| !k.is_empty()))),
            "series_favourite" => named("Favourite series", text("label").or_else(|| Some(key(0)).filter(|k| !k.is_empty()))),
            "top_favourite" => named("Top five", text("label").or_else(|| Some(key(0)).filter(|k| !k.is_empty()))),
            "annotation_mark" | "personal_note_mark" => "A note's pin or tags".into(),
            "personal_note_project" => "Which of your books a note belongs to".into(),
            "book_shelves" => format!("Queue Shelf, favourite or rating: {}", book(0)),
            "override" => format!("Details edited: {}", book(0)),
            "fetched" => format!("Details found online: {}", book(0)),
            "read_along" => format!("Immersion: {}", book(0)),
            "read_along_piece" => format!("Convergence progress updated: {}", book(0)),
            "read_along_queue" => format!("Convergence Queue: {}", book(0)),
            "read_along_holder" => format!("Downloaded for Confluence · {}", book(1)),
            "device" => named("A device or place", text("name")),
            "book_holder" => format!("Location: {}", book(1)),
            "series" => named("Series", text("name")),
            "collection" => named(if gone { "Compendium removed" } else { "Compendium" }, text("name")),
            "collection_book" => format!("Compendium book: {}", book(1)),
            "book_tag" => format!("Tag \u{201c}{}\u{201d}: {}", key(1), book(0)),
            "annotation" => {
                let what = match text("kind").as_deref() {
                    Some("note") => "Note",
                    Some("bookmark") => "Bookmark",
                    _ => "Highlight",
                };
                let book = text("book_id").map(|id| title_of(&id)).unwrap_or_else(|| "a book".into());
                format!("{what}{}: {book}", if gone { " removed" } else { "" })
            }
            "profile" => "Profile".into(),
            "friend_code" => "Signet".into(),
            "reading_goal" => "Reading goal".into(),
            "kept_list" => kept_list_name(&record.key).into(),
            "friend" => named("Oathkin", text("name")),
            "personal_note" => named("Note", text("title")),
            "writing_project" => named("Writing", text("title")),
            "writing_chapter" => named("Chapter", text("title")),
            "writing_draft" => "A Scribe draft".into(),
            "writing_provenance" => "Where a Scribe book came from".into(),
            "kindle_purchase" => named("Bought on Kindle", text("title")),
            "kobo_item" => named("In your Kobo library", text("title")),
            "author_name" => "How an author's name sorts, or who they're the same person as".into(),
            "locked_book" => if gone { "No longer locked by Adobe".into() } else { "Locked by Adobe".into() },
            "reading_history" => named(if gone { "Taken off reading history" } else { "Reading history" }, text("title")),
            "bookmark" => named("Discover bookmark", text("title")),
            "bookmark_folder" => named(if gone { "Bookmark folder removed" } else { "Bookmark folder" }, text("name")),
            "browser_history" => "Discover history".into(),
            "browser_device_tabs" => "Discover tabs open on another device".into(),
            "browser_session" => named(if gone { "Discover session removed" } else { "Discover session" }, text("name")),
            "quick_link" => named("Quick link", text("title")),
            "sanctum_link" => named("Sanctum link", text("title")),
            "book_cover" => named(if gone { "Cover removed" } else { "Cover" }, text("label")),
            "omnibus_part" => "A book inside an omnibus".into(),
            "omnibus_part_rating" => "Rating of a book inside an omnibus".into(),
            "custom_theme" => named(if gone { "Theme removed" } else { "Theme" }, text("name")),
            "alike_ignored" => named(if gone { "Find alike group back" } else { "Find alike group ignored" }, text("name")),
            "book_translation" => "Part of a translated book".into(),
            "suggestion" => named("Suggestion", text("reason")),
            "time_log" => "Time read and listened".into(),
            other => other.replace('_', " "),
        }
    }

    fn merge(&self, record: &Record, options: &SyncOptions, lane: Lane) -> Result<Merge> {
        let Some(kind) = kind_named(&record.kind) else {
            // From a newer TBV: set aside (the latest of each) and taken in
            // once this one is updated (`apply_parked`), so updating never
            // means reading every change again. A kind TBV dropped is let go.
            if !RETIRED_KINDS.contains(&record.kind.as_str()) {
                self.conn.execute(
                    "INSERT INTO sync_parked (lane, kind, key, changed_at, record) VALUES (?1, ?2, ?3, ?4, ?5)
                     ON CONFLICT (lane, kind, key) DO UPDATE SET changed_at = excluded.changed_at, record = excluded.record
                     WHERE excluded.changed_at >= sync_parked.changed_at",
                    params![lane.name(), record.kind, record.key, record.changed_at, serde_json::to_string(record)?],
                )?;
            }
            return Ok(Merge::Kept);
        };
        if !options.includes(kind.category) {
            return Ok(Merge::Kept);
        }
        // Whether this change here was already sent to the place the record came from.
        let local: Option<(String, bool)> = self
            .conn
            .query_row(
                match lane {
                    Lane::Main => "SELECT changed_at, pushed FROM sync_clock WHERE kind = ?1 AND key = ?2",
                    Lane::Also => {
                        "SELECT c.changed_at, a.changed_at IS c.changed_at FROM sync_clock c
                         LEFT JOIN sync_clock_also a ON a.kind = c.kind AND a.key = c.key WHERE c.kind = ?1 AND c.key = ?2"
                    }
                },
                params![record.kind, record.key],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        // A kept list (kept.rs) is merged item by item, never one side over
        // the other, so what either device added is kept. When this device
        // has items the other lacks, the merged list is sent back.
        if kind.name == "kept_list" {
            if let (Some(theirs), Some(mine)) = (record.data.as_ref(), self.snapshot(kind, &record.key)?) {
                let items = |m: &Map<String, Value>| m.get("items").and_then(Value::as_str).unwrap_or("{}").to_string();
                let (mine_items, their_items) = (items(&mine), items(theirs));
                let merged = crate::kept::merge_items(&mine_items, &their_items);
                let canonical = |s: &str| serde_json::from_str::<Value>(s).map(|v| v.to_string()).unwrap_or_default();
                let news_here = merged != canonical(&their_items);
                let news_there = merged != canonical(&mine_items);
                let local_at = local.as_ref().map(|(at, _)| at.clone()).unwrap_or_default();
                if news_there {
                    let mut data = theirs.clone();
                    data.insert("items".into(), Value::String(merged));
                    self.write(kind, &Record { data: Some(data), ..record.clone() })?;
                }
                if news_here {
                    self.stamp(record, after(&record.changed_at.clone().max(local_at)), false)?;
                } else {
                    self.stamp(record, record.changed_at.clone().max(local_at), lane == Lane::Main)?;
                    if lane == Lane::Also {
                        self.also_has(record, &record.changed_at)?;
                    }
                }
                self.conn.execute("DELETE FROM sync_conflicts WHERE kind = ?1 AND key = ?2", params![record.kind, record.key])?;
                return Ok(if news_there { Merge::Applied } else { Merge::Kept });
            }
            if record.data.is_none() {
                return Ok(Merge::Kept); // Lists are never taken away whole.
            }
        }
        // Two devices that each made a friend code before syncing settle on
        // the one made first, so a code already given out stays the same.
        let mut first_made = false;
        if kind.name == "friend_code" {
            if let (Some(mine), Some(theirs), Some((at, _))) = (self.snapshot(kind, &record.key)?, record.data.as_ref(), local.as_ref()) {
                let made = |m: &Map<String, Value>| {
                    let text = |c: &str| m.get(c).and_then(Value::as_str).unwrap_or("~").to_string();
                    (text("made_at"), text("code"))
                };
                if made(&mine) < made(theirs) {
                    // Ours came first: keep it and send it again.
                    self.stamp(record, after(&record.changed_at).max(at.clone()), false)?;
                    return Ok(Merge::Kept);
                }
                if made(&mine) > made(theirs) {
                    first_made = true;
                }
            }
        }
        let take = first_made || match local {
            None => true,
            Some((at, _)) if at == record.changed_at => {
                // Already the same change.
                if lane == Lane::Also {
                    self.also_has(record, &at)?;
                }
                false
            }
            Some((at, true)) => record.changed_at > at,
            Some((at, false)) => {
                // Changed here and elsewhere since the last sync.
                if self.snapshot(kind, &record.key)? == record.data {
                    self.stamp(record, at.max(record.changed_at.clone()), false)?;
                    return Ok(Merge::Kept);
                }
                match options.conflicts {
                    ConflictRule::Recent => record.changed_at > at,
                    ConflictRule::Cloud => true,
                    ConflictRule::Local => {
                        self.stamp(record, after(&record.changed_at).max(at), false)?;
                        false
                    }
                    ConflictRule::Ask => {
                        self.conn.execute(
                            "INSERT OR REPLACE INTO sync_conflicts (kind, key, remote, found_at, lane) VALUES (?1, ?2, ?3, ?4, ?5)",
                            params![record.kind, record.key, serde_json::to_string(record)?, now_utc(), lane.name()],
                        )?;
                        return Ok(Merge::Conflict);
                    }
                }
            }
        };
        if !take {
            return Ok(Merge::Kept);
        }
        let guarded;
        let record = if kind.name == "book_progress" || kind.name == "book_status" {
            match self.guard_status(kind, record)? {
                Guard::Take => record,
                Guard::Instead(r) => {
                    guarded = r;
                    &guarded
                }
                Guard::Skip => {
                    // Already newer here: sent back, so the other side catches up.
                    let at = self.conn.query_row("SELECT changed_at FROM sync_clock WHERE kind = ?1 AND key = ?2", params![record.kind, record.key], |r| r.get::<_, String>(0)).optional()?;
                    self.stamp(record, after(&record.changed_at).max(at.unwrap_or_default()), false)?;
                    return Ok(Merge::Kept);
                }
            }
        } else {
            record
        };
        if self.write(kind, record)? {
            // Authors' names are read into memory: read again (author_names.rs).
            if kind.name == "author_name" {
                self.load_names()?;
            }
            if kind.name == "fetched" && record.data.is_some() {
                let keys: Vec<Value> = serde_json::from_str(&record.key).unwrap_or_default();
                if let [Value::String(book), Value::String(field)] = keys.as_slice() {
                    if field == COVER_REV {
                        self.cover_stale(book, true)?;
                    }
                }
            }
            // Sent on to the other place: from the first, the second hasn't
            // got it; from the second, the first hasn't.
            self.stamp(record, record.changed_at.clone(), lane == Lane::Main)?;
            if lane == Lane::Also {
                self.also_has(record, &record.changed_at)?;
            }
            self.conn.execute("DELETE FROM sync_conflicts WHERE kind = ?1 AND key = ?2", params![record.kind, record.key])?;
            self.conn.execute("DELETE FROM sync_waiting WHERE kind = ?1 AND key = ?2", params![record.kind, record.key])?;
            Ok(Merge::Applied)
        } else {
            self.conn.execute(
                "INSERT OR REPLACE INTO sync_waiting (kind, key, record, lane) VALUES (?1, ?2, ?3, ?4)",
                params![record.kind, record.key, serde_json::to_string(record)?, lane.name()],
            )?;
            Ok(Merge::Kept)
        }
    }

    /// Keeps a reading status from being undone by a record that didn't know
    /// about it (embre's spec and mixed-version rule, 28 December). Returns
    /// the record to write instead, when it has to change.
    ///
    /// - `book_status` is the status on its own: it's taken only when it was
    ///   changed no earlier than the status here.
    /// - `book_progress` is mostly the reading place, saved as often as a page
    ///   turns, and still carries the status for devices on 0.251.73 or older.
    ///   Its status is left out (the place is still taken) when this book's
    ///   status was changed on purpose since updating, since `book_status`
    ///   speaks for that, and whenever Dropped is involved on either side: a
    ///   save from a device that hadn't heard of a Drop, or of its undoing,
    ///   never changes it. So a Drop or a restore made on an older device
    ///   isn't taken from it; statuses are changed on updated devices.
    fn guard_status(&self, kind: &Kind, record: &Record) -> Result<Guard> {
        let Some(data) = record.data.as_ref() else { return Ok(Guard::Take) };
        let keys: Vec<Value> = serde_json::from_str(&record.key).unwrap_or_default();
        let Some(Value::String(id)) = keys.first() else { return Ok(Guard::Take) };
        let here: Option<(String, Option<String>)> = self
            .conn
            .query_row("SELECT status, status_changed_at FROM books WHERE id = ?1", params![id], |r| Ok((r.get(0)?, r.get(1)?)))
            .optional()?;
        let Some((status_here, changed_here)) = here else { return Ok(Guard::Take) };
        let theirs = data.get("status").and_then(Value::as_str).unwrap_or_default();
        let strip = |cols: &[&str]| {
            let mut data = data.clone();
            for c in cols {
                data.remove(*c);
            }
            Guard::Instead(Record { data: Some(data), ..record.clone() })
        };
        if kind.name == "book_status" {
            let their_at = data.get("status_changed_at").and_then(Value::as_str);
            let older = matches!((their_at, changed_here.as_deref()), (Some(t), Some(h)) if t < h) || (their_at.is_none() && changed_here.is_some());
            // Nothing else rides in it: an older change leaves the row as it is.
            return Ok(if older { Guard::Skip } else { Guard::Take });
        }
        if !data.contains_key("status") {
            return Ok(Guard::Take);
        }
        let dropped = status_here == "dropped" || theirs == "dropped";
        if (changed_here.is_some() || dropped) && theirs != status_here {
            return Ok(strip(&["status", "finished_at"]));
        }
        Ok(Guard::Take)
    }

    fn stamp(&self, record: &Record, changed_at: IsoUtc, pushed: bool) -> Result<()> {
        self.conn.execute(
            "INSERT OR REPLACE INTO sync_clock (kind, key, changed_at, pushed) VALUES (?1, ?2, ?3, ?4)",
            params![record.kind, record.key, changed_at, pushed],
        )?;
        Ok(())
    }

    /// Writes a record's row. False if what it belongs to isn't here yet.
    fn write(&self, kind: &Kind, record: &Record) -> Result<bool> {
        self.marking(crate::marks::source::SYNC, "", || {
            // A book marked Unread elsewhere was marked when that device made the change.
            self.conn.execute("UPDATE status_mark_source SET at = ?1", params![record.changed_at])?;
            self.write_here(kind, record)
        })
    }

    fn write_here(&self, kind: &Kind, record: &Record) -> Result<bool> {
        let keys: Vec<Value> = serde_json::from_str(&record.key)?;
        if keys.len() != kind.keys.len() {
            return Ok(true); // Malformed; nothing sensible to do but drop it.
        }
        let filter = kind.keys.iter().enumerate().map(|(i, k)| format!("{k} = ?{}", i + 1)).collect::<Vec<_>>().join(" AND ");
        let Some(data) = &record.data else {
            let sql = format!("DELETE FROM {} WHERE {filter}", kind.table);
            self.conn.execute(&sql, params_from_iter(keys.iter().map(to_sql)))?;
            return Ok(true);
        };
        // Only columns this TBV knows, so a newer device's extras are ignored.
        let present: Vec<&str> = kind.cols.iter().copied().filter(|c| data.contains_key(*c)).collect();
        let mut values: Vec<SqlValue> = keys.iter().map(to_sql).collect();
        values.extend(present.iter().map(|c| to_sql(&data[*c])));
        let outcome = if kind.creates {
            let columns: Vec<&str> = kind.keys.iter().chain(&present).copied().collect();
            let slots = (1..=columns.len()).map(|i| format!("?{i}")).collect::<Vec<_>>().join(", ");
            let updates = present.iter().map(|c| format!("{c} = excluded.{c}")).collect::<Vec<_>>();
            let on_conflict = if updates.is_empty() {
                "DO NOTHING".to_string()
            } else {
                format!("DO UPDATE SET {}", updates.join(", "))
            };
            let sql = format!(
                "INSERT INTO {} ({}) VALUES ({slots}) ON CONFLICT({}) {on_conflict}",
                kind.table,
                columns.join(", "),
                kind.keys.join(", ")
            );
            self.conn.execute(&sql, params_from_iter(values)).map(|_| true)
        } else {
            if present.is_empty() {
                return Ok(true);
            }
            let sets = present.iter().enumerate().map(|(i, c)| format!("{c} = ?{}", kind.keys.len() + i + 1)).collect::<Vec<_>>();
            let sql = format!("UPDATE {} SET {} WHERE {filter}", kind.table, sets.join(", "));
            self.conn.execute(&sql, params_from_iter(values)).map(|n| n > 0)
        };
        match outcome {
            Ok(done) => Ok(done),
            Err(e) if is_missing_parent(&e) => Ok(false),
            Err(e) => Err(e.into()),
        }
    }

    /// Tries the records that were waiting for something to arrive.
    fn retry_waiting(&self, options: &SyncOptions) -> Result<u32> {
        let mut applied = 0;
        loop {
            let waiting = self
                .conn
                .prepare("SELECT record, lane FROM sync_waiting")?
                .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            let mut progress = false;
            for (json, lane) in waiting {
                let Ok(record) = serde_json::from_str::<Record>(&json) else { continue };
                self.conn.execute("DELETE FROM sync_waiting WHERE kind = ?1 AND key = ?2", params![record.kind, record.key])?;
                if let Merge::Applied = self.merge(&record, options, Lane::from_name(&lane))? {
                    applied += 1;
                    progress = true;
                }
            }
            if !progress {
                return Ok(applied);
            }
        }
    }

    pub fn sync_conflicts(&self) -> Result<Vec<SyncConflict>> {
        let rows = self
            .conn
            .prepare("SELECT remote FROM sync_conflicts ORDER BY found_at")?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let mut out = Vec::new();
        for json in rows {
            let Ok(remote) = serde_json::from_str::<Record>(&json) else { continue };
            let Some(kind) = kind_named(&remote.kind) else { continue };
            let here = self.snapshot(kind, &remote.key)?;
            out.push(SyncConflict {
                what: self.describe(kind, &remote, here.as_ref())?,
                here: summarize(kind, here.as_ref()),
                cloud: summarize(kind, remote.data.as_ref()),
                cloud_changed_at: remote.changed_at.clone(),
                kind: remote.kind,
                key: remote.key,
            });
        }
        Ok(out)
    }

    /// Settles a conflict the user was asked about.
    pub fn resolve_sync_conflict(&self, kind: &str, key: &str, keep_cloud: bool) -> Result<()> {
        let remote: Option<(String, String)> = self
            .conn
            .query_row("SELECT remote, lane FROM sync_conflicts WHERE kind = ?1 AND key = ?2", params![kind, key], |r| {
                Ok((r.get(0)?, r.get(1)?))
            })
            .optional()?;
        let Some((remote, lane)) = remote.and_then(|(r, lane)| Some((serde_json::from_str::<Record>(&r).ok()?, lane))) else {
            return Ok(());
        };
        self.conn.execute("DELETE FROM sync_conflicts WHERE kind = ?1 AND key = ?2", params![kind, key])?;
        if keep_cloud {
            let options = SyncOptions { conflicts: ConflictRule::Cloud, ..self.sync_options()? };
            self.lane_apply(&[remote], &options, Lane::from_name(&lane))?;
        } else {
            self.stamp(&remote, after(&remote.changed_at), false)?;
        }
        Ok(())
    }

    fn book_title(&self, id: Option<&Value>) -> Result<Option<String>> {
        let Some(Value::String(id)) = id else { return Ok(None) };
        Ok(self.conn.query_row("SELECT title FROM books WHERE id = ?1", params![id], |r| r.get(0)).optional()?)
    }

    fn describe(&self, kind: &Kind, record: &Record, here: Option<&Map<String, Value>>) -> Result<String> {
        let data = record.data.as_ref().or(here);
        let key: Vec<Value> = serde_json::from_str(&record.key).unwrap_or_default();
        let field = |name: &str| data.and_then(|d| d.get(name)).and_then(Value::as_str).map(str::to_string);
        let book = |id: Option<&Value>| -> Result<String> {
            Ok(self.book_title(id)?.map(|t| format!(" in {t}")).unwrap_or_default())
        };
        Ok(match kind.name {
            "book" => format!("Details of {}", field("title").unwrap_or_else(|| "a book".into())),
            "book_progress" => format!("Reading progress{}", book(key.first())?),
            "book_status" => format!("Reading status{}", book(key.first())?),
            "book_shelves" => format!("Favourite and To be read{}", book(key.first())?),
            "book_phone" => format!("Whether the phone has it{}", book(key.first())?),
            "book_same" => format!("Copies kept together{}", book(key.first())?),
            "book_pin" => format!("Pinned to the top of the Archive{}", book(key.first())?),
            "book_audio_type" => format!("Whether it's an audiobook, podcast or music{}", book(key.first())?),
            "archive_series_pin" => format!("The pinned series {}", field("label").unwrap_or_else(|| key.first().and_then(Value::as_str).unwrap_or_default().to_string())),
            "resonance_series_pin" => format!("The pinned Resonance series {}", field("label").unwrap_or_else(|| key.first().and_then(Value::as_str).unwrap_or_default().to_string())),
            "series_favourite" => format!("The favourite series {}", field("label").unwrap_or_else(|| key.first().and_then(Value::as_str).unwrap_or_default().to_string())),
            "top_favourite" => format!("Top five: {}", field("label").unwrap_or_else(|| key.first().and_then(Value::as_str).unwrap_or_default().to_string())),
            "annotation_mark" | "personal_note_mark" => "A note's pin and tags".into(),
            "personal_note_project" => "Which of your books a note belongs to".into(),
            "override" => format!("A corrected detail{}", book(key.first())?),
            "fetched" => format!("A detail found online{}", book(key.first())?),
            "audiobook" => format!("Chapters and narrators{}", book(key.first())?),
            "collection" => format!("The collection {}", field("name").unwrap_or_default()),
            "collection_book" => format!("A book's place in a collection{}", book(key.get(1))?),
            "annotation" => format!("A note or highlight{}", book(data.and_then(|d| d.get("book_id")))?),
            "book_tag" => format!("The tag {}{}", key.get(1).and_then(Value::as_str).unwrap_or_default(), book(key.first())?),
            "profile" => "Your name and profile picture".into(),
            "friend_code" => "Your Signet".into(),
            "reading_goal" => "Your reading goal".into(),
            "kept_list" => kept_list_name(&record.key).into(),
            "friend" => format!("The Signet {}", key.first().and_then(Value::as_str).unwrap_or_default()),
            "bookmark" => format!("The bookmark {}", field("title").unwrap_or_default()),
            "bookmark_folder" => format!("The bookmark folder {}", field("name").unwrap_or_default()),
            "quick_link" => format!("The Quick Link {}", field("title").unwrap_or_default()),
            "sanctum_link" => format!("The Sanctum link {}", field("title").unwrap_or_default()),
            "book_cover" => format!("One of the covers{}", book(data.and_then(|d| d.get("book_id")))?),
            "omnibus_part" => format!("Book {} inside{}", key.get(1).and_then(Value::as_str).unwrap_or_default(), book(key.first())?),
            "omnibus_part_rating" => format!("Rating of book {}{}", key.get(1).and_then(Value::as_str).unwrap_or_default(), book(key.first())?),
            "custom_theme" => format!("The theme {}", field("name").unwrap_or_default()),
            "alike_ignored" => format!("The ignored Find alike group {}", field("name").unwrap_or_default()),
            "book_translation" => format!("Part of a translation{}", book(key.first())?),
            "suggestion" => format!("A suggested change: {}", field("now").unwrap_or_default()),
            "browser_history" => format!("A page in Discover's history: {}", field("title").filter(|t| !t.is_empty()).or_else(|| field("url")).unwrap_or_default()),
            "browser_device_tabs" => "The Discover tabs open on a device".into(),
            "browser_session" => format!("The Discover session {}", field("name").unwrap_or_default()),
            "series" => format!("The missing books of {}", field("name").unwrap_or_default()),
            "read_along" => format!("Immersion timing{}", book(key.first())?),
            "read_along_piece" => format!("Convergence progress{}", book(key.first())?),
            "read_along_queue" => format!("Its place in the Convergence Queue{}", book(key.first())?),
            "read_along_holder" => format!("Convergence Devices{}", book(key.get(1))?),
            "device" => format!("The name of {}", field("name").unwrap_or_default()),
            "book_holder" => format!("Location{}", book(key.get(1))?),
            "writing_draft" => "A draft of a book in Scribe".into(),
            "writing_provenance" => "The signed record of where a Scribe book came from".into(),
            "kindle_purchase" => format!("The Kindle purchase {}", field("title").unwrap_or_default()),
            "kobo_item" => format!("The Kobo book {}", field("title").unwrap_or_default()),
            "author_name" => "An author's name".into(),
            "locked_book" => "A book locked by Adobe".into(),
            "reading_history" => format!("A book in your reading history: {}", field("title").unwrap_or_default()),
            _ => format!("The note {}", field("title").filter(|t| !t.is_empty()).unwrap_or_else(|| "without a title".into())),
        })
    }

    /// Every file this device keeps in the cloud (covers, book files and
    /// collection pictures when those are synced), as (cloud path, file).
    /// With `covers_follow_files` a cover only goes with its book's file.
    pub(crate) fn files_kept(&self, options: &SyncOptions, covers_follow_files: bool) -> Result<Vec<(String, PathBuf)>> {
        let mut wanted = Vec::new();
        let rows = self
            .conn
            .prepare(
                "SELECT b.id, b.format, lf.path, lf.cover_path, b.phone_wanted OR b.phone_has
                 FROM books b JOIN local_files lf ON lf.book_id = b.id
                 WHERE b.deleted_at IS NULL",
            )?
            .query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?, r.get::<_, Option<String>>(3)?, r.get::<_, bool>(4)?))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        // The phone's place, when only chosen books go there.
        let chosen_only = covers_follow_files && options.phone_chosen_only;
        for (id, format, path, cover, for_phone) in rows {
            let hex = book_id_hex(&id);
            // Books chosen for the phone go whatever the file switches say.
            let wanted_here = if chosen_only || (covers_follow_files && for_phone) {
                for_phone
            } else if crate::audio::is_audio(&format) {
                options.audio_files
            } else {
                options.book_files
            };
            if let Some(cover) = cover.filter(|_| !covers_follow_files || (wanted_here && path.is_some())) {
                let extension = Path::new(&cover).extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
                wanted.push((format!("covers/{hex}.{extension}"), PathBuf::from(cover)));
            }
            if wanted_here {
                if let Some(path) = path {
                    wanted.push((crate::ids::cloud_book_path(&id, &format), PathBuf::from(path)));
                }
            }
        }
        if let Some(name) = self.avatar_name()? {
            wanted.push((format!("pictures/{name}"), self.paths.profile_dir.join(name)));
        }
        let mut sources = Vec::new();
        if options.collections {
            sources.push("SELECT picture FROM collections WHERE deleted_at IS NULL");
        }
        // Sanctum's Quick links sync with the library, their pictures too.
        sources.push("SELECT picture FROM sanctum_links WHERE deleted_at IS NULL");
        // And a book's covers (variants, and those of the books inside an omnibus).
        sources.push("SELECT picture FROM book_covers WHERE deleted_at IS NULL");
        // Covers of books being written travel with notes, and so do the
        // originals Scribe books were imported from.
        if options.notes {
            sources.push("SELECT cover AS picture FROM writing_projects WHERE deleted_at IS NULL");
            wanted.extend(self.originals_kept()?);
            // And the sounds kept with poems.
            wanted.extend(self.sounds_kept()?);
        }
        if !sources.is_empty() {
            let pictures = self
                .conn
                .prepare(&format!("SELECT DISTINCT picture FROM ({}) WHERE picture LIKE 'picture:%'", sources.join(" UNION ALL ")))?
                .query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for picture in pictures {
                let name = picture.trim_start_matches("picture:");
                wanted.push((format!("pictures/{name}"), self.paths.pictures_dir.join(name)));
            }
        }
        Ok(wanted)
    }

    /// Books this device has that the cloud doesn't, as (cloud path, file).
    fn files_to_send(&self, options: &SyncOptions, lane: Lane, covers_follow_files: bool) -> Result<Vec<(String, PathBuf)>> {
        if covers_follow_files {
            // Covers sent full-size before they went phone-sized are sent again, once.
            let key = format!("sync.small_covers.{}", lane.files_table());
            if self.setting(&key)?.is_none() {
                self.conn.execute(&format!("DELETE FROM {} WHERE path LIKE 'covers/%'", lane.files_table()), [])?;
                self.set_setting(&key, "1")?;
            }
        }
        let retry_after = (Utc::now() - Duration::hours(RETRY_FILE_HOURS)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let wanted = self.files_kept(options, covers_follow_files)?;
        let mut out = Vec::new();
        let sql = format!("SELECT uploaded_at, failed_at, error, confirmed_how FROM {} WHERE path = ?1", lane.files_table());
        for (remote, file) in wanted {
            let done: Option<SentRow> =
                self.conn.query_row(&sql, params![remote], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))).optional()?;
            let due = match done {
                None => true,
                // The place's copy was found not to be the book: sent again over it.
                Some((.., Some(how))) if how == "wrong" => true,
                Some((Some(_), ..)) => false,
                // Turned away as too big before big files went to Supabase in pieces: try now.
                Some((None, _, Some(error), _)) if error == "too big for this Supabase plan's file size limit" => true,
                Some((None, failed, ..)) => failed.is_none_or(|f| f < retry_after),
            };
            if due && file.exists() {
                out.push((remote, file));
            }
        }
        Ok(out)
    }

    /// Books chosen for the phone whose file isn't on this computer and
    /// hasn't reached the phone's place (`lane`): copied there from the other.
    pub(crate) fn phone_relays(&self, lane: Lane) -> Result<Vec<Relay>> {
        let rows = self
            .conn
            .prepare(
                "SELECT b.id, b.format, lf.cover_path FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id
                 WHERE b.deleted_at IS NULL AND b.phone_wanted AND lf.path IS NULL",
            )?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Option<String>>(2)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let retry_after = (Utc::now() - Duration::hours(RETRY_FILE_HOURS)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let sql = format!("SELECT uploaded_at, failed_at FROM {} WHERE path = ?1", lane.files_table());
        // Some(true): to send now; Some(false): already there; None: failed lately, tried again later.
        let state = |path: &str| -> Result<Option<bool>> {
            let done: Option<(Option<String>, Option<String>)> = self.conn.query_row(&sql, params![path], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            Ok(match done {
                None => Some(true),
                Some((Some(_), _)) => Some(false),
                Some((None, failed)) => failed.is_none_or(|f| f < retry_after).then_some(true),
            })
        };
        let due = |path: &str| -> Result<bool> { Ok(state(path)? == Some(true)) };
        let mut out = Vec::new();
        for (book_id, format, cover) in rows {
            let hex = book_id_hex(&book_id);
            let path = crate::ids::cloud_book_path(&book_id, &format);
            let Some(send_book) = state(&path)? else { continue };
            let cover = cover.map(PathBuf::from).map(|c| {
                let extension = c.extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_default();
                (format!("covers/{hex}.{extension}"), c)
            });
            let cover = match cover {
                Some((cloud, local)) if due(&cloud)? => Some((cloud, local)),
                _ => None,
            };
            // A book already there still gets its cover if that didn't make it.
            if send_book || cover.is_some() {
                out.push(Relay { book_id, path, send_book, cover });
            }
        }
        Ok(out)
    }

    /// Book files this computer doesn't have that haven't reached `lane`
    /// (a folder place, such as iCloud Drive): copied there from the other
    /// place, so the folder holds every book. Follows that place's book and
    /// audiobook file switches.
    pub(crate) fn folder_gaps(&self, lane: Lane, options: &SyncOptions) -> Result<Vec<Relay>> {
        let rows = self
            .conn
            .prepare(
                "SELECT b.id, b.format FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id
                 WHERE b.deleted_at IS NULL AND lf.path IS NULL",
            )?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        let retry_after = (Utc::now() - Duration::hours(RETRY_FILE_HOURS)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let sql = format!("SELECT uploaded_at, failed_at FROM {} WHERE path = ?1", lane.files_table());
        let mut out = Vec::new();
        for (book_id, format) in rows {
            let wanted = if crate::audio::is_audio(&format) { options.audio_files } else { options.book_files };
            if !wanted {
                continue;
            }
            let path = crate::ids::cloud_book_path(&book_id, &format);
            let done: Option<(Option<String>, Option<String>)> = self.conn.query_row(&sql, params![path], |r| Ok((r.get(0)?, r.get(1)?))).optional()?;
            let due = match done {
                None => true,
                Some((Some(_), _)) => false,
                Some((None, failed)) => failed.is_none_or(|f| f < retry_after),
            };
            if due {
                out.push(Relay { book_id, path, send_book: true, cover: None });
            }
        }
        Ok(out)
    }

    fn file_sent(&self, remote: &str, error: Option<&str>) -> Result<()> {
        self.lane_file_sent(remote, error, Lane::Main)
    }

    fn lane_file_sent(&self, remote: &str, error: Option<&str>, lane: Lane) -> Result<()> {
        let now = now_utc();
        self.conn.execute(
            &format!("INSERT OR REPLACE INTO {} (path, uploaded_at, failed_at, error) VALUES (?1, ?2, ?3, ?4)", lane.files_table()),
            params![remote, error.is_none().then(|| now.clone()), error.map(|_| now.clone()), error],
        )?;
        Ok(())
    }

    /// Whether the place's copy of `remote` is known not to be the book.
    pub(crate) fn lane_file_wrong(&self, remote: &str, lane: Lane) -> Result<bool> {
        let sql = format!("SELECT EXISTS (SELECT 1 FROM {} WHERE path = ?1 AND confirmed_how = 'wrong')", lane.files_table());
        Ok(self.conn.query_row(&sql, params![remote], |r| r.get(0))?)
    }

    /// The place's copy turned out not to be the book (its fingerprint): it
    /// stops counting as confirmed, and neither a listing nor a cloud app's
    /// word confirms it again until it's sent again or a good copy is fetched.
    pub(crate) fn lane_file_differs(&self, remote: &str, lane: Lane) -> Result<()> {
        self.conn.execute(
            &format!("UPDATE {} SET confirmed_at = NULL, confirmed_how = 'wrong' WHERE path = ?1", lane.files_table()),
            params![remote],
        )?;
        Ok(())
    }

    /// A book file was fetched from `lane`'s place. From a service, that
    /// confirms the place has it. A synced folder's file may only be a copy
    /// on this computer, so its cloud app is asked as for any other.
    fn lane_file_fetched(&self, remote: &str, lane: Lane) -> Result<()> {
        self.lane_file_sent(remote, None, lane)?;
        if !matches!(self.lane_place(lane)?, Some(Provider::Folder { .. })) {
            self.conn.execute(
                &format!("UPDATE {} SET confirmed_at = uploaded_at, confirmed_how = 'fetched' WHERE path = ?1", lane.files_table()),
                params![remote],
            )?;
        }
        Ok(())
    }

    /// Collection pictures named in records that aren't on this device yet.
    fn pictures_to_fetch(&self) -> Result<Vec<(String, PathBuf)>> {
        let pictures = self
            .conn
            .prepare(
                "SELECT DISTINCT picture FROM collections WHERE deleted_at IS NULL AND picture LIKE 'picture:%'
                 UNION SELECT cover FROM writing_projects WHERE deleted_at IS NULL AND cover LIKE 'picture:%'",
            )?
            .query_map([], |r| r.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(pictures
            .iter()
            .map(|p| p.trim_start_matches("picture:"))
            .filter(|name| !name.contains(['/', '\\']) && !name.starts_with('.'))
            .map(|name| (format!("pictures/{name}"), self.paths.pictures_dir.join(name)))
            .filter(|(_, file)| !file.exists())
            .collect())
    }

    /// Books with no cover here, by their cover's file name stem (the hash).
    fn books_without_covers(&self) -> Result<Vec<(String, String)>> {
        let rows = self
            .conn
            .prepare(
                "SELECT b.id, lf.cover_path FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id
                 WHERE b.deleted_at IS NULL",
            )?
            .query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .filter(|(_, cover)| cover.as_ref().is_none_or(|c| !Path::new(c).exists()))
            .map(|(id, _)| (book_id_hex(&id).to_string(), id))
            .collect())
    }

    fn set_cover(&self, book_id: &str, cover: &Path) -> Result<()> {
        self.conn.execute(
            "INSERT INTO local_files (book_id, path, cover_path) VALUES (?1, NULL, ?2)
             ON CONFLICT(book_id) DO UPDATE SET cover_path = excluded.cover_path",
            params![book_id, cover.display().to_string()],
        )?;
        Ok(())
    }

    /// Queues a deleted book's file and cover to be erased from the cloud.
    pub(crate) fn erase_from_cloud(&self, book_id: &str) -> Result<()> {
        let found: Option<(String, Option<String>)> = self
            .conn
            .query_row(
                "SELECT b.format, lf.cover_path FROM books b LEFT JOIN local_files lf ON lf.book_id = b.id WHERE b.id = ?1",
                params![book_id],
                |r| Ok((r.get(0)?, r.get(1)?)),
            )
            .optional()?;
        let Some((format, cover)) = found else { return Ok(()) };
        let hex = book_id_hex(book_id);
        // Under its name from before 0.107 too, in case it hasn't been renamed.
        let mut gone = vec![crate::ids::cloud_book_path(book_id, &format), format!("books/{hex}.{format}")];
        // The cover's name in the cloud follows the picture's own type.
        match cover.as_deref().and_then(|c| Path::new(c).extension()) {
            Some(extension) => gone.push(format!("covers/{hex}.{}", extension.to_string_lossy())),
            None => gone.extend(["jpg", "png", "webp"].map(|e| format!("covers/{hex}.{e}"))),
        }
        let lanes: &[Lane] = if self.sync_also()?.is_some() { &[Lane::Main, Lane::Also] } else { &[Lane::Main] };
        for &lane in lanes {
            let mut paths = self.files_to_erase(lane)?;
            paths.extend(gone.iter().cloned());
            paths.sort();
            paths.dedup();
            self.put_setting(lane.erase_key(), Some(&serde_json::to_string(&paths)?))?;
        }
        Ok(())
    }

    /// A book's cover changed on this computer (from `old` to `new`, local
    /// files): the new one goes up again, and a copy under another name is
    /// erased from the cloud.
    pub(crate) fn cover_changed(&self, book_id: &str, old: Option<&str>, new: Option<&str>) -> Result<()> {
        // Synced like any detail, so devices that already have a cover fetch it again.
        let now = now_utc();
        self.conn.execute(
            "INSERT INTO metadata_fetched (book_id, field, value, source, updated_at) VALUES (?1, ?2, ?3, 'cover', ?3)
             ON CONFLICT(book_id, field) DO UPDATE SET value = excluded.value, source = excluded.source, updated_at = excluded.updated_at",
            params![book_id, COVER_REV, now],
        )?;
        let hex = book_id_hex(book_id);
        let cloud = |file: Option<&str>| file.and_then(|f| Path::new(f).extension()).map(|e| format!("covers/{hex}.{}", e.to_string_lossy()));
        let (old, new) = (cloud(old), cloud(new));
        let lanes: &[Lane] = if self.sync_also()?.is_some() { &[Lane::Main, Lane::Also] } else { &[Lane::Main] };
        for &lane in lanes {
            self.conn.execute(&format!("DELETE FROM {} WHERE path LIKE ?1", lane.files_table()), params![format!("covers/{hex}.%")])?;
            if let Some(old) = old.as_ref().filter(|o| Some(*o) != new.as_ref()) {
                let mut paths = self.files_to_erase(lane)?;
                if !paths.contains(old) {
                    paths.push(old.clone());
                    self.put_setting(lane.erase_key(), Some(&serde_json::to_string(&paths)?))?;
                }
            }
        }
        Ok(())
    }

    fn covers_stale(&self) -> Result<Vec<String>> {
        Ok(self.setting(COVERS_STALE)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    fn cover_stale(&self, book_id: &str, stale: bool) -> Result<()> {
        let mut books = self.covers_stale()?;
        let had = books.iter().any(|b| b == book_id);
        if stale == had {
            return Ok(());
        }
        if stale {
            books.push(book_id.to_string());
        } else {
            books.retain(|b| b != book_id);
        }
        let saved = if books.is_empty() { None } else { Some(serde_json::to_string(&books)?) };
        self.put_setting(COVERS_STALE, saved.as_deref())
    }

    /// Books whose cover another device replaced and that have one here, by
    /// hash, with the cover to replace.
    fn stale_covers(&self) -> Result<Vec<(String, String, PathBuf)>> {
        let mut out = Vec::new();
        for book_id in self.covers_stale()? {
            let cover: Option<String> = self
                .conn
                .query_row("SELECT cover_path FROM local_files WHERE book_id = ?1", params![book_id], |r| r.get(0))
                .optional()?
                .flatten();
            match cover.filter(|c| Path::new(c).exists()) {
                Some(cover) => out.push((book_id_hex(&book_id).to_string(), book_id, PathBuf::from(cover))),
                // No cover here: the usual fetch of missing covers brings it.
                None => self.cover_stale(&book_id, false)?,
            }
        }
        Ok(out)
    }

    pub(crate) fn files_to_erase(&self, lane: Lane) -> Result<Vec<String>> {
        Ok(self.setting(lane.erase_key())?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    /// Erases files from the cloud (every sync place) at the next sync.
    pub(crate) fn erase_files_from_cloud(&self, gone: &[String]) -> Result<()> {
        let lanes: &[Lane] = if self.sync_also()?.is_some() { &[Lane::Main, Lane::Also] } else { &[Lane::Main] };
        for &lane in lanes {
            let mut paths = self.files_to_erase(lane)?;
            paths.extend(gone.iter().cloned());
            paths.sort();
            paths.dedup();
            self.put_setting(lane.erase_key(), Some(&serde_json::to_string(&paths)?))?;
        }
        Ok(())
    }

    /// Forgets erased files, so the same book imported again goes up afresh.
    fn files_erased(&self, done: &[String], lane: Lane) -> Result<()> {
        for path in done {
            self.conn.execute(&format!("DELETE FROM {} WHERE path = ?1", lane.files_table()), params![path])?;
        }
        let left: Vec<String> = self.files_to_erase(lane)?.into_iter().filter(|p| !done.contains(p)).collect();
        let left = if left.is_empty() { None } else { Some(serde_json::to_string(&left)?) };
        self.put_setting(lane.erase_key(), left.as_deref())
    }

    /// A cloud file in words, for the Sync activity page: "Dracula", "The
    /// cover of Dracula", "A collection picture".
    pub fn file_named(&self, path: &str) -> String {
        let hex = |rest: &str| crate::ids::book_key(rest.split('.').next().unwrap_or_default()).to_string();
        let title = |hex: String| -> Option<String> {
            self.conn
                .query_row("SELECT title FROM books WHERE substr(id, 1, ?2) = ?1", params![format!("sha256:{hex}"), 7 + hex.len()], |r| r.get(0))
                .optional()
                .ok()
                .flatten()
        };
        if let Some(rest) = path.strip_prefix("books/") {
            return title(hex(rest)).unwrap_or_else(|| "A book".into());
        }
        if let Some(rest) = path.strip_prefix("covers/") {
            return title(hex(rest)).map(|t| format!("The cover of {t}")).unwrap_or_else(|| "A cover".into());
        }
        if path.starts_with("pictures/avatar-") {
            return "Your profile picture".into();
        }
        if path.starts_with("pictures/") {
            return "A collection picture".into();
        }
        if path.starts_with(crate::provenance::ORIGINALS) {
            return "The original of a Scribe book".into();
        }
        if path.starts_with(crate::writing_sounds::SOUNDS) {
            return "A poem's sound".into();
        }
        path.to_string()
    }

    /// This device's own file of the book a cloud path is for, if it has it.
    pub(crate) fn book_file_for_cloud(&self, path: &str) -> Result<Option<PathBuf>> {
        let key = cloud_file_key(path);
        let Some((stem, _)) = key.rsplit_once('.') else { return Ok(None) };
        let found: Option<String> = self
            .conn
            .query_row(
                "SELECT lf.path FROM books b JOIN local_files lf ON lf.book_id = b.id
                 WHERE b.deleted_at IS NULL AND substr(b.id, 8, 16) = ?1 AND lf.path IS NOT NULL",
                params![stem],
                |r| r.get(0),
            )
            .optional()?;
        Ok(found.map(PathBuf::from).filter(|p| p.is_file()))
    }

    /// Where a book's file is kept in the cloud, if this device knows the book.
    pub fn cloud_book_path(&self, book_id: &str) -> Result<Option<String>> {
        let format: Option<String> = self
            .conn
            .query_row("SELECT format FROM books WHERE id = ?1 AND deleted_at IS NULL", params![book_id], |r| r.get(0))
            .optional()?;
        Ok(format.map(|f| crate::ids::cloud_book_path(book_id, &f)))
    }

    /// Books added on a phone whose file isn't on this computer yet. Ones
    /// that are here already are marked collected on the way.
    pub(crate) fn books_from_phone(&self) -> Result<Vec<String>> {
        let mut stmt = self.conn.prepare("SELECT id FROM books WHERE from_phone AND deleted_at IS NULL")?;
        let ids = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
        let mut waiting = Vec::new();
        for id in ids {
            // Already here (imported on this computer too): nothing to fetch.
            if self.has_local_file(&id)? {
                self.collected_from_phone(&id)?;
            } else {
                waiting.push(id);
            }
        }
        Ok(waiting)
    }

    /// A book added on a phone is on this computer now.
    pub(crate) fn collected_from_phone(&self, book_id: &str) -> Result<()> {
        self.conn.execute("UPDATE books SET from_phone = 0 WHERE id = ?1", params![book_id])?;
        Ok(())
    }

    /// Chooses books to be sent to the phone (when only chosen ones are),
    /// or stops choosing them.
    pub fn set_phone_wanted(&self, book_ids: &[String], wanted: bool) -> Result<()> {
        for id in book_ids {
            self.conn.execute("UPDATE books SET phone_wanted = ?2 WHERE id = ?1 AND phone_wanted IS NOT ?2", params![id, wanted])?;
        }
        Ok(())
    }

    /// A temporary file in the library folder to download into.
    pub fn download_target(&self, book_id: &str) -> PathBuf {
        self.paths.books_dir.join(format!(".{}.download", book_id_hex(book_id)))
    }

    /// Adopts a book file fetched from the cloud, then removes the download.
    pub fn adopt_download(&mut self, book_id: &str, download: &Path, format: &str) -> Result<()> {
        // Its fingerprint is checked before anything is added (sync step 3), so
        // a wrong file never reaches the library as some other book.
        if crate::ids::book_id_for_file(download)? != book_id {
            let _ = fs::remove_file(download);
            return Err(Error::Unsuitable(WRONG_FILE.into()));
        }
        let named = download.with_extension(format);
        fs::rename(download, &named)?;
        let result = self.import_download(&named);
        let _ = fs::remove_file(&named);
        match Some(result) {
            Some(ImportResult::AlreadyInLibrary { book_id: got, .. } | ImportResult::Imported { book_id: got, .. }) if got == book_id => Ok(()),
            Some(ImportResult::Failed { reason, .. }) => Err(Error::Unsuitable(reason)),
            _ => Err(Error::Unsuitable(WRONG_FILE.into())),
        }
    }
}

enum Merge {
    Applied,
    Kept,
    Conflict,
}

/// A short, readable account of a record for the conflict list.
fn summarize(kind: &Kind, data: Option<&Map<String, Value>>) -> String {
    let Some(data) = data else { return "Deleted".into() };
    let text = |name: &str| data.get(name).and_then(Value::as_str).unwrap_or_default().to_string();
    let deleted = ["deleted_at", "removed_at"].iter().any(|c| data.get(*c).is_some_and(|v| !v.is_null()));
    if deleted {
        return "Deleted".into();
    }
    let short = |s: String| {
        let s = s.trim().replace('\n', " ");
        if s.chars().count() > 80 {
            format!("{}…", s.chars().take(80).collect::<String>())
        } else {
            s
        }
    };
    match kind.name {
        "book_progress" => {
            let pct = data.get("total_progression").and_then(Value::as_f64).map(|p| format!(", {:.0}% through", p * 100.0));
            let status = match text("status").as_str() {
                "read" => "Finished",
                "in_progress" => "In progress",
                "dropped" => "Dropped",
                _ => "Unread",
            };
            format!("{status}{}", pct.unwrap_or_default())
        }
        "book_shelves" => {
            let on = |name: &str| data.get(name).and_then(Value::as_i64) == Some(1);
            match (on("favorite"), on("want_to_read")) {
                (true, true) => "Favourite, Queue Shelf".into(),
                (true, false) => "Favourite".into(),
                (false, true) => "Queue Shelf".into(),
                (false, false) => "Neither".into(),
            }
        }
        "book_phone" => {
            let on = |name: &str| data.get(name).and_then(Value::as_i64) == Some(1);
            if on("from_phone") {
                "Added on the phone".into()
            } else if on("phone_has") {
                "Downloaded on the phone".into()
            } else if on("phone_wanted") {
                "Chosen for the phone".into()
            } else {
                "Not on the phone".into()
            }
        }
        "book_same" => if text("same_as").is_empty() { "A book of its own".into() } else { "Kept with another copy".into() },
        "read_along_holder" => if data.get("held").and_then(Value::as_i64) == Some(1) { "Both halves downloaded".into() } else { "Not both downloaded".into() },
        "book_holder" => if data.get("held").and_then(Value::as_i64) == Some(1) { "Downloaded".into() } else { "Not downloaded".into() },
        "device" => short(text("name")),
        "read_along_queue" => if data.get("queued").and_then(Value::as_i64) == Some(0) { "Excluded from queue".into() } else { "Convergence queued".into() },
        "book_hidden" => if text("hidden_at").is_empty() { "No longer hidden".into() } else { "Hidden".into() },
        "hidden_lock" => "Hidden collection password".into(),
        "book_pin" => if text("pinned_at").is_empty() { "Unpinned".into() } else { "Pinned to the top of the Archive".into() },
        "book_audio_type" => match text("audio_type").as_str() { "podcast" => "Podcast".into(), "music" => "Music".into(), "other" => "Other".into(), _ => "Audiobook".into() },
        "archive_series_pin" => if text("pinned_at").is_empty() { "Series unpinned".into() } else { "Series pinned".into() },
        "book_status" => match text("status").as_str() { "read" => "Finished".into(), "dropped" => "Dropped".into(), "in_progress" => "In progress".into(), _ => "Unread".into() },
        "resonance_series_pin" => if text("pinned_at").is_empty() { "Resonance series unpinned".into() } else { "Resonance series pinned".into() },
        "series_favourite" => if text("favourite_at").is_empty() { "Series taken out of favourites".into() } else { "Series added to favourites".into() },
        "top_favourite" => if text("top_at").is_empty() { "Taken out of the Top five".into() } else { "Added to the Top five".into() },
        "annotation_mark" | "personal_note_mark" => if text("pinned_at").is_empty() { "Not pinned".into() } else { "Pinned in Scribe".into() },
        "book" => short(text("title")),
        "override" | "fetched" => short(text("value")),
        "audiobook" => if data.get("ebook_id").and_then(|v| v.as_str()).is_some_and(|v| !v.is_empty()) { "Linked to its ebook".into() } else { "Chapters and narrators".into() },
        "collection" => short(text("name")),
        "collection_book" => "In the collection".into(),
        "book_tag" => if data.get("removed_at").is_some_and(|v| !v.is_null()) { "Tag taken off".into() } else { "Tagged".into() },
        "profile" if !text("name").is_empty() => short(text("name")),
        "profile" => if text("avatar").is_empty() { "No picture".into() } else { "A picture".into() },
        "friend_code" => short(text("code")),
        "reading_goal" => format!("{} a {}", data.get("books").map(|v| v.to_string()).unwrap_or_default(), text("period")),
        "friend" => if data.get("removed_at").is_some_and(|v| !v.is_null()) { "Friend removed".into() } else { "A friend".into() },
        "bookmark" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Bookmark removed".into() } else { short(text("url")) },
        "bookmark_folder" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Folder removed".into() } else { short(text("name")) },
        "quick_link" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Quick Link removed".into() } else { short(text("url")) },
        "sanctum_link" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Sanctum link removed".into() } else { short(text("target")) },
        "book_cover" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Cover removed".into() } else if text("chosen_at").is_empty() { short(text("label")) } else { format!("Showing {}", short(text("label"))) },
        "omnibus_part" => if text("done_at").is_empty() { "Not finished yet".into() } else { "Finished".into() },
        "omnibus_part_rating" => data.get("rating").and_then(Value::as_f64).map_or_else(|| "Not rated".into(), |n| format!("{n} of 5 stars")),
        "custom_theme" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Theme removed".into() } else { short(text("name")) },
        "alike_ignored" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Brought back".into() } else { short(text("name")) },
        "book_translation" => "Translated part".into(),
        "suggestion" => short(text("state")),
        "browser_history" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Taken off Discover's history".into() } else { short(text("url")) },
        "browser_session" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Session removed".into() } else { short(text("name")) },
        "browser_device_tabs" => {
            let open = serde_json::from_str::<Vec<Value>>(&text("tabs")).map(|t| t.len()).unwrap_or(0);
            format!("{open} {} open", if open == 1 { "tab" } else { "tabs" })
        }
        "series" => short(text("name")),
        "writing_draft" => format!("Draft {}", data.get("number").and_then(Value::as_i64).unwrap_or(1)),
        "kindle_purchase" => if text("dismissed_at").is_empty() { short(text("title")) } else { "Taken off the Kindle list".into() },
        "kobo_item" => short(text("title")),
        "author_name" => "Author's name".into(),
        "locked_book" => "Locked by Adobe".into(),
        "writing_provenance" => if text("event") == "duplicate" { "Duplicated".into() } else { "Imported, rights confirmed".into() },
        "reading_history" => if data.get("deleted_at").is_some_and(|v| !v.is_null()) { "Taken off".into() } else { short(text("title")) },
        "annotation" => short(if text("note").is_empty() { text("excerpt") } else { text("note") }),
        _ => short(text("body")),
    }
}

const OFFLINE_PREFIX: &str = "offline: ";

/// A `sync_clock` row (as `c`) the place hasn't been sent yet.
fn unsent(lane: Lane) -> &'static str {
    match lane {
        Lane::Main => "c.pushed = 0",
        Lane::Also => {
            "NOT EXISTS (SELECT 1 FROM sync_clock_also a WHERE a.kind = c.kind AND a.key = c.key AND a.changed_at = c.changed_at)"
        }
    }
}

/// One sync run: pull, merge, push, then files. The library is locked only
/// while reading or writing it, never while waiting on the network.
pub fn sync_once(library: &Mutex<Library>, remote: &mut dyn Remote) -> Result<SyncReport> {
    let epoch = library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()))?.sync_epoch;
    sync_once_since(library, remote, epoch)
}

/// As `sync_once`, for a remote opened when sync was at `epoch` (see
/// `Library::sync_epoch`). If sync has started over since, nothing is written.
pub fn sync_once_since(library: &Mutex<Library>, remote: &mut dyn Remote, epoch: u64) -> Result<SyncReport> {
    sync_both_since(library, remote, None, epoch)
}

/// As `sync_both_since`, when either place may be out of reach this time.
/// A place that couldn't be connected is left alone (its trouble was noted
/// when connecting); the result is the first place's when it ran, else the second's.
pub fn sync_lanes_since(
    library: &Mutex<Library>,
    main: Option<&mut dyn Remote>,
    also: Option<&mut dyn Remote>,
    epoch: u64,
) -> Result<SyncReport> {
    sync_watched(library, main, also, epoch, &|_| {})
}

/// As `sync_lanes_since`, telling `tell` what it's doing as it goes, for the
/// Sync activity page.
pub fn sync_watched(
    library: &Mutex<Library>,
    main: Option<&mut dyn Remote>,
    also: Option<&mut dyn Remote>,
    epoch: u64,
    tell: Tell,
) -> Result<SyncReport> {
    if main.is_none() && also.is_none() {
        return Ok(SyncReport::default());
    }
    run_lanes(library, main, also, epoch, tell, Depth::Full)
}

/// A light sync: only changes are received and sent, with none of the
/// checks of books, covers and pictures. For a reading place, a note, or
/// another device's news; a full sync still runs on its own schedule, on
/// Sync now, and whenever something waiting or arriving needs file work
/// (`SyncReport::needs_files`, `Library::sync_waiting_needs_files`).
pub fn sync_records_watched(
    library: &Mutex<Library>,
    main: Option<&mut dyn Remote>,
    also: Option<&mut dyn Remote>,
    epoch: u64,
    tell: Tell,
) -> Result<SyncReport> {
    if main.is_none() && also.is_none() {
        return Ok(SyncReport::default());
    }
    run_lanes(library, main, also, epoch, tell, Depth::Records)
}

/// How much a sync run does.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Depth {
    /// Records, then books, covers, pictures and the look at each place.
    Full,
    /// Records only.
    Records,
}

/// What a sync run is doing, as it happens.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SyncEvent {
    /// A place moved on to a new step.
    Step { lane: Lane, step: SyncStep },
    /// Changes so far this run, for one place.
    Records { lane: Lane, received: u32, sent: u32 },
    /// How many of this device's changes a place is about to be sent.
    ChangesPlanned { lane: Lane, count: u32 },
    /// Getting changes from a folder: the change file being read now, of all waiting.
    ChangeFiles { lane: Lane, done: u32, total: u32 },
    /// The files a place is about to send or fetch.
    FilesPlanned { lane: Lane, direction: Direction, count: u32, bytes: u64 },
    /// One file starting, or finished (`done`), or not sent (`problem`).
    File {
        lane: Lane,
        direction: Direction,
        path: String,
        /// What it is, in words: "Dracula" or "The cover of Dracula".
        what: String,
        bytes: u64,
        done: bool,
        problem: Option<String>,
    },
    /// One change received or sent, in words ("Reading place: Dracula").
    /// Only the first few of a page are named, so a first sync stays quick.
    Change { lane: Lane, direction: Direction, what: String },
    /// A place has finished, well or not.
    Finished { lane: Lane, problem: Option<String> },
    /// What a look at the place's books folder found, for the log (see
    /// `inventory`), or why the look didn't finish.
    Inventory { lane: Lane, note: String, problem: bool },
    /// Uploads to a place stopped for a while, or one file was skipped (sync
    /// step 4), for the log.
    Uploads { lane: Lane, note: String },
}

/// How many changes of each page Sync activity names.
const NAMED: usize = 40;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SyncStep {
    /// Fetching what other devices changed.
    Receiving,
    /// Sending what changed here.
    Sending,
    /// Book files, covers and pictures.
    Files,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Up,
    Down,
    Erase,
}

/// Hears `SyncEvent`s. Called with the library unlocked.
pub type Tell<'t> = &'t (dyn Fn(SyncEvent) + Sync);

/// One run with both places: what each has that this device doesn't comes
/// down first, then each is sent what it lacks, so a change made through
/// one (a phone on Supabase, say) reaches the other in the same run. A place
/// that can't be reached doesn't stop the other; each remembers its own
/// result. Returns the first place's, with what the second brought added.
pub fn sync_both_since(library: &Mutex<Library>, main: &mut dyn Remote, also: Option<&mut dyn Remote>, epoch: u64) -> Result<SyncReport> {
    run_lanes(library, Some(main), also, epoch, &|_| {}, Depth::Full)
}

fn run_lanes(library: &Mutex<Library>, main: Option<&mut dyn Remote>, also: Option<&mut dyn Remote>, epoch: u64, tell: Tell, depth: Depth) -> Result<SyncReport> {
    let take = || library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()));
    // Sync started over meanwhile (another service, or signed out): this
    // run's place is no longer the library's, so it writes nothing more.
    let lock = || {
        let library = take()?;
        if library.sync_epoch != epoch {
            return Err(Error::Superseded);
        }
        Ok(library)
    };
    let (main_outcome, also_outcome) = run_both(&lock, main, also, tell, depth);
    for (lane, outcome) in [(Lane::Main, &main_outcome), (Lane::Also, &also_outcome)] {
        if let Some(outcome) = outcome {
            let problem = outcome.as_ref().err().filter(|e| !matches!(e, Error::Superseded)).map(|e| e.to_string());
            tell(SyncEvent::Finished { lane, problem: problem.map(|p| p.trim_start_matches(OFFLINE_PREFIX).to_string()) });
        }
    }
    let superseded = |o: &Result<SyncReport>| matches!(o, Err(Error::Superseded));
    if main_outcome.as_ref().is_some_and(superseded) || also_outcome.as_ref().is_some_and(superseded) {
        return Ok(SyncReport::default());
    }
    match lock() {
        Err(Error::Superseded) => Ok(SyncReport::default()),
        Err(e) => Err(e),
        Ok(library) => {
            if let Some(outcome) = &main_outcome {
                library.record_result(outcome, Lane::Main)?;
            }
            if let Some(outcome) = &also_outcome {
                library.record_result(outcome, Lane::Also)?;
            }
            // A second place no longer synced with can't still be ahead (one
            // that couldn't be reached this time keeps its note).
            if library.sync_also()?.is_none() {
                library.set_behind(Lane::Also, &[])?;
            }
            // The bin empties only once this device has heard from every place:
            // a book restored on another device must come back here first,
            // never be deleted for good on top of the restoring.
            let fine = |o: &Option<Result<SyncReport>>| o.as_ref().is_none_or(|o| o.is_ok());
            if fine(&main_outcome) && fine(&also_outcome) {
                library.empty_bin()?;
            }
            // Books from elsewhere may be the other half of an audiobook here.
            let received = |o: &Option<Result<SyncReport>>| o.as_ref().is_some_and(|o| o.as_ref().is_ok_and(|r| r.received > 0));
            if received(&main_outcome) || received(&also_outcome) {
                let _ = library.auto_link_audiobooks();
            }
            let Some(main_outcome) = main_outcome else {
                return also_outcome.unwrap_or_else(|| Ok(SyncReport::default()));
            };
            let mut report = main_outcome?;
            if let Some(Ok(also)) = also_outcome {
                report.received += also.received;
                report.sent += also.sent;
                report.files_sent += also.files_sent;
                report.files_received += also.files_received;
                report.new_conflicts += also.new_conflicts;
                report.skipped_files.extend(also.skipped_files);
                report.needs_files |= also.needs_files;
            }
            Ok(report)
        }
    }
}

type Lock<'l, 'a> = &'l (dyn Fn() -> Result<std::sync::MutexGuard<'a, Library>> + Sync);

/// Runs a step for a place that hasn't failed yet in this run.
fn step(outcome: &mut Result<SyncReport>, work: impl FnOnce(&mut SyncReport) -> Result<()>) {
    if let Ok(report) = outcome {
        if let Err(e) = work(report) {
            *outcome = Err(e);
        }
    }
}

type Outcomes = (Option<Result<SyncReport>>, Option<Result<SyncReport>>);

fn run_both(lock: Lock, main: Option<&mut dyn Remote>, also: Option<&mut dyn Remote>, tell: Tell, depth: Depth) -> Outcomes {
    // Each place's books folder is listed once this run, then kept up to date.
    let mut main_listed = main.map(listed::Listed::new);
    let mut also_listed = also.map(listed::Listed::new);
    let mut main: Option<&mut dyn Remote> = main_listed.as_mut().map(|l| l as &mut dyn Remote);
    let mut also: Option<&mut dyn Remote> = also_listed.as_mut().map(|l| l as &mut dyn Remote);
    let options = match lock().and_then(|l| l.sync_options()) {
        Ok(options) => options,
        Err(e) => return (Some(Err(e)), None),
    };
    let also_options = options.for_lane(Lane::Also);
    let mut first = main.as_ref().map(|_| Ok(SyncReport::default()));
    let mut second = also.as_ref().map(|_| Ok(SyncReport::default()));
    let stopped = |a: &Option<Result<SyncReport>>, b: &Option<Result<SyncReport>>| {
        matches!(a, Some(Err(Error::Superseded))) || matches!(b, Some(Err(Error::Superseded)))
    };
    type Work = fn(Lock, Tell, &mut dyn Remote, &SyncOptions, Lane, &mut SyncReport) -> Result<()>;
    // Each step runs for both places at once, so a slow place (a big upload
    // to iCloud, say) never keeps the other waiting. Every place has received
    // before either sends, so a change made through one reaches the other in
    // the same run.
    let mut both = |work: Work, first: &mut Option<Result<SyncReport>>, second: &mut Option<Result<SyncReport>>| {
        let main = main.as_deref_mut().zip(first.as_mut());
        let also = also.as_deref_mut().zip(second.as_mut());
        match (main, also) {
            (Some((m, mo)), Some((a, ao))) => thread::scope(|scope| {
                let options = &options;
                let also_options = &also_options;
                scope.spawn(move || step(ao, |r| work(lock, tell, a, also_options, Lane::Also, r)));
                step(mo, |r| work(lock, tell, m, options, Lane::Main, r));
            }),
            (Some((m, mo)), None) => step(mo, |r| work(lock, tell, m, &options, Lane::Main, r)),
            (None, Some((a, ao))) => step(ao, |r| work(lock, tell, a, &also_options, Lane::Also, r)),
            (None, None) => {}
        }
    };

    both(pull, &mut first, &mut second);
    if stopped(&first, &second) {
        return (first, second);
    }
    if depth == Depth::Records {
        both(push_records, &mut first, &mut second);
        return (first, second);
    }
    both(push, &mut first, &mut second);
    if stopped(&first, &second) {
        return (first, second);
    }
    // Books added on a phone come down before either place's files are
    // sent, so the other place gets them in this same run.
    both(collect_from_phone, &mut first, &mut second);
    if stopped(&first, &second) {
        return (first, second);
    }
    both(files, &mut first, &mut second);
    if stopped(&first, &second) {
        return (first, second);
    }
    // Books chosen for the phone that are only in the other place go across
    // directly, without being kept on this computer. And the folder place
    // (iCloud Drive, say) gets every book file the other place has that it
    // hasn't, so it holds the whole library.
    if let (Some(m), Some(a)) = (main.as_deref_mut(), also.as_deref_mut()) {
        match (m.covers_follow_files(), a.covers_follow_files()) {
            (false, true) => {
                if let Some(outcome) = &mut second {
                    step(outcome, |r| relay_for_phone(lock, tell, m, a, Lane::Also, r));
                }
                if let Some(outcome) = &mut first {
                    step(outcome, |r| fill_folder(lock, tell, a, m, &options, Lane::Main, r));
                }
            }
            (true, false) => {
                if let Some(outcome) = &mut first {
                    step(outcome, |r| relay_for_phone(lock, tell, a, m, Lane::Main, r));
                }
                if let Some(outcome) = &mut second {
                    step(outcome, |r| fill_folder(lock, tell, m, a, &also_options, Lane::Also, r));
                }
            }
            _ => {}
        }
    }
    // Last, a look at what each place really holds (sync plan step 1): only
    // logged, and never a reason for the sync to fail.
    if let (Some(remote), Some(outcome)) = (main, first.as_mut()) {
        step(outcome, |r| inventory(lock, tell, remote, &options, Lane::Main, r));
    }
    if let (Some(remote), Some(outcome)) = (also, second.as_mut()) {
        step(outcome, |r| inventory(lock, tell, remote, &also_options, Lane::Also, r));
    }
    (first, second)
}

fn inventory(lock: Lock, tell: Tell, remote: &mut dyn Remote, _options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    match inventory::take(lock, remote, lane, report) {
        Some(Ok(found)) => tell(SyncEvent::Inventory { lane, note: found.note(), problem: false }),
        Some(Err(problem)) => tell(SyncEvent::Inventory { lane, note: problem, problem: true }),
        None => {}
    }
    match inventory::check_uploads(lock, lane) {
        Ok(Some(note)) => tell(SyncEvent::Inventory { lane, note, problem: false }),
        Ok(None) => {}
        Err(e) => tell(SyncEvent::Inventory { lane, note: format!("couldn't check uploads: {e}"), problem: true }),
    }
    Ok(())
}

/// Copies the files of books chosen for the phone from the other place to
/// the phone's (`lane`), for books whose file isn't on this computer. Each
/// passes through a temporary file that's removed straight after.
fn relay_for_phone(lock: Lock, tell: Tell, source: &mut dyn Remote, target: &mut dyn Remote, lane: Lane, report: &mut SyncReport) -> Result<()> {
    let wanted = lock()?.phone_relays(lane)?;
    relay(lock, tell, source, target, lane, wanted, report)
}

/// Copies to the folder place (`lane`) the book files this computer
/// doesn't have and the folder lacks, from the other place. Files the folder
/// has already are only noted, and ones neither place has are tried again
/// a day later.
fn fill_folder(lock: Lock, tell: Tell, source: &mut dyn Remote, target: &mut dyn Remote, options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    let gaps = lock()?.folder_gaps(lane, options)?;
    if gaps.is_empty() {
        return Ok(());
    }
    // Files are matched by book, so ones still under their names from before
    // 0.107 count too.
    let keyed = |names: Vec<(String, Option<u64>)>| -> HashMap<String, Option<u64>> { names.into_iter().map(|(n, size)| (cloud_file_key(&n), size)).collect() };
    let there = keyed(target.list_sizes("books/")?);
    let mut elsewhere: Option<HashMap<String, Option<u64>>> = None;
    let mut wanted = Vec::new();
    for gap in gaps {
        let key = cloud_file_key(&gap.path);
        if let Some(size_there) = there.get(&key) {
            // Already there, unless both places give sizes and they differ
            // (sync step 3): then the other place's copy is passed on.
            if size_there.is_some() && elsewhere.is_none() {
                elsewhere = Some(keyed(source.list_sizes("books/")?));
            }
            let other = elsewhere.as_ref().and_then(|e| e.get(&key)).copied().flatten();
            if !matches!((size_there, other), (Some(a), Some(b)) if *a != b) {
                lock()?.lane_file_sent(&gap.path, None, lane)?;
                continue;
            }
        }
        // Only listed once something is missing from the folder.
        if elsewhere.is_none() {
            elsewhere = Some(keyed(source.list_sizes("books/")?));
        }
        if elsewhere.as_ref().is_some_and(|e| e.contains_key(&key)) {
            wanted.push(gap);
        } else {
            lock()?.lane_file_sent(&gap.path, Some("not in either sync place"), lane)?;
        }
    }
    relay(lock, tell, source, target, lane, wanted, report)
}

/// Copies each book (and its cover) from `source` to `target`, through a
/// temporary file that's removed straight after.
fn relay(lock: Lock, tell: Tell, source: &mut dyn Remote, target: &mut dyn Remote, lane: Lane, wanted: Vec<Relay>, report: &mut SyncReport) -> Result<()> {
    if wanted.is_empty() {
        return Ok(());
    }
    let file = |path: &str, what: &str, done: bool, problem: Option<String>| {
        tell(SyncEvent::File { lane, direction: Direction::Up, path: path.to_string(), what: what.to_string(), bytes: 0, done, problem });
    };
    let small_dir = lock()?.paths.covers_dir.join(SMALL_COVERS);
    if let Some(pause) = lock()?.upload_pause(lane)? {
        tell(SyncEvent::Uploads { lane, note: format!("{} books wait to be copied: uploads to {} are paused until {} ({})", wanted.len(), pause.place, pause.until, pause.reason) });
        return Ok(());
    }
    let mut failures = Failures { lane, in_a_row: 0 };
    for relay in wanted {
        if winding_down() {
            break;
        }
        if relay.send_book {
            let (what, temp) = {
                let library = lock()?;
                (library.file_named(&relay.path), library.download_target(&relay.book_id).with_extension("relay"))
            };
            file(&relay.path, &what, false, None);
            match fetch(source, &relay.path, &temp) {
                Ok(true) => {}
                Ok(false) => {
                    let why = "not in the other sync place either".to_string();
                    lock()?.lane_file_sent(&relay.path, Some(&why), lane)?;
                    file(&relay.path, &what, true, Some(why));
                    continue;
                }
                Err(e) => {
                    // The other place can't hand it over now (an iCloud file
                    // still downloading, say): tried again at a later sync.
                    lock()?.lane_file_sent(&relay.path, Some(&e.to_string()), lane)?;
                    file(&relay.path, &what, true, Some(e.to_string()));
                    continue;
                }
            }
            // The other place's copy must be this book before it's passed on (sync step 3).
            if crate::ids::book_id_for_file(&temp).ok().as_deref() != Some(relay.book_id.as_str()) {
                let _ = fs::remove_file(&temp);
                lock()?.lane_file_sent(&relay.path, Some(WRONG_FILE), lane)?;
                file(&relay.path, &what, true, Some(WRONG_FILE.to_string()));
                continue;
            }
            let sent = target.upload(&relay.path, &temp);
            let _ = fs::remove_file(&temp);
            match sent {
                Ok(()) => {
                    let library = lock()?;
                    library.lane_file_sent(&relay.path, None, lane)?;
                    library.end_upload_pause(lane)?;
                    drop(library);
                    failures.sent();
                    report.files_sent += 1;
                    file(&relay.path, &what, true, None);
                }
                Err(e) => {
                    file(&relay.path, &what, true, Some(e.to_string()));
                    if failures.handle(lock, tell, &relay.path, &what, e, report)? {
                        continue;
                    }
                    break;
                }
            }
        }
        // Its cover goes with it, phone-sized.
        if let Some((cover_path, cover)) = relay.cover {
            if cover.exists() {
                let small = if target.covers_follow_files() { small_cover(&cover, &small_dir) } else { cover };
                match target.upload(&cover_path, &small) {
                    Ok(()) => lock()?.lane_file_sent(&cover_path, None, lane)?,
                    Err(e) => {
                        let what = format!("The cover of {}", lock()?.file_named(&relay.path));
                        if !failures.handle(lock, tell, &cover_path, &what, e, report)? {
                            break;
                        }
                    }
                }
            }
        }
    }
    Ok(())
}

fn pull(lock: Lock, tell: Tell, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    tell(SyncEvent::Step { lane, step: SyncStep::Receiving });
    // Changes an older TBV set aside, now known: taken in without reading again.
    let parked = lock()?.apply_parked(options, lane)?;
    report.received += parked;
    // Set-aside changes could be anything: a full sync follows a light one.
    report.needs_files |= parked > 0;
    // Open gaps first: what the saved position names is copied out before
    // anything can empty it, and put back if it was (Phase 0A, 24 December).
    let library_id = remote.library_id();
    let gaps = {
        let library = lock()?;
        // Kept with the library it was learnt from: another place's notes never count here.
        if let Some(saved) = library.setting(&Library::note_cache_key(lane))? {
            if let Some((of, cache)) = saved.split_once('\n') {
                if of == library_id && !library_id.is_empty() {
                    remote.load_note_cache(cache);
                }
            }
        }
        if library_id.is_empty() {
            library.put_setting(&lane_library_key(lane), None)?;
        } else {
            library.put_setting(&lane_library_key(lane), Some(&library_id))?;
        }
        library.import_gaps(lane, &library_id, &library.saved_cursor_at(lane)?)?;
        library.open_gaps(lane, &library_id)?
    };
    remote.watch_gaps(gaps.iter().map(|(d, n, _)| (d.clone(), *n)).collect());
    let mut cursor = lock()?.cursor(options, lane)?;
    if !library_id.is_empty() {
        cursor = files::cursor_with_gaps(&cursor, &gaps);
    }
    // Change files read in earlier pages, so the count runs on across them.
    let mut files_read = 0u32;
    loop {
        let mut read_now = 0u32;
        let Page { records, cursor: next } = remote.pull_reading(&cursor, PAGE, &mut |n, of| {
            read_now = n;
            tell(SyncEvent::ChangeFiles { lane, done: files_read + n, total: files_read + of });
        })?;
        files_read += read_now;
        // Any file newly passed over goes into the gaps table at once.
        lock()?.import_gaps(lane, &library_id, &next)?;
        if records.is_empty() {
            // Nothing new, but the place may still have moved on: past a
            // broken change file, say, or noting when one was found.
            if next != cursor {
                lock()?.save_cursor(options, &next, lane)?;
                cursor = next;
            }
            break;
        }
        let library = lock()?;
        let mut taken = Vec::new();
        let (applied, conflicts) = library.lane_apply_noting(&records, options, lane, &mut taken)?;
        // A new book, cover or deletion may need file work. Changes taken in
        // from the waiting list aren't in `taken`: counted as needing it too.
        report.needs_files |= applied as usize > taken.len() || taken.iter().any(|&i| !needs_no_file_work(&records[i].kind));
        report.received += applied;
        report.new_conflicts += conflicts;
        cursor = next;
        library.save_cursor(options, &cursor, lane)?;
        let named: Vec<String> = taken.iter().take(NAMED).map(|&i| library.describe_change(&records[i])).collect();
        drop(library);
        for what in named {
            tell(SyncEvent::Change { lane, direction: Direction::Down, what });
        }
        tell(SyncEvent::Records { lane, received: report.received, sent: report.sent });
        if records.len() < PAGE {
            break;
        }
    }
    // A folder can hold changes this device can't read yet (its cloud app
    // hasn't brought them down): say so rather than look up to date.
    for note in remote.sync_notes() {
        tell(SyncEvent::Uploads { lane, note });
    }
    let recovered = remote.recovered_gaps();
    let labels = remote.device_labels();
    {
        let library = lock()?;
        library.close_gaps(lane, &library_id, &recovered)?;
        library.label_gaps(lane, &library_id, &labels)?;
    }
    // A file neither device can read: put right by a state check (Phase
    // 0B). Never a reason to fail the sync; tried again next time.
    if let Err(e) = state::after_reading(lock, tell, remote, options, lane, &library_id, &cursor) {
        tell(SyncEvent::Uploads { lane, note: format!("the state check didn't finish, tried again next sync: {e}") });
    }
    // Not being able to tell is said so, never taken as up to date (audit, 24 December).
    let mut behind = match remote.behind(&cursor) {
        Ok(behind) => {
            lock()?.put_setting(&unchecked_key(lane), None)?;
            behind
        }
        Err(e) => {
            let library = lock()?;
            library.put_setting(&unchecked_key(lane), Some(&now_utc()))?;
            tell(SyncEvent::Uploads {
                lane,
                note: format!("couldn't check whether other devices have more: {e}"),
            });
            library.behind_in(lane)?
        }
    };
    let library = lock()?;
    let before = library.behind_in(lane)?;
    let now = crate::time::now_utc();
    for b in &mut behind {
        // Still standing where it stood: keeps the time it got there.
        b.since = before.iter().find(|p| p.label == b.label && p.read == b.read).and_then(|p| p.since.clone()).or_else(|| Some(now.clone()));
    }
    library.set_behind(lane, &behind)?;
    Ok(())
}

fn push(lock: Lock, tell: Tell, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    tell(SyncEvent::Step { lane, step: SyncStep::Sending });
    // Other devices learn which read-along pairs this one can converge.
    let _ = lock()?.note_read_along_holdings();
    // …and where each book is downloaded.
    lock()?.note_book_holdings()?;
    send_records(lock, tell, remote, options, lane, report)?;
    let (books, label) = {
        let library = lock()?;
        (library.listed_books()?, library.device_name()?)
    };
    // Old change files are packed first, so the note below says so.
    // Neither is a reason to fail the sync: both are tried again next time.
    match remote.tidy_changes() {
        Ok(Some(note)) => tell(SyncEvent::Uploads { lane, note }),
        Ok(None) => {}
        Err(e) => tell(SyncEvent::Uploads { lane, note: format!("tidying the change files waits for next time: {e}") }),
    }
    note_and_diagnose(lock, tell, remote, options, lane, books, &label)?;
    for note in remote.sync_notes() {
        tell(SyncEvent::Uploads { lane, note });
    }
    // Book files named before 0.107 get their short names, once it's safe.
    // Not a reason to fail the sync either: it's tried again next time.
    let _ = remote.shorten_book_names();
    if !cfg!(any(target_os = "ios", target_os = "android")) {
        let _ = resend_missing(lock, remote, lane);
    }
    Ok(())
}

/// A light sync's sending: the changes waiting, and the note that tells
/// other devices how far this one's changes go. The look at downloads,
/// tidying old change files and renaming wait for the next full sync.
fn push_records(lock: Lock, tell: Tell, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    tell(SyncEvent::Step { lane, step: SyncStep::Sending });
    send_records(lock, tell, remote, options, lane, report)?;
    let (books, label) = {
        let library = lock()?;
        (library.listed_books()?, library.device_name()?)
    };
    note_and_diagnose(lock, tell, remote, options, lane, books, &label)?;
    for note in remote.sync_notes() {
        tell(SyncEvent::Uploads { lane, note });
    }
    Ok(())
}

/// Writes this device's note and its diagnostics, and keeps what was
/// learnt of the notes for next time. Neither fails the sync, but a
/// failure is now said in the log rather than dropped (audit, 24 December).
fn note_and_diagnose(
    lock: Lock,
    tell: Tell,
    remote: &mut dyn Remote,
    options: &SyncOptions,
    lane: Lane,
    books: u64,
    label: &str,
) -> Result<()> {
    // A state list answered once all it called for has gone (Phase 0B).
    let place = remote.library_id();
    if let Err(e) = state::before_note(lock, remote, options, lane, &place) {
        tell(SyncEvent::Uploads { lane, note: format!("couldn't finish answering a state list, tried again next sync: {e}") });
    }
    if let Err(e) = remote.note_this_device(books, label) {
        tell(SyncEvent::Uploads {
            lane,
            note: format!("couldn't write this device's note, tried again next sync: {e}"),
        });
    }
    if let Err(e) = remote.write_sync_diagnostics() {
        tell(SyncEvent::Uploads {
            lane,
            note: format!("couldn't write the sync diagnostics: {e}"),
        });
    }
    let library_id = remote.library_id();
    if let (Some(cache), false) = (remote.note_cache(), library_id.is_empty()) {
        lock()?.put_setting(&Library::note_cache_key(lane), Some(&format!("{library_id}\n{cache}")))?;
    }
    Ok(())
}

/// The library (wake-up name) a place held at its last sync.
fn lane_library_key(lane: Lane) -> String {
    format!("{}.library", lane.cursor_key())
}

/// Set while the last sync of a place couldn't tell whether other devices have more.
fn unchecked_key(lane: Lane) -> String {
    format!("{}.unchecked", lane.behind_key())
}

/// Sends every change waiting for `lane`, in batches.
fn send_records(lock: Lock, tell: Tell, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    // How many there are to send, so the count can read "5,000 of 43,729".
    tell(SyncEvent::ChangesPlanned { lane, count: lock()?.waiting_count(options, lane)? });
    let mut seen = HashSet::new();
    loop {
        let batch = lock()?.lane_outbox(options, BATCH, lane)?;
        // Anything changed again mid-send comes back; send it once more, not forever.
        let fresh: Vec<Record> = batch.into_iter().filter(|r| seen.insert((r.kind.clone(), r.key.clone(), r.changed_at.clone()))).collect();
        if fresh.is_empty() {
            break;
        }
        remote.push(&fresh)?;
        let named: Vec<String> = {
            let library = lock()?;
            library.lane_mark_sent(&fresh, lane)?;
            fresh.iter().take(NAMED).map(|r| library.describe_change(r)).collect()
        };
        for what in named {
            tell(SyncEvent::Change { lane, direction: Direction::Up, what });
        }
        report.sent += fresh.len() as u32;
        tell(SyncEvent::Records { lane, received: report.received, sent: report.sent });
    }
    Ok(())
}

/// How long before a book file another device can't find is sent again.
const RESEND_AFTER_HOURS: i64 = 24;

/// Sends again the book files other devices said they can't find, from this
/// computer's own copy (or the place's), so the cloud app treats each as new
/// and brings it to them. The file is the same, byte for byte. Each goes at
/// most once a day. How many were sent.
fn resend_missing(lock: Lock, remote: &mut dyn Remote, lane: Lane) -> Result<u32> {
    let missing = remote.missing_elsewhere()?;
    if missing.is_empty() {
        return Ok(0);
    }
    let key = format!("sync.resent.{}", lane.files_table());
    let mut resent: BTreeMap<String, String> = lock()?.setting(&key)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    let since = (Utc::now() - Duration::hours(RESEND_AFTER_HOURS)).to_rfc3339_opts(SecondsFormat::Millis, true);
    resent.retain(|_, at| *at >= since);
    let mut sent = 0;
    for path in missing {
        if resent.contains_key(&cloud_file_key(&path)) {
            continue;
        }
        let local = lock()?.book_file_for_cloud(&path)?;
        // Under whatever name it has there now (short, or from before 0.107).
        let there = find_book_file(remote, &path)?.unwrap_or_else(|| path.clone());
        // This computer's own copy is only read; a copy fetched for this is removed after.
        let (file, fetched) = match local {
            Some(file) => (file, false),
            None => {
                let temp = std::env::temp_dir().join(format!("tbv-resend-{}", there.trim_start_matches("books/")));
                if !fetch(remote, &there, &temp)? {
                    continue;
                }
                (temp, true)
            }
        };
        let outcome = remote.upload(&there, &file);
        if fetched {
            let _ = fs::remove_file(&file);
        }
        resent.insert(cloud_file_key(&path), now_utc());
        if outcome.is_ok() {
            sent += 1;
        }
    }
    lock()?.put_setting(&key, Some(&serde_json::to_string(&resent)?))?;
    Ok(sent)
}

/// Fetches the books added on a phone that this computer hasn't got yet,
/// from the phone's place (Supabase), and keeps them here like any import.
/// A book whose file hasn't arrived there yet is tried again next time.
fn collect_from_phone(lock: Lock, tell: Tell, remote: &mut dyn Remote, _: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    if !remote.covers_follow_files() {
        return Ok(());
    }
    let waiting = lock()?.books_from_phone()?;
    for book_id in waiting {
        let (path, target, what) = {
            let library = lock()?;
            let Some(path) = library.cloud_book_path(&book_id)? else { continue };
            let what = library.file_named(&path);
            (path, library.download_target(&book_id), what)
        };
        let file = |done: bool, problem: Option<String>| {
            tell(SyncEvent::File { lane, direction: Direction::Down, path: path.clone(), what: what.clone(), bytes: 0, done, problem })
        };
        file(false, None);
        // A phone on a version before 0.107 sends it under the whole hash.
        let got = match fetch(remote, &path, &target) {
            Ok(false) => match find_book_file(remote, &path) {
                Ok(Some(other)) if cloud_file_key(&other) == cloud_file_key(&path) => fetch(remote, &other, &target),
                Ok(_) => Ok(false),
                Err(e) => Err(e),
            },
            other => other,
        };
        let kept = match got {
            Ok(true) => {
                let format = path.rsplit('.').next().unwrap_or("epub").to_string();
                let mut library = lock()?;
                let result = library.adopt_download(&book_id, &target, &format).and_then(|_| {
                    // The phone's place has it already, so it isn't sent back there.
                    library.lane_file_sent(&path, None, lane)?;
                    library.collected_from_phone(&book_id)
                });
                if matches!(&result, Err(Error::Unsuitable(why)) if why == WRONG_FILE) {
                    library.lane_file_differs(&path, lane)?;
                }
                drop(library);
                let _ = fs::remove_file(&target);
                result.map(|_| true)
            }
            Ok(false) => Ok(false),
            Err(e) => Err(e),
        };
        match kept {
            Ok(true) => {
                report.files_received += 1;
                file(true, None);
            }
            Ok(false) => file(true, Some("Not in the cloud yet".into())),
            Err(e) => file(true, Some(e.to_string())),
        }
    }
    Ok(())
}

/// Book files another device already put in the cloud (the same book sent
/// with Grimoire, say) aren't sent again: a book's place there comes from
/// its contents, so the same name and size is the same file. They're
/// counted as sent; the rest are left to send.
fn already_there(lock: Lock, remote: &mut dyn Remote, lane: Lane, books: Vec<(String, PathBuf, String, u64)>) -> Result<Vec<(String, PathBuf, String, u64)>> {
    if books.is_empty() {
        return Ok(books);
    }
    let there: HashMap<String, Option<u64>> = remote.list_sizes("books/")?.into_iter().collect();
    let mut left = Vec::new();
    for book in books {
        let name = book.0.trim_start_matches("books/");
        // A copy known not to be the book is sent over, whatever its size.
        let wrong = lock()?.lane_file_wrong(&book.0, lane)?;
        match there.get(name) {
            Some(size) if !wrong && size.is_none_or(|size| size == book.3) => lock()?.lane_file_sent(&book.0, None, lane)?,
            _ => left.push(book),
        }
    }
    Ok(left)
}

fn files(lock: Lock, tell: Tell, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, report: &mut SyncReport) -> Result<()> {
    tell(SyncEvent::Step { lane, step: SyncStep::Files });
    let file = |direction: Direction, path: &str, what: &str, bytes: u64, done: bool, problem: Option<String>| {
        tell(SyncEvent::File { lane, direction, path: path.to_string(), what: what.to_string(), bytes, done, problem });
    };
    let to_erase = lock()?.files_to_erase(lane)?;
    if !to_erase.is_empty() {
        for path in &to_erase {
            remote.remove(path)?;
        }
        lock()?.files_erased(&to_erase, lane)?;
    }

    let to_send = {
        let library = lock()?;
        let sending = library.files_to_send(options, lane, remote.covers_follow_files())?;
        sending
            .into_iter()
            .map(|(path, local)| {
                let what = library.file_named(&path);
                let bytes = fs::metadata(&local).map(|m| m.len()).unwrap_or(0);
                (path, local, what, bytes)
            })
            .collect::<Vec<_>>()
    };
    // Covers and pictures go first, then the cloud's covers come down, and
    // only then the book files: in a big library those take far longer, and
    // every device should show every cover meanwhile. A phone sends the
    // books added on it first instead, and fetches covers as they're shown.
    let lazy = holdings::covers_on_view();
    let (books, small): (Vec<_>, Vec<_>) = to_send.into_iter().partition(|(path, ..)| path.starts_with("books/"));
    let books = already_there(lock, remote, lane, books)?;
    let (send_first, send_last) = if lazy { (books, small) } else { (small, books) };
    send(lock, tell, remote, lane, report, send_first)?;

    let mut fetches: Vec<(String, PathBuf, String, Option<String>)> = Vec::new();
    {
        let library = lock()?;
        if let Some((path, local)) = library.avatar_to_fetch()? {
            fetches.push((path, local, "Your profile picture".into(), None));
        }
        if options.collections {
            for (path, local) in library.pictures_to_fetch()? {
                fetches.push((path, local, "A collection picture".into(), None));
            }
        }
        for (path, local) in library.book_cover_pictures_missing()? {
            fetches.push((path, local, "One of a book's covers".into(), None));
        }
    }
    // Originals of Scribe books come down to computers, once they're in the
    // cloud; a phone, short of room, leaves them there.
    if options.notes && !holdings::covers_on_view() {
        let wanted = lock()?.originals_to_fetch()?;
        if !wanted.is_empty() {
            let there = remote.list(crate::provenance::ORIGINALS)?;
            for (path, local) in wanted {
                if there.iter().any(|n| path.ends_with(&format!("/{n}"))) {
                    fetches.push((path, local, "The original of a Scribe book".into(), None));
                }
            }
        }
    }
    // A poem's sound comes down wherever the book is, phones too: it plays there.
    if options.notes {
        let wanted = lock()?.sounds_to_fetch()?;
        if !wanted.is_empty() {
            let there = remote.list(crate::writing_sounds::SOUNDS)?;
            for (path, local) in wanted {
                if there.iter().any(|n| path.ends_with(&format!("/{n}"))) {
                    fetches.push((path, local, "A poem's sound".into(), None));
                }
            }
        }
    }
    let (bare, stale, covers_dir) = {
        let library = lock()?;
        if lazy {
            library.drop_stale_covers()?;
            (Vec::new(), Vec::new(), library.paths.covers_dir.clone())
        } else {
            (library.books_without_covers()?, library.stale_covers()?, library.paths.covers_dir.clone())
        }
    };
    // A cover another device replaced comes down under a new name, and only
    // then takes the old one's place.
    let mut replacing: HashMap<String, PathBuf> = HashMap::new();
    if !bare.is_empty() || !stale.is_empty() {
        let in_cloud = remote.list("covers/")?;
        let library = lock()?;
        // A cover this computer is about to erase (one a reset took away) stays away.
        let erasing = library.files_to_erase(lane)?;
        for (hex, book_id) in bare {
            let Some(name) = in_cloud.iter().find(|n| Path::new(n).file_stem().is_some_and(|s| s == hex.as_str())) else { continue };
            let path = format!("covers/{name}");
            if erasing.contains(&path) {
                continue;
            }
            let what = library.file_named(&path);
            fetches.push((path, covers_dir.join(name), what, Some(book_id)));
        }
        let stamp = Utc::now().timestamp_millis();
        for (hex, book_id, old) in stale {
            // Not up yet: it's tried again next time.
            let Some(name) = in_cloud.iter().find(|n| Path::new(n).file_stem().is_some_and(|s| s == hex.as_str())) else { continue };
            let path = format!("covers/{name}");
            let extension = Path::new(name).extension().map(|e| e.to_string_lossy().to_string()).unwrap_or_else(|| "jpg".into());
            let what = library.file_named(&path);
            replacing.insert(book_id.clone(), old);
            fetches.push((path, covers_dir.join(format!("{hex}.{stamp}.{extension}")), what, Some(book_id)));
        }
    }
    if !fetches.is_empty() {
        tell(SyncEvent::FilesPlanned { lane, direction: Direction::Down, count: fetches.len() as u32, bytes: 0 });
    }
    let mut failed_in_a_row = 0;
    for (path, local, what, cover_of) in fetches {
        if winding_down() {
            break;
        }
        // A missing cover may have come down meanwhile because it was shown.
        if let Some(book_id) = &cover_of {
            if !replacing.contains_key(book_id) && lock()?.cover_of(book_id)?.is_some() {
                continue;
            }
        }
        file(Direction::Down, &path, &what, 0, false, None);
        let got = fetch(remote, &path, &local);
        let problem = match &got {
            Ok(true) => None,
            Ok(false) => Some("It isn't in the cloud yet.".to_string()),
            Err(e) => Some(e.to_string()),
        };
        let bytes = fs::metadata(&local).map(|m| m.len()).unwrap_or(0);
        file(Direction::Down, &path, &what, bytes, true, problem);
        // One file that won't come down (an iCloud cover still on its way,
        // say) doesn't hold up the rest; many in a row means the place
        // itself is in trouble.
        let got = match got {
            Ok(got) => {
                failed_in_a_row = 0;
                got
            }
            Err(_) if failed_in_a_row < 20 => {
                failed_in_a_row += 1;
                continue;
            }
            Err(e) => return Err(e),
        };
        if got {
            let library = lock()?;
            // The place has it already, so it's never sent back there.
            library.lane_file_sent(&path, None, lane)?;
            match &cover_of {
                Some(book_id) => {
                    library.set_cover(book_id, &local)?;
                    if let Some(old) = replacing.get(book_id) {
                        let _ = fs::remove_file(old);
                    }
                    library.cover_stale(book_id, false)?;
                }
                None if path.starts_with("pictures/avatar-") => library.tidy_avatars()?,
                None if path.starts_with(crate::provenance::ORIGINALS) => library.original_fetched(&path)?,
                None if path.starts_with(crate::writing_sounds::SOUNDS) => library.sound_fetched(&path)?,
                None => {}
            }
            report.files_received += 1;
        }
    }
    // A cover chosen on another device, or an omnibus's next book, shows
    // here too, now its picture is here. Never holds up the sync.
    let _ = lock()?.show_chosen_covers();

    send(lock, tell, remote, lane, report, send_last)
}

type Upload = (String, PathBuf, String, u64);

/// A book for the phone to copy from one sync place to the other.
#[derive(Debug, Clone, PartialEq)]
pub(crate) struct Relay {
    pub book_id: String,
    /// Its file's path in both places.
    pub path: String,
    /// False when the book is there already and only its cover is missing.
    pub send_book: bool,
    /// Its cover: path in the cloud, and file here.
    pub cover: Option<(String, PathBuf)>,
}

/// Phone-sized copies of covers, for places where room is short.
const SMALL_COVERS: &str = "small";
/// About 25 KB a cover: a phone shows them a few centimetres tall.
const SMALL_COVER_HEIGHT: u32 = 400;

/// A phone-sized JPEG of a cover, made once and kept in `dir`. The cover
/// itself if it can't be read as a picture.
fn small_cover(cover: &Path, dir: &Path) -> PathBuf {
    let Some(stem) = cover.file_stem() else { return cover.to_path_buf() };
    let out = dir.join(stem).with_extension("jpg");
    let modified = |p: &Path| fs::metadata(p).and_then(|m| m.modified()).ok();
    if out.exists() && modified(&out) >= modified(cover) {
        return out;
    }
    let made = (|| -> Option<()> {
        let image = image::open(cover).ok()?;
        let image = if image.height() > SMALL_COVER_HEIGHT { image.resize(SMALL_COVER_HEIGHT, SMALL_COVER_HEIGHT, image::imageops::FilterType::Triangle) } else { image };
        fs::create_dir_all(dir).ok()?;
        let mut bytes = Vec::new();
        image::codecs::jpeg::JpegEncoder::new_with_quality(&mut bytes, 78).encode_image(&image.to_rgb8()).ok()?;
        // Only worth it if it came out smaller.
        if bytes.len() as u64 >= fs::metadata(cover).ok()?.len() {
            return None;
        }
        fs::write(&out, bytes).ok()
    })();
    if made.is_some() {
        out
    } else {
        cover.to_path_buf()
    }
}

/// Uploads files in turn, telling the page about each.
/// What to do after one file couldn't be sent (sync step 4).
#[derive(Debug, PartialEq)]
enum AfterFailure {
    /// The place itself can't take files now (full, or asked TBV to slow
    /// down): no more are sent to it until the time given, in minutes.
    Pause(String, i64),
    /// This file's own trouble: noted, tried again a day later, and the next
    /// file goes.
    Skip(String),
    /// Signed out or offline: the sync stops, as before, and says why.
    Stop,
}

/// How many files in a row can fail on their own before it's taken as the
/// place's trouble rather than theirs.
const SKIPS_IN_A_ROW: u32 = 5;

fn after_failure(error: &Error) -> AfterFailure {
    match error {
        Error::SignedOut | Error::Offline(_) => AfterFailure::Stop,
        Error::Rejected(why) if why.ends_with(" is full") => AfterFailure::Pause(why.clone(), 60),
        Error::Rejected(why) => AfterFailure::Skip(why.clone()),
        Error::Io(io) if io.kind() == std::io::ErrorKind::StorageFull => {
            AfterFailure::Pause("the disk that holds the sync folder is full".into(), 60)
        }
        // Each service already waits as long as it's told a few times over;
        // this is when it still says so.
        Error::Cloud(why) if why.contains("status 429") || why.contains("status 503") => {
            AfterFailure::Pause(format!("it asked TBV to slow down ({why})"), 15)
        }
        other => AfterFailure::Skip(other.to_string()),
    }
}

fn pause_key(lane: Lane) -> &'static str {
    match lane {
        Lane::Main => "sync.upload_pause.main",
        Lane::Also => "sync.upload_pause.also",
    }
}

/// Uploads to a place stopped until a time, and why.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadPause {
    /// "Dropbox", "iCloud Drive"…
    pub place: String,
    pub reason: String,
    pub until: String,
}

impl Library {
    /// The pause on uploads to `lane`'s place, while it lasts.
    pub(crate) fn upload_pause(&self, lane: Lane) -> Result<Option<UploadPause>> {
        let Some(saved) = self.setting(pause_key(lane))? else { return Ok(None) };
        Ok(serde_json::from_str::<UploadPause>(&saved).ok().filter(|p| p.until > now_utc()))
    }

    fn pause_uploads(&self, lane: Lane, reason: &str, minutes: i64) -> Result<UploadPause> {
        let place = self.lane_place(lane)?.as_ref().and_then(holdings::place_name_of).unwrap_or_else(|| "The sync place".into());
        let until = (Utc::now() + Duration::minutes(minutes)).to_rfc3339_opts(SecondsFormat::Millis, true);
        let pause = UploadPause { place, reason: reason.to_string(), until };
        self.set_setting(pause_key(lane), &serde_json::to_string(&pause)?)?;
        Ok(pause)
    }

    fn end_upload_pause(&self, lane: Lane) -> Result<()> {
        self.put_setting(pause_key(lane), None)
    }

    /// Places whose uploads are paused now, for Sync to show.
    pub fn upload_pauses(&self) -> Result<Vec<UploadPause>> {
        let mut out = Vec::new();
        for lane in [Lane::Main, Lane::Also] {
            if self.lane_place(lane)?.is_some() {
                out.extend(self.upload_pause(lane)?);
            }
        }
        Ok(out)
    }
}

/// Keeps count of files failing in a row while a queue is sent, and decides
/// what each failure means for the rest of it.
struct Failures {
    lane: Lane,
    in_a_row: u32,
}

impl Failures {
    /// After `error` on `path`: Ok(true) to go on with the next file,
    /// Ok(false) to stop sending to this place for now, Err to stop the sync.
    fn handle(&mut self, lock: Lock, tell: Tell, path: &str, what: &str, error: Error, report: &mut SyncReport) -> Result<bool> {
        let lane = self.lane;
        match after_failure(&error) {
            AfterFailure::Stop => Err(error),
            AfterFailure::Pause(reason, minutes) => {
                let pause = lock()?.pause_uploads(lane, &reason, minutes)?;
                tell(SyncEvent::Uploads { lane, note: format!("uploads to {} paused until {}: {reason}", pause.place, pause.until) });
                Ok(false)
            }
            AfterFailure::Skip(why) => {
                // A file the place turned away (too big, say) is its own trouble
                // however many there are; others count towards the place's.
                if !matches!(error, Error::Rejected(_)) {
                    self.in_a_row += 1;
                    if self.in_a_row >= SKIPS_IN_A_ROW {
                        tell(SyncEvent::Uploads { lane, note: format!("{SKIPS_IN_A_ROW} files in a row couldn't be sent, so sending stopped for this sync: {why}") });
                        return Err(error);
                    }
                }
                lock()?.lane_file_sent(path, Some(&why), lane)?;
                report.skipped_files.push(format!("{what}: {why}"));
                tell(SyncEvent::Uploads { lane, note: format!("{what} ({path}) couldn't be sent and will be tried again in a day: {why}") });
                Ok(true)
            }
        }
    }

    fn sent(&mut self) {
        self.in_a_row = 0;
    }
}

fn send(
    lock: Lock,
    tell: Tell,
    remote: &mut dyn Remote,
    lane: Lane,
    report: &mut SyncReport,
    to_send: Vec<Upload>,
) -> Result<()> {
    if to_send.is_empty() {
        return Ok(());
    }
    if let Some(pause) = lock()?.upload_pause(lane)? {
        tell(SyncEvent::Uploads { lane, note: format!("{} files wait: uploads to {} are paused until {} ({})", to_send.len(), pause.place, pause.until, pause.reason) });
        return Ok(());
    }
    let mut failures = Failures { lane, in_a_row: 0 };
    let file = |direction: Direction, path: &str, what: &str, bytes: u64, done: bool, problem: Option<String>| {
        tell(SyncEvent::File { lane, direction, path: path.to_string(), what: what.to_string(), bytes, done, problem });
    };
    if !to_send.is_empty() {
        let bytes = to_send.iter().map(|(_, _, _, b)| b).sum();
        tell(SyncEvent::FilesPlanned { lane, direction: Direction::Up, count: to_send.len() as u32, bytes });
    }
    // Where room and downloads are short (Supabase), covers go phone-sized.
    let small_covers = remote.covers_follow_files().then(|| lock().map(|l| l.paths.covers_dir.join(SMALL_COVERS))).transpose()?;
    for (path, local, what, bytes) in to_send {
        if winding_down() {
            break;
        }
        file(Direction::Up, &path, &what, bytes, false, None);
        let local = match &small_covers {
            Some(dir) if path.starts_with("covers/") => small_cover(&local, dir),
            _ => local,
        };
        match remote.upload(&path, &local) {
            Ok(()) => {
                let library = lock()?;
                library.lane_file_sent(&path, None, lane)?;
                library.end_upload_pause(lane)?;
                drop(library);
                verify::after_upload(lock, remote, lane, &path, &local);
                failures.sent();
                report.files_sent += 1;
                file(Direction::Up, &path, &what, bytes, true, None);
            }
            Err(e) => {
                file(Direction::Up, &path, &what, bytes, true, Some(e.to_string()));
                if !failures.handle(lock, tell, &path, &what, e, report)? {
                    break;
                }
            }
        }
    }

    Ok(())
}

/// Downloads to a temporary name first, so a cut-off download never looks finished.
fn fetch(remote: &mut dyn Remote, path: &str, to: &Path) -> Result<bool> {
    if let Some(parent) = to.parent() {
        fs::create_dir_all(parent)?;
    }
    // A name of its own, so two fetches of one file (a cover being shown
    // while sync brings the same one) never write into each other.
    let partial = to.with_extension(format!("{}.partial", crate::ids::new_record_id()));
    let got = remote.download(path, &partial);
    match got {
        Ok(true) => {
            fs::rename(&partial, to)?;
            Ok(true)
        }
        other => {
            let _ = fs::remove_file(&partial);
            other
        }
    }
}

/// Fetches a book's file from the cloud and adds it to this device.
pub fn download_book(library: &Mutex<Library>, remote: &mut dyn Remote, book_id: &str) -> Result<()> {
    if download_book_from(library, remote, book_id, Lane::Main)? {
        Ok(())
    } else {
        let path = library.lock().ok().and_then(|l| l.cloud_book_path(book_id).ok().flatten());
        Err(not_in_cloud_at(path.as_deref()))
    }
}

/// The answer when no place has a book's file.
pub fn not_in_cloud() -> Error {
    not_in_cloud_at(None)
}

/// As `not_in_cloud`, saying which file was looked for.
pub fn not_in_cloud_at(path: Option<&str>) -> Error {
    let looked = path.map(|p| format!(" TBV looked for “{p}” and for any other kind of file of this book.")).unwrap_or_default();
    Error::Unsuitable(format!(
        "TBV couldn't find this book's file in the cloud.{looked} If it's syncing from another device, the cloud may not have brought it here yet: try again in a minute. If not, turn on Sync book files on the device that has it."
    ))
}

/// As `download_book`, from either place. False if that place hasn't got the file.
pub fn download_book_from(library: &Mutex<Library>, remote: &mut dyn Remote, book_id: &str, lane: Lane) -> Result<bool> {
    let lock = || library.lock().map_err(|_| Error::Unsuitable("the library is unavailable".into()));
    let (path, target) = {
        let library = lock()?;
        let path = library
            .cloud_book_path(book_id)?
            .ok_or_else(|| Error::Unsuitable("that book isn't in your library any more".into()))?;
        (path, library.download_target(book_id))
    };
    let found = if fetch(remote, &path, &target)? {
        path.clone()
    } else {
        // Under its name from before 0.107, or the same book as another kind
        // of file (another device's copy of it may be a different format):
        // look for any file named for it, the same format first.
        match find_book_file(remote, &path)? {
            Some(other) if other != path && fetch(remote, &other, &target)? => other,
            _ => {
                // Said in the place, so a computer that has it sends it again.
                let _ = remote.note_missing(&path, true);
                return Ok(false);
            }
        }
    };
    let _ = remote.note_missing(&path, false);
    let format = found.rsplit('.').next().unwrap_or("epub").to_string();
    let result = lock()?.adopt_download(book_id, &target, &format);
    let _ = fs::remove_file(&target);
    if matches!(&result, Err(Error::Unsuitable(why)) if why == WRONG_FILE) {
        // That place's copy no longer counts as this book's.
        lock()?.lane_file_differs(&found, lane)?;
    }
    result?;
    // The cloud has it, so this copy can be removed again later, and it isn't sent back up.
    lock()?.lane_file_fetched(&found, lane)?;
    // Its bytes were just checked against the book's id: the place holds
    // the very same file (verify.rs).
    {
        let l = lock()?;
        if let Some((_, place, _)) = l.check_places()?.into_iter().find(|(at, ..)| *at == lane) {
            l.note_verified(&place, book_id, "fetched")?;
        }
    }
    if found != path && found.ends_with(&format!(".{format}")) && cloud_file_key(&found) == cloud_file_key(&path) {
        lock()?.lane_file_fetched(&path, lane)?;
    }
    Ok(true)
}

/// Which book (and format) a file in the cloud's books folder is, whatever
/// its name's length: `books/<hex>.epub` and `books/<start of hex>.epub` match.
pub fn cloud_file_key(name: &str) -> String {
    let name = name.trim_start_matches("books/");
    match name.rsplit_once('.') {
        Some((stem, ext)) => format!("{}.{}", crate::ids::book_key(stem), ext.to_ascii_lowercase()),
        None => crate::ids::book_key(name).to_string(),
    }
}

/// A file in the cloud's books folder for the same book as `path`: under a
/// name from before 0.107, or in another format. The same format first.
pub fn find_book_file(remote: &mut dyn Remote, path: &str) -> Result<Option<String>> {
    let Some((stem, ext)) = path.trim_start_matches("books/").rsplit_once('.') else { return Ok(None) };
    let key = crate::ids::book_key(stem);
    let mut found: Vec<String> = remote
        .list("books/")?
        .into_iter()
        .map(|n| n.trim_start_matches("books/").to_string())
        .filter(|n| {
            n.rsplit_once('.')
                .is_some_and(|(s, e)| crate::ids::book_key(s) == key && s.starts_with(key) && !e.eq_ignore_ascii_case("partial"))
        })
        .collect();
    found.sort_by_key(|n| !n.rsplit_once('.').is_some_and(|(_, e)| e.eq_ignore_ascii_case(ext)));
    Ok(found.into_iter().next().map(|n| format!("books/{n}")))
}

#[cfg(test)]
mod tests;
