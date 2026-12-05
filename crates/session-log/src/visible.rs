// SPDX-License-Identifier: GPL-3.0-or-later
//! Whether a session showed anything: a log whose output is only escape sequences, control
//! characters and whitespace (a shell closed before its prompt, a connection that never got
//! further than setting up the terminal) has nothing to look at.

use term_intel::{VtEvent, VtScanner};

/// Watches terminal output, fed in order and in any chunks, for visible text.
#[derive(Debug)]
pub struct VisibleText {
    scanner: VtScanner,
    seen: bool,
}

impl Default for VisibleText {
    fn default() -> Self {
        Self {
            scanner: VtScanner::new(),
            seen: false,
        }
    }
}

impl VisibleText {
    /// Feeds the next piece of output.
    pub fn feed(&mut self, data: &[u8]) {
        if self.seen {
            return;
        }
        let mut seen = false;
        self.scanner.feed(data, |ev| {
            if let VtEvent::Print(text) = ev {
                seen |= text.iter().any(|b| !b.is_ascii_whitespace());
            }
        });
        self.seen = seen;
    }

    /// Whether any output so far showed text.
    #[must_use]
    pub fn seen(&self) -> bool {
        self.seen
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn visible(chunks: &[&[u8]]) -> bool {
        let mut v = VisibleText::default();
        for c in chunks {
            v.feed(c);
        }
        v.seen()
    }

    #[test]
    fn escape_sequences_controls_and_whitespace_are_not_visible() {
        assert!(!visible(&[]));
        // What ConPTY sends before a shell prints anything, and a window title.
        assert!(!visible(&[
            b"\x1b[?9001h\x1b[?1004h\x1b[?25l\x1b[2J\x1b[m\x1b[H",
            b"\x1b]0;C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe\x07",
            b"\x1b[?25h \r\n\t \x07\x08",
        ]));
        // Shell integration marks and a device control string.
        assert!(!visible(&[b"\x1b]133;A\x1b\\\x1bP1$r0m\x1b\\"]));
    }

    #[test]
    fn any_text_is_visible() {
        assert!(visible(&[b"\x1b[32mPS C:\\>\x1b[0m "]));
        assert!(visible(&["\x1b[H\u{2502}".as_bytes()]));
        // A sequence split between chunks hides nothing after it.
        assert!(!visible(&[b"\x1b[", b"?25", b"l"]));
        assert!(visible(&[b"\x1b]0;tit", b"le\x07", b"$"]));
    }
}
