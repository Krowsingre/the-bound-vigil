//! The profile picture, shown inside the sync circle. It syncs like the
//! rest of the library, so every device signed in to the same library shows
//! the same picture. TBV keeps its own copy of the image; the cloud has it
//! under `pictures/`, next to collection pictures.

use std::fs;
use std::path::{Path, PathBuf};

use rusqlite::{params, OptionalExtension};

use crate::error::{Error, Result};
use crate::ids::new_record_id;
use crate::library::Library;
use crate::model::{Friend, Profile};
use crate::time::now_utc;

pub const AVATAR_FORMATS: &[&str] = &["png", "jpg", "jpeg", "webp", "gif"];
const MAX_AVATAR_BYTES: u64 = 10 * 1024 * 1024;
/// Where early versions kept this device's own picture.
const AVATAR_KEY: &str = "avatar_path";
const ME: &str = "me";
/// Oaths this device asked for, waiting to be accepted (JSON list of Friend).
const PENDING_KEY: &str = "oathkin.pending";

pub const DEVICE_NAME_KEY: &str = "device.name";

/// What kind of device this is ("iPad"), when the app knows better than the
/// system does. Set once at startup.
static DEVICE_KIND: std::sync::OnceLock<String> = std::sync::OnceLock::new();

pub fn set_device_kind(kind: &str) {
    if !kind.trim().is_empty() {
        let _ = DEVICE_KIND.set(kind.trim().to_string());
    }
}

/// A computer's own name, else what kind of device it is.
fn default_device_name() -> String {
    let computer = std::env::var("COMPUTERNAME").or_else(|_| std::env::var("HOSTNAME")).unwrap_or_default();
    let computer = computer.trim();
    if !computer.is_empty() && !cfg!(target_os = "ios") {
        return computer.to_string();
    }
    DEVICE_KIND.get().cloned().unwrap_or_else(|| crate::sync::device_label().to_string())
}

/// A name as typed, kept to one line of sensible length; None when empty.
fn tidy_name(name: &str) -> Option<String> {
    let name = name.split_whitespace().collect::<Vec<_>>().join(" ");
    (!name.is_empty()).then(|| name.chars().take(60).collect())
}

/// Letters and digits that can't be mistaken for each other (no 0/O, 1/I/L).
const CODE_LETTERS: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";

/// "TBV-" and two groups of four, from a random number.
fn new_friend_code() -> String {
    let bytes = uuid::Uuid::new_v4().into_bytes();
    let pick: String = bytes[..8].iter().map(|b| CODE_LETTERS[*b as usize % CODE_LETTERS.len()] as char).collect();
    format!("TBV-{}-{}", &pick[..4], &pick[4..])
}

fn is_friend_code(code: &str) -> bool {
    let parts: Vec<&str> = code.split('-').collect();
    parts.len() == 3 && parts[0] == "TBV" && parts[1..].iter().all(|p| p.len() == 4 && p.bytes().all(|b| CODE_LETTERS.contains(&b)))
}

/// A friend code as typed: any case, with or without "TBV" and dashes.
fn tidy_friend_code(typed: &str) -> Option<String> {
    let letters: String = typed.chars().filter(char::is_ascii_alphanumeric).map(|c| c.to_ascii_uppercase()).collect();
    let letters = if letters.len() == 11 { letters.strip_prefix("TBV")?.to_string() } else { letters };
    let code = (letters.len() == 8).then(|| format!("TBV-{}-{}", &letters[..4], &letters[4..]))?;
    is_friend_code(&code).then_some(code)
}

/// A name TBV gave a picture, safe to use as a file name.
fn is_avatar_name(name: &str) -> bool {
    name.starts_with("avatar-") && !name.contains(['/', '\\']) && !name.contains("..")
}

