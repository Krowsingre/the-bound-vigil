//! Two people with one name (embre, 4 December): two Patrick Stewarts, only
//! one of them the actor. As Kindle, Apple Books and Goodreads do, each is
//! told apart by a hidden identity, never by how the name is written: both
//! still show as "Patrick Stewart".
//!
//! A book keeps, per author name, which person it means: a short tag in its
//! `author_people` override (a JSON object from the name's key to the tag),
//! so it travels with the book's other edits. No tag is the first person
//! with that name. An Archive filter for one of them is the name with its tag
//! after `SEP`, and only books of that person match it.

use rusqlite::{params, OptionalExtension};
use serde::{Deserialize, Serialize};

use crate::error::{Error, Result};
use crate::home::BOOK_FROM;
use crate::library::Library;
use crate::time::now_utc;
use crate::people;

/// Between a name and its person's tag in a filter value.
pub const SEP: char = '\u{1f}';
/// The override holding a book's people.
pub const FIELD: &str = "author_people";

/// A filter value as its name and, for anyone but the first person with that name, their tag.
pub fn split(value: &str) -> (&str, Option<&str>) {
    match value.split_once(SEP) {
        Some((name, tag)) if !tag.trim().is_empty() => (name, Some(tag.trim())),
        Some((name, _)) => (name, None),
        None => (value, None),
    }
}

/// One person, as filters compare them: the name's key, and their tag when they have one.
pub fn person_key(value: &str) -> String {
    let (name, tag) = split(value);
    match tag {
        Some(tag) => format!("{}{SEP}{tag}", people::key(name)),
        None => people::key(name),
    }
}

/// SQL for the person an author name of a book means, as `person_key` makes
/// it (`name` and `book` are the SQL for the name and the book's id). The
/// book's tag is kept under the name as written.
pub(crate) fn person_sql(name: &str, book: &str) -> String {
    format!(
        "(tbv_person({name}) || COALESCE(char(31) || json_extract((SELECT p.value FROM metadata_overrides p WHERE p.book_id = {book} \
         AND p.field = '{FIELD}' AND json_valid(p.value)), '$.' || json_quote(tbv_written({name}))), ''))"
    )
}

/// A book with this author's name, and which of the people with it the book means.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorBook {
    pub id: String,
    pub title: String,
    /// None: the first person with this name.
    pub person: Option<String>,
}

/// Which person a book means: its id, and the tag (None for the first person).
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorPerson {
    pub book_id: String,
    pub person: Option<String>,
}

fn people_of(library: &Library, book_id: &str) -> Result<serde_json::Map<String, serde_json::Value>> {
    let saved: Option<String> = library
        .conn
        .query_row("SELECT value FROM metadata_overrides WHERE book_id = ?1 AND field = ?2", params![book_id, FIELD], |r| r.get(0))
        .optional()?;
    Ok(saved.and_then(|v| serde_json::from_str(&v).ok()).unwrap_or_default())
}

/// A tag no book has yet: short, and different on every device that makes one.
fn new_tag() -> String {
    let id = uuid::Uuid::new_v4().simple().to_string();
    id[..8].to_string()
}

impl Library {
    /// Every book with this author's name, A to Z, with which person each means.
    pub fn author_books(&self, name: &str) -> Result<Vec<AuthorBook>> {
        // This name as written, not other names of the same person (author_names.rs).
        let key = people::written_key(name);
        if key.is_empty() {
            return Ok(Vec::new());
        }
        let authors = "COALESCE(o_authors.value, f_authors.value, b.authors)";
        let mut statement = self.conn.prepare(&format!(
            "SELECT b.id, COALESCE(o_title.value, f_title.value, b.title), \
             (SELECT json_extract(p.value, '$.' || json_quote(?1)) FROM metadata_overrides p WHERE p.book_id = b.id AND p.field = '{FIELD}' AND json_valid(p.value)) \
             {BOOK_FROM} AND EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid({authors}) THEN {authors} ELSE '[]' END) g WHERE tbv_written(g.value) = ?1) \
             ORDER BY COALESCE(o_title.value, f_title.value, b.title) COLLATE NOCASE"
        ))?;
        let rows = statement.query_map(params![key], |r| {
            Ok(AuthorBook { id: r.get(0)?, title: r.get::<_, Option<String>>(1)?.unwrap_or_default(), person: r.get(2)? })
        })?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// The Archive filter for the person a book means by this name: the name, with their tag when they have one.
    pub fn author_filter(&self, book_id: &str, name: &str) -> Result<String> {
        let tag = people_of(self, book_id)?.get(&people::written_key(name)).and_then(|v| v.as_str().map(str::to_string));
        Ok(match tag {
            Some(tag) => format!("{}{SEP}{tag}", name.trim()),
            None => name.trim().to_string(),
        })
    }

    /// Says which books are by the same person with this name as `same_as`
    /// (that book among them): they become one person, apart from the
    /// others. Books that were that person and aren't any more go back to
    /// the first person with the name. All of them chosen: one person again.
    pub fn separate_author(&self, name: &str, same_as: &str, chosen: &[String]) -> Result<Vec<AuthorBook>> {
        let key = people::written_key(name);
        let books = self.author_books(name)?;
        if !books.iter().any(|b| b.id == same_as) {
            return Err(Error::Unsuitable(format!("that book isn't by {}", name.trim())));
        }
        let all = books.iter().all(|b| b.id == same_as || chosen.contains(&b.id));
        let theirs = books.iter().find(|b| b.id == same_as).and_then(|b| b.person.clone());
        // This book's person: theirs already, or someone new when they're set apart from the first person.
        let tag = if all { None } else { Some(theirs.clone().unwrap_or_else(new_tag)) };
        let changes: Vec<AuthorPerson> = books
            .iter()
            .filter_map(|b| {
                let person = if all {
                    None
                } else if b.id == same_as || chosen.contains(&b.id) {
                    tag.clone()
                } else if b.person.is_some() && b.person == theirs {
                    None
                } else {
                    b.person.clone()
                };
                (person != b.person).then(|| AuthorPerson { book_id: b.id.clone(), person })
            })
            .collect();
        self.set_author_people(&key, &changes)?;
        self.author_books(name)
    }

    fn set_author_people(&self, key: &str, changes: &[AuthorPerson]) -> Result<()> {
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for change in changes {
            let mut map = people_of(self, &change.book_id)?;
            match &change.person {
                Some(tag) => map.insert(key.to_string(), serde_json::Value::String(tag.clone())),
                None => map.remove(key),
            };
            // Kept as an empty object rather than taken away, so the change travels like any other edit.
            tx.execute(
                "INSERT INTO metadata_overrides (book_id, field, value, updated_at) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT(book_id, field) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
                 WHERE value IS NOT excluded.value",
                params![change.book_id, FIELD, serde_json::Value::Object(map).to_string(), now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_filter_value_is_a_name_and_maybe_a_person() {
        assert_eq!(split("Patrick Stewart"), ("Patrick Stewart", None));
        assert_eq!(split("Patrick Stewart\u{1f}ab12cd34"), ("Patrick Stewart", Some("ab12cd34")));
        assert_eq!(person_key("Stewart, Patrick\u{1f}x"), format!("{}\u{1f}x", people::key("Patrick Stewart")));
        assert_eq!(person_key("Patrick Stewart\u{1f}"), people::key("Patrick Stewart"));
    }
}
