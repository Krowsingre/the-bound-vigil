use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex};
use std::time::Duration as StdDuration;

use super::*;
use crate::epub::tests::write_test_epub;
use crate::library::tests::open_temp_library;
use crate::model::{AnnotationInput, AnnotationKind, Availability, CollectionInput, CollectionKind, ReadStatus, ReaderLocator};

/// The cloud, as a shared map. Behaves like the Supabase table: the newer
/// change wins, and every accepted change gets a fresh place in the order.
#[derive(Default)]
struct Cloud {
    records: BTreeMap<(String, String), (i64, Record)>,
    seq: i64,
    files: HashMap<String, Vec<u8>>,
    pushes: u32,
    /// How often the books folder was listed.
    book_lists: u32,
    /// Gives each file's SHA-256, as Google Drive and OneDrive can.
    fingerprints: bool,
}

#[derive(Clone, Default)]
struct FakeRemote(Arc<Mutex<Cloud>>);

impl Remote for FakeRemote {
    fn fingerprint(&mut self, path: &str) -> Result<Option<verify::Fingerprint>> {
        let cloud = self.0.lock().unwrap();
        if !cloud.fingerprints {
            return Ok(None);
        }
        Ok(Some(match cloud.files.get(path) {
            Some(bytes) => {
                use sha2::Digest;
                verify::Fingerprint::Sha256(hex::encode(sha2::Sha256::digest(bytes)))
            }
            None => verify::Fingerprint::Missing,
        }))
    }
    fn push(&mut self, records: &[Record]) -> Result<()> {
        let mut cloud = self.0.lock().unwrap();
        cloud.pushes += 1;
        for r in records {
            let id = (r.kind.clone(), r.key.clone());
            if cloud.records.get(&id).is_some_and(|(_, old)| old.changed_at >= r.changed_at) {
                continue;
            }
            cloud.seq += 1;
            let seq = cloud.seq;
            cloud.records.insert(id, (seq, r.clone()));
        }
        Ok(())
    }

    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        let cloud = self.0.lock().unwrap();
        let from = seq_after(after);
        let mut out: Vec<_> = cloud.records.values().filter(|(s, _)| *s > from).cloned().collect();
        out.sort_by_key(|(s, _)| *s);
        out.truncate(limit);
        Ok(Page::numbered(out, after))
    }

    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        let bytes = fs::read(file)?;
        self.0.lock().unwrap().files.insert(path.to_string(), bytes);
        Ok(())
    }

    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        let Some(bytes) = self.0.lock().unwrap().files.get(path).cloned() else { return Ok(false) };
        fs::write(to, bytes)?;
        Ok(true)
    }

    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        let mut cloud = self.0.lock().unwrap();
        cloud.book_lists += u32::from(folder == "books/");
        Ok(cloud.files.keys().filter_map(|p| p.strip_prefix(folder)).map(str::to_string).collect())
    }

    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        let mut cloud = self.0.lock().unwrap();
        cloud.book_lists += u32::from(folder == "books/");
        Ok(cloud.files.iter().filter_map(|(p, bytes)| Some((p.strip_prefix(folder)?.to_string(), Some(bytes.len() as u64)))).collect())
    }

    fn remove(&mut self, path: &str) -> Result<()> {
        self.0.lock().unwrap().files.remove(path);
        Ok(())
    }
}

struct Device {
    _dir: tempfile::TempDir,
    library: Mutex<Library>,
}

impl Device {
    fn new() -> Self {
        let (dir, library) = open_temp_library();
        Self { _dir: dir, library: Mutex::new(library) }
    }

    fn lib(&self) -> std::sync::MutexGuard<'_, Library> {
        self.library.lock().unwrap()
    }

    fn sync(&self, cloud: &FakeRemote) -> SyncReport {
        sync_once(&self.library, &mut cloud.clone()).unwrap()
    }

    fn set_options(&self, options: serde_json::Value) {
        self.lib().set_setting(APP_SETTINGS, &json!({ "sync": options }).to_string()).unwrap();
    }

    /// A book file that was never imported here, as from another device.
    fn dir_file(&self, name: &str) -> PathBuf {
        let file = self._dir.path().join(name);
        write_test_epub(&file, "Elsewhere", "Someone", true);
        file
    }

    fn import(&self, title: &str) -> String {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join(format!("{title}.epub"));
        write_test_epub(&file, title, "Someone", true);
        match self.lib().import_files(&[file]).remove(0) {
            ImportResult::Imported { book_id, .. } => book_id,
            other => panic!("{other:?}"),
        }
    }
}

use serde_json::json;

/// Timestamps are to the millisecond; make sure two changes don't share one.
fn tick() {
    std::thread::sleep(StdDuration::from_millis(3));
}

fn locator(p: f64) -> ReaderLocator {
    ReaderLocator { cfi: Some(format!("epubcfi(/6/{})", (p * 100.0) as u32)), total_progression: Some(p), ..Default::default() }
}

#[test]
fn omnibus_part_ratings_sync_separately_from_start_and_finished() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Saga.epub");
    crate::epub::tests::write_test_epub_with(&file, "Three Books in One", "Someone", true,
        r#"<meta name="calibre:series" content="Saga 1-3"/>"#);
    let ImportResult::Imported { book_id: id, .. } = a.lib().import_files(&[file]).remove(0) else {
        panic!("the omnibus fixture did not import");
    };
    a.sync(&cloud);
    b.sync(&cloud);
    a.lib().set_omnibus_part_rating(&id, "1", Some(4.75)).unwrap();
    b.lib().set_omnibus_part_start(&id, "1", Some(0.2), "Book One").unwrap();
    b.lib().set_omnibus_part_done(&id, "1", true).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    a.sync(&cloud);
    for device in [&a, &b] {
        let covers = device.lib().book_covers(&id).unwrap();
        let parts = covers.omnibus.unwrap().parts;
        assert_eq!(parts[0].rating, Some(4.75));
        assert_eq!(parts[0].start, Some(0.2));
        assert!(parts[0].done);
        assert_eq!(parts[1].rating, None);
    }
    tick();
    a.lib().set_omnibus_part_rating(&id, "1", None).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    let parts = b.lib().book_covers(&id).unwrap().omnibus.unwrap().parts;
    assert_eq!(parts[0].rating, None);
    assert!(parts[0].done);
}

#[test]
fn a_second_device_receives_the_whole_library() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();

    let book = a.import("Dracula");
    {
        let lib = a.lib();
        lib.set_favorite(&book, true).unwrap();
        lib.set_status(&book, ReadStatus::InProgress).unwrap();
        lib.save_position(&book, &locator(0.4)).unwrap();
        lib.save_annotation(&AnnotationInput {
            id: None,
            book_id: book.clone(),
            kind: AnnotationKind::Highlight,
            excerpt: "Listen to them".into(),
            note: Some("The children of the night".into()),
            color: Some("amber".into()),
            locator: locator(0.3),
        })
        .unwrap();
        lib.save_personal_note(None, Some("To read"), "Carmilla next").unwrap();
        let c = lib
            .create_collection(&CollectionInput {
                name: "Gothic".into(),
                description: None,
                kind: CollectionKind::Collection,
                badge: None,
                pinned: false,
                rules: None,
            })
            .unwrap();
        lib.add_to_collection(&c.id, std::slice::from_ref(&book)).unwrap();
    }

    let sent = a.sync(&cloud);
    assert!(sent.sent >= 6, "{sent:?}");
    assert_eq!(a.lib().sync_overview().unwrap().waiting_to_send, 0);
    let got = b.sync(&cloud);
    assert!(got.received >= 6, "{got:?}");

    let lib = b.lib();
    let there = lib.book(&book).unwrap().expect("the book arrived");
    assert_eq!(there.title, "Dracula");
    assert!(there.favorite);
    assert_eq!(there.status, ReadStatus::InProgress);
    assert_eq!(there.availability, Availability::Cloud, "its file stays on the first device");
    assert!(there.cover_path.is_some(), "but its cover came along");
    assert_eq!(lib.book_annotations(&book).unwrap().len(), 1);
    assert_eq!(lib.notes_page(&Default::default()).unwrap().counts.personal, 1);
    assert_eq!(lib.collections_for_book(&book).unwrap().len(), 1);
    assert_eq!(lib.sync_overview().unwrap().waiting_to_send, 0, "what arrived isn't sent back");
}

#[test]
fn changes_go_both_ways_and_nothing_echoes() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Carmilla");
    a.sync(&cloud);
    b.sync(&cloud);

    tick();
    b.lib().save_position(&book, &locator(0.8)).unwrap();
    assert_eq!(b.sync(&cloud).sent, 1);
    a.sync(&cloud);
    assert_eq!(a.lib().book(&book).unwrap().unwrap().total_progression, Some(0.8));

    let pushes = cloud.0.lock().unwrap().pushes;
    assert_eq!(a.sync(&cloud).sent, 0);
    assert_eq!(b.sync(&cloud).sent, 0);
    assert_eq!(cloud.0.lock().unwrap().pushes, pushes, "a quiet sync sends nothing");
}

#[test]
fn sync_activity_names_each_change() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Warlock");
    a.sync(&cloud);
    b.sync(&cloud);

    tick();
    b.lib().save_position(&book, &locator(0.4)).unwrap();
    let heard = Mutex::new(Vec::new());
    let tell = |event: SyncEvent| {
        if let SyncEvent::Change { direction, what, .. } = event {
            heard.lock().unwrap().push((direction, what));
        }
    };
    let epoch = b.lib().sync_epoch();
    sync_watched(&b.library, Some(&mut cloud.clone()), None, epoch, &tell).unwrap();
    let epoch = a.lib().sync_epoch();
    sync_watched(&a.library, Some(&mut cloud.clone()), None, epoch, &tell).unwrap();
    let heard = heard.into_inner().unwrap();
    assert!(heard.contains(&(Direction::Up, "Reading place: Warlock".to_string())), "{heard:?}");
    assert!(heard.contains(&(Direction::Down, "Reading place: Warlock".to_string())), "{heard:?}");
}

fn conflicting(rule: &str) -> (Device, Device, String) {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Lamps");
    a.sync(&cloud);
    b.set_options(json!({ "conflicts": rule }));
    b.sync(&cloud);

    // B changes first, A later; A's change reaches the cloud first.
    b.lib().save_position(&book, &locator(0.2)).unwrap();
    tick();
    a.lib().save_position(&book, &locator(0.6)).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    a.sync(&cloud);
    (a, b, book)
}

fn progress(device: &Device, book: &str) -> Option<f64> {
    device.lib().book(book).unwrap().unwrap().total_progression
}

#[test]
fn the_most_recent_change_wins_by_default() {
    let (a, b, book) = conflicting("recent");
    assert_eq!(progress(&b, &book), Some(0.6));
    assert_eq!(progress(&a, &book), Some(0.6));
}

#[test]
fn this_devices_or_the_clouds_version_can_be_preferred() {
    let (a, b, book) = conflicting("local");
    assert_eq!(progress(&b, &book), Some(0.2), "B keeps its own");
    assert_eq!(progress(&a, &book), Some(0.2), "and it wins everywhere");

    let (_, b, book) = conflicting("cloud");
    assert_eq!(progress(&b, &book), Some(0.6));
}

#[test]
fn asking_lists_the_conflict_until_it_is_settled() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Lamps");
    a.sync(&cloud);
    b.set_options(json!({ "conflicts": "ask" }));
    b.sync(&cloud);
    b.lib().save_position(&book, &locator(0.2)).unwrap();
    tick();
    a.lib().save_position(&book, &locator(0.6)).unwrap();
    a.sync(&cloud);

    let report = b.sync(&cloud);
    assert_eq!(report.new_conflicts, 1);
    let overview = b.lib().sync_overview().unwrap();
    assert_eq!(overview.status.state, SyncState::Attention);
    let conflict = &overview.conflicts[0];
    assert_eq!(conflict.what, "Reading progress in Lamps");
    assert!(conflict.here.contains("20%") && conflict.cloud.contains("60%"), "{conflict:?}");
    assert_eq!(progress(&b, &book), Some(0.2), "nothing changes until the user chooses");

    b.lib().resolve_sync_conflict(&conflict.kind, &conflict.key, true).unwrap();
    assert_eq!(progress(&b, &book), Some(0.6));
    assert!(b.lib().sync_conflicts().unwrap().is_empty());
}

#[test]
fn a_kind_switched_on_later_catches_up() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.lib().save_personal_note(None, None, "Remember the lamps").unwrap();
    a.sync(&cloud);

    b.set_options(json!({ "notes": false }));
    b.sync(&cloud);
    assert_eq!(b.lib().notes_page(&Default::default()).unwrap().counts.personal, 0);

    b.set_options(json!({ "notes": true }));
    b.sync(&cloud);
    assert_eq!(b.lib().notes_page(&Default::default()).unwrap().counts.personal, 1);

    // A note written while notes are off isn't "waiting", but goes once they're on.
    b.set_options(json!({ "notes": false }));
    b.lib().save_personal_note(None, None, "Kept here for now").unwrap();
    assert_eq!(b.lib().sync_overview().unwrap().waiting_to_send, 0);
    b.set_options(json!({ "notes": true }));
    assert_eq!(b.lib().sync_overview().unwrap().waiting_to_send, 1);
    assert_eq!(b.sync(&cloud).sent, 1);
}

#[test]
fn records_wait_for_what_they_belong_to() {
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Wren");
    a.lib()
        .save_annotation(&AnnotationInput {
            id: None,
            book_id: book.clone(),
            kind: AnnotationKind::Bookmark,
            excerpt: String::new(),
            note: None,
            color: None,
            locator: locator(0.5),
        })
        .unwrap();
    let options = SyncOptions::default();
    let outbox = a.lib().sync_outbox(&options, 100).unwrap();
    let (books, rest): (Vec<_>, Vec<_>) = outbox.into_iter().partition(|r| r.kind == "book");

    b.lib().sync_apply(&rest, &options).unwrap();
    assert!(b.lib().book_annotations(&book).unwrap().is_empty(), "no book yet");
    b.lib().sync_apply(&books, &options).unwrap();
    assert_eq!(b.lib().book_annotations(&book).unwrap().len(), 1, "the bookmark followed its book");
}

#[test]
fn removals_travel_too() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Gone");
    a.lib()
        .conn
        .execute("INSERT INTO metadata_overrides (book_id, field, value, updated_at) VALUES (?1, 'title', 'Renamed', ?2)", params![book, now_utc()])
        .unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    let count = |d: &Device| -> i64 { d.lib().conn.query_row("SELECT COUNT(*) FROM metadata_overrides", [], |r| r.get(0)).unwrap() };
    assert_eq!(count(&b), 1);

    tick();
    a.lib().conn.execute("DELETE FROM metadata_overrides", []).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    assert_eq!(count(&b), 0);
}

#[test]
fn book_files_travel_when_switched_on() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Frankenstein");
    a.sync(&cloud);
    assert!(!cloud.0.lock().unwrap().files.keys().any(|p| p.starts_with("books/")), "off by default");

    a.set_options(json!({ "bookFiles": true }));
    let report = a.sync(&cloud);
    assert_eq!(report.files_sent, 1, "only the book; its cover went already");
    assert_eq!(a.sync(&cloud).files_sent, 0, "and only once");

    b.sync(&cloud);
    assert_eq!(b.lib().book(&book).unwrap().unwrap().availability, Availability::Cloud);
    download_book(&b.library, &mut cloud.clone(), &book).unwrap();
    let lib = b.lib();
    assert_eq!(lib.book(&book).unwrap().unwrap().availability, Availability::Local);
    assert!(lib.book_file(&book).is_ok());
    let leftovers: Vec<_> = fs::read_dir(&lib.paths().books_dir)
        .unwrap()
        .filter_map(|e| e.ok()?.file_name().into_string().ok())
        .filter(|n| n.starts_with('.'))
        .collect();
    assert!(leftovers.is_empty(), "{leftovers:?}");
    let downloaded = lib.book(&book).unwrap().unwrap();
    assert!(downloaded.in_cloud, "a book fetched from the cloud is known to be there");
    lib.remove_download(&book).unwrap();
    assert_eq!(lib.book(&book).unwrap().unwrap().availability, Availability::Cloud);
}

#[test]
fn a_book_missing_from_the_cloud_says_so() {
    let a = Device::new();
    let b = Device::new();
    let cloud = FakeRemote::default();
    let book = a.import("Nowhere");
    a.sync(&cloud);
    b.sync(&cloud);
    let error = download_book(&b.library, &mut cloud.clone(), &book).unwrap_err();
    assert!(error.to_string().contains("Sync book files"), "{error}");
}

#[test]
fn signing_out_and_back_in_sends_everything_again() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.import("Again");
    a.sync(&cloud);
    a.lib().reset_sync("test").unwrap();
    let fresh = FakeRemote::default();
    assert!(a.sync(&fresh).sent >= 1);
    assert_eq!(fresh.0.lock().unwrap().records.len(), cloud.0.lock().unwrap().records.len());
}

/// Against a stand-in for Supabase (auth, the setup script's table and
/// function in a real Postgres, storage). Run with
/// `TBV_SUPABASE_MOCK=http://127.0.0.1:<port> cargo test -- --ignored`.
#[test]
#[ignore = "needs the Supabase stand-in server"]
fn talks_to_supabase() {
    use super::supabase::{self, Supabase};
    let url = std::env::var("TBV_SUPABASE_MOCK").expect("TBV_SUPABASE_MOCK");
    let project = SupabaseProject { url, anon_key: "sb_publishable_test".into() };
    let email = format!("reader-{}@example.com", uuid::Uuid::now_v7());
    assert_eq!(supabase::sign_up(&project, &email, "a long password").unwrap(), None, "asks to confirm the email");
    let wrong = supabase::sign_in(&project, &email, "nope").unwrap_err();
    assert!(wrong.to_string().contains("don't match"), "{wrong}");

    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    let book = a.import("Dracula");
    a.lib().save_personal_note(None, Some("Plan"), "Carmilla next").unwrap();

    let mut to_a = Supabase::new(project.clone(), supabase::sign_in(&project, &email, "a long password").unwrap(), "a".into());
    let sent = sync_once(&a.library, &mut to_a).unwrap();
    assert!(sent.sent >= 2 && sent.files_sent == 2, "{sent:?}");
    assert!(to_a.renewed(), "the stand-in expires the first sign-in; it was renewed");

    let mut to_b = Supabase::new(project.clone(), supabase::sign_in(&project, &email, "a long password").unwrap(), "b".into());
    let got = sync_once(&b.library, &mut to_b).unwrap();
    assert!(got.received >= 2 && got.files_received == 1, "{got:?}");
    {
        let lib = b.lib();
        let there = lib.book(&book).unwrap().unwrap();
        assert_eq!(there.availability, Availability::Cloud);
        assert!(there.cover_path.is_some_and(|c| Path::new(&c).exists()));
        assert_eq!(lib.notes_page(&Default::default()).unwrap().counts.personal, 1);
    }
    download_book(&b.library, &mut to_b, &book).unwrap();
    assert_eq!(b.lib().book(&book).unwrap().unwrap().availability, Availability::Local);

    // Someone else's account sees none of it.
    let other = format!("other-{}@example.com", uuid::Uuid::now_v7());
    supabase::sign_up(&project, &other, "another password").unwrap();
    let c = Device::new();
    let mut to_c = Supabase::new(project.clone(), supabase::sign_in(&project, &other, "another password").unwrap(), "c".into());
    assert_eq!(sync_once(&c.library, &mut to_c).unwrap().received, 0);
    assert!(c.lib().book(&book).unwrap().is_none());
}

