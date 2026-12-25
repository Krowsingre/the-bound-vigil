//! Phase 0B (embre, 25 December): putting right a change file that can't be
//! read anywhere. When the device that wrote it finds its own copy broken
//! too, so it can't be written again, the device missing it sends a state
//! list: for every thing it keeps, a short fingerprint of what it is and
//! when it last changed. The writer sends again, with their own times, the
//! things it has newer or the other lacks. The reader keeps the newest of
//! each as always, so nothing changed since on the reader is overwritten.
//! Once the reader has read up to the writer's answer, the gap closes as
//! "state checked". No time windows, no guessing what the file held.

use std::collections::{BTreeMap, HashMap};
use std::io::{Read, Write};

use rusqlite::params;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use super::{Lane, Library, Lock, Remote, SyncEvent, SyncOptions, Tell, KINDS};
use crate::error::{Error, Result};

/// A state list is sent again, if unanswered, after this long.
const RESEND_AFTER_SECS: u64 = 24 * 60 * 60;

/// What a state list holds (gzip-packed JSON in the place).
#[derive(Debug, Serialize, Deserialize)]
pub(crate) struct StateList {
    /// The device that sent it, and the one it's for.
    pub from: String,
    pub to: String,
    pub g: u64,
    /// The writer's change files it's sent for.
    pub gaps: Vec<u64>,
    /// The kinds of thing the sender syncs: only these are compared.
    pub kinds: Vec<String>,
    /// Fingerprint of each thing (kind and key) and when it last changed.
    pub entries: Vec<(String, String)>,
}

/// A state list this device sent, kept until it's answered.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Sent {
    g: u64,
    at: u64,
    gaps: Vec<u64>,
}

/// A state list sent to this device, and whether its answer has gone.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct Answer {
    g: u64,
    pending: bool,
}

/// What a thing is, in 16 hex characters: the first 8 bytes of its kind and key's SHA-256.
pub(crate) fn fingerprint(kind: &str, key: &str) -> String {
    let digest = Sha256::digest(format!("{kind}\u{0}{key}").as_bytes());
    digest[..8].iter().map(|b| format!("{b:02x}")).collect()
}

fn sent_key(lane: Lane, library: &str) -> String {
    format!("{}.state_sent.{library}", lane.cursor_key())
}

/// The last number given to a state list for each writer, kept after the
/// list itself is gone, so a later list never reuses an answered number.
fn numbers_key(lane: Lane, library: &str) -> String {
    format!("{}.state_numbers.{library}", lane.cursor_key())
}

fn answers_key(lane: Lane, library: &str) -> String {
    format!("{}.state_answers.{library}", lane.cursor_key())
}

fn unix_now() -> u64 {
    super::files::unix_now()
}

pub(crate) fn pack(list: &StateList) -> Result<Vec<u8>> {
    let mut out = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    out.write_all(&serde_json::to_vec(list)?)?;
    Ok(out.finish()?)
}

pub(crate) fn unpack(bytes: &[u8]) -> Result<StateList> {
    let mut json = Vec::new();
    flate2::read::GzDecoder::new(bytes).read_to_end(&mut json)?;
    serde_json::from_slice(&json).map_err(|e| Error::Unsuitable(format!("a state list that can't be read: {e}")))
}

