// SPDX-License-Identifier: GPL-3.0-or-later
//! What `git_status` keeps between calls. The editor and the explorers read the status of the
//! folders they show every few seconds (from every window), and on hosts each git command is a
//! command over SSH:
//!
//! - Where a folder's repository is (`git rev-parse`) is remembered for [`FOUND_TTL`], and
//!   looked up again at once when reading the status there fails (the repository moved or is
//!   gone). Folders outside a repository are not remembered: one can be made at any time.
//! - Requests for the same folder share a reading: one that comes while another runs waits
//!   for it, then shares the next reading with the others that waited (a reading that started
//!   before a request was made may predate the change it was made for, so it is not shared).
//!
//! The repository's filters are not remembered (see `status_in`).

use super::{FoundRepo, GitStatus};
use crate::error::CmdResult;
use parking_lot::Mutex;
use std::collections::HashMap;
use std::future::Future;
use std::sync::{Arc, LazyLock};
use std::time::{Duration, Instant};

/// How long where a folder's repository is is remembered.
const FOUND_TTL: Duration = Duration::from_mins(1);

/// Where the repositories of folders are, by `source\npath`, and since when.
static FOUND: LazyLock<Mutex<HashMap<String, (Instant, FoundRepo)>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// The repository of folder `key` (`source\npath`), if it was found less than [`FOUND_TTL`] ago.
pub(super) fn found(key: &str) -> Option<FoundRepo> {
    found_at(&FOUND, key, Instant::now())
}

fn found_at(
    map: &Mutex<HashMap<String, (Instant, FoundRepo)>>,
    key: &str,
    now: Instant,
) -> Option<FoundRepo> {
    let map = map.lock();
    let (at, found) = map.get(key)?;
    (now.duration_since(*at) < FOUND_TTL).then(|| found.clone())
}

/// Remembers that folder `key` is in repository `found`.
pub(super) fn remember(key: &str, found: FoundRepo) {
    remember_at(&FOUND, key, found, Instant::now());
}

fn remember_at(
    map: &Mutex<HashMap<String, (Instant, FoundRepo)>>,
    key: &str,
    found: FoundRepo,
    now: Instant,
) {
    let mut map = map.lock();
    // Folders no longer read (a closed session's, a folder no longer shown) go.
    map.retain(|_, (at, _)| now.duration_since(*at) < FOUND_TTL);
    map.insert(key.to_owned(), (now, found));
}

/// Forgets where folder `key`'s repository is.
pub(super) fn forget(key: &str) {
    FOUND.lock().remove(key);
}

type Reading = CmdResult<Option<GitStatus>>;

/// A folder's readings: the last one, with when it started.
type Flight<T> = Arc<tokio::sync::Mutex<Option<(Instant, T)>>>;

static FLIGHTS: LazyLock<Mutex<HashMap<String, Flight<Reading>>>> =
    LazyLock::new(|| Mutex::new(HashMap::new()));

/// Runs `read` for folder `key`, or shares a reading of it (see the module documentation).
pub(super) async fn single_flight(key: &str, read: impl Future<Output = Reading>) -> Reading {
    shared(&FLIGHTS, key, read).await
}

async fn shared<T: Clone>(
    flights: &Mutex<HashMap<String, Flight<T>>>,
    key: &str,
    read: impl Future<Output = T>,
) -> T {
    let asked = Instant::now();
    let flight = flights.lock().entry(key.to_owned()).or_default().clone();
    let result = {
        let mut last = flight.lock().await;
        match last.as_ref() {
            // Started after this request: it reflects what the request was made for.
            Some((started, result)) if *started > asked => result.clone(),
            _ => {
                let started = Instant::now();
                let result = read.await;
                *last = Some((started, result.clone()));
                result
            }
        }
    };
    // The folder's entry goes once no request waits on it (the map holds one reference, this
    // request another).
    let mut map = flights.lock();
    if Arc::strong_count(&flight) == 2 {
        map.remove(key);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn repo(top: &str) -> FoundRepo {
        FoundRepo {
            top: top.to_owned(),
            root: top.to_owned(),
            git_dir: format!("{top}/.git"),
        }
    }

    #[test]
    fn remembers_where_a_repository_is_for_a_while() {
        let map = Mutex::new(HashMap::new());
        let t0 = Instant::now();
        remember_at(&map, "a", repo("/r"), t0);
        assert_eq!(
            found_at(&map, "a", t0 + Duration::from_secs(30)),
            Some(repo("/r"))
        );
        assert_eq!(found_at(&map, "a", t0 + FOUND_TTL), None);
        assert_eq!(found_at(&map, "b", t0), None);
        // Old entries go when another is remembered.
        remember_at(&map, "b", repo("/s"), t0 + FOUND_TTL);
        assert_eq!(map.lock().len(), 1);
    }

    #[tokio::test]
    async fn shares_readings_that_start_after_a_request() {
        let flights = Mutex::new(HashMap::new());
        let runs = AtomicUsize::new(0);
        let (go, wait) = tokio::sync::oneshot::channel::<()>();
        let read = |n: usize| {
            let runs = &runs;
            async move {
                runs.fetch_add(1, Ordering::SeqCst);
                n
            }
        };
        // The first reading runs until `go`; two requests come meanwhile.
        let first = shared(&flights, "k", async {
            let _ = wait.await;
            read(1).await
        });
        let second = async {
            tokio::task::yield_now().await;
            shared(&flights, "k", read(2)).await
        };
        let third = async {
            tokio::task::yield_now().await;
            shared(&flights, "k", read(3)).await
        };
        let release = async {
            tokio::task::yield_now().await;
            tokio::task::yield_now().await;
            let _ = go.send(());
        };
        let (a, b, c, ()) = tokio::join!(first, second, third, release);
        // The first reading started before the others asked: they share the next one.
        assert_eq!(a, 1);
        assert_eq!(b, 2);
        assert_eq!(c, 2);
        assert_eq!(runs.load(Ordering::SeqCst), 2);
        // Nothing is kept once no request waits.
        assert!(flights.lock().is_empty());
        // A later request reads again.
        assert_eq!(shared(&flights, "k", read(4)).await, 4);
    }
}