#[test]
fn a_shared_folder_carries_a_library_between_devices() {
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "icloud".into(), path: folder.path().display().to_string() };
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    for device in [&a, &b] {
        device.lib().set_sync_provider(&provider).unwrap();
        assert_eq!(device.lib().sync_status().unwrap().state, SyncState::Idle);
    }
    let sync = |device: &Device| {
        let mut cloud = device.lib().connect().unwrap().unwrap();
        sync_once(&device.library, &mut cloud).unwrap()
    };

    let book = a.import("Carmilla");
    a.lib().set_favorite(&book, true).unwrap();
    let sent = sync(&a);
    assert!(sent.sent > 0 && sent.files_sent > 0, "{sent:?}");
    let got = sync(&b);
    assert!(got.received > 0, "{got:?}");
    let there = b.lib().book(&book).unwrap().unwrap();
    assert!(there.favorite);
    assert_eq!(sync(&b).received, 0, "nothing is read twice");

    tick();
    b.lib().set_favorite(&book, false).unwrap();
    sync(&b);
    sync(&a);
    assert!(!a.lib().book(&book).unwrap().unwrap().favorite);

    // The book's file can be fetched by a device that doesn't have it.
    let mut cloud = b.lib().connect().unwrap().unwrap();
    download_book(&b.library, &mut cloud, &book).unwrap();

    // Pointing at another folder starts over there.
    let elsewhere = tempfile::tempdir().unwrap();
    b.lib().set_sync_provider(&Provider::Folder { service: "dropbox".into(), path: elsewhere.path().display().to_string() }).unwrap();
    assert!(sync(&b).sent > 0, "everything is sent to the new place");
    assert_eq!(b.lib().sync_overview().unwrap().provider.service.as_deref(), Some("dropbox"));
}

/// Moves the library elsewhere while its batch is on the way out.
struct SwitchMidPush<'a> {
    inner: super::Cloud,
    library: &'a Mutex<Library>,
    to: Provider,
}

impl Remote for SwitchMidPush<'_> {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.inner.push(records)?;
        self.library.lock().unwrap().set_sync_provider(&self.to)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.inner.pull(after, limit)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        self.inner.upload(path, file)
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.inner.download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.inner.list(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.inner.remove(path)
    }
}

/// Notes where the books are now, and counts those records waiting to go.
fn holdings_news(a: &Device) -> usize {
    a.lib().note_book_holdings().unwrap();
    a.lib().sync_outbox(&SyncOptions::default(), 5000).unwrap().iter().filter(|r| r.kind == "device" || r.kind == "book_holder").count()
}

#[test]
fn switching_mid_run_leaves_everything_for_the_new_place() {
    let old = tempfile::tempdir().unwrap();
    let new = tempfile::tempdir().unwrap();
    let folder = |dir: &tempfile::TempDir| Provider::Folder { service: "custom".into(), path: dir.path().display().to_string() };
    let a = Device::new();
    a.lib().set_sync_provider(&folder(&old)).unwrap();
    a.import("Carmilla");
    a.lib().note_book_holdings().unwrap();
    let waiting = a.lib().sync_outbox(&SyncOptions::default(), 500).unwrap().len();
    assert!(waiting > 0);

    let inner = a.lib().connect().unwrap().unwrap();
    let mut remote = SwitchMidPush { inner, library: &a.library, to: folder(&new) };
    sync_once(&a.library, &mut remote).unwrap();
    assert_eq!(a.lib().sync_outbox(&SyncOptions::default(), 500).unwrap().len(), waiting, "nothing marked sent by the old run");

    let mut cloud = a.lib().connect().unwrap().unwrap();
    assert_eq!(sync_once(&a.library, &mut cloud).unwrap().sent as usize, waiting);
}

#[test]
fn stopping_sync_turns_it_off() {
    let dir = tempfile::tempdir().unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "mega".into(), path: dir.path().display().to_string() }).unwrap();
    a.lib().set_sync_provider(&Provider::Off).unwrap();
    assert_eq!(a.lib().sync_status().unwrap().state, SyncState::Disabled);
    assert!(a.lib().connect().unwrap().is_none());
    assert_eq!(a.lib().sync_overview().unwrap().provider.kind, "off");
}

#[test]
fn details_found_online_and_edits_travel() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Found");
    let found = BTreeMap::from([("publisher".to_string(), "Penguin".to_string()), ("genres".to_string(), r#"["Gothic"]"#.to_string())]);
    a.lib().save_fetched(&book, "google", &found).unwrap();
    a.lib()
        .edit_details(std::slice::from_ref(&book), &[crate::details::DetailChange { field: "series".into(), value: Some("Vigil".into()) }])
        .unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    let details = b.lib().book_details(&book).unwrap();
    let get = |f: &str| details.fields.iter().find(|x| x.field == f).unwrap().clone();
    assert_eq!(get("publisher").fetched.as_deref(), Some("Penguin"));
    assert_eq!(get("publisher").fetched_from.as_deref(), Some("google"));
    assert_eq!(get("series").edited.as_deref(), Some("Vigil"));
    assert_eq!(details.book.genres, vec!["Gothic".to_string()]);

    // Showing the book's own details again reaches the other device too.
    tick();
    a.lib().reset_details(&book, true).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    let details = b.lib().book_details(&book).unwrap();
    assert!(details.fields.iter().all(|f| f.edited.is_none() && f.fetched_from.as_deref() != Some("google")));
}

use super::moving::{self, Destination, MoveReport, MoveRun, MoveScope};
use std::sync::atomic::AtomicBool;

/// Copies a device's library from `from` to `to`, as a move or backup does.
fn copy(device: &Device, from: Option<&FakeRemote>, to: &mut dyn Remote, scope: MoveScope) -> MoveReport {
    let cancel = AtomicBool::new(false);
    let mut old = from.cloned();
    let run = MoveRun { scope, from: old.as_mut().map(|r| r as &mut dyn Remote), to, check: None, cancel: &cancel, progress: &mut |_| {} };
    moving::copy_library(&device.library, run).unwrap()
}

#[test]
fn moving_copies_records_and_files_then_switches_over() {
    let old = FakeRemote::default();
    let new = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    let book = a.import("Dracula");
    a.lib().set_favorite(&book, true).unwrap();
    a.lib().save_personal_note(None, Some("Plan"), "Carmilla next").unwrap();
    a.sync(&old);

    let mut progress = Vec::new();
    let cancel = AtomicBool::new(false);
    let (mut from, mut to) = (old.clone(), new.clone());
    let report = moving::copy_library(
        &a.library,
        MoveRun { scope: MoveScope::All, from: Some(&mut from), to: &mut to, check: None, cancel: &cancel, progress: &mut |p| progress.push(p.clone()) },
    )
    .unwrap();
    let check = report.check.clone().expect("checked");
    assert!(check.passed(), "{check:?}");
    assert_eq!(check.records, check.records_found);
    assert_eq!(check.files, 2, "the book and its cover");
    assert_eq!(new.0.lock().unwrap().records.len(), old.0.lock().unwrap().records.len());
    let mut files: Vec<_> = new.0.lock().unwrap().files.keys().cloned().collect();
    files.sort();
    let hex = book_id_hex(&book).to_string();
    assert!(files[0] == format!("books/{}.epub", &hex[..16]) && files[1].starts_with(&format!("covers/{hex}.")), "{files:?}");
    assert_eq!(progress.last().unwrap().stage, moving::MoveStage::Checking);
    assert!(progress.iter().any(|p| p.total > 0 && p.done == p.total));

    // Switching counts everything there as sent: nothing goes twice.
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "dropbox".into(), path: folder.path().display().to_string() };
    a.lib().adopt_move(&Destination::Files(provider.clone()), &check, MoveScope::All).unwrap();
    assert_eq!(a.lib().sync_provider().unwrap(), provider);
    let news = holdings_news(&a);
    assert_eq!(a.lib().sync_overview().unwrap().waiting_to_send as usize, news);
    let after = a.sync(&new);
    assert_eq!((after.sent as usize, after.files_sent), (news, 0), "only the news that the new place holds the books: {after:?}");
}

#[test]
fn books_only_in_the_cloud_are_carried_across() {
    let old = FakeRemote::default();
    let new = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    let book = a.import("Carmilla");
    a.sync(&old);
    b.set_options(json!({ "bookFiles": true }));
    b.sync(&old);
    assert_eq!(b.lib().book(&book).unwrap().unwrap().availability, Availability::Cloud);

    let report = copy(&b, Some(&old), &mut new.clone(), MoveScope::All);
    assert!(report.check.as_ref().unwrap().passed(), "{report:?}");
    let path = format!("books/{}.epub", crate::ids::cloud_name(&book));
    assert!(new.0.lock().unwrap().files.contains_key(&path));
    assert_eq!(new.0.lock().unwrap().files.get(&path), old.0.lock().unwrap().files.get(&path), "the same bytes");
    assert_eq!(b.lib().book(&book).unwrap().unwrap().availability, Availability::Cloud, "still not kept on this device");
    let leftovers: Vec<_> = fs::read_dir(&b.lib().paths().books_dir).unwrap().filter_map(|e| e.ok()).map(|e| e.file_name()).collect();
    assert!(leftovers.is_empty(), "the temporary copy is gone: {leftovers:?}");
}

/// A service that quietly loses book files.
struct LosesBooks(FakeRemote);

impl Remote for LosesBooks {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.0.push(records)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.0.pull(after, limit)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        if path.starts_with("books/") {
            return Ok(());
        }
        self.0.upload(path, file)
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.0.download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.0.list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        self.0.list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.0.remove(path)
    }
}

#[test]
fn the_check_finds_a_missing_file_and_a_second_try_fills_it() {
    let old = FakeRemote::default();
    let new = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    a.import("Frankenstein");
    a.sync(&old);

    let report = copy(&a, Some(&old), &mut LosesBooks(new.clone()), MoveScope::All);
    let check = report.check.unwrap();
    assert!(!check.passed());
    assert_eq!(check.missing, ["The book file of Frankenstein"]);
    assert_eq!((check.files, check.files_found), (2, 1));
    assert_eq!(check.records, check.records_found, "the records all went");

    // Trying again copies only what's missing.
    let again = copy(&a, Some(&old), &mut new.clone(), MoveScope::All);
    assert!(again.check.unwrap().passed());
    assert_eq!((again.records_copied, again.files_copied), (0, 1));
}

#[test]
fn running_again_skips_what_is_already_there() {
    let old = FakeRemote::default();
    let new = FakeRemote::default();
    let a = Device::new();
    a.import("Wren");
    a.lib().save_personal_note(None, None, "Lamps").unwrap();
    a.sync(&old);

    let first = copy(&a, Some(&old), &mut new.clone(), MoveScope::All);
    assert!(first.records_copied > 0 && first.files_copied == 2, "{first:?}");
    let pushes = new.0.lock().unwrap().pushes;
    let second = copy(&a, Some(&old), &mut new.clone(), MoveScope::All);
    assert_eq!((second.records_copied, second.files_copied), (0, 0));
    assert_eq!(second.already_there, first.records_copied + first.files_copied);
    assert!(second.check.unwrap().passed());
    assert_eq!(new.0.lock().unwrap().pushes, pushes, "nothing sent the second time");

    // A change made since goes on the next try.
    tick();
    a.lib().save_personal_note(None, None, "More lamps").unwrap();
    assert_eq!(copy(&a, Some(&old), &mut new.clone(), MoveScope::All).records_copied, 1);
}

#[test]
fn text_only_leaves_audiobooks_behind() {
    let new = FakeRemote::default();
    let a = Device::new();
    let book = a.import("Dracula");
    let audio = a.import("Dracula, read aloud");
    a.lib().conn.execute("UPDATE books SET format = 'm4b' WHERE id = ?1", params![audio]).unwrap();
    a.lib().set_favorite(&audio, true).unwrap();
    a.lib().save_personal_note(None, None, "Not about a book").unwrap();

    let report = copy(&a, None, &mut new.clone(), MoveScope::Text);
    assert!(report.check.unwrap().passed());
    {
        let cloud = new.0.lock().unwrap();
        let about = |id: &str| cloud.records.values().any(|(_, r)| r.key.contains(id));
        assert!(about(&book));
        assert!(!about(&audio), "nothing about the audiobook went");
        assert!(cloud.records.values().any(|(_, r)| r.kind == "personal_note"), "notes not about a book still go");
        let files: Vec<_> = cloud.files.keys().collect();
        assert!(files.iter().all(|f| !f.contains(crate::ids::cloud_name(&audio))), "{files:?}");
        assert!(files.iter().any(|f| f.contains(crate::ids::cloud_name(&book))));
    }

    // Moving there turns off sending audiobook files, so the first sync doesn't send them anyway.
    let before = a.lib().sync_options().unwrap();
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "dropbox".into(), path: folder.path().display().to_string() };
    let check = copy(&a, None, &mut new.clone(), MoveScope::Text).check.unwrap();
    a.lib().adopt_move(&Destination::Files(provider), &check, MoveScope::Text).unwrap();
    let after = a.lib().sync_options().unwrap();
    assert!(!after.audio_files);
    assert_eq!((after.book_files, after.notes), (before.book_files, before.notes));

    // And Audio only takes just the audiobook.
    let audio_only = FakeRemote::default();
    copy(&a, None, &mut audio_only.clone(), MoveScope::Audio);
    let cloud = audio_only.0.lock().unwrap();
    let books: Vec<_> = cloud.records.values().filter(|(_, r)| r.kind == "book").map(|(_, r)| r.key.clone()).collect();
    assert_eq!(books, [json!([audio]).to_string()]);
}

#[test]
fn stopping_part_way_leaves_the_rest_for_next_time() {
    let new = FakeRemote::default();
    let a = Device::new();
    a.import("Halfway");
    let cancel = AtomicBool::new(true);
    let mut to = new.clone();
    let run = MoveRun { scope: MoveScope::All, from: None, to: &mut to, check: None, cancel: &cancel, progress: &mut |_| {} };
    let report = moving::copy_library(&a.library, run).unwrap();
    assert!(report.cancelled && report.check.is_none());
    assert!(new.0.lock().unwrap().records.is_empty());
}

#[test]
fn a_folder_is_read_back_as_another_device_would() {
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "custom".into(), path: folder.path().display().to_string() };
    let a = Device::new();
    a.import("Shelved");
    let device = a.lib().device_id().unwrap();
    let mut to = open_files(&provider, device).unwrap().0;
    let mut reader = open_files(&provider, "check".into()).unwrap().0;
    let cancel = AtomicBool::new(false);
    let run = MoveRun { scope: MoveScope::All, from: None, to: &mut to, check: Some(&mut reader), cancel: &cancel, progress: &mut |_| {} };
    let check = moving::copy_library(&a.library, run).unwrap().check.unwrap();
    assert!(check.passed() && check.records > 0 && check.files == 2, "the book and its cover: {check:?}");
}

#[test]
fn a_migration_after_a_backup_only_copies_whats_new() {
    let old = FakeRemote::default();
    let backup = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    a.import("Dracula");
    a.import("Carmilla");
    a.sync(&old);

    // A backup leaves the new place holding everything, and nothing else behind.
    let first = copy(&a, Some(&old), &mut backup.clone(), MoveScope::All);
    assert!(first.check.unwrap().passed());
    assert_eq!(first.files_copied, 4, "two books and their covers");

    // Migrating there later finds it all already there.
    let pushes = backup.0.lock().unwrap().pushes;
    let migrate = copy(&a, Some(&old), &mut backup.clone(), MoveScope::All);
    assert_eq!((migrate.records_copied, migrate.files_copied), (0, 0), "{migrate:?}");
    assert_eq!(migrate.already_there, first.records_copied + first.files_copied);
    assert_eq!(backup.0.lock().unwrap().pushes, pushes);
    let check = migrate.check.unwrap();
    assert!(check.passed());
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "mega".into(), path: folder.path().display().to_string() };
    a.lib().adopt_move(&Destination::Files(provider), &check, MoveScope::All).unwrap();
    let news = holdings_news(&a);
    let after = a.sync(&backup);
    assert_eq!((after.sent as usize, after.files_sent), (news, 0), "and sync doesn't send them again, only where they now are");
}

/// Moving to the Supabase stand-in, from a device that has only some of its
/// books' files. Run with `TBV_SUPABASE_MOCK=http://127.0.0.1:<port> cargo test -- --ignored`.
#[test]
#[ignore = "needs the Supabase stand-in server"]
fn moves_to_supabase() {
    use super::supabase::{self, Supabase};
    let url = std::env::var("TBV_SUPABASE_MOCK").expect("TBV_SUPABASE_MOCK");
    let project = SupabaseProject { url, anon_key: "sb_publishable_test".into() };
    let old = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    b.set_options(json!({ "bookFiles": true }));
    let cloud_only = a.import("Dracula");
    a.sync(&old);
    b.sync(&old);
    b.import("Carmilla");
    b.lib().save_personal_note(None, Some("Plan"), "Move it all").unwrap();

    let session = supabase::sign_in(&project, "reader@example.com", "a long password").unwrap();
    let mut to = Supabase::new(project.clone(), session.clone(), "b".into());
    let report = copy(&b, Some(&old), &mut to, MoveScope::All);
    let check = report.check.clone().unwrap();
    assert!(check.passed(), "{report:?}");
    assert_eq!(check.files, 4, "two books and two covers");
    let mut back = Supabase::new(project.clone(), session.clone(), "c".into());
    assert!(back.list("books/").unwrap().contains(&format!("{}.epub", crate::ids::cloud_name(&cloud_only))));
    let again = copy(&b, Some(&old), &mut to, MoveScope::All);
    assert_eq!((again.records_copied, again.files_copied), (0, 0), "{again:?}");
    b.lib().adopt_move(&Destination::Supabase { project, session }, &check, MoveScope::All).unwrap();
    assert_eq!(b.lib().sync_provider().unwrap(), Provider::Supabase);
    assert_eq!(b.lib().sync_overview().unwrap().waiting_to_send, 0);
}

#[test]
fn a_sync_lists_the_books_folder_once() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    a.import("Carmilla");
    a.import("Dracula");
    let report = a.sync(&cloud);
    assert_eq!(report.files_sent, 4, "two books and their covers");
    assert_eq!(cloud.0.lock().unwrap().book_lists, 1, "sending and the inventory share one listing");
    // The listing kept up to date: the inventory saw both books just sent.
    let listed: i64 = a.lib().conn.query_row("SELECT COUNT(*) FROM sync_inventory WHERE path LIKE 'books/%'", [], |r| r.get(0)).unwrap();
    assert_eq!(listed, 2);
}

#[test]
fn deleting_erases_the_cloud_file_and_nothing_else() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    b.set_options(json!({ "bookFiles": true }));
    let kept = a.import("Carmilla");
    let gone = a.import("Dracula");
    a.sync(&cloud);
    let has = |book: &str| cloud.0.lock().unwrap().files.keys().any(|p| p.contains(crate::ids::cloud_name(book)));
    assert!(has(&kept) && has(&gone));

    a.lib().delete_book(&gone).unwrap();
    a.sync(&cloud);
    assert!(has(&kept), "another book's file stays in the cloud");
    assert!(!has(&gone), "a deleted book's file and cover are erased");
    assert!(a.lib().setting(super::ERASE).unwrap().is_none(), "nothing left to erase");

    b.sync(&cloud);
    assert!(b.lib().book(&kept).unwrap().is_some() && b.lib().book(&gone).unwrap().is_none(), "a deleted book leaves every device");
}

/// A place that can't be reached.
struct Unreachable;

impl Remote for Unreachable {
    fn push(&mut self, _: &[Record]) -> Result<()> {
        Err(Error::Offline("no connection".into()))
    }
    fn pull(&mut self, _: &str, _: usize) -> Result<Page> {
        Err(Error::Offline("no connection".into()))
    }
    fn upload(&mut self, _: &str, _: &Path) -> Result<()> {
        Err(Error::Offline("no connection".into()))
    }
    fn download(&mut self, _: &str, _: &Path) -> Result<bool> {
        Err(Error::Offline("no connection".into()))
    }
    fn list(&mut self, _: &str) -> Result<Vec<String>> {
        Err(Error::Offline("no connection".into()))
    }
    fn remove(&mut self, _: &str) -> Result<()> {
        Err(Error::Offline("no connection".into()))
    }
}

impl Device {
    /// Syncs with a first place and a second one, as a PC with iCloud and Supabase would.
    fn sync_both(&self, main: &FakeRemote, also: &FakeRemote) -> SyncReport {
        let epoch = self.lib().sync_epoch();
        sync_both_since(&self.library, &mut main.clone(), Some(&mut also.clone()), epoch).unwrap()
    }

    fn add_second_place(&self) {
        let also = Provider::Folder { service: "icloud".into(), path: "/nowhere/iCloudDrive".into() };
        self.lib().set_sync_also(Some(&also)).unwrap();
    }
}

