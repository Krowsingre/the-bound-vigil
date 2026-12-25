//! One listing of a place's books folder per sync (embre, 17 December).
//!
//! Sending, copying between two places and the inventory each need to know
//! what's in `books/`. Rather than each asking the place again (up to four
//! times a sync, each a dozen requests to an online service at ~12,500
//! books), the first ask is kept for the rest of the sync and brought up to
//! date as TBV uploads and removes files there.

use std::collections::BTreeMap;
use std::path::Path;

use super::{Behind, Page, Record, Remote};
use crate::error::Result;

const BOOKS: &str = "books/";

/// A place, with its books folder listed at most once while this lasts.
pub(crate) struct Listed<'a> {
    inner: &'a mut dyn Remote,
    books: Option<Vec<(String, Option<u64>)>>,
    /// How many times the place itself was asked (for tests).
    pub(crate) asked: u32,
}

impl<'a> Listed<'a> {
    pub(crate) fn new(inner: &'a mut dyn Remote) -> Self {
        Self { inner, books: None, asked: 0 }
    }

    fn books(&mut self) -> Result<&mut Vec<(String, Option<u64>)>> {
        if self.books.is_none() {
            self.asked += 1;
            self.books = Some(self.inner.list_sizes(BOOKS)?);
        }
        Ok(self.books.as_mut().expect("just listed"))
    }

    /// The name of `path` inside the books folder, if it's there.
    fn in_books(path: &str) -> Option<&str> {
        path.strip_prefix(BOOKS).filter(|name| !name.is_empty() && !name.contains('/'))
    }
}

impl Remote for Listed<'_> {
    fn push(&mut self, records: &[Record]) -> Result<()> {
        self.inner.push(records)
    }
    fn pull(&mut self, after: &str, limit: usize) -> Result<Page> {
        self.inner.pull(after, limit)
    }
    fn pull_reading(&mut self, after: &str, limit: usize, reading: &mut dyn FnMut(u32, u32)) -> Result<Page> {
        self.inner.pull_reading(after, limit, reading)
    }
    fn upload(&mut self, path: &str, file: &Path) -> Result<()> {
        self.inner.upload(path, file)?;
        if let (Some(name), Some(books)) = (Self::in_books(path), self.books.as_mut()) {
            let size = std::fs::metadata(file).ok().map(|m| m.len());
            books.retain(|(n, _)| n != name);
            books.push((name.to_string(), size));
        }
        Ok(())
    }
    fn download(&mut self, path: &str, to: &Path) -> Result<bool> {
        self.inner.download(path, to)
    }
    fn list(&mut self, folder: &str) -> Result<Vec<String>> {
        if folder == BOOKS {
            return Ok(self.books()?.iter().map(|(n, _)| n.clone()).collect());
        }
        self.inner.list(folder)
    }
    fn list_sizes(&mut self, folder: &str) -> Result<Vec<(String, Option<u64>)>> {
        if folder == BOOKS {
            return Ok(self.books()?.clone());
        }
        self.inner.list_sizes(folder)
    }
    fn remove(&mut self, path: &str) -> Result<()> {
        self.inner.remove(path)?;
        if let (Some(name), Some(books)) = (Self::in_books(path), self.books.as_mut()) {
            books.retain(|(n, _)| n != name);
        }
        Ok(())
    }
    fn read_range(&mut self, path: &str, start: u64, end: u64) -> Result<Option<(Vec<u8>, u64)>> {
        self.inner.read_range(path, start, end)
    }
    fn fingerprint(&mut self, path: &str) -> Result<Option<super::verify::Fingerprint>> {
        self.inner.fingerprint(path)
    }
    fn covers_follow_files(&self) -> bool {
        self.inner.covers_follow_files()
    }
    fn note_this_device(&mut self, books: u64, label: &str) -> Result<()> {
        self.inner.note_this_device(books, label)
    }
    fn behind(&mut self, cursor: &str) -> Result<Vec<Behind>> {
        self.inner.behind(cursor)
    }
    fn sync_notes(&mut self) -> Vec<String> {
        self.inner.sync_notes()
    }
    fn wake_key(&mut self) -> Result<Option<String>> {
        self.inner.wake_key()
    }
    fn shorten_book_names(&mut self) -> Result<u32> {
        let renamed = self.inner.shorten_book_names()?;
        if renamed > 0 {
            self.books = None;
        }
        Ok(renamed)
    }
    fn tidy_changes(&mut self) -> Result<Option<String>> {
        self.inner.tidy_changes()
    }
    fn note_missing(&mut self, path: &str, missing: bool) -> Result<()> {
        self.inner.note_missing(path, missing)
    }
    fn library_id(&self) -> String {
        self.inner.library_id()
    }
    fn note_cache(&self) -> Option<String> {
        self.inner.note_cache()
    }
    fn load_note_cache(&mut self, saved: &str) {
        self.inner.load_note_cache(saved)
    }
    fn watch_gaps(&mut self, gaps: Vec<(String, u64)>) {
        self.inner.watch_gaps(gaps)
    }
    fn recovered_gaps(&mut self) -> Vec<(String, u64)> {
        self.inner.recovered_gaps()
    }
    fn device_labels(&mut self) -> BTreeMap<String, String> {
        self.inner.device_labels()
    }
    fn write_sync_diagnostics(&mut self) -> Result<()> {
        self.inner.write_sync_diagnostics()
    }
    fn cannot_rewrite_for_me(&mut self) -> BTreeMap<String, Vec<u64>> {
        self.inner.cannot_rewrite_for_me()
    }
    fn write_state_list(&mut self, writer: &str, g: u64, bytes: &[u8]) -> Result<()> {
        self.inner.write_state_list(writer, g, bytes)
    }
    fn remove_state_list(&mut self, writer: &str, g: u64) -> Result<()> {
        self.inner.remove_state_list(writer, g)
    }
    fn state_answers(&mut self) -> BTreeMap<String, (u64, u64)> {
        self.inner.state_answers()
    }
    fn state_lists_for_me(&mut self) -> Result<Vec<(String, u64)>> {
        self.inner.state_lists_for_me()
    }
    fn read_state_list(&mut self, reader: &str, g: u64) -> Result<Option<Vec<u8>>> {
        self.inner.read_state_list(reader, g)
    }
    fn answer_state_list(&mut self, reader: &str, g: u64) {
        self.inner.answer_state_list(reader, g)
    }
    fn answered_in_note(&mut self, reader: &str) -> Option<u64> {
        self.inner.answered_in_note(reader)
    }
    fn forget_gaps(&mut self, gaps: &[(String, u64)]) {
        self.inner.forget_gaps(gaps)
    }
    fn missing_elsewhere(&mut self) -> Result<Vec<String>> {
        self.inner.missing_elsewhere()
    }
}
