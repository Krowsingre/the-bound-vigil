//! Nexus's Downloads, kept in the library database on this device (embre,
//! 3 December: one record per download, from start to finish, that survives
//! updates and restarts). Each row is the download as TBV's page shows it
//! (a JSON object: name, address, state, reason, file, book…); changes merge
//! into it field by field, so the engines (the web view, TBV's own fetches)
//! and the page never overwrite each other's fields. Not synced: a download
//! belongs to the device it came down on.

use rusqlite::{params, OptionalExtension};
use serde_json::{Map, Value};

use crate::{Error, Library, Result};

/// The most kept; past this the oldest finished ones go (the ones still
/// coming down or waiting for an answer always stay).
pub const MOST_DOWNLOADS: i64 = 500;

/// What a download cut off by TBV ending says.
pub const CLOSED_DURING: &str = "TBV closed or updated before it finished.";

fn checked_id(id: &str) -> Result<()> {
    if id.is_empty() || id.len() > 80 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_') {
        return Err(Error::Unsuitable("That isn't a download.".into()));
    }
    Ok(())
}

/// Still under way, or waiting for an answer: never trimmed away.
fn pending(record: &Map<String, Value>) -> bool {
    matches!(record.get("state").and_then(Value::as_str), Some("coming" | "checking" | "importing")) || record.get("asking").and_then(Value::as_bool) == Some(true)
}

/// What a download that was under way when TBV ended becomes.
fn cut_off(record: &Map<String, Value>) -> Option<Map<String, Value>> {
    let change = match record.get("state").and_then(Value::as_str) {
        Some("coming") => serde_json::json!({ "state": "failed", "error": CLOSED_DURING, "asking": false }),
        Some("checking") => serde_json::json!({ "state": "done", "asking": true }),
        Some("importing") => serde_json::json!({ "state": "importFailed", "asking": record.contains_key("path"), "error": "The app closed during import." }),
        _ => return None,
    };
    change.as_object().cloned()
}

impl Library {
    /// Every download kept, newest first.
    pub fn downloads(&self) -> Result<Vec<Value>> {
        let mut statement = self.conn.prepare("SELECT record FROM downloads ORDER BY at DESC, rowid DESC")?;
        let rows = statement.query_map([], |row| row.get::<_, String>(0))?;
        let mut out = Vec::new();
        for row in rows {
            if let Ok(value @ Value::Object(_)) = serde_json::from_str::<Value>(&row?) {
                out.push(value);
            }
        }
        Ok(out)
    }

    /// One download, if it's kept.
    pub fn download(&self, id: &str) -> Result<Option<Value>> {
        let found: Option<String> = self.conn.query_row("SELECT record FROM downloads WHERE id = ?1", [id], |row| row.get(0)).optional()?;
        Ok(found.and_then(|text| serde_json::from_str(&text).ok()))
    }

    /// Merges `change` into download `id`, making it if it's new. A field set
    /// to null is taken out. Returns the download as it is now.
    pub fn update_download(&self, id: &str, change: &Map<String, Value>) -> Result<Value> {
        checked_id(id)?;
        let mut record = match self.download(id)? {
            Some(Value::Object(map)) => map,
            _ => Map::new(),
        };
        for (key, value) in change {
            if key == "id" {
                continue;
            }
            if value.is_null() {
                record.remove(key);
            } else {
                record.insert(key.clone(), value.clone());
            }
        }
        record.insert("id".into(), Value::String(id.into()));
        let at = match record.get("at").and_then(Value::as_i64) {
            Some(at) => at,
            None => {
                let now = chrono::Utc::now().timestamp_millis();
                record.insert("at".into(), Value::from(now));
                now
            }
        };
        let text = serde_json::to_string(&record).map_err(|e| Error::Unsuitable(e.to_string()))?;
        self.conn.execute(
            "INSERT INTO downloads (id, at, record) VALUES (?1, ?2, ?3) \
             ON CONFLICT(id) DO UPDATE SET at = excluded.at, record = excluded.record",
            params![id, at, text],
        )?;
        self.trim_downloads()?;
        Ok(Value::Object(record))
    }

    /// Takes downloads off the list.
    pub fn remove_downloads(&self, ids: &[String]) -> Result<()> {
        for id in ids {
            self.conn.execute("DELETE FROM downloads WHERE id = ?1", [id])?;
        }
        Ok(())
    }