#[test]
fn a_second_place_passes_changes_both_ways() {
    let icloud = FakeRemote::default();
    let supabase = FakeRemote::default();
    let pc = Device::new();
    let phone = Device::new();
    let laptop = Device::new();
    pc.add_second_place();

    let book = pc.import("Dracula");
    pc.sync_both(&icloud, &supabase);
    phone.sync(&supabase);
    laptop.sync(&icloud);
    assert!(phone.lib().book(&book).unwrap().is_some(), "the phone sees the PC's book through Supabase");
    assert!(laptop.lib().book(&book).unwrap().is_some(), "the laptop sees it through iCloud");

    tick();
    phone.lib().save_position(&book, &locator(0.6)).unwrap();
    phone.sync(&supabase);
    pc.sync_both(&icloud, &supabase);
    assert_eq!(pc.lib().book(&book).unwrap().unwrap().total_progression, Some(0.6));
    laptop.sync(&icloud);
    assert_eq!(laptop.lib().book(&book).unwrap().unwrap().total_progression, Some(0.6), "passed on to iCloud in the same run");

    tick();
    laptop.lib().save_position(&book, &locator(0.9)).unwrap();
    laptop.sync(&icloud);
    pc.sync_both(&icloud, &supabase);
    phone.sync(&supabase);
    assert_eq!(phone.lib().book(&book).unwrap().unwrap().total_progression, Some(0.9), "and the other way");

    let report = pc.sync_both(&icloud, &supabase);
    assert_eq!(report.sent, 0, "a quiet run sends nothing to either place");
    let overview = pc.lib().sync_overview().unwrap();
    assert_eq!(overview.waiting_to_send, 0);
    assert_eq!(overview.also.unwrap().waiting_to_send, 0);
}

#[test]
fn each_place_has_its_own_file_switches() {
    let icloud = FakeRemote::default();
    let supabase = FakeRemote::default();
    let pc = Device::new();
    pc.add_second_place();
    pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": false }));
    let book = pc.import("Carmilla");
    pc.sync_both(&icloud, &supabase);
    let books = |cloud: &FakeRemote| cloud.0.lock().unwrap().files.keys().filter(|p| p.starts_with("books/")).count();
    let covers = |cloud: &FakeRemote| cloud.0.lock().unwrap().files.keys().filter(|p| p.starts_with("covers/")).count();
    assert_eq!((books(&icloud), books(&supabase)), (1, 0));
    assert_eq!((covers(&icloud), covers(&supabase)), (1, 1), "covers go to both");

    pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": true }));
    assert_eq!(pc.sync_both(&icloud, &supabase).files_sent, 1, "only the second place needed it");

    // A file in either place is enough to remove this device's copy, and to get it back.
    check_copies(&pc, icloud.clone(), Some(Box::new(supabase.clone())));
    pc.lib().remove_download(&book).unwrap();
    icloud.0.lock().unwrap().files.clear();
    let mut first = icloud.clone();
    assert!(!download_book_from(&pc.library, &mut first, &book, Lane::Main).unwrap());
    assert!(download_book_from(&pc.library, &mut supabase.clone(), &book, Lane::Also).unwrap());
    assert_eq!(pc.lib().book(&book).unwrap().unwrap().availability, Availability::Local);
}

/// A place whose book uploads wait until the other place has started one too.
/// Run one after the other, the first would wait in vain.
struct WaitsForTheOther(FakeRemote, Arc<std::sync::atomic::AtomicU32>);

impl Remote for WaitsForTheOther {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.0.push(records)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.0.pull(after, limit)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        if path.starts_with("books/") {
            self.1.fetch_add(1, Ordering::SeqCst);
            let until = std::time::Instant::now() + StdDuration::from_secs(5);
            while self.1.load(Ordering::SeqCst) < 2 {
                if std::time::Instant::now() > until {
                    return Err(Error::Cloud("the other place never started".into()));
                }
                std::thread::sleep(StdDuration::from_millis(5));
            }
        }
        self.0.upload(path, file)
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.0.download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.0.list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        self.0.list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.0.remove(path)
    }
}

#[test]
fn both_places_upload_at_the_same_time() {
    let (icloud, supabase) = (FakeRemote::default(), FakeRemote::default());
    let pc = Device::new();
    pc.add_second_place();
    pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": true }));
    pc.import("Dracula");
    let started = Arc::new(std::sync::atomic::AtomicU32::new(0));
    let epoch = pc.lib().sync_epoch();
    let report = sync_both_since(
        &pc.library,
        &mut WaitsForTheOther(icloud.clone(), started.clone()),
        Some(&mut WaitsForTheOther(supabase.clone(), started)),
        epoch,
    )
    .unwrap();
    assert_eq!(report.files_sent, 4, "a book and a cover to each place");
    for cloud in [&icloud, &supabase] {
        assert!(cloud.0.lock().unwrap().files.keys().any(|p| p.starts_with("books/")));
    }
}

#[test]
fn one_place_failing_leaves_the_other_working() {
    let supabase = FakeRemote::default();
    let pc = Device::new();
    pc.add_second_place();
    let book = pc.import("Frankenstein");
    let epoch = pc.lib().sync_epoch();
    let outcome = sync_both_since(&pc.library, &mut Unreachable, Some(&mut supabase.clone()), epoch);
    assert!(matches!(outcome, Err(Error::Offline(_))));
    assert!(supabase.0.lock().unwrap().records.keys().any(|(k, key)| k == "book" && key.contains(&book)));
    let overview = pc.lib().sync_overview().unwrap();
    assert!(overview.last_error.is_some(), "the first place's trouble is noted");
    let also = overview.also.unwrap();
    assert!(also.last_error.is_none() && also.last_success_at.is_some());
    assert!(overview.waiting_to_send > 0, "and its changes wait for it");
}

#[test]
fn deleting_erases_from_both_places() {
    let icloud = FakeRemote::default();
    let supabase = FakeRemote::default();
    let pc = Device::new();
    pc.add_second_place();
    pc.set_options(json!({ "bookFiles": true }));
    let book = pc.import("Gone");
    pc.sync_both(&icloud, &supabase);
    let has = |cloud: &FakeRemote| cloud.0.lock().unwrap().files.keys().any(|p| p.contains(crate::ids::cloud_name(&book)));
    assert!(has(&icloud) && has(&supabase));
    pc.lib().delete_book(&book).unwrap();
    pc.sync_both(&icloud, &supabase);
    assert!(!has(&icloud) && !has(&supabase));
}

#[test]
fn the_second_place_must_be_somewhere_else() {
    let pc = Device::new();
    let folder = Provider::Folder { service: "icloud".into(), path: "/nowhere/iCloudDrive".into() };
    pc.lib().set_sync_provider(&folder).unwrap();
    assert!(pc.lib().set_sync_also(Some(&folder)).is_err());
    pc.lib().set_sync_also(Some(&Provider::Supabase)).unwrap();
    assert_eq!(pc.lib().sync_also().unwrap(), Some(Provider::Supabase));
    pc.lib().set_sync_provider(&Provider::Supabase).unwrap();
    assert_eq!(pc.lib().sync_also().unwrap(), None, "moving the first sync there leaves one place");
}

#[test]
fn the_profile_picture_follows_the_library() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let dir = tempfile::tempdir().unwrap();
    let picture = dir.path().join("me.png");
    fs::write(&picture, b"png bytes").unwrap();
    a.lib().set_avatar(&picture).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    let shown = b.lib().profile().unwrap().avatar_path.expect("the picture arrives");
    assert_eq!(fs::read(&shown).unwrap(), b"png bytes");

    tick();
    b.lib().clear_avatar().unwrap();
    b.sync(&cloud);
    a.sync(&cloud);
    assert_eq!(a.lib().profile().unwrap().avatar_path, None, "taking it away travels too");
}

#[test]
fn a_new_device_keeps_the_name_and_the_first_friend_code() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.lib().set_account_name("embre").unwrap();
    let first = a.lib().friend_code().unwrap();
    a.sync(&cloud);

    // A new device opens Profile before it has synced.
    tick();
    let b = Device::new();
    let early = b.lib().profile().unwrap();
    assert_eq!(early.name, None);
    assert_ne!(early.friend_code.as_deref(), Some(first.as_str()));
    b.sync(&cloud);
    a.sync(&cloud);
    for device in [&a, &b] {
        let profile = device.lib().profile().unwrap();
        assert_eq!(profile.name.as_deref(), Some("embre"), "the name isn't wiped");
        assert_eq!(profile.friend_code.as_deref(), Some(first.as_str()), "the code made first is kept");
    }
}

#[test]
fn the_second_place_syncs_when_the_first_cannot_be_opened() {
    let supabase = FakeRemote::default();
    let pc = Device::new();
    pc.add_second_place();
    let book = pc.import("Alone");
    let epoch = pc.lib().sync_epoch();
    sync_lanes_since(&pc.library, None, Some(&mut supabase.clone()), epoch).unwrap();
    assert!(supabase.0.lock().unwrap().records.keys().any(|(k, key)| k == "book" && key.contains(&book)));
}

#[test]
fn starting_the_first_place_over_keeps_the_seconds_conflicts() {
    let pc = Device::new();
    pc.add_second_place();
    pc.lib()
        .conn
        .execute_batch("INSERT INTO sync_conflicts (kind, key, remote, found_at, lane) VALUES ('book', '[\"x\"]', '{}', 'now', 'also')")
        .unwrap();
    pc.lib().reset_sync("test").unwrap();
    let left: i64 = pc.lib().conn.query_row("SELECT COUNT(*) FROM sync_conflicts", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 1);
}

#[test]
fn a_run_says_what_it_is_doing() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    let book = a.import("Dracula");
    let heard = Mutex::new(Vec::new());
    let tell = |e: SyncEvent| heard.lock().unwrap().push(e);
    let epoch = a.lib().sync_epoch();
    sync_watched(&a.library, Some(&mut cloud.clone()), None, epoch, &tell).unwrap();
    let heard = heard.into_inner().unwrap();
    assert!(heard.contains(&SyncEvent::Step { lane: Lane::Main, step: SyncStep::Sending }));
    let sent: Vec<_> = heard
        .iter()
        .filter_map(|e| match e {
            SyncEvent::File { direction: Direction::Up, what, done: true, problem: None, .. } => Some(what.clone()),
            _ => None,
        })
        .collect();
    assert!(sent.contains(&"Dracula".to_string()) && sent.contains(&"The cover of Dracula".to_string()), "{sent:?}");
    assert_eq!(heard.last(), Some(&SyncEvent::Finished { lane: Lane::Main, problem: None }));

    let heard = Mutex::new(Vec::new());
    let tell = |e: SyncEvent| heard.lock().unwrap().push(e);
    let epoch = b.lib().sync_epoch();
    sync_watched(&b.library, Some(&mut cloud.clone()), None, epoch, &tell).unwrap();
    let got_cover = heard.into_inner().unwrap().iter().any(|e| {
        matches!(e, SyncEvent::File { direction: Direction::Down, what, done: true, problem: None, .. } if what == "The cover of Dracula")
    });
    assert!(got_cover);
    assert!(b.lib().book(&book).unwrap().is_some());
}

/// How long sync keeps the library to itself with a very large library: pages
/// wait for it, so no single hold may be long.
/// `TBV_SCALE=17000 cargo test -p tbv-core --release sync_scale -- --ignored --nocapture`
#[test]
#[ignore]
fn sync_scale_never_holds_the_library_long() {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::time::Instant;
    let count: usize = std::env::var("TBV_SCALE").ok().and_then(|n| n.parse().ok()).unwrap_or(17_000);
    let (dir, mut library) = open_temp_library();
    let source = dir.path().join("source");
    fs::create_dir_all(&source).unwrap();
    let paths: Vec<_> = (0..count)
        .map(|i| {
            let path = source.join(format!("book{i}.epub"));
            write_test_epub(&path, &format!("Book {i}"), &format!("Author {}", i % 900), true);
            path
        })
        .collect();
    for chunk in paths.chunks(500) {
        library.import_files(chunk);
    }
    let library = Mutex::new(library);
    let done = AtomicBool::new(false);
    let mut remote = FakeRemote::default();
    let (report, longest) = std::thread::scope(|s| {
        let watcher = s.spawn(|| {
            let mut longest = StdDuration::ZERO;
            while !done.load(Ordering::Relaxed) {
                let asked = Instant::now();
                drop(library.lock().unwrap());
                longest = longest.max(asked.elapsed());
                std::thread::sleep(StdDuration::from_millis(5));
            }
            longest
        });
        let started = Instant::now();
        let report = sync_once(&library, &mut remote).unwrap();
        eprintln!("sync {count}: {:?}", started.elapsed());
        done.store(true, Ordering::Relaxed);
        (report, watcher.join().unwrap())
    });
    eprintln!("sent {} records, {} files; longest wait for the library: {longest:?}", report.sent, report.files_sent);
}

#[test]
fn importing_a_book_only_in_the_cloud_leaves_it_there() {
    let cloud = FakeRemote::default();
    let (a, b) = (Device::new(), Device::new());
    let dir = tempfile::tempdir().unwrap();
    let file = dir.path().join("Dracula.epub");
    write_test_epub(&file, "Dracula", "Bram Stoker", true);
    let ImportResult::Imported { book_id, .. } = a.lib().import_files(std::slice::from_ref(&file)).remove(0) else { panic!() };
    a.sync(&cloud);
    b.sync(&cloud);

    assert!(matches!(b.lib().import_files(&[file]).remove(0), ImportResult::AlreadyInLibrary { .. }));
    assert_eq!(b.lib().book(&book_id).unwrap().unwrap().availability, Availability::Cloud, "not copied onto this device");
}

/// A service whose book uploads all fail, as when it's full.
struct BooksFail(FakeRemote);

impl Remote for BooksFail {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.0.push(records)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.0.pull(after, limit)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        if path.starts_with("books/") {
            return Err(Error::Cloud("the service is full".into()));
        }
        self.0.upload(path, file)
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.0.download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.0.list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        self.0.list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.0.remove(path)
    }
}

#[test]
fn covers_travel_before_book_files_and_despite_them() {
    let cloud = FakeRemote::default();
    let (a, b) = (Device::new(), Device::new());
    a.set_options(json!({ "bookFiles": true }));
    let book = a.import("Frankenstein");
    // The book file couldn't go: noted and tried again a day later, while the rest syncs.
    let report = sync_once(&a.library, &mut BooksFail(cloud.clone())).unwrap();
    assert_eq!(report.skipped_files.len(), 1, "{:?}", report.skipped_files);
    assert!(!cloud.0.lock().unwrap().files.keys().any(|p| p.starts_with("books/")));
    assert!(cloud.0.lock().unwrap().files.keys().any(|p| p.starts_with("covers/")), "its cover went first");

    // Another device shows the cover of a book it doesn't have.
    b.sync(&cloud);
    let seen = b.lib().book(&book).unwrap().unwrap();
    assert_eq!(seen.availability, Availability::Cloud);
    assert!(seen.cover_path.is_some());
}

