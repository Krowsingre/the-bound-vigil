//! Sorting suggestions without AI (embre, 28 November): small fixes to books'
//! details found by rules ("Sentar, Bruce" → "Bruce Sentar", a "BOX -" label,
//! a tag line after the title, a series written into the title) and from
//! series lists online (a missing number). Nothing changes until the person
//! approves; a denied suggestion is never made again. Approving edits the
//! details the usual way (overrides only), so the book file is never touched.

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::details::DetailChange;
use crate::error::{Error, Result};
use crate::home::{book_from_row, BOOK_COLUMNS, BOOK_FROM};
use crate::library::Library;
use crate::model::BookPreview;
use crate::series::SeriesEntry;
use crate::time::now_utc;

/// One suggested change to one book.
#[derive(Debug, Clone, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Suggestion {
    pub id: String,
    pub book_id: String,
    /// The book's title as shown now.
    pub title: String,
    /// What kind of fix: "Name order", "Box label", "Tag line", "Series in title", "Series list".
    pub reason: String,
    /// What it is now and what it would be, in words.
    pub was: String,
    pub now: String,
    /// "open", "approved" or "denied".
    pub state: String,
}

/// A change before it's kept: the details to set, and how to say it.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
struct Found {
    reason: String,
    was: String,
    now: String,
    changes: Vec<(String, String)>,
}

fn id_of(book_id: &str, changes: &[(String, String)]) -> String {
    let mut hash = Sha256::new();
    hash.update(book_id.as_bytes());
    for (field, value) in changes {
        hash.update([0]);
        hash.update(field.as_bytes());
        hash.update([1]);
        hash.update(value.as_bytes());
    }
    hash.finalize()[..16].iter().map(|b| format!("{b:02x}")).collect()
}

const SUFFIXES: &[&str] = &["jr", "jr.", "sr", "sr.", "ii", "iii", "iv", "phd", "ph.d.", "md", "esq", "esq."];

/// "Sentar, Bruce" → "Bruce Sentar". Leaves "Smith, Jr." and names with more commas alone.
pub fn name_in_order(name: &str) -> Option<String> {
    let (last, first) = name.split_once(',')?;
    let (last, first) = (last.trim(), first.trim());
    if last.is_empty() || first.is_empty() || first.contains(',') || SUFFIXES.contains(&first.to_lowercase().as_str()) {
        return None;
    }
    Some(format!("{first} {last}"))
}

/// A box set label at the front: "BOX - Dungeon Diving" → "Dungeon Diving".
pub fn without_box_label(title: &str) -> Option<String> {
    // ASCII lowercasing keeps every byte where it was, so offsets carry over.
    let lower = title.to_ascii_lowercase();
    for label in ["box set", "boxset", "box"] {
        if let Some(rest) = lower.strip_prefix(label) {
            let rest_at = title.len() - rest.len();
            let trimmed = title[rest_at..].trim_start();
            let Some(after) = trimmed.strip_prefix(['-', '–', '—', ':']) else { continue };
            let kept = after.trim();
            return (!kept.is_empty()).then(|| kept.to_string());
        }
    }
    None
}

const TAG_ENDS: &[&str] = &[
    "novel", "novella", "adventure", "saga", "thriller", "romance", "story", "litrpg", "gamelit", "fantasy", "mystery", "series", "epic",
    "tale", "progression fantasy", "cultivation", "romcom", "comedy", "horror",
];

fn is_tag_line(part: &str) -> bool {
    let lower = part.trim().trim_end_matches(['.', '!']).to_lowercase();
    (lower.starts_with("a ") || lower.starts_with("an ")) && TAG_ENDS.iter().any(|end| lower.ends_with(end))
}

/// A tag line after the title: "Brew Master: A LitRPG Adventure" → "Brew Master".
pub fn without_tag_line(title: &str) -> Option<String> {
    let t = title.trim();
    if let Some(inner) = t.strip_suffix(')').and_then(|s| s.rfind('(').map(|at| (at, &s[at + 1..]))) {
        if is_tag_line(inner.1) {
            let kept = t[..inner.0].trim().trim_end_matches([':', '-', '–']).trim();
            return (!kept.is_empty()).then(|| kept.to_string());
        }
    }
    for sep in [": ", " - ", " – ", " — "] {
        if let Some(at) = t.rfind(sep) {
            if is_tag_line(&t[at + sep.len()..]) {
                let kept = t[..at].trim();
                return (!kept.is_empty()).then(|| kept.to_string());
            }
        }
    }
    None
}