    /// Keeps the newest `MOST_DOWNLOADS` finished ones (and every one still under way).
    fn trim_downloads(&self) -> Result<()> {
        let mut statement = self.conn.prepare("SELECT id, record FROM downloads ORDER BY at DESC, rowid DESC")?;
        let rows: Vec<(String, String)> = statement.query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?.collect::<std::result::Result<_, _>>()?;
        let mut kept = 0i64;
        for (id, text) in rows {
            let record = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.as_object().cloned()).unwrap_or_default();
            if pending(&record) {
                continue;
            }
            kept += 1;
            if kept > MOST_DOWNLOADS {
                self.conn.execute("DELETE FROM downloads WHERE id = ?1", [id])?;
            }
        }
        Ok(())
    }

    /// TBV has just started: whatever was still coming down when it ended
    /// (closed, updated, crashed) didn't finish, and says so. Returns those
    /// downloads, so the ones that can be fetched again are.
    pub fn end_interrupted_downloads(&self) -> Result<Vec<Value>> {
        let mut ended = Vec::new();
        for record in self.downloads()? {
            let Some(map) = record.as_object() else { continue };
            let id = map.get("id").and_then(Value::as_str).unwrap_or_default().to_string();
            if let Some(change) = cut_off(map) {
                ended.push(self.update_download(&id, &change)?);
            }
        }
        Ok(ended)
    }

    /// The list kept in TBV's page before downloads moved here (0.217), moved in once.
    pub fn adopt_old_downloads(&self, rows: &[Value]) -> Result<usize> {
        let mut adopted = 0;
        for row in rows {
            let Some(map) = row.as_object() else { continue };
            let Some(id) = map.get("id").and_then(Value::as_str) else { continue };
            if checked_id(id).is_err() || self.download(id)?.is_some() {
                continue;
            }
            // The old list's downloads were cut off by TBV closing, like any other.
            let mut map = map.clone();
            if let Some(change) = cut_off(&map) {
                map.extend(change);
            }
            self.update_download(id, &map)?;
            adopted += 1;
        }
        Ok(adopted)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::library::tests::open_temp_library;
    use serde_json::json;

    fn change(v: Value) -> Map<String, Value> {
        v.as_object().unwrap().clone()
    }

    #[test]
    fn changes_merge_field_by_field_and_null_takes_one_out() {
        let (_dir, library) = open_temp_library();
        library.update_download("d1", &change(json!({ "name": "Moby Dick.epub", "state": "coming", "url": "https://example.org/md.epub", "at": 5 }))).unwrap();
        library.update_download("d1", &change(json!({ "state": "failed", "error": "The site's server stopped answering." }))).unwrap();
        let row = library.download("d1").unwrap().unwrap();
        assert_eq!(row["name"], "Moby Dick.epub");
        assert_eq!(row["state"], "failed");
        assert_eq!(row["at"], 5);
        library.update_download("d1", &change(json!({ "error": null }))).unwrap();
        assert!(library.download("d1").unwrap().unwrap().get("error").is_none());
        assert!(library.update_download("../x", &Map::new()).is_err());
    }

    #[test]
    fn downloads_cut_off_by_closing_say_so_after_a_restart() {
        let (_dir, library) = open_temp_library();
        library.update_download("a", &change(json!({ "name": "a.epub", "state": "coming", "at": 1 }))).unwrap();
        library.update_download("b", &change(json!({ "name": "b.epub", "state": "added", "at": 2 }))).unwrap();
        library.update_download("c", &change(json!({ "name": "c.epub", "state": "checking", "path": "x", "at": 3 }))).unwrap();
        let ended = library.end_interrupted_downloads().unwrap();
        assert_eq!(ended.len(), 2);
        assert_eq!(library.download("a").unwrap().unwrap()["error"], CLOSED_DURING);
        assert_eq!(library.download("b").unwrap().unwrap()["state"], "added");
        assert_eq!(library.download("c").unwrap().unwrap()["asking"], true);
        let order: Vec<_> = library.downloads().unwrap().iter().map(|r| r["id"].as_str().unwrap().to_string()).collect();
        assert_eq!(order, ["c", "b", "a"]);
    }

    #[test]
    fn the_old_list_moves_in_once_and_the_oldest_finished_go_past_the_limit() {
        let (_dir, library) = open_temp_library();
        let old = vec![json!({ "id": "o1", "name": "old.epub", "state": "failed", "at": 1 }), json!({ "nope": true }), json!({ "id": "o2", "state": "coming", "at": 2 })];
        assert_eq!(library.adopt_old_downloads(&old).unwrap(), 2);
        assert_eq!(library.download("o2").unwrap().unwrap()["error"], CLOSED_DURING);
        assert_eq!(library.adopt_old_downloads(&old).unwrap(), 0);
        library.remove_downloads(&["o2".to_string()]).unwrap();
        library.update_download("live", &change(json!({ "state": "coming", "at": 0 }))).unwrap();
        for i in 0..MOST_DOWNLOADS + 3 {
            library.update_download(&format!("n{i}"), &change(json!({ "state": "added", "at": 10 + i }))).unwrap();
        }
        let rows = library.downloads().unwrap();
        assert_eq!(rows.len() as i64, MOST_DOWNLOADS + 1, "the limit, plus the one still coming");
        assert!(library.download("live").unwrap().is_some());
        assert!(library.download("o1").unwrap().is_none());
    }
}
