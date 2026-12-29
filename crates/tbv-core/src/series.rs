//! Finding the rest of a series. A list of the series' books is looked up
//! online (Hardcover when it's connected, and Audible's public catalogue)
//! and kept per series, so it syncs. Books in the list that the library
//! doesn't have show as missing. Books in the library that look like one of
//! them but don't say they're in the series are offered for review: an
//! approval sets the series and number as a details edit, and a denial is
//! remembered so the book isn't offered again.

use std::collections::HashSet;

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::details::DetailChange;
use crate::error::{Error, Result};
use crate::hardcover::{graphql, Transport};
use crate::home::{book_from_row, BOOK_COLUMNS, BOOK_FROM};
use crate::library::Library;
use crate::manage::{author_key, number_of_title, numbered_apart, strip_bracket_tags, title_beginnings, title_key, whole_title_key};
use crate::model::{BookId, BookPreview};
use crate::time::now_utc;

/// One book of a series, as a source lists it.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SeriesEntry {
    pub title: String,
    /// Its number in the series. Novellas can be 2.5.
    pub position: Option<f64>,
    pub authors: Vec<String>,
    pub cover_url: Option<String>,
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub published: Option<String>,
    /// The pages the book was found on, one per source (embre, 2 December):
    /// opened in Nexus from a missing book.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub links: Vec<SourceLink>,
}

/// A page a source has for a book, with the source's name in words.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SourceLink {
    pub site: String,
    pub url: String,
}

impl SourceLink {
    pub fn new(site: &str, url: String) -> Vec<SourceLink> {
        vec![SourceLink { site: site.into(), url }]
    }
}

impl SeriesEntry {
    /// Stays the same for the same book of the series, so hiding it sticks.
    pub fn key(&self) -> String {
        match self.position {
            Some(p) => number_text(p),
            None => format!("t:{}", whole_title_key(&self.title)),
        }
    }

    /// The key older TBVs gave a book with no number (its title before any
    /// subtitle), so books hidden, marked read or removed then stay so.
    fn legacy_key(&self) -> String {
        match self.position {
            Some(p) => number_text(p),
            None => format!("t:{}", title_key(&self.title)),
        }
    }

    /// Its key in its list: when sources keep two different books at one
    /// number, each gets its number and title, so saying one isn't in the
    /// series (or hiding it) leaves the other alone.
    pub fn key_among(&self, books: &[SeriesEntry]) -> String {
        match self.position {
            Some(p) if books.iter().filter(|b| b.position == Some(p)).count() > 1 => format!("{}:t:{}", number_text(p), whole_title_key(&self.title)),
            _ => self.key(),
        }
    }

    /// Whether a list of keys (hidden, read, removed) holds this book, in its list.
    pub(crate) fn marked_in(&self, keys: &[String], books: &[SeriesEntry]) -> bool {
        let own = self.key_among(books);
        keys.iter().any(|k| *k == own || *k == self.legacy_key())
    }
}

/// One of a book's places in a series: a number, a range of numbers (an
/// omnibus of books 1 to 3), or no number, as a side story read after book
/// `after`. A book's first place is its main series, kept as its series and
/// number so older TBVs still show it; the whole list is kept as the
/// `series_list` detail.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SeriesPlace {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub number: Option<f64>,
    /// The last number an omnibus holds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    /// A side story: the number it's read after (0: before the first).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<f64>,
    /// An omnibus's own number among the series' omnibuses: "Omnibus 2"
    /// holding books 4 to 6 (embre, 28 November).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub omnibus: Option<f64>,
}

impl SeriesPlace {
    /// The same series and the same place in it.
    pub fn same_as(&self, other: &SeriesPlace) -> bool {
        let close = |a: Option<f64>, b: Option<f64>| match (a, b) {
            (Some(a), Some(b)) => (a - b).abs() < 1e-6,
            (None, None) => true,
            _ => false,
        };
        series_id(&self.name) == series_id(&other.name) && close(self.number, other.number) && close(self.end, other.end) && close(self.after, other.after) && close(self.omnibus, other.omnibus)
    }

    /// Where it sorts in its series: its number, or just after the book it
    /// follows. None: at the end.
    pub fn order(&self) -> Option<f64> {
        self.number.or(self.after.map(|a| a + 0.001))
    }

    /// Whether it stands for this number of the series.
    pub fn holds(&self, n: f64) -> bool {
        match (self.number, self.end) {
            (Some(start), Some(end)) => n >= start - 1e-6 && n <= end + 1e-6,
            (Some(start), None) => (start - n).abs() < 1e-6,
            _ => false,
        }
    }

    /// The numbers it stands for, for telling what's missing: each whole
    /// number of a range, and its own.
    pub fn numbers(&self) -> Vec<f64> {
        let Some(start) = self.number else { return Vec::new() };
        let mut out = vec![start];
        if let Some(end) = self.end {
            let mut n = start.floor() + 1.0;
            while n <= end + 1e-6 && out.len() < 200 {
                out.push(n);
                n += 1.0;
            }
            if !out.iter().any(|x| (x - end).abs() < 1e-6) {
                out.push(end);
            }
        }
        out
    }
}

fn place_number(v: &Value) -> Option<f64> {
    number(v).filter(|n| n.is_finite() && *n >= 0.0 && *n < 100_000.0)
}

/// The `series_list` detail as it's kept, or what's wrong with it.
pub(crate) fn clean_series_list(value: &str) -> Result<String> {
    let items: Vec<Value> =
        serde_json::from_str(value).map_err(|_| Error::Unsuitable("the series should be a list".into()))?;
    let mut kept: Vec<SeriesPlace> = Vec::new();
    for item in &items {
        let name = item["name"].as_str().unwrap_or("").split_whitespace().collect::<Vec<_>>().join(" ");
        let name: String = name.chars().take(500).collect();
        if name.is_empty() || kept.len() >= 20 {
            continue;
        }
        let number = place_number(&item["number"]);
        let end = place_number(&item["end"]).filter(|e| number.is_some_and(|n| *e > n));
        let after = if number.is_some() { None } else { place_number(&item["after"]) };
        let omnibus = place_number(&item["omnibus"]);
        let place = SeriesPlace { name, number, end, after, omnibus };
        // A collection of books that aren't one after another in a series
        // (10, 12 and 14) is in it several times; the same place only once.
        if !kept.iter().any(|k| k.same_as(&place)) {
            kept.push(place);
        }
    }
    Ok(serde_json::to_string(&kept)?)
}

/// A series name that ends in the books it holds, as a box set's file often
/// gives it: "Barbarian Chef 1-3", "Barbarian Chef, Books 1–3",
/// "Barbarian Chef #1-3". The name, first and last number.
pub(crate) fn ranged_name(name: &str) -> Option<(String, f64, f64)> {
    let name = name.trim();
    let (head, last) = name.rsplit_once(['-', '–', '—'])?;
    let end: f64 = last.trim().parse().ok()?;
    let head = head.trim_end();
    let digits = head.len() - head.trim_end_matches(|c: char| c.is_ascii_digit() || c == '.').len();
    if digits == 0 {
        return None;
    }
    let (rest, first) = head.split_at(head.len() - digits);
    let start: f64 = first.parse().ok()?;
    if !end.is_finite() || end <= start || end - start > 100.0 {
        return None;
    }
    let mut rest = rest.trim_end().trim_end_matches('#').trim_end();
    for word in ["Books", "books", "Book", "book", "Vol.", "vol.", "Volumes", "volumes"] {
        if let Some(r) = rest.strip_suffix(word) {
            rest = r.trim_end();
            break;
        }
    }
    let rest = rest.trim_end_matches([',', ':', '(', '-']).trim_end();
    // "1-3" alone, or "Book 1-3", isn't a series name.
    if rest.is_empty() || !rest.chars().any(char::is_alphabetic) {
        return None;
    }
    Some((rest.to_string(), start, end))
}

/// A book's places in its series, main first: its series and number as
/// shown, with the range or side story the list keeps for it, then the
/// others the list names. Empty when there's nothing beyond the series and
/// number themselves.
pub(crate) fn places_of(series: Option<&str>, index: Option<f64>, list: Option<&str>) -> Vec<SeriesPlace> {
    let Some(list) = list else { return Vec::new() };
    let listed: Vec<SeriesPlace> = serde_json::from_str(list).unwrap_or_default();
    let main = series.map(str::trim).filter(|s| !s.is_empty());
    let mut out = Vec::new();
    // Which listed place is the main one: the same series and number.
    let mut main_at = None;
    if let Some(name) = main {
        let same = |p: &SeriesPlace| series_id(&p.name) == series_id(name);
        let at = listed
            .iter()
            .position(|p| same(p) && match (p.number, index) {
                (Some(a), Some(b)) => (a - b).abs() < 1e-6,
                (None, None) => true,
                _ => false,
            })
            // An older TBV changed the number: the first place in it stands for it.
            .or_else(|| listed.iter().position(same));
        let kept = at.map(|i| &listed[i]);
        let end = kept.and_then(|p| p.end).filter(|e| index.is_some_and(|n| *e > n));
        let after = if index.is_some() { None } else { kept.and_then(|p| p.after) };
        let omnibus = kept.and_then(|p| p.omnibus);
        out.push(SeriesPlace { name: name.to_string(), number: index, end, after, omnibus });
        main_at = at;
    }
    for (i, place) in listed.into_iter().enumerate() {
        let name = place.name.trim().to_string();
        let place = SeriesPlace { name, ..place };
        if place.name.is_empty() || Some(i) == main_at || out.iter().any(|p: &SeriesPlace| p.same_as(&place)) {
            continue;
        }
        out.push(place);
    }
    if out.len() == 1 && out[0].end.is_none() && out[0].after.is_none() && out[0].omnibus.is_none() {
        return Vec::new();
    }
    out
}

const SERIES: &str = "COALESCE(o_series.value, f_series.value, b.series)";
const SERIES_INDEX: &str =
    "CASE WHEN o_series_index.value = '' THEN NULL ELSE COALESCE(CAST(o_series_index.value AS REAL), CAST(NULLIF(f_series_index.value, '') AS REAL), b.series_index) END";
/// A book's places in series (see [`SeriesPlace`]), as rows, for queries on `BOOK_FROM`.
const PLACES: &str = "json_each(CASE WHEN json_valid(o_series_list.value) THEN o_series_list.value ELSE '[]' END)";

fn listed_sql(name: &str) -> String {
    format!("FROM {PLACES} j WHERE tbv_fold(trim(json_extract(j.value, '$.name'))) = tbv_fold(trim({name}))")
}

/// SQL for "the book is in the series `name`" (a parameter or a quoted
/// name): its main series, or one of its other places.
pub(crate) fn in_series_sql(name: &str) -> String {
    format!("(tbv_fold(trim({SERIES})) = tbv_fold(trim({name})) OR EXISTS (SELECT 1 {}))", listed_sql(name))
}

/// SQL for where the book sorts in the series `name`: its number there, or
/// just after the book a side story follows. NULL: at the end.
pub(crate) fn order_sql(name: &str) -> String {
    format!(
        "(SELECT MIN(v) FROM (
            SELECT CASE WHEN tbv_fold(trim({SERIES})) = tbv_fold(trim({name})) THEN {SERIES_INDEX} END AS v
            UNION ALL SELECT COALESCE(json_extract(j.value, '$.number'), json_extract(j.value, '$.after') + 0.001) {}))",
        listed_sql(name)
    )
}

/// A name as an SQL string.
pub(crate) fn quoted(name: &str) -> String {
    format!("'{}'", name.replace('\'', "''"))
}

/// A book's places in this series: usually one, several for a collection of
/// books that aren't one after another in it. Earliest first.
pub fn places_in(book: &BookPreview, name: &str) -> Vec<SeriesPlace> {
    let id = series_id(name);
    let mut found: Vec<SeriesPlace> = book.series_places.iter().filter(|p| series_id(&p.name) == id).cloned().collect();
    if book.series_places.is_empty() {
        if let Some(main) = book.series.as_deref().filter(|s| series_id(s) == id) {
            found.push(SeriesPlace { name: main.trim().to_string(), number: book.series_index, ..Default::default() });
        }
    }
    found.sort_by(|a, b| a.order().unwrap_or(f64::MAX).total_cmp(&b.order().unwrap_or(f64::MAX)));
    found
}

/// A book's first place in this series, if it has one.
pub fn place_in(book: &BookPreview, name: &str) -> Option<SeriesPlace> {
    places_in(book, name).into_iter().next()
}

/// A cached listing to check against one just-committed library record.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportListing {
    pub series: String,
    pub key: String,
    pub title: String,
    pub authors: Vec<String>,
    pub position: Option<f64>,
}

/// A book of the series the library doesn't have.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingBook {
    pub key: String,
    #[serde(flatten)]
    pub entry: SeriesEntry,
    /// Hidden by the person (a short story they don't want, say).
    pub hidden: bool,
    /// Read somewhere else (borrowed, say), as the person marked it.
    pub read: bool,
    /// Not in this series at all, as the person said (a wrong match online):
    /// left out of the list and its count, shown only with Show removed.
    #[serde(default)]
    pub removed: bool,
}

/// A book of the series the library has, with its number: from its details,
/// or from the list when its title is in it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OwnedBook {
    pub book: BookPreview,
    pub position: Option<f64>,
    /// Its place in this series: a range ("Books 1–3") or a side story.
    pub place: SeriesPlace,
}

/// What a suggestion changes about a book.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum MatchKind {
    /// Its details name no series.
    NoSeries,
    /// It's in the series, without its number.
    NoNumber,
    /// Its details name another series.
    OtherSeries,
    /// It holds several books of the series.
    Omnibus,
}

/// A book in the library that is probably in the series.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesMatch {
    pub book: BookPreview,
    /// The number it would get.
    pub position: Option<f64>,
    /// What TBV has to go on, in a few words ("The same title and author").
    pub reason: String,
    /// What kind of suggestion it is, for its short label (embre, 11
    /// December: "Series missing", "Volume number missing", "Different series
    /// suggested", "Possible omnibus").
    pub kind: MatchKind,
    /// The series the book's details name now, shown as "Yours".
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub yours: Vec<String>,
    /// The missing book of the list it stands for, when it was matched to
    /// one (by title), so a book's page can show it in that book's place.
    pub for_key: Option<String>,
    /// The last number it holds, when it's an omnibus ("Books 1–3").
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub end: Option<f64>,
    /// Its title says it's an omnibus or box set without saying which
    /// books: set them with Mark as omnibus.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub omnibus: bool,
    /// The series its details name, none of whose lists have it (embre,
    /// 10 December): approving asks which of them it replaces.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub replace: Vec<String>,
}

