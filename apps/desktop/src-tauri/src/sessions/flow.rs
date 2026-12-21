// SPDX-License-Identifier: GPL-3.0-or-later
//! Flow control between a session's output and the terminal in the UI.
//!
//! Output is counted when it is queued for the UI, and the UI acknowledges it (`session_ack`)
//! once xterm has parsed it. While more than [`HIGH_WATER`] bytes wait for that, the session
//! stops passing output on until the UI is down to [`LOW_WATER`]: the PTY reader blocks, the
//! Telnet loop stops receiving (TCP holds the server back), a terminal of the session host has
//! its output held there (see `session_host::client::Events`). SSH, Mosh and serial sessions
//! read on into a bounded backlog instead, as their sources cannot be held back for one
//! terminal alone (see [`super::backlog`]). Input is never held back: Ctrl+C reaches the
//! program while output waits.
//!
//! A UI that stops acknowledging altogether (a webview suspended for good, a bug) must not
//! freeze the session: after [`STUCK`] without an acknowledgement the session reads on, as it
//! did without flow control, until the next acknowledgement.

use parking_lot::{Condvar, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::Notify;

/// Unacknowledged output above which the session stops reading.
pub const HIGH_WATER: usize = 2 * 1024 * 1024;
/// Unacknowledged output at or below which a paused session reads on.
pub const LOW_WATER: usize = 256 * 1024;
/// How long a paused session waits for an acknowledgement before it reads on regardless.
pub const STUCK: Duration = Duration::from_secs(10);

/// The counting behind [`Flow`], without the waiting.
#[derive(Debug)]
struct Counter {
    unacked: usize,
    paused: bool,
    /// The session ended (or its UI went): nothing waits from now on.
    closed: bool,
    /// The last acknowledgement (or the start).
    last_ack: Instant,
    /// When the session paused last: a UI that was idle before is waited for from then on.
    paused_at: Instant,
    /// The UI stopped acknowledging (see [`STUCK`]): not paused until it acknowledges again.
    stuck: bool,
}

impl Counter {
    fn new(now: Instant) -> Self {
        Self {
            unacked: 0,
            paused: false,
            closed: false,
            last_ack: now,
            paused_at: now,
            stuck: false,
        }
    }

    fn sent(&mut self, n: usize, now: Instant) {
        self.unacked = self.unacked.saturating_add(n);
        if !self.closed && !self.stuck && self.unacked > HIGH_WATER {
            self.pause(now);
        }
    }

    fn pause(&mut self, now: Instant) {
        if !self.paused {
            self.paused = true;
            self.paused_at = now;
        }
    }

    /// Returns whether the session reads on.
    fn acked(&mut self, n: usize, now: Instant) -> bool {
        self.unacked = self.unacked.saturating_sub(n);
        self.last_ack = now;
        self.stuck = false;
        if self.paused && self.unacked <= LOW_WATER {
            self.paused = false;
            return true;
        }
        // What was sent while it was stuck still waits.
        if !self.closed && self.unacked > HIGH_WATER {
            self.pause(now);
        }
        false
    }

    fn close(&mut self) {
        self.closed = true;
        self.paused = false;
    }

    /// Whether the session waits at `now`; `Err` with the time it gives up waiting.
    fn check(&mut self, now: Instant) -> Result<(), Instant> {
        if !self.paused {
            return Ok(());
        }
        // From the later of the last acknowledgement and the pause: after an idle spell (no
        // output, so nothing to acknowledge) the UI gets its full time.
        let deadline = self.last_ack.max(self.paused_at) + STUCK;
        if now >= deadline {
            log::warn!("the terminal stopped acknowledging its output: reading on regardless");
            self.paused = false;
            self.stuck = true;
            return Ok(());
        }
        Err(deadline)
    }
}

/// A session's output flow control (see the module docs). Shared by the session's
/// [`super::EventSink`] clones, its background blocks' included.
#[derive(Debug)]
pub struct Flow {
    counter: Mutex<Counter>,
    /// Wakes blocking waiters (the PTY reader threads).
    resumed: Condvar,
    /// Wakes async waiters (the protocol loops).
    notify: Notify,
}

impl Default for Flow {
    fn default() -> Self {
        Self {
            counter: Mutex::new(Counter::new(Instant::now())),
            resumed: Condvar::new(),
            notify: Notify::new(),
        }
    }
}

impl Flow {
    /// `n` bytes were queued for the UI.
    pub fn sent(&self, n: usize) {
        self.counter.lock().sent(n, Instant::now());
    }

    /// The UI parsed `n` bytes.
    pub fn ack(&self, n: usize) {
        if self.counter.lock().acked(n, Instant::now()) {
            self.wake();
        }
    }

    /// The session ended or its UI went: nothing waits from now on.
    pub fn close(&self) {
        self.counter.lock().close();
        self.wake();
    }

    fn wake(&self) {
        self.resumed.notify_all();
        self.notify.notify_waiters();
    }

    /// Whether the session reads on now (see [`Self::ready`]).
    pub fn is_ready(&self) -> bool {
        self.counter.lock().check(Instant::now()).is_ok()
    }

    /// Waits (blocking the thread) while the session is paused.
    pub fn wait_blocking(&self) {
        let mut c = self.counter.lock();
        while let Err(deadline) = c.check(Instant::now()) {
            let _ = self.resumed.wait_until(&mut c, deadline);
        }
    }

    /// Waits while the session is paused. Cancel safe.
    pub async fn ready(&self) {
        loop {
            let notified = self.notify.notified();
            tokio::pin!(notified);
            // Registered before the check, so a wake between the two is not missed.
            notified.as_mut().enable();
            let deadline = match self.counter.lock().check(Instant::now()) {
                Ok(()) => return,
                Err(deadline) => deadline,
            };
            let _ = tokio::time::timeout_at(deadline.into(), notified).await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pauses_above_the_high_water_mark_and_resumes_at_the_low_one() {
        let start = Instant::now();
        let mut c = Counter::new(start);
        c.sent(HIGH_WATER, start);
        assert!(c.check(start).is_ok());
        c.sent(1, start);
        assert!(c.check(start).is_err());
        // Down, but not far enough.
        assert!(!c.acked(HIGH_WATER - LOW_WATER, start));
        assert!(c.check(start).is_err());
        assert!(c.acked(1, start));
        assert_eq!(c.unacked, LOW_WATER);
        assert!(c.check(start).is_ok());
    }

    #[test]
    fn acknowledging_more_than_was_sent_does_not_underflow() {
        let now = Instant::now();
        let mut c = Counter::new(now);
        c.sent(10, now);
        c.acked(100, now);
        assert_eq!(c.unacked, 0);
        c.sent(HIGH_WATER, now);
        assert!(c.check(now).is_ok());
    }

    #[test]
    fn a_closed_session_never_waits() {
        let now = Instant::now();
        let mut c = Counter::new(now);
        c.sent(HIGH_WATER + 1, now);
        assert!(c.check(now).is_err());
        c.close();
        assert!(c.check(now).is_ok());
        c.sent(HIGH_WATER, now);
        assert!(c.check(now).is_ok());
    }

    #[test]
    fn a_ui_that_stops_acknowledging_does_not_freeze_the_session() {
        let start = Instant::now();
        let mut c = Counter::new(start);
        c.sent(HIGH_WATER + 1, start);
        assert_eq!(c.check(start + STUCK / 2), Err(start + STUCK));
        assert!(c.check(start + STUCK).is_ok());
        // Reads on while stuck, however much it sends.
        c.sent(HIGH_WATER * 4, start + STUCK);
        assert!(c.check(start + STUCK).is_ok());
        // Acknowledging again: what it has yet to parse counts again.
        let later = start + STUCK * 2;
        assert!(!c.acked(LOW_WATER, later));
        assert!(c.check(later).is_err());
        assert!(c.acked(HIGH_WATER * 5, later));
        assert!(c.check(later).is_ok());
    }

    #[test]
    fn a_ui_idle_before_the_flood_gets_its_full_time() {
        let start = Instant::now();
        let mut c = Counter::new(start);
        // Nothing to acknowledge for a while, then a flood.
        let flood = start + STUCK * 3;
        c.sent(HIGH_WATER + 1, flood);
        assert_eq!(c.check(flood), Err(flood + STUCK));
        assert!(!c.stuck);
        // A pause after an acknowledgement waits from the later of the two.
        assert!(c.acked(HIGH_WATER, flood + STUCK / 2));
        let again = flood + STUCK / 2 + Duration::from_secs(1);
        c.sent(HIGH_WATER, again);
        assert_eq!(c.check(again), Err(again + STUCK));
        assert!(c.check(again + STUCK).is_ok());
        assert!(c.stuck);
    }

    #[tokio::test]
    async fn waiters_wake_once_acknowledged() {
        let flow = std::sync::Arc::new(Flow::default());
        flow.sent(HIGH_WATER + 1);
        let waiting = {
            let flow = flow.clone();
            tokio::spawn(async move { flow.ready().await })
        };
        let blocked = {
            let flow = flow.clone();
            std::thread::spawn(move || flow.wait_blocking())
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        assert!(!waiting.is_finished());
        assert!(!blocked.is_finished());
        flow.ack(HIGH_WATER);
        tokio::time::timeout(Duration::from_secs(5), waiting)
            .await
            .expect("woken")
            .expect("joined");
        blocked.join().expect("woken");
    }

    #[tokio::test]
    async fn closing_wakes_waiters() {
        let flow = std::sync::Arc::new(Flow::default());
        flow.sent(HIGH_WATER + 1);
        let blocked = {
            let flow = flow.clone();
            std::thread::spawn(move || flow.wait_blocking())
        };
        tokio::time::sleep(Duration::from_millis(20)).await;
        flow.close();
        blocked.join().expect("woken");
        tokio::time::timeout(Duration::from_secs(5), flow.ready())
            .await
            .expect("not paused");
    }
}