#[test]
fn read_along_timing_worked_out_on_one_computer_reaches_the_others() {
    let cloud = FakeRemote::default();
    let pc = Device::new();
    let ebook = pc.import("Dracula");
    pc.lib().save_read_along_timing(&ebook, "sha256:audio", r#"{"version":1,"anchors":[[0,0],[60000,150]]}"#).unwrap();
    pc.sync(&cloud);
    let laptop = Device::new();
    laptop.sync(&cloud);
    let timing = laptop.lib().read_along_timing(&ebook, "sha256:audio").unwrap().unwrap();
    assert!(timing.contains("60000"));
    assert!(pc.lib().save_read_along_timing(&ebook, "sha256:audio", "not json").is_err());
}

#[test]
fn read_along_pieces_lined_up_on_one_device_let_another_carry_on() {
    let cloud = FakeRemote::default();
    let pc = Device::new();
    let ebook = pc.import("Dracula");
    pc.lib().save_read_along_piece(&ebook, "sha256:audio", 0, "[[1200,0],[1800,1]]").unwrap();
    pc.lib().save_read_along_piece(&ebook, "sha256:audio", 1, "[[57000,150]]").unwrap();
    pc.sync(&cloud);
    let phone = Device::new();
    phone.sync(&cloud);
    let pieces = phone.lib().read_along_pieces(&ebook, "sha256:audio").unwrap();
    assert_eq!(pieces.iter().map(|p| p.0).collect::<Vec<_>>(), [0, 1]);
    assert_eq!(pieces[1].1, "[[57000,150]]");

    // The phone carries on; a piece already lined up stays as it was.
    phone.lib().save_read_along_piece(&ebook, "sha256:audio", 2, "[[113000,300]]").unwrap();
    phone.lib().save_read_along_piece(&ebook, "sha256:audio", 1, "[[57001,151]]").unwrap();
    phone.sync(&cloud);
    pc.sync(&cloud);
    let pieces = pc.lib().read_along_pieces(&ebook, "sha256:audio").unwrap();
    assert_eq!(pieces.len(), 3);
    assert_eq!(pieces[1].1, "[[57000,150]]");
    assert!(pc.lib().save_read_along_piece(&ebook, "sha256:audio", 3, "{}").is_err());

    // Starting over clears them everywhere.
    pc.lib().clear_read_along_pieces(&ebook, "sha256:audio").unwrap();
    pc.sync(&cloud);
    phone.sync(&cloud);
    assert!(phone.lib().read_along_pieces(&ebook, "sha256:audio").unwrap().is_empty());
}

#[test]
fn covers_go_to_short_places_phone_sized() {
    let temp = tempfile::tempdir().unwrap();
    let cover = temp.path().join("abc.png");
    let noisy = image::RgbImage::from_fn(1200, 1800, |x, y| image::Rgb([(x * 7 % 251) as u8, (y * 13 % 251) as u8, ((x ^ y) % 251) as u8]));
    noisy.save(&cover).unwrap();
    let dir = temp.path().join("small");
    let small = small_cover(&cover, &dir);
    assert_eq!(small, dir.join("abc.jpg"));
    let made = image::open(&small).unwrap();
    assert_eq!((made.width(), made.height()), (267, 400));
    assert!(fs::metadata(&small).unwrap().len() < fs::metadata(&cover).unwrap().len());
    // Made once, then kept.
    let when = fs::metadata(&small).unwrap().modified().unwrap();
    assert_eq!(small_cover(&cover, &dir), small);
    assert_eq!(fs::metadata(&small).unwrap().modified().unwrap(), when);
    // Something that isn't a picture goes as it is.
    let odd = temp.path().join("odd.jpg");
    fs::write(&odd, b"not a picture").unwrap();
    assert_eq!(small_cover(&odd, &dir), odd);
}

mod tidying {
    use super::*;
    use crate::sync::tidy::{plan_tidy, tidy, TidyPlan};
    use std::sync::atomic::AtomicBool;

    fn files(cloud: &FakeRemote) -> Vec<String> {
        let mut out: Vec<String> = cloud.0.lock().unwrap().files.keys().filter(|p| p.starts_with("books/")).cloned().collect();
        out.sort();
        out
    }

    pub(super) fn book_path(id: &str) -> String {
        format!("books/{}.epub", crate::ids::cloud_name(id))
    }

    #[test]
    fn books_a_phone_has_downloaded_stay_and_every_device_knows_where_each_book_is() {
        let supabase = FakeRemote::default();
        let pc = Device::new();
        pc.set_options(json!({ "bookFiles": true }));
        // Nothing is assumed any more: both devices have chosen Supabase.
        pc.lib().set_sync_provider(&Provider::Supabase).unwrap();
        let kept = pc.import("Dracula");
        let read = pc.import("Carmilla");
        pc.sync(&supabase);
        check_copies(&pc, supabase.clone(), None);
        pc.lib().remove_download(&kept).unwrap();
        pc.lib().remove_download(&read).unwrap();
        let phone = Device::new();
        phone.lib().set_device_name("Embre's iPhone").unwrap();
        phone.lib().set_sync_provider(&Provider::Supabase).unwrap();
        phone.sync(&supabase);
        assert!(download_book_from(&phone.library, &mut supabase.clone(), &kept, Lane::Main).unwrap());
        phone.sync(&supabase);
        pc.sync(&supabase);
        // Tests run on a computer; the phone says it's a phone.
        let phone_id = phone.lib().device_id().unwrap();
        pc.lib().conn.execute("UPDATE devices SET kind = 'phone' WHERE device_id = ?1", params![phone_id]).unwrap();

        let plan = plan_tidy(&pc.library, &mut supabase.clone(), None).unwrap();
        assert_eq!(plan.keep, 1);
        assert_eq!(plan.lose, [book_path(&read)]);

        let names = |l: &Library, id: &str| l.book_locations(id).unwrap().into_iter().map(|p| (p.name, p.kind, p.here)).collect::<Vec<_>>();
        assert_eq!(
            names(&pc.lib(), &kept),
            [("Embre's iPhone".to_string(), "phone".to_string(), false), ("Supabase".to_string(), "place".to_string(), false)]
        );
        assert_eq!(names(&pc.lib(), &read), [("Supabase".to_string(), "place".to_string(), false)]);
        let on_phone = names(&phone.lib(), &kept);
        assert_eq!(on_phone[0], ("Embre's iPhone".to_string(), "computer".to_string(), true));

        // Taken out of Supabase by tidying: every device hears it's gone from there.
        let temp = tempfile::tempdir().unwrap();
        tidy(&pc.library, &mut supabase.clone(), Lane::Main, None, &plan, temp.path(), &AtomicBool::new(false), &mut |_| {}).unwrap();
        pc.sync(&supabase);
        phone.sync(&supabase);
        assert!(names(&phone.lib(), &read).is_empty());
    }

    #[test]
    fn a_phone_lets_books_it_only_opened_go_unless_they_are_kept() {
        let supabase = FakeRemote::default();
        let pc = Device::new();
        pc.set_options(json!({ "bookFiles": true }));
        let opened = pc.import("Dracula");
        let kept = pc.import("Carmilla");
        pc.sync(&supabase);
        let phone = Device::new();
        phone.sync(&supabase);
        for id in [&opened, &kept] {
            assert!(download_book_from(&phone.library, &mut supabase.clone(), id, Lane::Main).unwrap());
            phone.lib().note_visit(id).unwrap();
        }
        phone.lib().keep_download(&kept, true).unwrap();
        let long_ago = "2020-01-01T00:00:00.000Z";
        phone.lib().conn.execute("UPDATE phone_visits SET fetched_at = ?1", params![long_ago]).unwrap();
        phone.lib().conn.execute("UPDATE books SET last_opened_at = ?1", params![long_ago]).unwrap();
        assert!(phone.lib().book_locations(&opened).unwrap()[0].temporary);

        assert_eq!(phone.lib().drop_old_visits(14).unwrap(), 1);
        assert!(!phone.lib().has_local_file(&opened).unwrap());
        assert!(phone.lib().has_local_file(&kept).unwrap());
    }

    #[test]
    fn covers_fetched_when_shown_share_a_set_room() {
        let supabase = FakeRemote::default();
        let pc = Device::new();
        let first = pc.import("Dracula");
        let second = pc.import("Carmilla");
        pc.sync(&supabase);
        let phone = Device::new();
        phone.sync(&supabase);
        let covers = supabase.clone().list("covers/").unwrap();
        for id in [&first, &second] {
            phone.lib().conn.execute("UPDATE local_files SET cover_path = NULL WHERE book_id = ?1", params![id]).unwrap();
            let got = crate::sync::holdings::cover_on_view_as(&phone.library, &mut supabase.clone(), Lane::Main, &covers, id, true).unwrap();
            assert!(got.is_some_and(|p| Path::new(&p).exists()));
            tick();
        }
        // Room for one: the older goes, to come back when it's shown again.
        let one: i64 = phone.lib().conn.query_row("SELECT bytes FROM cover_cache WHERE book_id = ?1", params![second], |r| r.get(0)).unwrap();
        assert_eq!(phone.lib().trim_cover_cache(one as u64).unwrap(), 1);
        assert!(phone.lib().cover_here(&first).unwrap().is_none());
        assert!(phone.lib().cover_here(&second).unwrap().is_some());
    }

    #[test]
    fn a_computer_keeps_covers_fetched_when_shown_for_good() {
        let supabase = FakeRemote::default();
        let pc = Device::new();
        let book = pc.import("Dracula");
        pc.sync(&supabase);
        let new_pc = Device::new();
        // The new computer has the book listed but no cover yet.
        sync_once(&new_pc.library, &mut supabase.clone()).unwrap();
        new_pc.lib().conn.execute("UPDATE local_files SET cover_path = NULL WHERE book_id = ?1", params![book]).unwrap();
        let covers = supabase.clone().list("covers/").unwrap();
        let got = crate::sync::holdings::cover_on_view_as(&new_pc.library, &mut supabase.clone(), Lane::Main, &covers, &book, false).unwrap();
        assert!(got.is_some_and(|p| Path::new(&p).exists()));
        let cached: i64 = new_pc.lib().conn.query_row("SELECT COUNT(*) FROM cover_cache", [], |r| r.get(0)).unwrap();
        assert_eq!(cached, 0, "not counted in a phone's room, so never trimmed away");
        assert!(new_pc.lib().cover_here(&book).unwrap().is_some());
        // Its sync doesn't fetch it again.
        assert_eq!(sync_once(&new_pc.library, &mut supabase.clone()).unwrap().files_received, 0);
    }

    #[test]
    fn only_books_on_this_computer_stay_and_the_rest_go_to_the_other_place_first() {
        let supabase = FakeRemote::default();
        let icloud = FakeRemote::default();
        let pc = Device::new();
        pc.set_options(json!({ "bookFiles": true }));
        let here = pc.import("Dracula");
        let gone = pc.import("Carmilla");
        pc.sync(&supabase);
        check_copies(&pc, supabase.clone(), None);
        pc.lib().remove_download(&gone).unwrap();
        // iCloud already has Carmilla; a book from another device is only in Supabase.
        let carmilla = supabase.0.lock().unwrap().files[&book_path(&gone)].clone();
        icloud.0.lock().unwrap().files.insert(book_path(&gone), carmilla);
        let other_device = pc.dir_file("Camilla.epub");
        let other_id = crate::ids::book_id_for_file(&other_device).unwrap();
        supabase.0.lock().unwrap().files.insert(book_path(&other_id), fs::read(&other_device).unwrap());

        let plan = plan_tidy(&pc.library, &mut supabase.clone(), Some(&mut icloud.clone())).unwrap();
        assert_eq!(plan.keep, 1);
        assert_eq!(plan.remove, [book_path(&gone)]);
        assert_eq!(plan.copy_first, [book_path(&other_id)]);
        assert!(plan.lose.is_empty());

        let temp = tempfile::tempdir().unwrap();
        let mut seen = Vec::new();
        let report = tidy(
            &pc.library,
            &mut supabase.clone(),
            Lane::Main,
            Some((&mut icloud.clone(), Lane::Also)),
            &plan,
            temp.path(),
            &AtomicBool::new(false),
            &mut |p| seen.push(p.done),
        )
        .unwrap();
        assert_eq!((report.removed, report.copied, report.failed), (2, 1, 0));
        assert_eq!(seen.last(), Some(&2));
        assert_eq!(files(&supabase), [book_path(&here)]);
        let mut both = vec![book_path(&gone), book_path(&other_id)];
        both.sort();
        assert_eq!(files(&icloud), both);
        // Still in the library, and this computer no longer thinks Supabase has it.
        assert!(pc.lib().book(&gone).unwrap().is_some());
        let left: i64 = pc
            .lib()
            .conn
            .query_row("SELECT COUNT(*) FROM sync_files WHERE path = ?1", params![book_path(&gone)], |r| r.get(0))
            .unwrap();
        assert_eq!(left, 0);
        // Nothing left to do the second time.
        assert!(plan_tidy(&pc.library, &mut supabase.clone(), Some(&mut icloud.clone())).unwrap().is_empty());
    }

    /// Supabase, short of room: covers only go with their book's file.
    #[derive(Clone, Default)]
    struct Short(FakeRemote);

    impl Remote for Short {
        fn push(&mut self, records: &[Record]) -> Result<()> {
            self.0.push(records)
        }
        fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
            self.0.pull(after, limit)
        }
        fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
            self.0.upload(path, file)
        }
        fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
            self.0.download(path, to)
        }
        fn list(&mut self, folder: &str) -> Result<Vec<String>> {
            self.0.list(folder)
        }
        fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
            self.0.list_sizes(folder)
        }
        fn remove(&mut self, path: &str) -> Result<()> {
            self.0.remove(path)
        }
        fn covers_follow_files(&self) -> bool {
            true
        }
    }

    fn covers(cloud: &FakeRemote) -> usize {
        cloud.0.lock().unwrap().files.keys().filter(|p| p.starts_with("covers/")).count()
    }

    #[test]
    fn where_room_is_short_covers_only_go_with_their_books_and_tidying_removes_the_rest() {
        let pc = Device::new();
        let dracula = pc.import("Dracula");
        let carmilla = pc.import("Carmilla");
        // Book files aren't sent, so neither are covers.
        let supabase = Short::default();
        sync_once(&pc.library, &mut supabase.clone()).unwrap();
        assert_eq!(covers(&supabase.0), 0);
        // A folder place gets every cover regardless.
        let laptop = Device::new();
        laptop.import("Dracula");
        let elsewhere = FakeRemote::default();
        laptop.sync(&elsewhere);
        assert_eq!(covers(&elsewhere), 1);

        pc.set_options(json!({ "bookFiles": true }));
        sync_once(&pc.library, &mut supabase.clone()).unwrap();
        assert_eq!(covers(&supabase.0), 2);

        // Carmilla's file leaves this computer: tidying removes its copy and its cover.
        check_copies(&pc, supabase.clone(), None);
        pc.lib().remove_download(&carmilla).unwrap();
        let icloud = FakeRemote::default();
        let plan = plan_tidy(&pc.library, &mut supabase.clone(), Some(&mut icloud.clone())).unwrap();
        assert_eq!(plan.covers.len(), 1);
        assert!(plan.covers[0].contains(crate::ids::book_id_hex(&carmilla)));
        let temp = tempfile::tempdir().unwrap();
        let report = tidy(&pc.library, &mut supabase.clone(), Lane::Main, Some((&mut icloud.clone(), Lane::Also)), &plan, temp.path(), &AtomicBool::new(false), &mut |_| {}).unwrap();
        assert_eq!(report.failed, 0);
        let left: Vec<String> = supabase.0.0.lock().unwrap().files.keys().filter(|p| p.starts_with("covers/")).cloned().collect();
        assert_eq!(left.len(), 1);
        assert!(left[0].contains(crate::ids::book_id_hex(&dracula)));
    }

    /// What the phone sends for a book: its record and whether it has it.
    fn from_the_phone(supabase: &Short, id: &str, kind: &str, data: serde_json::Value) {
        let Value::Object(data) = data else { unreachable!() };
        let record = Record { kind: kind.into(), key: json!([id]).to_string(), data: Some(data), changed_at: now_utc() };
        supabase.0.clone().push(&[record]).unwrap();
    }

    fn phone_has(id: &str, has: bool, added: bool) -> serde_json::Value {
        json!({ "id": id, "phone_wanted": 0, "phone_has": has as i64, "from_phone": added as i64 })
    }

    #[test]
    fn a_book_added_on_the_phone_comes_to_this_computer_and_on_to_icloud() {
        let icloud = FakeRemote::default();
        let supabase = Short::default();
        let pc = Device::new();
        pc.add_second_place();
        pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": true }));
        // The phone sends the file first, then the book, read only for its file name.
        let file = pc.dir_file("phone-upload.epub");
        let id = crate::ids::book_id_for_file(&file).unwrap();
        supabase.0.0.lock().unwrap().files.insert(book_path(&id), fs::read(&file).unwrap());
        let book = json!({
            "id": id, "title": "phone upload", "authors": "[]", "format": "epub", "file_size": 1, "synopsis": null,
            "publisher": null, "language": null, "series": null, "series_index": null, "added_at": now_utc(),
            "deleted_at": null, "isbn": null,
        });
        from_the_phone(&supabase, &id, "book", book);
        from_the_phone(&supabase, &id, "book_phone", phone_has(&id, true, true));

        let epoch = pc.lib().sync_epoch();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        let seen = pc.lib().book(&id).unwrap().unwrap();
        assert_eq!(seen.availability, Availability::Local);
        assert_eq!(seen.title, "Elsewhere", "details are read from the file here");
        assert_eq!(seen.authors, ["Someone"]);
        assert!(files(&icloud).contains(&book_path(&id)), "copied on to the main place in the same run");
        assert!(pc.lib().books_from_phone().unwrap().is_empty());

        // The phone hears the better details, and that the computer has it.
        tick();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        let cloud = supabase.0.0.lock().unwrap();
        let record = |kind: &str| cloud.records[&(kind.to_string(), json!([id]).to_string())].1.data.clone().unwrap();
        assert_eq!(record("book")["title"], "Elsewhere");
        assert_eq!(record("book_phone")["from_phone"], 0);
        assert_eq!(record("book_phone")["phone_has"], 1);
    }

    #[test]
    fn only_chosen_books_go_to_the_phone_and_tidying_keeps_what_the_phone_has() {
        let supabase = Short::default();
        let pc = Device::new();
        // The file switches are off: chosen books go anyway.
        pc.set_options(json!({ "bookFiles": false, "phoneChosenOnly": true }));
        let dracula = pc.import("Dracula");
        let carmilla = pc.import("Carmilla");
        pc.lib().set_phone_wanted(std::slice::from_ref(&dracula), true).unwrap();
        sync_once(&pc.library, &mut supabase.clone()).unwrap();
        assert_eq!(files(&supabase.0), [book_path(&dracula)]);
        assert!(pc.lib().book(&dracula).unwrap().unwrap().phone_wanted);

        // Carmilla reached Supabase another way: tidying removes it, unless the phone has it.
        let path: String = pc.lib().conn.query_row("SELECT path FROM local_files WHERE book_id = ?1", params![carmilla], |r| r.get(0)).unwrap();
        let bytes = fs::read(path).unwrap();
        supabase.0.0.lock().unwrap().files.insert(book_path(&carmilla), bytes);
        let plan = plan_tidy(&pc.library, &mut supabase.clone(), None).unwrap();
        assert_eq!(plan.remove, [book_path(&carmilla)]);
        from_the_phone(&supabase, &carmilla, "book_phone", phone_has(&carmilla, true, false));
        sync_once(&pc.library, &mut supabase.clone()).unwrap();
        assert!(pc.lib().book(&carmilla).unwrap().unwrap().phone_has);
        assert!(plan_tidy(&pc.library, &mut supabase.clone(), None).unwrap().is_empty());
    }

    #[test]
    fn a_book_only_in_icloud_goes_on_to_the_phone_without_staying_here() {
        let icloud = FakeRemote::default();
        let supabase = Short::default();
        let pc = Device::new();
        pc.add_second_place();
        pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": false, "phoneChosenOnly": true }));
        let dracula = pc.import("Dracula");
        let epoch = pc.lib().sync_epoch();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        check_copies(&pc, icloud.clone(), Some(Box::new(supabase.clone())));
        pc.lib().remove_download(&dracula).unwrap();
        assert!(files(&icloud).contains(&book_path(&dracula)));
        assert!(!files(&supabase.0).contains(&book_path(&dracula)));

        pc.lib().set_phone_wanted(std::slice::from_ref(&dracula), true).unwrap();
        let report = sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        assert!(report.files_sent >= 1);
        assert!(files(&supabase.0).contains(&book_path(&dracula)), "copied straight across");
        assert_eq!(covers(&supabase.0), 1, "with its cover");
        let book = pc.lib().book(&dracula).unwrap().unwrap();
        assert_eq!(book.availability, Availability::Cloud, "and not kept on this computer");
        let leftovers = fs::read_dir(pc.lib().books_dir()).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".relay")).count();
        assert_eq!(leftovers, 0);
        // Once there, it isn't copied again.
        supabase.0.0.lock().unwrap().files.clear();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        assert!(files(&supabase.0).is_empty());
    }

    #[test]
    fn the_folder_place_gets_books_only_the_other_place_has() {
        let icloud = FakeRemote::default();
        let supabase = Short::default();
        let pc = Device::new();
        // The second place is a service here, which confirms what it lists.
        pc.lib().set_sync_also(Some(&Provider::Supabase)).unwrap();
        // At first only Supabase gets book files, and this computer lets its copy go.
        pc.set_options(json!({ "bookFiles": false, "alsoBookFiles": true }));
        let dracula = pc.import("Dracula");
        let epoch = pc.lib().sync_epoch();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        check_copies(&pc, icloud.clone(), Some(Box::new(supabase.clone())));
        pc.lib().remove_download(&dracula).unwrap();
        assert!(files(&supabase.0).contains(&book_path(&dracula)));
        assert!(!files(&icloud).contains(&book_path(&dracula)));

        pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": true }));
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        assert!(files(&icloud).contains(&book_path(&dracula)), "copied across to iCloud");
        assert_eq!(pc.lib().book(&dracula).unwrap().unwrap().availability, Availability::Cloud, "without staying here");
        // Once there, it isn't copied again.
        icloud.0.lock().unwrap().files.clear();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        assert!(!files(&icloud).contains(&book_path(&dracula)));
    }

    #[test]
    fn a_folder_copy_of_another_size_is_replaced_from_the_other_place() {
        let icloud = FakeRemote::default();
        let supabase = Short::default();
        let pc = Device::new();
        pc.lib().set_sync_also(Some(&Provider::Supabase)).unwrap();
        pc.set_options(json!({ "bookFiles": false, "alsoBookFiles": true }));
        let dracula = pc.import("Dracula");
        let epoch = pc.lib().sync_epoch();
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        check_copies(&pc, icloud.clone(), Some(Box::new(supabase.clone())));
        pc.lib().remove_download(&dracula).unwrap();
        // A cut-short file of the same name sits in the folder.
        icloud.0.lock().unwrap().files.insert(book_path(&dracula), b"half a book".to_vec());
        pc.set_options(json!({ "bookFiles": true, "alsoBookFiles": true }));
        sync_both_since(&pc.library, &mut icloud.clone(), Some(&mut supabase.clone()), epoch).unwrap();
        let there = icloud.0.lock().unwrap().files.get(&book_path(&dracula)).cloned().unwrap();
        assert_eq!(there, supabase.0.0.lock().unwrap().files.get(&book_path(&dracula)).cloned().unwrap(), "replaced by the whole book");
    }

    #[test]
    fn every_book_says_where_its_file_is() {
        use crate::sync::places::{book_places, held};
        let icloud = FakeRemote::default();
        let pc = Device::new();
        pc.set_options(json!({ "bookFiles": true }));
        let both = pc.import("Dracula");
        let only_cloud = pc.import("Carmilla");
        let only_here = pc.import("Vampyre");
        pc.sync(&icloud);
        icloud.0.lock().unwrap().files.remove(&book_path(&only_here));
        check_copies(&pc, icloud.clone(), None);
        pc.lib().remove_download(&only_cloud).unwrap();
        icloud.0.lock().unwrap().files.insert("books/abc/part1.mp3".into(), vec![1]);

        let main = held(&mut icloud.clone()).unwrap();
        assert!(main.contains("abc"), "files listed inside a folder count");
        let places = book_places(&pc.library, Some(&main), None).unwrap();
        let find = |id: &str| places.iter().find(|p| p.book_id == id).unwrap().clone();
        assert_eq!((find(&both).here, find(&both).main), (true, Some(true)));
        assert_eq!((find(&only_cloud).here, find(&only_cloud).main), (false, Some(true)));
        assert_eq!((find(&only_here).here, find(&only_here).main, find(&only_here).also), (true, Some(false), None));
        assert_eq!(places.iter().map(|p| p.title.as_str()).collect::<Vec<_>>(), ["Carmilla", "Dracula", "Vampyre"]);
    }

    #[test]
    fn contents_are_listed_by_type_with_where_else_they_are_kept() {
        use crate::sync::contents::{list_contents, remove_contents};
        let supabase = FakeRemote::default();
        let pc = Device::new();
        pc.set_options(json!({ "bookFiles": true }));
        let here = pc.import("Dracula");
        let gone = pc.import("Carmilla");
        pc.sync(&supabase);
        check_copies(&pc, supabase.clone(), None);
        pc.lib().remove_download(&gone).unwrap();
        supabase.0.lock().unwrap().files.insert("books/stranger.mp3".into(), vec![1, 2, 3]);

        let stored = list_contents(&pc.library, &mut supabase.clone(), None).unwrap();
        let find = |path: &str| stored.iter().find(|f| f.path == path).unwrap();
        assert_eq!(find(&book_path(&here)).kind, "ebook");
        assert!(find(&book_path(&here)).elsewhere);
        assert_eq!(find(&book_path(&here)).title.as_deref(), Some("Dracula"));
        assert!(!find(&book_path(&gone)).elsewhere);
        assert_eq!(find("books/stranger.mp3").kind, "audiobook");
        assert!(find("books/stranger.mp3").book_id.is_none());
        assert_eq!(stored.iter().filter(|f| f.kind == "cover").count(), 2);

        let report = remove_contents(&mut supabase.clone(), &[book_path(&gone), "../escape".into()], &AtomicBool::new(false), &mut |_, _| {}).unwrap();
        assert_eq!((report.removed, report.failed), (1, 1));
        assert!(!files(&supabase).contains(&book_path(&gone)));
        // Sync doesn't send back what was removed.
        pc.sync(&supabase);
        assert_eq!(list_contents(&pc.library, &mut supabase.clone(), None).unwrap().len(), stored.len() - 1);
    }

    #[test]
    fn with_no_other_place_the_copies_are_named_as_lost_and_a_failed_copy_stays() {
        let supabase = FakeRemote::default();
        let pc = Device::new();
        pc.set_options(json!({ "bookFiles": true }));
        let gone = pc.import("Carmilla");
        pc.sync(&supabase);
        check_copies(&pc, supabase.clone(), None);
        pc.lib().remove_download(&gone).unwrap();
        let plan = plan_tidy(&pc.library, &mut supabase.clone(), None).unwrap();
        assert_eq!(plan.lose, [book_path(&gone)]);
        assert!(plan.bytes > 0);

        // A copy the other place won't take is left where it is.
        let failing = TidyPlan { copy_first: plan.lose.clone(), ..TidyPlan::default() };
        let temp = tempfile::tempdir().unwrap();
        let report = tidy(&pc.library, &mut supabase.clone(), Lane::Main, None, &failing, temp.path(), &AtomicBool::new(false), &mut |_| {}).unwrap();
        assert_eq!((report.removed, report.failed), (0, 1));
        assert_eq!(files(&supabase), [book_path(&gone)]);
    }
}