/// What TBV knows about one series.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesReview {
    pub name: String,
    /// When the list was last looked up online. None: never.
    pub checked_at: Option<String>,
    /// How many books the online list has.
    pub listed: usize,
    /// How many books of the series the library has.
    pub owned: usize,
    pub missing: Vec<MissingBook>,
    pub matches: Vec<SeriesMatch>,
    /// The books here, in series order.
    pub owned_books: Vec<OwnedBook>,
    /// Series named in books' details that were never looked up, so it
    /// can't yet be told whether those books are in this one instead.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub unchecked: Vec<String>,
}

/// An approved match: the book and the number it gets.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Approval {
    pub book_id: BookId,
    pub position: Option<f64>,
    /// The last number an omnibus holds.
    #[serde(default)]
    pub end: Option<f64>,
    /// The series in its details this one takes the place of; the others
    /// stay (embre, 10 December).
    #[serde(default)]
    pub replace: Option<String>,
}

/// "3" rather than "3.0", "2.5" as it is.
pub(crate) fn number_text(n: f64) -> String {
    if n.fract() == 0.0 {
        format!("{}", n as i64)
    } else {
        format!("{n}")
    }
}

pub(crate) fn series_id(name: &str) -> String {
    name.trim().to_lowercase()
}

fn text(v: &Value) -> Option<String> {
    v.as_str().map(str::trim).filter(|s| !s.is_empty()).map(str::to_string)
}

fn number(v: &Value) -> Option<f64> {
    v.as_f64().or_else(|| v.as_str().and_then(|s| s.trim().replace(',', ".").parse().ok()))
}

/// A high-confidence work match, not an edit or a merge. Edition formats
/// are irrelevant. Unmarked subtitles and initials stay significant, so
/// uncertain matches still go through the existing approval flow.
fn work_title(title: &str) -> String {
    let title = title.trim();
    let lower = title.to_lowercase();
    let base = [" (unabridged)", " (audiobook)", " [audiobook]", " (ebook)", " [ebook]"]
        .iter().find_map(|suffix| lower.strip_suffix(*suffix)).unwrap_or(&lower);
    folded_work_words(base)
}

fn folded_work_words(text: &str) -> String {
    text.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ")
}

fn full_author_key(name: &str) -> String {
    let display = name.split_once(',').map(|(last, first)| format!("{first} {last}")).unwrap_or_else(|| name.to_string());
    folded_work_words(&display.to_lowercase())
}

fn same_work(title: &str, authors: &[String], book: &BookPreview) -> bool {
    // A song or podcast in Resonance is not another edition of a book.
    if book.audio_type.as_deref().is_some_and(|kind| kind != "audiobook") {
        return false;
    }
    let title = work_title(title);
    !title.is_empty() && title == work_title(&book.title) && authors.iter().any(|a| {
        let key = full_author_key(a);
        !key.is_empty() && book.authors.iter().any(|b| key == full_author_key(b))
    })
}

fn named_omnibus_range(title: &str) -> Option<(String, f64, f64)> {
    let lower = title.to_lowercase();
    for (at, delimiter) in lower.char_indices().filter(|(_, c)| matches!(c, ':' | '(' | '[')) {
        let mut rest = lower[at + delimiter.len_utf8()..].trim_start();
        // "Omnibus Books 1-3", "The Complete Box Set: Books 1-3".
        for lead in ["the ", "complete ", "omnibus ", "boxed set ", "box set ", "boxset ", "collection "] {
            rest = rest.strip_prefix(lead).unwrap_or(rest).trim_start();
        }
        let Some(range) = ["books ", "book ", "volumes ", "volume ", "vols. ", "vol. "]
            .iter().find_map(|word| rest.strip_prefix(*word)) else { continue };
        let range = range.split([':', ')', ']']).next().unwrap_or_default();
        let (_, start, end) = ranged_name(&format!("range {range}"))?;
        return Some((folded_work_words(&lower[..at]), start, end));
    }
    None
}

/// An explicitly marked matching omnibus is the package as a whole; a
/// provider that lists it as book zero does not set the owner's volume zero.
fn same_named_omnibus(title: &str, authors: &[String], series: &str, book: &BookPreview) -> bool {
    let Some((found, start, end)) = named_omnibus_range(title) else { return false };
    if named_omnibus_range(&book.title) != Some((found, start, end)) ||
        !places_in(book, series).iter().any(|p| p.number == Some(start) && p.end == Some(end)) {
        return false;
    }
    authors.iter().any(|a| {
        let key = full_author_key(a);
        !key.is_empty() && book.authors.iter().any(|b| key == full_author_key(b))
    })
}

fn place_conflicts(book: &BookPreview, series: &str, position: Option<f64>) -> bool {
    let in_series = places_in(book, series);
    if in_series.is_empty() {
        return book.series.as_ref().is_some_and(|name| !name.trim().is_empty()) || !book.series_places.is_empty();
    }
    position.is_some_and(|n| in_series.iter().any(|p| p.number.is_some()) && !in_series.iter().any(|p| p.holds(n)))
}

/// Every surname, compared the way duplicates compare them.
fn surnames(authors: &[String]) -> HashSet<String> {
    authors.iter().map(|a| author_key(std::slice::from_ref(a))).filter(|s| !s.is_empty()).collect()
}

/// Edits needed to turn one title into the other, counting characters.
fn distance(a: &str, b: &str) -> usize {
    let b: Vec<char> = b.chars().collect();
    let mut row: Vec<usize> = (0..=b.len()).collect();
    for (i, ca) in a.chars().enumerate() {
        let mut last = row[0];
        row[0] = i + 1;
        for (j, cb) in b.iter().enumerate() {
            let here = row[j + 1];
            row[j + 1] = (last + usize::from(ca != *cb)).min(row[j] + 1).min(row[j + 1] + 1);
            last = here;
        }
    }
    row[b.len()]
}

/// How well a book's title fits a listed title, strongest last.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum TitleFit {
    /// A typo or two apart, in a long title.
    Near,
    /// One is the other without its subtitle.
    Shorter,
    /// The same whole title.
    Same,
}

impl TitleFit {
    fn words(self) -> &'static str {
        match self {
            TitleFit::Same => "The same title",
            TitleFit::Shorter => "The same title, without its subtitle",
            TitleFit::Near => "A nearly identical title",
        }
    }
}

/// Whether the number a title gives its book contradicts the number the
/// list gives it: "Exile: De'Vas Chronicles Book 1" is never book 4 of
/// anything (embre, 10 December). A number both titles carry ("Catch-22")
/// isn't a place in the series.
fn number_disagrees(book: &str, listed: &str, position: Option<f64>) -> bool {
    let (Some(p), Some(n)) = (position, number_of_title(book)) else { return false };
    number_of_title(listed) != Some(n) && (n as f64 - p).abs() > 1e-6
}

/// How a book's title fits a listed one, comparing whole titles (embre, 10
/// December: "compare the whole title"). Numbers in either title must agree
/// with each other and with the list's number for the book.
fn title_fit(book: &str, listed: &str, position: Option<f64>) -> Option<TitleFit> {
    if numbered_apart(book, listed) || number_disagrees(book, listed, position) {
        return None;
    }
    let (a, b) = (whole_title_key(book), whole_title_key(listed));
    if a.is_empty() || b.is_empty() {
        return None;
    }
    if a == b {
        return Some(TitleFit::Same);
    }
    if title_beginnings(book).contains(&b) || title_beginnings(listed).contains(&a) {
        return Some(TitleFit::Shorter);
    }
    // A typo or two, only in titles long enough that it can't be another
    // book ("Shadow Rising" isn't "Shadows Rising").
    let short = a.chars().count().min(b.chars().count());
    if short >= 15 && distance(&a, &b) <= 2 {
        return Some(TitleFit::Near);
    }
    None
}

/// Words in a title that say it holds several books of its series.
const OMNIBUS_WORDS: &[&str] = &["omnibus", "box set", "boxed set", "boxset", "complete series", "complete collection", "complete saga", "complete trilogy"];

/// Whether a title says it's an omnibus, box set or complete series.
fn looks_like_omnibus(title: &str) -> bool {
    let lower = title.to_lowercase();
    let folded = lower.split(|c: char| !c.is_alphanumeric()).filter(|w| !w.is_empty()).collect::<Vec<_>>().join(" ");
    OMNIBUS_WORDS.iter().any(|w| folded.contains(w)) || named_omnibus_range(title).is_some()
}

/// The books an omnibus's title says it holds, for this series: "Beyond
/// Superpowered: Omnibus Books 1-3" gives 1 to 3. Only a range written out
/// counts; "The Complete Series" doesn't say which books (embre, 10 December).
fn omnibus_range_for(title: &str, series: &str) -> Option<(f64, f64)> {
    let (found, start, end) = named_omnibus_range(title)?;
    let want = folded_work_words(&series.to_lowercase());
    let found = found.strip_prefix("the ").unwrap_or(&found).to_string();
    let want = want.strip_prefix("the ").unwrap_or(&want).to_string();
    (found == want).then_some((start, end))
}

/// Audible's search answer as the books of one series. Only products that
/// say they're in it (by name) count, in the language most of them are in,
/// and box sets ("1-3") are left out.
pub fn audible_series_from(data: &Value, name: &str) -> Vec<SeriesEntry> {
    let want = series_id(name);
    let mut found: Vec<(SeriesEntry, Option<String>)> = Vec::new();
    for p in data["products"].as_array().into_iter().flatten() {
        let Some(title) = text(&p["title"]) else { continue };
        let Some(series) = p["series"].as_array().and_then(|list| list.iter().find(|s| text(&s["title"]).is_some_and(|t| series_id(&t) == want)))
        else {
            continue;
        };
        let sequence = &series["sequence"];
        if text(sequence).is_some_and(|s| s.contains('-')) {
            continue;
        }
        let cover = p["product_images"].as_object().and_then(|images| ["500", "1024", "252"].iter().find_map(|size| images.get(*size)).and_then(text));
        let authors = p["authors"].as_array().map(|a| a.iter().filter_map(|x| text(&x["name"])).collect()).unwrap_or_default();
        found.push((
            SeriesEntry { title, position: number(sequence), authors, cover_url: cover.map(|c| c.replace("http://", "https://")), source: "audible".into(), published: text(&p["release_date"]), links: text(&p["asin"]).map(|a| SourceLink::new("Audible", format!("https://www.audible.com/pd/{a}"))).unwrap_or_default() },
            text(&p["language"]).map(|l| l.to_lowercase()),
        ));
    }
    let mut counts: Vec<(Option<String>, usize)> = Vec::new();
    for (_, language) in &found {
        match counts.iter_mut().find(|(l, _)| l == language) {
            Some((_, n)) => *n += 1,
            None => counts.push((language.clone(), 1)),
        }
    }
    let main = counts.into_iter().max_by_key(|(_, n)| *n).and_then(|(l, _)| l);
    found.into_iter().filter(|(_, l)| main.is_none() || *l == main).map(|(e, _)| e).collect()
}

/// Looks the series up in Audible's public catalogue (no account needed).
pub fn search_audible_series(name: &str, author: &str) -> Result<Vec<SeriesEntry>> {
    let agent: ureq::Agent = ureq::Agent::config_builder()
        .timeout_global(Some(std::time::Duration::from_secs(20)))
        .user_agent(concat!("The Bound Vigil/", env!("CARGO_PKG_VERSION"), " (desktop eBook reader)"))
        .build()
        .into();
    let mut all = Vec::new();
    for page in 0..2 {
        let mut request = agent
            .get("https://api.audible.com/1.0/catalog/products")
            .query("num_results", "50")
            .query("page", page.to_string())
            .query("products_sort_by", "Relevance")
            .query("response_groups", "contributors,media,product_attrs,series")
            .query("keywords", name.trim());
        if !author.trim().is_empty() {
            request = request.query("author", author.trim());
        }
        let mut response = request.call().map_err(|e| Error::Offline(format!("Audible couldn't be reached: {e}")))?;
        let data: Value = response.body_mut().read_json().map_err(|e| Error::Offline(format!("Audible's answer couldn't be read: {e}")))?;
        let more = data["products"].as_array().is_some_and(|p| p.len() == 50);
        all.extend(audible_series_from(&data, name));
        if !more {
            break;
        }
    }
    Ok(all)
}

/// Hardcover's answer as the books of one series: the series of that name
/// with the most books, in order.
pub fn hardcover_series_from(data: &Value) -> Vec<SeriesEntry> {
    let Some(series) = data["series"]
        .as_array()
        .and_then(|list| list.iter().max_by_key(|s| s["book_series"].as_array().map_or(0, Vec::len)))
    else {
        return Vec::new();
    };
    series["book_series"]
        .as_array()
        .into_iter()
        .flatten()
        .filter(|b| !b["compilation"].as_bool().unwrap_or(false))
        .filter_map(|b| {
            let book = &b["book"];
            Some(SeriesEntry {
                title: text(&book["title"])?,
                position: number(&b["position"]),
                authors: book["contributions"]
                    .as_array()
                    .map(|c| c.iter().filter_map(|x| text(&x["author"]["name"])).collect())
                    .unwrap_or_default(),
                cover_url: text(&book["image"]["url"]),
                source: "hardcover".into(),
                published: text(&book["release_date"]),
                links: text(&book["slug"]).map(|s| SourceLink::new("Hardcover", format!("https://hardcover.app/books/{s}"))).unwrap_or_default(),
            })
        })
        .collect()
}

/// Looks the series up on Hardcover with the person's own connection.
pub fn search_hardcover_series(net: &dyn Transport, token: &str, name: &str) -> Result<Vec<SeriesEntry>> {
    let data = graphql(
        net,
        token,
        "query ($name: String!) { series(where: {name: {_eq: $name}}, limit: 5) { name \
         book_series(order_by: {position: asc}) { position compilation \
         book { title slug release_date image { url } contributions(limit: 3) { author { name } } } } } }",
        json!({ "name": name.trim() }),
    )?;
    Ok(hardcover_series_from(&data))
}

/// Words in a title that say it isn't a book: a game, its guide, a film, a
/// soundtrack (embre, 4 December: "Perfect Dark Zero the video game").
const NOT_BOOKS: &[&str] = &["video game", "(game)", "strategy guide", "game guide", "prima official", "soundtrack", "(film)", "(tv series)"];

/// Whether a listed title is plainly something other than a book.
pub fn not_a_book(title: &str) -> bool {
    let title = title.to_lowercase();
    NOT_BOOKS.iter().any(|w| title.contains(w))
}

