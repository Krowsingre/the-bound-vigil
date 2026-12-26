//! Small lists that used to live only in the app window's own storage, where
//! an update could empty them (embre, 1 December): the watch list and its
//! news, New in your series, each book's reading direction, the Nexus
//! Reading List, the duplicates review order, Scribe's store choices and the
//! chosen translate and Bible languages, the blocked authors, and the
//! Metadata / services providers list.
//!
//! Each kind of list is one row, so the whole lot is a handful of synced
//! records, never one per item. A row holds, for each of its stored values,
//! every item with when it was last changed, and `null` for an item taken
//! away. Two devices that both changed a list are merged item by item, the
//! newer change of each item winning, so nothing either added is lost.
//! The row only changes (and so is only sent) when an item really changes.

use rusqlite::params;
use serde_json::{Map, Value};

use crate::time::now_utc;
use crate::{Error, Library, Result};

/// The lists, by name. Anything else is refused.
pub const NAMES: [&str; 10] = [
    "watch",
    "series",
    "directions",
    "reading_list",
    "duplicates",
    "scribe_stores",
    "languages",
    "blocked_authors",
    "sanctum",
    // The Metadata / services providers list (providers.rs, embre 26 December).
    "providers",
];

/// How long an item taken away is remembered, so a device that was away a
/// while doesn't bring it back: 180 days, in milliseconds.
const FORGET_GONE_MS: f64 = 180.0 * 24.0 * 3600.0 * 1000.0;

/// One item: when it last changed (milliseconds since 1970) and its value, or null once taken away.
fn at(item: &Value) -> f64 {
    item.get("at").and_then(Value::as_f64).unwrap_or(0.0)
}

/// The newer of two versions of an item. The same moment on both sides (rare)
/// settles on the larger value, so every device picks the same one.
fn newer<'a>(a: &'a Value, b: &'a Value) -> &'a Value {
    match at(a).partial_cmp(&at(b)) {
        Some(std::cmp::Ordering::Greater) => a,
        Some(std::cmp::Ordering::Less) => b,
        _ => {
            let (a_text, b_text) = (a.to_string(), b.to_string());
            if a_text >= b_text {
                a
            } else {
                b
            }
        }
    }
}

/// Two lists' items (`{ stored value: { item: { at, v } } }`) merged item by item.
pub fn merge_items(mine: &str, theirs: &str) -> String {
    let parse = |s: &str| serde_json::from_str::<Map<String, Value>>(s).unwrap_or_default();
    let (mut out, theirs) = (parse(mine), parse(theirs));
    for (store, their_items) in theirs {
        let Value::Object(their_items) = their_items else {
            continue;
        };
        let entry = out
            .entry(store)
            .or_insert_with(|| Value::Object(Map::new()));
        if !entry.is_object() {
            *entry = Value::Object(Map::new());
        }
        let Value::Object(items) = entry else {
            continue;
        };
        for (id, theirs) in their_items {
            let chosen = match items.get(&id) {
                Some(mine) => newer(mine, &theirs).clone(),
                None => theirs,
            };
            items.insert(id, chosen);
        }
    }
    Value::Object(out).to_string()
}

/// Items taken away long ago are forgotten.
fn tidy(items: &str, now_ms: f64) -> Result<String> {
    let mut all: Map<String, Value> = serde_json::from_str(items)
        .map_err(|_| Error::Unsuitable("That list couldn't be read.".into()))?;
    for (_, list) in all.iter_mut() {
        if let Value::Object(list) = list {
            list.retain(|_, item| {
                !(item.get("v").is_none_or(Value::is_null) && now_ms - at(item) > FORGET_GONE_MS)
            });
        }
    }
    Ok(Value::Object(all).to_string())
}

