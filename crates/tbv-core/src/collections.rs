//! The Collections page: the built-in Up Next and Sent to device shelves, smart collections that
//! fill themselves, series read from the books, and the user's own
//! collections and reading lists.

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use chrono::{Duration, SecondsFormat, Utc};
use rusqlite::{params, params_from_iter, types::Value, OptionalExtension};

use crate::error::{Error, Result};
use crate::home::{book_from_row, BOOK_COLUMNS, BOOK_FROM};
use crate::ids::new_record_id;
use crate::library::Library;
use crate::model::*;
use crate::profile::AVATAR_FORMATS;
use crate::rules::CollectionRules;
use crate::time::now_utc;

const MAX_PICTURE_BYTES: u64 = 15 * 1024 * 1024;
const MAX_NAME_CHARS: usize = 80;
const MAX_DESCRIPTION_CHARS: usize = 600;
const COVER_STRIP: u32 = 3;
/// Where imports put deleted books they bring back.
pub const PREVIOUSLY_DELETED: &str = "collection:previously_deleted";

const TITLE: &str = "COALESCE(o_title.value, f_title.value, b.title) COLLATE NOCASE";
const SERIES: &str = "COALESCE(o_series.value, f_series.value, b.series)";
const SERIES_INDEX: &str =
    "CASE WHEN o_series_index.value = '' THEN NULL ELSE COALESCE(CAST(o_series_index.value AS REAL), CAST(NULLIF(f_series_index.value, '') AS REAL), b.series_index) END";

/// The books on a built-in shelf, from each book's own flags.
fn shelf_condition(id: &str) -> Option<(&'static str, &'static str)> {
    Some(match id {
        "shelf:want_to_read" => ("b.want_to_read = 1", "b.added_at DESC"),
        "shelf:send_to_device" => ("b.phone_wanted = 1", "b.added_at DESC"),
        _ => return None,
    })
}

fn days_ago(days: i64) -> String {
    (Utc::now() - Duration::days(days)).to_rfc3339_opts(SecondsFormat::Millis, true)
}

/// Which books belong, how they are ordered, and the values the SQL needs.
struct Members {
    condition: String,
    order: String,
    values: Vec<Value>,
}

fn clean_text(text: Option<&str>, max: usize) -> Option<String> {
    text.map(str::trim)
        .filter(|t| !t.is_empty())
        .map(|t| t.chars().take(max).collect())
}

/// Badges are names of pictures that ship with TBV: short, lowercase words.
fn clean_badge(badge: Option<&str>) -> Option<String> {
    badge
        .map(str::trim)
        .filter(|b| !b.is_empty() && b.len() <= 32)
        .filter(|b| b.chars().all(|c| c.is_ascii_lowercase() || c == '-'))
        .map(str::to_owned)
}

/// The kind to save and the rules as JSON. A collection that fills itself
/// has no order of its own, so it's never a reading list.
fn rules_of(input: &CollectionInput) -> Result<(CollectionKind, Option<String>)> {
    let Some(rules) = &input.rules else { return Ok((input.kind, None)) };
    let rules = rules.cleaned();
    if rules.rules.is_empty() {
        return Err(Error::Unsuitable("add at least one rule, or choose books by hand".into()));
    }
    Ok((CollectionKind::Collection, Some(serde_json::to_string(&rules)?)))
}