impl Library {
    /// The picture's file name, if there is one.
    pub(crate) fn avatar_name(&self) -> Result<Option<String>> {
        let name: Option<Option<String>> =
            self.conn.query_row("SELECT avatar FROM profile WHERE id = ?1", params![ME], |r| r.get(0)).optional()?;
        Ok(name.flatten().filter(|n| is_avatar_name(n)))
    }

    fn save_avatar_name(&self, name: Option<&str>) -> Result<()> {
        self.conn.execute(
            "INSERT INTO profile (id, avatar, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET avatar = excluded.avatar, updated_at = excluded.updated_at",
            params![ME, name, now_utc()],
        )?;
        Ok(())
    }

    /// Makes a picture chosen before pictures synced the library's own.
    pub(crate) fn adopt_device_avatar(&self) -> Result<()> {
        let old: Option<String> =
            self.conn.query_row("SELECT value FROM device_settings WHERE key = ?1", params![AVATAR_KEY], |r| r.get(0)).optional()?;
        let Some(old) = old else { return Ok(()) };
        let name = Path::new(&old).file_name().map(|n| n.to_string_lossy().to_string());
        if let Some(name) = name.filter(|n| is_avatar_name(n) && Path::new(&old).exists()) {
            if self.avatar_name()?.is_none() {
                self.save_avatar_name(Some(&name))?;
            }
        }
        self.conn.execute("DELETE FROM device_settings WHERE key = ?1", params![AVATAR_KEY])?;
        Ok(())
    }

    pub fn profile(&self) -> Result<Profile> {
        let path = self.avatar_name()?.map(|n| self.paths.profile_dir.join(n)).filter(|p| p.exists());
        Ok(Profile {
            avatar_path: path.map(|p| p.display().to_string()),
            name: self.account_name()?,
            device_name: self.device_name()?,
            friend_code: Some(self.friend_code()?),
        })
    }

    /// The library's friend code, made the first time it's asked for. It
    /// syncs on its own, apart from the name and picture; when two devices
    /// each made one before syncing, the one made first is kept.
    pub fn friend_code(&self) -> Result<String> {
        let code: Option<String> = self.conn.query_row("SELECT code FROM friend_code WHERE id = ?1", params![ME], |r| r.get(0)).optional()?;
        if let Some(code) = code.filter(|c| is_friend_code(c)) {
            return Ok(code);
        }
        let code = new_friend_code();
        self.conn.execute(
            "INSERT INTO friend_code (id, code, made_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET code = excluded.code, made_at = excluded.made_at",
            params![ME, code, now_utc()],
        )?;
        Ok(code)
    }

    /// The friends saved in Oathkin, by name and then code.
    pub fn friends(&self) -> Result<Vec<Friend>> {
        let mut statement = self.conn.prepare(
            "SELECT code, name, added_at FROM friends WHERE removed_at IS NULL
             ORDER BY COALESCE(NULLIF(name, ''), code) COLLATE NOCASE, code",
        )?;
        let rows = statement.query_map([], |r| Ok(Friend { code: r.get(0)?, name: r.get(1)?, added_at: r.get(2)?, pending: false }))?;
        Ok(rows.collect::<rusqlite::Result<_>>()?)
    }

    /// Saves a friend's code in Oathkin, with what to call them. Saving a
    /// code that's there already changes only the name.
    pub fn save_friend(&self, code: &str, name: &str) -> Result<Vec<Friend>> {
        let code = tidy_friend_code(code).ok_or_else(|| Error::Unsuitable("that isn't a Signet. They look like TBV-7K3Q-9F2M".into()))?;
        if code == self.friend_code()? {
            return Err(Error::Unsuitable("that's your own Signet".into()));
        }
        self.conn.execute(
            "INSERT INTO friends (code, name, added_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(code) DO UPDATE SET name = excluded.name,
               added_at = CASE WHEN removed_at IS NULL THEN added_at ELSE excluded.added_at END, removed_at = NULL",
            params![code, tidy_name(name), now_utc()],
        )?;
        self.friends()
    }