/// Answers one request with `head` and `body`, and hands back what was asked.
fn answer_once(head: &'static str, body: &'static [u8]) -> (String, std::thread::JoinHandle<String>) {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}/file", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let (mut socket, _) = listener.accept().unwrap();
        let mut asked = vec![0u8; 4096];
        let n = socket.read(&mut asked).unwrap();
        socket.write_all(format!("{head}\r\nContent-Length: {}\r\n\r\n", body.len()).as_bytes()).unwrap();
        socket.write_all(body).unwrap();
        String::from_utf8_lossy(&asked[..n]).into_owned()
    });
    (url, server)
}

#[test]
fn ranged_answers_give_the_part_asked_for_and_the_whole_size() {
    let agent: ureq::Agent = ureq::Agent::config_builder().http_status_as_error(false).build().into();
    let (url, server) = answer_once("HTTP/1.1 206 Partial Content\r\nContent-Range: bytes 2-5/10", b"cdef");
    let mut answer = agent.get(&url).header("Range", "bytes=2-5").call().unwrap();
    assert_eq!(super::ranged_answer(&mut answer, 2, 5).unwrap(), (b"cdef".to_vec(), 10));
    assert!(server.join().unwrap().to_lowercase().contains("range: bytes=2-5"));

    // A server that ignores the range sends everything; only the part is kept.
    let (url, server) = answer_once("HTTP/1.1 200 OK", b"abcdefghij");
    let mut answer = agent.get(&url).call().unwrap();
    assert_eq!(super::ranged_answer(&mut answer, 2, 5).unwrap(), (b"cdef".to_vec(), 10));
    server.join().unwrap();

    // Past the end.
    let (url, server) = answer_once("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */10", b"");
    let mut answer = agent.get(&url).call().unwrap();
    assert_eq!(super::ranged_answer(&mut answer, 20, 30).unwrap(), (Vec::new(), 10));
    server.join().unwrap();
}

#[test]
fn a_replaced_cover_reaches_a_device_that_already_had_one() {
    let cloud = FakeRemote::default();
    let (a, b) = (Device::new(), Device::new());
    let book = a.import("Dracula");
    a.sync(&cloud);
    b.sync(&cloud);
    let before = b.lib().book(&book).unwrap().unwrap().cover_path.expect("the first cover came along");

    let mut picture = Vec::new();
    image::RgbImage::from_pixel(3, 5, image::Rgb([10, 120, 30]))
        .write_to(&mut std::io::Cursor::new(&mut picture), image::ImageFormat::Png)
        .unwrap();
    assert!(a.lib().replace_cover(&book, &picture).unwrap());
    a.sync(&cloud);
    b.sync(&cloud);

    let mine = fs::read(a.lib().book(&book).unwrap().unwrap().cover_path.unwrap()).unwrap();
    let after = b.lib().book(&book).unwrap().unwrap().cover_path.unwrap();
    assert_ne!(after, before);
    assert_eq!(fs::read(&after).unwrap(), mine);
    assert!(!Path::new(&before).exists(), "the old copy is gone");
    // Once fetched, it isn't fetched again.
    assert_eq!(b.sync(&cloud).files_received, 0);
}

#[test]
fn reading_places_wait_a_while_on_their_own() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let book = a.import("Wuthering Heights");
    a.sync(&cloud);
    let hold = StdDuration::from_secs(300);
    assert!(!a.lib().sync_due_to_send(hold).unwrap());

    tick();
    a.lib().save_position(&book, &locator(0.2)).unwrap();
    assert!(!a.lib().sync_due_to_send(hold).unwrap(), "a page turn alone waits");
    assert!(a.lib().sync_due_to_send(StdDuration::ZERO).unwrap(), "until the wait is over");

    a.lib().set_favorite(&book, true).unwrap();
    assert!(a.lib().sync_due_to_send(hold).unwrap(), "any other change goes at once");
}

#[test]
fn a_book_is_found_as_another_kind_of_file() {
    let a = Device::new();
    let b = Device::new();
    let cloud = FakeRemote::default();
    let book = a.import("Shapes");
    a.sync(&cloud);
    b.sync(&cloud);
    let path = b.lib().cloud_book_path(&book).unwrap().unwrap();
    // The same file, labelled as another kind on the other device.
    let epub = a.lib().book_file(&book).unwrap();
    let other = path.replace(".epub", ".EPUB");
    cloud.clone().upload(&other, &epub).unwrap();
    if let Err(e) = download_book(&b.library, &mut cloud.clone(), &book) {
        panic!("{e}");
    }
    assert_eq!(b.lib().book(&book).unwrap().unwrap().availability, Availability::Local);
}

#[test]
fn a_book_still_named_by_its_whole_hash_is_found() {
    let a = Device::new();
    let b = Device::new();
    let cloud = FakeRemote::default();
    let book = a.import("Old name");
    a.sync(&cloud);
    b.sync(&cloud);
    let path = b.lib().cloud_book_path(&book).unwrap().unwrap();
    assert_eq!(path, format!("books/{}.epub", &crate::ids::book_id_hex(&book)[..16]), "named by the start of its hash");
    // As a device before 0.107 sent it.
    let epub = a.lib().book_file(&book).unwrap();
    cloud.clone().remove(&path).unwrap();
    cloud.clone().upload(&format!("books/{}.epub", crate::ids::book_id_hex(&book)), &epub).unwrap();
    if let Err(e) = download_book(&b.library, &mut cloud.clone(), &book) {
        panic!("{e}");
    }
    assert_eq!(b.lib().book(&book).unwrap().unwrap().availability, Availability::Local);
}

#[test]
fn a_computer_sends_again_a_book_a_phone_cant_find() {
    let pc = Device::new();
    let book = pc.import("Lost on the phone");
    let folder = tempfile::tempdir().unwrap();
    let open = |device: &str| files::FileRemote::new(files::FolderStore::open(folder.path()).unwrap(), device.into());
    let (mut phone, mut computer) = (open("device-p"), open("device-c"));
    phone.prepare().unwrap();
    let path = pc.lib().cloud_book_path(&book).unwrap().unwrap();
    let original = fs::read(pc.lib().book_file(&book).unwrap()).unwrap();
    phone.note_missing(&path, true).unwrap();
    let lock = || pc.library.lock().map_err(|_| Error::Unsuitable("locked".into()));
    assert_eq!(resend_missing(&lock, &mut computer, Lane::Main).unwrap(), 1);
    let sent = folder.path().join(files::LIBRARY_FOLDER).join(&path);
    assert_eq!(fs::read(&sent).unwrap(), original, "the same file, byte for byte");
    assert_eq!(fs::read(pc.lib().book_file(&book).unwrap()).unwrap(), original, "this computer's copy stays");
    // Not again the same day.
    assert_eq!(resend_missing(&lock, &mut computer, Lane::Main).unwrap(), 0);
}

#[test]
fn looking_at_a_book_records_nothing_until_it_opens() {
    let a = Device::new();
    let cloud = FakeRemote::default();
    let book = a.import("Unopened");
    a.sync(&cloud);
    let before = a.lib().book(&book).unwrap().unwrap();
    a.lib().reader_book(&book).unwrap();
    let after = a.lib().book(&book).unwrap().unwrap();
    assert_eq!(before.last_opened_at, after.last_opened_at);
    assert_eq!(a.lib().sync_overview().unwrap().waiting_to_send, 0, "nothing to sync");
}

#[test]
fn hidden_books_and_their_password_reach_every_device() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let book = a.import("Secret Garden");
    a.sync(&cloud);
    b.sync(&cloud);
    tick();
    assert_eq!(a.lib().set_hidden(std::slice::from_ref(&book), true).unwrap(), 1);
    let lock = crate::hidden::HiddenLock { salt: "ab".repeat(16), hash: "cd".repeat(32), rounds: 210_000 };
    a.lib().set_hidden_lock(&lock).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    assert_eq!(b.lib().hidden_count().unwrap(), 1);
    assert_eq!(b.lib().hidden_lock().unwrap(), Some(lock));

    tick();
    b.lib().set_hidden(&[book], false).unwrap();
    b.sync(&cloud);
    a.sync(&cloud);
    assert_eq!(a.lib().hidden_count().unwrap(), 0);
}

#[test]
fn supabase_is_never_assumed_but_a_signed_in_library_keeps_it() {
    let (_dir, library) = open_temp_library();
    assert_eq!(library.sync_provider().unwrap(), Provider::Off, "nothing chosen is no sync");

    let (dir, library) = open_temp_library();
    let project = SupabaseProject { url: "https://x.supabase.co".into(), anon_key: "key".into() };
    library.put_setting(PROJECT, Some(&serde_json::to_string(&project).unwrap())).unwrap();
    let session = Session { user_id: "u".into(), email: "a@b.c".into(), access_token: "t".into(), refresh_token: "r".into(), expires_at: 0 };
    library.set_sync_session(Some(&session)).unwrap();
    let paths = library.paths.clone();
    drop(library);
    let library = Library::open(paths).unwrap();
    assert_eq!(library.sync_provider().unwrap(), Provider::Supabase, "a library that synced through Supabase keeps it");
    drop(dir);
}

