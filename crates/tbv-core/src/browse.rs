//! The Library page: every book, by shelf, searched, filtered, sorted and paged.

use rusqlite::{params, params_from_iter, types::Value, OptionalExtension};

use crate::error::{Error, Result};
use crate::home::{book_from_row, BOOK_COLUMNS, BOOK_FROM, DOCUMENT_FORMATS, LANGUAGE, NARRATORS, PAIRED, PUBLISHER};
use crate::library::Library;
use crate::model::*;

pub const DEFAULT_PAGE_SIZE: u32 = 24;
const MAX_PAGE_SIZE: u32 = 200;
/// How many favourites can be marked Top five (embre, 18 November).
pub const TOP_FIVE: u32 = 5;
pub const TOP_FIVE_FULL: &str = "Your Top five is full. Take one out first.";
pub(crate) const UP_NEXT_LIMIT: u32 = 75;

pub(crate) const TITLE: &str = "COALESCE(o_title.value, f_title.value, b.title)";
const AUTHORS: &str = "COALESCE(o_authors.value, f_authors.value, b.authors)";
type StackDetails = (
    std::collections::BTreeMap<BookId, BookPreview>,
    std::collections::BTreeMap<BookId, u32>,
    std::collections::BTreeMap<BookId, String>,
);

const FIRST_AUTHOR: &str = "json_extract(COALESCE(o_authors.value, f_authors.value, b.authors), '$[0]')";
const SERIES: &str = "COALESCE(o_series.value, f_series.value, b.series)";
const SERIES_INDEX: &str =
    "CASE WHEN o_series_index.value = '' THEN NULL ELSE COALESCE(CAST(o_series_index.value AS REAL), CAST(NULLIF(f_series_index.value, '') AS REAL), b.series_index) END";
const ISBN: &str = "COALESCE((SELECT value FROM metadata_overrides WHERE book_id = b.id AND field = 'isbn'),
    (SELECT value FROM metadata_fetched WHERE book_id = b.id AND field = 'isbn'), b.isbn)";
const DESCRIPTION: &str = "COALESCE(o_synopsis.value, f_synopsis.value, b.synopsis)";
const GENRES: &str = "COALESCE(o_genres.value, f_genres.value)";

/// The SQL test for books of one kind, on the books table as `b`.
pub(crate) fn kind_condition(kind: ItemKind) -> String {
    let quoted = |formats: &[&str]| formats.iter().map(|f| format!("'{f}'")).collect::<Vec<_>>().join(", ");
    let (docs, audio) = (quoted(DOCUMENT_FORMATS), quoted(crate::audio::AUDIO_FORMATS));
    match kind {
        ItemKind::Documents => format!("b.format IN ({docs})"),
        ItemKind::Audiobooks => format!("b.format IN ({audio})"),
        ItemKind::Books => format!("b.format NOT IN ({docs}, {audio})"),
    }
}

/// Books and documents in one series share its stack (embre, 30 November):
/// the test for books of one kind, and of the other of those two kinds when
/// in a series this kind has too. `book_from` is the list looked through.
/// Audiobooks keep to themselves.
fn kind_with_series(kind: ItemKind, book_from: &str, pinned_apart: bool) -> String {
    let other = match kind {
        ItemKind::Books => ItemKind::Documents,
        ItemKind::Documents => ItemKind::Books,
        ItemKind::Audiobooks => return kind_condition(kind),
    };
    let own = kind_condition(kind);
    // A pinned item is its own card, not part of a stack.
    let unpinned = if pinned_apart { " AND b.pinned_at IS NULL" } else { "" };
    format!(
        "({own} OR ({other}{unpinned} AND NULLIF(trim({SERIES}), '') IS NOT NULL AND tbv_fold(trim({SERIES})) IN (
            SELECT tbv_fold(trim({SERIES})) {book_from} AND {own} AND NULLIF(trim({SERIES}), '') IS NOT NULL)))",
        other = kind_condition(other),
    )
}

/// Books or documents: both, for a series' stack.
fn stack_kind_condition(kind: ItemKind) -> String {
    match kind {
        ItemKind::Audiobooks => kind_condition(kind),
        _ => format!("NOT ({})", kind_condition(ItemKind::Audiobooks)),
    }
}

/// Title without a leading "The", "A" or "An", so "The Hobbit" sorts under H.
fn sort_title() -> String {
    sort_title_value(TITLE)
}

fn sort_title_value(title: &str) -> String {
    format!(
        "CASE WHEN lower(({title})) LIKE 'the %' THEN substr(({title}), 5) \
              WHEN lower(({title})) LIKE 'an %' THEN substr(({title}), 4) \
              WHEN lower(({title})) LIKE 'a %' THEN substr(({title}), 3) \
              ELSE ({title}) END COLLATE NOCASE"
    )
}

fn order_by(sort: SortOrder) -> String {
    let title = sort_title();
    match sort {
        SortOrder::RecentlyAdded => "b.added_at DESC".into(),
        SortOrder::RecentlyOpened => {
            "b.last_opened_at IS NULL, b.last_opened_at DESC, b.added_at DESC".into()
        }
        SortOrder::Title => title,
        SortOrder::Author => {
            // Surname first, by each author's Sorted as (author_names.rs).
            format!("{FIRST_AUTHOR} IS NULL, tbv_author_sort({FIRST_AUTHOR}) COLLATE NOCASE, {title}")
        }
        SortOrder::Series => format!(
            "{SERIES} IS NULL, {SERIES} COLLATE NOCASE, {SERIES_INDEX} IS NULL, {SERIES_INDEX}, {title}"
        ),
        SortOrder::Genre => {
            let first = format!("CASE WHEN json_valid({GENRES}) THEN json_extract({GENRES}, '$[0]') END");
            format!("{first} IS NULL, {first} COLLATE NOCASE, {title}")
        }
        SortOrder::Language => {
            let code = format!("tbv_language({LANGUAGE})");
            format!("{code} IS NULL, {code}, {title}")
        }
        SortOrder::Progress => format!("COALESCE(b.total_progression, 0) DESC, {title}"),
        SortOrder::Rating => format!("COALESCE(b.stars, b.rating) IS NULL, COALESCE(b.stars, b.rating) DESC, {title}"),
        // Without `ids` there's no order to follow; library_page gives it when there is.
        SortOrder::Listed => "b.added_at DESC".into(),
    }
}

/// An ORDER BY list turned round (embre, 4 December): each key goes the other
/// way, while the `IS NULL` keys stay, so books missing the detail still go last.
fn reversed(order: &str) -> String {
    let mut terms = Vec::new();
    let (mut depth, mut quoted, mut start) = (0i32, false, 0usize);
    for (i, c) in order.char_indices() {
        match c {
            '\'' => quoted = !quoted,
            '(' if !quoted => depth += 1,
            ')' if !quoted => depth -= 1,
            ',' if !quoted && depth == 0 => {
                terms.push(order[start..i].trim());
                start = i + 1;
            }
            _ => {}
        }
    }
    terms.push(order[start..].trim());
    terms
        .into_iter()
        .filter(|t| !t.is_empty())
        .map(|t| {
            if t.ends_with(" IS NULL") {
                t.to_string()
            } else if let Some(rest) = t.strip_suffix(" DESC") {
                rest.to_string()
            } else {
                format!("{t} DESC")
            }
        })
        .collect::<Vec<_>>()
        .join(", ")
}

/// A book's language as a short code ("en", "fr"), so "en-US", "en_GB",
/// "eng" and "English" all count as one language. `None` when there's none.
pub fn language_code(raw: &str) -> Option<String> {
    let lower = raw.trim().to_lowercase();
    let first = lower.split(['-', '_', ' ', ',', ';']).find(|p| !p.is_empty())?;
    let code = match first {
        "eng" | "english" => "en",
        "fre" | "fra" | "french" | "français" | "francais" => "fr",
        "ger" | "deu" | "german" | "deutsch" => "de",
        "spa" | "spanish" | "español" | "espanol" => "es",
        "ita" | "italian" | "italiano" => "it",
        "por" | "portuguese" | "português" | "portugues" => "pt",
        "dut" | "nld" | "dutch" | "nederlands" => "nl",
        "rus" | "russian" => "ru",
        "jpn" | "japanese" => "ja",
        "chi" | "zho" | "chinese" => "zh",
        "kor" | "korean" => "ko",
        "ara" | "arabic" => "ar",
        "pol" | "polish" | "polski" => "pl",
        "swe" | "swedish" | "svenska" => "sv",
        "dan" | "danish" | "dansk" => "da",
        "nor" | "nob" | "norwegian" | "norsk" => "no",
        "fin" | "finnish" | "suomi" => "fi",
        "gre" | "ell" | "greek" => "el",
        "tur" | "turkish" => "tr",
        "heb" | "hebrew" => "he",
        "hin" | "hindi" => "hi",
        "lat" | "latin" => "la",
        "und" | "unknown" | "mul" | "zxx" => return None,
        other => other,
    };
    Some(code.to_string())
}

/// `%` and `_` typed by the user match themselves, not anything.
/// The search matching a book's title, author or series, with the pattern in ?n.
fn main_match(n: usize) -> String {
    format!(
        "(tbv_fold({TITLE}) LIKE ?{n} ESCAPE '\\' \
          OR tbv_fold({AUTHORS}) LIKE ?{n} ESCAPE '\\' \
          OR tbv_people({AUTHORS}) LIKE ?{n} ESCAPE '\\' \
          OR tbv_fold(COALESCE({SERIES}, '')) LIKE ?{n} ESCAPE '\\')"
    )
}

/// What's typed in a search box as the pieces to look for: each word on its
/// own, and "words in quotes" kept together as one piece. Lowercased; empty
/// when nothing but spaces (or empty quotes) was typed.
pub fn search_terms(text: &str) -> Vec<String> {
    let mut terms = Vec::new();
    for (i, part) in text.split('"').enumerate() {
        if i % 2 == 1 {
            // Inside quotes: one piece, its inner spaces kept as typed (an unclosed quote runs to the end).
            let phrase = part.split_whitespace().collect::<Vec<_>>().join(" ");
            if !phrase.is_empty() {
                terms.push(phrase.to_lowercase());
            }
        } else {
            terms.extend(part.split_whitespace().map(str::to_lowercase));
        }
    }
    terms
}

/// Whether every piece of a search is somewhere in `text` (already lowercased).
pub fn matches_terms(text: &str, terms: &[String]) -> bool {
    terms.iter().all(|t| text.contains(t.as_str()))
}

fn like_pattern(text: &str) -> String {
    let escaped = text
        .replace('\\', "\\\\")
        .replace('%', "\\%")
        .replace('_', "\\_");
    format!("%{}%", escaped.to_lowercase())
}

/// One set of Library filters: a book matches when it has any of the
/// names in each list that isn't empty.
struct Filters<'q> {
    formats: &'q [String],
    tags: &'q [String],
    genres: &'q [String],
    authors: &'q [String],
    narrators: &'q [String],
    series: &'q [String],
    languages: &'q [String],
    ratings: &'q [String],
}

/// A book's rating as whole stars, "1" to "5", or "none" when unrated (the side filter's Rating).
const RATING_STARS: &str = "(CASE WHEN COALESCE(b.stars, b.rating) IS NULL THEN 'none' \
     ELSE CAST(MAX(1, MIN(5, CAST(COALESCE(b.stars, b.rating) AS INTEGER))) AS TEXT) END)";

impl Filters<'_> {
    /// Each condition is whole in brackets and never NULL, so it can be turned round with NOT.
    fn conditions(&self, values: &mut Vec<Value>) -> Vec<String> {
        let mut conditions = Vec::new();
        let slots = |values: &mut Vec<Value>, names: Vec<String>| {
            let start = values.len() + 1;
            let slots: Vec<String> = (0..names.len()).map(|i| format!("?{}", start + i)).collect();
            values.extend(names.into_iter().map(Value::Text));
            slots.join(", ")
        };
        if !self.formats.is_empty() {
            let s = slots(values, self.formats.iter().map(|f| f.to_lowercase()).collect());
            // A book kept with copies in other formats has those formats too.
            conditions.push(format!(
                "(b.format IN ({s}) OR EXISTS (SELECT 1 FROM books c WHERE c.same_as = b.id AND c.deleted_at IS NULL AND lower(c.format) IN ({s})))"
            ));
        }
        if !self.tags.is_empty() {
            let s = slots(values, self.tags.iter().map(|t| t.trim().to_lowercase()).collect());
            conditions.push(format!(
                "(EXISTS (SELECT 1 FROM book_tags t WHERE t.book_id = b.id AND t.removed_at IS NULL AND lower(t.tag) IN ({s})))"
            ));
        }
        // Genres, authors and narrators are JSON lists: a book matches when any name does.
        // People match however their name is written: "Primo, Jaz" is "Jaz Primo".
        for (list, names, person) in [(GENRES, self.genres, false), (AUTHORS, self.authors, true), (NARRATORS, self.narrators, true)] {
            if names.is_empty() {
                continue;
            }
            // An author is one person of those with the name (author_people.rs): the first, or one told apart.
            let (keys, by) = if list == AUTHORS {
                (names.iter().map(|g| crate::author_people::person_key(g)).collect(), crate::author_people::person_sql("g.value", "b.id"))
            } else if person {
                (names.iter().map(|g| crate::people::key(g)).collect(), "tbv_person(g.value)".to_string())
            } else {
                (names.iter().map(|g| g.trim().to_lowercase()).collect(), "tbv_fold(g.value)".to_string())
            };
            let s = slots(values, keys);
            conditions.push(format!(
                "(EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid({list}) THEN {list} ELSE '[]' END) g WHERE {by} IN ({s})))"
            ));
        }
        if !self.series.is_empty() {
            let s = slots(values, self.series.iter().map(|x| x.trim().to_lowercase()).collect());
            // Its main series, or one of the others it's in.
            conditions.push(format!(
                "(tbv_fold(trim(COALESCE({SERIES}, ''))) IN ({s}) OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(o_series_list.value) \
                  THEN o_series_list.value ELSE '[]' END) j WHERE tbv_fold(trim(json_extract(j.value, '$.name'))) IN ({s})))"
            ));
        }
        if !self.languages.is_empty() {
            let s = slots(values, self.languages.iter().map(|l| language_code(l).unwrap_or_default()).collect());
            conditions.push(format!("(COALESCE(tbv_language({LANGUAGE}), '') IN ({s}))"));
        }
        if !self.ratings.is_empty() {
            let s = slots(values, self.ratings.iter().map(|r| r.trim().to_lowercase()).collect());
            conditions.push(format!("({RATING_STARS} IN ({s}))"));
        }
        conditions
    }
}

