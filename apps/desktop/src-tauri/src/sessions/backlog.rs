// SPDX-License-Identifier: GPL-3.0-or-later
//! Output of a source that must be read on while the terminal in the UI is behind.
//!
//! Most sessions simply stop reading while the UI is behind (see [`super::flow`]), which holds
//! their program back. Some sources cannot be held back that way without holding back more
//! than the terminal:
//!
//! * An SSH connection carries other channels too (SFTP, port forwards, background blocks,
//!   probes). russh hands each channel's data to a bounded queue from inside the connection's
//!   loop, and opens the channel's window again as soon as the data arrives rather than when
//!   it is taken, so a channel that is not read stops the whole connection, what it sends
//!   (Ctrl+C) included, and the window never holds the server back.
//! * A Mosh session serves input and its keepalives in the task that hands out its events.
//! * A serial port without flow control loses what the device sends while nobody reads it.
//!
//! Their loops therefore read on and keep the output here, handing it to the UI as it catches
//! up. The backlog is bounded by [`CAP`]: past it, the oldest output is skipped, and the UI
//! gets [`SKIPPED`] in its place. A terminal that far behind has more waiting than any
//! scrollback keeps; Ctrl+C still reaches the program, and what it prints then is shown after
//! at most the backlog.

use std::collections::VecDeque;

/// Most output kept for a terminal whose UI is behind.
pub const CAP: usize = 32 * 1024 * 1024;

/// What the UI gets where output was skipped: it ends an escape sequence cut off (CAN), resets
/// the colours and says so.
pub const SKIPPED: &[u8] =
    b"\x18\x1b[m\r\n\x1b[2m[output skipped: the terminal fell behind]\x1b[m\r\n";

/// See the module docs.
#[derive(Debug)]
pub struct Backlog {
    chunks: VecDeque<Vec<u8>>,
    bytes: usize,
    cap: usize,
    /// Output was skipped since the UI last got some.
    skipped: bool,
}

impl Default for Backlog {
    fn default() -> Self {
        Self::new(CAP)
    }
}

impl Backlog {
    pub fn new(cap: usize) -> Self {
        Self {
            chunks: VecDeque::new(),
            bytes: 0,
            cap,
            skipped: false,
        }
    }

    pub fn is_empty(&self) -> bool {
        self.chunks.is_empty() && !self.skipped
    }

    /// Keeps `data`; output skipped to make room goes to `skip`, oldest first.
    pub fn push(&mut self, data: Vec<u8>, mut skip: impl FnMut(Vec<u8>)) {
        if data.is_empty() {
            return;
        }
        self.bytes += data.len();
        self.chunks.push_back(data);
        // The newest chunk stays, whatever its size: it is the latest the program printed.
        while self.bytes > self.cap && self.chunks.len() > 1 {
            if let Some(old) = self.chunks.pop_front() {
                self.bytes -= old.len();
                self.skipped = true;
                skip(old);
            }
        }
    }

    /// The next output for the UI, in order ([`SKIPPED`] where output was skipped).
    pub fn pop(&mut self) -> Option<Vec<u8>> {
        if std::mem::take(&mut self.skipped) {
            return Some(SKIPPED.to_vec());
        }
        let data = self.chunks.pop_front()?;
        self.bytes -= data.len();
        Some(data)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn drain(b: &mut Backlog) -> Vec<Vec<u8>> {
        std::iter::from_fn(|| b.pop()).collect()
    }

    #[test]
    fn hands_output_over_in_order() {
        let mut b = Backlog::new(10);
        assert!(b.is_empty());
        b.push(b"ab".to_vec(), |_| panic!("nothing skipped"));
        b.push(Vec::new(), |_| panic!("nothing skipped"));
        b.push(b"cd".to_vec(), |_| panic!("nothing skipped"));
        assert!(!b.is_empty());
        assert_eq!(drain(&mut b), [b"ab".to_vec(), b"cd".to_vec()]);
        assert!(b.is_empty());
    }

    #[test]
    fn skips_the_oldest_output_past_its_cap() {
        let mut b = Backlog::new(10);
        let mut skipped = Vec::new();
        for chunk in [b"1234", b"5678", b"9abc"] {
            b.push(chunk.to_vec(), |old| skipped.push(old));
        }
        assert_eq!(skipped, [b"1234".to_vec()]);
        assert_eq!(
            drain(&mut b),
            [SKIPPED.to_vec(), b"5678".to_vec(), b"9abc".to_vec()]
        );
        // Told once per gap.
        b.push(b"d".to_vec(), |_| panic!("nothing skipped"));
        assert_eq!(drain(&mut b), [b"d".to_vec()]);
    }

    #[test]
    fn keeps_the_newest_chunk_however_large() {
        let mut b = Backlog::new(4);
        let mut skipped = 0;
        b.push(b"ab".to_vec(), |_| skipped += 1);
        b.push(b"0123456789".to_vec(), |_| skipped += 1);
        assert_eq!(skipped, 1);
        assert_eq!(drain(&mut b), [SKIPPED.to_vec(), b"0123456789".to_vec()]);
    }
}
