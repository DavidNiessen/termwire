// SPDX-License-Identifier: GPL-3.0-or-later
//! Directory listings the shell integration reports in-band, for completing file names where
//! the app cannot list them itself (an SSH server or gateway without SFTP).
//!
//! With `TERMWIRE_LIST` set, the integration scripts send at a prompt
//! `OSC 633 ; P ; Files=<nonce>;<dir>;<home>[;<name>]… BEL`: the working directory, the home
//! directory and up to 500 names in it (directories end in `/`), each escaped like a reported
//! command line (`\\` and `\x3b`). [`ListingFilter`] takes these out of a session's output (they
//! can be large, and are for the app, not the screen or a recording) and [`parse_listing`]
//! reads one, checking the session's nonce so that other output cannot forge a listing.

use crate::shell::vscode_unescape;

/// The start of a listing report.
const MARK: &[u8] = b"\x1b]633;P;Files=";
/// A report longer than this is not one (it is dropped).
const MAX_REPORT: usize = 512 * 1024;
/// Names kept from one report.
const MAX_NAMES: usize = 500;

/// One reported listing.
#[derive(Debug, Clone, PartialEq, Eq, Default)]
pub struct Listing {
    pub dir: String,
    pub home: Option<String>,
    /// Names in `dir`, and whether each is a directory.
    pub entries: Vec<(String, bool)>,
}

/// Takes listing reports out of a byte stream (they may be split across chunks).
#[derive(Debug, Default)]
pub struct ListingFilter {
    /// The end of the last chunk, which may be the start of a mark.
    pending: Vec<u8>,
    /// A report being read: what came after the mark so far.
    report: Option<Vec<u8>>,
}

impl ListingFilter {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Like [`Self::feed`], but passes `data` on as it is (without copying it) when it holds
    /// no part of a report, as nearly all output does.
    pub fn feed_owned(&mut self, data: Vec<u8>) -> (Vec<u8>, Vec<Vec<u8>>) {
        if self.pending.is_empty()
            && self.report.is_none()
            && find(&data, MARK).is_none()
            && mark_start_at_end(&data) == 0
        {
            return (data, Vec::new());
        }
        self.feed(&data)
    }

    /// The bytes to pass on (without reports), and the reports' payloads.
    pub fn feed(&mut self, data: &[u8]) -> (Vec<u8>, Vec<Vec<u8>>) {
        let mut work = std::mem::take(&mut self.pending);
        work.extend_from_slice(data);
        let mut out = Vec::with_capacity(work.len());
        let mut reports = Vec::new();
        let mut i = 0;
        while i < work.len() {
            if let Some(report) = self.report.as_mut() {
                // The report ends with BEL or ST (`ESC \`).
                let rest = &work[i..];
                let end = rest.iter().enumerate().find_map(|(j, &b)| match b {
                    0x07 => Some((j, 1)),
                    0x1b if rest.get(j + 1) == Some(&b'\\') => Some((j, 2)),
                    _ => None,
                });
                if let Some((j, len)) = end {
                    report.extend_from_slice(&rest[..j]);
                    reports.push(std::mem::take(report));
                    self.report = None;
                    i += j + len;
                } else {
                    // A lone ESC at the end may start the terminator: keep it for later.
                    let keep = usize::from(rest.last() == Some(&0x1b));
                    report.extend_from_slice(&rest[..rest.len() - keep]);
                    if report.len() > MAX_REPORT {
                        self.report = None;
                    } else if keep == 1 {
                        self.pending.push(0x1b);
                    }
                    i = work.len();
                }
                continue;
            }
            if let Some(at) = find(&work[i..], MARK) {
                out.extend_from_slice(&work[i..i + at]);
                self.report = Some(Vec::new());
                i += at + MARK.len();
            } else {
                // Keep an end that may be the start of a mark split across chunks.
                let rest = &work[i..];
                let keep = mark_start_at_end(rest);
                out.extend_from_slice(&rest[..rest.len() - keep]);
                self.pending = rest[rest.len() - keep..].to_vec();
                i = work.len();
            }
        }
        (out, reports)
    }
}

/// How many bytes at the end of `data` may be the start of a mark split across chunks.
fn mark_start_at_end(data: &[u8]) -> usize {
    (1..MARK.len().min(data.len() + 1))
        .rev()
        .find(|&k| data.ends_with(&MARK[..k]))
        .unwrap_or(0)
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    let (&first, _) = needle.split_first()?;
    let mut from = 0;
    // Compared only where its first byte is.
    while let Some(at) = hay[from..].iter().position(|&b| b == first) {
        let at = from + at;
        if hay[at..].starts_with(needle) {
            return Some(at);
        }
        from = at + 1;
    }
    None
}

