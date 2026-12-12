// The connections are to one database, not per-page copies. A small pool
// caps concurrent reads and keeps a slot for the foreground page so optional
// counts/background work cannot occupy every reader.
use std::sync::{Condvar, Mutex};

/// Who a read is for.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Lane {
    /// The page on screen, or something the person just asked for.
    Front,
    /// Counts and other work the page can wait a moment for.
    Background,
    /// Long looks through the whole library: one at a time, never in the way.
    Scan,
}

pub(crate) struct ReadPool<T> {
    available: Mutex<Vec<T>>,
    wake: Condvar,
    capacity: usize,
}

impl<T> ReadPool<T> {
    pub(crate) fn new(connections: Vec<T>) -> Self {
        Self { capacity: connections.len(), available: Mutex::new(connections), wake: Condvar::new() }
    }

    /// A reader for work in this lane: background work leaves one reader
    /// for the page on screen, and long scans leave one more for ordinary
    /// background reads, so View info, a book's page or the Archive never
    /// queue behind a scan of the whole library (embre's log, 11 December:
    /// View info waited 61 s).
    pub(crate) fn take_in(&self, lane: Lane) -> Result<Option<ReadLease<'_, T>>, String> {
        if self.capacity == 0 {
            return Ok(None);
        }
        let wanted = match lane {
            Lane::Front => 0,
            Lane::Background => 1,
            Lane::Scan => 2,
        };
        let reserved = wanted.min(self.capacity - 1);
        let mut ready = self.available.lock().map_err(|_| "library readers are unavailable".to_string())?;
        while ready.len() <= reserved {
            ready = self.wake.wait(ready).map_err(|_| "library readers are unavailable".to_string())?;
        }
        Ok(Some(ReadLease { pool: self, reader: ready.pop() }))
    }
}

pub(crate) struct ReadLease<'a, T> {
    pool: &'a ReadPool<T>,
    reader: Option<T>,
}

impl<T> ReadLease<'_, T> {
    pub(crate) fn get(&self) -> &T {
        self.reader.as_ref().expect("a read lease holds a connection")
    }
}

impl<T> Drop for ReadLease<'_, T> {
    fn drop(&mut self) {
        if let (Ok(mut available), Some(reader)) = (self.pool.available.lock(), self.reader.take()) {
            available.push(reader);
            self.pool.wake.notify_all();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn visible_page_can_read_while_background_work_has_a_connection() {
        let pool = ReadPool::new(vec![1, 2]);
        let held = pool.take_in(Lane::Background).unwrap().unwrap();
        std::thread::scope(|s| {
            let (send, recv) = mpsc::channel();
            let readers = &pool;
            s.spawn(move || {
                let foreground = readers.take_in(Lane::Front).unwrap().unwrap();
                send.send(*foreground.get()).unwrap();
            });
            assert_ne!(*held.get(), recv.recv_timeout(Duration::from_secs(2)).unwrap());
        });
    }

    #[test]
    fn a_long_scan_leaves_readers_for_background_and_the_page() {
        let pool = ReadPool::new(vec![1, 2, 3]);
        let scan = pool.take_in(Lane::Scan).unwrap().unwrap();
        // A second scan waits; ordinary background work and the page don't.
        let background = pool.take_in(Lane::Background).unwrap().unwrap();
        let front = pool.take_in(Lane::Front).unwrap().unwrap();
        assert_eq!(pool.available.lock().unwrap().len(), 0);
        drop((scan, background, front));
        assert_eq!(pool.available.lock().unwrap().len(), 3);
    }

    #[test]
    fn empty_pool_uses_the_callers_fallback_and_leases_return() {
        assert!(ReadPool::<u8>::new(vec![]).take_in(Lane::Background).unwrap().is_none());
        let pool = ReadPool::new(vec![7]);
        assert_eq!(*pool.take_in(Lane::Background).unwrap().unwrap().get(), 7);
        assert_eq!(*pool.take_in(Lane::Front).unwrap().unwrap().get(), 7);
    }
}