/// One list from several sources: the first source to name a number keeps
/// it, the same title is only listed once, and books come in series order.
pub fn merge(lists: Vec<Vec<SeriesEntry>>) -> Vec<SeriesEntry> {
    let mut out: Vec<SeriesEntry> = Vec::new();
    for entry in lists.into_iter().flatten().filter(|e| !not_a_book(&e.title)) {
        let same_number = |e: &SeriesEntry| matches!((e.position, entry.position), (Some(a), Some(b)) if (a - b).abs() < 1e-6);
        // Two sources name the same book: the same whole title, or one with
        // a subtitle the other leaves off, or a series prefix ("Discworld 4:
        // Mort") the other leaves off. A number alone isn't enough (embre,
        // 10 December): one source's wrong book 5 mustn't replace another's
        // right one, so both stay listed.
        let same_book = |e: &SeriesEntry| same_listed_book(&e.title, &entry.title);
        // One source numbers it and another doesn't, adding or leaving off a
        // subtitle ("Tress of the Emerald Sea" as Book 1, and "Tress of the
        // Emerald Sea: A Cosmere Novel" with no number): one book, when the
        // authors don't disagree (embre, 18 December: an owned book showed as
        // missing).
        let unnumbered_same = |e: &SeriesEntry| {
            e.position.is_none() != entry.position.is_none() && same_book(e) && {
                let (a, b) = (surnames(&e.authors), surnames(&entry.authors));
                a.is_empty() || b.is_empty() || !a.is_disjoint(&b)
            }
        };
        let found = out.iter_mut().find(|e| {
            (same_number(e) && same_book(e))
                || (whole_title_key(&e.title) == whole_title_key(&entry.title) && (e.position.is_none() || entry.position.is_none()))
                || unnumbered_same(e)
        });
        if let Some(kept) = found {
            if kept.position.is_none() && entry.position.is_some() {
                // The numbered listing's title is the one shown.
                kept.position = entry.position;
                kept.title = entry.title.clone();
            }
            if kept.cover_url.is_none() {
                kept.cover_url = entry.cover_url;
            }
            if kept.published.is_none() {
                kept.published = entry.published;
            }
            if kept.authors.is_empty() {
                kept.authors = entry.authors;
            }
            // Every source that lists it keeps its page, so where a book
            // came from can always be told.
            for link in entry.links {
                if !kept.links.iter().any(|l| l.url == link.url) {
                    kept.links.push(link);
                }
            }
            continue;
        }
        out.push(entry);
    }
    out.sort_by(|a, b| a.position.unwrap_or(f64::MAX).total_cmp(&b.position.unwrap_or(f64::MAX)));
    out
}

/// Whether two listed titles name one book: the same whole title, or one is
/// a part of the other between colons ("Mort" in "Discworld 4: Mort" or
/// "Mort: A Discworld Novel").
fn same_listed_book(a: &str, b: &str) -> bool {
    let (ka, kb) = (whole_title_key(a), whole_title_key(b));
    if ka.is_empty() || kb.is_empty() {
        return false;
    }
    ka == kb || title_parts(a).contains(&kb) || title_parts(b).contains(&ka)
}

/// The whole-title keys of every run of a title's colon-separated parts.
fn title_parts(title: &str) -> Vec<String> {
    let base = strip_bracket_tags(title);
    let parts: Vec<&str> = base.split(':').collect();
    let mut out = Vec::new();
    for i in 0..parts.len() {
        for j in i + 1..=parts.len() {
            let key = whole_title_key(&parts[i..j].join(":"));
            if !key.is_empty() {
                out.push(key);
            }
        }
    }
    out
}

/// What is saved for a series.
#[derive(Debug, Default, Clone)]
struct Saved {
    name: String,
    books: Vec<SeriesEntry>,
    hidden: Vec<String>,
    denied: Vec<String>,
    read: Vec<String>,
    removed: Vec<String>,
    /// Listed books the person said they already have, by key, with the
    /// book in the library that is it ("Already in my Archive").
    owned: std::collections::BTreeMap<String, String>,
    checked_at: Option<String>,
}

/// Books the person added to a series list by hand.
pub const BY_HAND: &str = "you";

/// Turns a key on or off in one of a series' lists of keys.
fn toggle(list: &mut Vec<String>, key: &str, on: bool) {
    list.retain(|k| k != key);
    if on {
        list.push(key.to_string());
    }
}

/// Turns a listed book's key on or off; turning it off also takes away the
/// key an older TBV kept for it (its title before the subtitle).
fn toggle_entry(books: &[SeriesEntry], list: &mut Vec<String>, key: &str, on: bool) {
    if !on {
        for entry in books.iter().filter(|b| b.key_among(books) == key) {
            let legacy = entry.legacy_key();
            list.retain(|k| *k != legacy);
        }
    }
    toggle(list, key, on);
}

impl Library {
    /// Every book of the series list found online (none when it was never
    /// looked up), whether or not the library has it.
    pub(crate) fn series_list(&self, name: &str) -> Result<Vec<SeriesEntry>> {
        Ok(self.saved_series(name)?.map(|s| s.books).unwrap_or_default())
    }

    fn saved_series(&self, name: &str) -> Result<Option<Saved>> {
        let row = self
            .conn
            .query_row(
                "SELECT name, books, hidden, denied, checked_at, read, removed, owned FROM series_lists WHERE id = ?1",
                params![series_id(name)],
                |r| {
                    Ok((
                        r.get::<_, String>(0)?,
                        r.get::<_, String>(1)?,
                        r.get::<_, String>(2)?,
                        r.get::<_, String>(3)?,
                        r.get::<_, Option<String>>(4)?,
                        r.get::<_, String>(5)?,
                        r.get::<_, String>(6)?,
                        r.get::<_, String>(7)?,
                    ))
                },
            )
            .optional()?;
        Ok(row.map(|(name, books, hidden, denied, checked_at, read, removed, owned)| Saved {
            name,
            // Lists saved (or synced from a device) before one book listed
            // twice was folded into one are folded as they're read.
            books: merge(vec![serde_json::from_str(&books).unwrap_or_default()]),
            hidden: serde_json::from_str(&hidden).unwrap_or_default(),
            denied: serde_json::from_str(&denied).unwrap_or_default(),
            read: serde_json::from_str(&read).unwrap_or_default(),
            removed: serde_json::from_str(&removed).unwrap_or_default(),
            owned: serde_json::from_str(&owned).unwrap_or_default(),
            checked_at,
        }))
    }

    fn save_series(&self, saved: &Saved) -> Result<()> {
        // A change of the person's own goes at once, even after one found online that could wait.
        self.conn.execute(
            "DELETE FROM sync_can_wait WHERE kind = 'series' AND key = json_array(?1)",
            params![series_id(&saved.name)],
        )?;
        self.conn.execute(
            "INSERT INTO series_lists (id, name, books, hidden, denied, checked_at, updated_at, read, removed, owned) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, books = excluded.books, hidden = excluded.hidden,
                denied = excluded.denied, checked_at = excluded.checked_at, updated_at = excluded.updated_at, read = excluded.read,
                removed = excluded.removed, owned = excluded.owned",
            params![
                series_id(&saved.name),
                saved.name.trim(),
                serde_json::to_string(&saved.books)?,
                serde_json::to_string(&saved.hidden)?,
                serde_json::to_string(&saved.denied)?,
                saved.checked_at,
                now_utc(),
                serde_json::to_string(&saved.read)?,
                serde_json::to_string(&saved.removed)?,
                serde_json::to_string(&saved.owned)?,
            ],
        )?;
        Ok(())
    }

    /// Notes when a series was last looked at, without sending it to other devices.
    fn note_series_checked(&self, saved: &Saved) -> Result<()> {
        use std::sync::atomic::Ordering;
        self.sync_live.store(false, Ordering::Relaxed);
        let done = self
            .conn
            .execute("UPDATE series_lists SET checked_at = ?2 WHERE id = ?1", params![series_id(&saved.name), saved.checked_at])
            .map(|_| ())
            .map_err(Into::into);
        self.sync_live.store(true, Ordering::Relaxed);
        done
    }

    /// Keeps the list just looked up online for a series. What was hidden,
    /// denied or marked read stays so, and books added by hand stay listed.
    pub fn save_series_found(&self, name: &str, books: Vec<SeriesEntry>) -> Result<SeriesReview> {
        let existing = self.saved_series(name)?;
        let mut saved = existing.clone().unwrap_or_default();
        saved.name = name.trim().to_string();
        let by_hand: Vec<SeriesEntry> = saved.books.iter().filter(|b| b.source == BY_HAND).cloned().collect();
        saved.books = merge(vec![by_hand, books]);
        saved.checked_at = Some(now_utc().to_string());
        // Found just as it was: only when it was looked at changes, and that
        // stays on this device. A check of every series otherwise sent each
        // one to every device again (heat while reading, embre 23 December).
        // In any order: sources answering in another order isn't a change.
        let listed = |books: &[SeriesEntry]| {
            let mut each: Vec<String> = books.iter().filter_map(|b| serde_json::to_string(b).ok()).collect();
            each.sort();
            each
        };
        let unchanged = existing
            .as_ref()
            .is_some_and(|was| was.checked_at.is_some() && was.name == saved.name && listed(&was.books) == listed(&saved.books));
        if unchanged {
            self.note_series_checked(&saved)?;
        } else {
            self.save_series(&saved)?;
            // Found online: sent along with the next sync, or after a while
            // like a reading place, never a sync of its own straight away.
            self.conn.execute(
                "INSERT OR IGNORE INTO sync_can_wait (kind, key) VALUES ('series', json_array(?1))",
                params![series_id(&saved.name)],
            )?;
        }
        self.series_review(name)
    }

    /// Hides one missing book of a series, or shows it again.
    pub fn hide_series_book(&self, name: &str, key: &str, hidden: bool) -> Result<SeriesReview> {
        let mut saved = self.saved_series(name)?.ok_or_else(|| Error::Unsuitable(format!("TBV hasn't looked up {name} yet")))?;
        toggle_entry(&saved.books, &mut saved.hidden, key, hidden);
        self.save_series(&saved)?;
        self.series_review(name)
    }

    /// Says one missing book isn't in the series at all (a wrong match
    /// online), or puts it back. It stays off when the series is looked up
    /// again.
    pub fn remove_listed_series_book(&self, name: &str, key: &str, removed: bool) -> Result<SeriesReview> {
        let mut saved = self.saved_series(name)?.ok_or_else(|| Error::Unsuitable(format!("TBV hasn't looked up {name} yet")))?;
        toggle_entry(&saved.books, &mut saved.removed, key, removed);
        self.save_series(&saved)?;
        self.series_review(name)
    }

    /// Marks one missing book of a series as read elsewhere, or not.
    pub fn mark_series_book_read(&self, name: &str, key: &str, read: bool) -> Result<SeriesReview> {
        let mut saved = self.saved_series(name)?.ok_or_else(|| Error::Unsuitable(format!("TBV hasn't looked up {name} yet")))?;
        toggle_entry(&saved.books, &mut saved.read, key, read);
        self.save_series(&saved)?;
        self.series_review(name)
    }

    /// Says a listed book is one already in the library ("Already in my
    /// Archive"), or takes that back (None). It then counts as owned, even
    /// when that book already holds another number of the series.
    pub fn link_series_book(&self, name: &str, key: &str, book_id: Option<&str>) -> Result<SeriesReview> {
        let mut saved = self.saved_series(name)?.ok_or_else(|| Error::Unsuitable(format!("TBV hasn't looked up {name} yet")))?;
        let Some(entry) = saved.books.iter().find(|b| b.key_among(&saved.books) == key || b.legacy_key() == key) else {
            return Err(Error::Unsuitable("that book isn't on the series' list any more".into()));
        };
        let own = entry.key_among(&saved.books);
        match book_id {
            Some(id) => {
                if self.book(id)?.is_none() {
                    return Err(Error::Unsuitable("that book isn't in the Archive any more".into()));
                }
                saved.owned.insert(own, id.to_string());
            }
            None => {
                saved.owned.remove(&own);
            }
        }
        self.save_series(&saved)?;
        self.series_review(name)
    }

    /// Adds a book no source knows to the series' list.
    pub fn add_series_book(&self, name: &str, title: &str, position: Option<f64>, authors: Vec<String>) -> Result<SeriesReview> {
        let title = title.trim();
        if title.is_empty() {
            return Err(Error::Unsuitable("give the book a title".into()));
        }
        if position.is_some_and(|p| !p.is_finite() || p < 0.0) {
            return Err(Error::Unsuitable("its number in the series should be 0 or more".into()));
        }
        let mut saved = self.saved_series(name)?.unwrap_or_default();
        saved.name = name.trim().to_string();
        let entry = SeriesEntry { title: title.to_string(), position, authors, cover_url: None, source: BY_HAND.into(), published: None, links: Vec::new() };
        // Takes the place of a listed book with the same number.
        let key = entry.key();
        saved.books.retain(|b| b.key() != key && !(entry.position.is_some() && b.position == entry.position));
        saved.books.push(entry);
        saved.books = merge(vec![std::mem::take(&mut saved.books)]);
        self.save_series(&saved)?;
        self.series_review(name)
    }

    /// Takes a book added by hand off the series' list.
    pub fn remove_series_book(&self, name: &str, key: &str) -> Result<SeriesReview> {
        let mut saved = self.saved_series(name)?.ok_or_else(|| Error::Unsuitable(format!("TBV hasn't looked up {name} yet")))?;
        let keys: Vec<String> = saved.books.iter().map(|b| b.key_among(&saved.books)).collect();
        let mut at = 0;
        saved.books.retain(|b| {
            at += 1;
            !(b.source == BY_HAND && keys[at - 1] == key)
        });
        self.save_series(&saved)?;
        self.series_review(name)
    }

    /// Puts these books in the series, each with its number, as details edits.
    pub fn approve_series_matches(&self, name: &str, approvals: &[Approval]) -> Result<SeriesReview> {
        self.place_in_series(name, approvals)?;
        self.series_review(name)
    }

