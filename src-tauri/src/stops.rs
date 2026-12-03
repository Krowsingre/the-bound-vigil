//! The Stop buttons on downloads (cloud books, Nexus's own downloads, Libram
//! and Audiobookshelf). Each download runs under a name; Stop sets its flag,
//! its next write fails (see `tbv_core::stop`), and the partial file goes.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use tbv_core::stop::STOPPED;

static RUNNING: Mutex<Option<HashMap<String, Arc<AtomicBool>>>> = Mutex::new(None);

/// Runs a download under `name` so it can be stopped. A stopped download
/// ends with "Stopped.", whatever went wrong as it ended; one that finished
/// just as Stop was pressed counts as finished.
pub fn run<T>(name: &str, work: impl FnOnce() -> tbv_core::Result<T>) -> tbv_core::Result<T> {
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut running) = RUNNING.lock() {
        running.get_or_insert_with(HashMap::new).insert(name.to_string(), flag.clone());
    }
    let out = tbv_core::stop::watching(flag.clone(), work);
    if let Ok(mut running) = RUNNING.lock() {
        if let Some(running) = running.as_mut() {
            if running.get(name).is_some_and(|f| Arc::ptr_eq(f, &flag)) {
                running.remove(name);
            }
        }
    }
    match out {
        Err(_) if flag.load(Ordering::Relaxed) => Err(tbv_core::stop::error()),
        other => other,
    }
}

/// Downloads that take turns: at most `most` run at once, the rest wait.
pub struct Turns {
    /// How many are running in all, and how many to each site.
    running: Mutex<(usize, Option<HashMap<String, usize>>)>,
    freed: std::sync::Condvar,
    most: usize,
    most_per_site: usize,
}

impl Turns {
    /// At most `most` at once in all, and `most_per_site` to any one site.
    pub const fn new(most: usize, most_per_site: usize) -> Self {
        Self { running: Mutex::new((0, None)), freed: std::sync::Condvar::new(), most, most_per_site }
    }

    /// Waits for a turn for `site`; None if `flag` (Stop) is set while waiting.
    fn take(&self, flag: &AtomicBool, site: &str) -> Option<Turn<'_>> {
        let mut running = self.running.lock().ok()?;
        loop {
            if flag.load(Ordering::Relaxed) {
                return None;
            }
            let (all, sites) = &mut *running;
            let sites = sites.get_or_insert_with(HashMap::new);
            let here = sites.get(site).copied().unwrap_or(0);
            if *all < self.most && here < self.most_per_site {
                *all += 1;
                sites.insert(site.to_string(), here + 1);
                return Some(Turn(self, site.to_string()));
            }
            running = self.freed.wait_timeout(running, std::time::Duration::from_millis(300)).ok()?.0;
        }
    }
}

struct Turn<'a>(&'a Turns, String);

impl Drop for Turn<'_> {
    fn drop(&mut self) {
        if let Ok(mut running) = self.0.running.lock() {
            let (all, sites) = &mut *running;
            *all = all.saturating_sub(1);
            if let Some(sites) = sites.as_mut() {
                match sites.get(&self.1).copied() {
                    Some(n) if n > 1 => {
                        sites.insert(self.1.clone(), n - 1);
                    }
                    _ => {
                        sites.remove(&self.1);
                    }
                }
            }
        }
        self.0.freed.notify_all();
    }
}

/// What a download that stopped receiving says.
pub fn stalled_message(seconds: u64) -> String {
    format!("The site stopped sending the file (nothing came for {seconds} seconds). Retry may work.")
}

/// Runs a download under `name` as `run` does, but waits for a turn in `turns`
/// first (`on_turn` is told when it starts), and does the work on a thread of
/// its own, so Stop works even while it waits, and a site that stops sending
/// part-way ends it after `stall` with nothing new (`progress` says how much
/// has come). A transfer that can't be stopped at once is left to end by
/// itself; `abandoned` then tidies up after it (embre, 3 December: downloads
/// queued together stalled and got stuck).
#[allow(clippy::too_many_arguments)]
pub fn run_in_turn<T: Send + 'static>(
    name: &str,
    turns: &Turns,
    site: &str,
    stall: std::time::Duration,
    on_turn: impl FnOnce(),
    progress: impl Fn() -> Option<u64>,
    work: impl FnOnce() -> tbv_core::Result<T> + Send + 'static,
    abandoned: impl FnOnce() + Send + 'static,
) -> tbv_core::Result<T> {
    use std::sync::mpsc::{channel, RecvTimeoutError};
    let flag = Arc::new(AtomicBool::new(false));
    if let Ok(mut running) = RUNNING.lock() {
        running.get_or_insert_with(HashMap::new).insert(name.to_string(), flag.clone());
    }
    let forget = || {
        if let Ok(mut running) = RUNNING.lock() {
            if let Some(running) = running.as_mut() {
                if running.get(name).is_some_and(|f| Arc::ptr_eq(f, &flag)) {
                    running.remove(name);
                }
            }
        }
    };
    let Some(turn) = turns.take(&flag, site) else {
        forget();
        return Err(tbv_core::stop::error());
    };
    on_turn();
    let (done, answer) = channel();
    let worker = flag.clone();
    std::thread::spawn(move || {
        let out = tbv_core::stop::watching(worker, work);
        if done.send(out).is_err() {
            abandoned();
        }
    });
    let mut seen = (progress(), std::time::Instant::now());
    let mut stalled = false;
    let out = loop {
        match answer.recv_timeout(std::time::Duration::from_millis(500)) {
            Ok(out) => break out,
            Err(RecvTimeoutError::Disconnected) => break Err(tbv_core::Error::Unsuitable("The download ended without a result.".into())),
            Err(RecvTimeoutError::Timeout) => {
                if flag.load(Ordering::Relaxed) {
                    break Err(tbv_core::stop::error());
                }
                let now = progress();
                if now != seen.0 {
                    seen = (now, std::time::Instant::now());
                } else if seen.1.elapsed() >= stall {
                    stalled = true;
                    // Its next write fails, if anything more ever comes.
                    flag.store(true, Ordering::Relaxed);
                    break Err(tbv_core::Error::Unsuitable(stalled_message(stall.as_secs())));
                }
            }
        }
    };
    drop(turn);
    forget();
    match out {
        Err(_) if !stalled && flag.load(Ordering::Relaxed) => Err(tbv_core::stop::error()),
        other => other,
    }
}

