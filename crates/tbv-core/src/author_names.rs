//! Authors' names (embre, 4 December): how each one sorts ("Sorted as",
//! surname first, such as "Le Guin, Ursula K."), and which names are one
//! person ("Same person as": pen names and other spellings, so Richard
//! Bachman's books count as Stephen King's).
//!
//! Kept per name as written, synced, and read wherever TBV compares or sorts
//! authors: Archive filters and sorting, Watching, the series check,
//! duplicates and audiobook pairing. A book's own EPUB often gives the
//! surname-first name (`file-as`); TBV keeps that until it's changed by hand.
//! Nothing is written into book files.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{LazyLock, RwLock};

use rusqlite::{params, OptionalExtension};
use serde::Serialize;

use crate::error::{Error, Result};
use crate::library::Library;
use crate::people::{first_last, last_first, written_key};
use crate::time::now_utc;

/// What's known of the names in one library.
#[derive(Debug, Default)]
struct Names {
    /// A name's key to the key of the person it's the same as.
    same_as: HashMap<String, String>,
    /// That person's name as written, for showing them.
    main_name: HashMap<String, String>,
    /// A name's key to its "Sorted as".
    sort_as: HashMap<String, String>,
}

/// Each open library's names, by its database. One library is open in the
/// app; tests open many at once, each with names of its own.
static NAMES: LazyLock<RwLock<HashMap<PathBuf, Names>>> = LazyLock::new(Default::default);

fn find<T>(look: impl Fn(&Names) -> Option<T>) -> Option<T> {
    NAMES.read().ok()?.values().find_map(look)
}

/// The key of the person a name's key stands for: itself, or the person it's
/// the same as (followed through a few steps; a loop stops where it began).
pub fn main_key(key: &str) -> String {
    let mut at = key.to_string();
    for _ in 0..8 {
        match find(|n| n.same_as.get(&at).cloned()) {
            Some(next) if next != key && next != at => at = next,
            _ => break,
        }
    }
    at
}

/// The name a person shows as when other names are the same as them.
pub fn main_name(key: &str) -> Option<String> {
    find(|n| n.main_name.get(key).cloned())
}

/// How a name sorts, surname first: its "Sorted as" (or that of the person
/// it's the same as), or TBV's own guess ("Ursula K. Le Guin" sorts as
/// "Le Guin, Ursula K."; "Martin Luther King Jr." as "King, Martin Luther, Jr.").
pub fn sort_name(name: &str) -> String {
    let own = written_key(name);
    let main = main_key(&own);
    if let Some(sorted) = find(|n| n.sort_as.get(&main).cloned()) {
        return sorted;
    }
    if main != own {
        return last_first(main_name(&main).as_deref().unwrap_or(&main));
    }
    // Already surname first ("García Márquez, Gabriel"): kept, never guessed again.
    last_first(name)
}

/// One author's name as Edit author shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AuthorName {
    pub name: String,
    /// How it sorts now: as set, from the book, or guessed.
    pub sort_as: String,
    /// Where `sort_as` came from: "set" by hand, "book" (the EPUB's own), or "guess".
    pub sort_from: String,
    /// The person it's the same as, as written; None for themselves.
    pub same_as: Option<String>,
    /// Other names that are this person (pen names, other spellings).
    pub also_as: Vec<String>,
}

/// A key shown as a name when no book writes it: "rook vantablade" as "Rook Vantablade".
fn title_case(key: &str) -> String {
    key.split(' ')
        .map(|w| {
            let mut c = w.chars();
            c.next().map(|f| f.to_uppercase().chain(c).collect::<String>()).unwrap_or_default()
        })
        .collect::<Vec<_>>()
        .join(" ")
}

fn tidy(text: Option<&str>) -> Option<String> {
    text.map(|t| t.split_whitespace().collect::<Vec<_>>().join(" ")).filter(|t| !t.is_empty())
}