/// A book this device holds the file of, from this device's list of what it
/// holds (sync/holdings.rs). Until that list has been made once, the library's
/// own record of its files stands in.
pub(crate) const HELD_HERE: &str = "(CASE WHEN (SELECT value FROM device_settings WHERE key = 'holdings.noted') IS NULL \
     THEN EXISTS (SELECT 1 FROM local_files hl WHERE hl.book_id = b.id AND hl.path IS NOT NULL) \
     ELSE EXISTS (SELECT 1 FROM book_holders hh WHERE hh.book_id = b.id AND hh.held = 1 \
     AND hh.device_id = (SELECT value FROM device_settings WHERE key = 'sync.device_id')) END)";
const NOT_HELD_HERE: &str = "(CASE WHEN (SELECT value FROM device_settings WHERE key = 'holdings.noted') IS NULL \
     THEN NOT EXISTS (SELECT 1 FROM local_files hl WHERE hl.book_id = b.id AND hl.path IS NOT NULL) \
     ELSE NOT EXISTS (SELECT 1 FROM book_holders hh WHERE hh.book_id = b.id AND hh.held = 1 \
     AND hh.device_id = (SELECT value FROM device_settings WHERE key = 'sync.device_id')) END)";


/// A search or any filter besides Downloaded is on: stacks then hold only their
/// books that match.
fn filters_on(query: &LibraryQuery) -> bool {
    let e = &query.exclude;
    query.search.as_deref().is_some_and(|s| !search_terms(s).is_empty())
        || query.hide_read
        || query.only_read
        || [&query.formats, &query.tags, &query.genres, &query.authors, &query.narrators, &query.languages, &query.ratings]
            .iter()
            .any(|list| !list.is_empty())
        || [&e.formats, &e.tags, &e.genres, &e.authors, &e.narrators, &e.series, &e.languages, &e.ratings]
            .iter()
            .any(|list| !list.is_empty())
}

/// Downloaded or Cloud only, as a condition (None: wherever the book is).
fn location_condition(location: Option<Location>) -> Option<&'static str> {
    match location {
        // From this device's list of what it holds (sync/holdings.rs), kept by
        // one look at the book folder, not a look on disk per book (embre, 4 December).
        Some(Location::OnDevice) => Some(HELD_HERE),
        Some(Location::CloudOnly) => Some(NOT_HELD_HERE),
        None => None,
    }
}

/// The books on a shelf, as a condition (None: every book).
fn shelf_condition(shelf: Shelf) -> Option<std::borrow::Cow<'static, str>> {
    let condition = match shelf {
        Shelf::All => return None,
        Shelf::Favorites => Some("b.favorite = 1"),
        Shelf::WantToRead => Some("b.want_to_read = 1"),
        Shelf::SendToDevice => Some("b.phone_wanted = 1"),
        Shelf::InProgress => return Some(format!("b.status = 'in_progress' AND {}", crate::reader::NOT_BACKUP_BOOK).into()),
        Shelf::Read => Some("b.status IN ('read', 'dropped')"),
        Shelf::Unread => Some("b.status = 'unread'"),
    };
    condition.map(Into::into)
}

/// Whose pinned series: the Archive's or Resonance's.
#[derive(Clone, Copy)]
enum SeriesPins {
    Archive,
    Resonance,
}

impl SeriesPins {
    fn table(self) -> &'static str {
        match self {
            SeriesPins::Archive => "archive_series_pins",
            SeriesPins::Resonance => "resonance_series_pins",
        }
    }
}

impl Library {
    /// A few unfinished Archive books at random, for Sanctum's Random shelf
    /// (embre, 10 December: Shuffle was slow). One quick read picks them;
    /// books just shown (`exclude`) come back only when there aren't enough
    /// others to fill the shelf.
    pub fn random_books(&self, count: usize, exclude: &[String]) -> Result<Vec<BookPreview>> {
        let count = count.clamp(1, 20);
        let sql = format!(
            "SELECT b.id {BOOK_FROM} AND {} AND b.status NOT IN ('read', 'dropped') ORDER BY random() LIMIT {}",
            kind_condition(ItemKind::Books),
            count + exclude.len().min(40),
        );
        let drawn: Vec<String> = self.conn.prepare(&sql)?.query_map([], |r| r.get::<_, String>(0))?.collect::<rusqlite::Result<_>>()?;
        let mut chosen: Vec<String> = drawn.iter().filter(|id| !exclude.contains(id)).take(count).cloned().collect();
        for id in &drawn {
            if chosen.len() >= count {
                break;
            }
            if !chosen.contains(id) {
                chosen.push(id.clone());
            }
        }
        if chosen.is_empty() {
            return Ok(Vec::new());
        }
        let query = LibraryQuery { ids: Some(chosen.clone()), page_size: count as u32, omit_facets: true, ..Default::default() };
        let mut books = self.library_page(&query)?.books;
        books.sort_by_key(|b| chosen.iter().position(|id| id == b.id.as_str()));
        Ok(books)
    }

    pub fn library_page(&self, query: &LibraryQuery) -> Result<LibraryPage> {
        // The Hidden collection shows only hidden books; every other list leaves them out.
        let book_from = if query.hidden { crate::home::book_from_hidden() } else { BOOK_FROM.to_string() };
        let mut conditions: Vec<String> = Vec::new();
        let mut values: Vec<Value> = Vec::new();
        let mut search_rank: Option<String> = None;

        if let Some(condition) = shelf_condition(query.shelf) {
            conditions.push(condition.into_owned());
        }
        for shelf in &query.exclude.shelves {
            if let Some(condition) = shelf_condition(*shelf) {
                conditions.push(format!("NOT ({condition})"));
            }
        }

        let terms = query.search.as_deref().map(search_terms).unwrap_or_default();
        if !terms.is_empty() {
            // Each word typed is looked for on its own, and a book shows when
            // every one is found somewhere in it, so "sanderson white sand"
            // finds the White Sand books: the author's name in one place, the
            // series in another (embre, 18 December). "Quoted words" stay together.
            let mut mains = Vec::new();
            for term in &terms {
                let n = values.len() + 1;
                let main = main_match(n);
                // Beyond the title, author and series (embre, 14 November): the
                // publisher, ISBN, your tags, narrators, the description, every
                // series it's in, and its file's name. Books found by those come
                // after the ones whose title, author or series matched.
                let like = |expr: &str| format!("tbv_fold({expr}) LIKE ?{n} ESCAPE '\\'");
                let wider = [
                    like(&format!("COALESCE({PUBLISHER}, '')")),
                    like(&format!("COALESCE({ISBN}, '')")),
                    format!("EXISTS (SELECT 1 FROM book_tags t WHERE t.book_id = b.id AND t.removed_at IS NULL AND {})", like("t.tag")),
                    like(&format!("COALESCE({NARRATORS}, '')")),
                    like(&format!("COALESCE({DESCRIPTION}, '')")),
                    format!(
                        "EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(o_series_list.value) THEN o_series_list.value ELSE '[]' END) j \
                         WHERE {})",
                        like("COALESCE(json_extract(j.value, '$.name'), '')")
                    ),
                    like("COALESCE(tbv_file_name(lf.path), '')"),
                ]
                .join(" OR ");
                conditions.push(format!("({main} OR {wider})"));
                values.push(Value::Text(like_pattern(term)));
                mains.push(main);
            }
            // Books with every word in the title, author or series come first.
            search_rank = Some(format!("NOT ({}), ", mains.join(" AND ")));
        }

        // The filters chosen to show, then those chosen to leave out.
        let include = Filters {
            formats: &query.formats,
            tags: &query.tags,
            genres: &query.genres,
            authors: &query.authors,
            narrators: &query.narrators,
            series: &query.series,
            languages: &query.languages,
            ratings: &query.ratings,
        };
        let e = &query.exclude;
        let exclude = Filters {
            formats: &e.formats,
            tags: &e.tags,
            genres: &e.genres,
            authors: &e.authors,
            narrators: &e.narrators,
            series: &e.series,
            languages: &e.languages,
            ratings: &e.ratings,
        };
        for (filters, keep) in [(include, true), (exclude, false)] {
            for condition in filters.conditions(&mut values) {
                conditions.push(if keep { condition } else { format!("NOT {condition}") });
            }
        }
        if query.hide_read {
            conditions.push("b.status NOT IN ('read', 'dropped')".into());
        }
        if query.only_read {
            conditions.push("b.status IN ('read', 'dropped')".into());
        }
        if query.skip_dropped {
            conditions.push("b.status IS NOT 'dropped'".into());
        }

        if let Some(kind) = query.kind {
            conditions.push(if !query.series.is_empty() {
                // One series: its books and documents together.
                stack_kind_condition(kind)
            } else if query.group_series || query.stack_members {
                kind_with_series(kind, &book_from, query.pinned_first)
            } else {
                kind_condition(kind)
            });
        }

        if let Some(pinned) = query.pinned {
            conditions.push(if pinned { "b.pinned_at IS NOT NULL".into() } else { "b.pinned_at IS NULL".into() });
        }
        if let Some(audio_type) = &query.audio_type {
            conditions.push(format!("COALESCE(b.audio_type, 'audiobook') = ?{}", values.len() + 1));
            values.push(Value::Text(audio_type.clone()));
        }
        match query.paired {
            Some(true) => conditions.push(PAIRED.into()),
            Some(false) => conditions.push(format!("NOT {PAIRED}")),
            None => {}
        }

        let mut listed: Option<String> = None;
        if let Some(ids) = &query.ids {
            let start = values.len() + 1;
            let slots: Vec<String> = (0..ids.len()).map(|i| format!("?{}", start + i)).collect();
            values.extend(ids.iter().cloned().map(Value::Text));
            conditions.push(if ids.is_empty() { "0".into() } else { format!("b.id IN ({})", slots.join(", ")) });
            if query.sort == SortOrder::Listed && !ids.is_empty() {
                // Each book where the list has it; another copy of it (same_as) after them all.
                let cases: String = slots.iter().enumerate().map(|(i, slot)| format!(" WHEN {slot} THEN {i}")).collect();
                listed = Some(format!("CASE b.id{cases} ELSE {} END", ids.len()));
            }
        }

        if let Some(condition) = location_condition(query.location) {
            conditions.push(condition.into());
        }

        let filter: String = conditions.iter().map(|c| format!(" AND {c}")).collect();

        // Pins remain individual cards, and the first matching book in the chosen order represents each stack.
        let pins = if query.pinned_first { "b.pinned_at IS NULL, " } else { "" };
        // One series in series order: each book where it is in that series.
        // A series always reads in its own order, whatever search or turn-round
        // is on: a search only picks which books show (embre, 6 December).
        let one_series = matches!((query.sort, query.series.as_slice()), (SortOrder::Series, [_]));
        let by_series = match (query.sort, query.series.as_slice()) {
            (SortOrder::Series, [name]) => {
                let place = crate::series::order_sql(&crate::series::quoted(name));
                format!("{place} IS NULL, {place}, {}", sort_title())
            }
            _ => match &listed {
                Some(order) => format!("{order}, {}", sort_title()),
                None => order_by(query.sort),
            },
        };
        let by_series = if query.reverse && !one_series { reversed(&by_series) } else { by_series };
        let rank = if one_series { "" } else { search_rank.as_deref().unwrap_or("") };
        let order = format!("{pins}{rank}{by_series}, b.id");
        let group = format!(
            "CASE WHEN {}NULLIF(trim({SERIES}), '') IS NOT NULL THEN 'series:' || tbv_fold(trim({SERIES})) ELSE 'book:' || b.id END",
            if query.pinned_first { "b.pinned_at IS NULL AND " } else { "" },
        );
        let total_expr = if query.group_series { format!("COUNT(DISTINCT {group})") } else { "COUNT(*)".into() };
        let total: u32 = self.conn.query_row(
            &format!("SELECT {total_expr} {book_from} {filter}"),
            params_from_iter(values.iter()),
            |r| r.get(0),
        )?;

        let page_size = match query.page_size {
            0 => DEFAULT_PAGE_SIZE,
            n => n.min(MAX_PAGE_SIZE),
        };
        // The cards leading the first page count as its first places.
        let lead = query.lead_slots.min(page_size - 1);
        let page = query.page.min((total + lead).saturating_sub(1) / page_size);
        let limit = if page == 0 {
            format!("LIMIT {} OFFSET 0", page_size - lead)
        } else {
            format!("LIMIT {page_size} OFFSET {}", page * page_size - lead)
        };
        let mut series_counts = std::collections::BTreeMap::new();
        let books = if query.group_series {
            let pin_rank = if query.pinned_first { "b.pinned_at IS NULL" } else { "0" };
            let rank = if query.mix_series { "0".into() } else { format!("({group}) NOT LIKE 'series:%'") };
            let position_order = if query.mix_series && query.sort == SortOrder::Title {
                let name = format!("CASE WHEN ({group}) LIKE 'series:%' THEN trim({SERIES}) ELSE {TITLE} END");
                let by_name = sort_title_value(&name);
                let by_name = if query.reverse { reversed(&by_name) } else { by_name };
                format!("{}{by_name}, b.id", search_rank.as_deref().unwrap_or(""))
            } else { order.clone() };
            let sql = format!(
                "WITH ranked AS (
                    SELECT b.id, {pin_rank} AS pin_rank, {rank} AS series_rank, {group} AS stack,
                           COUNT(*) OVER (PARTITION BY {group}) AS matched,
                           ROW_NUMBER() OVER (PARTITION BY {group} ORDER BY {order}) AS pick,
                           ROW_NUMBER() OVER (ORDER BY {position_order}) AS position
                    {book_from} {filter}
                ), page AS (
                    SELECT id, stack, position, pin_rank, series_rank, matched FROM ranked WHERE pick = 1 ORDER BY pin_rank, series_rank, position {limit}
                )
                {BOOK_COLUMNS}, (SELECT matched FROM page WHERE page.id = b.id AND stack LIKE 'series:%') AS series_marker
                {book_from} AND b.id IN (SELECT id FROM page)
                ORDER BY (SELECT pin_rank FROM page WHERE page.id = b.id),
                         (SELECT series_rank FROM page WHERE page.id = b.id),
                         (SELECT position FROM page WHERE page.id = b.id)"
            );
            let mut statement = self.conn.prepare(&sql)?;
            let rows = statement.query_map(params_from_iter(values.iter()), |row| {
                Ok((book_from_row(row)?, row.get::<_, Option<u32>>("series_marker")?))
            })?;
            let mut books = Vec::new();
            for row in rows {
                let (book, count) = row?;
                if let Some(count) = count {
                    series_counts.insert(book.id.clone(), count);
                }
                books.push(book);
            }
            books
        } else {
            let mut statement = self.conn.prepare(&format!("{BOOK_COLUMNS} {book_from} {filter} ORDER BY {order} {limit}"))?;
            let rows = statement.query_map(params_from_iter(values.iter()), book_from_row)?;
            rows.collect::<std::result::Result<_, _>>()?
        };