    /// Oathkin and, after them, the oaths this device asked for that wait to be
    /// accepted (embre, 29 November: binding is asked, and both are bound on
    /// acceptance).
    pub fn oathkin(&self) -> Result<Vec<Friend>> {
        let mut all = self.friends()?;
        let bound: std::collections::HashSet<String> = all.iter().map(|f| f.code.clone()).collect();
        all.extend(self.pending_oaths()?.into_iter().filter(|p| !bound.contains(&p.code)));
        Ok(all)
    }

    /// The oaths this device asked for and is waiting on. Kept on this device only.
    pub fn pending_oaths(&self) -> Result<Vec<Friend>> {
        let stored = self.setting(PENDING_KEY)?.unwrap_or_default();
        Ok(serde_json::from_str::<Vec<Friend>>(&stored).unwrap_or_default().into_iter().map(|f| Friend { pending: true, ..f }).collect())
    }

    /// Notes an oath asked of `code`, checking it the way binding does.
    /// Answers the tidied Signet.
    pub fn ask_oath(&self, code: &str, name: &str) -> Result<String> {
        let code = tidy_friend_code(code).ok_or_else(|| Error::Unsuitable("that isn't a Signet. They look like TBV-7K3Q-9F2M".into()))?;
        if code == self.friend_code()? {
            return Err(Error::Unsuitable("that's your own Signet".into()));
        }
        let mut pending: Vec<Friend> = self.pending_oaths()?.into_iter().filter(|p| p.code != code).collect();
        pending.push(Friend { code: code.clone(), name: tidy_name(name), added_at: now_utc(), pending: true });
        self.set_setting(PENDING_KEY, &serde_json::to_string(&pending)?)?;
        Ok(code)
    }

    /// An oath asked of `code` is over: accepted (they're saved in Oathkin, with
    /// the name given when asking, or `their_name`) or declined.
    pub fn settle_oath(&self, code: &str, accepted: bool, their_name: &str) -> Result<Vec<Friend>> {
        let all = self.pending_oaths()?;
        let asked = all.iter().find(|p| p.code == code).cloned();
        let rest: Vec<Friend> = all.into_iter().filter(|p| p.code != code).collect();
        self.set_setting(PENDING_KEY, &serde_json::to_string(&rest)?)?;
        if accepted {
            let name = asked.and_then(|a| a.name).unwrap_or_else(|| their_name.to_string());
            self.save_friend(code, &name)?;
        }
        self.oathkin()
    }

    /// Takes a friend out of Oathkin, on every device.
    pub fn remove_friend(&self, code: &str) -> Result<Vec<Friend>> {
        self.conn.execute("UPDATE friends SET removed_at = ?2 WHERE code = ?1 AND removed_at IS NULL", params![code, now_utc()])?;
        // An oath still waiting goes too.
        let rest: Vec<Friend> = self.pending_oaths()?.into_iter().filter(|p| p.code != code).collect();
        self.set_setting(PENDING_KEY, &serde_json::to_string(&rest)?)?;
        self.oathkin()
    }

    fn account_name(&self) -> Result<Option<String>> {
        let name: Option<Option<String>> = self.conn.query_row("SELECT name FROM profile WHERE id = ?1", params![ME], |r| r.get(0)).optional()?;
        Ok(name.flatten().map(|n| n.trim().to_string()).filter(|n| !n.is_empty()))
    }

    /// The account's name, the same on every device. Empty takes it away.
    pub fn set_account_name(&self, name: &str) -> Result<Profile> {
        let name = tidy_name(name);
        self.conn.execute(
            "INSERT INTO profile (id, name, updated_at) VALUES (?1, ?2, ?3)
             ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
            params![ME, name, now_utc()],
        )?;
        self.profile()
    }