impl Library {
    fn kinds_synced(options: &SyncOptions) -> Vec<&'static str> {
        KINDS.iter().filter(|k| options.includes(k.category)).map(|k| k.name).collect()
    }

    /// This device's state list for `to`.
    pub(crate) fn state_list(&self, options: &SyncOptions, from: &str, to: &str, g: u64, gaps: &[u64]) -> Result<StateList> {
        let kinds = Self::kinds_synced(options);
        let mut entries = Vec::new();
        let mut statement = self.conn.prepare("SELECT key, changed_at FROM sync_clock WHERE kind = ?1")?;
        for kind in &kinds {
            let rows = statement.query_map(params![kind], |r| Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?)))?;
            for row in rows {
                let (key, changed_at) = row?;
                entries.push((fingerprint(kind, &key), changed_at));
            }
        }
        Ok(StateList {
            from: from.into(),
            to: to.into(),
            g,
            gaps: gaps.to_vec(),
            kinds: kinds.iter().map(|k| k.to_string()).collect(),
            entries,
        })
    }

    /// Queues again, for `lane`, everything this device has newer than
    /// `list` shows or that `list` lacks, with its own time. How many.
    pub(crate) fn send_again_newer(&self, options: &SyncOptions, lane: Lane, list: &StateList) -> Result<u32> {
        let theirs: HashMap<&str, &str> = list.entries.iter().map(|(f, at)| (f.as_str(), at.as_str())).collect();
        let tx = self.conn.unchecked_transaction()?;
        let mut again = 0u32;
        for kind in Self::kinds_synced(options).into_iter().filter(|k| list.kinds.iter().any(|l| l == k)) {
            let rows: Vec<(String, String)> = tx
                .prepare("SELECT key, changed_at FROM sync_clock WHERE kind = ?1")?
                .query_map(params![kind], |r| Ok((r.get(0)?, r.get(1)?)))?
                .collect::<rusqlite::Result<_>>()?;
            for (key, changed_at) in rows {
                let newer = theirs.get(fingerprint(kind, &key).as_str()).is_none_or(|at| changed_at.as_str() > *at);
                if !newer {
                    continue;
                }
                again += match lane {
                    Lane::Main => tx.execute("UPDATE sync_clock SET pushed = 0 WHERE kind = ?1 AND key = ?2", params![kind, key])?,
                    Lane::Also => tx.execute("DELETE FROM sync_clock_also WHERE kind = ?1 AND key = ?2", params![kind, key])?,
                } as u32;
            }
        }
        tx.commit()?;
        Ok(again)
    }

    /// Closes gaps put right by a state check rather than read whole.
    fn close_gaps_checked(&self, lane: Lane, library: &str, device: &str, batches: &[u64]) -> Result<()> {
        for n in batches {
            self.conn.execute(
                "UPDATE sync_gaps SET state = 'recovered', resolution = 'state checked', resolved_at = ?5, last_checked = strftime('%s','now'), checks = checks + 1
                 WHERE lane = ?1 AND library = ?2 AND device = ?3 AND batch = ?4 AND state = 'open'",
                params![lane.name(), library, device, *n as i64, crate::time::now_utc()],
            )?;
        }
        Ok(())
    }

    /// Takes closed gaps out of the saved sync position, so they're no
    /// longer looked at again or asked for.
    fn forget_in_cursor(&self, lane: Lane, gaps: &[(String, u64)]) -> Result<()> {
        let Some(saved) = self.setting(lane.cursor_key())? else { return Ok(()) };
        let mut cursor: serde_json::Value = serde_json::from_str(&saved).unwrap_or_default();
        let Some(at) = cursor.get("at").and_then(|a| a.as_str()).map(str::to_string) else { return Ok(()) };
        let mut read: BTreeMap<String, u64> = serde_json::from_str(&at).unwrap_or_default();
        for (device, n) in gaps {
            for marker in ["@skipped", "@unreadable", "@checked"] {
                read.remove(&format!("{device}{marker}{n}"));
            }
        }
        cursor["at"] = serde_json::Value::String(serde_json::to_string(&read)?);
        self.put_setting(lane.cursor_key(), Some(&cursor.to_string()))
    }

    fn load<T: for<'de> Deserialize<'de> + Default>(&self, key: &str) -> Result<T> {
        Ok(self.setting(key)?.and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default())
    }

    fn save<T: Serialize>(&self, key: &str, value: &BTreeMap<String, T>) -> Result<()> {
        if value.is_empty() {
            self.put_setting(key, None)
        } else {
            self.put_setting(key, Some(&serde_json::to_string(value)?))
        }
    }
}