impl Library {
    /// Reads this library's names again, after they change here or by sync.
    pub(crate) fn load_names(&self) -> Result<()> {
        let mut names = Names::default();
        let mut statement = self.conn.prepare("SELECT key, sort_as, same_as FROM author_names")?;
        let rows = statement.query_map([], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, String>(2)?)))?;
        for row in rows {
            let (key, sort_as, same_as) = row?;
            if let Some(sorted) = tidy(Some(&sort_as)) {
                names.sort_as.insert(key.clone(), sorted);
            }
            if let Some(main) = tidy(Some(&same_as)) {
                let main_key = written_key(&main);
                if !main_key.is_empty() && main_key != key {
                    names.main_name.entry(main_key.clone()).or_insert_with(|| first_last(&main));
                    names.same_as.insert(key, main_key);
                }
            }
        }
        if let Ok(mut all) = NAMES.write() {
            all.insert(self.paths.database.clone(), names);
        }
        Ok(())
    }

    /// An author's name as Edit author shows it.
    pub fn author_name(&self, name: &str) -> Result<AuthorName> {
        let name = name.trim();
        let key = written_key(name);
        if key.is_empty() {
            return Err(Error::Unsuitable("Choose an author.".into()));
        }
        let saved: Option<(String, String, bool)> = self
            .conn
            .query_row("SELECT sort_as, same_as, from_book FROM author_names WHERE key = ?1", params![key], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))
            .optional()?;
        let (sort_from, same_as) = match &saved {
            Some((sort, same, from_book)) => (
                if tidy(Some(sort)).is_none() { "guess" } else if *from_book { "book" } else { "set" },
                tidy(Some(same)),
            ),
            None => ("guess", None),
        };
        let mut statement = self.conn.prepare("SELECT key, same_as FROM author_names WHERE same_as != ''")?;
        let others: Vec<(String, String)> = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        let mut also_as: Vec<String> = Vec::new();
        for (other, main) in others {
            if other != key && main_key(&written_key(&main)) == main_key(&key) && main_key(&key) == key {
                also_as.push(self.written_name(&other)?.unwrap_or_else(|| title_case(&other)));
            }
        }
        also_as.sort_by_key(|n| n.to_lowercase());
        Ok(AuthorName { name: name.to_string(), sort_as: sort_name(name), sort_from: sort_from.into(), same_as, also_as })
    }

    /// A name's key as one of the library's books writes it, for showing.
    fn written_name(&self, key: &str) -> Result<Option<String>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT g.value FROM (SELECT COALESCE(o_authors.value, f_authors.value, b.authors) AS names {}) x, \
             json_each(CASE WHEN json_valid(x.names) THEN x.names ELSE '[]' END) g WHERE tbv_written(g.value) = ?1 LIMIT 1",
            crate::home::BOOK_FROM
        ))?;
        Ok(statement.query_row(params![key], |r| r.get(0)).optional()?)
    }

    /// Edit author (embre, 4 December): how a name sorts (empty: TBV's own
    /// guess) and which person it's the same as (empty: themselves).
    pub fn set_author_name(&self, name: &str, sort_as: Option<&str>, same_as: Option<&str>) -> Result<AuthorName> {
        let key = written_key(name);
        if key.is_empty() {
            return Err(Error::Unsuitable("Choose an author.".into()));
        }
        let sort_as = tidy(sort_as).unwrap_or_default();
        let same_as = tidy(same_as).unwrap_or_default();
        if !same_as.is_empty() {
            let main = written_key(&same_as);
            if main == key {
                return Err(Error::Unsuitable("An author can't be the same person as themselves.".into()));
            }
            if main_key(&main) == key {
                return Err(Error::Unsuitable(format!("{} is already the same person as {}.", same_as, name.trim())));
            }
        }
        self.conn.execute(
            "INSERT INTO author_names (key, sort_as, same_as, from_book, updated_at) VALUES (?1, ?2, ?3, 0, ?4)
             ON CONFLICT(key) DO UPDATE SET sort_as = excluded.sort_as, same_as = excluded.same_as, from_book = 0, updated_at = excluded.updated_at",
            params![key, sort_as, same_as, now_utc()],
        )?;
        self.load_names()?;
        self.author_name(name)
    }

    /// Pen names (embre, 4 December): the other names this author writes as,
    /// set from their own author screen. Each pen name becomes the same
    /// person as this one; names taken off the list are themselves again.
    /// How each pen name sorts is kept.
    pub fn set_pen_names(&self, name: &str, pens: &[String]) -> Result<AuthorName> {
        let key = written_key(name);
        if key.is_empty() {
            return Err(Error::Unsuitable("Choose an author.".into()));
        }
        let mut wanted: Vec<(String, String)> = Vec::new();
        for pen in pens {
            let Some(pen) = tidy(Some(pen)) else { continue };
            let pen_key = written_key(&pen);
            if pen_key.is_empty() || wanted.iter().any(|(k, _)| *k == pen_key) {
                continue;
            }
            if pen_key == key {
                return Err(Error::Unsuitable(format!("{} can't be their own pen name.", name.trim())));
            }
            // Never a loop: this author can't be a pen name of their own pen name.
            if main_key(&key) == pen_key || self.same_as_of(&key)?.is_some_and(|m| written_key(&m) == pen_key) {
                return Err(Error::Unsuitable(format!("{} is a pen name of {} already.", name.trim(), pen)));
            }
            wanted.push((pen_key, pen));
        }
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        // Taken off the list: themselves again.
        let mut statement = tx.prepare("SELECT key, same_as FROM author_names WHERE same_as != ''")?;
        let current: Vec<(String, String)> = statement.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?.collect::<rusqlite::Result<_>>()?;
        drop(statement);
        for (other, main) in current {
            if written_key(&main) == key && !wanted.iter().any(|(k, _)| *k == other) {
                tx.execute("UPDATE author_names SET same_as = '', updated_at = ?2 WHERE key = ?1", params![other, now])?;
            }
        }
        for (pen_key, _) in &wanted {
            tx.execute(
                "INSERT INTO author_names (key, sort_as, same_as, from_book, updated_at) VALUES (?1, '', ?2, 0, ?3)
                 ON CONFLICT(key) DO UPDATE SET same_as = excluded.same_as, updated_at = excluded.updated_at WHERE same_as IS NOT excluded.same_as",
                params![pen_key, name.trim(), now],
            )?;
        }
        tx.commit()?;
        self.load_names()?;
        self.author_name(name)
    }

    fn same_as_of(&self, key: &str) -> Result<Option<String>> {
        Ok(self
            .conn
            .query_row("SELECT same_as FROM author_names WHERE key = ?1 AND same_as != ''", params![key], |r| r.get(0))
            .optional()?)
    }

    /// The surname-first names a book's EPUB gives its authors (`file-as`),
    /// kept for names that have none yet.
    pub(crate) fn note_book_sorts(&self, sorts: &[(String, String)]) -> Result<()> {
        let mut added = false;
        for (name, sorted) in sorts {
            let (key, sorted) = (written_key(name), tidy(Some(sorted)).unwrap_or_default());
            // Only a real surname-first name: "Le Guin, Ursula K.", not the name again.
            if key.is_empty() || !sorted.contains(',') || written_key(&sorted) != key {
                continue;
            }
            added |= self.conn.execute(
                "INSERT INTO author_names (key, sort_as, same_as, from_book, updated_at) VALUES (?1, ?2, '', 1, ?3) ON CONFLICT(key) DO NOTHING",
                params![key, sorted, now_utc()],
            )? > 0;
        }
        if added {
            self.load_names()?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sorted_as_and_same_person_as_reach_every_comparison() {
        let (_dir, library) = crate::library::tests::open_temp_library();
        // Guessed until set: surname first, small words and suffixes kept with it.
        assert_eq!(sort_name("Ysolde Q. Le Varnish"), "Le Varnish, Ysolde Q.");
        assert_eq!(sort_name("Orrin Quell Jr."), "Quell, Orrin, Jr.");
        assert_eq!(crate::manage::author_key(&["Orrin Quell Jr.".into()]), "quell");
        assert_eq!(sort_name("Garcez Molvane, Ilse"), "Garcez Molvane, Ilse");
        assert_eq!(crate::manage::author_key(&["Garcez Molvane, Ilse".into()]), "garcezmolvane");

        // Sorted as, set by hand.
        let set = library.set_author_name("Pell Marrowind Oake", Some("Marrowind Oake, Pell"), None).unwrap();
        assert_eq!((set.sort_as.as_str(), set.sort_from.as_str()), ("Marrowind Oake, Pell", "set"));
        assert_eq!(crate::manage::author_key(&["Pell Marrowind Oake".into()]), "marrowindoake");

        // Same person as: a pen name compares and sorts as the person.
        library.set_author_name("Rook Vantablade", None, Some("Pell Marrowind Oake")).unwrap();
        assert_eq!(crate::people::key("Vantablade, Rook"), crate::people::key("Pell Marrowind Oake"));
        assert_eq!(sort_name("Rook Vantablade"), "Marrowind Oake, Pell");
        // Still found by the name as written, and by the person's.
        let text = crate::people::search_text(r#"["Vantablade, Rook"]"#);
        assert!(text.contains("rook vantablade") && text.contains("vantablade rook") && text.contains("pell marrowind oake"), "{text}");
        assert_eq!(main_name(&crate::people::key("Rook Vantablade")).as_deref(), Some("Pell Marrowind Oake"));
        let main = library.author_name("Pell Marrowind Oake").unwrap();
        assert_eq!(main.also_as, ["Rook Vantablade"]);
        // Never a loop.
        assert!(library.set_author_name("Pell Marrowind Oake", None, Some("Rook Vantablade")).is_err());
        // Taken back: themselves again.
        library.set_author_name("Rook Vantablade", None, None).unwrap();
        assert_ne!(crate::people::key("Rook Vantablade"), crate::people::key("Pell Marrowind Oake"));

        // Pen names, set from the author's own screen.
        let with_pens = library.set_pen_names("Pell Marrowind Oake", &["Rook Vantablade".into(), "Sable Quist".into()]).unwrap();
        assert_eq!(with_pens.also_as, ["Rook Vantablade", "Sable Quist"]);
        assert_eq!(crate::people::key("Sable Quist"), crate::people::key("Pell Marrowind Oake"));
        assert!(library.set_pen_names("Rook Vantablade", &["Pell Marrowind Oake".into()]).is_err());
        let fewer = library.set_pen_names("Pell Marrowind Oake", &["Sable Quist".into()]).unwrap();
        assert_eq!(fewer.also_as, ["Sable Quist"]);
        assert_ne!(crate::people::key("Rook Vantablade"), crate::people::key("Pell Marrowind Oake"));
        library.set_pen_names("Pell Marrowind Oake", &[]).unwrap();

        // A book's own surname-first name is kept, but never over one set by hand.
        library.note_book_sorts(&[("Wren Ashcombe-Tull".into(), "Ashcombe-Tull, Wren".into()), ("Pell Marrowind Oake".into(), "Oake, Pell Marrowind".into())]).unwrap();
        let from_book = library.author_name("Wren Ashcombe-Tull").unwrap();
        assert_eq!((from_book.sort_as.as_str(), from_book.sort_from.as_str()), ("Ashcombe-Tull, Wren", "book"));
        assert_eq!(library.author_name("Pell Marrowind Oake").unwrap().sort_as, "Marrowind Oake, Pell");
    }
}
