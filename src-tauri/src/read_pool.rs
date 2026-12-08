// The connections are to one database, not per-page copies. A small pool
// caps concurrent reads and keeps a slot for the foreground page so optional
// counts/background work cannot occupy every reader.
use std::sync::{Condvar, Mutex};

pub(crate) struct ReadPool<T> {
    available: Mutex<Vec<T>>,
    wake: Condvar,
    capacity: usize,
}

impl<T> ReadPool<T> {
    pub(crate) fn new(connections: Vec<T>) -> Self {
        Self { capacity: connections.len(), available: Mutex::new(connections), wake: Condvar::new() }
    }

    pub(crate) fn take(&self, foreground: bool) -> Result<Option<ReadLease<'_, T>>, String> {
        if self.capacity == 0 {
            return Ok(None);
        }
        let reserved = usize::from(!foreground && self.capacity > 1);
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
        let held = pool.take(false).unwrap().unwrap();
        std::thread::scope(|s| {
            let (send, recv) = mpsc::channel();
            let readers = &pool;
            s.spawn(move || {
                let foreground = readers.take(true).unwrap().unwrap();
                send.send(*foreground.get()).unwrap();
            });
            assert_ne!(*held.get(), recv.recv_timeout(Duration::from_secs(2)).unwrap());
        });
    }

    #[test]
    fn empty_pool_uses_the_callers_fallback_and_leases_return() {
        assert!(ReadPool::<u8>::new(vec![]).take(false).unwrap().is_none());
        let pool = ReadPool::new(vec![7]);
        assert_eq!(*pool.take(false).unwrap().unwrap().get(), 7);
        assert_eq!(*pool.take(true).unwrap().unwrap().get(), 7);
    }
}
