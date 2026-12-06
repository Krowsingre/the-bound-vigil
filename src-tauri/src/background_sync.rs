//! Syncing while TBV is closed, on iPhone and iPad. iOS wakes TBV in the
//! background now and then (Background App Refresh: how often is up to
//! iOS, which learns when TBV gets used), and TBV syncs once, so it's
//! already caught up the next time it opens. The waking is booked in the
//! iOS plugin (BackgroundWork.swift); this answers it.

use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};

use crate::sync::SyncWorker;

static WORKER: OnceLock<Arc<SyncWorker>> = OnceLock::new();

/// iOS gives a background refresh about 30 seconds in all.
const OPENING_AT_MOST: Duration = Duration::from_secs(8);
const SYNC_AT_MOST: Duration = Duration::from_secs(20);

/// The sync worker has started.
pub fn ready(worker: Arc<SyncWorker>) {
    let _ = WORKER.set(worker);
}

/// Called by the iOS plugin when iOS wakes TBV to sync. `done` is told
/// whether the sync finished in time.
#[no_mangle]
pub extern "C" fn tbv_background_sync(done: extern "C" fn(bool)) {
    std::thread::spawn(move || {
        // Woken from closed, TBV may still be opening.
        let began = Instant::now();
        let worker = loop {
            if let Some(worker) = WORKER.get() {
                break Some(worker);
            }
            if began.elapsed() > OPENING_AT_MOST {
                break None;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let finished = worker.is_some_and(|w| w.sync_in_background(SYNC_AT_MOST));
        crate::activity::background(if finished { "Synced while TBV was away" } else { "Sync while TBV was away" }, (!finished).then(|| TIME_RAN_OUT.to_string()));
        done(finished);
    });
}

const TIME_RAN_OUT: &str = "iOS's time ran out. The rest waits for the next sync.";

/// A longer background sync, which iOS runs later (often while charging)
/// when one was cut short. `done` is told whether it finished.
#[no_mangle]
pub extern "C" fn tbv_background_sync_long(done: extern "C" fn(bool)) {
    std::thread::spawn(move || {
        let began = Instant::now();
        let worker = loop {
            if let Some(worker) = WORKER.get() {
                break Some(worker);
            }
            if began.elapsed() > OPENING_AT_MOST {
                break None;
            }
            std::thread::sleep(Duration::from_millis(100));
        };
        let finished = worker.is_some_and(|w| w.sync_in_background(LONG_SYNC_AT_MOST));
        crate::activity::background(if finished { "Finished a longer sync while TBV was away" } else { "Longer sync while TBV was away" }, (!finished).then(|| TIME_RAN_OUT.to_string()));
        done(finished);
    });
}

/// iOS gives a longer background task a few minutes, and ends it sooner if the phone is needed.
const LONG_SYNC_AT_MOST: Duration = Duration::from_secs(10 * 60);

/// Called by the iOS plugin as TBV leaves the screen: waits for a sync
/// under way to finish, up to `FINISH_AT_MOST` (iOS gives about 30
/// seconds). `done` is told whether nothing is left running.
#[no_mangle]
pub extern "C" fn tbv_finish_sync(done: extern "C" fn(bool)) {
    std::thread::spawn(move || {
        let Some(worker) = WORKER.get() else {
            done(true);
            return;
        };
        // Leaving TBV sends what's waiting: that sync starts a moment later.
        std::thread::sleep(STARTING);
        if !worker.is_busy() {
            done(true);
            return;
        }
        let began = Instant::now();
        while worker.is_busy() && began.elapsed() < FINISH_AT_MOST {
            std::thread::sleep(Duration::from_millis(200));
        }
        let finished = !worker.is_busy();
        crate::activity::background(if finished { "Finished the sync after you left TBV" } else { "Sync after you left TBV" }, (!finished).then(|| "iOS's time ran out. TBV asked iOS for a longer sync later.".to_string()));
        done(finished);
    });
}

const FINISH_AT_MOST: Duration = Duration::from_secs(25);
const STARTING: Duration = Duration::from_millis(1500);

/// Seconds iOS should wait before waking TBV to sync in the background, by
/// the schedule chosen in Attune › Sync; 0 means don't book one at all
/// ("Only when I ask").
#[no_mangle]
pub extern "C" fn tbv_background_sync_after() -> i64 {
    crate::sync::background_refresh_after().map_or(0, |after| after.as_secs() as i64)
}