#[test]
fn choosing_the_same_folder_again_never_starts_sync_over() {
    assert!(super::same_folder("/sync/Krowsingre", "/sync/Krowsingre/"));
    assert!(!super::same_folder("/sync/library", "/sync/library "), "a space is part of the name");
    if cfg!(windows) {
        assert!(super::same_folder(r"C:\Users\k\iCloudDrive\Krowsingre", r"c:/users/k/icloudDrive/krowsingre\"));
    } else {
        assert!(!super::same_folder("/sync/Library", "/sync/library"), "missing folders keep their capitals outside Windows");
    }
    assert!(!super::same_folder(r"C:\Users\k\iCloudDrive\Krowsingre", r"C:\Users\k\Dropbox\Krowsingre"));
    // Folders that exist: the file system decides.
    let real = tempfile::tempdir().unwrap();
    let path = real.path().display().to_string();
    assert!(super::same_folder(&path, &format!("{path}/")));

    let (_dir, mut library) = open_temp_library();
    let folder = |path: &str| Provider::Folder { service: "icloud".into(), path: path.into() };
    library.set_sync_provider(&folder("/sync/Krowsingre")).unwrap();
    library.put_setting(LAST_SUCCESS, Some("2026-11-28T05:30:00.000Z")).unwrap();
    library.conn.execute("INSERT INTO sync_clock (kind, key, changed_at, pushed) VALUES ('book', 'b1', '2026-11-28T05:00:00.000Z', 1)", []).unwrap();
    library.conn.execute("UPDATE sync_clock SET pushed = 1", []).unwrap();

    assert!(!library.would_restart_sync(&folder("/sync/Krowsingre/")).unwrap());
    library.set_sync_provider(&folder("/sync/Krowsingre/")).unwrap();
    let unsent: i64 = library.conn.query_row("SELECT COUNT(*) FROM sync_clock WHERE pushed = 0", [], |r| r.get(0)).unwrap();
    assert_eq!(unsent, 0, "the same folder keeps what was sent");
    assert!(library.sync_restarts().unwrap().is_empty());

    // A different place starts over, and says why.
    assert!(library.would_restart_sync(&folder("/elsewhere")).unwrap());
    library.set_sync_provider(&folder("/elsewhere")).unwrap();
    let restarts = library.sync_restarts().unwrap();
    assert_eq!(restarts.len(), 1);
    assert_eq!(restarts[0].reason, "You chose iCloud Drive");
    assert_eq!(restarts[0].place, "main");
    assert_eq!(library.sync_overview().unwrap().restarts, restarts);
}

#[test]
fn a_folder_place_counts_its_change_files_through_the_cloud_wrapper() {
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "custom".into(), path: folder.path().display().to_string() };
    let (mut writer, _) = open_files(&provider, "device-a".into()).unwrap();
    writer.push(&[Record { kind: "book".into(), key: json!(["x"]).to_string(), data: json!({"n": 1}).as_object().cloned(), changed_at: now_utc() }]).unwrap();
    writer.push(&[Record { kind: "book".into(), key: json!(["y"]).to_string(), data: json!({"n": 2}).as_object().cloned(), changed_at: now_utc() }]).unwrap();
    let mut cloud = super::Cloud::Files(open_files(&provider, "device-b".into()).unwrap().0);
    let mut heard = Vec::new();
    let page = Remote::pull_reading(&mut cloud, "", 500, &mut |n, of| heard.push((n, of))).unwrap();
    assert_eq!(page.records.len(), 2);
    assert_eq!(heard, [(1, 2), (2, 2)], "the count reaches the sync through Cloud");
}

#[test]
fn an_update_that_adds_or_drops_a_kind_reads_on_from_where_it_was() {
    // embre, 2 December: each such update read every change file again.
    let (_dir, library) = open_temp_library();
    let options = SyncOptions::default();
    library.put_setting(LAST_SUCCESS, Some("2026-12-01T05:30:00.000Z")).unwrap();
    // A cursor saved by 0.193, whose scope listed every kind by name (one since dropped).
    let old_scope = KINDS.iter().filter(|k| options.includes(k.category)).map(|k| k.name).chain(["book_translation"]).collect::<Vec<_>>().join(",");
    let saved = json!({ "scope": old_scope, "at": r#"{"device-a":5972}"# }).to_string();
    library.put_setting(CURSOR, Some(&saved)).unwrap();
    assert_eq!(library.cursor(&options, Lane::Main).unwrap(), r#"{"device-a":5972}"#);
    assert!(library.sync_restarts().unwrap().is_empty(), "nothing started over");

    // Saved in the new form, it still reads on; turning a group off does too.
    library.save_cursor(&options, r#"{"device-a":5973}"#, Lane::Main).unwrap();
    let fewer = SyncOptions { browser_history: false, ..options.clone() };
    assert_eq!(library.cursor(&fewer, Lane::Main).unwrap(), r#"{"device-a":5973}"#);
    library.save_cursor(&fewer, r#"{"device-a":5974}"#, Lane::Main).unwrap();

    // Turning one on reads everything again, and says why.
    assert_eq!(library.cursor(&options, Lane::Main).unwrap(), "");
    let restarts = library.sync_restarts().unwrap();
    assert_eq!(restarts.len(), 1);
    assert_eq!(restarts[0].reason, "You turned on Sync Nexus history");

    // A cursor from a TBV that didn't know a kind yet (0.191, before kept
    // lists) let that kind's changes go by: read again, once.
    let before_kept = KINDS.iter().filter(|k| options.includes(k.category) && k.name != "kept_list").map(|k| k.name).collect::<Vec<_>>().join(",");
    library.put_setting(CURSOR, Some(&json!({ "scope": before_kept, "at": r#"{"device-a":10}"# }).to_string())).unwrap();
    assert_eq!(library.cursor(&options, Lane::Main).unwrap(), "");
    assert_eq!(library.sync_restarts().unwrap()[0].reason, "TBV was updated and syncs more than before");
}

#[test]
fn changes_from_a_newer_tbv_are_kept_and_taken_in_after_updating() {
    let (_dir, library) = open_temp_library();
    let options = SyncOptions::default();
    let unknown = Record { kind: "from_the_future".into(), key: r#"["x"]"#.into(), data: Some(Map::new()), changed_at: "2026-12-02T01:00:00.000Z".into() };
    let older = Record { changed_at: "2026-12-01T01:00:00.000Z".into(), ..unknown.clone() };
    let retired = Record { kind: "book_translation".into(), ..unknown.clone() };
    library.sync_apply(&[unknown.clone(), older, retired], &options).unwrap();
    let parked: Vec<(String, String)> = library
        .conn
        .prepare("SELECT kind, changed_at FROM sync_parked")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .collect::<rusqlite::Result<_>>()
        .unwrap();
    assert_eq!(parked, [("from_the_future".to_string(), unknown.changed_at.clone())], "the latest only; a dropped kind is let go");
    // Still unknown: kept for later.
    assert_eq!(library.apply_parked(&options, Lane::Main).unwrap(), 0);
    let left: i64 = library.conn.query_row("SELECT COUNT(*) FROM sync_parked", [], |r| r.get(0)).unwrap();
    assert_eq!(left, 1);

    // After updating, a kind TBV knows is taken in from what was kept.
    let goal = Record {
        kind: "reading_goal".into(),
        key: r#"["goal"]"#.into(),
        data: Some(json!({ "id": "goal", "books": 30, "period": "year", "updated_at": "2026-12-02T01:00:00.000Z" }).as_object().unwrap().clone()),
        changed_at: "2026-12-02T01:00:00.000Z".into(),
    };
    library
        .conn
        .execute(
            "INSERT INTO sync_parked (lane, kind, key, changed_at, record) VALUES ('main', ?1, ?2, ?3, ?4)",
            params![goal.kind, goal.key, goal.changed_at, serde_json::to_string(&goal).unwrap()],
        )
        .unwrap();
    assert_eq!(library.apply_parked(&options, Lane::Main).unwrap(), 1);
    let books: i64 = library.conn.query_row("SELECT books FROM reading_goal", [], |r| r.get(0)).unwrap();
    assert_eq!(books, 30);
    let left: Vec<String> = library.conn.prepare("SELECT kind FROM sync_parked").unwrap().query_map([], |r| r.get(0)).unwrap().collect::<rusqlite::Result<_>>().unwrap();
    assert_eq!(left, ["from_the_future"]);
}

/// What `sync_watched` told about the place's books folder.
fn inventory_notes(device: &Device, cloud: &FakeRemote) -> Vec<(String, bool)> {
    let heard = Mutex::new(Vec::new());
    let tell = |e: SyncEvent| heard.lock().unwrap().push(e);
    let epoch = device.lib().sync_epoch();
    sync_watched(&device.library, Some(&mut cloud.clone()), None, epoch, &tell).unwrap();
    heard
        .into_inner()
        .unwrap()
        .into_iter()
        .filter_map(|e| match e {
            SyncEvent::Inventory { note, problem, .. } => Some((note, problem)),
            _ => None,
        })
        .collect()
}

#[test]
fn a_sync_looks_at_what_the_place_really_holds_and_only_logs_it() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    a.import("Dracula");
    // Files went up, so the place is listed straight after.
    let notes = inventory_notes(&a, &cloud);
    assert_eq!(notes.len(), 1, "{notes:?}");
    assert!(notes[0].0.starts_with("listed 1 book files") && notes[0].0.contains("0 recorded but not there"), "{notes:?}");
    // Nothing sent and listed under an hour ago: no second look.
    assert!(inventory_notes(&a, &cloud).is_empty());

    // The file goes missing from the place; an hour later the look says so,
    // and nothing is sent again because of it.
    let path = cloud.0.lock().unwrap().files.keys().find(|p| p.starts_with("books/")).cloned().unwrap();
    cloud.0.lock().unwrap().files.remove(&path);
    a.lib().conn.execute("UPDATE sync_inventory_runs SET listed_at = '2000-01-01T00:00:00.000Z'", []).unwrap();
    let notes = inventory_notes(&a, &cloud);
    assert!(notes[0].0.contains("1 recorded but not there") && notes[0].0.contains(&path), "{notes:?}");
    assert!(!cloud.0.lock().unwrap().files.contains_key(&path), "step 1 only watches");
    let kept: i64 = a.lib().conn.query_row("SELECT COUNT(*) FROM sync_inventory", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 0);
}

#[test]
fn a_look_that_fails_keeps_the_last_listing_and_tries_again() {
    let a = Device::new();
    let mut lib = a.lib();
    lib.keep_inventory(Lane::Main, &[("x.epub".into(), Some(3))]).unwrap();
    assert!(!lib.inventory_due(Lane::Main, false).unwrap());
    lib.inventory_failed(Lane::Main, "the network went away").unwrap();
    assert!(lib.inventory_due(Lane::Main, false).unwrap(), "an unfinished look is due again");
    let kept: i64 = lib.conn.query_row("SELECT COUNT(*) FROM sync_inventory WHERE lane = 'main'", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 1, "the last good listing stays");
    assert!(lib.inventory_due(Lane::Also, false).unwrap(), "a place never listed is due");
    // A new place (a reset) starts with no listing at all.
    lib.keep_inventory(Lane::Main, &[("x.epub".into(), Some(3))]).unwrap();
    lib.reset_sync("test").unwrap();
    assert!(lib.inventory_due(Lane::Main, false).unwrap());
    let kept: i64 = lib.conn.query_row("SELECT COUNT(*) FROM sync_inventory", [], |r| r.get(0)).unwrap();
    assert_eq!(kept, 0);
}

/// Timing at the size of embre's library (12,500 books), on a folder place:
/// `cargo test -p tbv-core --release -- --ignored inventory_at_full_size --nocapture`.
#[test]
#[ignore]
fn inventory_at_full_size() {
    use std::time::Instant;
    const N: usize = 12_500;
    let chosen = tempfile::tempdir().unwrap();
    let folder = chosen.path().join("The Bound Vigil");
    fs::create_dir_all(folder.join("books")).unwrap();
    for i in 0..N {
        fs::write(folder.join(format!("books/{i:016x}.epub")), [0u8; 16]).unwrap();
    }
    let a = Device::new();
    {
        let lib = a.lib();
        let tx = lib.conn.unchecked_transaction().unwrap();
        for i in 0..N {
            tx.execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, '2026-12-16T00:00:00Z')", [format!("books/{i:016x}.epub")]).unwrap();
        }
        tx.commit().unwrap();
    }
    let mut store = files::FolderStore::open(chosen.path()).unwrap();
    let started = Instant::now();
    let listed = files::Store::list_sizes(&mut store, "books/").unwrap();
    let listing = started.elapsed();
    let started = Instant::now();
    a.lib().keep_inventory(Lane::Main, &listed).unwrap();
    let keeping = started.elapsed();
    let mut remote = FakeRemote::default();
    for (name, _) in &listed {
        remote.0.lock().unwrap().files.insert(format!("books/{name}"), vec![0; 16]);
    }
    let started = Instant::now();
    let found = super::inventory::take(&|| Ok(a.lib()), &mut remote, Lane::Main, &SyncReport { files_sent: 1, ..Default::default() }).unwrap().unwrap();
    let whole = started.elapsed();
    println!("folder listing {N}: {listing:?}; keeping: {keeping:?}; whole look (list + keep + compare): {whole:?}; {}", found.note());
    assert_eq!(found.listed, N);
    assert!(found.missing.is_empty());
}

fn confirmed_how(device: &Device, path: &str) -> Option<String> {
    device.lib().conn.query_row("SELECT confirmed_how FROM sync_files WHERE path = ?1", [path], |r| r.get(0)).unwrap()
}

#[test]
fn a_service_confirms_what_it_lists_and_a_missing_file_loses_it() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Supabase).unwrap();
    a.set_options(json!({ "bookFiles": true }));
    let id = a.import("Dracula");
    let notes = inventory_notes(&a, &cloud);
    assert!(notes[0].0.contains("1 newly confirmed"), "{notes:?}");
    let path = cloud.0.lock().unwrap().files.keys().find(|p| p.starts_with("books/")).cloned().unwrap();
    assert_eq!(confirmed_how(&a, &path).as_deref(), Some("listed"));
    assert!(a.lib().file_in_cloud(&id).unwrap());
    assert!(a.lib().uploads_waiting().unwrap()[0].waiting == 0);

    // Gone from the place: the next whole listing takes the confirmation
    // away, so this device's copy can't be removed, and nothing is sent again.
    cloud.0.lock().unwrap().files.remove(&path);
    a.lib().conn.execute("UPDATE sync_inventory_runs SET listed_at = '2000-01-01T00:00:00.000Z'", []).unwrap();
    let notes = inventory_notes(&a, &cloud);
    assert!(notes[0].0.contains("1 no longer confirmed"), "{notes:?}");
    assert_eq!(confirmed_how(&a, &path).as_deref(), Some("differs"));
    assert!(!a.lib().file_in_cloud(&id).unwrap());
    assert!(a.lib().remove_download(&id).is_err());
    let waiting = &a.lib().uploads_waiting().unwrap()[0];
    assert_eq!((waiting.place.as_str(), waiting.synced_folder, waiting.waiting, waiting.stuck), ("Supabase", false, 1, 0));
    assert!(!cloud.0.lock().unwrap().files.contains_key(&path), "not copied again");
}

/// What the stand-in cloud app answers, by file name (unknown if not here).
static UPLOAD_ANSWERS: Mutex<Vec<(String, files::UploadState)>> = Mutex::new(Vec::new());

fn answer_uploads(paths: &[std::path::PathBuf]) -> Vec<files::UploadState> {
    let answers = UPLOAD_ANSWERS.lock().unwrap();
    paths
        .iter()
        .map(|p| {
            let name = p.file_name().unwrap().to_string_lossy();
            answers.iter().find(|(n, _)| *n == name).map(|(_, a)| *a).unwrap_or(files::UploadState::Unknown)
        })
        .collect()
}

#[test]
fn a_synced_folder_asks_its_cloud_app_about_waiting_files_only() {
    use files::UploadState::*;
    files::set_upload_checker(answer_uploads);
    UPLOAD_ANSWERS.lock().unwrap().extend([
        ("aa.epub".to_string(), Uploaded),
        ("bb.epub".to_string(), Waiting),
        ("cc.epub".to_string(), NotCloud),
        ("gg.epub".to_string(), Uploaded),
    ]);
    let chosen = tempfile::tempdir().unwrap();
    let books = chosen.path().join("The Bound Vigil").join("books");
    fs::create_dir_all(&books).unwrap();
    for name in ["aa", "bb", "cc", "dd", "gg"] {
        fs::write(books.join(format!("{name}.epub")), b"book").unwrap();
    }
    // iCloud took this one off the computer, which it only does once it's uploaded.
    fs::write(books.join(".ee.epub.icloud"), b"").unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "custom".into(), path: chosen.path().to_string_lossy().into() }).unwrap();
    {
        let lib = a.lib();
        for (name, at) in [("aa", "2099"), ("bb", "2099"), ("cc", "2099"), ("dd", "2099"), ("ee", "2099"), ("ff", "2000")] {
            lib.conn.execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, ?2)", [format!("books/{name}.epub"), format!("{at}-01-01T00:00:00.000Z")]).unwrap();
        }
        // Already confirmed: not asked about again.
        lib.conn
            .execute("INSERT INTO sync_files (path, uploaded_at, confirmed_at, confirmed_how) VALUES ('books/gg.epub', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'uploaded')", [])
            .unwrap();
    }
    // The folder's listing is only this computer's copy: it confirms nothing.
    let mut remote = FakeRemote::default();
    for name in ["aa", "bb", "cc", "dd", "ee", "gg"] {
        remote.0.lock().unwrap().files.insert(format!("books/{name}.epub"), b"book".to_vec());
    }
    let found = super::inventory::take(&|| Ok(a.lib()), &mut remote, Lane::Main, &SyncReport { files_sent: 1, ..Default::default() }).unwrap().unwrap();
    assert_eq!(found.confirmed, 0);
    assert_eq!(confirmed_how(&a, "books/aa.epub"), None);

    let note = super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap().unwrap();
    assert!(note.contains("asked its cloud app about 6"), "{note}");
    assert_eq!(confirmed_how(&a, "books/aa.epub").as_deref(), Some("uploaded"));
    assert_eq!(confirmed_how(&a, "books/cc.epub").as_deref(), Some("folder"));
    assert_eq!(confirmed_how(&a, "books/ee.epub").as_deref(), Some("uploaded"));
    for waiting in ["books/bb.epub", "books/dd.epub"] {
        assert_eq!(confirmed_how(&a, waiting), None, "{waiting}: waiting or unknown stays waiting");
    }
    // Not in the folder's listing at all: marked, so nothing can confirm it.
    assert_eq!(confirmed_how(&a, "books/ff.epub").as_deref(), Some("differs"));
    let status = a.lib().uploads_waiting().unwrap();
    assert_eq!(status.len(), 1);
    let s = &status[0];
    assert_eq!((s.place.as_str(), s.synced_folder, s.plain_folder, s.waiting, s.stuck, s.can_check), ("Your synced folder", true, true, 3, 1, true));
    assert!(note.contains("1 of them copied over a day ago"), "{note}");

    // The note left in the folder names each file still waiting and why.
    let device = a.lib().device_id().unwrap();
    let note: serde_json::Value =
        serde_json::from_slice(&fs::read(chosen.path().join("The Bound Vigil").join("diagnostics").join(format!("{device}-uploads.json"))).unwrap()).unwrap();
    let waiting = note["note"]["waiting"].as_array().unwrap();
    assert_eq!(waiting.len(), 3, "{note}");
    assert!(waiting.iter().any(|f| f["path"] == "books/ff.epub" && f["why"] == "the listing found it missing or a different size"), "{note}");
    assert!(waiting.iter().any(|f| f["path"] == "books/bb.epub" && f["why"] == "still uploading"), "{note}");
    // Next time only the three still waiting are asked about.
    let note = super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap().unwrap();
    assert!(note.contains("asked its cloud app about 3"), "{note}");
    // A reset forgets the counts.
    a.lib().reset_sync("test").unwrap();
    assert!(a.lib().uploads_waiting().unwrap().is_empty());
}

#[test]
fn a_deleted_book_is_never_waiting_on_the_place() {
    let chosen = tempfile::tempdir().unwrap();
    fs::create_dir_all(chosen.path().join("The Bound Vigil").join("books")).unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "custom".into(), path: chosen.path().to_string_lossy().into() }).unwrap();
    let id = a.import("Dracula");
    let format: String = a.lib().conn.query_row("SELECT format FROM books WHERE id = ?1", [&id], |r| r.get(0)).unwrap();
    let path = crate::ids::cloud_book_path(&id, &format);
    // Copied, and the listing then found it gone: tidied away after the delete.
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at, confirmed_how) VALUES (?1, '2026-12-01T00:00:00.000Z', 'differs')", [&path]).unwrap();
    assert!(super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap().is_some());
    assert_eq!(a.lib().uploads_waiting().unwrap()[0].waiting, 1);
    a.lib().delete_book(&id).unwrap();
    assert_eq!(super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap(), None);
    assert_eq!(a.lib().uploads_waiting().unwrap()[0].waiting, 0);
    let left: i64 = a.lib().conn.query_row("SELECT COUNT(*) FROM sync_files WHERE path = ?1", [&path], |r| r.get(0)).unwrap();
    assert_eq!(left, 0, "its note goes, so a book brought back is sent again");
    // A copy found corrupt keeps its mark while the book is in the bin, but
    // still isn't counted as waiting.
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at, confirmed_how) VALUES (?1, '2026-12-01T00:00:00.000Z', 'wrong')", [&path]).unwrap();
    assert_eq!(super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap(), None);
    assert_eq!(a.lib().uploads_waiting().unwrap()[0].waiting, 0);
    let how: Option<String> = a.lib().conn.query_row("SELECT confirmed_how FROM sync_files WHERE path = ?1", [&path], |r| r.get(0)).unwrap();
    assert_eq!(how.as_deref(), Some("wrong"));
}

#[test]
fn a_record_under_a_name_from_before_0_107_follows_the_file_once_renamed() {
    files::set_upload_checker(answer_uploads);
    let long = "ab".repeat(32);
    let short = crate::ids::book_key(&long).to_string();
    UPLOAD_ANSWERS.lock().unwrap().push((format!("{short}.epub"), files::UploadState::Uploaded));
    let chosen = tempfile::tempdir().unwrap();
    let books = chosen.path().join("The Bound Vigil").join("books");
    fs::create_dir_all(&books).unwrap();
    // Another device renamed it to its short name.
    fs::write(books.join(format!("{short}.epub")), b"book").unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "custom".into(), path: chosen.path().to_string_lossy().into() }).unwrap();
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, '2026-11-15T00:00:00.000Z')", [format!("books/{long}.epub")]).unwrap();
    let mut remote = FakeRemote::default();
    remote.0.lock().unwrap().files.insert(format!("books/{short}.epub"), b"book".to_vec());
    super::inventory::take(&|| Ok(a.lib()), &mut remote, Lane::Main, &SyncReport { files_sent: 1, ..Default::default() }).unwrap().unwrap();
    assert_eq!(confirmed_how(&a, &format!("books/{long}.epub")).as_deref(), Some("differs"), "missing under the old name");
    super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap();
    let old_left: i64 = a.lib().conn.query_row("SELECT COUNT(*) FROM sync_files WHERE path = ?1", [format!("books/{long}.epub")], |r| r.get(0)).unwrap();
    assert_eq!(old_left, 0, "the record follows the file to its short name");
    assert_eq!(confirmed_how(&a, &format!("books/{short}.epub")).as_deref(), Some("uploaded"));
    assert_eq!(a.lib().uploads_waiting().unwrap()[0].waiting, 0);

    // A copy under the new name that isn't the book's size isn't taken as it.
    let long2 = "cd".repeat(32);
    let short2 = crate::ids::book_key(&long2).to_string();
    UPLOAD_ANSWERS.lock().unwrap().push((format!("{short2}.epub"), files::UploadState::Uploaded));
    fs::write(books.join(format!("{short2}.epub")), b"cut").unwrap();
    remote.0.lock().unwrap().files.insert(format!("books/{short2}.epub"), b"cut".to_vec());
    a.lib()
        .conn
        .execute("INSERT INTO books (id, title, format, file_size, added_at) VALUES (?1, 'Carmilla', 'epub', 99, '2026-11-15T00:00:00.000Z')", [format!("sha256:{long2}")])
        .unwrap();
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, '2026-11-15T00:00:00.000Z')", [format!("books/{long2}.epub")]).unwrap();
    super::inventory::take(&|| Ok(a.lib()), &mut remote, Lane::Main, &SyncReport { files_sent: 1, ..Default::default() }).unwrap().unwrap();
    super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap();
    assert_eq!(confirmed_how(&a, &format!("books/{short2}.epub")).as_deref(), Some("differs"));
    assert_eq!(a.lib().uploads_waiting().unwrap()[0].waiting, 1);
}

#[test]
fn a_named_cloud_folder_its_app_doesnt_answer_for_keeps_its_copies() {
    files::set_upload_checker(answer_uploads);
    UPLOAD_ANSWERS.lock().unwrap().push(("hh.epub".to_string(), files::UploadState::NotCloud));
    let chosen = tempfile::tempdir().unwrap();
    let books = chosen.path().join("The Bound Vigil").join("books");
    fs::create_dir_all(&books).unwrap();
    fs::write(books.join("hh.epub"), b"book").unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "gdrive".into(), path: chosen.path().to_string_lossy().into() }).unwrap();
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at) VALUES ('books/hh.epub', '2099-01-01T00:00:00.000Z')", []).unwrap();
    let note = super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap().unwrap();
    assert!(note.contains("can't ask"), "{note}");
    assert_eq!(confirmed_how(&a, "books/hh.epub"), None);
    let s = &a.lib().uploads_waiting().unwrap()[0];
    assert_eq!((s.place.as_str(), s.plain_folder, s.waiting, s.can_check), ("Google Drive", false, 1, false));
    // The note is left even though the app can't answer for the folder.
    let device = a.lib().device_id().unwrap();
    let note = fs::read_to_string(chosen.path().join("The Bound Vigil").join("diagnostics").join(format!("{device}-uploads.json"))).unwrap();
    assert!(note.contains("books/hh.epub") && note.contains("couldn't say"), "{note}");
}

/// Timing for the first check on embre's computer (about 9,000 books waiting
/// for iCloud), with a stand-in cloud app that answers at once, so this is
/// TBV's own share: `cargo test -p tbv-core --release -- --ignored upload_check_at_full_size --nocapture`.
#[test]
#[ignore]
fn upload_check_at_full_size() {
    use std::time::Instant;
    const N: usize = 9_000;
    files::set_upload_checker(answer_uploads);
    let chosen = tempfile::tempdir().unwrap();
    let books = chosen.path().join("The Bound Vigil").join("books");
    fs::create_dir_all(&books).unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "icloud".into(), path: chosen.path().to_string_lossy().into() }).unwrap();
    {
        let lib = a.lib();
        let tx = lib.conn.unchecked_transaction().unwrap();
        for i in 0..N {
            fs::write(books.join(format!("{i:016x}.epub")), [0u8; 16]).unwrap();
            tx.execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, '2026-12-16T00:00:00.000Z')", [format!("books/{i:016x}.epub")]).unwrap();
        }
        tx.commit().unwrap();
    }
    let started = Instant::now();
    let note = super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap().unwrap();
    println!("check of {N} waiting files: {:?}; {note}", started.elapsed());
}

#[test]
fn a_file_the_listing_found_missing_isnt_confirmed_by_its_cloud_app_alone() {
    files::set_upload_checker(answer_uploads);
    UPLOAD_ANSWERS.lock().unwrap().push(("ii.epub".to_string(), files::UploadState::Uploaded));
    let chosen = tempfile::tempdir().unwrap();
    let books = chosen.path().join("The Bound Vigil").join("books");
    fs::create_dir_all(&books).unwrap();
    fs::write(books.join("ii.epub"), b"book").unwrap();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "icloud".into(), path: chosen.path().to_string_lossy().into() }).unwrap();
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at) VALUES ('books/ii.epub', '2099-01-01T00:00:00.000Z')", []).unwrap();
    let look = |remote: &mut FakeRemote| {
        a.lib().conn.execute("DELETE FROM sync_inventory_runs", []).unwrap();
        super::inventory::take(&|| Ok(a.lib()), remote, Lane::Main, &SyncReport::default()).unwrap().unwrap();
        super::inventory::check_uploads(&|| Ok(a.lib()), Lane::Main).unwrap();
    };
    // The listing lacks it: the cloud app's "uploaded" isn't enough.
    look(&mut FakeRemote::default());
    assert_eq!(confirmed_how(&a, "books/ii.epub").as_deref(), Some("differs"));
    assert!(!a.lib().conn.query_row("SELECT confirmed_at IS NOT NULL FROM sync_files WHERE path = 'books/ii.epub'", [], |r| r.get::<_, bool>(0)).unwrap());
    // Listed again: now its cloud app's word counts.
    let mut remote = FakeRemote::default();
    remote.0.lock().unwrap().files.insert("books/ii.epub".into(), b"book".to_vec());
    look(&mut remote);
    assert_eq!(confirmed_how(&a, "books/ii.epub").as_deref(), Some("uploaded"));
}