impl Library {
    /// Every kept list, by name, as its items' JSON.
    pub fn kept_lists(&self) -> Result<Vec<(String, String)>> {
        let mut stmt = self
            .conn
            .prepare("SELECT name, items FROM kept_lists ORDER BY name")?;
        let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Merges this device's latest items into a list. Only a real change
    /// touches the row, so only a real change is sent to other devices.
    pub fn set_kept_list(&self, name: &str, items: &str) -> Result<()> {
        self.set_kept_list_waiting(name, items, false)
    }

    /// As `set_kept_list`. `can_wait`: kept up to date by TBV itself (the
    /// series check's news), so it goes with the next sync or after a while,
    /// like a reading place, rather than setting one off.
    pub fn set_kept_list_waiting(&self, name: &str, items: &str, can_wait: bool) -> Result<()> {
        if !NAMES.contains(&name) {
            return Err(Error::Unsuitable("That isn't a list TBV keeps.".into()));
        }
        let now_ms = chrono::Utc::now().timestamp_millis() as f64;
        let mine: Option<String> = rusqlite::OptionalExtension::optional(self.conn.query_row(
            "SELECT items FROM kept_lists WHERE name = ?1",
            params![name],
            |r| r.get(0),
        ))?;
        let merged = tidy(&merge_items(mine.as_deref().unwrap_or("{}"), items), now_ms)?;
        if mine.as_deref() == Some(merged.as_str()) {
            return Ok(());
        }
        self.conn.execute(
            "INSERT INTO kept_lists (name, items, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(name) DO UPDATE SET items = excluded.items, updated_at = excluded.updated_at",
            params![name, merged, now_utc()],
        )?;
        let wait = if can_wait {
            "INSERT OR IGNORE INTO sync_can_wait (kind, key) VALUES ('kept_list', json_array(?1))"
        } else {
            "DELETE FROM sync_can_wait WHERE kind = 'kept_list' AND key = json_array(?1)"
        };
        self.conn.execute(wait, params![name])?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::open_temp_library;
    use serde_json::json;

    #[test]
    fn items_merge_one_by_one_and_the_newer_change_wins() {
        let mine = json!({ "tbv.watch.list": { "a:le guin": { "at": 10, "v": { "name": "Le Guin" } }, "a:pratchett": { "at": 50, "v": null } } }).to_string();
        let theirs = json!({
            "tbv.watch.list": { "a:pratchett": { "at": 20, "v": { "name": "Pratchett" } }, "a:jemisin": { "at": 30, "v": { "name": "Jemisin" } } },
            "tbv.watch.news": { "announced:x": { "at": 5, "v": { "key": "x" } } }
        })
        .to_string();
        let merged: Value = serde_json::from_str(&merge_items(&mine, &theirs)).unwrap();
        // Both sides' additions are kept; the later removal of Pratchett wins.
        assert_eq!(
            merged["tbv.watch.list"]["a:le guin"]["v"]["name"],
            "Le Guin"
        );
        assert_eq!(
            merged["tbv.watch.list"]["a:jemisin"]["v"]["name"],
            "Jemisin"
        );
        assert!(merged["tbv.watch.list"]["a:pratchett"]["v"].is_null());
        assert_eq!(merged["tbv.watch.news"]["announced:x"]["at"], 5);
        // The same either way round.
        assert_eq!(merge_items(&mine, &theirs), merge_items(&theirs, &mine));
    }

    #[test]
    fn only_a_real_change_touches_the_list() {
        let (_dir, library) = open_temp_library();
        let items =
            json!({ "reader.directions": { "sha256:a": { "at": 1, "v": "rtl" } } }).to_string();
        library.set_kept_list("directions", &items).unwrap();
        let changed = |library: &Library| -> String {
            library
                .conn
                .query_row(
                    "SELECT changed_at FROM sync_clock WHERE kind = 'kept_list'",
                    [],
                    |r| r.get(0),
                )
                .unwrap()
        };
        let first = changed(&library);
        std::thread::sleep(std::time::Duration::from_millis(5));
        library.set_kept_list("directions", &items).unwrap();
        assert_eq!(
            changed(&library),
            first,
            "the same items again send nothing"
        );
        assert!(library.set_kept_list("anything", "{}").is_err());
        let older =
            json!({ "reader.directions": { "sha256:a": { "at": 0, "v": "ltr" } } }).to_string();
        library.set_kept_list("directions", &older).unwrap();
        assert_eq!(
            changed(&library),
            first,
            "an older version of an item changes nothing"
        );
    }

    #[test]
    fn items_taken_away_long_ago_are_forgotten() {
        let now = 400.0 * 24.0 * 3600.0 * 1000.0;
        let items = json!({ "l": { "old": { "at": 1, "v": null }, "new": { "at": now - 1.0, "v": null }, "kept": { "at": 1, "v": 1 } } }).to_string();
        let tidied: Value = serde_json::from_str(&tidy(&items, now).unwrap()).unwrap();
        assert!(tidied["l"].get("old").is_none());
        assert!(tidied["l"].get("new").is_some());
        assert!(tidied["l"].get("kept").is_some());
    }
}