    /// What this device is called. Until it's named: the computer's own name,
    /// or what kind of device it is.
    pub fn device_name(&self) -> Result<String> {
        if let Some(name) = self.setting(DEVICE_NAME_KEY)?.map(|n| n.trim().to_string()).filter(|n| !n.is_empty()) {
            return Ok(name);
        }
        Ok(default_device_name())
    }

    /// Names this device; empty goes back to the name it started with.
    pub fn set_device_name(&self, name: &str) -> Result<Profile> {
        self.set_setting(DEVICE_NAME_KEY, &tidy_name(name).unwrap_or_default())?;
        self.profile()
    }

    /// Copies the picture into TBV's profile folder and uses it from now on.
    pub fn set_avatar(&self, source: &Path) -> Result<Profile> {
        let extension = source
            .extension()
            .map(|e| e.to_string_lossy().to_ascii_lowercase())
            .filter(|e| AVATAR_FORMATS.contains(&e.as_str()))
            .ok_or_else(|| Error::Unsuitable("choose a PNG, JPEG, WebP or GIF picture".into()))?;
        if fs::metadata(source)?.len() > MAX_AVATAR_BYTES {
            return Err(Error::Unsuitable("that picture is over 10 MB".into()));
        }
        fs::create_dir_all(&self.paths.profile_dir)?;
        // A fresh name each time, so the window never shows a stale cached
        // image, and other devices know to fetch the new one.
        let name = format!("avatar-{}.{extension}", new_record_id());
        fs::copy(source, self.paths.profile_dir.join(&name))?;
        self.save_avatar_name(Some(&name))?;
        self.tidy_avatars()?;
        self.profile()
    }

    pub fn clear_avatar(&self) -> Result<Profile> {
        self.save_avatar_name(None)?;
        self.tidy_avatars()?;
        self.profile()
    }

    /// The picture, as (cloud path, file), when another device chose it and it isn't here yet.
    pub(crate) fn avatar_to_fetch(&self) -> Result<Option<(String, PathBuf)>> {
        Ok(self
            .avatar_name()?
            .map(|name| (format!("pictures/{name}"), self.paths.profile_dir.join(name)))
            .filter(|(_, file)| !file.exists()))
    }