#[test]
fn a_place_no_longer_counts_as_holding_a_copy_only_an_old_version_noted() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Supabase).unwrap();
    a.set_options(json!({ "bookFiles": true }));
    let id = a.import("Dracula");
    a.sync(&cloud);
    a.lib().note_book_holdings().unwrap();
    let held = |a: &Device| -> bool {
        a.lib().conn.query_row("SELECT COALESCE(MAX(held), 0) FROM book_holders WHERE device_id = 'place:supabase' AND book_id = ?1", [&id], |r| r.get(0)).unwrap()
    };
    assert!(held(&a));
    // Not confirmed here, but marked held since confirming began: another
    // device's confirmation (a phone that asked iCloud), so it stays (embre, 18 December).
    a.lib().conn.execute("UPDATE sync_files SET confirmed_at = NULL, confirmed_how = NULL", []).unwrap();
    a.lib().note_book_holdings().unwrap();
    assert!(held(&a), "another device's confirmation stands");
    // Unless a listing finds the copy missing or at another size.
    a.lib().conn.execute("UPDATE sync_files SET confirmed_how = 'differs'", []).unwrap();
    a.lib().note_book_holdings().unwrap();
    assert!(!held(&a), "a disproved copy isn't held, whoever marked it");
    a.lib().conn.execute("UPDATE sync_files SET confirmed_how = NULL", []).unwrap();
    a.lib().conn.execute("UPDATE book_holders SET held = 1 WHERE device_id = 'place:supabase'", []).unwrap();
    // As an earlier version noted from the copy alone, before confirming began.
    a.lib().conn.execute("UPDATE book_holders SET updated_at = '2026-12-01T00:00:00.000Z' WHERE device_id = 'place:supabase'", []).unwrap();
    a.lib().note_book_holdings().unwrap();
    assert!(!held(&a));
}

#[test]
fn what_an_iphone_sees_in_icloud_counts_for_every_device_but_its_own_waiting_copies() {
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "icloud".into(), path: "/nowhere/iCloudDrive".into() }).unwrap();
    let theirs = a.import("Dracula");
    let mine = a.import("Carmilla");
    let name = |id: &str| -> (String, u64) {
        let (format, size): (String, i64) = a.lib().conn.query_row("SELECT format, file_size FROM books WHERE id = ?1", [id], |r| Ok((r.get(0)?, r.get(1)?))).unwrap();
        (crate::ids::cloud_book_path(id, &format), size as u64)
    };
    let (their_path, their_size) = name(&theirs);
    let (my_path, my_size) = name(&mine);
    // This device copied Carmilla there; iCloud hasn't said it went up.
    a.lib().conn.execute("INSERT INTO sync_files (path, uploaded_at) VALUES (?1, '2026-12-18T00:00:00.000Z')", [&my_path]).unwrap();
    let listed = vec![
        (their_path.trim_start_matches("books/").to_string(), Some(their_size)),
        (my_path.trim_start_matches("books/").to_string(), Some(my_size)),
    ];
    let held = |id: &str| -> bool {
        a.lib().conn.query_row("SELECT COALESCE(MAX(held), 0) FROM book_holders WHERE device_id = 'place:icloud' AND book_id = ?1", [id], |r| r.get(0)).unwrap()
    };
    assert_eq!(a.lib().place_holds_seen(Lane::Main, &listed).unwrap(), 1);
    assert!(held(&theirs), "another device's book iCloud shows here is in iCloud");
    assert!(!held(&mine), "this device's own copy may not have gone up yet");
    // Seen again: nothing new to write.
    assert_eq!(a.lib().place_holds_seen(Lane::Main, &listed).unwrap(), 0);
    // A different size isn't the book.
    a.lib().conn.execute("DELETE FROM book_holders", []).unwrap();
    let wrong_size = vec![(their_path.trim_start_matches("books/").to_string(), Some(their_size + 1))];
    assert_eq!(a.lib().place_holds_seen(Lane::Main, &wrong_size).unwrap(), 0);
    // Missing from a listing never takes a mark away.
    a.lib().place_holds_seen(Lane::Main, &listed).unwrap();
    a.lib().place_holds_seen(Lane::Main, &[]).unwrap();
    assert!(held(&theirs));
}

type FailsFor = Box<dyn Fn(&str) -> Option<Error> + Send>;

/// A place where uploads fail as `fails` says, by path.
struct Failing {
    inner: FakeRemote,
    fails: FailsFor,
    tried: Arc<Mutex<Vec<String>>>,
}

impl Remote for Failing {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.inner.push(records)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.inner.pull(after, limit)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        if path.starts_with("books/") {
            self.tried.lock().unwrap().push(path.to_string());
        }
        match (self.fails)(path) {
            Some(e) => Err(e),
            None => self.inner.upload(path, file),
        }
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.inner.download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        self.inner.list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        self.inner.list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.inner.remove(path)
    }
}

fn failing(inner: &FakeRemote, fails: impl Fn(&str) -> Option<Error> + Send + 'static) -> (Failing, Arc<Mutex<Vec<String>>>) {
    let tried = Arc::new(Mutex::new(Vec::new()));
    (Failing { inner: inner.clone(), fails: Box::new(fails), tried: tried.clone() }, tried)
}

#[test]
fn one_file_that_fails_doesnt_stop_the_rest() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    let ids: Vec<String> = ["Dracula", "Carmilla", "Frankenstein"].iter().map(|t| a.import(t)).collect();
    let bad = crate::ids::cloud_book_path(&ids[0], "epub");
    let bad_too = bad.clone();
    let (mut remote, _) = failing(&cloud, move |p| (p == bad_too).then(|| Error::Cloud("the connection was reset".into())));
    let report = sync_once(&a.library, &mut remote).unwrap();
    assert_eq!(report.skipped_files.len(), 1);
    let sent: Vec<String> = cloud.0.lock().unwrap().files.keys().filter(|p| p.starts_with("books/")).cloned().collect();
    assert_eq!(sent.len(), 2, "the other two went: {sent:?}");
    // Noted, and tried again a day later, not at the next sync.
    let (mut remote, tried) = failing(&cloud, |_| None);
    sync_once(&a.library, &mut remote).unwrap();
    assert!(tried.lock().unwrap().is_empty());
    a.lib().conn.execute("UPDATE sync_files SET failed_at = '2000-01-01T00:00:00.000Z' WHERE path = ?1", [&bad]).unwrap();
    sync_once(&a.library, &mut remote).unwrap();
    assert_eq!(*tried.lock().unwrap(), [bad]);
}

#[test]
fn a_full_place_pauses_its_uploads_and_says_so() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Supabase).unwrap();
    a.set_options(json!({ "bookFiles": true }));
    for t in ["Dracula", "Carmilla", "Frankenstein"] {
        a.import(t);
    }
    let (mut remote, tried) = failing(&cloud, |p| p.starts_with("books/").then(|| Error::Rejected("your Supabase is full".into())));
    sync_once(&a.library, &mut remote).unwrap();
    assert_eq!(tried.lock().unwrap().len(), 1, "no more are tried once it's full");
    let pauses = a.lib().sync_status().unwrap().upload_pauses;
    assert_eq!(pauses.len(), 1);
    assert_eq!((pauses[0].place.as_str(), pauses[0].reason.as_str()), ("Supabase", "your Supabase is full"));
    // Not held against the file: it isn't marked as failed.
    let failed: i64 = a.lib().conn.query_row("SELECT COUNT(*) FROM sync_files WHERE failed_at IS NOT NULL", [], |r| r.get(0)).unwrap();
    assert_eq!(failed, 0);
    // While paused, nothing is tried; once the time's up, uploads go again and the pause ends.
    sync_once(&a.library, &mut remote).unwrap();
    assert_eq!(tried.lock().unwrap().len(), 1);
    a.lib().set_setting("sync.upload_pause.main", r#"{"place":"Supabase","reason":"x","until":"2000-01-01T00:00:00.000Z"}"#).unwrap();
    let (mut remote, tried) = failing(&cloud, |_| None);
    sync_once(&a.library, &mut remote).unwrap();
    assert_eq!(tried.lock().unwrap().len(), 3);
    assert!(a.lib().sync_status().unwrap().upload_pauses.is_empty());
}

#[test]
fn files_failing_one_after_another_stop_sending_for_this_sync() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    for i in 0..7 {
        a.import(&format!("Book {i}"));
    }
    let (mut remote, tried) = failing(&cloud, |p| p.starts_with("books/").then(|| Error::Cloud("status 500".into())));
    assert!(sync_once(&a.library, &mut remote).is_err());
    assert_eq!(tried.lock().unwrap().len(), 5);
}

#[test]
fn a_downloaded_file_that_isnt_the_book_is_never_added() {
    let cloud = FakeRemote::default();
    let (a, b) = (Device::new(), Device::new());
    a.set_options(json!({ "bookFiles": true }));
    let id = a.import("Dracula");
    a.sync(&cloud);
    b.lib().set_sync_provider(&Provider::Supabase).unwrap();
    b.sync(&cloud);
    // Something else sits under its name in the place.
    let path = crate::ids::cloud_book_path(&id, "epub");
    let other = tempfile::tempdir().unwrap();
    let file = other.path().join("Carmilla.epub");
    write_test_epub(&file, "Carmilla", "Le Fanu", true);
    cloud.0.lock().unwrap().files.insert(path.clone(), fs::read(&file).unwrap());
    b.lib().conn.execute("INSERT OR REPLACE INTO sync_files (path, uploaded_at, confirmed_at, confirmed_how) VALUES (?1, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'listed')", [&path]).unwrap();
    let books_before = b.lib().library_page(&crate::model::LibraryQuery::default()).unwrap().books.len();
    let err = download_book(&b.library, &mut cloud.clone(), &id).unwrap_err().to_string();
    assert!(err.contains("fingerprint"), "{err}");
    assert_eq!(b.lib().library_page(&crate::model::LibraryQuery::default()).unwrap().books.len(), books_before, "Carmilla wasn't added");
    assert_eq!(b.lib().book(&id).unwrap().unwrap().availability, Availability::Cloud);
    assert_eq!(confirmed_how(&b, &path).as_deref(), Some("wrong"));
    // A listing of the place, which has no copy here to compare sizes with,
    // doesn't take it back.
    b.lib().conn.execute("DELETE FROM sync_inventory_runs", []).unwrap();
    super::inventory::take(&|| Ok(b.lib()), &mut cloud.clone(), Lane::Main, &SyncReport::default()).unwrap().unwrap();
    assert_eq!(confirmed_how(&b, &path).as_deref(), Some("wrong"));
    assert!(!b.lib().file_in_cloud(&id).unwrap());
}

#[test]
fn a_new_device_knows_what_a_service_holds_from_the_location_list() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    for d in [&a, &b] {
        d.lib().set_sync_provider(&Provider::Supabase).unwrap();
    }
    a.set_options(json!({ "bookFiles": true }));
    let id = a.import("Dracula");
    a.sync(&cloud);
    // b sent and fetched nothing, yet its own listing puts the book on the
    // Location list, so b knows the place has it.
    b.sync(&cloud);
    assert!(b.lib().file_in_cloud(&id).unwrap());
    let held: i64 = b.lib().conn.query_row("SELECT held FROM book_holders WHERE device_id = 'place:supabase' AND book_id = ?1", [&id], |r| r.get(0)).unwrap();
    assert_eq!(held, 1);

    // Gone from the place: b's next whole listing takes it off the list.
    let path = cloud.0.lock().unwrap().files.keys().find(|p| p.starts_with("books/")).cloned().unwrap();
    cloud.0.lock().unwrap().files.remove(&path);
    b.lib().conn.execute("UPDATE sync_inventory_runs SET listed_at = '2000-01-01T00:00:00.000Z'", []).unwrap();
    b.sync(&cloud);
    assert!(!b.lib().file_in_cloud(&id).unwrap());
}

#[test]
fn a_synced_folder_listing_never_puts_a_book_on_the_location_list() {
    let chosen = tempfile::tempdir().unwrap();
    let cloud = FakeRemote::default();
    let a = Device::new();
    a.lib().set_sync_provider(&Provider::Folder { service: "icloud".into(), path: chosen.path().display().to_string() }).unwrap();
    a.set_options(json!({ "bookFiles": true }));
    let id = a.import("Dracula");
    a.sync(&cloud);
    // Copied, but iCloud hasn't said it's uploaded: not in the cloud.
    assert!(!a.lib().file_in_cloud(&id).unwrap());
}


/// Checks every book's cloud copy byte for byte, as TBV does before it
/// removes a download (verify.rs).
fn check_copies<R: Remote + 'static>(device: &Device, main: R, also: Option<Box<dyn Remote>>) -> verify::VerifyReport {
    let ids: Vec<String> = device.lib().conn.prepare("SELECT id FROM books").unwrap().query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    let temp = tempfile::tempdir().unwrap();
    let (mut main, mut also) = (Some(Box::new(main) as Box<dyn Remote>), also);
    let mut open = |lane: Lane| -> Result<Option<Box<dyn Remote>>> {
        Ok(match lane {
            Lane::Main => main.take(),
            Lane::Also => also.take(),
        })
    };
    verify::verify_before_removing(&device.library, &ids, &mut open, &temp.path().join("check")).unwrap()
}

#[test]
fn a_download_goes_only_once_the_cloud_copy_is_checked_byte_for_byte() {
    let cloud = FakeRemote::default();
    let pc = Device::new();
    pc.lib().set_sync_provider(&Provider::Supabase).unwrap();
    pc.set_options(json!({ "bookFiles": true }));
    let good = pc.import("Dracula");
    let bad = pc.import("Carmilla");
    pc.sync(&cloud);
    // Listed at the right size: in the cloud, but not checked yet.
    assert!(pc.lib().file_in_cloud(&good).unwrap());
    assert!(pc.lib().remove_download(&good).unwrap_err().to_string().contains("Verification failed"));
    // Carmilla's copy in the place gets spoiled, at the same size.
    let path = tidying::book_path(&bad);
    {
        let mut c = cloud.0.lock().unwrap();
        let bytes = c.files.get_mut(&path).unwrap();
        let last = bytes.len() - 1;
        bytes[last] ^= 0xff;
    }
    let report = check_copies(&pc, cloud.clone(), None);
    assert_eq!((report.checked, report.same, report.differs), (2, 1, 1), "{report:?}");
    pc.lib().remove_download(&good).unwrap();
    assert!(pc.lib().remove_download(&bad).is_err(), "the only good copy stays");
    assert!(!pc.lib().file_in_cloud(&bad).unwrap());
    // Checked once: not asked about again.
    assert_eq!(check_copies(&pc, cloud.clone(), None).checked, 0);
    // A listing at the right size doesn't put the spoiled copy back on the list…
    pc.lib().conn.execute("UPDATE sync_inventory_runs SET listed_at = '2000-01-01T00:00:00.000Z'", []).unwrap();
    pc.sync(&cloud);
    // …and that sync sent the good copy over it, which then checks out.
    let here = fs::read(pc.lib().own_copy(&bad).unwrap().unwrap()).unwrap();
    assert_eq!(cloud.0.lock().unwrap().files[&path], here, "the good copy was sent over the spoiled one");
    let report = check_copies(&pc, cloud.clone(), None);
    assert_eq!((report.checked, report.same), (1, 1), "{report:?}");
    pc.lib().remove_download(&bad).unwrap();
}


#[test]
fn a_book_sent_to_a_place_with_fingerprints_is_checked_as_it_goes() {
    let cloud = FakeRemote::default();
    cloud.0.lock().unwrap().fingerprints = true;
    let pc = Device::new();
    pc.lib().set_sync_provider(&Provider::Supabase).unwrap();
    pc.set_options(json!({ "bookFiles": true }));
    let book = pc.import("Dracula");
    pc.sync(&cloud);
    // Checked when sent: nothing more to ask before its download goes.
    assert_eq!(check_copies(&pc, cloud.clone(), None).checked, 0);
    pc.lib().remove_download(&book).unwrap();
}

/// A light sync, with what it says it did.
fn light_sync(device: &Device, cloud: &FakeRemote) -> (SyncReport, Vec<String>) {
    let events = Mutex::new(Vec::new());
    let tell = |e: SyncEvent| events.lock().unwrap().push(format!("{e:?}"));
    let epoch = device.lib().sync_epoch();
    let mut remote = cloud.clone();
    let report = sync_records_watched(&device.library, Some(&mut remote as &mut dyn Remote), None, epoch, &tell).unwrap();
    (report, events.into_inner().unwrap())
}

#[test]
fn a_reading_place_goes_by_a_light_sync_without_any_file_work() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    let book = a.import("Wuthering Heights");
    a.sync(&cloud);
    b.sync(&cloud);

    tick();
    a.lib().save_position(&book, &locator(0.4)).unwrap();
    assert!(!a.lib().sync_waiting_needs_files().unwrap(), "a reading place needs no file work");
    let lists = cloud.0.lock().unwrap().book_lists;
    let (report, events) = light_sync(&a, &cloud);
    assert_eq!(report.sent, 1);
    assert!(!events.iter().any(|e| e.contains("Files") || e.starts_with("Inventory") || e.starts_with("File ")), "{events:?}");
    assert_eq!(cloud.0.lock().unwrap().book_lists, lists, "the books folder isn't listed");

    // The other device takes it in by a light sync too, with no file work to follow.
    let (report, _) = light_sync(&b, &cloud);
    assert_eq!(report.received, 1);
    assert!(!report.needs_files);
    assert_eq!(b.lib().book(&book).unwrap().unwrap().total_progression, Some(0.4));
}

#[test]
fn a_new_book_never_goes_by_a_light_sync_alone() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    a.set_options(json!({ "bookFiles": true }));
    b.set_options(json!({ "bookFiles": true }));
    a.sync(&cloud);
    b.sync(&cloud);

    let book = a.import("Carmilla");
    assert!(a.lib().sync_waiting_needs_files().unwrap(), "a new book waiting asks for a full sync");
    a.sync(&cloud);
    assert!(!a.lib().sync_waiting_needs_files().unwrap());

    // Arriving by a light sync, it asks for a full one, which brings its cover.
    let (report, _) = light_sync(&b, &cloud);
    assert!(report.received > 0);
    assert!(report.needs_files, "a new book needs its files");
    assert!(b.lib().book(&book).unwrap().is_some());
    assert!(b.sync(&cloud).files_received > 0, "the full sync that follows brings its files");
}