/// Whether an error is a download that was stopped.
pub fn was_stopped(error: &str) -> bool {
    error == STOPPED
}

/// Stops one download. False if it isn't running (it may have just finished).
pub fn stop(name: &str) -> bool {
    RUNNING.lock().ok().and_then(|r| r.as_ref().and_then(|r| r.get(name).cloned())).is_some_and(|flag| {
        flag.store(true, Ordering::Relaxed);
        true
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;

    #[test]
    fn a_stopped_download_ends_stopped_and_leaves_the_list() {
        let (started, go) = (std::sync::mpsc::channel(), std::sync::mpsc::channel::<()>());
        let (tell, wait) = (started.0, go.1);
        let worker = std::thread::spawn(move || {
            run("book:one", || {
                tell.send(()).unwrap();
                wait.recv().unwrap();
                let mut sink = tbv_core::stop::watched(Vec::new());
                sink.write_all(b"more").map_err(tbv_core::Error::from)
            })
        });
        started.1.recv().unwrap();
        assert!(stop("book:one"));
        go.0.send(()).unwrap();
        let ended = worker.join().unwrap();
        assert!(matches!(&ended, Err(e) if was_stopped(&e.to_string())));
        assert!(!stop("book:one"), "it's off the list once it ends");
    }

    #[test]
    fn downloads_wait_their_turn_and_a_waiting_one_can_be_stopped() {
        static TURNS: Turns = Turns::new(1, 1);
        let (started, go) = (std::sync::mpsc::channel(), std::sync::mpsc::channel::<()>());
        let (tell, wait) = (started.0, std::sync::Mutex::new(Some(go.1)));
        let first = std::thread::spawn(move || {
            let wait = wait.lock().unwrap().take().unwrap();
            run_in_turn("web:first", &TURNS, "a", std::time::Duration::from_secs(60), || (), || None, move || {
                tell.send(()).unwrap();
                wait.recv().unwrap();
                Ok(1)
            }, || ())
        });
        started.1.recv().unwrap();
        let second = std::thread::spawn(|| run_in_turn("web:second", &TURNS, "a", std::time::Duration::from_secs(60), || panic!("no turn yet"), || None, || Ok(2), || ()));
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(stop("web:second"), "a waiting download can be stopped");
        assert!(matches!(second.join().unwrap(), Err(e) if was_stopped(&e.to_string())));
        go.0.send(()).unwrap();
        assert_eq!(first.join().unwrap().unwrap(), 1);
        let third = run_in_turn("web:third", &TURNS, "a", std::time::Duration::from_secs(60), || (), || None, || Ok(3), || ()).unwrap();
        assert_eq!(third, 3, "the turn came back");
    }

    #[test]
    fn a_download_with_nothing_coming_ends_as_stalled() {
        static TURNS: Turns = Turns::new(2, 2);
        let (tidied, was_tidied) = std::sync::mpsc::channel();
        let (release, held) = std::sync::mpsc::channel::<()>();
        let out = run_in_turn("web:stalled", &TURNS, "a", std::time::Duration::from_secs(1), || (), || Some(5), move || {
            let _ = held.recv();
            Ok(())
        }, move || tidied.send(()).unwrap());
        assert!(matches!(&out, Err(e) if e.to_string() == stalled_message(1)));
        release.send(()).unwrap();
        was_tidied.recv_timeout(std::time::Duration::from_secs(5)).expect("the stalled transfer is tidied up when it ends");
    }

    #[test]
    fn one_site_takes_three_turns_at_most_and_others_go_alongside() {
        static TURNS: Turns = Turns::new(6, 3);
        let never = AtomicBool::new(false);
        let held: Vec<_> = (0..3).map(|_| TURNS.take(&never, "a.example").unwrap()).collect();
        let stopped = AtomicBool::new(true);
        assert!(TURNS.take(&stopped, "a.example").is_none(), "a fourth to the same site waits (and can be stopped while it does)");
        let others: Vec<_> = (0..3).map(|_| TURNS.take(&never, "b.example").unwrap()).collect();
        assert!(TURNS.take(&stopped, "c.example").is_none(), "six in all at most");
        drop(held);
        assert!(TURNS.take(&never, "c.example").is_some());
        drop(others);
    }
}