    /// Approve without reading the series again afterwards, for pages that
    /// approve many books one after another (embre, 10 December: buttons
    /// froze while each Approve read the whole library).
    pub fn place_in_series(&self, name: &str, approvals: &[Approval]) -> Result<()> {
        let name = name.trim();
        for a in approvals {
            let Some(book) = self.book(&a.book_id)? else { continue };
            let mut places: Vec<SeriesPlace> = if book.series_places.is_empty() {
                book.series
                    .iter()
                    .filter(|s| !s.trim().is_empty())
                    .map(|s| SeriesPlace { name: s.trim().to_string(), number: book.series_index, ..Default::default() })
                    .collect()
            } else {
                book.series_places.clone()
            };
            let main = places.first().map(|p| series_id(&p.name));
            let id = series_id(name);
            let replaced = a.replace.as_deref().map(series_id);
            // Only the chosen place changes; every other one stays (embre,
            // 10 December). The new place takes the main spot when it was
            // the main one that was replaced, or there was none.
            let at = places.iter().position(|p| series_id(&p.name) == id || replaced.as_deref() == Some(series_id(&p.name).as_str()));
            let place = SeriesPlace { name: name.to_string(), number: a.position, end: a.end.filter(|e| a.position.is_some_and(|n| *e > n)), ..Default::default() };
            places.retain(|p| series_id(&p.name) != id && replaced.as_deref() != Some(series_id(&p.name).as_str()));
            let becomes_main = main.is_none() || main.as_deref() == Some(id.as_str()) || main == replaced;
            if becomes_main {
                places.insert(0, place);
            } else {
                places.insert(at.unwrap_or(places.len()).min(places.len()), place);
            }
            let first = &places[0];
            let changes = vec![
                DetailChange { field: "series".into(), value: Some(first.name.clone()) },
                DetailChange { field: "series_index".into(), value: Some(first.number.map(number_text).unwrap_or_default()) },
                DetailChange { field: "series_list".into(), value: Some(serde_json::to_string(&places)?) },
            ];
            self.edit_details(std::slice::from_ref(&a.book_id), &changes)?;
        }
        Ok(())
    }

    /// Deny without reading the series again afterwards.
    pub fn deny_in_series(&self, name: &str, book_ids: &[BookId]) -> Result<()> {
        let mut saved = self.saved_series(name)?.unwrap_or_default();
        saved.name = name.trim().to_string();
        for id in book_ids {
            if !saved.denied.iter().any(|d| d == id.as_str()) {
                saved.denied.push(id.to_string());
            }
        }
        self.save_series(&saved)
    }

    /// Box sets whose series name ends in the books they hold ("Barbarian
    /// Chef 1-3") are put in the series itself as books 1 to 3, as if
    /// typed in their details (embre, 28 November). Only where the series
    /// wasn't set by hand. `book`: just that one, after it's imported.
    pub fn split_ranged_series(&self, book: Option<&str>) -> Result<usize> {
        let found: Vec<(String, String)> = self
            .conn
            .prepare(
                "SELECT b.id, COALESCE(f.value, b.series) FROM books b
                 LEFT JOIN metadata_fetched f ON f.book_id = b.id AND f.field = 'series'
                 WHERE b.deleted_at IS NULL AND (?1 IS NULL OR b.id = ?1)
                   AND COALESCE(f.value, b.series) GLOB '*[0-9]*[-–—]*[0-9]*'
                   AND NOT EXISTS (SELECT 1 FROM metadata_overrides o WHERE o.book_id = b.id AND o.field IN ('series', 'series_list'))",
            )?
            .query_map(params![book], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut split = 0;
        for (id, series) in found {
            let Some((name, start, end)) = ranged_name(&series) else { continue };
            let list = serde_json::to_string(&[SeriesPlace { name: name.clone(), number: Some(start), end: Some(end), ..Default::default() }])?;
            self.edit_details(
                std::slice::from_ref(&id),
                &[
                    DetailChange { field: "series".into(), value: Some(name) },
                    DetailChange { field: "series_index".into(), value: Some(number_text(start)) },
                    DetailChange { field: "series_list".into(), value: Some(list) },
                ],
            )?;
            split += 1;
        }
        Ok(split)
    }

    /// Remembers these books aren't in the series, so they aren't offered again.
    pub fn deny_series_matches(&self, name: &str, book_ids: &[BookId]) -> Result<SeriesReview> {
        self.deny_in_series(name, book_ids)?;
        self.series_review(name)
    }

    /// The books an omnibus holds that the library also has on their own:
    /// each one numbered within one of its ranges (embre, 3 December).
    /// Other omnibuses are left out. Empty for a book that isn't an omnibus.
    pub(crate) fn books_held_by(&self, book_id: &str) -> Result<Vec<BookPreview>> {
        let Some(omnibus) = self.book(book_id)? else { return Ok(Vec::new()) };
        let mut out: Vec<BookPreview> = Vec::new();
        for range in omnibus.series_places.iter().filter(|p| p.number.is_some() && p.end.is_some()) {
            let sql = format!("{BOOK_COLUMNS} {BOOK_FROM} AND {}", in_series_sql(&quoted(&range.name)));
            let mut statement = self.conn.prepare(&sql)?;
            let books = statement.query_map([], book_from_row)?.collect::<std::result::Result<Vec<_>, _>>()?;
            for book in books {
                if book.id == omnibus.id || out.iter().any(|b| b.id == book.id) {
                    continue;
                }
                let places = places_in(&book, &range.name);
                let single = places.len() == 1 && places[0].end.is_none();
                if single && places[0].number.is_some_and(|n| range.holds(n)) {
                    out.push(book);
                }
            }
        }
        Ok(out)
    }

    /// Recheck only the saved candidates for a single committed import. No
    /// provider lookups, no scan of the library, and no changes to book records.
    pub fn match_imported_series_listings(&self, book_id: &str, candidates: &[ImportListing]) -> Result<Vec<usize>> {
        let Some(book) = self.book(book_id)? else { return Ok(Vec::new()) };
        if book.audio_type.as_deref().is_some_and(|kind| kind != "audiobook") {
            return Ok(Vec::new());
        }
        let mut matched = Vec::new();
        let mut checked = std::collections::HashMap::new();
        for (i, entry) in candidates.iter().enumerate() {
            let exact = same_work(&entry.title, &entry.authors, &book);
            let volume = entry.position.is_some_and(|n| places_in(&book, &entry.series).iter().any(|p| p.holds(n)));
            // An explicit series and volume identify an omnibus's contents;
            // numbers alone, or numbers from another series, don't.
            let known = volume || same_named_omnibus(&entry.title, &entry.authors, &entry.series, &book) ||
                (exact && !place_conflicts(&book, &entry.series, entry.position));
            if !known {
                continue;
            }
            let id = series_id(&entry.series);
            let saved = match checked.entry(id) {
                std::collections::hash_map::Entry::Occupied(found) => found.into_mut(),
                std::collections::hash_map::Entry::Vacant(slot) => slot.insert(self.saved_series(&entry.series)?),
            };
            if saved.as_ref().is_some_and(|s| s.denied.iter().any(|id| id == book_id) || s.removed.contains(&entry.key)) {
                continue;
            }
            matched.push(i);
        }
        // Competing claims with no series metadata should be confirmed, not
        // all treated as the same volume just because their titles fit.
        if book.series.is_none() && book.series_places.is_empty() && matched.len() > 1 {
            return Ok(Vec::new());
        }
        Ok(matched)
    }

    /// The series as TBV sees it now: what's missing, and what in the
    /// library probably belongs to it.
    pub fn series_review(&self, name: &str) -> Result<SeriesReview> {
        // The same quick look as the whole-library scan: books by the list's
        // authors or with a listed title, not every book compared with every
        // listed one (embre's log, 12 December: a series page took 20 s).
        match self.reviews_of(&[name.to_string()])?.pop() {
            Some(review) => Ok(review),
            None => self.review(name, false),
        }
    }

    /// For Missing from your library: each series' listed books still
    /// missing. The library is read once for all of them, and only books by
    /// the series' authors are looked at beyond its own, so a book added
    /// without series details still counts as in the library when it's the
    /// same work (embre, 10 December: the list didn't change when books were
    /// added). None for a series that failed.
    pub fn series_news_review(&self, names: &[String]) -> Vec<Option<SeriesReview>> {
        match self.reviews_of(names) {
            Ok(reviews) => reviews.into_iter().map(Some).collect(),
            Err(_) => names.iter().map(|name| self.review(name, true).ok()).collect(),
        }
    }

    /// Every book in the library that TBV thinks belongs to a series it has
    /// a list for, though its details don't say so (or don't give its
    /// number): what each series page offers under "Might be in this
    /// series", for all series at once, so they can be approved without
    /// opening each series (embre, 10 December). One read of the library.
    pub fn series_suggestions(&self) -> Result<Vec<SeriesSuggestion>> {
        let names: Vec<String> = {
            let mut statement = self.conn.prepare("SELECT name FROM series_lists ORDER BY name COLLATE NOCASE")?;
            let rows = statement.query_map([], |r| r.get::<_, String>(0))?.collect::<std::result::Result<Vec<_>, _>>()?;
            rows
        };
        Ok(self
            .reviews_of(&names)?
            .into_iter()
            .filter(|r| !r.matches.is_empty() || !r.unchecked.is_empty())
            .map(|r| SeriesSuggestion { series: r.name, matches: r.matches, unchecked: r.unchecked })
            .collect())
    }

    /// Reviews of several series from one read of the library.
    fn reviews_of(&self, names: &[String]) -> Result<Vec<SeriesReview>> {
        let lists = self.all_series_lists()?;
        // Owned, shown or not (see `review`); hidden books are left out of the reviews below.
        let sql = format!("{BOOK_COLUMNS} {}", crate::home::book_from_owned());
        let mut statement = self.conn.prepare(&sql)?;
        let books = statement.query_map([], book_from_row)?.collect::<std::result::Result<Vec<_>, _>>()?;
        let hidden = self.hidden_book_ids()?;
        // Which series each book is in, and whose books they are.
        let mut by_series: std::collections::HashMap<String, Vec<usize>> = std::collections::HashMap::new();
        let mut by_surname: std::collections::HashMap<String, Vec<usize>> = std::collections::HashMap::new();
        // Books by whole title: a listed book with no author, or a book with
        // no author, only ever counts when the whole title is the same, so
        // those are found by title instead of comparing every book in the
        // library with the list (embre, 11 December: the scan took minutes
        // on 11,200 books and held up View info and the Archive).
        let mut by_title: std::collections::HashMap<String, Vec<usize>> = std::collections::HashMap::new();
        let by_id: std::collections::HashMap<&str, usize> = books.iter().enumerate().map(|(i, b)| (b.id.as_str(), i)).collect();
        for (i, book) in books.iter().enumerate() {
            let mut ids: HashSet<String> = book.series_places.iter().map(|p| series_id(&p.name)).collect();
            if book.series_places.is_empty() {
                if let Some(main) = book.series.as_deref().filter(|s| !s.trim().is_empty()) {
                    ids.insert(series_id(main));
                }
            }
            for id in ids {
                by_series.entry(id).or_default().push(i);
            }
            let key = whole_title_key(&book.title);
            if !key.is_empty() {
                by_title.entry(key).or_default().push(i);
            }
            for name in surnames(&book.authors) {
                by_surname.entry(name).or_default().push(i);
            }
        }
        let mut out = Vec::with_capacity(names.len());
        for name in names {
            let saved = self.saved_series(name)?;
            let id = series_id(name);
            let inside: Vec<&BookPreview> = by_series
                .get(&id)
                .map(|at| at.iter().map(|&i| &books[i]).filter(|b| place_in(b, &id).is_some()).collect())
                .unwrap_or_default();
            let inside_ids: HashSet<&str> = inside.iter().map(|b| b.id.as_str()).collect();
            // The books that could fit: by one of the list's authors, or with
            // a listed book's whole title (all a book or entry without an
            // author can match on).
            let mut at: Vec<usize> = Vec::new();
            for entry in saved.iter().flat_map(|s| s.books.iter()) {
                for surname in surnames(&entry.authors) {
                    at.extend(by_surname.get(&surname).into_iter().flatten().copied());
                }
                at.extend(by_title.get(&whole_title_key(&entry.title)).into_iter().flatten().copied());
            }
            // The library's own order, as a full read gives it.
            // Books the person said a listed book is ("Already in my Archive").
            for id in saved.iter().flat_map(|s| s.owned.values()) {
                at.extend(by_id.get(id.as_str()).copied());
            }
            at.sort_unstable();
            at.dedup();
            let outside: Vec<&BookPreview> = at.into_iter().map(|i| &books[i]).filter(|b| !inside_ids.contains(b.id.as_str())).collect();
            out.push(without_hidden(review_among(name, saved, &inside, &outside, &lists), &hidden));
        }
        Ok(out)
    }

    /// What the book's saved series lists say about it: for Find details,
    /// which offers the listing as a result when online searches miss the
    /// volume (embre, 10 December: Villain for Hire 6). Only the entry that
    /// is this book: its whole title fits, or the title is the series' only
    /// clue and the number agrees.
    pub fn series_listings_of(&self, book_id: &str) -> Result<Vec<BookListing>> {
        let Some(book) = self.book(book_id)? else { return Ok(Vec::new()) };
        let mut out = Vec::new();
        for label in labels_of(&book) {
            let Some(saved) = self.saved_series(&label)? else { continue };
            let number = places_in(&book, &label).iter().find_map(|p| p.number);
            let entries: Vec<&SeriesEntry> = saved.books.iter().filter(|e| !e.marked_in(&saved.removed, &saved.books)).collect();
            let by_title = entries
                .iter()
                .filter_map(|e| title_fit(&book.title, &e.title, e.position).filter(|f| *f >= TitleFit::Shorter).map(|f| (f, *e)))
                .max_by_key(|(f, _)| *f)
                .map(|(_, e)| e);
            let by_number = || number.and_then(|n| entries.iter().find(|e| e.position.is_some_and(|p| (p - n).abs() < 1e-6)).copied());
            if let Some(entry) = by_title.or_else(by_number) {
                out.push(BookListing { series: saved.name.clone(), entry: entry.clone() });
            }
        }
        Ok(out)
    }

    /// Every saved series list's books, by series, without the ones the
    /// person said aren't in it: for telling whether a book's own series is
    /// right (embre, 10 December).
    fn all_series_lists(&self) -> Result<SeriesLists> {
        let mut statement = self.conn.prepare("SELECT id, books, removed FROM series_lists")?;
        let rows = statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        let mut lists = SeriesLists::new();
        for row in rows {
            let (id, books, removed) = row?;
            let books: Vec<SeriesEntry> = serde_json::from_str(&books).unwrap_or_default();
            let removed: Vec<String> = serde_json::from_str(&removed).unwrap_or_default();
            let kept = books.iter().filter(|b| !b.marked_in(&removed, &books)).cloned().collect();
            lists.insert(id, kept);
        }
        Ok(lists)
    }

    /// `own_only`: just the series' books, so no matches from outside it.
    fn review(&self, name: &str, own_only: bool) -> Result<SeriesReview> {
        let saved = self.saved_series(name)?;
        let id = series_id(name);
        // Every book kept, hidden ones too, so a hidden volume is owned and
        // never listed as missing; hidden books are then left out of what shows.
        let owned_from = crate::home::book_from_owned();
        let sql = if own_only {
            format!("{BOOK_COLUMNS} {owned_from} AND {}", in_series_sql(&quoted(name)))
        } else {
            format!("{BOOK_COLUMNS} {owned_from}")
        };
        let mut statement = self.conn.prepare(&sql)?;
        let books = statement.query_map([], book_from_row)?.collect::<std::result::Result<Vec<_>, _>>()?;
        let (inside, outside): (Vec<&BookPreview>, Vec<&BookPreview>) = books.iter().partition(|b| place_in(b, &id).is_some());
        let lists = if own_only { SeriesLists::new() } else { self.all_series_lists()? };
        let hidden = self.hidden_book_ids()?;
        Ok(without_hidden(review_among(name, saved, &inside, &outside, &lists), &hidden))
    }
}

/// A saved series list's entry for one book, with the series it's from.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookListing {
    pub series: String,
    pub entry: SeriesEntry,
}