/// Phase 0A (24 December): a change file found empty is never forgotten.
/// It stays an open gap in its own table, which a restart of the sync
/// position can't empty, it shows in the sync menu, and only reading the
/// file whole closes it.
#[test]
fn a_passed_over_change_file_stays_a_gap_until_read_whole() {
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder {
        service: "icloud".into(),
        path: folder.path().display().to_string(),
    };
    let (a, b) = (Device::new(), Device::new());
    for device in [&a, &b] {
        device.lib().set_sync_provider(&provider).unwrap();
    }
    let sync = |device: &Device| {
        let mut cloud = device.lib().connect().unwrap().unwrap();
        sync_once(&device.library, &mut cloud).unwrap()
    };
    let mut books = Vec::new();
    for title in ["One", "Two", "Three"] {
        books.push(a.import(title));
        sync(&a);
        tick();
    }
    let changes = folder.path().join(files::LIBRARY_FOLDER).join("changes");
    let writer = fs::read_dir(&changes)
        .unwrap()
        .next()
        .unwrap()
        .unwrap()
        .file_name()
        .to_string_lossy()
        .into_owned();
    let mut names: Vec<_> = fs::read_dir(changes.join(&writer))
        .unwrap()
        .map(|e| e.unwrap().path())
        .collect();
    names.sort();
    assert!(names.len() >= 3, "{names:?}");
    let second = names[1].clone();
    let number: u64 = second
        .file_stem()
        .unwrap()
        .to_string_lossy()
        .parse()
        .unwrap();
    let good = fs::read(&second).unwrap();
    fs::write(&second, b"").unwrap();

    // Found empty, then passed over once it's been so a while.
    sync(&b);
    let key = Lane::Main.cursor_key();
    let saved = b.lib().setting(key).unwrap().unwrap();
    let mut cursor: Cursor = serde_json::from_str(&saved).unwrap();
    let mut at: BTreeMap<String, u64> =
        serde_json::from_str(cursor.at.as_deref().unwrap()).unwrap();
    let eight_days_ago = files::unix_now() - 8 * 24 * 60 * 60;
    at.insert(format!("{writer}@unreadable{number}"), eight_days_ago);
    cursor.at = Some(serde_json::to_string(&at).unwrap());
    b.lib()
        .put_setting(key, Some(&serde_json::to_string(&cursor).unwrap()))
        .unwrap();
    sync(&b);
    let gaps = |device: &Device| -> Vec<(String, i64, String, i64)> {
        device
            .lib()
            .conn
            .prepare("SELECT device, batch, state, first_seen FROM sync_gaps")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?)))
            .unwrap()
            .map(|r| r.unwrap())
            .collect()
    };
    let open = gaps(&b);
    assert_eq!(open.len(), 1, "{open:?}");
    assert_eq!(
        (open[0].0.as_str(), open[0].1, open[0].2.as_str()),
        (writer.as_str(), number as i64, "open")
    );
    assert!(
        open[0].3 as u64 > eight_days_ago,
        "kept with the time it was first found"
    );
    // A week on: not forgotten, and shown as "1 update awaiting repair".
    b.lib()
        .conn
        .execute(
            "UPDATE sync_gaps SET first_seen = ?1",
            [eight_days_ago as i64],
        )
        .unwrap();
    sync(&b);
    assert_eq!(gaps(&b)[0].2, "open");
    let behind = b.lib().behind().unwrap();
    assert_eq!(
        behind.iter().map(|x| x.repair).sum::<u32>(),
        1,
        "{behind:?}"
    );

    // Importing again adds nothing twice.
    let at = b.lib().saved_cursor_at(Lane::Main).unwrap();
    let library = b.lib();
    let id: String = library
        .conn
        .query_row("SELECT library FROM sync_gaps", [], |r| r.get(0))
        .unwrap();
    assert_eq!(library.import_gaps(Lane::Main, &id, &at).unwrap(), 0);
    // The sync position started over (a restart, or a category turned on): the gap stays.
    library.put_setting(key, None).unwrap();
    drop(library);
    sync(&b);
    assert_eq!(gaps(&b)[0].2, "open", "a fresh start doesn't close it");

    // The good copy comes: read whole, so the gap closes.
    fs::write(&second, &good).unwrap();
    sync(&b);
    assert_eq!(gaps(&b)[0].2, "recovered");
    assert_eq!(
        b.lib()
            .behind()
            .unwrap()
            .iter()
            .map(|x| x.repair)
            .sum::<u32>(),
        0
    );
    for book in &books {
        assert!(
            b.lib().book(book).unwrap().is_some(),
            "every change came through"
        );
    }
}

/// The computer's own sync position on 24 December, whose passed-over file
/// 0.251.44 would have forgotten a week on.
#[test]
fn passed_over_files_in_an_old_sync_position_become_gaps_once() {
    let (_dir, library) = open_temp_library();
    let old = files::unix_now() - 9 * 24 * 60 * 60;
    let cursor = format!(
        r#"{{"dev-x":199,"dev-p":1817,"dev-p@skipped1667":{old},"dev-p@unreadable1900":{old}}}"#
    );
    assert_eq!(library.import_gaps(Lane::Main, "lib", &cursor).unwrap(), 2);
    assert_eq!(
        library.import_gaps(Lane::Main, "lib", &cursor).unwrap(),
        0,
        "nothing twice"
    );
    assert_eq!(
        library.import_gaps(Lane::Main, "", &cursor).unwrap(),
        0,
        "Supabase keeps none"
    );
    assert_eq!(
        library.open_gaps(Lane::Main, "lib").unwrap(),
        vec![("dev-p".into(), 1667, old), ("dev-p".into(), 1900, old)]
    );
    assert!(
        library.open_gaps(Lane::Also, "lib").unwrap().is_empty(),
        "each place keeps its own"
    );
    let back = files::cursor_with_gaps(
        r#"{"dev-p":10}"#,
        &library.open_gaps(Lane::Main, "lib").unwrap(),
    );
    assert!(
        back.contains("dev-p@skipped1667") && back.contains("dev-p@skipped1900"),
        "{back}"
    );
}

/// Gaps of a place no longer synced stay for the record, but don't show.
#[test]
fn only_the_places_synced_now_show_updates_awaiting_repair() {
    let (_dir, mut library) = open_temp_library();
    let old = files::unix_now() - 24 * 60 * 60;
    library.import_gaps(Lane::Main, "old-place", &format!(r#"{{"dev-p":5,"dev-p@skipped3":{old}}}"#)).unwrap();
    let repair = |l: &Library| l.behind().unwrap().iter().map(|b| b.repair).sum::<u32>();
    assert_eq!(repair(&library), 0, "no place synced yet");
    library.put_setting(&lane_library_key(Lane::Main), Some("old-place")).unwrap();
    assert_eq!(repair(&library), 1);
    library.put_setting(&lane_library_key(Lane::Main), Some("new-place")).unwrap();
    assert_eq!(repair(&library), 0, "another library now");
    library.reset_sync("test").unwrap();
    assert_eq!(library.open_gaps(Lane::Main, "old-place").unwrap().len(), 1, "kept for the record");
}

/// Phase 0B (25 December): the phone's change file 1667 was empty on the
/// computer and on the phone too. The computer sends a state list; the
/// phone sends again what it has newer; the gap closes as state checked,
/// and nothing the computer changed since is overwritten.
#[test]
fn a_file_broken_everywhere_is_put_right_by_a_state_check() {
    let folder = tempfile::tempdir().unwrap();
    let provider = Provider::Folder { service: "icloud".into(), path: folder.path().display().to_string() };
    let (phone, pc) = (Device::new(), Device::new());
    for device in [&phone, &pc] {
        device.lib().set_sync_provider(&provider).unwrap();
    }
    let sync = |device: &Device| {
        let mut cloud = device.lib().connect().unwrap().unwrap();
        sync_once(&device.library, &mut cloud).unwrap()
    };
    let (one, two) = (phone.import("One"), phone.import("Two"));
    sync(&phone);
    sync(&pc);
    let root = folder.path().join(files::LIBRARY_FOLDER);
    let writer = phone.lib().device_id().unwrap();
    let names = || {
        let mut n: Vec<_> = fs::read_dir(root.join("changes").join(&writer)).unwrap().map(|e| e.unwrap().path()).collect();
        n.sort();
        n
    };
    // The file that breaks: both favourites. Then one more after it.
    tick();
    phone.lib().set_favorite(&one, true).unwrap();
    phone.lib().set_favorite(&two, true).unwrap();
    sync(&phone);
    let broken = names().last().unwrap().clone();
    let number: u64 = broken.file_stem().unwrap().to_string_lossy().parse().unwrap();
    tick();
    phone.import("Three");
    sync(&phone);
    fs::write(&broken, b"").unwrap();

    // The computer passes it over, and changes one of the two since.
    sync(&pc);
    let key = Lane::Main.cursor_key();
    let mut cursor: Cursor = serde_json::from_str(&pc.lib().setting(key).unwrap().unwrap()).unwrap();
    let mut at: BTreeMap<String, u64> = serde_json::from_str(cursor.at.as_deref().unwrap()).unwrap();
    at.insert(format!("{writer}@unreadable{number}"), files::unix_now() - 3600);
    cursor.at = Some(serde_json::to_string(&at).unwrap());
    pc.lib().put_setting(key, Some(&serde_json::to_string(&cursor).unwrap())).unwrap();
    sync(&pc);
    assert!(!pc.lib().book(&two).unwrap().unwrap().favorite, "lost with the file");
    tick();
    pc.lib().set_favorite(&one, false).unwrap();
    pc.lib().set_favorite(&one, true).unwrap();
    pc.lib().set_favorite(&one, false).unwrap();
    sync(&pc);

    // The phone can't write it again: its own copy is the same broken one.
    sync(&phone);
    // The computer sends its state list, the phone answers, the computer reads the answer.
    sync(&pc);
    assert!(root.join("state").exists(), "a state list was sent");
    sync(&phone);
    sync(&phone);
    sync(&pc);

    let gaps: Vec<(String, String)> = pc.lib().conn.prepare("SELECT state, IFNULL(resolution, '') FROM sync_gaps").unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?))).unwrap().map(|r| r.unwrap()).collect();
    assert_eq!(gaps, vec![("recovered".to_string(), "state checked".to_string())]);
    assert!(pc.lib().book(&two).unwrap().unwrap().favorite, "what the file held came back");
    assert!(!pc.lib().book(&one).unwrap().unwrap().favorite, "the computer's later change stands");
    let saved = pc.lib().saved_cursor_at(Lane::Main).unwrap();
    assert!(!saved.contains(&format!("@skipped{number}")) && !saved.contains(&format!("@unreadable{number}")), "{saved}");
    let lists = fs::read_dir(root.join("state")).map(|d| d.flat_map(|e| fs::read_dir(e.unwrap().path()).unwrap()).count()).unwrap_or(0);
    assert_eq!(lists, 0, "the state list is taken away once answered");
    // And nothing more happens.
    sync(&phone);
    let report = sync(&pc);
    assert_eq!(report.received, 0, "{report:?}");

    // A second file broken everywhere from the same device: its list gets a
    // new number, so the first answer can't close it before its changes come.
    let three = phone.import("Four");
    sync(&phone);
    sync(&pc);
    tick();
    phone.lib().set_favorite(&three, true).unwrap();
    sync(&phone);
    let second = names().last().unwrap().clone();
    let number2: u64 = second.file_stem().unwrap().to_string_lossy().parse().unwrap();
    tick();
    phone.import("Five");
    sync(&phone);
    fs::write(&second, b"").unwrap();
    let mut cursor: Cursor = serde_json::from_str(&pc.lib().setting(key).unwrap().unwrap()).unwrap();
    let mut at: BTreeMap<String, u64> = serde_json::from_str(cursor.at.as_deref().unwrap()).unwrap();
    at.insert(format!("{writer}@unreadable{number2}"), files::unix_now() - 3600);
    cursor.at = Some(serde_json::to_string(&at).unwrap());
    pc.lib().put_setting(key, Some(&serde_json::to_string(&cursor).unwrap())).unwrap();
    sync(&pc);
    assert!(!pc.lib().book(&three).unwrap().unwrap().favorite, "lost with the second file");
    sync(&phone);
    sync(&pc);
    assert!(!pc.lib().book(&three).unwrap().unwrap().favorite, "the first answer doesn't close the second gap");
    let open: Vec<String> = pc.lib().conn.prepare("SELECT state FROM sync_gaps WHERE batch = ?1").unwrap()
        .query_map([number2 as i64], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect();
    assert_eq!(open, vec!["open".to_string()]);
    sync(&phone);
    sync(&phone);
    sync(&pc);
    assert!(pc.lib().book(&three).unwrap().unwrap().favorite, "the second file's change came back");
    let recovered: i64 = pc.lib().conn.query_row("SELECT COUNT(*) FROM sync_gaps WHERE resolution = 'state checked'", [], |r| r.get(0)).unwrap();
    assert_eq!(recovered, 2);
}

#[test]
fn a_book_marked_unread_stops_being_last_read_on_every_device() {
    let cloud = FakeRemote::default();
    let a = Device::new();
    let b = Device::new();
    let earlier = a.import("Carmilla");
    let book = a.import("Dracula");
    {
        let lib = a.lib();
        lib.open_book(&earlier).unwrap();
        tick();
        lib.open_book(&book).unwrap();
        lib.save_position(&book, &locator(0.4)).unwrap();
        lib.save_annotation(&AnnotationInput {
            id: None,
            book_id: book.clone(),
            kind: AnnotationKind::Highlight,
            excerpt: "Listen to them".into(),
            note: Some("The children of the night".into()),
            color: Some("amber".into()),
            locator: locator(0.3),
        })
        .unwrap();
    }
    a.sync(&cloud);
    b.sync(&cloud);
    assert!(b.lib().book(&book).unwrap().unwrap().last_opened_at.is_some());

    tick();
    a.lib().set_status(&book, ReadStatus::Unread).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);
    let mark = |device: &Device| -> String { device.lib().conn.query_row("SELECT at FROM unread_marks WHERE book_id = ?1", [&book], |r| r.get(0)).unwrap() };
    assert_eq!(mark(&b), mark(&a), "marked when it was marked, not when it arrived");
    for device in [&a, &b] {
        let lib = device.lib();
        let unread = lib.book(&book).unwrap().unwrap();
        assert_eq!(unread.status, ReadStatus::Unread);
        assert!(unread.last_opened_at.is_none(), "no longer the last one read");
        assert!(lib.book(&earlier).unwrap().unwrap().last_opened_at.is_some(), "the book read before it leads now");
        assert_eq!(lib.book_annotations(&book).unwrap().len(), 1, "highlights and notes stay");
    }

    // Opened again, it's the last one read again.
    tick();
    b.lib().open_book(&book).unwrap();
    b.sync(&cloud);
    a.sync(&cloud);
    assert!(a.lib().book(&book).unwrap().unwrap().last_opened_at.is_some());
}

#[test]
fn resonance_series_pins_survive_an_older_device_and_its_update() {
    // embre, 28 December: adding, unpinning and syncing while another device is
    // on 0.251.72 mustn't lose or bring back a pin once that device updates.
    let options = SyncOptions::default();
    let (_a, newer) = open_temp_library();
    newer.set_resonance_series_pin("The Expanse", true).unwrap();
    newer.set_resonance_series_pin("Dune", true).unwrap();
    let pinned = newer.sync_outbox(&options, 100).unwrap().into_iter().filter(|r| r.kind == "resonance_series_pin").collect::<Vec<_>>();
    assert_eq!(pinned.len(), 2);
    newer.sync_mark_sent(&pinned).unwrap();
    newer.set_resonance_series_pin("Dune", false).unwrap();
    let unpinned = newer.sync_outbox(&options, 100).unwrap().into_iter().filter(|r| r.kind == "resonance_series_pin").collect::<Vec<_>>();
    assert_eq!(unpinned.len(), 1);

    // The older device didn't know the kind: it kept every change for later
    // (sync/mod.rs merge parks unknown kinds), in whatever order they came.
    let (_b, older) = open_temp_library();
    for record in unpinned.iter().chain(&pinned) {
        older
            .conn
            .execute(
                "INSERT INTO sync_parked (lane, kind, key, changed_at, record) VALUES ('main', ?1, ?2, ?3, ?4)
                 ON CONFLICT (lane, kind, key) DO UPDATE SET changed_at = excluded.changed_at, record = excluded.record
                 WHERE excluded.changed_at >= sync_parked.changed_at",
                params![record.kind, record.key, record.changed_at, serde_json::to_string(record).unwrap()],
            )
            .unwrap();
    }
    // After it updates, it takes them in: Dune stays unpinned, The Expanse pinned.
    older.apply_parked(&options, Lane::Main).unwrap();
    assert_eq!(older.resonance_series_pins().unwrap(), ["The Expanse"]);
    // And a late copy of the older pin doesn't bring Dune back.
    older.sync_apply(&pinned, &options).unwrap();
    assert_eq!(older.resonance_series_pins().unwrap(), ["The Expanse"]);
    // Archive series pins are a separate list.
    assert!(older.archive_series_pins().unwrap().is_empty());
}

/// A reading-place record as a device on 0.251.73 or older sends it: the
/// status rides along, and there's no `book_status` record.
fn old_progress(book: &str, status: &str, progression: f64) -> Record {
    tick();
    Record {
        kind: "book_progress".into(),
        key: json!([book]).to_string(),
        data: Some(json!({ "status": status, "total_progression": progression, "resume_locator": null, "last_opened_at": now_utc(), "finished_at": null }).as_object().unwrap().clone()),
        changed_at: now_utc(),
    }
}

#[test]
fn a_device_that_hadnt_heard_of_a_drop_cant_undo_it() {
    // embre's mixed-version rule (28 December): an older device must never
    // undo a newer, intentional drop, whatever order the changes arrive in.
    let cloud = FakeRemote::default();
    let (a, b) = (Device::new(), Device::new());
    let book = a.import("Carmilla");
    a.lib().set_status(&book, ReadStatus::InProgress).unwrap();
    a.sync(&cloud);
    b.sync(&cloud);

    tick();
    a.lib().set_status(&book, ReadStatus::Dropped).unwrap();
    let outbox = a.lib().sync_outbox(&SyncOptions::default(), 100).unwrap();
    assert!(outbox.iter().any(|r| r.kind == "book_status"), "the status goes in its own record");
    a.sync(&cloud);

    // A device on 0.251.73 saves its page afterwards, still "In progress".
    let stale = old_progress(&book, "in_progress", 0.6);
    a.lib().sync_apply(std::slice::from_ref(&stale), &SyncOptions::default()).unwrap();
    let here = a.lib().book(&book).unwrap().unwrap();
    assert_eq!(here.status, ReadStatus::Dropped, "the Drop stays");
    assert_eq!(here.total_progression, Some(0.6), "the reading place is still taken");

    // Another updated device gets the stale save first, then the Drop.
    b.lib().sync_apply(std::slice::from_ref(&stale), &SyncOptions::default()).unwrap();
    b.sync(&cloud);
    assert_eq!(b.lib().book(&book).unwrap().unwrap().status, ReadStatus::Dropped);
    // An updated device's own later page save doesn't undo it either.
    tick();
    b.lib().save_position(&book, &locator(0.7)).unwrap();
    b.sync(&cloud);
    a.sync(&cloud);
    assert_eq!(a.lib().book(&book).unwrap().unwrap().status, ReadStatus::Dropped);

    // Brought back on purpose on an updated device: that travels, and an
    // older device's stale "Dropped" doesn't drop it again.
    tick();
    b.lib().set_status(&book, ReadStatus::InProgress).unwrap();
    b.sync(&cloud);
    a.sync(&cloud);
    assert_eq!(a.lib().book(&book).unwrap().unwrap().status, ReadStatus::InProgress);
    a.lib().sync_apply(&[old_progress(&book, "dropped", 0.7)], &SyncOptions::default()).unwrap();
    assert_eq!(a.lib().book(&book).unwrap().unwrap().status, ReadStatus::InProgress);
}

#[test]
fn statuses_from_before_the_update_are_kept_and_ordinary_ones_still_flow() {
    // A book dropped before updating (no stamp yet) stays dropped; a book an
    // older device finishes, with no Drop involved and no status changed here
    // since updating, still follows it.
    let (_dir, library) = crate::library::tests::open_temp_library();
    let tx = library.conn.unchecked_transaction().unwrap();
    for (id, status) in [("sha256:dropped", "dropped"), ("sha256:reading", "in_progress")] {
        tx.execute("INSERT INTO books (id, title, authors, format, file_size, added_at, status) VALUES (?1, 'T', '[]', 'epub', 1, '2026-01-01T00:00:00Z', ?2)", params![id, status]).unwrap();
    }
    tx.commit().unwrap();
    let options = SyncOptions::default();
    library.sync_apply(&[old_progress("sha256:dropped", "in_progress", 0.2), old_progress("sha256:reading", "read", 1.0)], &options).unwrap();
    let status = |id: &str| -> String { library.conn.query_row("SELECT status FROM books WHERE id = ?1", [id], |r| r.get(0)).unwrap() };
    assert_eq!(status("sha256:dropped"), "dropped");
    assert_eq!(status("sha256:reading"), "read");
    // An older device can't drop one either: statuses change on updated devices.
    library.sync_apply(&[old_progress("sha256:reading", "dropped", 1.0)], &options).unwrap();
    assert_eq!(status("sha256:reading"), "read");
}