/// A series written into the title: "Brew Master (Brewing Up Trouble Book 2)"
/// → title "Brew Master", series "Brewing Up Trouble", number 2.
pub fn series_in_title(title: &str) -> Option<(String, String, f64)> {
    let t = title.trim();
    let (open, close) = if t.ends_with(')') { ('(', ')') } else if t.ends_with(']') { ('[', ']') } else { return None };
    let body = t.strip_suffix(close)?;
    let at = body.rfind(open)?;
    let inner = body[at + 1..].trim();
    let kept = body[..at].trim().trim_end_matches([':', '-', '–', ',']).trim();
    let lower = inner.to_ascii_lowercase();
    let (name, number) = if let Some(i) = lower.rfind(" book ") {
        (&inner[..i], &inner[i + 6..])
    } else if let Some(i) = inner.rfind('#') {
        (&inner[..i], &inner[i + 1..])
    } else {
        let i = lower.rfind(" volume ")?;
        (&inner[..i], &inner[i + 8..])
    };
    let name = name.trim().trim_end_matches([',', ':', '-']).trim();
    let number: f64 = number.trim().parse().ok()?;
    if name.is_empty() || kept.is_empty() || !(0.0..10_000.0).contains(&number) {
        return None;
    }
    Some((kept.to_string(), name.to_string(), number))
}

fn number_text(n: f64) -> String {
    if n.fract() == 0.0 { format!("{}", n as i64) } else { format!("{n}") }
}

/// What the rules find for one book.
fn rules_for(book: &BookPreview) -> Vec<Found> {
    let mut found = Vec::new();
    let fixed: Vec<String> = book.authors.iter().map(|a| name_in_order(a).unwrap_or_else(|| a.clone())).collect();
    if fixed != book.authors {
        found.push(Found {
            reason: "Name order".into(),
            was: book.authors.join(", "),
            now: fixed.join(", "),
            changes: vec![("authors".into(), serde_json::to_string(&fixed).unwrap_or_default())],
        });
    }
    // Title fixes build on each other, so they're one suggestion: approving or
    // denying one alone would undo or keep half of another.
    let mut title = book.title.clone();
    let mut reasons: Vec<&str> = Vec::new();
    let mut changes: Vec<(String, String)> = Vec::new();
    let mut shown_series = String::new();
    if let Some(clean) = without_box_label(&title) {
        reasons.push("Box label");
        title = clean;
    }
    if book.series.as_deref().is_none_or(|s| s.trim().is_empty()) {
        if let Some((clean, series, number)) = series_in_title(&title) {
            reasons.push("Series in title");
            shown_series = format!(" · {series} {}", number_text(number));
            changes.push(("series".into(), series));
            changes.push(("series_index".into(), number_text(number)));
            title = clean;
        }
    }
    if let Some(clean) = without_tag_line(&title) {
        reasons.push("Tag line");
        title = clean;
    }
    if !reasons.is_empty() {
        changes.insert(0, ("title".into(), title.clone()));
        found.push(Found { reason: reasons.join(" · "), was: book.title.clone(), now: format!("{title}{shown_series}"), changes });
    }
    found
}

impl Library {
    fn keep_found(&self, book_id: &str, found: Found) -> Result<bool> {
        let id = id_of(book_id, &found.changes);
        let now = now_utc();
        let added = self.conn.execute(
            "INSERT OR IGNORE INTO suggestions (id, book_id, reason, was, now, changes, state, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'open', ?7, ?7)",
            params![id, book_id, found.reason, found.was, found.now, serde_json::to_string(&found.changes)?, now],
        )?;
        Ok(added > 0)
    }