/// The listing in a report's payload, if it carries `nonce` (an empty nonce accepts none).
#[must_use]
pub fn parse_listing(payload: &[u8], nonce: &str) -> Option<Listing> {
    let mut parts = payload.split(|&b| b == b';');
    let given = parts.next()?;
    if nonce.is_empty() || given != nonce.as_bytes() {
        return None;
    }
    let dir = vscode_unescape(parts.next()?);
    if dir.is_empty() || dir.chars().any(char::is_control) {
        return None;
    }
    let home = vscode_unescape(parts.next()?);
    let entries = parts
        .filter(|p| !p.is_empty())
        .map(vscode_unescape)
        .filter_map(|name| {
            let (name, is_dir) = match name.strip_suffix('/') {
                Some(n) => (n.to_owned(), true),
                None => (name, false),
            };
            let ok = !name.is_empty()
                && name != "."
                && name != ".."
                && !name.contains('/')
                && !name.chars().any(char::is_control);
            ok.then_some((name, is_dir))
        })
        .take(MAX_NAMES)
        .collect();
    Some(Listing {
        dir,
        home: (!home.is_empty()).then_some(home),
        entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    const REPORT: &[u8] =
        b"\x1b]633;P;Files=n1;/home/me/a\\x3bb;/home/me;x.txt;sub dir/;back\\\\slash\x07";

    #[test]
    fn takes_reports_out_of_the_output() {
        let mut f = ListingFilter::new();
        let mut data = b"before ".to_vec();
        data.extend_from_slice(REPORT);
        data.extend_from_slice(b"\x1b]133;A\x07$ ");
        let (out, reports) = f.feed(&data);
        assert_eq!(out, b"before \x1b]133;A\x07$ ");
        assert_eq!(reports.len(), 1);
        let l = parse_listing(&reports[0], "n1").expect("a listing");
        assert_eq!(l.dir, "/home/me/a;b");
        assert_eq!(l.home.as_deref(), Some("/home/me"));
        assert_eq!(
            l.entries,
            vec![
                ("x.txt".to_owned(), false),
                ("sub dir".to_owned(), true),
                ("back\\slash".to_owned(), false),
            ]
        );
    }

    #[test]
    fn reports_split_anywhere_come_out_whole() {
        let mut data = b"ab".to_vec();
        data.extend_from_slice(REPORT);
        data.extend_from_slice(b"cd\x1b]633;P;Files=n1;/x;/h;y\x1b\\ef");
        for (cut, cut2, owned) in (0..data.len())
            .flat_map(|c| (c..data.len()).map(move |c2| (c, c2)))
            .flat_map(|(c, c2)| [(c, c2, false), (c, c2, true)])
        {
            {
                let mut f = ListingFilter::new();
                let mut feed = |part: &[u8]| {
                    if owned {
                        f.feed_owned(part.to_vec())
                    } else {
                        f.feed(part)
                    }
                };
                let (mut out, mut reports) = feed(&data[..cut]);
                for part in [&data[cut..cut2], &data[cut2..]] {
                    let (o, r) = feed(part);
                    out.extend(o);
                    reports.extend(r);
                }
                assert_eq!(out, b"abcdef", "cut at {cut}/{cut2}, owned: {owned}");
                assert_eq!(reports.len(), 2, "cut at {cut}/{cut2}");
                assert_eq!(
                    parse_listing(&reports[1], "n1").expect("a listing").dir,
                    "/x"
                );
            }
        }
    }

    #[test]
    fn other_output_passes_untouched() {
        let mut f = ListingFilter::new();
        let data = b"\x1b]633;P;Cwd=/x\x07\x1b]633;E;ls;n\x07text\x1b";
        let (out, reports) = f.feed(data);
        let (rest, _) = f.feed(b"[0m");
        assert!(reports.is_empty());
        assert_eq!([out, rest].concat(), [&data[..], b"[0m"].concat());
        // Passed on as it is, without a copy.
        let text = b"\x1b[1mbold\x1b[0m".to_vec();
        let at = text.as_ptr();
        let (out, reports) = f.feed_owned(text);
        assert!(reports.is_empty());
        assert_eq!(out.as_ptr(), at);
    }

    #[test]
    fn forged_or_odd_reports_are_refused() {
        assert_eq!(parse_listing(b"other;/x;/h;a", "n1"), None);
        assert_eq!(parse_listing(b";/x;/h;a", ""), None);
        let l = parse_listing(b"n1;/x;;a/b;.;..;\\x0a;ok", "n1").expect("a listing");
        assert_eq!(l.entries, vec![("ok".to_owned(), false)]);
        assert_eq!(l.home, None);
    }
}
