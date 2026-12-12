// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal control with `tw` from inside terminals (`tw run`, `tw send`, `tw key`,
//! `tw capture`, `tw wait`, `tw events`, `tw ls`, `tw close`), and links that `tw open URL` or
//! `termwire-browser` (the `$BROWSER` of SSH sessions) ask to open in the browser.
//!
//! The shell integration announces a request with `OSC 633 ; P ; TermwireCtl=<nonce>;<dir>`
//! (see [`term_intel::control`]); the request itself, with the session's key, is in a private
//! folder on the terminal's machine, which [`inband`] reads over the session's own file
//! channel (the local disk, or the SSH session's SFTP). Requests that do not carry the key are
//! ignored without an answer. The calls go through the same tools, approvals, read-only mode,
//! host scope, secret masking and activity log as AI agents (see [`crate::agent`]), as caller
//! `tw` in that terminal. A second key, given to SSH shells for `termwire-browser`, only opens
//! links (see [`term_intel::control::KeyScope`]).
//!
//! Bounds: at most [`MAX_ACTIVE`] requests of a terminal at a time, a burst of
//! [`BURST`] and then [`RATE`] requests a second, and a folder is taken once.

mod inband;

use parking_lot::Mutex;
use std::collections::VecDeque;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::Instant;
use tauri::Manager;
use term_intel::Notice;
use tokio::sync::broadcast;

/// Requests of one terminal that may run at once (`tw events` and waits count).
const MAX_ACTIVE: usize = 8;
/// Requests one terminal may make at once before the rate applies.
const BURST: f64 = 20.0;
/// Requests a second, after the burst.
const RATE: f64 = 5.0;
/// Request folders remembered, so that a report printed again is not taken twice.
const SEEN: usize = 64;

/// What `tw events` follows.
#[derive(Debug, Clone)]
pub enum ControlEvent {
    Notice(Notice),
    /// The terminal's session ended.
    Closed,
}

/// Terminal control of one session (see the [module docs](self)).
pub struct SessionControl {
    app: tauri::AppHandle,
    id: String,
    /// The shell integration's key; empty: no request is trusted.
    key: String,
    /// The key that only opens links (for `$BROWSER`); empty: none.
    link_key: String,
    events: broadcast::Sender<ControlEvent>,
    limits: Mutex<Limits>,
    active: AtomicUsize,
    /// The connection id `tw` in this terminal calls the tools with (0: none yet).
    connection: AtomicU64,
    /// Where the shell's commands sent to the background run (none: as its own jobs).
    place: Mutex<Option<crate::sessions::jobs::Place>>,
}

struct Limits {
    tokens: f64,
    at: Instant,
    seen: VecDeque<String>,
}

impl std::fmt::Debug for SessionControl {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SessionControl")
            .field("id", &self.id)
            .finish_non_exhaustive()
    }
}

impl Drop for SessionControl {
    fn drop(&mut self) {
        zeroize::Zeroize::zeroize(&mut self.key);
        zeroize::Zeroize::zeroize(&mut self.link_key);
    }
}

impl SessionControl {
    pub fn new(app: tauri::AppHandle, id: String, key: String, link_key: String) -> Self {
        let (events, _) = broadcast::channel(256);
        Self {
            app,
            id,
            key,
            link_key,
            events,
            limits: Mutex::new(Limits {
                tokens: BURST,
                at: Instant::now(),
                seen: VecDeque::new(),
            }),
            active: AtomicUsize::new(0),
            connection: AtomicU64::new(0),
            place: Mutex::new(None),
        }
    }

    /// Where the shell's commands sent to the background run (see
    /// [`crate::sessions::jobs`]): set before the shell gets its variables ([`Self::vars`]).
    pub fn set_place(&self, place: Option<crate::sessions::jobs::Place>) {
        *self.place.lock() = place;
    }

    pub fn place(&self) -> Option<crate::sessions::jobs::Place> {
        self.place.lock().clone()
    }

    /// The variables the shell integration gets (see [`term_intel::scripts::Control`]).
    pub fn vars(&self) -> Option<term_intel::scripts::Control<'_>> {
        term_intel::control::valid_key(&self.key).then_some(term_intel::scripts::Control {
            key: &self.key,
            terminal: &self.id,
            link_key: None,
            background: self.place.lock().is_some(),
        })
    }

    /// [`Self::vars`] with the key for links: the shell sets `$BROWSER` to `termwire-browser`.
    pub fn vars_with_links(&self) -> Option<term_intel::scripts::Control<'_>> {
        self.vars().map(|c| term_intel::scripts::Control {
            link_key: term_intel::control::valid_key(&self.link_key).then_some(&self.link_key),
            ..c
        })
    }

    /// Handles what the session's output brought (see [`term_intel::BlockRecorder`]).
    pub fn notices(self: &Arc<Self>, notices: Vec<Notice>) {
        for n in notices {
            match n {
                Notice::Control(dir) => self.request(dir),
                n => {
                    // Nobody may listen: that is fine.
                    let _ = self.events.send(ControlEvent::Notice(n));
                }
            }
        }
    }

    /// The session ended: `tw events` hears it, and grants of `tw` in this terminal go.
    pub fn closed(&self) {
        let _ = self.events.send(ControlEvent::Closed);
        let connection = self.connection.load(Ordering::Relaxed);
        if connection != 0
            && let Some(agent) = self.app.try_state::<Arc<crate::agent::AgentState>>()
        {
            agent.disconnected(connection);
        }
    }

    pub fn subscribe(&self) -> broadcast::Receiver<ControlEvent> {
        self.events.subscribe()
    }

    /// The connection `tw` in this terminal calls the tools with.
    fn connection(&self) -> u64 {
        let current = self.connection.load(Ordering::Relaxed);
        if current != 0 {
            return current;
        }
        let Some(agent) = self.app.try_state::<Arc<crate::agent::AgentState>>() else {
            return 0;
        };
        let new = agent.connection_id();
        match self
            .connection
            .compare_exchange(0, new, Ordering::Relaxed, Ordering::Relaxed)
        {
            Ok(_) => new,
            Err(won) => won,
        }
    }

    /// Takes request folder `dir`, unless this terminal asks too often, has too many requests
    /// running, has no key, or the folder was taken before.
    fn admit(&self, dir: &str) -> bool {
        if self.key.is_empty() || self.active.load(Ordering::Relaxed) >= MAX_ACTIVE {
            return false;
        }
        let mut l = self.limits.lock();
        let now = Instant::now();
        l.tokens = (l.tokens + now.duration_since(l.at).as_secs_f64() * RATE).min(BURST);
        l.at = now;
        if l.tokens < 1.0 || l.seen.iter().any(|d| d == dir) {
            return false;
        }
        l.tokens -= 1.0;
        if l.seen.len() == SEEN {
            l.seen.pop_front();
        }
        l.seen.push_back(dir.to_owned());
        true
    }

    fn request(self: &Arc<Self>, dir: String) {
        if !self.admit(&dir) {
            log::debug!("tw request in terminal {} dropped (limits)", self.id);
            return;
        }
        self.active.fetch_add(1, Ordering::Relaxed);
        let me = self.clone();
        tauri::async_runtime::spawn(async move {
            let _active = Active(&me.active);
            inband::handle(&me, &dir).await;
        });
    }
}

/// Counts a running request (until dropped).
struct Active<'a>(&'a AtomicUsize);

impl Drop for Active<'_> {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::Relaxed);
    }
}