    /// Looks through the books with the rules and keeps what's new. Answers how many were added.
    pub fn find_suggestions(&self) -> Result<usize> {
        let sql = format!("{BOOK_COLUMNS} {BOOK_FROM}");
        let mut statement = self.conn.prepare(&sql)?;
        let books = statement.query_map([], book_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        drop(statement);
        let tx = self.conn.unchecked_transaction()?;
        let mut added = 0;
        for book in &books {
            for found in rules_for(book) {
                if self.keep_found(&book.id, found)? {
                    added += 1;
                }
            }
        }
        tx.commit()?;
        Ok(added)
    }

    /// Series whose books lack numbers, for looking up their lists online, the longest-waiting first.
    pub fn series_missing_numbers(&self, most: usize) -> Result<Vec<(String, String)>> {
        let sql = format!("{BOOK_COLUMNS} {BOOK_FROM}");
        let mut statement = self.conn.prepare(&sql)?;
        let books = statement.query_map([], book_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let checked: std::collections::HashMap<String, String> =
            self.setting("suggest.series_checked")?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        let mut wanted: Vec<(String, String, String)> = Vec::new();
        for b in books {
            let Some(series) = b.series.as_deref().map(str::trim).filter(|s| !s.is_empty()) else { continue };
            if b.series_index.is_some() || wanted.iter().any(|(s, _, _)| s.eq_ignore_ascii_case(series)) {
                continue;
            }
            let at = checked.get(&series.to_lowercase()).cloned().unwrap_or_default();
            wanted.push((series.to_string(), b.authors.first().cloned().unwrap_or_default(), at));
        }
        let month_ago = (chrono::Utc::now() - chrono::Duration::days(30)).to_rfc3339();
        wanted.retain(|(_, _, at)| at.is_empty() || *at < month_ago);
        wanted.sort_by(|a, b| a.2.cmp(&b.2));
        Ok(wanted.into_iter().take(most).map(|(s, a, _)| (s, a)).collect())
    }

    /// Numbers for a series' unnumbered books, from its list online. Answers how many were added.
    pub fn suggest_from_series_list(&self, series: &str, entries: &[SeriesEntry]) -> Result<usize> {
        let mut checked: std::collections::HashMap<String, String> =
            self.setting("suggest.series_checked")?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        checked.insert(series.to_lowercase(), chrono::Utc::now().to_rfc3339());
        self.set_setting("suggest.series_checked", &serde_json::to_string(&checked)?)?;
        let sql = format!("{BOOK_COLUMNS} {BOOK_FROM} AND lower(trim(COALESCE(o_series.value, b.series))) = lower(trim(?1))");
        let mut statement = self.conn.prepare(&sql)?;
        let books = statement.query_map(params![series], book_from_row)?.collect::<rusqlite::Result<Vec<_>>>()?;
        let mut added = 0;
        for book in books.iter().filter(|b| b.series_index.is_none()) {
            // The whole title, subtitle included (embre, 10 December).
            let key = crate::manage::whole_title_key(&book.title);
            let Some(number) = entries.iter().find(|e| crate::manage::whole_title_key(&e.title) == key).and_then(|e| e.position) else { continue };
            let found = Found {
                reason: "Series list".into(),
                was: format!("{series}, no number"),
                now: format!("{series} {}", number_text(number)),
                changes: vec![("series_index".into(), number_text(number))],
            };
            if self.keep_found(&book.id, found)? {
                added += 1;
            }
        }
        Ok(added)
    }

    /// Suggestions waiting for an answer, by book title.
    pub fn suggestions(&self) -> Result<Vec<Suggestion>> {
        let sql = format!(
            "{BOOK_COLUMNS}, s.id AS s_id, s.reason AS s_reason, s.was AS s_was, s.now AS s_now, s.state AS s_state
             {BOOK_FROM} ",
        );
        // The book's columns come from BOOK_FROM; the suggestion joins on.
        let sql = sql.replacen("FROM books b", "FROM suggestions s JOIN books b ON b.id = s.book_id", 1) + "AND s.state = 'open' ORDER BY lower(COALESCE(o_title.value, b.title)), s.reason";
        let mut statement = self.conn.prepare(&sql)?;
        let list = statement
            .query_map([], |r| {
                let book = book_from_row(r)?;
                Ok(Suggestion {
                    id: r.get("s_id")?,
                    book_id: book.id,
                    title: book.title,
                    reason: r.get("s_reason")?,
                    was: r.get("s_was")?,
                    now: r.get("s_now")?,
                    state: r.get("s_state")?,
                })
            })?
            .collect::<rusqlite::Result<_>>()?;
        Ok(list)
    }

    pub fn suggestion_count(&self) -> Result<i64> {
        Ok(self.conn.query_row(
            "SELECT COUNT(*) FROM suggestions s JOIN books b ON b.id = s.book_id AND b.deleted_at IS NULL WHERE s.state = 'open'",
            [],
            |r| r.get(0),
        )?)
    }

    /// Approves (the details change), denies (never suggested again) or, with
    /// "open", undoes either: an approved one's details go back to what they were.
    pub fn answer_suggestions(&self, ids: &[String], state: &str) -> Result<()> {
        if !matches!(state, "approved" | "denied" | "open") {
            return Err(Error::Unsuitable("TBV doesn't know that answer.".into()));
        }
        let now = now_utc();
        for id in ids {
            let row: Option<(String, String, String, Option<String>)> = self
                .conn
                .query_row("SELECT book_id, changes, state, before FROM suggestions WHERE id = ?1", params![id], |r| {
                    Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?))
                })
                .optional()?;
            let Some((book_id, changes, was_state, before)) = row else { continue };
            if was_state == state {
                continue;
            }
            let changes: Vec<(String, String)> = serde_json::from_str(&changes)?;
            let mut kept_before: Option<String> = before;
            if state == "approved" {
                // What the book's own edits were, so Undo can put them back.
                let mut prior: Vec<(String, Option<String>)> = Vec::new();
                for (field, _) in &changes {
                    let value: Option<String> = self
                        .conn
                        .query_row("SELECT value FROM metadata_overrides WHERE book_id = ?1 AND field = ?2", params![book_id, field], |r| r.get(0))
                        .optional()?;
                    prior.push((field.clone(), value));
                }
                kept_before = Some(serde_json::to_string(&prior)?);
                let edit: Vec<DetailChange> = changes.iter().map(|(field, value)| DetailChange { field: field.clone(), value: Some(value.clone()) }).collect();
                self.edit_details(std::slice::from_ref(&book_id), &edit)?;
            } else if was_state == "approved" {
                if let Some(prior) = kept_before.as_deref().and_then(|b| serde_json::from_str::<Vec<(String, Option<String>)>>(b).ok()) {
                    let edit: Vec<DetailChange> = prior.into_iter().map(|(field, value)| DetailChange { field, value }).collect();
                    self.edit_details(std::slice::from_ref(&book_id), &edit)?;
                }
                kept_before = None;
            }
            self.conn.execute(
                "UPDATE suggestions SET state = ?2, before = ?3, updated_at = ?4 WHERE id = ?1",
                params![id, state, kept_before, now],
            )?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::open_temp_library;

    #[test]
    fn rules_fix_names_labels_tag_lines_and_series_in_titles() {
        assert_eq!(name_in_order("Sentar, Bruce").as_deref(), Some("Bruce Sentar"));
        assert_eq!(name_in_order("Smith, Jr."), None);
        assert_eq!(name_in_order("Bruce Sentar"), None);
        assert_eq!(without_box_label("BOX - Dungeon Diving").as_deref(), Some("Dungeon Diving"));
        assert_eq!(without_box_label("Box Set: The Lamps").as_deref(), Some("The Lamps"));
        assert_eq!(without_box_label("Boxer Rebellion"), None);
        assert_eq!(without_tag_line("Brew Master: A LitRPG Adventure").as_deref(), Some("Brew Master"));
        assert_eq!(without_tag_line("Cradle (A Progression Fantasy)").as_deref(), Some("Cradle"));
        assert_eq!(without_tag_line("Dune: Messiah"), None);
        assert_eq!(series_in_title("Brew Master (Brewing Up Trouble Book 2)"), Some(("Brew Master".into(), "Brewing Up Trouble".into(), 2.0)));
        assert_eq!(series_in_title("Dawn [Cradle #4]"), Some(("Dawn".into(), "Cradle".into(), 4.0)));
        assert_eq!(series_in_title("Dawn (Revised)"), None);
        // Letters that grow when lowercased mustn't shift where the series is cut.
        assert_eq!(series_in_title("Title (İki İyi Book 2)"), Some(("Title".into(), "İki İyi".into(), 2.0)));
        assert_eq!(without_box_label("BOX - İstanbul").as_deref(), Some("İstanbul"));
    }

    #[test]
    fn title_fixes_that_build_on_each_other_are_one_suggestion() {
        let (dir, mut library) = open_temp_library();
        let path = dir.path().join("b.epub");
        crate::epub::tests::write_test_epub(&path, "BOX - Brew Master: A LitRPG Adventure", "Bruce Sentar", false);
        library.import_files(&[path]);
        assert_eq!(library.find_suggestions().unwrap(), 1);
        let list = library.suggestions().unwrap();
        assert_eq!(list[0].reason, "Box label · Tag line");
        assert_eq!(list[0].now, "Brew Master");
    }

    #[test]
    fn approving_edits_details_undo_puts_them_back_and_denied_ones_never_return() {
        let (dir, mut library) = open_temp_library();
        let path = dir.path().join("b.epub");
        crate::epub::tests::write_test_epub(&path, "Brew Master: A LitRPG Adventure", "Sentar, Bruce", false);
        library.import_files(&[path]);
        assert_eq!(library.find_suggestions().unwrap(), 2);
        assert_eq!(library.find_suggestions().unwrap(), 0);
        let list = library.suggestions().unwrap();
        let name = list.iter().find(|s| s.reason == "Name order").unwrap().clone();
        let tag = list.iter().find(|s| s.reason == "Tag line").unwrap().clone();
        library.answer_suggestions(std::slice::from_ref(&name.id), "approved").unwrap();
        let authors: String = library.conn.query_row("SELECT value FROM metadata_overrides WHERE field = 'authors'", [], |r| r.get(0)).unwrap();
        assert_eq!(authors, "[\"Bruce Sentar\"]");
        library.answer_suggestions(std::slice::from_ref(&name.id), "open").unwrap();
        let left: i64 = library.conn.query_row("SELECT COUNT(*) FROM metadata_overrides WHERE field = 'authors'", [], |r| r.get(0)).unwrap();
        assert_eq!(left, 0);
        library.answer_suggestions(std::slice::from_ref(&tag.id), "denied").unwrap();
        library.find_suggestions().unwrap();
        assert!(library.suggestions().unwrap().iter().all(|s| s.id != tag.id));
        assert_eq!(library.suggestion_count().unwrap(), 1);
    }
}