        let (series_covers, series_published, series_authors) = self.stack_details(query, &books, &mut series_counts)?;
        Ok(LibraryPage {
            books,
            series_counts,
            series_covers,
            series_published,
            series_authors,
            series_names: if query.omit_facets { Vec::new() } else { self.series_names(query.kind)? },
            total,
            page,
            page_size,
            counts: if query.omit_facets { ShelfCounts::default() } else { self.shelf_counts_of(query.kind)? },
            formats: if query.omit_facets { Vec::new() } else { self.formats_in_library(query.kind)? },
            tags: if query.omit_facets { Vec::new() } else { self.all_tags()?.into_iter().map(|t| t.name).collect() },
            genres: if query.omit_facets { Vec::new() } else { self.genres_in_library(query.kind)? },
            languages: if query.omit_facets { Vec::new() } else { self.languages_in_library(query.kind)? },
            // Only audiobooks filter by author and narrator; other pages search instead.
            authors: if !query.omit_facets && query.kind == Some(ItemKind::Audiobooks) { self.people_in_library(query.kind)? } else { Vec::new() },
            narrators: if !query.omit_facets && query.kind == Some(ItemKind::Audiobooks) { self.names_in_library(NARRATORS, query.kind)? } else { Vec::new() },
            facet_counts: if query.facet_counts { Some(self.facet_counts_within(query.kind, query.audio_type.as_deref(), query.ids.as_deref())?) } else { None },
        })
    }

    fn stack_details(
        &self,
        query: &LibraryQuery,
        books: &[BookPreview],
        counts: &mut std::collections::BTreeMap<BookId, u32>,
    ) -> Result<StackDetails> {
        let names: std::collections::BTreeMap<_, _> = books.iter()
            .filter(|book| counts.contains_key(&book.id))
            .filter_map(|book| Some((book.series.as_deref()?.trim().to_lowercase(), book.id.clone())))
            .collect();
        if names.is_empty() {
            return Ok(Default::default());
        }
        let choices = serde_json::to_string(&query.series_cover_choices).unwrap_or_else(|_| "{}".into());
        let keys = serde_json::to_string(&names.keys().collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into());
        let kind = query.kind.map(|kind| format!(" AND {}", stack_kind_condition(kind))).unwrap_or_default();
        // With Downloaded (or Cloud only) on, a stack is only its books that are
        // there: its count, its cover and its author come from them, so a
        // downloaded book never shows as another book of its series that
        // isn't downloaded (embre, 3 December). Other filters keep the whole series.
        let only = location_condition(query.location).map(|c| format!(" AND {c}")).unwrap_or_default();
        let series = format!("tbv_fold(trim({SERIES}))");
        let order = sort_title();
        let sql = format!(
            "WITH candidates AS (
               SELECT b.id, COUNT(*) OVER (PARTITION BY {series}) AS owned, ROW_NUMBER() OVER (
                 PARTITION BY {series}
                 ORDER BY (b.id IS NOT COALESCE((SELECT value FROM json_each(?2) WHERE key = {series}), '')),
                          b.status IN ('read', 'dropped'), {SERIES_INDEX} IS NULL, {SERIES_INDEX}, {order}, b.id
               ) AS pick
               {BOOK_FROM}{kind}{only} AND {series} IN (SELECT value FROM json_each(?1))
             )
             {BOOK_COLUMNS}, (SELECT owned FROM candidates WHERE id = b.id) AS owned_count,
             (SELECT COUNT(*) FROM (
               SELECT json_extract(entry.value, '$.published') AS release_date
               FROM series_lists sl, json_each(sl.books) entry
               WHERE sl.id = tbv_fold(trim({SERIES})) AND sl.checked_at IS NOT NULL
             ) WHERE CASE length(release_date)
               WHEN 4 THEN date(release_date || '-12-31')
               WHEN 7 THEN date(release_date || '-01', '+1 month', '-1 day')
               WHEN 10 THEN date(release_date)
             END <= date('now')) AS published_count
             {BOOK_FROM} AND b.id IN (SELECT id FROM candidates WHERE pick = 1)"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let books = stmt.query_map(params![keys, choices], |row| {
            Ok((book_from_row(row)?, row.get::<_, u32>("owned_count")?, row.get::<_, Option<u32>>("published_count")?))
        })?;
        // With a search or a filter on, a stack holds just its books that match: its
        // count is theirs (from the page's own query), and a stack with one match
        // stays a stack of that one (embre, 5 December). Its cover is still the series'.
        let filtered = filters_on(query);
        let mut result = std::collections::BTreeMap::new();
        let mut published = std::collections::BTreeMap::new();
        for book in books {
            let (book, owned, listed) = book?;
            if let Some(id) = book.series.as_deref().and_then(|name| names.get(&name.trim().to_lowercase())) {
                if !filtered {
                    counts.insert(id.clone(), owned);
                }
                if let Some(listed) = listed.filter(|listed| *listed > owned) {
                    published.insert(id.clone(), listed);
                }
                result.insert(id.clone(), book);
            }
        }
        // There, a series with just one of its books there shows as that book.
        if !only.is_empty() && !filtered {
            counts.retain(|id, owned| !(names.values().any(|n| n == id) && *owned < 2));
            result.retain(|id, _| counts.contains_key(id));
            published.retain(|id, _| counts.contains_key(id));
        }
        let names = names.into_iter().filter(|(_, id)| counts.contains_key(id)).collect();
        Ok((result, published, self.stack_authors(&names, &format!("{kind}{only}"))?))
    }

    /// Each stack's main author: who wrote the most books of the series, and
    /// on a tie whoever wrote the earliest one.
    fn stack_authors(
        &self,
        names: &std::collections::BTreeMap<String, BookId>,
        kind: &str,
    ) -> Result<std::collections::BTreeMap<BookId, String>> {
        let keys = serde_json::to_string(&names.keys().collect::<Vec<_>>()).unwrap_or_else(|_| "[]".into());
        let series = format!("tbv_fold(trim({SERIES}))");
        let mut statement = self.conn.prepare(&format!(
            "SELECT trim({SERIES}), {FIRST_AUTHOR} AS author {BOOK_FROM}{kind}
               AND {series} IN (SELECT value FROM json_each(?1)) AND author IS NOT NULL AND trim(author) != ''
             ORDER BY {SERIES_INDEX} IS NULL, {SERIES_INDEX}, b.added_at"
        ))?;
        let rows = statement.query_map(params![keys], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
        // Per series, each author and their count, in series order.
        let mut counts: std::collections::BTreeMap<String, Vec<(String, u32)>> = Default::default();
        for row in rows {
            let (name, author) = row?;
            let list = counts.entry(name.to_lowercase()).or_default();
            match list.iter_mut().find(|(a, _)| *a == author) {
                Some((_, n)) => *n += 1,
                None => list.push((author, 1)),
            }
        }
        Ok(names
            .iter()
            .filter_map(|(name, id)| {
                let list = counts.get(name)?;
                let most = list.iter().map(|(_, n)| *n).max()?;
                list.iter().find(|(_, n)| *n == most).map(|(a, _)| (id.clone(), a.clone()))
            })
            .collect())
    }

    /// Which series have books still to download here, and which have books downloaded here,
    /// by lower-cased name: what greys out a series' Download and Remove download. One look
    /// at the library, without checking each file (embre, 21 November: checking every
    /// downloaded book's file, page after page, made a big Archive very slow).
    pub fn series_here(&self, kind: Option<ItemKind>, audio_type: Option<&str>) -> Result<SeriesHere> {
        let mut only = kind.map(|kind| format!(" AND {}", stack_kind_condition(kind))).unwrap_or_default();
        if audio_type.is_some() {
            only.push_str(" AND COALESCE(b.audio_type, 'audiobook') = ?1");
        }
        let mut statement = self.conn.prepare(&format!(
            "SELECT trim({SERIES}), MAX(lf.path IS NULL), MAX(lf.path IS NOT NULL) {BOOK_FROM}{only}
             AND NULLIF(trim({SERIES}), '') IS NOT NULL GROUP BY trim({SERIES})"
        ))?;
        let mut here = SeriesHere::default();
        let rows = statement.query_map(rusqlite::params_from_iter(audio_type), |r| Ok((r.get::<_, String>(0)?, r.get::<_, bool>(1)?, r.get::<_, bool>(2)?)))?;
        // Lower-cased here, as the page does (SQLite's lower() leaves "É" as it is).
        let (mut to_get_names, mut here_names) = (std::collections::BTreeSet::new(), std::collections::BTreeSet::new());
        for row in rows {
            let (name, to_get, downloaded) = row?;
            let name = name.to_lowercase();
            if to_get {
                to_get_names.insert(name.clone());
            }
            if downloaded {
                here_names.insert(name);
            }
        }
        here.to_get = to_get_names.into_iter().collect();
        here.here = here_names.into_iter().collect();
        Ok(here)
    }

    /// The side filter's lists for one kind of book (and one kind of audio):
    /// every author, series, tag, genre, format, language, rating and narrator,
    /// each with how many books carry it, A to Z (ratings 5 stars down).
    pub fn facet_counts(&self, kind: Option<ItemKind>, audio_type: Option<&str>) -> Result<FacetCounts> {
        self.facet_counts_within(kind, audio_type, None)
    }

    /// The side filter's counts, of only these books when `ids` is given: a
    /// compendium's own books, never the whole library's (embre, 11 December).
    pub fn facet_counts_within(&self, kind: Option<ItemKind>, audio_type: Option<&str>, ids: Option<&[String]>) -> Result<FacetCounts> {
        let mut only = kind.map(|k| format!(" AND {}", kind_condition(k))).unwrap_or_default();
        if let Some(ids) = ids {
            // Book ids are "sha256:" and hex, so they can sit in the text; anything else is left out.
            let listed: Vec<String> = ids
                .iter()
                .filter(|id| id.strip_prefix("sha256:").is_some_and(|h| !h.is_empty() && h.bytes().all(|c| c.is_ascii_hexdigit())))
                .map(|id| format!("'{id}'"))
                .collect();
            only.push_str(&if listed.is_empty() { " AND 0".to_string() } else { format!(" AND b.id IN ({})", listed.join(",")) });
        }
        // Only the four kinds of audio there are, so it can sit in the text safely.
        if let Some(t) = audio_type.filter(|t| ["audiobook", "podcast", "music", "other"].contains(t)) {
            only.push_str(&format!(" AND COALESCE(b.audio_type, 'audiobook') = '{t}'"));
        }
        let counted = |sql: String| -> Result<Vec<FacetCount>> {
            let mut statement = self.conn.prepare(&sql)?;
            let rows = statement.query_map([], |r| Ok(FacetCount { name: r.get::<_, Option<String>>(0)?.unwrap_or_default(), count: r.get(1)?, sort: None }))?;
            Ok(rows.collect::<std::result::Result<Vec<_>, _>>()?.into_iter().filter(|f| !f.name.trim().is_empty()).collect())
        };
        let list = |column: &str| -> Result<Vec<FacetCount>> {
            let fold = if column == NARRATORS { "tbv_person" } else { "tbv_fold" };
            counted(format!(
                "SELECT MIN(g.value), COUNT(DISTINCT x.id) FROM (SELECT b.id AS id, {column} AS names {BOOK_FROM}{only}) x, \
                 json_each(CASE WHEN json_valid(x.names) THEN x.names ELSE '[]' END) g WHERE trim(g.value) != '' \
                 GROUP BY {fold}(g.value) ORDER BY {fold}(g.value)"
            ))
        };
        let person = crate::author_people::person_sql("g.value", "x.id");
        let authors = counted(format!(
            "SELECT COALESCE(tbv_main_name(key), MIN(name)) || CASE WHEN instr(key, char(31)) > 0 THEN substr(key, instr(key, char(31))) ELSE '' END, \
             COUNT(DISTINCT id) FROM (SELECT x.id AS id, g.value AS name, {person} AS key FROM (SELECT b.id AS id, {AUTHORS} AS names {BOOK_FROM}{only}) x, \
             json_each(CASE WHEN json_valid(x.names) THEN x.names ELSE '[]' END) g WHERE trim(g.value) != '') GROUP BY key ORDER BY key"
        ))?;
        // Surname first, as "Sorted as" says or TBV guesses, so they fold under the surname's letter (embre, 5 December).
        let mut authors: Vec<FacetCount> = authors
            .into_iter()
            .map(|mut a| {
                let shown = crate::author_people::split(&a.name).0.to_string();
                a.sort = Some(crate::author_names::sort_name(&shown));
                a
            })
            .collect();
        authors.sort_by(|a, b| {
            let (x, y) = (a.sort.as_deref().unwrap_or_default().to_lowercase(), b.sort.as_deref().unwrap_or_default().to_lowercase());
            x.cmp(&y).then_with(|| a.name.cmp(&b.name))
        });
        let series = counted(format!(
            "SELECT MIN(trim({SERIES})), COUNT(*) {BOOK_FROM}{only} AND NULLIF(trim({SERIES}), '') IS NOT NULL \
             GROUP BY tbv_fold(trim({SERIES})) ORDER BY tbv_fold(trim({SERIES}))"
        ))?;
        let tags = counted(format!(
            "SELECT MIN(t.tag), COUNT(DISTINCT t.book_id) FROM book_tags t WHERE t.removed_at IS NULL AND t.book_id IN (SELECT b.id {BOOK_FROM}{only}) \
             GROUP BY lower(trim(t.tag)) ORDER BY lower(trim(t.tag))"
        ))?;
        // A book counts under every format it has, its other copies' too (as the format filter matches them).
        let formats = counted(format!(
            "SELECT f, COUNT(DISTINCT id) FROM (SELECT b.id AS id, lower(b.format) AS f {BOOK_FROM}{only} \
             UNION ALL SELECT c.same_as, lower(c.format) FROM books c WHERE c.deleted_at IS NULL AND c.same_as IN (SELECT b.id {BOOK_FROM}{only}) \
             ) GROUP BY f ORDER BY f"
        ))?;
        let languages = counted(format!(
            "SELECT tbv_language({LANGUAGE}) AS l, COUNT(*) {BOOK_FROM}{only} AND l IS NOT NULL GROUP BY l ORDER BY l"
        ))?;
        let mut ratings = counted(format!("SELECT {RATING_STARS} AS r, COUNT(*) {BOOK_FROM}{only} GROUP BY r"))?;
        // Five stars first, unrated last.
        ratings.sort_by_key(|r| if r.name == "none" { 10 } else { 5 - r.name.parse::<i32>().unwrap_or(0) });
        Ok(FacetCounts {
            authors,
            series,
            tags,
            genres: list(GENRES)?,
            formats,
            languages,
            ratings,
            narrators: if kind == Some(ItemKind::Audiobooks) { list(NARRATORS)? } else { Vec::new() },
        })
    }

    fn series_names(&self, kind: Option<ItemKind>) -> Result<Vec<String>> {
        let only = kind.map(|kind| format!(" AND {}", kind_condition(kind))).unwrap_or_default();
        let mut statement = self.conn.prepare(&format!(
            "SELECT MIN(trim({SERIES})) {BOOK_FROM}{only} AND NULLIF(trim({SERIES}), '') IS NOT NULL
             GROUP BY tbv_fold(trim({SERIES})) ORDER BY tbv_fold(trim({SERIES}))"
        ))?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn shelf_counts(&self) -> Result<ShelfCounts> {
        self.shelf_counts_of(None)
    }

    /// Counts for one kind of book, or all of them.
    pub fn shelf_counts_of(&self, kind: Option<ItemKind>) -> Result<ShelfCounts> {
        let only = kind.map(|k| format!(" AND {}", kind_condition(k))).unwrap_or_default();
        Ok(self.conn.query_row(
            &format!("SELECT COUNT(*),
                    COALESCE(SUM(favorite = 1), 0),
                    COALESCE(SUM(want_to_read = 1), 0),
                    COALESCE(SUM(phone_wanted = 1), 0),
                    COALESCE(SUM(status = 'in_progress'), 0),
                    COALESCE(SUM(status = 'read'), 0),
                    COALESCE(SUM(status = 'unread'), 0),
                    (SELECT COUNT(*) FROM collections WHERE deleted_at IS NULL AND kind != 'shelf')
             FROM books b WHERE deleted_at IS NULL AND same_as IS NULL AND hidden_at IS NULL{only}"),
            [],
            |r| {
                Ok(ShelfCounts {
                    all: r.get(0)?,
                    favorites: r.get(1)?,
                    want_to_read: r.get(2)?,
                    send_to_device: r.get(3)?,
                    in_progress: r.get(4)?,
                    read: r.get(5)?,
                    unread: r.get(6)?,
                    collections: r.get(7)?,
                })
            },
        )?)
    }

    fn formats_in_library(&self, kind: Option<ItemKind>) -> Result<Vec<String>> {
        let only = kind.map(|k| format!(" AND {}", kind_condition(k))).unwrap_or_default();
        let mut statement = self.conn.prepare(&format!(
            "SELECT DISTINCT format FROM books b WHERE deleted_at IS NULL{only} ORDER BY format"
        ))?;
        let rows = statement.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Every genre on books of this kind, one spelling each, A to Z.
    pub fn genres_in_library(&self, kind: Option<ItemKind>) -> Result<Vec<String>> {
        self.names_in_library(GENRES, kind)
    }

    /// The languages books of this kind are in, as codes, A to Z.
    pub fn languages_in_library(&self, kind: Option<ItemKind>) -> Result<Vec<String>> {
        let only = kind.map(|k| format!(" AND {}", kind_condition(k))).unwrap_or_default();
        let mut statement = self.conn.prepare(&format!(
            "SELECT DISTINCT tbv_language({LANGUAGE}) AS l {BOOK_FROM}{only} AND l IS NOT NULL ORDER BY l"
        ))?;
        let rows = statement.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// What the library already has for a detail, one spelling each, A to Z,
    /// so typing it can be finished from them: series, authors, genres,
    /// narrators, publishers or languages.
    pub fn detail_suggestions(&self, field: &str) -> Result<Vec<String>> {
        let text = |value: &str| -> Result<Vec<String>> {
            let mut statement = self.conn.prepare(&format!(
                "SELECT MIN(trim(v)) FROM (SELECT {value} AS v {BOOK_FROM}) WHERE v IS NOT NULL AND trim(v) != ''
                 GROUP BY tbv_fold(trim(v)) ORDER BY tbv_fold(trim(v))"
            ))?;
            let rows = statement.query_map([], |r| r.get(0))?;
            Ok(rows.collect::<std::result::Result<_, _>>()?)
        };
        match field {
            "series" => {
                let mut names = text(SERIES)?;
                // And the series books are in besides their main one.
                let mut statement = self.conn.prepare(
                    "SELECT DISTINCT trim(json_extract(j.value, '$.name')) FROM metadata_overrides o, json_each(CASE WHEN json_valid(o.value) THEN o.value ELSE '[]' END) j
                     JOIN books b ON b.id = o.book_id AND b.deleted_at IS NULL
                     WHERE o.field = 'series_list'",
                )?;
                for name in statement.query_map([], |r| r.get::<_, Option<String>>(0))? {
                    if let Some(name) = name?.filter(|n| !n.is_empty()) {
                        if !names.iter().any(|n| n.to_lowercase() == name.to_lowercase()) {
                            names.push(name);
                        }
                    }
                }
                names.sort_by_key(|n| n.to_lowercase());
                Ok(names)
            }
            // Titles too, for watching a book (embre, 4 December).
            "title" => text(TITLE),
            "publisher" => text(crate::home::PUBLISHER),
            "language" => self.languages_in_library(None),
            "authors" => self.names_in_library(AUTHORS, None),
            "genres" => self.names_in_library(GENRES, None),
            "narrators" => self.names_in_library(NARRATORS, None),
            other => Err(Error::Unsuitable(format!("TBV doesn't suggest {other}"))),
        }
    }

    /// Every author on books of this kind, A to Z: one each, and two (or more)
    /// where people with one name are told apart, the others with their tag
    /// after the name (author_people.rs), for filtering by one of them.
    fn people_in_library(&self, kind: Option<ItemKind>) -> Result<Vec<String>> {
        let only = kind.map(|k| format!(" AND {}", kind_condition(k))).unwrap_or_default();
        let person = crate::author_people::person_sql("g.value", "x.id");
        let mut statement = self.conn.prepare(&format!(
            "SELECT COALESCE(tbv_main_name(key), MIN(name)) || CASE WHEN instr(key, char(31)) > 0 THEN substr(key, instr(key, char(31))) ELSE '' END FROM \
             (SELECT g.value AS name, {person} AS key FROM (SELECT b.id AS id, {AUTHORS} AS names {BOOK_FROM}{only}) x, \
              json_each(CASE WHEN json_valid(x.names) THEN x.names ELSE '[]' END) g WHERE trim(g.value) != '') \
             GROUP BY key ORDER BY key"
        ))?;
        let rows = statement.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// Every name in a list column (genres, authors, narrators) on books of
    /// this kind, one spelling each, A to Z.
    fn names_in_library(&self, list: &str, kind: Option<ItemKind>) -> Result<Vec<String>> {
        let only = kind.map(|k| format!(" AND {}", kind_condition(k))).unwrap_or_default();
        // Both spellings of a person are one name in the list.
        let fold = if list == AUTHORS || list == NARRATORS { "tbv_person" } else { "tbv_fold" };
        // A person with other names shows as the one the others are the same as.
        let shown = if list == AUTHORS { "COALESCE(tbv_main_name(tbv_person(g.value)), MIN(g.value))" } else { "MIN(g.value)" };
        let mut statement = self.conn.prepare(&format!(
            "SELECT {shown} FROM (SELECT {list} AS names {BOOK_FROM}{only}) x, json_each(CASE WHEN json_valid(x.names) THEN x.names ELSE '[]' END) g
             WHERE trim(g.value) != ''
             GROUP BY {fold}(g.value) ORDER BY {fold}(g.value)"
        ))?;
        let rows = statement.query_map([], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    /// The Archive's pinned series, by the name as pinned.
    pub fn archive_series_pins(&self) -> Result<Vec<String>> {
        self.series_pins(SeriesPins::Archive)
    }

    pub fn set_archive_series_pin(&self, label: &str, pinned: bool) -> Result<()> {
        self.set_series_pin(SeriesPins::Archive, label, pinned)
    }

    /// Resonance's pinned series (embre, 28 December), apart from the Archive's.
    pub fn resonance_series_pins(&self) -> Result<Vec<String>> {
        self.series_pins(SeriesPins::Resonance)
    }

    pub fn set_resonance_series_pin(&self, label: &str, pinned: bool) -> Result<()> {
        self.set_series_pin(SeriesPins::Resonance, label, pinned)
    }

    fn series_pins(&self, place: SeriesPins) -> Result<Vec<String>> {
        let table = place.table();
        let mut statement = self.conn.prepare(&format!("SELECT label FROM {table} WHERE pinned_at IS NOT NULL ORDER BY name"))?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    fn set_series_pin(&self, place: SeriesPins, label: &str, pinned: bool) -> Result<()> {
        let table = place.table();
        let label = label.trim();
        if label.is_empty() { return Err(Error::Unsuitable("Choose a series to pin.".into())); }
        let name = label.to_lowercase();
        let tx = self.conn.unchecked_transaction()?;
        let already: bool = tx.query_row(
            &format!("SELECT EXISTS(SELECT 1 FROM {table} WHERE name = ?1 AND pinned_at IS NOT NULL)"),
            params![name], |row| row.get(0),
        )?;
        if already == pinned { return Ok(()); }
        if pinned { Self::check_archive_pin_limit(&tx)?; }
        let at = pinned.then(crate::time::now_utc);
        tx.execute(
            &format!("INSERT INTO {table} (name, label, pinned_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(name) DO UPDATE SET label = excluded.label, pinned_at = excluded.pinned_at"),
            params![name, label, at],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// Series you've favourited, by the name as you gave it. Favouriting a
    /// series favourites the stack, not each book in it.
    pub fn favourite_series(&self) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare("SELECT label FROM series_favourites WHERE favourite_at IS NOT NULL ORDER BY favourite_at DESC")?;
        let rows = statement.query_map([], |row| row.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub fn set_series_favourite(&self, label: &str, favourite: bool) -> Result<()> {
        let label = label.trim();
        if label.is_empty() { return Err(Error::Unsuitable("Choose a series to favourite.".into())); }
        let name = label.to_lowercase();
        let tx = self.conn.unchecked_transaction()?;
        let already: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM series_favourites WHERE name = ?1 AND favourite_at IS NOT NULL)",
            params![name], |row| row.get(0),
        )?;
        if already != favourite {
            let at = favourite.then(crate::time::now_utc);
            tx.execute(
                "INSERT INTO series_favourites (name, label, favourite_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(name) DO UPDATE SET label = excluded.label, favourite_at = excluded.favourite_at",
                params![name, label, at],
            )?;
        }
        if !favourite { Self::drop_top(&tx, &format!("series:{name}"))?; }
        tx.commit()?;
        Ok(())
    }

    /// The Top five, oldest first: favourite books ("book:<id>") and
    /// series ("series:<name>"). A book or series that stopped being a
    /// favourite, or a book that was deleted, isn't listed.
    pub fn top_favourites(&self) -> Result<Vec<TopFavourite>> {
        // Two devices can each add a fifth before they sync; the earliest five are the Top five then
        // (by key when two share a time, so every device agrees).
        let mut statement = self.conn.prepare(&format!("SELECT t.key, t.label FROM top_favourites t WHERE {} ORDER BY t.top_at, t.key LIMIT {TOP_FIVE}", Self::LIVE_TOP))?;
        let rows = statement.query_map([], |row| Ok(TopFavourite { key: row.get(0)?, label: row.get(1)? }))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    const LIVE_TOP: &'static str = "t.top_at IS NOT NULL AND (
        (t.key LIKE 'book:%' AND EXISTS(SELECT 1 FROM books b WHERE b.id = substr(t.key, 6) AND b.favorite = 1 AND b.deleted_at IS NULL))
        OR (t.key LIKE 'series:%' AND EXISTS(SELECT 1 FROM series_favourites s WHERE s.name = substr(t.key, 8) AND s.favourite_at IS NOT NULL)))";

    /// Adds a favourite book or series to the Top five, or takes it out.
    /// A sixth is refused; the app asks which one to replace.
    pub fn set_top_favourite(&self, key: &str, label: &str, top: bool) -> Result<()> {
        let key = match key.split_once(':') {
            Some(("book", id)) if !id.is_empty() => format!("book:{id}"),
            Some(("series", name)) if !name.trim().is_empty() => format!("series:{}", name.trim().to_lowercase()),
            _ => return Err(Error::Unsuitable("Only a book or a series can be in the Top five.".into())),
        };
        let tx = self.conn.unchecked_transaction()?;
        if !top {
            Self::drop_top(&tx, &key)?;
            tx.commit()?;
            return Ok(());
        }
        let favourite: bool = match key.split_once(':') {
            Some(("book", id)) => tx.query_row("SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1 AND favorite = 1 AND deleted_at IS NULL)", params![id], |r| r.get(0))?,
            Some((_, name)) => tx.query_row("SELECT EXISTS(SELECT 1 FROM series_favourites WHERE name = ?1 AND favourite_at IS NOT NULL)", params![name], |r| r.get(0))?,
            None => false,
        };
        if !favourite { return Err(Error::Unsuitable("Add it to your favourites first.".into())); }
        let (already, count): (bool, u32) = tx.query_row(
            &format!("SELECT COALESCE(SUM(t.key = ?1), 0) > 0, COUNT(*) FROM top_favourites t WHERE {}", Self::LIVE_TOP),
            params![key], |r| Ok((r.get(0)?, r.get(1)?)),
        )?;
        if already { return Ok(()); }
        if count >= TOP_FIVE { return Err(Error::Unsuitable(TOP_FIVE_FULL.into())); }
        tx.execute(
            "INSERT INTO top_favourites (key, label, top_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(key) DO UPDATE SET label = excluded.label, top_at = excluded.top_at",
            params![key, label.trim(), crate::time::now_utc()],
        )?;
        tx.commit()?;
        Ok(())
    }

    fn drop_top(conn: &rusqlite::Connection, key: &str) -> Result<()> {
        conn.execute("UPDATE top_favourites SET top_at = NULL WHERE key = ?1 AND top_at IS NOT NULL", params![key])?;
        Ok(())
    }

    fn check_archive_pin_limit(conn: &rusqlite::Connection) -> Result<()> {
        let count: u32 = conn.query_row(
            "SELECT (SELECT COUNT(*) FROM books WHERE pinned_at IS NOT NULL AND deleted_at IS NULL AND same_as IS NULL AND hidden_at IS NULL)
                  + (SELECT COUNT(*) FROM archive_series_pins WHERE pinned_at IS NOT NULL)
                  + (SELECT COUNT(*) FROM resonance_series_pins WHERE pinned_at IS NOT NULL)",
            [], |row| row.get(0),
        )?;
        if count >= 10 {
            return Err(Error::Unsuitable("Ten pins at most, across the Archive and Resonance. Unpin a book or series first.".into()));
        }
        Ok(())
    }

    pub fn set_pinned(&self, book_id: &str, pinned: bool) -> Result<()> {
        // Only a real change is written, so syncing doesn't send pins that didn't move.
        if pinned {
            let tx = self.conn.unchecked_transaction()?;
            let can_pin: bool = tx.query_row(
                "SELECT EXISTS(SELECT 1 FROM books WHERE id = ?1 AND pinned_at IS NULL AND deleted_at IS NULL AND same_as IS NULL)",
                params![book_id],
                |row| row.get(0),
            )?;
            if can_pin {
                Self::check_archive_pin_limit(&tx)?;
                tx.execute("UPDATE books SET pinned_at = ?2 WHERE id = ?1", params![book_id, crate::time::now_utc()])?;
            }
            tx.commit()?;
        } else {
            self.conn.execute("UPDATE books SET pinned_at = NULL WHERE id = ?1 AND pinned_at IS NOT NULL", params![book_id])?;
        }
        Ok(())
    }

    pub fn set_audio_type(&self, book_id: &str, kind: Option<&str>) -> Result<()> {
        if kind.is_some_and(|kind| !matches!(kind, "audiobook" | "podcast" | "music" | "other")) {
            return Err(Error::Unsuitable("Choose an audio type.".into()));
        }
        let changed = self.conn.execute(
            &format!("UPDATE books AS b SET audio_type = ?2 WHERE id = ?1 AND deleted_at IS NULL AND {}", kind_condition(ItemKind::Audiobooks)),
            params![book_id, kind],
        )?;
        if changed == 0 { return Err(Error::Unsuitable("This audio item is no longer in Resonance.".into())); }
        Ok(())
    }

    pub fn set_favorite(&self, book_id: &str, favorite: bool) -> Result<()> {
        self.conn.execute(
            "UPDATE books SET favorite = ?2 WHERE id = ?1",
            params![book_id, favorite],
        )?;
        if !favorite { Self::drop_top(&self.conn, &format!("book:{book_id}"))?; }
        Ok(())
    }

    /// Sets your rating in quarter stars, 0.25 to 5, or clears it with
    /// `None`. Whole stars (`rating`) are kept too, for older devices.
    pub fn set_rating(&self, book_id: &str, stars: Option<f64>) -> Result<()> {
        if stars.is_some_and(|s| !(0.25..=5.0).contains(&s) || (s * 4.0).fract() != 0.0) {
            return Err(Error::Unsuitable("a rating is a quarter star to 5 stars".into()));
        }
        let whole = stars.map(|s| s.round().clamp(1.0, 5.0) as u8);
        self.conn.execute("UPDATE books SET stars = ?2, rating = ?3 WHERE id = ?1", params![book_id, stars, whole])?;
        self.remember_reading(book_id)?;
        Ok(())
    }

    pub fn set_want_to_read(&self, book_id: &str, want: bool) -> Result<()> {
        self.update_up_next(book_id, want, None)
    }

    pub fn update_up_next(&self, book_id: &str, want: bool, replace: Option<&str>) -> Result<()> {
        let tx = self.conn.unchecked_transaction()?;
        let current: Option<bool> = tx.query_row(
            "SELECT want_to_read FROM books WHERE id = ?1 AND deleted_at IS NULL AND same_as IS NULL",
            params![book_id],
            |row| row.get(0),
        ).optional()?;
        if current.is_none_or(|current| current == want) {
            return Ok(());
        }
        if want {
            let count: u32 = tx.query_row(
                "SELECT COUNT(*) FROM books WHERE want_to_read = 1 AND deleted_at IS NULL AND same_as IS NULL",
                [],
                |row| row.get(0),
            )?;
            if count > UP_NEXT_LIMIT {
                return Err(Error::Unsuitable(format!("The Queue Shelf already holds more than {UP_NEXT_LIMIT} books. Remove books before adding another.")));
            }
            if let Some(old) = replace {
                let changed = tx.execute(
                    "UPDATE books SET want_to_read = 0 WHERE id = ?1 AND want_to_read = 1 AND deleted_at IS NULL AND same_as IS NULL",
                    params![old],
                )?;
                if changed == 0 {
                    return Err(Error::Unsuitable("That book is no longer on the Queue Shelf. Choose another book.".into()));
                }
            } else if count == UP_NEXT_LIMIT {
                return Err(Error::Unsuitable("The Queue Shelf is full.".into()));
            }
        }
        tx.execute("UPDATE books SET want_to_read = ?2 WHERE id = ?1", params![book_id, want])?;
        tx.commit()?;
        Ok(())
    }
}

/// See [`Library::series_here`].
#[derive(Debug, Clone, Default, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesHere {
    pub to_get: Vec<String>,
    pub here: Vec<String>,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::{write_test_epub, write_test_epub_with};
    use crate::library::tests::open_temp_library;
    use std::path::Path;

    fn add(library: &mut Library, dir: &Path, title: &str, author: &str) -> String {
        add_with(library, dir, title, author, "")
    }

    #[test]
    fn random_books_skip_finished_books_and_the_last_draw() {
        let (dir, mut library) = open_temp_library();
        let ids: Vec<String> = ["Carmilla", "Emma", "Dracula", "Persuasion"].iter().map(|t| add(&mut library, dir.path(), t, "Someone")).collect();
        library.set_status(&ids[3], crate::model::ReadStatus::Read).unwrap();
        for _ in 0..10 {
            let books = library.random_books(5, &[]).unwrap();
            assert_eq!(books.len(), 3);
            assert!(!books.iter().any(|b| b.id.as_str() == ids[3]));
        }
        // Books just shown come back only to fill the shelf.
        let books = library.random_books(2, &[ids[0].clone()]).unwrap();
        assert_eq!(books.len(), 2);
        assert!(!books.iter().any(|b| b.id.as_str() == ids[0]));
        assert_eq!(library.random_books(5, &ids).unwrap().len(), 3);
    }

    fn add_with(
        library: &mut Library,
        dir: &Path,
        title: &str,
        author: &str,
        extra: &str,
    ) -> String {
        let path = dir.join(format!("{title}.epub"));
        write_test_epub_with(&path, title, author, false, extra);
        std::thread::sleep(std::time::Duration::from_millis(3));
        match &library.import_files(&[path])[0] {
            ImportResult::Imported { book_id, .. } => book_id.clone(),
            other => panic!("{other:?}"),
        }
    }

    fn titles(page: &LibraryPage) -> Vec<&str> {
        page.books.iter().map(|b| b.title.as_str()).collect()
    }

    fn query(f: impl FnOnce(&mut LibraryQuery)) -> LibraryQuery {
        let mut q = LibraryQuery::default();
        f(&mut q);
        q
    }

    #[test]
    fn a_compendium_shows_in_its_own_order_with_its_own_counts() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Dracula", "Bram Stoker");
        let b = add(&mut library, dir.path(), "Carmilla", "Sheridan Le Fanu");
        add(&mut library, dir.path(), "Emma", "Jane Austen");
        let listed = |reverse: bool| {
            let page = library
                .library_page(&query(|q| {
                    q.sort = SortOrder::Listed;
                    q.reverse = reverse;
                    q.ids = Some(vec![a.clone(), b.clone()]);
                    q.page_size = 10;
                }))
                .unwrap();
            titles(&page).into_iter().map(str::to_string).collect::<Vec<_>>()
        };
        assert_eq!(listed(false), ["Dracula", "Carmilla"]);
        assert_eq!(listed(true), ["Carmilla", "Dracula"]);
        let counts = library.facet_counts_within(None, None, Some(&[b.clone(), "not an id' OR 1=1 --".into()])).unwrap();
        assert_eq!(counts.authors.iter().map(|f| f.name.as_str()).collect::<Vec<_>>(), ["Sheridan Le Fanu"]);
    }

    #[test]
    fn filters_can_leave_books_out_as_well_as_pick_them() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Dracula", "Bram Stoker");
        let b = add(&mut library, dir.path(), "Carmilla", "Sheridan Le Fanu");
        add(&mut library, dir.path(), "Emma", "Jane Austen");
        library.add_tag(&[a.clone(), b.clone()], "Gothic").unwrap();
        library.set_status(&a, ReadStatus::Read).unwrap();
        let sorted = |f: &dyn Fn(&mut LibraryQuery)| {
            let page = library.library_page(&query(|q| {
                q.sort = SortOrder::Title;
                f(q)
            }));
            titles(&page.unwrap()).into_iter().map(str::to_string).collect::<Vec<_>>()
        };
        assert_eq!(sorted(&|q| q.exclude.tags = vec!["gothic".into()]), ["Emma"]);
        assert_eq!(sorted(&|q| q.exclude.authors = vec!["Jane Austen".into()]), ["Carmilla", "Dracula"]);
        // Both at once: Gothic books, but not Le Fanu's.
        assert_eq!(
            sorted(&|q| {
                q.tags = vec!["Gothic".into()];
                q.exclude.authors = vec!["sheridan le fanu".into()];
            }),
            ["Dracula"]
        );
        // Of some chosen books, only those the search still shows.
        let (a2, b2) = (a.clone(), b.clone());
        assert_eq!(
            sorted(&|q| {
                q.ids = Some(vec![a2.clone(), b2.clone()]);
                q.search = Some("carm".into());
            }),
            ["Carmilla"]
        );
        assert!(sorted(&|q| q.ids = Some(Vec::new())).is_empty());
        // Books with no series or language aren't left out by mistake.
        assert_eq!(sorted(&|q| q.exclude.series = vec!["Discworld".into()]).len(), 3);
        assert_eq!(sorted(&|q| q.exclude.languages = vec!["fr".into()]).len(), 3);
        assert_eq!(sorted(&|q| q.hide_read = true), ["Carmilla", "Emma"]);
        // A shelf left out: the same, by its second click in Filter.
        assert_eq!(sorted(&|q| q.exclude.shelves = vec![Shelf::Read]), ["Carmilla", "Emma"]);
    }

    #[test]
    fn the_last_read_lookup_keeps_finished_books_and_skips_dropped_ones() {
        // embre, 28 December: Last read is the last book opened, finished or not,
        // but never a dropped one.
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Dracula", "Bram Stoker");
        let b = add(&mut library, dir.path(), "Carmilla", "Sheridan Le Fanu");
        library.conn.execute("UPDATE books SET last_opened_at = '2026-12-01T00:00:00Z' WHERE id = ?1", [&a]).unwrap();
        library.conn.execute("UPDATE books SET last_opened_at = '2026-12-02T00:00:00Z' WHERE id = ?1", [&b]).unwrap();
        let lead = |library: &Library| {
            let page = library.library_page(&query(|q| {
                q.sort = SortOrder::RecentlyOpened;
                q.page_size = 1;
                q.skip_dropped = true;
            }));
            titles(&page.unwrap()).into_iter().map(str::to_string).collect::<Vec<_>>()
        };
        library.set_status(&b, ReadStatus::Read).unwrap();
        assert_eq!(lead(&library), ["Carmilla"]);
        library.set_status(&b, ReadStatus::Dropped).unwrap();
        assert_eq!(lead(&library), ["Dracula"]);
        // Only that lookup skips them: the Archive's own list is unchanged here.
        let all = library.library_page(&query(|q| q.sort = SortOrder::Title)).unwrap();
        assert_eq!(titles(&all), ["Carmilla", "Dracula"]);
    }

    #[test]
    fn the_side_filter_counts_names_and_picks_by_rating_and_finished() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Dracula", "Bram Stoker");
        let b = add(&mut library, dir.path(), "Carmilla", "Sheridan Le Fanu");
        let emma = add(&mut library, dir.path(), "Emma", "Jane Austen");
        // Emma's other copy, a MOBI: counted under MOBI too.
        let copy = add(&mut library, dir.path(), "Emma Copy", "Jane Austen");
        library.conn.execute("UPDATE books SET format = 'mobi', same_as = ?1 WHERE id = ?2", rusqlite::params![emma, copy]).unwrap();
        library.add_tag(&[a.clone(), b.clone()], "Gothic").unwrap();
        library.set_status(&a, ReadStatus::Read).unwrap();
        library.set_rating(&a, Some(4.5)).unwrap();
        library.set_rating(&b, Some(2.0)).unwrap();
        let sorted = |f: &dyn Fn(&mut LibraryQuery)| {
            let page = library.library_page(&query(|q| {
                q.sort = SortOrder::Title;
                f(q)
            }));
            titles(&page.unwrap()).into_iter().map(str::to_string).collect::<Vec<_>>()
        };
        assert_eq!(sorted(&|q| q.ratings = vec!["4".into()]), ["Dracula"]);
        assert_eq!(sorted(&|q| q.ratings = vec!["none".into()]), ["Emma"]);
        assert_eq!(sorted(&|q| q.exclude.ratings = vec!["none".into()]), ["Carmilla", "Dracula"]);
        assert_eq!(sorted(&|q| q.only_read = true), ["Dracula"]);
        let counts = library.facet_counts(None, None).unwrap();
        assert_eq!(counts.tags, [FacetCount { name: "Gothic".into(), count: 2, sort: None }]);
        assert_eq!(counts.ratings.iter().map(|r| (r.name.as_str(), r.count)).collect::<Vec<_>>(), [("4", 1), ("2", 1), ("none", 1)]);
        assert_eq!(counts.authors.len(), 3);
        assert!(counts.formats.iter().any(|f| f.name == "epub" && f.count == 3));
        assert!(counts.formats.iter().any(|f| f.name == "mobi" && f.count == 1), "{:?}", counts.formats);
        let page = library.library_page(&query(|q| q.facet_counts = true)).unwrap();
        assert!(page.facet_counts.is_some());
    }

    #[test]
    fn an_author_is_found_and_counted_once_whichever_way_round() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Star Druid", "Primo, Jaz");
        add(&mut library, dir.path(), "Moon Druid", "Jaz Primo");
        add(&mut library, dir.path(), "Emma", "Jane Austen");
        let found = |f: &dyn Fn(&mut LibraryQuery)| {
            let mut got: Vec<String> = titles(&library.library_page(&query(|q| f(q))).unwrap()).into_iter().map(str::to_string).collect();
            got.sort();
            got
        };
        assert_eq!(found(&|q| q.search = Some("jaz primo".into())), ["Moon Druid", "Star Druid"]);
        assert_eq!(found(&|q| q.search = Some("primo jaz".into())), ["Moon Druid", "Star Druid"]);
        assert_eq!(found(&|q| q.authors = vec!["Jaz Primo".into()]), ["Moon Druid", "Star Druid"]);
        let names = library.names_in_library(AUTHORS, None).unwrap();
        assert_eq!(names.iter().filter(|n| crate::people::key(n) == "jaz primo").count(), 1, "{names:?}");
    }

    #[test]
    fn two_people_with_one_name_are_told_apart() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Make It So", "Patrick Stewart");
        add(&mut library, dir.path(), "The Land of Chaos", "Patrick Stewart");
        add(&mut library, dir.path(), "The Land of Chaos 7", "Stewart, Patrick");
        let books = library.author_books("Patrick Stewart").unwrap();
        assert_eq!(books.iter().map(|b| b.title.as_str()).collect::<Vec<_>>(), ["Make It So", "The Land of Chaos", "The Land of Chaos 7"]);
        let actor = books[0].id.clone();
        let found = |library: &Library, value: &str| {
            let mut got: Vec<String> = titles(&library.library_page(&query(|q| q.authors = vec![value.into()])).unwrap()).into_iter().map(str::to_string).collect();
            got.sort();
            got
        };
        assert_eq!(found(&library, "Patrick Stewart").len(), 3);
        // The actor set apart: his book is his alone, and the other two stay with the first Patrick Stewart.
        let after = library.separate_author("Patrick Stewart", &actor, &[]).unwrap();
        assert!(after[0].person.is_some() && after[1].person.is_none() && after[2].person.is_none());
        assert_eq!(found(&library, "Patrick Stewart"), ["The Land of Chaos", "The Land of Chaos 7"]);
        let filter = library.author_filter(&actor, "Patrick Stewart").unwrap();
        assert_eq!(found(&library, &filter), ["Make It So"]);
        let people = library.people_in_library(None).unwrap();
        assert_eq!(people.iter().filter(|p| crate::author_people::split(p).0 == "Patrick Stewart" || p.starts_with("Stewart")).count(), 2, "{people:?}");
        assert!(people.contains(&filter), "{people:?}");
        // Everything chosen: one person again.
        let ids: Vec<String> = after.iter().map(|b| b.id.clone()).collect();
        assert!(library.separate_author("Patrick Stewart", &actor, &ids).unwrap().iter().all(|b| b.person.is_none()));
        assert_eq!(found(&library, "Patrick Stewart").len(), 3);
    }

    #[test]
    fn an_authors_own_screen_lists_their_books_and_moves_one_apart() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Make It So", "Patrick Stewart");
        add(&mut library, dir.path(), "The Land of Chaos", "Patrick Stewart");
        add(&mut library, dir.path(), "Night Harbour", "Stewart, Patrick");
        add(&mut library, dir.path(), "Under Another Name", "Pat Stuart");
        let id_of = |library: &Library, title: &str| library.author_books("Patrick Stewart").unwrap().into_iter().find(|b| b.title == title).map(|b| b.id);
        let chaos = id_of(&library, "The Land of Chaos").unwrap();
        let actor = id_of(&library, "Make It So").unwrap();
        let listed = |library: &Library, id: &str| library.person_books(Some(id), "Patrick Stewart").unwrap().into_iter().map(|b| b.title).collect::<Vec<_>>();
        assert_eq!(listed(&library, &chaos), ["Make It So", "Night Harbour", "The Land of Chaos"]);
        // A pen name's books are theirs too.
        library.set_pen_names("Patrick Stewart", &["Pat Stuart".into()]).unwrap();
        assert_eq!(listed(&library, &chaos), ["Make It So", "Night Harbour", "The Land of Chaos", "Under Another Name"]);
        // Opened from the pen name: the whole person, the same list.
        let under_pen = library.author_books("Pat Stuart").unwrap()[0].id.clone();
        assert_eq!(library.person_books(Some(&under_pen), "Pat Stuart").unwrap().len(), 4);
        let flags: Vec<(String, bool)> = library.person_books(Some(&chaos), "Patrick Stewart").unwrap().into_iter().map(|b| (b.title, b.pen_name)).collect();
        assert!(flags.iter().all(|(t, pen)| *pen == (t == "Under Another Name")), "{flags:?}");
        // "A different Patrick Stewart wrote this".
        library.set_book_person(&actor, "Patrick Stewart", None, true).unwrap();
        assert_eq!(listed(&library, &chaos), ["Night Harbour", "The Land of Chaos", "Under Another Name"]);
        assert_eq!(listed(&library, &actor), ["Make It So"]);
        // And back with the first one.
        library.set_book_person(&actor, "Patrick Stewart", None, false).unwrap();
        assert_eq!(listed(&library, &actor).len(), 4);
        library.set_pen_names("Patrick Stewart", &[]).unwrap();
    }

    #[test]
    fn empty_library_is_one_empty_page() {
        let (_dir, library) = open_temp_library();
        let page = library.library_page(&LibraryQuery::default()).unwrap();
        assert!(page.books.is_empty());
        assert_eq!(
            (page.total, page.page, page.page_size),
            (0, 0, DEFAULT_PAGE_SIZE)
        );
        assert_eq!(page.counts, ShelfCounts::default());
    }

    #[test]
    fn every_sort_turns_round_and_books_missing_the_detail_stay_last() {
        let (dir, mut library) = open_temp_library();
        for (t, a) in [("Beta", "Brontë"), ("Alpha", "Austen"), ("Gamma", "")] {
            add(&mut library, dir.path(), t, a);
        }
        let sorted = |sort, reverse| -> Vec<String> {
            let page = library.library_page(&query(|q| { q.sort = sort; q.reverse = reverse; })).unwrap();
            titles(&page).into_iter().map(String::from).collect()
        };
        assert_eq!(sorted(SortOrder::Title, false), ["Alpha", "Beta", "Gamma"]);
        assert_eq!(sorted(SortOrder::Title, true), ["Gamma", "Beta", "Alpha"]);
        assert_eq!(sorted(SortOrder::RecentlyAdded, true), sorted(SortOrder::RecentlyAdded, false).into_iter().rev().collect::<Vec<_>>());
        for sort in [SortOrder::RecentlyOpened, SortOrder::Author, SortOrder::Series, SortOrder::Genre, SortOrder::Language, SortOrder::Progress, SortOrder::Rating] {
            assert_eq!(sorted(sort, true).len(), 3);
        }
        assert_eq!(super::reversed("x IS NULL, x COLLATE NOCASE, substr((t), 5) DESC"), "x IS NULL, x COLLATE NOCASE DESC, substr((t), 5)");
    }

    #[test]
    fn cards_leading_the_first_page_take_its_first_places() {
        let (dir, mut library) = open_temp_library();
        for t in ["A1", "A2", "A3", "A4", "A5", "A6", "A7", "A8"] {
            add(&mut library, dir.path(), t, "X");
        }
        let page = |n| {
            library
                .library_page(&query(|q| {
                    q.sort = SortOrder::Title;
                    q.page = n;
                    q.page_size = 3;
                    q.lead_slots = 2;
                }))
                .unwrap()
        };
        // Two cards and one book, then three books a page, with nothing skipped or shown twice.
        assert_eq!(titles(&page(0)), ["A1"]);
        assert_eq!(titles(&page(1)), ["A2", "A3", "A4"]);
        assert_eq!(titles(&page(2)), ["A5", "A6", "A7"]);
        assert_eq!(titles(&page(3)), ["A8"]);
        // Past the end: the last page.
        assert_eq!(page(9).page, 3);
    }

    #[test]
    fn sorts_by_title_ignoring_leading_articles_and_case() {
        let (dir, mut library) = open_temp_library();
        for t in [
            "The Hobbit",
            "dune",
            "A Psalm for the Wild-Built",
            "Piranesi",
            "An Echo",
        ] {
            add(&mut library, dir.path(), t, "X");
        }
        let page = library
            .library_page(&query(|q| q.sort = SortOrder::Title))
            .unwrap();
        assert_eq!(
            titles(&page),
            [
                "dune",
                "An Echo",
                "The Hobbit",
                "Piranesi",
                "A Psalm for the Wild-Built"
            ]
        );
        let recent = library.library_page(&LibraryQuery::default()).unwrap();
        assert_eq!(recent.books[0].title, "An Echo");
    }

    #[test]
    fn sorts_by_author_and_series_order() {
        let (dir, mut library) = open_temp_library();
        let series = |n: u32| {
            format!(
                r#"<meta name="calibre:series" content="Stormlight"/><meta name="calibre:series_index" content="{n}"/>"#
            )
        };
        add_with(
            &mut library,
            dir.path(),
            "Oathbringer",
            "Sanderson",
            &series(3),
        );
        add_with(
            &mut library,
            dir.path(),
            "The Way of Kings",
            "Sanderson",
            &series(1),
        );
        add(&mut library, dir.path(), "Dune", "Herbert");
        add_with(
            &mut library,
            dir.path(),
            "Words of Radiance",
            "Sanderson",
            &series(2),
        );

        let by_series = library
            .library_page(&query(|q| q.sort = SortOrder::Series))
            .unwrap();
        assert_eq!(
            titles(&by_series),
            [
                "The Way of Kings",
                "Words of Radiance",
                "Oathbringer",
                "Dune"
            ]
        );
        assert_eq!(by_series.books[0].series.as_deref(), Some("Stormlight"));
        assert_eq!(by_series.books[0].series_index, Some(1.0));

        let by_author = library
            .library_page(&query(|q| q.sort = SortOrder::Author))
            .unwrap();
        assert_eq!(by_author.books[0].title, "Dune");
    }

    #[test]
    fn one_series_keeps_series_order_whatever_the_search_or_turn() {
        let (dir, mut library) = open_temp_library();
        let series = |n: u32| {
            format!(
                r#"<meta name="calibre:series" content="Stormlight"/><meta name="calibre:series_index" content="{n}"/>"#
            )
        };
        add_with(&mut library, dir.path(), "Oathbringer Zeal", "Sanderson", &series(3));
        let first = add_with(&mut library, dir.path(), "The Way of Kings", "Sanderson", &series(1));
        library.conn.execute("UPDATE books SET synopsis = 'Zeal' WHERE id = ?1", [&first]).unwrap();
        add_with(&mut library, dir.path(), "Words of Radiance", "Sanderson", &series(2));
        let in_order = ["The Way of Kings", "Words of Radiance", "Oathbringer Zeal"];

        // Turned round: still 1, 2, 3.
        let turned = library
            .library_page(&query(|q| {
                q.sort = SortOrder::Series;
                q.series = vec!["Stormlight".into()];
                q.reverse = true;
            }))
            .unwrap();
        assert_eq!(titles(&turned), in_order);

        // A search matching book 3's title but only book 1's description used
        // to put book 3 first.
        let searched = library
            .library_page(&query(|q| {
                q.sort = SortOrder::Series;
                q.series = vec!["Stormlight".into()];
                q.search = Some("zeal".into());
            }))
            .unwrap();
        assert_eq!(titles(&searched), ["The Way of Kings", "Oathbringer Zeal"]);
    }

    #[test]
    fn shelves_follow_explicit_status_and_flags() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "A", "X");
        let b = add(&mut library, dir.path(), "B", "X");
        add(&mut library, dir.path(), "C", "X");
        library.set_status(&a, ReadStatus::InProgress).unwrap();
        library.set_status(&b, ReadStatus::Read).unwrap();
        library.set_favorite(&b, true).unwrap();
        library.set_want_to_read(&a, true).unwrap();

        let shelf = |s| titles(&library.library_page(&query(|q| q.shelf = s)).unwrap()).join(",");
        assert_eq!(shelf(Shelf::InProgress), "A");
        assert_eq!(shelf(Shelf::Read), "B");
        assert_eq!(shelf(Shelf::Unread), "C");
        assert_eq!(shelf(Shelf::Favorites), "B");
        assert_eq!(shelf(Shelf::WantToRead), "A");

        let counts = library.shelf_counts().unwrap();
        assert_eq!(
            (
                counts.all,
                counts.favorites,
                counts.want_to_read,
                counts.in_progress,
                counts.read,
                counts.unread
            ),
            (3, 1, 1, 1, 1, 1)
        );

        library.set_favorite(&b, false).unwrap();
        assert_eq!(shelf(Shelf::Favorites), "");
        let page = library
            .library_page(&query(|q| q.shelf = Shelf::Read))
            .unwrap();
        assert!(!page.books[0].favorite);
    }

    #[test]
    fn pinned_books_lead_the_archive_only() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "A", "X");
        let b = add(&mut library, dir.path(), "B", "X");
        let c = add(&mut library, dir.path(), "C", "X");
        library.set_pinned(&b, true).unwrap();
        library.set_pinned(&c, true).unwrap();
        // Pinning again keeps its place.
        library.set_pinned(&b, true).unwrap();
        let list = |pins| {
            titles(&library.library_page(&query(|q| {
                q.sort = SortOrder::Title;
                q.pinned_first = pins;
            })).unwrap())
            .join(",")
        };
        let first = library.library_page(&query(|q| q.pinned_first = true)).unwrap();
        assert!(first.books[0].pinned_at.is_some());
        assert_eq!(list(false), "A,B,C");
        assert_eq!(list(true), "B,C,A");
        library.set_pinned(&b, false).unwrap();
        library.set_pinned(&c, false).unwrap();
        assert_eq!(list(true), "A,B,C");
    }

    #[test]
    fn series_stacks_group_before_paging_and_leave_pins_visible() {
        let (dir, mut library) = open_temp_library();
        let series = r#"<meta name="calibre:series" content="Shared Series"/>"#;
        let a = add_with(&mut library, dir.path(), "A", "Writer", series);
        let c = add_with(&mut library, dir.path(), "C", "Writer", series);
        add(&mut library, dir.path(), "B", "Writer");
        let stack = |library: &Library, page| library.library_page(&query(|q| {
            q.sort = SortOrder::Title;
            q.group_series = true;
            q.pinned_first = true;
            q.page_size = 1;
            q.page = page;
        })).unwrap();
        let first = stack(&library, 0);
        assert_eq!(first.total, 2);
        assert_eq!(first.books[0].id, a);
        assert_eq!(first.series_counts.get(&a), Some(&2));
        assert_eq!(stack(&library, 1).books[0].title, "B");
        library.set_pinned(&c, true).unwrap();
        assert_eq!(stack(&library, 0).books[0].id, c);
        assert_eq!(stack(&library, 1).series_counts.get(&a), Some(&2));
    }

    #[test]
    fn books_and_documents_in_one_series_share_its_stack() {
        let (dir, mut library) = open_temp_library();
        let series = r#"<meta name="calibre:series" content="Shared Series"/>"#;
        let book = add_with(&mut library, dir.path(), "Novel", "Writer", series);
        let notes = dir.path().join("Series_Notes.txt");
        std::fs::write(&notes, "Chapter 1\n\nNotes.").unwrap();
        let ImportResult::Imported { book_id: doc, .. } = &library.import_files(&[notes])[0] else { panic!() };
        let lone = dir.path().join("Lone_Notes.txt");
        std::fs::write(&lone, "Chapter 1\n\nAlone.").unwrap();
        let ImportResult::Imported { book_id: alone, .. } = &library.import_files(&[lone])[0] else { panic!() };
        let named = |name: &str| [crate::details::DetailChange { field: "series".into(), value: Some(name.into()) }];
        library.edit_details(std::slice::from_ref(doc), &named("shared series")).unwrap();
        library.edit_details(std::slice::from_ref(alone), &named("Documents Only")).unwrap();
        let page = |kind, f: &dyn Fn(&mut LibraryQuery)| library.library_page(&query(|q| {
            q.kind = Some(kind);
            q.sort = SortOrder::Title;
            f(q);
        })).unwrap();
        let grouped = |q: &mut LibraryQuery| q.group_series = true;
        // One stack of two in each tab; a series only of documents stays out of Books.
        let books = page(ItemKind::Books, &grouped);
        assert_eq!(books.total, 1);
        assert_eq!(books.series_counts.get(&books.books[0].id), Some(&2));
        let documents = page(ItemKind::Documents, &grouped);
        assert_eq!(documents.total, 2);
        let stack = documents.books.iter().find(|b| b.series.as_deref().is_some_and(|s| s.eq_ignore_ascii_case("shared series"))).unwrap();
        assert_eq!(documents.series_counts.get(&stack.id), Some(&2));
        // Opened, the stack holds both, from either tab.
        for kind in [ItemKind::Books, ItemKind::Documents] {
            let mut opened: Vec<_> = page(kind, &|q| q.series = vec!["Shared Series".into()]).books.into_iter().map(|b| b.id).collect();
            opened.sort();
            let mut both = vec![book.clone(), doc.clone()];
            both.sort();
            assert_eq!(opened, both);
        }
        // Shown one by one, each tab keeps to its own kind.
        assert_eq!(titles(&page(ItemKind::Books, &|_| {})), ["Novel"]);
        // Select all of a stacked list takes what its stacks hold.
        assert_eq!(page(ItemKind::Books, &|q| q.stack_members = true).total, 2);
    }

    #[test]
    fn mixed_title_sort_places_series_by_name_before_pagination() {
        let (dir, mut library) = open_temp_library();
        let series = r#"<meta name="calibre:series" content="The Middle Series"/>"#;
        let volume = add_with(&mut library, dir.path(), "Zebra Volume", "Writer", series);
        let alpha = add(&mut library, dir.path(), "Alpha", "Writer");
        let omega = add(&mut library, dir.path(), "Omega", "Writer");
        let page = |number, mixed| library.library_page(&query(|q| {
            q.sort = SortOrder::Title;
            q.group_series = true;
            q.mix_series = mixed;
            q.page_size = 1;
            q.page = number;
        })).unwrap();
        assert_eq!(page(0, true).books[0].id, alpha);
        assert_eq!(page(1, true).books[0].id, volume);
        assert_eq!(page(2, true).books[0].id, omega);
        assert_eq!(page(0, false).books[0].id, volume);
    }

    #[test]
    fn a_filtered_stack_counts_owned_books_and_uses_checked_catalogue_evidence() {
        let (dir, mut library) = open_temp_library();
        let series = r#"<meta name="calibre:series" content="Shared Series"/>"#;
        let first = add_with(&mut library, dir.path(), "First", "Writer", series);
        let second = add_with(&mut library, dir.path(), "Second", "Writer", series);
        library.set_status(&first, ReadStatus::Read).unwrap();
        let q = query(|q| {
            q.group_series = true;
            q.hide_read = true;
        });
        let page = library.library_page(&q).unwrap();
        assert_eq!(page.books[0].id, second);
        // Only the book that's left after the filter: a stack of one (embre, 5 December).
        assert_eq!(page.series_counts[&second], 1);
        assert!(page.series_published.is_empty());

        let listed = [
            ("First", Some("2020-01-01")),
            ("Second", Some("2020-01")),
            ("Third", Some("2020")),
            ("Future release", Some("9999-12-31")),
            ("No release date", None),
        ]
            .into_iter()
            .map(|(title, published)| crate::series::SeriesEntry {
                title: title.into(),
                source: "hardcover".into(),
                published: published.map(str::to_string),
                ..Default::default()
            })
            .collect();
        library.save_series_found("Shared Series", listed).unwrap();
        let page = library.library_page(&q).unwrap();
        assert_eq!(page.series_counts[&second], 1);
        assert_eq!(page.series_published[&second], 3);

        library.set_status(&second, ReadStatus::Dropped).unwrap();
        assert!(library.library_page(&q).unwrap().books.is_empty());
    }

    #[test]
    fn stack_cover_uses_reading_order_and_respects_an_owned_manual_choice() {
        let (dir, mut library) = open_temp_library();
        let volume = |number| format!(
            r#"<meta name="calibre:series" content="Shared Series"/><meta name="calibre:series_index" content="{number}"/>"#
        );
        let one = add_with(&mut library, dir.path(), "Last in title sort", "Writer", &volume(1));
        let two = add_with(&mut library, dir.path(), "Middle in title sort", "Writer", &volume(2));
        let three = add_with(&mut library, dir.path(), "First in title sort", "Writer", &volume(3));
        library.set_status(&two, ReadStatus::InProgress).unwrap();
        library.set_status(&three, ReadStatus::InProgress).unwrap();
        let mut q = query(|q| {
            q.sort = SortOrder::Title;
            q.group_series = true;
            q.search = Some("First in title".into());
            q.omit_facets = true;
        });
        let cover = |library: &Library, q: &LibraryQuery| {
            let page = library.library_page(q).unwrap();
            assert_eq!(page.books[0].id, three);
            // The search matches one book of the three: the stack holds that one.
            assert_eq!(page.series_counts[&three], 1);
            assert!(page.series_names.is_empty());
            page.series_covers[&three].id.clone()
        };
        assert_eq!(cover(&library, &q), one);
        library.set_status(&one, ReadStatus::Read).unwrap();
        assert_eq!(cover(&library, &q), two);
        q.series_cover_choices.insert("shared series".into(), three.clone());
        assert_eq!(cover(&library, &q), three);
        q.series_cover_choices.insert("shared series".into(), "missing book".into());
        assert_eq!(cover(&library, &q), two);
        library.set_status(&two, ReadStatus::Dropped).unwrap();
        library.set_status(&three, ReadStatus::Read).unwrap();
        assert_eq!(cover(&library, &q), one);
    }

    #[test]
    fn a_series_and_a_book_share_the_archive_pin_limit() {
        let (dir, mut library) = open_temp_library();
        let ids: Vec<_> = (0..10).map(|i| add(&mut library, dir.path(), &format!("Book {i}"), "Writer")).collect();
        for id in &ids[..9] { library.set_pinned(id, true).unwrap(); }
        library.set_archive_series_pin(" A Series ", true).unwrap();
        library.set_archive_series_pin("a series", true).unwrap();
        assert_eq!(library.archive_series_pins().unwrap(), ["A Series"]);
        assert!(library.set_pinned(&ids[9], true).is_err());
        library.set_archive_series_pin("a SERIES", false).unwrap();
        library.set_pinned(&ids[9], true).unwrap();
    }

    #[test]
    fn favourite_series_and_the_top_five() {
        let (dir, mut library) = open_temp_library();
        let ids: Vec<_> = (0..6).map(|i| add(&mut library, dir.path(), &format!("Book {i}"), "Writer")).collect();
        library.set_series_favourite(" The Saga ", true).unwrap();
        library.set_series_favourite("the saga", true).unwrap();
        assert_eq!(library.favourite_series().unwrap(), ["The Saga"]);
        // A book has to be a favourite before it can be in the Top five.
        assert!(library.set_top_favourite(&format!("book:{}", ids[0]), "Book 0", true).is_err());
        for id in &ids { library.set_favorite(id, true).unwrap(); }
        library.set_top_favourite("series:The Saga", "The Saga", true).unwrap();
        for (i, id) in ids[..4].iter().enumerate() { library.set_top_favourite(&format!("book:{id}"), &format!("Book {i}"), true).unwrap(); }
        assert_eq!(library.top_favourites().unwrap().len(), 5);
        assert!(library.set_top_favourite(&format!("book:{}", ids[5]), "Book 5", true).is_err());
        // A sixth that arrives from another device isn't shown.
        library.conn.execute("INSERT INTO top_favourites (key, label, top_at) VALUES (?1, 'Book 5', '2099-01-01T00:00:00Z')", params![format!("book:{}", ids[5])]).unwrap();
        assert_eq!(library.top_favourites().unwrap().len(), 5);
        library.conn.execute("UPDATE top_favourites SET top_at = NULL WHERE key = ?1", params![format!("book:{}", ids[5])]).unwrap();
        // Taking a series out of favourites takes it out of the Top five, and frees a place.
        library.set_series_favourite("THE SAGA", false).unwrap();
        assert!(library.favourite_series().unwrap().is_empty());
        library.set_top_favourite(&format!("book:{}", ids[5]), "Book 5", true).unwrap();
        library.set_favorite(&ids[0], false).unwrap();
        // Added in the same millisecond, they can come back in any order.
        let mut top: Vec<_> = library.top_favourites().unwrap().into_iter().map(|t| t.label).collect();
        top.sort();
        assert_eq!(top, ["Book 1", "Book 2", "Book 3", "Book 5"]);
    }

    #[test]
    fn audio_type_is_opt_in_and_filterable() {
        let (dir, mut library) = open_temp_library();
        let id = add(&mut library, dir.path(), "Audio test", "Writer");
        assert!(library.set_audio_type(&id, Some("music")).is_err());
        library.conn.execute("UPDATE books SET format = 'mp3' WHERE id = ?1", params![id]).unwrap();
        let podcasts = query(|q| { q.kind = Some(ItemKind::Audiobooks); q.audio_type = Some("podcast".into()); });
        assert_eq!(library.library_page(&podcasts).unwrap().total, 0);
        library.set_audio_type(&id, Some("podcast")).unwrap();
        assert_eq!(library.library_page(&podcasts).unwrap().books[0].audio_type.as_deref(), Some("podcast"));
        library.set_audio_type(&id, None).unwrap();
        assert_eq!(library.library_page(&podcasts).unwrap().total, 0);
    }

    #[test]
    fn shelf_limits_require_an_explicit_replacement() {
        let (dir, mut library) = open_temp_library();
        let ids: Vec<String> = (0..=UP_NEXT_LIMIT as usize).map(|i| add(&mut library, dir.path(), &format!("Book {i}"), "Writer")).collect();
        for id in &ids[..10] {
            library.set_pinned(id, true).unwrap();
        }
        assert!(library.set_pinned(&ids[10], true).is_err());
        library.set_pinned(&ids[0], true).unwrap();
        for id in &ids[..UP_NEXT_LIMIT as usize] {
            library.set_want_to_read(id, true).unwrap();
        }
        assert!(library.set_want_to_read(&ids[UP_NEXT_LIMIT as usize], true).is_err());
        assert!(library.update_up_next(&ids[UP_NEXT_LIMIT as usize], true, Some("missing")).is_err());
        library.update_up_next(&ids[UP_NEXT_LIMIT as usize], true, Some(&ids[0])).unwrap();
        let shelf = library.library_page(&query(|q| q.shelf = Shelf::WantToRead)).unwrap();
        assert_eq!(shelf.total, UP_NEXT_LIMIT);
        assert!(shelf.books.iter().any(|book| book.id == ids[UP_NEXT_LIMIT as usize]));
        assert!(!shelf.books.iter().any(|book| book.id == ids[0]));
    }

    #[test]
    fn search_matches_title_author_and_series_literally() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Dune", "Frank Herbert");
        add(&mut library, dir.path(), "100% Wolf", "Jayne Lyons");
        add_with(
            &mut library,
            dir.path(),
            "Oathbringer",
            "Brandon Sanderson",
            r#"<meta name="calibre:series" content="The Stormlight Archive"/>"#,
        );
        let search = |s: &str| {
            let s = s.to_string();
            titles(
                &library
                    .library_page(&query(|q| q.search = Some(s)))
                    .unwrap(),
            )
            .join(",")
        };
        assert_eq!(search("herbert"), "Dune");
        assert_eq!(search("DUNE"), "Dune");
        assert_eq!(search("stormlight"), "Oathbringer");
        assert_eq!(search("100%"), "100% Wolf");
        assert_eq!(search("%"), "100% Wolf");
        assert_eq!(search("   "), "Oathbringer,100% Wolf,Dune");
        assert_eq!(search("nothing like this"), "");
    }

    #[test]
    fn search_words_can_match_different_details() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Dune", "Frank Herbert");
        add_with(&mut library, dir.path(), "White Sand Volume 1", "Brandon Sanderson",
            r#"<meta name="calibre:series" content="White Sand"/>"#);
        add_with(&mut library, dir.path(), "Oathbringer", "Brandon Sanderson",
            r#"<meta name="calibre:series" content="The Stormlight Archive"/>"#);
        let wolf = add(&mut library, dir.path(), "Sand Wolf", "Ann White");
        library.conn.execute("UPDATE books SET synopsis = 'Not by sanderson' WHERE id = ?1", [&wolf]).unwrap();
        let search = |s: &str| titles(&library.library_page(&query(|q| { q.search = Some(s.into()); q.sort = SortOrder::Title; })).unwrap()).join(",");
        // The author in one place, the series in another (embre, 18 December).
        assert_eq!(search("sanderson white sand"), "White Sand Volume 1,Sand Wolf");
        assert_eq!(search("white sanderson"), "White Sand Volume 1,Sand Wolf");
        // "sand" is also inside "Sanderson", as it always was for one word.
        assert_eq!(search("SAND brandon"), "Oathbringer,White Sand Volume 1");
        assert_eq!(search("VOLUME brandon"), "White Sand Volume 1");
        assert_eq!(search("sanderson stormlight"), "Oathbringer");
        // In quotes the words stay together.
        assert_eq!(search("\"white sand\""), "White Sand Volume 1");
        assert_eq!(search("sanderson \"sand white\""), "");
        assert_eq!(search("sanderson dune"), "");
        assert_eq!(search("\"  \""), "Dune,Oathbringer,Sand Wolf,White Sand Volume 1");
    }

    #[test]
    fn search_terms_split_words_and_keep_quotes_together() {
        assert_eq!(search_terms("  Sanderson   White Sand "), ["sanderson", "white", "sand"]);
        assert_eq!(search_terms(r#"sanderson "White  Sand""#), ["sanderson", "white sand"]);
        assert_eq!(search_terms(r#""unclosed quote"#), ["unclosed quote"]);
        assert!(search_terms(r#"  "" "#).is_empty());
    }

    #[test]
    fn search_also_finds_publisher_isbn_tags_description_and_file_name() {
        let (dir, mut library) = open_temp_library();
        let dune = add(&mut library, dir.path(), "Dune", "Frank Herbert");
        let wolf = add(&mut library, dir.path(), "100% Wolf", "Jayne Lyons");
        let lathe = add(&mut library, dir.path(), "The Lathe of Heaven", "Ursula K. Le Guin");
        library.conn.execute("UPDATE books SET publisher = 'Chilton Books', isbn = '9780441013593' WHERE id = ?1", [&dune]).unwrap();
        library.conn.execute("UPDATE books SET synopsis = 'A werewolf story set on a desert planet' WHERE id = ?1", [&wolf]).unwrap();
        library.add_tag(std::slice::from_ref(&lathe), "Dreams").unwrap();
        let search = |s: &str| {
            let s = s.to_string();
            titles(&library.library_page(&query(|q| q.search = Some(s))).unwrap()).join(",")
        };
        assert_eq!(search("chilton"), "Dune");
        assert_eq!(search("9780441013593"), "Dune");
        assert_eq!(search("dreams"), "The Lathe of Heaven");
        assert_eq!(search("werewolf"), "100% Wolf");
        // Found by its title first, then by its description.
        assert_eq!(search("dune"), "Dune");
        assert_eq!(search("planet"), "100% Wolf");
        let file = library.conn.query_row("SELECT path FROM local_files WHERE book_id = ?1", [&lathe], |r| r.get::<_, String>(0)).unwrap();
        let name = std::path::Path::new(&file).file_stem().unwrap().to_string_lossy().to_lowercase();
        assert_eq!(search(&name), "The Lathe of Heaven");
        // A folder's name finds nothing: only the file's own name counts.
        let folder = std::path::Path::new(&file).parent().unwrap().file_name().unwrap().to_string_lossy().to_string();
        assert_eq!(search(&folder), "");
    }

    #[test]
    fn search_matches_extra_series_names_not_their_json() {
        let (dir, mut library) = open_temp_library();
        let id = add(&mut library, dir.path(), "Dawn", "Writer");
        let change = crate::details::DetailChange {
            field: "series_list".into(),
            value: Some(r#"[{"name":"Sovereign","number":2}]"#.into()),
        };
        library.edit_details(&[id], &[change]).unwrap();
        let search = |s: &str| titles(&library.library_page(&query(|q| q.search = Some(s.into()))).unwrap()).join(",");
        assert_eq!(search("sovereign"), "Dawn");
        assert_eq!(search("name"), "");
        assert_eq!(search("number"), "");
    }

    #[test]
    fn mixed_series_title_sort_keeps_title_matches_first() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Aardvark Days", "Writer");
        add(&mut library, dir.path(), "Zebra Planet", "Writer");
        library.conn.execute("UPDATE books SET synopsis = 'Not about a zebra at all' WHERE id = ?1", [&a]).unwrap();
        let page = library.library_page(&query(|q| {
            q.search = Some("zebra".into());
            q.sort = SortOrder::Title;
            q.group_series = true;
            q.mix_series = true;
        })).unwrap();
        assert_eq!(titles(&page).join(","), "Zebra Planet,Aardvark Days");
    }

    #[test]
    fn title_matches_come_before_description_matches() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Aardvark Days", "Writer");
        add(&mut library, dir.path(), "Zebra Planet", "Writer");
        library.conn.execute("UPDATE books SET synopsis = 'Not about a zebra at all' WHERE id = ?1", [&a]).unwrap();
        let page = library.library_page(&query(|q| { q.search = Some("zebra".into()); q.sort = SortOrder::Title; })).unwrap();
        assert_eq!(titles(&page).join(","), "Zebra Planet,Aardvark Days");
    }

    #[test]
    fn filters_by_series_ignoring_case() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Dune", "Frank Herbert");
        add_with(
            &mut library,
            dir.path(),
            "Oathbringer",
            "Brandon Sanderson",
            r#"<meta name="calibre:series" content="The Stormlight Archive"/>"#,
        );
        let page = library
            .library_page(&query(|q| q.series = vec!["the stormlight archive".into()]))
            .unwrap();
        assert_eq!(titles(&page), ["Oathbringer"]);
    }

    #[test]
    fn search_folds_case_beyond_ascii() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Germinal", "Émile Zola");
        add(&mut library, dir.path(), "ÖDE INSELN", "Jane Doe");
        let search = |s: &str| {
            let s = s.to_string();
            titles(
                &library
                    .library_page(&query(|q| q.search = Some(s)))
                    .unwrap(),
            )
            .join(",")
        };
        assert_eq!(search("émile zola"), "Germinal");
        assert_eq!(search("ÉMILE"), "Germinal");
        assert_eq!(search("öde"), "ÖDE INSELN");
    }

    #[test]
    fn filters_by_format_and_location() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Book", "X");
        let pdf = dir.path().join("Scan.pdf");
        std::fs::write(&pdf, b"%PDF-1.4 not really").unwrap();
        library.import_files(&[pdf]);

        let page = library
            .library_page(&query(|q| q.formats = vec!["PDF".into()]))
            .unwrap();
        assert_eq!(titles(&page), ["Scan"]);
        assert_eq!(page.formats, ["epub", "pdf"]);
        let cloud = library
            .library_page(&query(|q| q.location = Some(Location::CloudOnly)))
            .unwrap();
        assert_eq!(cloud.total, 0);
        let local = library
            .library_page(&query(|q| q.location = Some(Location::OnDevice)))
            .unwrap();
        assert_eq!(local.total, 2);
    }

    #[test]
    fn downloaded_stacks_are_only_their_downloaded_books() {
        let (dir, mut library) = open_temp_library();
        let volume = |number| format!(
            r#"<meta name="calibre:series" content="Saga"/><meta name="calibre:series_index" content="{number}"/>"#
        );
        let one = add_with(&mut library, dir.path(), "Saga One", "X", &volume(1));
        let two = add_with(&mut library, dir.path(), "Saga Two", "X", &volume(2));
        let three = add_with(&mut library, dir.path(), "Saga Three", "X", &volume(3));
        let alone = add(&mut library, dir.path(), "Alone", "Y");
        // Saga One is only in the cloud.
        library.conn.execute("UPDATE local_files SET path = NULL WHERE book_id = ?1", params![one]).unwrap();
        let downloaded = |library: &Library| library.library_page(&query(|q| {
            q.group_series = true;
            q.mix_series = true;
            q.sort = SortOrder::Title;
            q.location = Some(Location::OnDevice);
        })).unwrap();

        // Two of the saga are here: a stack of two, its cover a downloaded book.
        let page = downloaded(&library);
        assert_eq!(page.total, 2);
        let stack = page.books.iter().find(|b| b.id != alone).unwrap().id.clone();
        assert_eq!(page.series_counts[&stack], 2);
        assert_eq!(page.series_covers[&stack].id, two);

        // Only one is here: it shows as itself, not as its series.
        library.conn.execute("UPDATE local_files SET path = NULL WHERE book_id = ?1", params![two]).unwrap();
        let page = downloaded(&library);
        assert_eq!(page.total, 2);
        assert!(page.books.iter().any(|b| b.id == three));
        assert!(page.series_counts.is_empty());
        assert!(page.series_covers.is_empty());

        // Without the filter the stack is the whole series again.
        let all = library.library_page(&query(|q| q.group_series = true)).unwrap();
        let stack = all.books.iter().find(|b| all.series_counts.contains_key(&b.id)).unwrap();
        assert_eq!(all.series_counts[&stack.id], 3);
        assert_eq!(all.series_covers[&stack.id].id, one);
    }

    #[test]
    fn series_here_says_which_series_can_be_downloaded_or_removed() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Saga One", "X");
        let b = add(&mut library, dir.path(), "Saga Two", "X");
        let c = add(&mut library, dir.path(), "Tale One", "Y");
        for (id, series) in [(&a, "Saga"), (&b, "Saga"), (&c, " ÉPOPÉE ")] {
            library.conn.execute("UPDATE books SET series = ?2 WHERE id = ?1", params![id, series]).unwrap();
        }
        // "Saga Two" is only in the cloud.
        library.conn.execute("DELETE FROM local_files WHERE book_id = ?1", params![b]).unwrap();
        let here = library.series_here(Some(ItemKind::Books), None).unwrap();
        assert_eq!(here.to_get, ["saga"]);
        let mut downloaded = here.here.clone();
        downloaded.sort();
        assert_eq!(downloaded, ["saga", "épopée"]);
        assert!(library.series_here(Some(ItemKind::Audiobooks), Some("podcast")).unwrap().here.is_empty());
    }

    #[test]
    fn pages_cover_every_book_once_and_clamp_past_the_end() {
        let (dir, mut library) = open_temp_library();
        for i in 0..7 {
            let path = dir.path().join(format!("{i}.epub"));
            write_test_epub(&path, &format!("Book {i}"), "X", false);
            library.import_files(&[path]);
        }
        let page_of = |n| {
            library
                .library_page(&query(|q| {
                    q.page = n;
                    q.page_size = 3;
                    q.sort = SortOrder::Title;
                }))
                .unwrap()
        };
        let mut seen: Vec<String> = (0..3)
            .flat_map(|n| page_of(n).books)
            .map(|b| b.title)
            .collect();
        assert_eq!(seen.len(), 7);
        seen.dedup();
        assert_eq!(seen.len(), 7);
        let past = page_of(9);
        assert_eq!((past.page, past.total, past.books.len()), (2, 7, 1));
    }

    #[test]
    fn a_renamed_author_leaves_the_filter_and_their_stack() {
        // embre, 5 December: filtered by an author, a book whose author is renamed
        // goes, and the stack it was in counts only the books still matching.
        let (dir, mut library) = open_temp_library();
        let series = r#"<meta name="calibre:series" content="Druids"/>"#;
        let moon = add_with(&mut library, dir.path(), "Moon Druid", "Jaz Primo", series);
        let star = add_with(&mut library, dir.path(), "Star Druid", "Jaz Primo", series);
        add(&mut library, dir.path(), "Emma", "Jane Austen");
        let stacks = |library: &Library| library.library_page(&query(|q| {
            q.authors = vec!["Jaz Primo".into()];
            q.group_series = true;
        })).unwrap();
        let before = stacks(&library);
        assert_eq!(before.series_counts.values().copied().collect::<Vec<_>>(), [2]);
        library
            .edit_details(std::slice::from_ref(&moon), &[crate::details::DetailChange { field: "authors".into(), value: Some(r#"["Jasper Primo"]"#.into()) }])
            .unwrap();
        let after = stacks(&library);
        assert_eq!(titles(&after), ["Star Druid"]);
        assert_eq!(after.series_counts[&star], 1);
        let fanned = library.library_page(&query(|q| {
            q.authors = vec!["Jaz Primo".into()];
            q.series = vec!["Druids".into()];
        })).unwrap();
        assert_eq!(titles(&fanned), ["Star Druid"]);
        let facets = library.facet_counts(None, None).unwrap();
        assert!(facets.authors.iter().any(|a| a.name == "Jasper Primo" && a.sort.as_deref() == Some("Primo, Jasper")), "{:?}", facets.authors);
    }
}

#[cfg(test)]
mod languages {
    use super::*;
    use crate::details::DetailChange;
    use crate::epub::tests::write_test_epub;
    use crate::library::tests::open_temp_library;

    #[test]
    fn spellings_of_one_language_count_as_one() {
        for (raw, code) in [("en-US", Some("en")), ("eng", Some("en")), ("English", Some("en")), ("fr_CA", Some("fr")), ("und", None), ("  ", None)] {
            assert_eq!(language_code(raw).as_deref(), code, "{raw}");
        }
    }

    #[test]
    fn the_library_filters_by_language() {
        let (dir, mut library) = open_temp_library();
        let mut ids = Vec::new();
        for title in ["Dracula", "Germinal", "Nana"] {
            let path = dir.path().join(format!("{title}.epub"));
            write_test_epub(&path, title, "Someone", false);
            let ImportResult::Imported { book_id, .. } = library.import_files(&[path]).remove(0) else { panic!() };
            ids.push(book_id);
        }
        // The test books say "en"; two are changed to French, spelt two ways.
        library.edit_details(&ids[1..2], &[DetailChange { field: "language".into(), value: Some("fre".into()) }]).unwrap();
        library.edit_details(&ids[2..3], &[DetailChange { field: "language".into(), value: Some("fr-FR".into()) }]).unwrap();

        let page = |languages: &[&str]| {
            library.library_page(&LibraryQuery { languages: languages.iter().map(|l| l.to_string()).collect(), ..Default::default() }).unwrap()
        };
        assert_eq!(page(&[]).languages, ["en", "fr"]);
        assert_eq!(page(&["fr"]).total, 2);
        assert_eq!(page(&["en"]).total, 1);
        assert_eq!(page(&["en", "fr"]).total, 3);
    }
}

#[cfg(test)]
mod scale {
    use super::*;
    use crate::epub::tests::write_test_epub;
    use crate::library::tests::open_temp_library;
    use std::time::Instant;

    /// How long each page's data takes with a very large library.
    /// `TBV_SCALE=17000 cargo test -p tbv-core scale -- --ignored --nocapture`
    #[test]
    #[ignore]
    fn pages_stay_quick_with_a_huge_library() {
        let count: usize = std::env::var("TBV_SCALE").ok().and_then(|n| n.parse().ok()).unwrap_or(17_000);
        let (dir, mut library) = open_temp_library();
        let source = dir.path().join("source");
        std::fs::create_dir_all(&source).unwrap();
        let paths: Vec<_> = (0..count)
            .map(|i| {
                let path = source.join(format!("book{i}.epub"));
                write_test_epub(&path, &format!("Book {i}"), &format!("Author {}", i % 900), false);
                path
            })
            .collect();
        let started = Instant::now();
        for chunk in paths.chunks(500) {
            library.import_files(chunk);
        }
        eprintln!("import {count}: {:?}", started.elapsed());
        // Big libraries have many series, with a few books in each.
        library.conn.execute("UPDATE books SET series = 'Series ' || (rowid % (?1 / 4 + 1)), series_index = rowid % 4", [count as i64]).unwrap();
        let time = |name: &str, run: &mut dyn FnMut()| {
            let started = Instant::now();
            run();
            eprintln!("{name}: {:?}", started.elapsed());
        };
        time("home", &mut || drop(library.home().unwrap()));
        time("library page", &mut || {
            drop(library.library_page(&LibraryQuery { page_size: 60, ..Default::default() }).unwrap())
        });
        for (name, group_series, omit_facets) in [
            ("search with facets", false, false),
            ("search without facets", false, true),
            ("series search with facets", true, false),
            ("series search without facets", true, true),
        ] {
            time(name, &mut || {
                drop(library.library_page(&LibraryQuery {
                    search: Some("Book 1".into()), page_size: 24, group_series, omit_facets, ..Default::default()
                }).unwrap());
            });
        }
        time("collections", &mut || drop(library.collections(u32::MAX).unwrap()));
        time("collections overview", &mut || drop(library.collections_overview().unwrap()));
        time("notes", &mut || drop(library.notes_page(&Default::default()).unwrap()));
        time("library info", &mut || drop(library.library_info().unwrap()));
    }
}