/// Several series' matches to approve, for all of them at once.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SeriesSuggestion {
    pub series: String,
    pub matches: Vec<SeriesMatch>,
    /// Series to look up before more books can be offered here.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub unchecked: Vec<String>,
}

/// Every saved series list, by series id.
type SeriesLists = std::collections::HashMap<String, Vec<SeriesEntry>>;

/// What a book's own series label says, checked against that series' list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Label {
    /// Its list has the book.
    Right,
    /// Its list doesn't have it.
    Wrong,
    /// Never looked up (or nothing was found): can't tell yet.
    Unknown,
}

/// The series a book's details name, main first, each once.
fn labels_of(book: &BookPreview) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    let names = book.series.iter().cloned().chain(book.series_places.iter().map(|p| p.name.clone()));
    for name in names {
        let name = name.trim().to_string();
        if !name.is_empty() && !out.iter().any(|n| series_id(n) == series_id(&name)) {
            out.push(name);
        }
    }
    out
}

/// Whether a series' list has this book: its whole title (or the title
/// without a subtitle), by its author when both are known.
fn label_state(book: &BookPreview, label: &str, lists: &SeriesLists) -> Label {
    let Some(entries) = lists.get(&series_id(label)).filter(|e| !e.is_empty()) else { return Label::Unknown };
    let fits = entries.iter().any(|e| {
        let (a, b) = (surnames(&e.authors), surnames(&book.authors));
        let author = a.is_empty() || b.is_empty() || !a.is_disjoint(&b);
        author && title_fit(&book.title, &e.title, e.position).is_some_and(|f| f >= TitleFit::Shorter)
    });
    if fits {
        Label::Right
    } else {
        Label::Wrong
    }
}

/// A series as TBV sees it, from its saved list and the books given: those
/// in it, and those outside it that may belong. `lists`: every series'
/// saved list, to tell whether a book outside is right where it is.
/// A review with hidden books left out of what it shows: they still count
/// as owned for what's missing (so a hidden volume is never a book to get),
/// but aren't listed, matched or counted (Hidden comes first, embre's spec).
fn without_hidden(mut review: SeriesReview, hidden: &HashSet<String>) -> SeriesReview {
    if hidden.is_empty() {
        return review;
    }
    let shown_before = review.owned_books.len();
    review.owned_books.retain(|o| !hidden.contains(o.book.id.as_str()));
    review.owned = review.owned.saturating_sub(shown_before - review.owned_books.len());
    review.matches.retain(|m| !hidden.contains(m.book.id.as_str()));
    review
}

fn review_among(name: &str, saved: Option<Saved>, inside: &[&BookPreview], outside: &[&BookPreview], lists: &SeriesLists) -> SeriesReview {
    // Lists saved before a non-book was known to be one leave it out too.
    let saved = saved.map(|mut s| {
        s.books.retain(|b| !not_a_book(&b.title));
        s
    });
    let id = series_id(name);
    let place = |b: &BookPreview| place_in(b, &id).unwrap_or_default();
    let holds = |b: &BookPreview, n: f64| places_in(b, &id).iter().any(|p| p.holds(n));

    let Some(saved) = saved else {
        let owned_books = owned_in_order(inside, &[], &id);
        return SeriesReview {
            name: name.trim().to_string(),
            checked_at: None,
            listed: 0,
            owned: inside.len(),
            missing: Vec::new(),
            matches: Vec::new(),
            owned_books,
            unchecked: Vec::new(),
        };
    };
    let denied: HashSet<&str> = saved.denied.iter().map(String::as_str).collect();
    // The same author: both known and sharing a surname. A listed book with
    // no author only counts when the title itself backs it up, the whole
    // title and its number (embre, 10 December: Shadow Rising wasn't World
    // of Warcraft).
    let author_fits = |entry: &SeriesEntry, book: &BookPreview, fit: TitleFit| {
        let (a, b) = (surnames(&entry.authors), surnames(&book.authors));
        if a.is_empty() || b.is_empty() {
            return fit == TitleFit::Same && entry.position.is_some_and(|p| number_of_title(&book.title).is_some_and(|n| (n as f64 - p).abs() < 1e-6));
        }
        !a.is_disjoint(&b)
    };
    let mut missing = Vec::new();
    let mut matches: Vec<SeriesMatch> = Vec::new();
    let mut offered: HashSet<String> = HashSet::new();
    let mut matched_owned = Vec::new();
    let mut unchecked: Vec<String> = Vec::new();
    // Each book here stands for one book of the list: first those whose
    // number says which, then those whose title does.
    let mut used: HashSet<&str> = HashSet::new();
    // An omnibus stands for each book it holds, so it isn't used up by one.
    let ranged: HashSet<&str> = inside.iter().filter(|b| places_in(b, &id).iter().any(|p| p.end.is_some()) || places_in(b, &id).len() > 1).map(|b| b.id.as_str()).collect();
    // Which book of the list each book here is.
    let mut places: Vec<(&str, Option<f64>)> = Vec::new();
    // A number already held by a book here is had, whatever else a source
    // calls that book (two sources can disagree on a title).
    let numbered: Vec<bool> = saved
        .books
        .iter()
        .map(|entry| {
            let Some(p) = entry.position else { return false };
            let holders: Vec<&&BookPreview> = inside.iter().filter(|b| holds(b, p)).collect();
            if let Some(b) = holders.iter().find(|b| !used.contains(b.id.as_str()) && !ranged.contains(b.id.as_str())) {
                used.insert(b.id.as_str());
            }
            !holders.is_empty()
        })
        .collect();

    // Whether a book outside the series may be offered for it, by what its
    // own series say (embre, 10 December): its main series first, then the
    // next; one whose list has it means it's where it belongs. One never
    // looked up is looked up first. When none has it, approving asks which
    // to replace. None: don't offer.
    let mut verdicts: std::collections::HashMap<String, Option<Vec<String>>> = std::collections::HashMap::new();
    let mut verdict = |book: &BookPreview, unchecked: &mut Vec<String>| -> Option<Vec<String>> {
        if let Some(v) = verdicts.get(book.id.as_str()) {
            return v.clone();
        }
        let labels: Vec<String> = labels_of(book).into_iter().filter(|l| series_id(l) != id).collect();
        let mut unknown: Vec<String> = Vec::new();
        let mut right = false;
        for label in &labels {
            match label_state(book, label, lists) {
                Label::Right => {
                    right = true;
                    break;
                }
                Label::Unknown => unknown.push(label.clone()),
                Label::Wrong => {}
            }
        }
        let v = if right {
            None
        } else if !unknown.is_empty() {
            for l in unknown {
                if !unchecked.iter().any(|u| series_id(u) == series_id(&l)) {
                    unchecked.push(l);
                }
            }
            None
        } else {
            Some(labels)
        };
        verdicts.insert(book.id.to_string(), v.clone());
        v
    };

    // Omnibuses and box sets are never one book of the list (embre, 10
    // December): one whose title says which books it holds is offered as
    // those books; one that doesn't is offered to be marked by hand.
    let series_key = whole_title_key(name);
    let by_series_author = |book: &BookPreview| {
        let theirs = surnames(&book.authors);
        !theirs.is_empty() && saved.books.iter().any(|e| !surnames(&e.authors).is_disjoint(&theirs))
    };
    for &book in inside.iter().filter(|b| !ranged.contains(b.id.as_str()) && place(b).order().is_none()) {
        if !looks_like_omnibus(&book.title) || denied.contains(book.id.as_str()) {
            continue;
        }
        used.insert(book.id.as_str());
        let range = omnibus_range_for(&book.title, name);
        offered.insert(book.id.to_string());
        matches.push(SeriesMatch {
            book: (*book).clone(),
            position: range.map(|r| r.0),
            end: range.map(|r| r.1),
            omnibus: range.is_none(),
            reason: match range {
                Some((a, b)) => format!("Title lists Books {}–{}", number_text(a), number_text(b)),
                None => "Contents need confirmation".into(),
            },
            kind: MatchKind::Omnibus,
            yours: Vec::new(),
            for_key: None,
            replace: Vec::new(),
        });
    }
    for &book in outside {
        if !looks_like_omnibus(&book.title) || denied.contains(book.id.as_str()) || !by_series_author(book) {
            continue;
        }
        let range = omnibus_range_for(&book.title, name);
        let named = range.is_some() || title_beginnings(&book.title).first().is_some_and(|k| *k == series_key);
        if !named {
            continue;
        }
        let Some(replace) = verdict(book, &mut unchecked) else { continue };
        offered.insert(book.id.to_string());
        matches.push(SeriesMatch {
            book: book.clone(),
            position: range.map(|r| r.0),
            end: range.map(|r| r.1),
            omnibus: range.is_none(),
            reason: match range {
                Some((a, b)) => format!("Title lists Books {}–{}", number_text(a), number_text(b)),
                None => "Contents need confirmation".into(),
            },
            kind: MatchKind::Omnibus,
            yours: labels_of(book).into_iter().filter(|l| series_id(l) != id).collect(),
            for_key: None,
            replace,
        });
    }

    for (entry, numbered) in saved.books.iter().zip(numbered) {
        if numbered {
            continue;
        }
        // The person said it's a book already here: owned, whatever number
        // that book holds. A link to a book since deleted shows it missing.
        if let Some(linked) = saved.owned.get(&entry.key_among(&saved.books)) {
            if let Some(book) = inside.iter().chain(outside.iter()).find(|b| b.id.as_str() == linked) {
                let here = inside.iter().any(|b| b.id == book.id);
                if !here && !matched_owned.iter().any(|o: &OwnedBook| o.book.id == book.id) {
                    matched_owned.push(OwnedBook {
                        book: (*book).clone(),
                        position: entry.position,
                        place: SeriesPlace { name: saved.name.clone(), number: entry.position, ..Default::default() },
                    });
                }
                used.insert(book.id.as_str());
                offered.insert(book.id.to_string());
                continue;
            }
        }
        if inside.iter().any(|b| same_named_omnibus(&entry.title, &entry.authors, &id, b)) {
            continue;
        }
        // The book here whose title fits best: the same whole title before
        // one without its subtitle, before a typo (embre, 10 December: not
        // whichever comes first in the library).
        let by_title = inside
            .iter()
            .filter(|b| !used.contains(b.id.as_str()) && !ranged.contains(b.id.as_str()))
            .filter_map(|b| title_fit(&b.title, &entry.title, entry.position).map(|f| (f, *b)))
            .max_by_key(|(f, _)| *f);
        if let Some((fit, book)) = by_title {
            used.insert(book.id.as_str());
            places.push((book.id.as_str(), entry.position));
            // In the series already, but without its number.
            if place(book).order().is_none() && entry.position.is_some() && !denied.contains(book.id.as_str()) && offered.insert(book.id.to_string()) {
                matches.push(SeriesMatch {
                    book: (*book).clone(),
                    position: entry.position,
                    reason: format!("{} as the list's book", fit.words()),
                    kind: MatchKind::NoNumber,
                    yours: Vec::new(),
                    for_key: None,
                    end: None,
                    omnibus: false,
                    replace: Vec::new(),
                });
            }
            continue;
        }
        let key = entry.key_among(&saved.books);
        let hidden = entry.marked_in(&saved.hidden, &saved.books);
        let read = entry.marked_in(&saved.read, &saved.books);
        let removed = entry.marked_in(&saved.removed, &saved.books);
        if !removed {
            // The same work already in the library may have no series
            // metadata yet. Represent its ownership, not a metadata edit.
            let found: Vec<_> = outside.iter().filter(|b| !denied.contains(b.id.as_str()) &&
                !used.contains(b.id.as_str()) && !offered.contains(b.id.as_str()) && !place_conflicts(b, &id, entry.position) &&
                !looks_like_omnibus(&b.title) && same_work(&entry.title, &entry.authors, b) &&
                saved.books.iter().filter(|e| !e.marked_in(&saved.removed, &saved.books) && same_work(&e.title, &e.authors, b)).take(2).count() == 1).collect();
            if !found.is_empty() {
                for book in found {
                    used.insert(book.id.as_str());
                    matched_owned.push(OwnedBook {
                        book: (*book).clone(),
                        position: entry.position,
                        place: SeriesPlace { name: saved.name.clone(), number: entry.position, ..Default::default() },
                    });
                }
                continue;
            }
        }
        missing.push(MissingBook { key: key.clone(), entry: entry.clone(), hidden, read, removed });
        if hidden || removed {
            continue;
        }
        // The best fitting book outside the series for this listed book.
        let best = outside
            .iter()
            .filter(|b| !denied.contains(b.id.as_str()) && !offered.contains(b.id.as_str()) && !used.contains(b.id.as_str()) && !looks_like_omnibus(&b.title))
            .filter_map(|b| title_fit(&b.title, &entry.title, entry.position).filter(|f| author_fits(entry, b, *f)).map(|f| (f, *b)))
            .max_by_key(|(f, _)| *f);
        if let Some((fit, book)) = best {
            let Some(replace) = verdict(book, &mut unchecked) else { continue };
            let author = if surnames(&entry.authors).is_empty() || surnames(&book.authors).is_empty() { "" } else { " and author" };
            let yours: Vec<String> = labels_of(book).into_iter().filter(|l| series_id(l) != id).collect();
            let kind = if yours.is_empty() { MatchKind::NoSeries } else { MatchKind::OtherSeries };
            let reason = format!("{}{author}", fit.words());
            offered.insert(book.id.to_string());
            matches.push(SeriesMatch { book: book.clone(), position: entry.position, reason, kind, yours, for_key: Some(key.clone()), end: None, omnibus: false, replace });
        }
    }
    let mut owned_books = owned_in_order(inside, &places, &id);
    owned_books.extend(matched_owned);
    owned_books.sort_by(|a, b| a.position.unwrap_or(f64::MAX).total_cmp(&b.position.unwrap_or(f64::MAX)));
    // In series order, as the person reads them.
    matches.sort_by(|a, b| a.position.unwrap_or(f64::MAX).total_cmp(&b.position.unwrap_or(f64::MAX)));
    SeriesReview {
        name: saved.name.clone(),
        checked_at: saved.checked_at.clone(),
        listed: saved.books.iter().filter(|b| !b.marked_in(&saved.removed, &saved.books)).count(),
        owned: owned_books.len(),
        missing,
        matches,
        owned_books,
        unchecked,
    }
}