/// Both sides of the state check, once a sync's reading is done. `cursor`
/// is the sync position as it now stands.
pub(super) fn after_reading(lock: Lock, tell: Tell, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, library: &str, cursor: &str) -> Result<()> {
    if library.is_empty() {
        return Ok(());
    }
    let me = lock()?.device_id()?;
    let me = me.as_str();
    let labels = remote.device_labels();
    let name = |device: &str| labels.get(device).filter(|l| !l.is_empty()).cloned().unwrap_or_else(|| "another device".into());
    let read: BTreeMap<String, u64> = serde_json::from_str(cursor).unwrap_or_default();

    // Reading side: gaps the writer can't fill from its own copy.
    let open = lock()?.open_gaps(lane, library)?;
    let mut by_writer: BTreeMap<String, Vec<u64>> = BTreeMap::new();
    for (device, n, _) in &open {
        by_writer.entry(device.clone()).or_default().push(*n);
    }
    let mut sent: BTreeMap<String, Sent> = lock()?.load(&sent_key(lane, library))?;
    let mut numbers: BTreeMap<String, u64> = lock()?.load(&numbers_key(lane, library))?;
    let cannot = remote.cannot_rewrite_for_me();
    let answers = remote.state_answers();
    let now = unix_now();
    // A list whose gaps all closed (read whole, or checked) is taken away.
    for (writer, list) in sent.clone() {
        let still: Vec<u64> = list.gaps.iter().copied().filter(|n| by_writer.get(&writer).is_some_and(|l| l.contains(n))).collect();
        let answered = answers.get(&writer).is_some_and(|(g, through)| *g == list.g && read.get(&writer).copied().unwrap_or(0) >= *through);
        if answered && !still.is_empty() {
            let closed: Vec<(String, u64)> = still.iter().map(|n| (writer.clone(), *n)).collect();
            {
                let library_ = lock()?;
                library_.close_gaps_checked(lane, library, &writer, &still)?;
                library_.forget_in_cursor(lane, &closed)?;
            }
            remote.forget_gaps(&closed);
            let files = still.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ");
            tell(SyncEvent::Uploads { lane, note: format!("{} answered this device's state list: change file {files} is put right (state checked)", name(&writer)) });
            if let Some(gaps) = by_writer.get_mut(&writer) {
                gaps.retain(|n| !still.contains(n));
            }
        }
        if answered || still.is_empty() {
            let _ = remote.remove_state_list(&writer, list.g);
            sent.remove(&writer);
        }
    }
    for (writer, gaps) in &by_writer {
        let need: Vec<u64> = gaps.iter().copied().filter(|n| cannot.get(writer).is_some_and(|l| l.contains(n))).collect();
        if need.is_empty() {
            continue;
        }
        let before = sent.get(writer).cloned();
        if before.as_ref().is_some_and(|b| now.saturating_sub(b.at) < RESEND_AFTER_SECS) {
            continue;
        }
        let last = before.as_ref().map(|b| b.g).unwrap_or(0).max(numbers.get(writer).copied().unwrap_or(0));
        // Never below an answer the writer still shows, should this
        // device's own record of numbers have been lost.
        let shown = answers.get(writer).map(|(g, _)| *g).unwrap_or(0);
        let g = last.max(shown) + 1;
        numbers.insert(writer.clone(), g);
        lock()?.save(&numbers_key(lane, library), &numbers)?;
        let list = lock()?.state_list(options, me, writer, g, &need)?;
        let count = list.entries.len();
        remote.write_state_list(writer, g, &pack(&list)?)?;
        if let Some(b) = before {
            let _ = remote.remove_state_list(writer, b.g);
        }
        sent.insert(writer.clone(), Sent { g, at: now, gaps: need.clone() });
        let files = need.iter().map(|n| n.to_string()).collect::<Vec<_>>().join(", ");
        tell(SyncEvent::Uploads {
            lane,
            note: format!("{}'s own copy of change file {files} is broken too: sent it a state list of {count} things, so it can send again what this device lacks", name(writer)),
        });
    }
    lock()?.save(&sent_key(lane, library), &sent)?;

    // Writing side: lists other devices sent this one.
    let mut done: BTreeMap<String, Answer> = lock()?.load(&answers_key(lane, library))?;
    for (reader, g) in remote.state_lists_for_me()? {
        if done.get(&reader).is_some_and(|a| a.g >= g) {
            continue;
        }
        // Not brought down yet: next sync.
        let Some(bytes) = remote.read_state_list(&reader, g)? else { continue };
        let list = match unpack(&bytes) {
            Ok(list) if list.to == me && list.g == g => list,
            Ok(_) => continue,
            Err(e) => {
                tell(SyncEvent::Uploads { lane, note: format!("couldn't read {}'s state list: {e}", name(&reader)) });
                continue;
            }
        };
        let again = lock()?.send_again_newer(options, lane, &list)?;
        tell(SyncEvent::Uploads {
            lane,
            note: format!("{}'s state list ({} things) shows {again} it lacks or has older: sending them again", name(&reader), list.entries.len()),
        });
        done.insert(reader, Answer { g, pending: true });
    }
    lock()?.save(&answers_key(lane, library), &done)
}

/// Once everything queued again has gone, says so in this device's note,
/// with the last change file the answer needs.
pub(super) fn before_note(lock: Lock, remote: &mut dyn Remote, options: &SyncOptions, lane: Lane, library: &str) -> Result<()> {
    if library.is_empty() {
        return Ok(());
    }
    let library_ = lock()?;
    let mut done: BTreeMap<String, Answer> = library_.load(&answers_key(lane, library))?;
    if !done.values().any(|a| a.pending) {
        return Ok(());
    }
    // An answer stops being pending only once this device's note in the
    // place shows it, so a note that failed to be written is tried again.
    let mut changed = false;
    for (reader, answer) in done.iter_mut().filter(|(_, a)| a.pending) {
        if remote.answered_in_note(reader).is_some_and(|g| g >= answer.g) {
            answer.pending = false;
            changed = true;
        }
    }
    if done.values().any(|a| a.pending) && library_.lane_outbox(options, 1, lane)?.is_empty() {
        for (reader, answer) in done.iter().filter(|(_, a)| a.pending) {
            remote.answer_state_list(reader, answer.g);
        }
    }
    if changed {
        library_.save(&answers_key(lane, library), &done)?;
    }
    Ok(())
}