    /// Removes pictures no longer in use.
    pub(crate) fn tidy_avatars(&self) -> Result<()> {
        let current = self.avatar_name()?;
        let Ok(entries) = fs::read_dir(&self.paths.profile_dir) else { return Ok(()) };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if is_avatar_name(&name) && current.as_deref() != Some(name.as_str()) {
                let _ = fs::remove_file(entry.path());
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use crate::library::tests::open_temp_library;
    use std::fs;

    #[test]
    fn the_account_and_device_have_names() {
        let (_dir, library) = open_temp_library();
        let start = library.profile().unwrap();
        assert_eq!(start.name, None);
        assert!(!start.device_name.is_empty(), "a device always has a name");
        assert_eq!(library.set_account_name("  embre   K ").unwrap().name.as_deref(), Some("embre K"));
        assert_eq!(library.set_device_name("embre's iPad").unwrap().device_name, "embre's iPad");
        assert_eq!(library.set_device_name(" ").unwrap().device_name, start.device_name);
        assert_eq!(library.set_account_name("").unwrap().name, None);
        // The picture and the name are kept apart.
        let picture = _dir.path().join("me.png");
        fs::write(&picture, b"png").unwrap();
        library.set_account_name("embre").unwrap();
        assert_eq!(library.set_avatar(&picture).unwrap().name.as_deref(), Some("embre"));
    }

    #[test]
    fn the_friend_code_is_made_once_and_kept() {
        let (_dir, library) = open_temp_library();
        let code = library.profile().unwrap().friend_code.unwrap();
        assert!(super::is_friend_code(&code), "{code}");
        assert_eq!(code.len(), "TBV-7K3Q-9F2M".len());
        assert_eq!(library.friend_code().unwrap(), code);
        assert_eq!(library.set_account_name("embre").unwrap().friend_code.as_deref(), Some(code.as_str()));
    }

    #[test]
    fn friends_are_saved_renamed_and_removed() {
        let (_dir, library) = open_temp_library();
        assert!(library.friends().unwrap().is_empty());
        let saved = library.save_friend(" tbv 7k3q 9f2m ", "  Ash ").unwrap();
        assert_eq!(saved.len(), 1);
        assert_eq!(saved[0].code, "TBV-7K3Q-9F2M");
        assert_eq!(saved[0].name.as_deref(), Some("Ash"));
        assert_eq!(library.save_friend("7K3Q9F2M", "Ash Pale").unwrap()[0].name.as_deref(), Some("Ash Pale"), "the same code, renamed");
        assert!(library.save_friend("TBV-0000-0000", "").is_err(), "0 isn't in a code");
        assert!(library.save_friend("hello", "").is_err());
        let own = library.friend_code().unwrap();
        assert!(library.save_friend(&own, "me").is_err(), "not your own");
        assert!(library.remove_friend("TBV-7K3Q-9F2M").unwrap().is_empty());
        assert_eq!(library.save_friend("TBV-7K3Q-9F2M", "").unwrap()[0].name, None, "saved again after removing");
    }

    #[test]
    fn an_oath_waits_until_it_is_accepted_or_declined() {
        let (_dir, library) = open_temp_library();
        assert_eq!(library.ask_oath("tbv 7k3q 9f2m", "Ash").unwrap(), "TBV-7K3Q-9F2M");
        let waiting = library.oathkin().unwrap();
        assert_eq!(waiting.len(), 1);
        assert!(waiting[0].pending);
        assert!(library.friends().unwrap().is_empty(), "not bound until accepted");
        assert!(library.ask_oath(&library.friend_code().unwrap(), "").is_err(), "not your own");
        let bound = library.settle_oath("TBV-7K3Q-9F2M", true, "Ash Pale").unwrap();
        assert_eq!(bound.len(), 1);
        assert!(!bound[0].pending);
        assert_eq!(bound[0].name.as_deref(), Some("Ash"), "the name given when asking is kept");
        library.ask_oath("TBV-2222-3333", "").unwrap();
        assert_eq!(library.settle_oath("TBV-2222-3333", false, "Rook").unwrap().len(), 1, "declined: not saved");
        library.ask_oath("TBV-4444-5555", "").unwrap();
        assert_eq!(library.remove_friend("TBV-4444-5555").unwrap().len(), 1, "a waiting oath can be taken back");
    }

    #[test]
    fn avatar_is_copied_replaced_and_cleared() {
        let (dir, library) = open_temp_library();
        assert_eq!(library.profile().unwrap().avatar_path, None);

        let first = dir.path().join("me.PNG");
        fs::write(&first, b"png bytes").unwrap();
        let set = library.set_avatar(&first).unwrap().avatar_path.unwrap();
        assert!(set.starts_with(library.paths().profile_dir.to_str().unwrap()));
        assert!(set.ends_with(".png"));
        assert!(first.exists(), "the original picture is left alone");

        let second = dir.path().join("me2.jpg");
        fs::write(&second, b"jpg bytes").unwrap();
        let replaced = library.set_avatar(&second).unwrap().avatar_path.unwrap();
        assert!(
            !std::path::Path::new(&set).exists(),
            "the old copy is removed"
        );
        assert_eq!(fs::read(&replaced).unwrap(), b"jpg bytes");

        assert_eq!(library.clear_avatar().unwrap().avatar_path, None);
        assert!(!std::path::Path::new(&replaced).exists());
    }

    #[test]
    fn rejects_files_that_are_not_pictures() {
        let (dir, library) = open_temp_library();
        let text = dir.path().join("notes.txt");
        fs::write(&text, b"hi").unwrap();
        assert!(library.set_avatar(&text).is_err());
        assert_eq!(library.profile().unwrap().avatar_path, None);
    }
}