/// The library's books of a series in order, each with its number: its own,
/// or the one the list gives its title (`places`).
fn owned_in_order(inside: &[&BookPreview], places: &[(&str, Option<f64>)], series: &str) -> Vec<OwnedBook> {
    let mut owned: Vec<OwnedBook> = inside
        .iter()
        .map(|b| {
            let listed = places.iter().find(|(id, _)| *id == b.id.as_str()).and_then(|(_, p)| *p);
            let place = place_in(b, series).unwrap_or_default();
            OwnedBook { book: (*b).clone(), position: place.order().or(listed), place }
        })
        .collect();
    owned.sort_by(|a, b| a.position.unwrap_or(f64::MAX).total_cmp(&b.position.unwrap_or(f64::MAX)));
    owned
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;

    fn entry(title: &str, n: f64) -> SeriesEntry {
        SeriesEntry { title: title.into(), position: Some(n), authors: vec!["Terry Pratchett".into()], cover_url: None, source: "test".into(), published: None, links: Vec::new() }
    }

    fn add(library: &mut Library, dir: &std::path::Path, title: &str, series: Option<(&str, u32)>) -> String {
        let extra = series
            .map(|(s, n)| format!(r#"<meta name="calibre:series" content="{s}"/><meta name="calibre:series_index" content="{n}"/>"#))
            .unwrap_or_default();
        let path = dir.join(format!("{title}.epub"));
        write_test_epub_with(&path, title, "Terry Pratchett", false, &extra);
        library.import_files(&[path]);
        library.library_page(&Default::default()).unwrap().books.into_iter().find(|b| b.title == title).unwrap().id.to_string()
    }

    #[test]
    fn a_hidden_volume_is_owned_but_not_shown() {
        // embre's spec (28 December): owning a book doesn't depend on it
        // showing. A hidden volume was listed as missing, a book to get.
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "The Colour of Magic", Some(("Discworld", 1)));
        let hidden = add(&mut library, dir.path(), "The Light Fantastic", Some(("Discworld", 2)));
        let list = vec![entry("The Colour of Magic", 1.0), entry("The Light Fantastic", 2.0), entry("Mort", 4.0)];
        library.save_series_found("Discworld", list).unwrap();
        library.set_hidden(std::slice::from_ref(&hidden), true).unwrap();
        let review = library.series_review("Discworld").unwrap();
        let missing: Vec<&str> = review.missing.iter().map(|m| m.entry.title.as_str()).collect();
        assert_eq!(missing, ["Mort"], "the hidden book isn't missing");
        // Hidden comes first: not listed, matched or counted.
        assert!(review.owned_books.iter().all(|o| o.book.id.as_str() != hidden));
        assert_eq!(review.owned, 1);
        let light = library.series_news_review(&["discworld".into()]);
        assert_eq!(light[0].as_ref().unwrap().missing.len(), 1);
        assert!(library.series_suggestions().unwrap().iter().all(|s| s.matches.iter().all(|m| m.book.id.as_str() != hidden)));
    }

    #[test]
    fn missing_books_and_likely_matches() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "The Colour of Magic", Some(("Discworld", 1)));
        let loose = add(&mut library, dir.path(), "Equal Rites", None);
        let typo = add(&mut library, dir.path(), "The Light Fantastik", None);
        add(&mut library, dir.path(), "Good Omens", None);
        let list = vec![entry("The Colour of Magic", 1.0), entry("The Light Fantastic", 2.0), entry("Equal Rites", 3.0), entry("Mort", 4.0)];

        let review = library.save_series_found("Discworld", list).unwrap();
        assert_eq!((review.listed, review.owned), (4, 2));
        assert!(library.book(&loose).unwrap().unwrap().series.is_none());
        let cache = vec![
            ImportListing { series: "Discworld".into(), title: "Equal Rites (Audiobook)".into(), authors: vec!["Pratchett, Terry".into()], position: Some(3.0), key: "3".into() },
            ImportListing { series: "Discworld".into(), title: "Equal Rites".into(), authors: vec!["A Different Pratchett".into()], position: Some(4.0), key: "4".into() },
        ];
        assert_eq!(library.match_imported_series_listings(&loose, &cache).unwrap(), [0]);
        // Missing from your library reads the library once for all its series, and
        // a book added without series details still counts when it's the same work
        // (embre, 10 December): just what the series page says.
        let light = library.series_news_review(&["discworld".into(), "Nowhere".into()]);
        assert_eq!(light[0].as_ref().unwrap(), &review);
        assert_eq!(light[1].as_ref().unwrap().checked_at, None);
        // Every series' books to approve, in one go.
        let suggestions = library.series_suggestions().unwrap();
        assert_eq!(suggestions.len(), 1);
        assert_eq!(suggestions[0].series, "Discworld");
        assert_eq!(suggestions[0].matches, review.matches);
        let missing: Vec<&str> = review.missing.iter().map(|m| m.entry.title.as_str()).collect();
        assert_eq!(missing, ["The Light Fantastic", "Mort"]);
        let offered: Vec<(&str, Option<f64>)> = review.matches.iter().map(|m| (m.book.title.as_str(), m.position)).collect();
        assert_eq!(offered, [("The Light Fantastik", Some(2.0))]);
        // A near match still needs approval.
        assert_eq!(review.matches[0].for_key.as_deref(), Some(review.missing[0].key.as_str()));

        // Approving one puts it in the series; denying the other keeps it out of the list.
        library.approve_series_matches("Discworld", &[Approval { book_id: loose.clone(), position: Some(3.0), end: None, replace: None }]).unwrap();
        let review = library.deny_series_matches("discworld", std::slice::from_ref(&typo)).unwrap();
        assert!(review.matches.is_empty());
        assert_eq!(review.owned, 2);
        assert_eq!(review.missing.iter().map(|m| m.entry.title.as_str()).collect::<Vec<_>>(), ["The Light Fantastic", "Mort"]);
        let book = library.library_page(&Default::default()).unwrap().books.into_iter().find(|b| b.id.as_str() == loose).unwrap();
        assert_eq!((book.series.as_deref(), book.series_index), (Some("Discworld"), Some(3.0)));

        // Hiding sticks when the list is looked up again.
        let review = library.hide_series_book("Discworld", "4", true).unwrap();
        assert!(review.missing.iter().any(|m| m.key == "4" && m.hidden));
        let review = library.save_series_found("Discworld", vec![entry("Mort", 4.0)]).unwrap();
        assert!(review.missing[0].hidden);

        // A wrong match online comes off the list and its count, and stays off.
        let review = library.save_series_found("Discworld", vec![entry("The Light Fantastic", 2.0), entry("Mort", 4.0)]).unwrap();
        let listed = review.listed;
        let review = library.remove_listed_series_book("Discworld", "2", true).unwrap();
        assert_eq!(review.listed, listed - 1);
        assert!(review.missing.iter().any(|m| m.key == "2" && m.removed));
        let review = library.save_series_found("Discworld", vec![entry("The Light Fantastic", 2.0), entry("Mort", 4.0)]).unwrap();
        assert!(review.missing.iter().any(|m| m.key == "2" && m.removed));
        assert_eq!(review.listed, listed - 1);
        let review = library.remove_listed_series_book("Discworld", "2", false).unwrap();
        assert_eq!(review.listed, listed);
    }

    #[test]
    fn a_listing_for_book_zero_matches_the_explicit_omnibus_range_without_rewriting_it() {
        let (dir, mut library) = open_temp_library();
        let local = "Barbarian Chef Boxset Omnibus (Volumes 1-3): A Slice of Life Cooking Adventure";
        let book = add(&mut library, dir.path(), local, Some(("Barbarian Chef", 1)));
        let range = SeriesPlace { name: "Barbarian Chef".into(), number: Some(1.0), end: Some(3.0), ..Default::default() };
        library.edit_details(std::slice::from_ref(&book), &[DetailChange {
            field: "series_list".into(), value: Some(serde_json::to_string(std::slice::from_ref(&range)).unwrap()),
        }]).unwrap();
        let found = ImportListing {
            series: "Barbarian Chef".into(), key: "0".into(), title: "Barbarian Chef Boxset Omnibus: Books 1-3".into(),
            authors: vec!["Pratchett, Terry".into()], position: Some(0.0),
        };
        assert_eq!(library.match_imported_series_listings(&book, &[found]).unwrap(), [0]);
        assert!(library.match_imported_series_listings(&book, &[ImportListing {
            series: "Barbarian Chef".into(), key: "0".into(), title: "Barbarian Chef Boxset Omnibus: Books 1-4".into(),
            authors: vec!["Terry Pratchett".into()], position: Some(0.0),
        }]).unwrap().is_empty());
        assert_eq!(places_in(&library.book(&book).unwrap().unwrap(), "Barbarian Chef"), [range]);
    }

    #[test]
    fn missing_books_can_be_marked_read_or_added_by_hand_and_owned_books_show_their_number() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Mort", Some(("Discworld", 4)));
        let loose = add(&mut library, dir.path(), "Sourcery", None);
        library.approve_series_matches("Discworld", &[Approval { book_id: loose.clone(), position: None, end: None, replace: None }]).unwrap();
        let review = library.save_series_found("Discworld", vec![entry("The Colour of Magic", 1.0), entry("Mort", 4.0), entry("Sourcery", 5.0)]).unwrap();
        // Sourcery has no number of its own; the list's title gives it one.
        let owned: Vec<(&str, Option<f64>)> = review.owned_books.iter().map(|o| (o.book.title.as_str(), o.position)).collect();
        assert_eq!(owned, [("Mort", Some(4.0)), ("Sourcery", Some(5.0))]);

        let review = library.mark_series_book_read("Discworld", "1", true).unwrap();
        assert!(review.missing[0].read);
        let review = library.add_series_book("Discworld", "Troll Bridge", Some(2.5), vec![]).unwrap();
        assert_eq!(review.missing.iter().map(|m| (m.entry.title.as_str(), m.entry.source.as_str())).collect::<Vec<_>>(), [("The Colour of Magic", "test"), ("Troll Bridge", BY_HAND)]);
        assert!(library.add_series_book("Discworld", " ", None, vec![]).is_err());
        // Looking it up again keeps what was added by hand and marked read.
        let review = library.save_series_found("Discworld", vec![entry("The Colour of Magic", 1.0)]).unwrap();
        assert_eq!(review.missing.len(), 2);
        assert!(review.missing[0].read);
        let review = library.remove_series_book("Discworld", "2.5").unwrap();
        assert_eq!(review.missing.len(), 1);

        // The Collections page's series card fills its strip with what's missing.
        let mut with_cover = entry("Eric", 9.0);
        with_cover.cover_url = Some("https://x/eric.jpg".into());
        library.save_series_found("Discworld", vec![entry("The Colour of Magic", 1.0), entry("Mort", 4.0), with_cover]).unwrap();
        library.hide_series_book("Discworld", "1", true).unwrap();
        let card = library.collections_overview().unwrap().series.into_iter().find(|s| s.name == "Discworld").unwrap();
        assert_eq!(card.covers.len(), 2);
        assert_eq!(card.missing.iter().map(|m| (m.title.as_str(), m.cover_url.as_deref())).collect::<Vec<_>>(), [("Eric", Some("https://x/eric.jpg"))]);
    }

    #[test]
    fn sources_merge_by_number_and_title() {
        let hardcover = vec![entry("Mort", 4.0), entry("Sourcery", 5.0)];
        let mut audible = vec![entry("Mort (Discworld 4)", 4.0), entry("Wyrd Sisters", 6.0), entry("Sourcery", 5.0)];
        audible[1].cover_url = Some("https://x/6.jpg".into());
        audible[0].links = SourceLink::new("Audible", "https://a/4".into());
        let mut hardcover = hardcover;
        hardcover[0].links = SourceLink::new("Hardcover", "https://h/4".into());
        audible.push(SeriesEntry { position: None, ..entry("Sourcery", 0.0) });
        let merged = merge(vec![hardcover, audible]);
        let titles: Vec<(&str, Option<f64>)> = merged.iter().map(|e| (e.title.as_str(), e.position)).collect();
        assert_eq!(titles, [("Mort", Some(4.0)), ("Sourcery", Some(5.0)), ("Wyrd Sisters", Some(6.0))]);
        assert_eq!(merged[2].cover_url.as_deref(), Some("https://x/6.jpg"));
        // Every source's page is kept, the first source's first.
        assert_eq!(merged[0].links.iter().map(|l| l.site.as_str()).collect::<Vec<_>>(), ["Hardcover", "Audible"]);
    }

    #[test]
    fn audible_answer_keeps_the_series_only_in_its_main_language() {
        let data = json!({ "products": [
            { "title": "Mort", "asin": "B0M", "language": "english", "authors": [{ "name": "Terry Pratchett" }],
              "series": [{ "title": "Discworld", "sequence": "4" }], "product_images": { "500": "http://m/4.jpg" } },
            { "title": "Sourcery", "language": "english", "series": [{ "title": "Discworld", "sequence": "5" }] },
            { "title": "Gevatter Tod", "language": "german", "series": [{ "title": "Discworld", "sequence": "4" }] },
            { "title": "Discworld 1-3", "language": "english", "series": [{ "title": "Discworld", "sequence": "1-3" }] },
            { "title": "Good Omens", "language": "english" }
        ]});
        let found = audible_series_from(&data, "discworld");
        assert_eq!(found.iter().map(|e| e.title.as_str()).collect::<Vec<_>>(), ["Mort", "Sourcery"]);
        assert_eq!(found[0].position, Some(4.0));
        assert_eq!(found[0].cover_url.as_deref(), Some("https://m/4.jpg"));
        assert_eq!(found[0].links, SourceLink::new("Audible", "https://www.audible.com/pd/B0M".into()));
    }

    #[test]
    fn hardcover_answer_takes_the_biggest_series_and_skips_omnibuses() {
        let data = json!({ "series": [
            { "name": "Discworld", "book_series": [{ "position": 1, "book": { "title": "Small" } }] },
            { "name": "Discworld", "book_series": [
                { "position": 1, "book": { "title": "The Colour of Magic", "contributions": [{ "author": { "name": "Terry Pratchett" } }] } },
                { "position": 2.5, "book": { "title": "Troll Bridge", "slug": "troll-bridge" } },
                { "position": 1, "compilation": true, "book": { "title": "The Colour of Magic / The Light Fantastic" } }
            ]}
        ]});
        let found = hardcover_series_from(&data);
        assert_eq!(found.iter().map(|e| (e.title.as_str(), e.position)).collect::<Vec<_>>(), [("The Colour of Magic", Some(1.0)), ("Troll Bridge", Some(2.5))]);
        assert_eq!(found[0].authors, ["Terry Pratchett"]);
        assert_eq!(found[1].links, SourceLink::new("Hardcover", "https://hardcover.app/books/troll-bridge".into()));
        assert_eq!(number_text(2.5), "2.5");
        assert_eq!(number_text(3.0), "3");
    }

    fn set(library: &Library, id: &str, changes: &[(&str, Option<&str>)]) {
        let changes: Vec<DetailChange> = changes.iter().map(|(f, v)| DetailChange { field: (*f).into(), value: v.map(str::to_string) }).collect();
        library.edit_details(&[id.to_string()], &changes).unwrap();
    }

    #[test]
    fn the_reading_connection_reads_everything_and_writes_nothing() {
        use crate::model::ReadStatus;
        let (dir, mut library) = open_temp_library();
        let one = add(&mut library, dir.path(), "Dawn", Some(("Sovereign", 1)));
        let reader = library.open_reader().unwrap();
        // What pages ask for works there, and sees what the main connection wrote.
        assert_eq!(reader.home().unwrap().recently_added.len(), 1);
        assert_eq!(reader.library_page(&Default::default()).unwrap().total, 1);
        reader.collections_overview().unwrap();
        reader.book_details(&one).unwrap();
        reader.all_tags().unwrap();
        reader.notes_page(&Default::default()).unwrap();
        reader.series_review("Sovereign").unwrap();
        library.set_status(&one, ReadStatus::Read).unwrap();
        assert_eq!(reader.book(&one).unwrap().unwrap().status, ReadStatus::Read);
        // A write there fails, so the caller does it on the main connection; nothing changed.
        let tried = reader.set_status(&one, ReadStatus::Unread).unwrap_err();
        assert!(crate::library::is_read_only(&tried), "{tried}");
        assert_eq!(library.book(&one).unwrap().unwrap().status, ReadStatus::Read);
    }

    #[test]
    fn finishing_or_dropping_an_omnibus_marks_the_books_it_holds() {
        use crate::model::ReadStatus;
        let (dir, mut library) = open_temp_library();
        let one = add(&mut library, dir.path(), "Dawn", Some(("Sovereign", 1)));
        let two = add(&mut library, dir.path(), "Dusk", Some(("Sovereign", 2)));
        let five = add(&mut library, dir.path(), "Night", Some(("Sovereign", 5)));
        let omnibus = add(&mut library, dir.path(), "Books One to Three", Some(("Sovereign", 1)));
        set(&library, &omnibus, &[("series_list", Some(r#"[{"name":"Sovereign","number":1,"end":3}]"#))]);
        let status = |id: &str| library.book(id).unwrap().unwrap().status;

        library.set_status(&one, ReadStatus::Read).unwrap();
        library.set_status(&omnibus, ReadStatus::Dropped).unwrap();
        // Dropping leaves a book already finished as it is.
        assert_eq!(status(&one), ReadStatus::Read);
        assert_eq!(status(&two), ReadStatus::Dropped);
        assert_eq!(status(&five), ReadStatus::Unread);

        library.set_status(&omnibus, ReadStatus::Read).unwrap();
        assert_eq!(status(&two), ReadStatus::Read);
        assert_eq!(status(&five), ReadStatus::Unread);
    }

    #[test]
    fn books_in_several_series_ranges_and_side_stories() {
        let (dir, mut library) = open_temp_library();
        let one = add(&mut library, dir.path(), "Dawn", Some(("Sovereign", 1)));
        let omnibus = add(&mut library, dir.path(), "The First Three", Some(("Sovereign", 2)));
        let turncoat = add(&mut library, dir.path(), "Turncoat", Some(("Turncoat's Truth", 1)));
        // An omnibus of books 2 to 4.
        set(&library, &omnibus, &[("series_list", Some(r#"[{"name":"Sovereign","number":2,"end":4}]"#))]);
        // Its own series, and a side story of Sovereign read after book 1.
        set(&library, &turncoat, &[("series_list", Some(r#"[{"name":"Turncoat's Truth","number":1},{"name":"Sovereign","after":1}]"#))]);

        let book = library.book(&turncoat).unwrap().unwrap();
        assert_eq!(book.series.as_deref(), Some("Turncoat's Truth"));
        assert_eq!(book.series_places.len(), 2);
        assert_eq!(place_in(&book, "sovereign").unwrap().after, Some(1.0));

        // Sovereign holds all three, the side story after book 1.
        let detail = library.collection_detail(&crate::model::CollectionRef::Series { name: "Sovereign".into() }).unwrap();
        let titles: Vec<&str> = detail.books.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(titles, ["Dawn", "Turncoat", "The First Three"]);
        let overview = library.collections_overview().unwrap();
        let sovereign = overview.series.iter().find(|s| s.name == "Sovereign").unwrap();
        assert_eq!(sovereign.count, 3);
        assert!(overview.series.iter().any(|s| s.name == "Turncoat's Truth" && s.count == 1));

        // The Archive's series filter finds it too, in that series' order.
        let page = library
            .library_page(&crate::model::LibraryQuery { series: vec!["Sovereign".into()], sort: crate::model::SortOrder::Series, ..Default::default() })
            .unwrap();
        assert_eq!(page.books.iter().map(|b| b.title.as_str()).collect::<Vec<_>>(), ["Dawn", "Turncoat", "The First Three"]);

        // Books 3 and 4 aren't missing: the omnibus holds them. The side story isn't a gap.
        library
            .save_series_found("Sovereign", vec![entry("Dawn", 1.0), entry("Second", 2.0), entry("Third", 3.0), entry("Fourth", 4.0), entry("Fifth", 5.0)])
            .unwrap();
        let review = library.series_review("Sovereign").unwrap();
        assert_eq!(review.missing.iter().map(|m| m.entry.title.as_str()).collect::<Vec<_>>(), ["Fifth"]);
        assert_eq!(review.owned, 3);
        let side = review.owned_books.iter().find(|o| o.book.id == turncoat).unwrap();
        assert_eq!(side.place.after, Some(1.0));
        let overview = library.collections_overview().unwrap();
        let sovereign = overview.series.iter().find(|s| s.name == "Sovereign").unwrap();
        assert!(sovereign.missing.iter().all(|m| m.title == "Fifth"));

        // Suggestions name every series, its other ones too.
        let names = library.detail_suggestions("series").unwrap();
        assert_eq!(names, ["Sovereign", "Turncoat's Truth"]);
        let _ = one;
    }

    #[test]
    fn one_book_several_times_in_a_series() {
        let (dir, mut library) = open_temp_library();
        let omnibus = add(&mut library, dir.path(), "Wild Wastes Omnibus", Some(("Wild Wastes", 1)));
        for (n, title) in [(11, "Eleven"), (13, "Thirteen")] {
            add(&mut library, dir.path(), title, Some(("Sovereign", n)));
        }
        set(
            &library,
            &omnibus,
            &[(
                "series_list",
                Some(r#"[{"name":"Wild Wastes","number":1,"end":3},{"name":"Sovereign","number":10},{"name":"Sovereign","number":12},{"name":"Sovereign","number":14}]"#),
            )],
        );
        let book = library.book(&omnibus).unwrap().unwrap();
        assert_eq!(book.series_places.len(), 4);
        assert_eq!(places_in(&book, "sovereign").iter().map(|p| p.number.unwrap()).collect::<Vec<_>>(), [10.0, 12.0, 14.0]);

        // Listed once, at its first place, and counted once.
        let detail = library.collection_detail(&crate::model::CollectionRef::Series { name: "Sovereign".into() }).unwrap();
        assert_eq!(detail.books.iter().map(|b| b.title.as_str()).collect::<Vec<_>>(), ["Wild Wastes Omnibus", "Eleven", "Thirteen"]);
        let overview = library.collections_overview().unwrap();
        assert_eq!(overview.series.iter().find(|s| s.name == "Sovereign").unwrap().count, 3);

        // It stands for 10, 12 and 14 in the series' list.
        let found = (10..=14).map(|n| entry(&format!("Book {n}"), n as f64)).collect();
        library.save_series_found("Sovereign", found).unwrap();
        let review = library.series_review("Sovereign").unwrap();
        assert!(review.missing.is_empty(), "{:?}", review.missing.iter().map(|m| &m.entry.title).collect::<Vec<_>>());
        assert_eq!(review.owned_books.iter().filter(|o| o.book.id == omnibus).count(), 1);
    }

    #[test]
    fn a_box_set_named_with_its_range_holds_those_books() {
        assert_eq!(ranged_name("Barbarian Chef 1-3"), Some(("Barbarian Chef".into(), 1.0, 3.0)));
        assert_eq!(ranged_name("Barbarian Chef, Books 1–3"), Some(("Barbarian Chef".into(), 1.0, 3.0)));
        assert_eq!(ranged_name("Barbarian Chef #4-6"), Some(("Barbarian Chef".into(), 4.0, 6.0)));
        assert_eq!(ranged_name("1-3"), None);
        assert_eq!(ranged_name("Books 1-3"), None);
        assert_eq!(ranged_name("Catch-22"), None);
        assert_eq!(ranged_name("Barbarian Chef 3-1"), None);

        let (dir, mut library) = open_temp_library();
        let path = dir.path().join("box.epub");
        write_test_epub_with(&path, "Barbarian Chef Boxset", "Austin Beck", false, r#"<meta name="calibre:series" content="Barbarian Chef 1-3"/>"#);
        library.import_files(&[path]);
        let book = library.library_page(&Default::default()).unwrap().books.into_iter().find(|b| b.title == "Barbarian Chef Boxset").unwrap();
        assert_eq!(book.series.as_deref(), Some("Barbarian Chef"));
        assert_eq!(book.series_index, Some(1.0));
        let places = places_in(&book, "Barbarian Chef");
        assert_eq!(places.len(), 1);
        assert_eq!((places[0].number, places[0].end), (Some(1.0), Some(3.0)));
    }

    #[test]
    fn an_omnibus_keeps_its_own_number() {
        let kept = clean_series_list(r#"[{"name":"Barbarian Chef","number":4,"end":6,"omnibus":2}]"#).unwrap();
        let places = places_of(Some("Barbarian Chef"), Some(4.0), Some(&kept));
        assert_eq!(places[0], SeriesPlace { name: "Barbarian Chef".into(), number: Some(4.0), end: Some(6.0), after: None, omnibus: Some(2.0) });
        // An omnibus number alone is still kept.
        let alone = clean_series_list(r#"[{"name":"Barbarian Chef","number":4,"omnibus":2}]"#).unwrap();
        assert_eq!(places_of(Some("Barbarian Chef"), Some(4.0), Some(&alone))[0].omnibus, Some(2.0));
    }

    #[test]
    fn series_lists_are_cleaned() {
        let kept = clean_series_list(r#"[{"name":" A  B ","number":"2","end":1},{"name":"a b","number":2},{"name":"C","number":1,"after":4},{"name":"D","after":2},{"name":""}]"#).unwrap();
        let places: Vec<SeriesPlace> = serde_json::from_str(&kept).unwrap();
        assert_eq!(places.len(), 3);
        assert_eq!(places[0], SeriesPlace { name: "A B".into(), number: Some(2.0), ..Default::default() });
        assert_eq!(places[1].after, None, "a numbered book is no side story");
        assert_eq!(places[2].after, Some(2.0));
        assert!(clean_series_list("not a list").is_err());
        // Nothing beyond the series and number needs no list.
        assert!(places_of(Some("A"), Some(1.0), Some(r#"[{"name":"A","number":1}]"#)).is_empty());
        let range = SeriesPlace { name: "A".into(), number: Some(1.0), end: Some(3.0), ..Default::default() };
        assert_eq!(range.numbers(), [1.0, 2.0, 3.0]);
        assert!(range.holds(2.0) && !range.holds(4.0));
    }


    fn by(title: &str, n: Option<f64>, author: &str) -> SeriesEntry {
        SeriesEntry { title: title.into(), position: n, authors: vec![author.into()], source: "test".into(), ..Default::default() }
    }

    fn titled(library: &Library, title: &str) -> BookPreview {
        library.library_page(&Default::default()).unwrap().books.into_iter().find(|b| b.title == title).unwrap()
    }

    /// Adds a book by an author, its details changed as given.
    fn book(library: &mut Library, dir: &std::path::Path, title: &str, author: &str, changes: &[(&str, Option<&str>)]) -> String {
        let path = dir.join(format!("{}.epub", title.replace([':', '/'], "_")));
        write_test_epub_with(&path, title, author, false, "");
        library.import_files(&[path]);
        let id = titled(library, title).id.to_string();
        if !changes.is_empty() {
            set(library, &id, changes);
        }
        id
    }

    #[test]
    fn whole_titles_give_each_book_its_own_number() {
        // embre, 10 December: book 4 and book 6 were offered as books 1 and 2.
        let (dir, mut library) = open_temp_library();
        let four = book(&mut library, dir.path(), "Born to Rule: Rise of a Second Son 4: A Kingdom Building Adventure", "Shane Hammond", &[("series", Some("Rise of a Second Son"))]);
        let six = book(&mut library, dir.path(), "Born to Rule: Rise of a Second Son 6", "Shane Hammond", &[("series", Some("Rise of a Second Son"))]);
        let list = vec![
            by("Born to Rule", Some(1.0), "Shane Hammond"),
            by("Born to Rule: Rise of a Second Son 4", Some(4.0), "Shane Hammond"),
            by("Born to Rule: Rise of a Second Son 6", Some(6.0), "Shane Hammond"),
        ];
        let review = library.save_series_found("Rise of a Second Son", list).unwrap();
        let offered: Vec<(&str, Option<f64>)> = review.matches.iter().map(|m| (m.book.id.as_str(), m.position)).collect();
        assert_eq!(offered, [(four.as_str(), Some(4.0)), (six.as_str(), Some(6.0))]);
        assert_eq!(review.missing.iter().map(|m| m.entry.title.as_str()).collect::<Vec<_>>(), ["Born to Rule"]);

        // A title's own number is never given another one.
        let exile = book(&mut library, dir.path(), "Exile: De'Vas Chronicles Book 1", "Chase Kilgore", &[]);
        let review = library.save_series_found("Ghost Academy", vec![by("Exile", Some(4.0), "Chase Kilgore")]).unwrap();
        assert!(!review.matches.iter().any(|m| m.book.id.as_str() == exile));
        // A list entry with no author fits only a whole title with its number.
        book(&mut library, dir.path(), "The Shadow Rising", "Robert Jordan", &[]);
        let review = library.save_series_found("World of Warcraft", vec![SeriesEntry { title: "Shadows Rising".into(), position: Some(3.0), ..Default::default() }]).unwrap();
        assert!(review.matches.is_empty());
    }

    #[test]
    fn a_book_right_where_it_is_is_not_offered_elsewhere() {
        // embre, 10 December: approving moved a book between two series' lists forever.
        let (dir, mut library) = open_temp_library();
        let right = book(&mut library, dir.path(), "Along Came a Spider", "James Patterson", &[("series", Some("Alex Cross"))]);
        let wrong = book(&mut library, dir.path(), "Kiss the Girls", "James Patterson", &[("series", Some("Wrong Series"))]);
        let unknown = book(&mut library, dir.path(), "Jack and Jill", "James Patterson", &[("series", Some("Never Looked Up"))]);
        library.save_series_found("Alex Cross", vec![by("Along Came a Spider", Some(1.0), "James Patterson")]).unwrap();
        library.save_series_found("Wrong Series", vec![by("Something Else", Some(1.0), "James Patterson")]).unwrap();
        let list = vec![
            by("Along Came a Spider", Some(1.0), "James Patterson"),
            by("Kiss the Girls", Some(2.0), "James Patterson"),
            by("Jack and Jill", Some(3.0), "James Patterson"),
        ];
        let review = library.save_series_found("Alex Cross Adventures", list).unwrap();
        assert!(!review.matches.iter().any(|m| m.book.id.as_str() == right));
        assert!(!review.matches.iter().any(|m| m.book.id.as_str() == unknown));
        assert_eq!(review.unchecked, ["Never Looked Up"]);
        let offered = review.matches.iter().find(|m| m.book.id.as_str() == wrong).unwrap();
        assert_eq!(offered.replace, ["Wrong Series"]);

        // Approving replaces only the series chosen; the others stay.
        set(&library, &wrong, &[("series_list", Some(r#"[{"name":"Wrong Series"},{"name":"Keep Me","number":2}]"#))]);
        library.place_in_series("Alex Cross Adventures", &[Approval { book_id: wrong.clone(), position: Some(2.0), end: None, replace: Some("Wrong Series".into()) }]).unwrap();
        let after = library.book(&wrong).unwrap().unwrap();
        assert_eq!(after.series.as_deref(), Some("Alex Cross Adventures"));
        assert_eq!(after.series_index, Some(2.0));
        let names: Vec<&str> = after.series_places.iter().map(|p| p.name.as_str()).collect();
        assert_eq!(names, ["Alex Cross Adventures", "Keep Me"]);
    }

    #[test]
    fn omnibuses_are_offered_as_the_books_they_hold() {
        let (dir, mut library) = open_temp_library();
        let omnibus = book(&mut library, dir.path(), "Beyond Superpowered: Omnibus Books 1-3", "Danny Kade", &[]);
        let complete = book(&mut library, dir.path(), "Beyond Superpowered: The Complete Series", "Danny Kade", &[]);
        let list = vec![by("Beyond Superpowered", Some(1.0), "Danny Kade"), by("Beyond Superpowered 2", Some(2.0), "Danny Kade")];
        let review = library.save_series_found("Beyond Superpowered", list).unwrap();
        let m = review.matches.iter().find(|m| m.book.id.as_str() == omnibus).unwrap();
        assert_eq!((m.position, m.end, m.omnibus), (Some(1.0), Some(3.0), false));
        let c = review.matches.iter().find(|m| m.book.id.as_str() == complete).unwrap();
        assert_eq!((c.position, c.omnibus), (None, true));
        // Approved as an omnibus, it holds books 1 to 3, and nothing is missing.
        library.place_in_series("Beyond Superpowered", &[Approval { book_id: omnibus.clone(), position: Some(1.0), end: Some(3.0), replace: None }]).unwrap();
        let review = library.series_review("Beyond Superpowered").unwrap();
        assert!(review.missing.is_empty());
    }

    #[test]
    fn sources_agreeing_on_a_number_but_not_a_title_both_stay() {
        let merged = merge(vec![
            vec![by("Mort", Some(4.0), "Terry Pratchett"), by("Jade War", Some(5.0), "Fonda Lee")],
            vec![by("Discworld 4: Mort", Some(4.0), "Terry Pratchett"), by("Blade War", Some(5.0), "Someone")],
        ]);
        let titles: Vec<&str> = merged.iter().map(|e| e.title.as_str()).collect();
        assert_eq!(titles, ["Mort", "Jade War", "Blade War"]);
    }

    #[test]
    fn marks_kept_under_older_keys_still_count() {
        let (_dir, library) = open_temp_library();
        let entry = by("Untold: A Side Story", None, "Terry Pratchett");
        library.save_series_found("Discworld", vec![entry.clone()]).unwrap();
        // An older TBV hid it by its title before the subtitle.
        let mut saved = library.saved_series("Discworld").unwrap().unwrap();
        saved.hidden = vec!["t:untold".into()];
        library.save_series(&saved).unwrap();
        let review = library.series_review("Discworld").unwrap();
        assert!(review.missing[0].hidden);
        assert_eq!(review.missing[0].key, "t:untold a side story");
        // Showing it again takes the older key away too.
        let review = library.hide_series_book("Discworld", &review.missing[0].key, false).unwrap();
        assert!(!review.missing[0].hidden);
    }

    #[test]
    fn find_details_gets_the_saved_listing_for_a_book() {
        let (dir, mut library) = open_temp_library();
        let id = add(&mut library, dir.path(), "Villain for Hire 6: Shadows", Some(("Villain for Hire", 6)));
        library
            .save_series_found("Villain for Hire", vec![by("Villain for Hire 5", Some(5.0), "Anyone"), by("Shadow Games", Some(6.0), "Anyone")])
            .unwrap();
        let found = library.series_listings_of(&id).unwrap();
        assert_eq!(found.len(), 1);
        assert_eq!(found[0].series, "Villain for Hire");
        assert_eq!(found[0].entry.position, Some(6.0));
        assert!(library.series_listings_of("no such book").unwrap().is_empty());
    }

    #[test]
    fn two_books_at_one_number_are_dismissed_apart() {
        let (_dir, library) = open_temp_library();
        library.save_series_found("Green Bone", vec![by("Jade War", Some(2.0), "Fonda Lee"), by("Blade War", Some(2.0), "Someone Else")]).unwrap();
        let review = library.series_review("Green Bone").unwrap();
        assert_eq!(review.missing.len(), 2);
        assert_ne!(review.missing[0].key, review.missing[1].key);
        let blade = review.missing.iter().find(|m| m.entry.title == "Blade War").unwrap().key.clone();
        let review = library.remove_listed_series_book("Green Bone", &blade, true).unwrap();
        let shown: Vec<_> = review.missing.iter().filter(|m| !m.removed).map(|m| m.entry.title.as_str()).collect();
        assert_eq!(shown, ["Jade War"]);
    }
}

#[cfg(test)]
mod listed_twice {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;

    fn e(t: &str, n: Option<f64>) -> SeriesEntry {
        SeriesEntry { title: t.into(), position: n, authors: vec!["Brandon Sanderson".into()], cover_url: None, source: "test".into(), published: None, links: Vec::new() }
    }

    fn add(library: &mut Library, dir: &std::path::Path, title: &str, series: Option<u32>) -> String {
        let extra = series
            .map(|n| format!(r#"<meta name="calibre:series" content="Hoid's Travails"/><meta name="calibre:series_index" content="{n}"/>"#))
            .unwrap_or_default();
        let path = dir.join(format!("{title}.epub"));
        write_test_epub_with(&path, title, "Brandon Sanderson", false, &extra);
        library.import_files(&[path]);
        library.library_page(&Default::default()).unwrap().books.into_iter().find(|b| b.title == title).unwrap().id.to_string()
    }

    #[test]
    fn a_book_listed_with_and_without_its_number_and_subtitle_is_one_book() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Tress of the Emerald Sea", Some(1));
        let list = merge(vec![
            vec![e("Tress of the Emerald Sea", Some(1.0)), e("Yumi and the Nightmare Painter", Some(2.0))],
            vec![e("Tress of the Emerald Sea: A Cosmere Novel", None)],
        ]);
        assert_eq!(list.len(), 2);
        assert_eq!((list[0].title.as_str(), list[0].position), ("Tress of the Emerald Sea", Some(1.0)));
        let review = library.save_series_found("Hoid's Travails", list).unwrap();
        assert_eq!((review.listed, review.owned), (2, 1));
        assert_eq!(review.missing.iter().map(|m| m.entry.title.as_str()).collect::<Vec<_>>(), ["Yumi and the Nightmare Painter"]);
        // The other order, and another author's book of that name, stay apart.
        let other = SeriesEntry { authors: vec!["Someone Else".into()], ..e("Tress of the Emerald Sea: A Study", None) };
        assert_eq!(merge(vec![vec![e("Tress of the Emerald Sea: A Cosmere Novel", None)], vec![e("Tress of the Emerald Sea", Some(1.0))]]).len(), 1);
        assert_eq!(merge(vec![vec![e("Tress of the Emerald Sea", Some(1.0))], vec![other]]).len(), 2);
    }

    #[test]
    fn lists_saved_before_the_fold_are_folded_when_read() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Tress of the Emerald Sea", Some(1));
        let raw = vec![e("Tress of the Emerald Sea", Some(1.0)), e("Tress of the Emerald Sea: A Cosmere Novel", None)];
        library
            .conn
            .execute(
                "INSERT INTO series_lists (id, name, books, hidden, denied, checked_at, updated_at) VALUES (?1, ?2, ?3, '[]', '[]', '2026-12-01', '2026-12-01')",
                params![series_id("Hoid's Travails"), "Hoid's Travails", serde_json::to_string(&raw).unwrap()],
            )
            .unwrap();
        let review = library.series_review("Hoid's Travails").unwrap();
        assert_eq!((review.listed, review.owned), (1, 1));
        assert!(review.missing.is_empty());
    }

    #[test]
    fn already_in_my_archive_counts_a_listed_book_as_owned() {
        let (dir, mut library) = open_temp_library();
        let tress = add(&mut library, dir.path(), "Tress of the Emerald Sea", Some(1));
        let loose = add(&mut library, dir.path(), "Yumi (my copy)", None);
        let list = vec![e("Tress of the Emerald Sea", Some(1.0)), e("Yumi and the Nightmare Painter", Some(2.0)), e("Some Side Story", None)];
        let review = library.save_series_found("Hoid's Travails", list).unwrap();
        assert_eq!(review.missing.len(), 2);
        let key = |r: &SeriesReview, t: &str| r.missing.iter().find(|m| m.entry.title == t).unwrap().key.clone();
        // A book outside the series.
        let review = library.link_series_book("Hoid's Travails", &key(&review, "Yumi and the Nightmare Painter"), Some(&loose)).unwrap();
        assert_eq!(review.owned, 2);
        assert!(review.owned_books.iter().any(|o| o.book.id.as_str() == loose && o.position == Some(2.0)));
        // A book already holding another number of the series.
        let side = key(&review, "Some Side Story");
        let review = library.link_series_book("Hoid's Travails", &side, Some(&tress)).unwrap();
        assert!(review.missing.is_empty());
        assert_eq!(review.owned, 2);
        // Taken back, and a deleted book's link doesn't count.
        let review = library.link_series_book("Hoid's Travails", &side, None).unwrap();
        assert_eq!(review.missing.len(), 1);
    }
}

/// Heat while reading (embre, 23 December): the series check's lookups
/// mustn't become a sync of their own each time.
#[cfg(test)]
mod quiet_lookups {
    use super::*;
    use crate::library::tests::open_temp_library;
    use std::time::Duration;

    fn e(t: &str, n: f64) -> SeriesEntry {
        SeriesEntry { title: t.into(), position: Some(n), authors: vec!["Ann Leckie".into()], cover_url: None, source: "test".into(), published: None, links: Vec::new() }
    }

    fn waiting(library: &Library) -> i64 {
        library.conn.query_row("SELECT COUNT(*) FROM sync_clock WHERE kind = 'series' AND pushed = 0", [], |r| r.get(0)).unwrap()
    }

    fn all_sent(library: &Library) {
        library.conn.execute("UPDATE sync_clock SET pushed = 1", []).unwrap();
        library.conn.execute("DELETE FROM sync_can_wait", []).unwrap();
    }

    #[test]
    fn a_lookup_that_finds_the_same_books_sends_nothing() {
        let (_dir, library) = open_temp_library();
        library.save_series_found("Imperial Radch", vec![e("Ancillary Justice", 1.0), e("Ancillary Sword", 2.0)]).unwrap();
        assert_eq!(waiting(&library), 1);
        all_sent(&library);
        // Found again, the sources answering in another order: only the time it was looked at changes, here.
        let review = library.save_series_found("Imperial Radch", vec![e("Ancillary Sword", 2.0), e("Ancillary Justice", 1.0)]).unwrap();
        assert!(review.checked_at.is_some());
        assert_eq!(waiting(&library), 0);
        // A new book found is a change, and is sent.
        library.save_series_found("Imperial Radch", vec![e("Ancillary Justice", 1.0), e("Ancillary Sword", 2.0), e("Ancillary Mercy", 3.0)]).unwrap();
        assert_eq!(waiting(&library), 1);
    }

    #[test]
    fn found_online_waits_but_the_persons_own_change_goes_at_once() {
        let (_dir, library) = open_temp_library();
        all_sent(&library);
        library.save_series_found("Imperial Radch", vec![e("Ancillary Justice", 1.0), e("Ancillary Sword", 2.0)]).unwrap();
        // Found online: waits like a reading place, and needs no file work.
        assert!(!library.sync_due_to_send(Duration::from_secs(15 * 60)).unwrap());
        assert!(library.sync_due_to_send(Duration::ZERO).unwrap());
        assert!(!library.sync_waiting_needs_files().unwrap());
        // Hidden by the person: goes with the next automatic sync.
        let key = library.series_review("Imperial Radch").unwrap().missing[0].key.clone();
        library.hide_series_book("Imperial Radch", &key, true).unwrap();
        assert!(library.sync_due_to_send(Duration::from_secs(15 * 60)).unwrap());
    }

    #[test]
    fn the_series_news_list_waits_unless_the_person_changed_it() {
        let (_dir, library) = open_temp_library();
        all_sent(&library);
        let item = |v: &str| format!(r#"{{"tbv.series.news":{{"a|b":{{"at":{},"v":{v}}}}}}}"#, chrono::Utc::now().timestamp_millis());
        library.set_kept_list_waiting("series", &item("1"), true).unwrap();
        assert!(!library.sync_due_to_send(Duration::from_secs(15 * 60)).unwrap());
        assert!(library.sync_due_to_send(Duration::ZERO).unwrap());
        library.set_kept_list_waiting("series", &item("2"), false).unwrap();
        assert!(library.sync_due_to_send(Duration::from_secs(15 * 60)).unwrap());
    }
}