impl Library {
    fn members(&self, collection: &CollectionRef) -> Result<Members> {
        Ok(match collection {
            CollectionRef::Collection { id } => match shelf_condition(id) {
                Some((condition, order)) => Members {
                    condition: condition.into(),
                    order: format!("{order}, {TITLE}"),
                    values: vec![],
                },
                None => {
                    if let Some(rules) = self.collection_rules(id)? {
                        let mut values = Vec::new();
                        let condition = rules.sql(&mut values);
                        return Ok(Members { condition, order: format!("b.added_at DESC, {TITLE}"), values });
                    }
                    let (column, direction) = match self.collection_kind(id)? {
                        CollectionKind::ReadingList => ("position", ""),
                        _ => ("added_at", " DESC"),
                    };
                    Members {
                        condition: "EXISTS (SELECT 1 FROM collection_books cb WHERE cb.collection_id = ?1 \
                                    AND cb.book_id = b.id AND cb.removed_at IS NULL)"
                            .into(),
                        order: format!(
                            "(SELECT cb.{column} FROM collection_books cb \
                              WHERE cb.collection_id = ?1 AND cb.book_id = b.id){direction}, {TITLE}"
                        ),
                        values: vec![Value::Text(id.clone())],
                    }
                }
            },
            CollectionRef::Series { name } => {
                let place = crate::series::order_sql("?1");
                Members {
                    condition: crate::series::in_series_sql("?1"),
                    order: format!("{place} IS NULL, {place}, {TITLE}"),
                    values: vec![Value::Text(name.clone())],
                }
            }
            CollectionRef::Device { id } => Members {
                condition: "EXISTS (SELECT 1 FROM book_holders dh WHERE dh.book_id = b.id AND dh.device_id = ?1 AND dh.held = 1)"
                    .into(),
                order: format!("b.added_at DESC, {TITLE}"),
                values: vec![Value::Text(id.clone())],
            },
            CollectionRef::Smart { smart } => {
                let (condition, order, values) = match smart {
                    SmartKind::RecentlyAdded => {
                        ("b.added_at >= ?1", "b.added_at DESC", vec![days_ago(crate::home::RECENT_DAYS)])
                    }
                    SmartKind::Unread => ("b.status = 'unread'", "b.added_at DESC", vec![]),
                    SmartKind::Read => (
                        "b.status IN ('read', 'dropped')",
                        "b.last_opened_at IS NULL, b.last_opened_at DESC",
                        vec![],
                    ),
                    // An ebook and its audiobook both in progress show as one book: the ebook.
                    SmartKind::InProgress => (
                        "b.status = 'in_progress' AND NOT EXISTS (SELECT 1 FROM audiobooks ab JOIN books e ON e.id = ab.ebook_id
                          WHERE ab.book_id = b.id AND e.deleted_at IS NULL AND e.status = 'in_progress')",
                        "b.last_opened_at IS NULL, b.last_opened_at DESC",
                        vec![],
                    ),
                    SmartKind::Favorites => ("b.favorite = 1", "b.added_at DESC", vec![]),
                    SmartKind::UpNext | SmartKind::SendToDevice => {
                        let shelf = if matches!(smart, SmartKind::UpNext) { "shelf:want_to_read" } else { "shelf:send_to_device" };
                        let (condition, order) = shelf_condition(shelf).expect("a built-in shelf");
                        (condition, order, vec![])
                    }
                };
                // What's new shows each book once, not every copy of it.
                let condition =
                    match smart {
                        SmartKind::RecentlyAdded => format!("{condition} AND {}", crate::home::NEWEST_COPY_ALL),
                        SmartKind::InProgress => format!("{condition} AND {}", crate::reader::NOT_BACKUP_BOOK),
                        _ => condition.into(),
                    };
                Members {
                    condition,
                    order: format!("{order}, {TITLE}"),
                    values: values.into_iter().map(Value::Text).collect(),
                }
            }
        })
    }

    fn collection_kind(&self, id: &str) -> Result<CollectionKind> {
        let kind: Option<String> = self
            .conn
            .query_row(
                "SELECT kind FROM collections WHERE id = ?1 AND deleted_at IS NULL",
                params![id],
                |r| r.get(0),
            )
            .optional()?;
        kind.map(|k| CollectionKind::parse(&k))
            .ok_or_else(|| Error::Unsuitable("that collection no longer exists".into()))
    }

    /// A collection's rules, if it fills itself.
    fn collection_rules(&self, id: &str) -> Result<Option<CollectionRules>> {
        let rules: Option<String> = self
            .conn
            .query_row("SELECT rules FROM collections WHERE id = ?1 AND deleted_at IS NULL", params![id], |r| r.get(0))
            .optional()?
            .flatten();
        Ok(rules.and_then(|r| serde_json::from_str(&r).ok()))
    }

    /// How many books these rules would hold, for the editor to show as
    /// they're written.
    pub fn count_rule_matches(&self, rules: &CollectionRules) -> Result<u32> {
        let mut values = Vec::new();
        let condition = rules.cleaned().sql(&mut values);
        let members = Members { condition, order: String::new(), values };
        Ok(self.member_stats(&members)?.0)
    }

    /// How many books belong, and the average of your ratings of them.
    fn member_stats(&self, members: &Members) -> Result<(u32, Option<f64>)> {
        Ok(self.conn.query_row(
            &format!("SELECT COUNT(*), AVG(COALESCE(b.stars, b.rating)) {BOOK_FROM} AND {}", members.condition),
            params_from_iter(members.values.iter()),
            |r| Ok((r.get(0)?, r.get(1)?)),
        )?)
    }

    fn member_covers(&self, members: &Members) -> Result<Vec<CoverRef>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT b.id, COALESCE(o_title.value, f_title.value, b.title), COALESCE(o_authors.value, f_authors.value, b.authors), lf.cover_path
             {BOOK_FROM} AND {} ORDER BY {} LIMIT {COVER_STRIP}",
            members.condition, members.order
        ))?;
        let rows = statement.query_map(params_from_iter(members.values.iter()), |r| {
            let authors: String = r.get(2)?;
            Ok(CoverRef {
                id: r.get(0)?,
                title: r.get(1)?,
                authors: serde_json::from_str(&authors).unwrap_or_default(),
                cover_path: r.get(3)?,
            })
        })?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }

    pub(crate) fn picture_path(&self, picture: Option<&str>) -> Result<Option<String>> {
        let Some(picture) = picture else {
            return Ok(None);
        };
        if let Some(file) = picture.strip_prefix("picture:") {
            let path = self.paths.pictures_dir.join(file);
            return Ok(path.exists().then(|| path.display().to_string()));
        }
        if let Some(book_id) = picture.strip_prefix("cover:") {
            return Ok(self
                .conn
                .query_row(
                    "SELECT cover_path FROM local_files WHERE book_id = ?1",
                    params![book_id],
                    |r| r.get::<_, Option<String>>(0),
                )
                .optional()?
                .flatten());
        }
        Ok(None)
    }

    fn summaries(&self, filter: &str) -> Result<Vec<CollectionSummary>> {
        let mut statement = self.conn.prepare(&format!(
            // The Queue Shelf's name is fixed (embre, 28 December), whatever
            // name a device on an older version last sent for it.
            "SELECT id, CASE id WHEN 'shelf:want_to_read' THEN 'Queue Shelf' ELSE name END, description, kind, badge, picture, pinned, created_at,
                    COALESCE(updated_at, created_at), rules
             FROM collections WHERE deleted_at IS NULL {filter}
             ORDER BY position IS NULL, position, created_at"
        ))?;
        let rows = statement
            .query_map([], |r| {
                Ok((
                    r.get::<_, String>(0)?,
                    r.get::<_, String>(1)?,
                    r.get::<_, Option<String>>(2)?,
                    r.get::<_, String>(3)?,
                    r.get::<_, Option<String>>(4)?,
                    r.get::<_, Option<String>>(5)?,
                    r.get::<_, bool>(6)?,
                    r.get::<_, String>(7)?,
                    r.get::<_, String>(8)?,
                    r.get::<_, Option<String>>(9)?,
                ))
            })?
            .collect::<std::result::Result<Vec<_>, _>>()?;
        rows.into_iter()
            .map(
                |(id, name, description, kind, badge, picture, pinned, created_at, updated_at, rules)| {
                    let members = self.members(&CollectionRef::Collection { id: id.clone() })?;
                    let (count, rating) = self.member_stats(&members)?;
                    Ok(CollectionSummary {
                        count,
                        rating,
                        covers: self.member_covers(&members)?,
                        picture_path: self.picture_path(picture.as_deref())?,
                        id,
                        name,
                        description,
                        kind: CollectionKind::parse(&kind),
                        badge,
                        picture,
                        pinned,
                        rules: rules.and_then(|r| serde_json::from_str(&r).ok()),
                        created_at,
                        updated_at,
                    })
                },
            )
            .collect()
    }

    pub fn collection(&self, id: &str) -> Result<CollectionSummary> {
        self.summaries(&format!("AND id = '{}'", id.replace('\'', "''")))?
            .pop()
            .ok_or_else(|| Error::Unsuitable("that collection no longer exists".into()))
    }

    pub fn collections_overview(&self) -> Result<CollectionsOverview> {
        let smart = SmartKind::ALL
            .iter()
            .map(|&kind| {
                let members = self.members(&CollectionRef::Smart { smart: kind })?;
                let (count, rating) = self.member_stats(&members)?;
                let covers = if count > 0 { self.member_covers(&members)? } else { Vec::new() };
                Ok(SmartSummary { kind, count, rating, covers })
            })
            .collect::<Result<_>>()?;
        Ok(CollectionsOverview {
            // The built-in shelves show among the smart ones, so they're never
            // pinned here (unpinning one used to make it vanish).
            pinned: self.summaries("AND pinned = 1 AND kind != 'shelf'")?,
            smart,
            collections: self.summaries("AND kind != 'shelf'")?,
            series: self.series_summaries()?,
            devices: self.device_summaries()?,
        })
    }

    /// Every other computer and phone that holds books, for its "Downloaded
    /// on" smart compendium. The device you're on has the Downloaded filter.
    fn device_summaries(&self) -> Result<Vec<DeviceSummary>> {
        let me = self.setting("sync.device_id")?.unwrap_or_default();
        let devices: Vec<(String, String, String)> = self
            .conn
            .prepare(
                "SELECT device_id, name, kind FROM devices WHERE kind != 'place' AND device_id != ?1
                 AND EXISTS (SELECT 1 FROM book_holders h WHERE h.device_id = devices.device_id AND h.held = 1)
                 ORDER BY name COLLATE NOCASE",
            )?
            .query_map(params![me], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?
            .collect::<rusqlite::Result<_>>()?;
        let mut out = Vec::new();
        for (id, name, kind) in devices {
            let members = self.members(&CollectionRef::Device { id: id.clone() })?;
            let (count, rating) = self.member_stats(&members)?;
            if count > 0 {
                let covers = self.member_covers(&members)?;
                out.push(DeviceSummary { id, name, kind, count, rating, covers });
            }
        }
        Ok(out)
    }

    /// Every series, with its first covers and authors, in one pass over the
    /// library: a query per series made the Collections page take minutes
    /// with tens of thousands of books. A book in several series is in each.
    fn series_summaries(&self) -> Result<Vec<SeriesSummary>> {
        let mut statement = self.conn.prepare(&format!(
            "SELECT {SERIES} AS s, b.id, COALESCE(o_title.value, f_title.value, b.title),
                    COALESCE(o_authors.value, f_authors.value, b.authors), lf.cover_path, {SERIES_INDEX}, o_series_list.value
             {BOOK_FROM} AND ((s IS NOT NULL AND trim(s) != '') OR o_series_list.value IS NOT NULL)
               AND COALESCE(b.audio_type, '') != 'music'"
        ))?;
        let rows = statement.query_map([], |r| {
            Ok((
                r.get::<_, Option<String>>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, String>(3)?,
                r.get::<_, Option<String>>(4)?,
                r.get::<_, Option<f64>>(5)?,
                r.get::<_, Option<String>>(6)?,
            ))
        })?;
        // One row per book and series it's in.
        struct Row {
            name: String,
            id: String,
            title: String,
            authors: Vec<String>,
            cover_path: Option<String>,
            place: crate::series::SeriesPlace,
        }
        let mut all: Vec<Row> = Vec::new();
        for row in rows {
            let (series, id, title, authors, cover_path, index, list) = row?;
            let authors: Vec<String> = serde_json::from_str(&authors).unwrap_or_default();
            let series = series.filter(|s| !s.trim().is_empty());
            let mut places = crate::series::places_of(series.as_deref(), index, list.as_deref());
            if places.is_empty() {
                let Some(name) = series else { continue };
                places.push(crate::series::SeriesPlace { name, number: index, ..Default::default() });
            }
            for place in places {
                all.push(Row { name: place.name.clone(), id: id.clone(), title: title.clone(), authors: authors.clone(), cover_path: cover_path.clone(), place });
            }
        }
        let title_order = |t: &str| t.to_lowercase();
        all.sort_by(|a, b| {
            a.name.to_lowercase().cmp(&b.name.to_lowercase())
                .then_with(|| a.name.cmp(&b.name))
                .then_with(|| match (a.place.order(), b.place.order()) {
                    (Some(x), Some(y)) => x.total_cmp(&y),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => std::cmp::Ordering::Equal,
                })
                .then_with(|| title_order(&a.title).cmp(&title_order(&b.title)))
        });
        let mut out: Vec<SeriesSummary> = Vec::new();
        // For each series: the numbers and titles here, to tell what's missing,
        // and how many of its books each author wrote.
        let mut owned: Vec<(Vec<f64>, Vec<String>)> = Vec::new();
        let mut written: Vec<Vec<(String, u32)>> = Vec::new();
        // The books already in this series: one in it several times (10, 12
        // and 14) counts and shows once, at its first place.
        let mut seen: std::collections::HashSet<String> = std::collections::HashSet::new();
        for Row { name, id, title, authors, cover_path, place } in all {
            if out.last().is_none_or(|last| last.name != name) {
                out.push(SeriesSummary { name, count: 0, authors: Vec::new(), covers: Vec::new(), missing: Vec::new() });
                owned.push(Default::default());
                written.push(Vec::new());
                seen.clear();
            }
            let series = out.last_mut().expect("just pushed");
            let (numbers, titles) = owned.last_mut().expect("pushed with it");
            numbers.extend(place.numbers());
            if !seen.insert(id.clone()) {
                continue;
            }
            titles.push(crate::manage::title_key(&title));
            series.count += 1;
            if let Some(first) = authors.first() {
                let counts = written.last_mut().expect("pushed with it");
                match counts.iter_mut().find(|(a, _)| a == first) {
                    Some((_, n)) => *n += 1,
                    None => counts.push((first.clone(), 1)),
                }
            }
            if series.covers.len() < COVER_STRIP as usize {
                series.covers.push(CoverRef { id, title, authors, cover_path });
            }
        }
        // The series' main author first: who wrote the most of it, and on a
        // tie whoever wrote the earliest book (the counts are in series order).
        for (series, mut counts) in out.iter_mut().zip(written) {
            counts.sort_by_key(|c| std::cmp::Reverse(c.1));
            series.authors = counts.into_iter().map(|(a, _)| a).collect();
        }
        self.fill_with_missing(&mut out, &owned)?;
        Ok(out)
    }

    /// Fills each series' cover strip with books it lacks, from the lists
    /// found online, in series order. Hidden ones are left out.
    fn fill_with_missing(&self, series: &mut [SeriesSummary], owned: &[(Vec<f64>, Vec<String>)]) -> Result<()> {
        let mut statement = self.conn.prepare("SELECT id, books, hidden, owned FROM series_lists")?;
        let lists: std::collections::HashMap<String, (String, String, String)> = statement
            .query_map([], |r| Ok((r.get::<_, String>(0)?, (r.get::<_, String>(1)?, r.get::<_, String>(2)?, r.get::<_, String>(3)?))))?
            .collect::<std::result::Result<_, _>>()?;
        for (summary, (numbers, titles)) in series.iter_mut().zip(owned) {
            let room = (COVER_STRIP as usize).saturating_sub(summary.covers.len());
            let Some((books, hidden, linked)) = lists.get(&crate::series::series_id(&summary.name)).filter(|_| room > 0) else { continue };
            let books = crate::series::merge(vec![serde_json::from_str(books).unwrap_or_default()]);
            let hidden: Vec<String> = serde_json::from_str(hidden).unwrap_or_default();
            // Ones said to be already in the library ("Already in my Archive") aren't missing either.
            let linked: std::collections::BTreeMap<String, String> = serde_json::from_str(linked).unwrap_or_default();
            // Only links to books still in the library (a deleted one is missing again).
            let linked: Vec<String> = linked
                .into_iter()
                .filter(|(_, id)| self.book(id).ok().flatten().is_some())
                .map(|(key, _)| key)
                .collect();
            let hidden: Vec<bool> = books.iter().map(|b| b.marked_in(&hidden, &books) || b.marked_in(&linked, &books)).collect();
            let mut at = 0;
            summary.missing = books
                .into_iter()
                .filter(|_| {
                    at += 1;
                    !hidden[at - 1]
                })
                .filter(|b| !b.position.is_some_and(|p| numbers.iter().any(|n| (n - p).abs() < 1e-6)))
                .filter(|b| !titles.contains(&crate::manage::title_key(&b.title)))
                .take(room)
                .map(|b| MissingCover { title: b.title, cover_url: b.cover_url })
                .collect();
        }
        Ok(())
    }

    /// One collection with its books, in its own order.
    pub fn collection_detail(&self, collection: &CollectionRef) -> Result<CollectionDetail> {
        let members = self.members(collection)?;
        let mut statement = self.conn.prepare(&format!(
            "{BOOK_COLUMNS} {BOOK_FROM} AND {} ORDER BY {}, b.id",
            members.condition, members.order
        ))?;
        let books = statement
            .query_map(params_from_iter(members.values.iter()), book_from_row)?
            .collect::<std::result::Result<_, _>>()?;
        Ok(CollectionDetail {
            collection: match collection {
                CollectionRef::Collection { id } => Some(self.collection(id)?),
                _ => None,
            },
            books,
        })
    }

    pub fn create_collection(&self, input: &CollectionInput) -> Result<CollectionSummary> {
        if input.kind == CollectionKind::Shelf {
            return Err(Error::Unsuitable(
                "only collections and reading lists can be made".into(),
            ));
        }
        let name = clean_text(Some(&input.name), MAX_NAME_CHARS)
            .ok_or_else(|| Error::Unsuitable("give the collection a name".into()))?;
        let id = new_record_id();
        let now = now_utc();
        let (kind, rules) = rules_of(input)?;
        self.conn.execute(
            "INSERT INTO collections (id, name, description, kind, badge, pinned, position, created_at, updated_at, rules)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6,
                     (SELECT COALESCE(MAX(position), 0) + 1 FROM collections), ?7, ?7, ?8)",
            params![
                id,
                name,
                clean_text(input.description.as_deref(), MAX_DESCRIPTION_CHARS),
                kind.as_str(),
                clean_badge(input.badge.as_deref()),
                input.pinned,
                now,
                rules
            ],
        )?;
        self.collection(&id)
    }

    /// Saves changes. A shelf keeps its name and kind; only its badge and pinning change.
    pub fn update_collection(
        &self,
        id: &str,
        input: &CollectionInput,
    ) -> Result<CollectionSummary> {
        let kind = self.collection_kind(id)?;
        let now = now_utc();
        if kind == CollectionKind::Shelf {
            self.conn.execute(
                "UPDATE collections SET badge = ?2, pinned = ?3, updated_at = ?4 WHERE id = ?1",
                params![id, clean_badge(input.badge.as_deref()), input.pinned, now],
            )?;
        } else {
            if input.kind == CollectionKind::Shelf {
                return Err(Error::Unsuitable(
                    "a collection can't become a shelf".into(),
                ));
            }
            let name = clean_text(Some(&input.name), MAX_NAME_CHARS)
                .ok_or_else(|| Error::Unsuitable("give the collection a name".into()))?;
            let (new_kind, rules) = rules_of(input)?;
            self.conn.execute(
                "UPDATE collections SET name = ?2, description = ?3, kind = ?4, badge = ?5, pinned = ?6,
                        updated_at = ?7, rules = ?8
                 WHERE id = ?1",
                params![
                    id,
                    name,
                    clean_text(input.description.as_deref(), MAX_DESCRIPTION_CHARS),
                    new_kind.as_str(),
                    clean_badge(input.badge.as_deref()),
                    input.pinned,
                    now,
                    rules
                ],
            )?;
            if kind != CollectionKind::ReadingList && new_kind == CollectionKind::ReadingList {
                // A new reading list starts in the order the books were added.
                self.renumber(id, None)?;
            }
        }
        self.collection(id)
    }

    /// Deletes a collection (never its books). Kept as a tombstone for sync.
    pub fn delete_collection(&self, id: &str) -> Result<()> {
        if self.collection_kind(id)? == CollectionKind::Shelf {
            return Err(Error::Unsuitable(
                "the built-in shelves can't be deleted".into(),
            ));
        }
        let now = now_utc();
        self.conn.execute(
            "UPDATE collections SET deleted_at = ?2, updated_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        self.forget_unused_pictures()?;
        Ok(())
    }

    /// Uses a gallery picture (`gallery:<name>`) or a book's cover
    /// (`cover:<book id>`), or no picture at all.
    pub fn set_collection_picture(
        &self,
        id: &str,
        picture: Option<&str>,
    ) -> Result<CollectionSummary> {
        self.collection_kind(id)?;
        if let Some(p) = picture {
            let ok = p
                .strip_prefix("gallery:")
                .is_some_and(|g| clean_badge(Some(g)).is_some())
                || p.strip_prefix("cover:")
                    .is_some_and(|b| b.starts_with("sha256:"));
            if !ok {
                return Err(Error::Unsuitable("that picture can't be used".into()));
            }
        }
        self.write_picture(id, picture)
    }

    /// Copies a picture from the computer into TBV and uses it. The copy is
    /// named by its content, so the same picture is only stored once.
    pub fn set_collection_picture_file(
        &self,
        id: &str,
        source: &Path,
    ) -> Result<CollectionSummary> {
        self.collection_kind(id)?;
        let file = self.copy_picture(source)?;
        self.write_picture(id, Some(&format!("picture:{file}")))
    }

    /// Copies a picture into TBV's pictures folder, named by its content, and
    /// gives its file name there.
    pub(crate) fn copy_picture(&self, source: &Path) -> Result<String> {
        let extension = source
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .filter(|e| AVATAR_FORMATS.contains(&e.as_str()))
            .ok_or_else(|| Error::Unsuitable("choose a PNG, JPEG, WebP or GIF picture".into()))?;
        if fs::metadata(source)?.len() > MAX_PICTURE_BYTES {
            return Err(Error::Unsuitable("that picture is over 15 MB".into()));
        }
        let hash = crate::ids::book_id_for_file(source)?;
        let file = format!("{}.{extension}", crate::ids::book_id_hex(&hash));
        fs::create_dir_all(&self.paths.pictures_dir)?;
        let target = self.paths.pictures_dir.join(&file);
        if !target.exists() {
            fs::copy(source, &target)?;
        }
        Ok(file)
    }

    fn write_picture(&self, id: &str, picture: Option<&str>) -> Result<CollectionSummary> {
        self.conn.execute(
            "UPDATE collections SET picture = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, picture, now_utc()],
        )?;
        self.forget_unused_pictures()?;
        self.collection(id)
    }

    /// Removes copied pictures no collection or book being written uses any more.
    pub(crate) fn forget_unused_pictures(&self) -> Result<()> {
        let Ok(entries) = fs::read_dir(&self.paths.pictures_dir) else {
            return Ok(());
        };
        let mut used = self.conn.prepare(
            "SELECT 1 FROM collections WHERE picture = ?1 AND deleted_at IS NULL
             UNION ALL SELECT 1 FROM writing_projects WHERE cover = ?1 AND deleted_at IS NULL
             UNION ALL SELECT 1 FROM sanctum_links WHERE picture = ?1 AND deleted_at IS NULL
             UNION ALL SELECT 1 FROM book_covers WHERE picture = ?1 AND (deleted_at IS NULL OR id LIKE 'orig:%') LIMIT 1",
        )?;
        let small = self.paths.pictures_dir.join(crate::writing::SMALL_COVERS);
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().into_owned();
            if entry.path().is_dir() {
                continue;
            }
            if !used.exists(params![format!("picture:{name}")])? {
                let _ = fs::remove_file(entry.path());
                // And the shelf's smaller copy of it, if it was a cover.
                if let Some(stem) = entry.path().file_stem() {
                    let _ = fs::remove_file(small.join(format!("{}.jpg", stem.to_string_lossy())));
                }
            }
        }
        Ok(())
    }

    /// Puts a deleted book that an import brought back into the Previously
    /// deleted collection, made (or brought back) the first time it's needed.
    /// Its id is the same on every device, so their copies are one collection.
    pub(crate) fn add_to_previously_deleted(&self, book_id: &BookId) -> Result<()> {
        let now = now_utc();
        // Deleted by the person: it comes back empty, not with the books it had then.
        self.conn.execute(
            "UPDATE collection_books SET removed_at = ?2, updated_at = ?2
             WHERE collection_id = ?1 AND removed_at IS NULL
               AND EXISTS (SELECT 1 FROM collections WHERE id = ?1 AND deleted_at IS NOT NULL)",
            params![PREVIOUSLY_DELETED, now],
        )?;
        self.conn.execute(
            "INSERT INTO collections (id, name, description, kind, badge, pinned, position, created_at, updated_at)
             VALUES (?1, 'Previously deleted', ?2, 'collection', 'hourglass', 0,
                     (SELECT COALESCE(MAX(position), 0) + 1 FROM collections), ?3, ?3)
             ON CONFLICT(id) DO UPDATE SET deleted_at = NULL, updated_at = excluded.updated_at
             WHERE collections.deleted_at IS NOT NULL",
            params![
                PREVIOUSLY_DELETED,
                "Books you had deleted that came back with an import. Delete them again, or remove them from here to keep them.",
                now
            ],
        )?;
        if self.collection_rules(PREVIOUSLY_DELETED)?.is_some() {
            return Ok(());
        }
        self.add_to_collection(PREVIOUSLY_DELETED, std::slice::from_ref(book_id))
    }

    /// Adds books to the end of a collection. Books already in it stay put.
    pub fn add_to_collection(&self, id: &str, book_ids: &[BookId]) -> Result<()> {
        if self.collection_kind(id)? == CollectionKind::Shelf {
            return Err(Error::Unsuitable(
                "books join a shelf from their own menu".into(),
            ));
        }
        if self.collection_rules(id)?.is_some() {
            return Err(Error::Unsuitable("this collection fills itself from its rules".into()));
        }
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for book_id in book_ids {
            tx.execute(
                "INSERT INTO collection_books (collection_id, book_id, added_at, updated_at, position)
                 VALUES (?1, ?2, ?3, ?3,
                         (SELECT COALESCE(MAX(position), 0) + 1 FROM collection_books
                          WHERE collection_id = ?1 AND removed_at IS NULL))
                 ON CONFLICT(collection_id, book_id) DO UPDATE SET
                     added_at = CASE WHEN removed_at IS NULL THEN added_at ELSE excluded.added_at END,
                     position = CASE WHEN removed_at IS NULL THEN position ELSE excluded.position END,
                     updated_at = CASE WHEN removed_at IS NULL THEN updated_at ELSE excluded.updated_at END,
                     removed_at = NULL",
                params![id, book_id, now],
            )?;
        }
        tx.execute(
            "UPDATE collections SET updated_at = ?2 WHERE id = ?1",
            params![id, now],
        )?;
        tx.commit()?;
        Ok(())
    }

    /// A collection made by hand with this name (any case), if there is one:
    /// where Import books puts books when an existing name is chosen
    /// (embre, 30 November). Never a shelf, one that fills itself from rules,
    /// or Previously deleted.
    pub fn hand_made_collection_named(&self, name: &str) -> Result<Option<String>> {
        let Some(name) = clean_text(Some(name), MAX_NAME_CHARS) else { return Ok(None) };
        let found: Vec<(String, Option<String>)> = self
            .conn
            .prepare(
                "SELECT id, rules FROM collections
                 WHERE deleted_at IS NULL AND kind <> 'shelf' AND id <> ?2
                   AND name = ?1 COLLATE NOCASE
                 ORDER BY position, id",
            )?
            .query_map(params![name, PREVIOUSLY_DELETED], |r| Ok((r.get(0)?, r.get(1)?)))?
            .collect::<std::result::Result<_, _>>()?;
        Ok(found.into_iter().find(|(_, rules)| rules.is_none()).map(|(id, _)| id))
    }

    /// Makes a new collection by hand, named `name`, for books brought in
    /// together (an import, or a send from Oathkin).
    pub fn new_hand_made_collection(&self, name: &str) -> Result<String> {
        let input = CollectionInput { name: name.to_string(), description: None, kind: CollectionKind::Collection, badge: None, pinned: false, rules: None };
        Ok(self.create_collection(&input)?.id)
    }

    /// Merges `other` into `keep` (embre, 30 November): `keep` gets every book
    /// of `other` after its own, in `other`'s order, and `other` is deleted.
    /// Only collections made by hand: one filled by rules, a shelf or
    /// Previously deleted can't be merged.
    pub fn merge_collections(&self, keep: &str, other: &str) -> Result<CollectionSummary> {
        if keep == other {
            return Err(Error::Unsuitable("choose a different collection to merge into".into()));
        }
        for id in [keep, other] {
            if id == PREVIOUSLY_DELETED || self.collection_kind(id)? == CollectionKind::Shelf {
                return Err(Error::Unsuitable("only collections you made can be merged".into()));
            }
            if self.collection_rules(id)?.is_some() {
                return Err(Error::Unsuitable("a collection that fills itself from its rules can't be merged".into()));
            }
        }
        let books: Vec<BookId> = self
            .conn
            .prepare(
                "SELECT book_id FROM collection_books
                 WHERE collection_id = ?1 AND removed_at IS NULL
                 ORDER BY position, added_at, book_id",
            )?
            .query_map(params![other], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        self.add_to_collection(keep, &books)?;
        self.delete_collection(other)?;
        self.collection(keep)
    }

    /// Takes a book out of a collection. The book stays in the library.
    pub fn remove_from_collection(&self, id: &str, book_id: &str) -> Result<()> {
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        let removed = tx.execute(
            "UPDATE collection_books SET removed_at = ?3, updated_at = ?3
             WHERE collection_id = ?1 AND book_id = ?2 AND removed_at IS NULL",
            params![id, book_id, now],
        )?;
        if removed > 0 {
            tx.execute("UPDATE collections SET updated_at = ?2 WHERE id = ?1", params![id, now])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Moves one of the user's collections to a new place (zero-based) in
    /// "Your order". Shelves keep their own place.
    pub fn move_collection(&self, id: &str, to_index: usize) -> Result<()> {
        let mut ids: Vec<String> = self
            .conn
            .prepare(
                "SELECT id FROM collections WHERE deleted_at IS NULL AND kind != 'shelf'
                 ORDER BY position IS NULL, position, created_at",
            )?
            .query_map([], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        let Some(from) = ids.iter().position(|c| c == id) else {
            return Err(Error::Unsuitable("that collection no longer exists".into()));
        };
        let moving = ids.remove(from);
        ids.insert(to_index.min(ids.len()), moving);
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for (i, id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE collections SET position = ?2, updated_at = ?3
                 WHERE id = ?1 AND (position IS NULL OR position != ?2)",
                params![id, (i + 1) as f64, now],
            )?;
        }
        tx.commit()?;
        Ok(())
    }

    /// Moves a book to a new place (zero-based) in a reading list.
    pub fn move_in_collection(&self, id: &str, book_id: &str, to_index: usize) -> Result<()> {
        self.renumber(id, Some((book_id, to_index)))
    }

    fn renumber(&self, id: &str, moving: Option<(&str, usize)>) -> Result<()> {
        let order = if moving.is_some() {
            "position"
        } else {
            "added_at"
        };
        let mut ids: Vec<String> = self
            .conn
            .prepare(&format!(
                "SELECT book_id FROM collection_books WHERE collection_id = ?1 AND removed_at IS NULL
                 ORDER BY {order} IS NULL, {order}, added_at"
            ))?
            .query_map(params![id], |r| r.get(0))?
            .collect::<std::result::Result<_, _>>()?;
        if let Some((book_id, to)) = moving {
            let Some(from) = ids.iter().position(|b| b == book_id) else {
                return Ok(());
            };
            let book = ids.remove(from);
            // The place is counted among the books that show; members that
            // don't (hidden, say) keep their own places around them, so the
            // book lands where it was dropped (embre's spec, 28 December).
            let shown: HashSet<String> = self
                .conn
                .prepare(&format!(
                    "SELECT cb.book_id FROM collection_books cb JOIN books b ON b.id = cb.book_id
                     WHERE cb.collection_id = ?1 AND cb.removed_at IS NULL AND {}",
                    crate::home::SHOWN
                ))?
                .query_map(params![id], |r| r.get(0))?
                .collect::<std::result::Result<_, _>>()?;
            let shown_at: Vec<usize> = ids.iter().enumerate().filter(|(_, b)| shown.contains(*b)).map(|(i, _)| i).collect();
            let at = match shown_at.get(to) {
                Some(&i) => i,
                // After the last book that shows (or at the end).
                None => shown_at.last().map_or(ids.len(), |&i| i + 1),
            };
            ids.insert(at.min(ids.len()), book);
        }
        let now = now_utc();
        let tx = self.conn.unchecked_transaction()?;
        for (i, book_id) in ids.iter().enumerate() {
            tx.execute(
                "UPDATE collection_books SET position = ?3, updated_at = ?4
                 WHERE collection_id = ?1 AND book_id = ?2 AND (position IS NULL OR position != ?3)",
                params![id, book_id, (i + 1) as f64, now],
            )?;
        }
        if moving.is_some() {
            tx.execute("UPDATE collections SET updated_at = ?2 WHERE id = ?1", params![id, now])?;
        }
        tx.commit()?;
        Ok(())
    }

    /// The user's collections (not shelves) a book is in.
    pub fn collections_for_book(&self, book_id: &str) -> Result<Vec<String>> {
        let mut statement = self.conn.prepare(
            "SELECT c.id FROM collection_books cb JOIN collections c ON c.id = cb.collection_id
             WHERE cb.book_id = ?1 AND cb.removed_at IS NULL AND c.deleted_at IS NULL AND c.kind != 'shelf'",
        )?;
        let rows = statement.query_map(params![book_id], |r| r.get(0))?;
        Ok(rows.collect::<std::result::Result<_, _>>()?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::epub::tests::write_test_epub_with;
    use crate::library::tests::open_temp_library;

    fn add(library: &mut Library, dir: &Path, title: &str, extra: &str) -> String {
        let path = dir.join(format!("{title}.epub"));
        write_test_epub_with(&path, title, "Author", true, extra);
        match library.import_files(&[path]).remove(0) {
            ImportResult::Imported { book_id, .. } => book_id,
            other => panic!("{other:?}"),
        }
    }

    fn input(name: &str, kind: CollectionKind) -> CollectionInput {
        CollectionInput {
            name: name.into(),
            description: Some("  ".into()),
            kind,
            badge: Some("moon".into()),
            pinned: false,
            rules: None,
        }
    }

    #[test]
    fn rules_fill_a_collection_and_keep_up() {
        use crate::rules::{CollectionRules, Rule, RuleField, RuleOp};
        let (dir, mut library) = open_temp_library();
        let mut by = |title: &str, author: &str| {
            let path = dir.path().join(format!("{title}.epub"));
            crate::epub::tests::write_test_epub(&path, title, author, false);
            match library.import_files(&[path]).remove(0) {
                ImportResult::Imported { book_id, .. } => book_id,
                other => panic!("{other:?}"),
            }
        };
        let carmilla = by("Carmilla", "J. Sheridan Le Fanu");
        let silas = by("Uncle Silas", "J. Sheridan Le Fanu");
        by("Dracula", "Bram Stoker");
        let rule = |field, op, value: &str| Rule { field, op, value: value.into() };
        let gothic = library
            .create_collection(&CollectionInput {
                kind: CollectionKind::ReadingList,
                rules: Some(CollectionRules {
                    any: false,
                    rules: vec![rule(RuleField::Author, RuleOp::Contains, "le fanu"), rule(RuleField::Rating, RuleOp::AtLeast, "4")],
                }),
                ..input("Best of Le Fanu", CollectionKind::ReadingList)
            })
            .unwrap();
        assert_eq!(gothic.kind, CollectionKind::Collection, "a collection with rules has no order of its own");
        assert_eq!(gothic.count, 0);

        library.set_rating(&carmilla, Some(5.0)).unwrap();
        library.set_rating(&silas, Some(3.0)).unwrap();
        let detail = library.collection_detail(&CollectionRef::Collection { id: gothic.id.clone() }).unwrap();
        assert_eq!(detail.books.iter().map(|b| b.title.as_str()).collect::<Vec<_>>(), ["Carmilla"]);
        assert!(library.add_to_collection(&gothic.id, std::slice::from_ref(&silas)).is_err());

        // Any one rule, and the person's own % matched as written.
        let either = CollectionRules {
            any: true,
            rules: vec![rule(RuleField::Title, RuleOp::StartsWith, "drac"), rule(RuleField::Title, RuleOp::Is, "uncle silas"), rule(RuleField::Title, RuleOp::Contains, "%")],
        };
        let mut change = input("Either", CollectionKind::Collection);
        change.rules = Some(either);
        assert_eq!(library.update_collection(&gothic.id, &change).unwrap().count, 2);

        // Rules that can't be used are dropped; none left is refused.
        change.rules = Some(CollectionRules { any: false, rules: vec![rule(RuleField::Rating, RuleOp::AtLeast, "lots")] });
        assert!(library.update_collection(&gothic.id, &change).is_err());

        // Back to choosing books by hand.
        change.rules = None;
        let by_hand = library.update_collection(&gothic.id, &change).unwrap();
        assert_eq!((by_hand.count, by_hand.rules), (0, None));
        library.add_to_collection(&gothic.id, &[silas]).unwrap();
    }

    #[test]
    fn books_sent_to_device_go_into_up_next_once() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Alpha", "");
        let b = add(&mut library, dir.path(), "Beta", "");
        library.set_phone_wanted(std::slice::from_ref(&a), true).unwrap();
        library.conn.execute("DELETE FROM device_settings WHERE key = 'once.sentToUpNext'", []).unwrap();
        library.sent_to_device_to_up_next_once().unwrap();
        let up = library.library_page(&LibraryQuery { shelf: Shelf::WantToRead, ..Default::default() }).unwrap();
        assert_eq!(up.books.iter().map(|x| x.id.clone()).collect::<Vec<_>>(), vec![a.clone()]);
        // Only once: a book chosen later stays out.
        library.set_phone_wanted(std::slice::from_ref(&b), true).unwrap();
        library.sent_to_device_to_up_next_once().unwrap();
        assert_eq!(library.library_page(&LibraryQuery { shelf: Shelf::WantToRead, ..Default::default() }).unwrap().total, 1);
    }

    #[test]
    fn shelves_are_built_in_and_follow_the_books() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Alpha", "");
        add(&mut library, dir.path(), "Beta", "");
        library.set_want_to_read(&a, true).unwrap();
        library.set_phone_wanted(std::slice::from_ref(&a), true).unwrap();

        let overview = library.collections_overview().unwrap();
        assert!(overview.pinned.is_empty(), "the shelves show among the smart ones instead");
        let smart = |kind| overview.smart.iter().find(|s| s.kind == kind).unwrap().count;
        assert_eq!(smart(SmartKind::UpNext), 1);
        assert!(overview.smart.iter().all(|s| s.kind != SmartKind::SendToDevice), "Sent to device isn't shown");
        assert_eq!(library.shelf_counts().unwrap().send_to_device, 1);
        let chosen = library.library_page(&LibraryQuery { shelf: Shelf::SendToDevice, ..Default::default() }).unwrap();
        assert_eq!(chosen.books.iter().map(|b| b.id.clone()).collect::<Vec<_>>(), vec![a.clone()]);
        assert!(
            overview.collections.is_empty(),
            "shelves aren't listed as the user's own"
        );
        assert_eq!(library.shelf_counts().unwrap().collections, 0);

        let shelf = CollectionRef::Collection {
            id: "shelf:want_to_read".into(),
        };
        assert!(library.delete_collection("shelf:want_to_read").is_err());
        assert!(library
            .add_to_collection("shelf:want_to_read", std::slice::from_ref(&a))
            .is_err());
        let detail = library.collection_detail(&shelf).unwrap();
        assert_eq!(detail.books.len(), 1);

        // A shelf keeps its name; its badge and pinning can change.
        let changed = library
            .update_collection(
                "shelf:want_to_read",
                &CollectionInput {
                    pinned: false,
                    ..input("Renamed", CollectionKind::Collection)
                },
            )
            .unwrap();
        assert_eq!(changed.name, "Queue Shelf");
        assert_eq!(changed.badge.as_deref(), Some("moon"));
        // Unpinned, it's still there among the smart ones.
        let overview = library.collections_overview().unwrap();
        assert!(overview.pinned.is_empty());
        assert!(overview.smart.iter().any(|s| s.kind == SmartKind::UpNext));
    }

    #[test]
    fn collections_hold_books_and_reading_lists_keep_order() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Alpha", "");
        let b = add(&mut library, dir.path(), "Beta", "");
        let c = add(&mut library, dir.path(), "Gamma", "");

        assert!(library
            .create_collection(&input("  ", CollectionKind::Collection))
            .is_err());
        let list = library
            .create_collection(&input(" Winter list ", CollectionKind::ReadingList))
            .unwrap();
        assert_eq!(list.name, "Winter list");
        assert_eq!(
            list.description, None,
            "a blank description is no description"
        );

        library
            .add_to_collection(&list.id, &[b.clone(), a.clone(), c.clone()])
            .unwrap();
        library
            .add_to_collection(&list.id, std::slice::from_ref(&b))
            .unwrap();
        let reference = CollectionRef::Collection {
            id: list.id.clone(),
        };
        let order = |l: &Library| -> Vec<String> {
            l.collection_detail(&reference)
                .unwrap()
                .books
                .into_iter()
                .map(|b| b.title)
                .collect()
        };
        assert_eq!(order(&library), ["Beta", "Alpha", "Gamma"]);

        library.move_in_collection(&list.id, &c, 0).unwrap();
        assert_eq!(order(&library), ["Gamma", "Beta", "Alpha"]);

        library.remove_from_collection(&list.id, &b).unwrap();
        assert_eq!(order(&library), ["Gamma", "Alpha"]);
        assert_eq!(
            library.collections_for_book(&b).unwrap(),
            Vec::<String>::new()
        );
        assert_eq!(
            library.collections_for_book(&a).unwrap(),
            vec![list.id.clone()]
        );

        // Adding a removed book again puts it at the end.
        library
            .add_to_collection(&list.id, std::slice::from_ref(&b))
            .unwrap();
        assert_eq!(order(&library), ["Gamma", "Alpha", "Beta"]);

        // A hidden member in between: the place counts the books that show,
        // so a dragged book lands where it was dropped, and the hidden one
        // keeps its place (embre's spec, 28 December).
        library.move_in_collection(&list.id, &b, 1).unwrap();
        assert_eq!(order(&library), ["Gamma", "Beta", "Alpha"]);
        library.set_hidden(std::slice::from_ref(&c), true).unwrap();
        assert_eq!(order(&library), ["Beta", "Alpha"]);
        library.move_in_collection(&list.id, &b, 1).unwrap();
        assert_eq!(order(&library), ["Alpha", "Beta"]);
        library.set_hidden(std::slice::from_ref(&c), false).unwrap();
        assert_eq!(order(&library), ["Gamma", "Alpha", "Beta"]);
        assert_eq!(library.collection(&list.id).unwrap().count, 3);

        library.delete_collection(&list.id).unwrap();
        assert!(library
            .collections_overview()
            .unwrap()
            .collections
            .is_empty());
        assert_eq!(
            library
                .collection_detail(&CollectionRef::Smart {
                    smart: SmartKind::Unread
                })
                .unwrap()
                .books
                .len(),
            3
        );
    }

    #[test]
    fn collections_merge_and_are_found_by_name() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Alpha", "");
        let b = add(&mut library, dir.path(), "Beta", "");
        let c = add(&mut library, dir.path(), "Gamma", "");
        let keep = library.new_hand_made_collection("Sea stories").unwrap();
        let other = library.new_hand_made_collection("Sea stories").unwrap();
        assert_ne!(keep, other, "a send from Oathkin always makes a new one");
        assert_eq!(library.hand_made_collection_named(" sea STORIES ").unwrap().as_deref(), Some(keep.as_str()));
        assert_eq!(library.hand_made_collection_named("Nothing").unwrap(), None);
        library.add_to_collection(&keep, &[a.clone(), b.clone()]).unwrap();
        library.add_to_collection(&other, &[c.clone(), b.clone()]).unwrap();

        let merged = library.merge_collections(&keep, &other).unwrap();
        assert_eq!(merged.count, 3, "Beta is in it once");
        let mut titles: Vec<String> = library
            .collection_detail(&CollectionRef::Collection { id: keep.clone() })
            .unwrap()
            .books
            .into_iter()
            .map(|b| b.title)
            .collect();
        titles.sort();
        assert_eq!(titles, ["Alpha", "Beta", "Gamma"]);
        assert!(library.collection(&other).is_err(), "the other one is gone");
        assert!(library.merge_collections(&keep, &keep).is_err());
        assert!(library.merge_collections(&keep, PREVIOUSLY_DELETED).is_err());

        use crate::rules::{CollectionRules, Rule, RuleField, RuleOp};
        let mut ruled = input("By rules", CollectionKind::Collection);
        ruled.rules = Some(CollectionRules { any: false, rules: vec![Rule { field: RuleField::Author, op: RuleOp::Contains, value: "Author".into() }] });
        let ruled = library.create_collection(&ruled).unwrap();
        assert!(library.merge_collections(&keep, &ruled.id).is_err());
        assert_eq!(library.hand_made_collection_named("By rules").unwrap(), None);
    }

    #[test]
    fn collections_can_be_put_in_your_own_order() {
        let (_dir, library) = open_temp_library();
        let names = ["One", "Two", "Three"];
        let ids: Vec<String> = names
            .iter()
            .map(|n| {
                library
                    .create_collection(&input(n, CollectionKind::Collection))
                    .unwrap()
                    .id
            })
            .collect();
        library.move_collection(&ids[2], 0).unwrap();
        library.move_collection(&ids[0], 5).unwrap();
        let order: Vec<String> = library
            .collections_overview()
            .unwrap()
            .collections
            .into_iter()
            .map(|c| c.name)
            .collect();
        assert_eq!(order, ["Three", "Two", "One"]);
        assert!(library.move_collection("shelf:want_to_read", 0).is_err());
    }

    #[test]
    fn series_and_smart_collections_fill_themselves() {
        let (dir, mut library) = open_temp_library();
        let series = r#"<meta name="calibre:series" content="Holmes"/><meta name="calibre:series_index" content="2"/>"#;
        let first = r#"<meta name="calibre:series" content="Holmes"/><meta name="calibre:series_index" content="1"/>"#;
        add(&mut library, dir.path(), "Second", series);
        let one = add(&mut library, dir.path(), "First", first);
        add(&mut library, dir.path(), "Alone", "");
        library.set_status(&one, ReadStatus::InProgress).unwrap();

        let overview = library.collections_overview().unwrap();
        assert_eq!(overview.series.len(), 1);
        assert_eq!(overview.series[0].name, "Holmes");
        assert_eq!(overview.series[0].count, 2);
        let detail = library
            .collection_detail(&CollectionRef::Series {
                name: "Holmes".into(),
            })
            .unwrap();
        assert_eq!(
            detail
                .books
                .iter()
                .map(|b| b.title.as_str())
                .collect::<Vec<_>>(),
            ["First", "Second"]
        );

        let count = |kind| {
            overview
                .smart
                .iter()
                .find(|s| s.kind == kind)
                .unwrap()
                .count
        };
        assert_eq!(
            overview.smart.iter().map(|s| s.kind).collect::<Vec<_>>(),
            SmartKind::ALL,
            "In progress, Up Next, Favourites, Read"
        );
        let recent = CollectionRef::Smart { smart: SmartKind::RecentlyAdded };
        assert_eq!(library.collection_detail(&recent).unwrap().books.len(), 3);
        assert_eq!(count(SmartKind::Read), 0);
        assert_eq!(count(SmartKind::InProgress), 1);
        assert_eq!(count(SmartKind::Favorites), 0);
    }

    #[test]
    fn each_other_device_has_a_smart_compendium_of_the_books_it_holds() {
        let (dir, mut library) = open_temp_library();
        let me = library.device_id().unwrap();
        let both = add(&mut library, dir.path(), "Both", "");
        let phone_only = add(&mut library, dir.path(), "Phone only", "");
        add(&mut library, dir.path(), "Here only", "");
        // TBV's own list of what this device holds keeps up with its files.
        let held_here: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM book_holders WHERE device_id = ?1 AND held = 1", params![me], |r| r.get(0))
            .unwrap();
        assert_eq!(held_here, 3);
        library
            .conn
            .execute_batch(&format!(
                "INSERT INTO devices VALUES ('phone-1', 'iPhone', 'phone', '2026-12-04T00:00:00.000Z');
                 INSERT INTO devices VALUES ('place-1', 'Dropbox', 'place', '2026-12-04T00:00:00.000Z');
                 INSERT INTO devices VALUES ('pc-2', 'Old laptop', 'computer', '2026-12-04T00:00:00.000Z');
                 INSERT INTO book_holders VALUES ('phone-1', '{both}', 1, '2026-12-04T00:00:00.000Z');
                 INSERT INTO book_holders VALUES ('phone-1', '{phone_only}', 1, '2026-12-04T00:00:00.000Z');
                 INSERT INTO book_holders VALUES ('place-1', '{both}', 1, '2026-12-04T00:00:00.000Z');
                 INSERT INTO book_holders VALUES ('pc-2', '{both}', 0, '2026-12-04T00:00:00.000Z');"
            ))
            .unwrap();

        let overview = library.collections_overview().unwrap();
        assert_eq!(overview.devices.len(), 1, "not this device, a sync place, or one holding nothing");
        assert_eq!(overview.devices[0].name, "iPhone");
        assert_eq!(overview.devices[0].count, 2);
        let mut on_phone: Vec<_> = library
            .collection_detail(&CollectionRef::Device { id: "phone-1".into() })
            .unwrap()
            .books
            .into_iter()
            .map(|b| b.title)
            .collect();
        on_phone.sort();
        assert_eq!(on_phone, ["Both", "Phone only"]);

        // Removing a file here takes it off this device's list straight away.
        library.conn.execute("UPDATE local_files SET path = NULL WHERE book_id = ?1", params![both]).unwrap();
        let held_here: i64 = library
            .conn
            .query_row("SELECT COUNT(*) FROM book_holders WHERE device_id = ?1 AND held = 1", params![me], |r| r.get(0))
            .unwrap();
        assert_eq!(held_here, 2);

        // Put back over the path it still had (a file removed outside TBV, then
        // downloaded again), it's on the list again straight away.
        library.conn.execute("UPDATE local_files SET path = 'gone' WHERE book_id = ?1", params![both]).unwrap();
        library.conn.execute("UPDATE book_holders SET held = 0 WHERE book_id = ?1 AND device_id = ?2", params![both, me]).unwrap();
        library.conn.execute("UPDATE local_files SET path = 'back' WHERE book_id = ?1", params![both]).unwrap();
        let held: bool = library
            .conn
            .query_row("SELECT held FROM book_holders WHERE device_id = ?1 AND book_id = ?2", params![me, both], |r| r.get(0))
            .unwrap();
        assert!(held);
    }

    #[test]
    fn downloaded_reads_the_files_until_the_list_has_been_made() {
        let (dir, mut library) = open_temp_library();
        add(&mut library, dir.path(), "Before", "");
        // Something else gave this device its sync id; nothing has made the list yet.
        library.device_id().unwrap();
        let downloaded = |library: &Library| {
            library
                .library_page(&crate::model::LibraryQuery { location: Some(crate::model::Location::OnDevice), ..Default::default() })
                .unwrap()
                .total
        };
        assert_eq!(downloaded(&library), 1);
        library.note_downloads().unwrap();
        assert_eq!(downloaded(&library), 1);
    }

    #[test]
    fn pictures_from_the_gallery_covers_and_the_computer() {
        let (dir, mut library) = open_temp_library();
        let a = add(&mut library, dir.path(), "Alpha", "");
        let c = library
            .create_collection(&input("Mine", CollectionKind::Collection))
            .unwrap();

        assert!(library
            .set_collection_picture(&c.id, Some("https://example.com/x.png"))
            .is_err());
        let g = library
            .set_collection_picture(&c.id, Some("gallery:peaks"))
            .unwrap();
        assert_eq!(g.picture.as_deref(), Some("gallery:peaks"));
        assert_eq!(g.picture_path, None);
        let cover = library
            .set_collection_picture(&c.id, Some(&format!("cover:{a}")))
            .unwrap();
        assert_eq!(
            cover.picture.as_deref(),
            Some(format!("cover:{a}").as_str())
        );

        let source = dir.path().join("Sky.JPG");
        fs::write(&source, b"jpeg bytes").unwrap();
        let p = library.set_collection_picture_file(&c.id, &source).unwrap();
        let path = p.picture_path.clone().unwrap();
        assert!(path.starts_with(library.paths().pictures_dir.to_str().unwrap()));
        assert!(p.picture.unwrap().ends_with(".jpg"));
        assert!(source.exists(), "the original is left alone");

        // Switching away removes the copy nobody uses any more.
        library.set_collection_picture(&c.id, None).unwrap();
        assert!(!Path::new(&path).exists());
    }
}
