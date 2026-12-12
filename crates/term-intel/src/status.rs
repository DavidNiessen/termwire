// SPDX-License-Identifier: GPL-3.0-or-later
//! Program status reports (`OSC 7501`) and the per-terminal board of records they build.
//!
//! Programs running in a terminal (coding agents, builds, test runners) report what they are
//! doing so the terminal can show it while the user looks elsewhere:
//!
//! ```text
//! ESC ] 7501 ; key=value:key=value… ST        (ST is ESC \ or BEL)
//! ESC ] 7501 ; ? ST                           (asks whether the terminal supports it)
//! ```
//!
//! Keys: `state` (required: `idle`, `working`, `blocked`, `done`, `error` or `clear`), `id`
//! (a slash-separated path such as `build/test`, none for the root record), `kind` (`blocked`
//! only: `permission`, `question` or `auth`), `progress` (0–100, `working` and `blocked`),
//! `app` (a stable program id, inherited by child records), `title` and `msg` (base64 UTF-8).
//! Malformed pairs are skipped, unknown keys ignored, and of a repeated key the last wins. An
//! unknown state, an invalid id, a text with control characters or invalid UTF-8, or a text
//! over its limit discards the whole report.
//!
//! [`StatusBoard`] keeps one record per id; each report replaces its record entirely.
//! `clear` removes a record and its children (all records without an id). Records of
//! `working`, `blocked` and `idle` programs go when a new shell prompt starts
//! ([`StatusBoard::prompt_started`]) or the session ends; `done` and `error` stay until the
//! user has seen them ([`StatusBoard::mark_seen`]). `OSC 9;4` progress maps onto the root
//! record until the terminal sends its first `OSC 7501` report ([`StatusBoard::progress`]).
//!
//! Everything here comes from the program, so it is untrusted: sizes are bounded, texts with
//! control characters are refused, invisible format characters (bidi overrides and isolates)
//! are removed, and nothing is ever sent back to the program.

use crate::shell::ProgressState;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Longest accepted sequence, from `ESC ]` to the string terminator.
pub const MAX_SEQUENCE_LEN: usize = 4096;
/// Longest body (after `7501;`): the sequence limit less `ESC ] 7501 ;` and `ESC \`.
pub const MAX_BODY_LEN: usize = MAX_SEQUENCE_LEN - 9;
/// Longest decoded `msg`, in bytes.
pub const MAX_MSG_LEN: usize = 2048;
/// Longest decoded `title`, in bytes.
pub const MAX_TITLE_LEN: usize = 192;
/// Longest `id`, in bytes.
pub const MAX_ID_LEN: usize = 128;
/// Longest segment of an `id`, in bytes.
pub const MAX_ID_SEGMENT_LEN: usize = 32;
/// Most segments of an `id`.
pub const MAX_ID_DEPTH: usize = 8;
/// Longest `app`, in bytes.
pub const MAX_APP_LEN: usize = 64;
/// Records kept per terminal; the least recently updated one makes room for a new one.
pub const MAX_RECORDS: usize = 256;

/// The answer to `OSC 7501 ; ?`: the states and kinds this terminal accepts.
pub const QUERY_REPLY: &str =
    "\x1b]7501;?states=idle,working,blocked,done,error,clear:kinds=permission,question,auth\x1b\\";

/// What a program reports it is doing.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProgramState {
    /// Running, waiting for nothing in particular.
    Idle,
    /// Busy, optionally with a progress.
    Working,
    /// Waiting for the user (a permission, an answer, a sign-in).
    Blocked,
    /// Finished; the user has not seen the result yet.
    Done,
    /// Failed; the user has not seen it yet.
    Error,
}

impl ProgramState {
    /// How much the state asks for the user: blocked > error > done > working > idle.
    #[must_use]
    pub fn urgency(self) -> u8 {
        match self {
            Self::Blocked => 4,
            Self::Error => 3,
            Self::Done => 2,
            Self::Working => 1,
            Self::Idle => 0,
        }
    }

    /// Whether the state lasts only while the program runs (dropped at a new prompt).
    #[must_use]
    pub fn is_live(self) -> bool {
        matches!(self, Self::Idle | Self::Working | Self::Blocked)
    }

    fn parse(v: &[u8]) -> Option<Self> {
        Some(match v {
            b"idle" => Self::Idle,
            b"working" => Self::Working,
            b"blocked" => Self::Blocked,
            b"done" => Self::Done,
            b"error" => Self::Error,
            _ => return None,
        })
    }
}

/// What a blocked program waits for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BlockedKind {
    /// It asks for permission to do something.
    Permission,
    /// It asks a question.
    Question,
    /// It needs the user to sign in or authenticate.
    Auth,
}

impl BlockedKind {
    fn parse(v: &[u8]) -> Option<Self> {
        Some(match v {
            b"permission" => Self::Permission,
            b"question" => Self::Question,
            b"auth" => Self::Auth,
            _ => return None,
        })
    }
}

/// A valid status report (one record's new content).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusReport {
    /// The record's id (`build/test`); `None` for the root record.
    pub id: Option<String>,
    pub state: ProgramState,
    /// What a `blocked` program waits for.
    pub kind: Option<BlockedKind>,
    /// 0–100, for `working` and `blocked`.
    pub progress: Option<u8>,
    /// The program's stable id, as reported (children inherit it, see [`StatusRecord::app`]).
    pub app: Option<String>,
    /// A short label, invisible format characters removed.
    pub title: Option<String>,
    /// One line, invisible format characters removed.
    pub msg: Option<String>,
}

/// A parsed `OSC 7501` sequence.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type")]
pub enum StatusCommand {
    /// `OSC 7501 ; ?`: answer with [`QUERY_REPLY`].
    Query,
    /// Replace one record.
    Report(StatusReport),
    /// Remove a record and its children, or every record (`id: None`).
    Clear { id: Option<String> },
}

/// Parses the body of an `OSC 7501` sequence (what follows `7501;`). `None` if it is not a
/// valid query or report.
#[must_use]
pub fn parse_status(body: &[u8]) -> Option<StatusCommand> {
    if body.len() > MAX_BODY_LEN {
        return None;
    }
    // Only a bare `?` asks: a `?`-prefixed body is a terminal's reply (echoed back, perhaps),
    // and answering it could loop.
    if body.first() == Some(&b'?') {
        return (body == b"?").then_some(StatusCommand::Query);
    }
    let mut state: Option<&[u8]> = None;
    let mut id: Option<&[u8]> = None;
    let mut kind = None;
    let mut progress = None;
    let mut app = None;
    let mut title = None;
    let mut msg = None;
    for pair in body.split(|&b| b == b':') {
        let Some(eq) = pair.iter().position(|&b| b == b'=') else {
            continue;
        };
        let (key, value) = (&pair[..eq], &pair[eq + 1..]);
        if key.is_empty() || value.is_empty() {
            continue;
        }
        match key {
            b"state" => state = Some(value),
            b"id" => id = Some(value),
            b"kind" => {
                if let Some(k) = BlockedKind::parse(value) {
                    kind = Some(k);
                }
            }
            b"progress" => {
                if let Some(p) = parse_percent(value) {
                    progress = Some(p);
                }
            }
            b"app" => {
                if valid_app(value) {
                    app = Some(String::from_utf8_lossy(value).into_owned());
                }
            }
            b"title" => match decode_text(value, MAX_TITLE_LEN) {
                Text::Ok(t) => title = Some(t),
                Text::Malformed => {}
                Text::Refused => return None,
            },
            b"msg" => match decode_text(value, MAX_MSG_LEN) {
                Text::Ok(t) => msg = Some(t),
                Text::Malformed => {}
                Text::Refused => return None,
            },
            _ => {}
        }
    }
    let id = match id {
        Some(v) => Some(valid_id(v)?),
        None => None,
    };
    let state = state?;
    if state == b"clear" {
        return Some(StatusCommand::Clear { id });
    }
    let state = ProgramState::parse(state)?;
    Some(StatusCommand::Report(StatusReport {
        id,
        state,
        kind: kind.filter(|_| state == ProgramState::Blocked),
        progress: progress
            .filter(|_| matches!(state, ProgramState::Working | ProgramState::Blocked)),
        app,
        title: title.filter(|t: &String| !t.is_empty()),
        msg: msg.filter(|t: &String| !t.is_empty()),
    }))
}

/// `0`–`100` in decimal digits.
fn parse_percent(v: &[u8]) -> Option<u8> {
    if v.is_empty() || v.len() > 3 || !v.iter().all(u8::is_ascii_digit) {
        return None;
    }
    let n = v.iter().fold(0u16, |n, &d| n * 10 + u16::from(d - b'0'));
    (n <= 100).then_some(n as u8)
}

/// Letters, digits, `.`, `_` and `-`, at most [`MAX_APP_LEN`] bytes.
fn valid_app(v: &[u8]) -> bool {
    v.len() <= MAX_APP_LEN
        && v.iter()
            .all(|&b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'_' | b'-'))
}

/// The id if it is valid: segments of visible ASCII (no `/`), none empty, within the limits.
fn valid_id(v: &[u8]) -> Option<String> {
    if v.len() > MAX_ID_LEN {
        return None;
    }
    let mut depth = 0;
    for seg in v.split(|&b| b == b'/') {
        depth += 1;
        if seg.is_empty()
            || seg.len() > MAX_ID_SEGMENT_LEN
            || depth > MAX_ID_DEPTH
            || !seg.iter().all(|&b| b.is_ascii_graphic())
        {
            return None;
        }
    }
    // Checked: visible ASCII only.
    Some(String::from_utf8_lossy(v).into_owned())
}

enum Text {
    Ok(String),
    /// Not base64: the pair is skipped.
    Malformed,
    /// Control characters, invalid UTF-8 or too long: the whole report is discarded.
    Refused,
}

fn decode_text(v: &[u8], max: usize) -> Text {
    let Some(bytes) = decode_base64(v) else {
        return Text::Malformed;
    };
    if bytes.len() > max {
        return Text::Refused;
    }
    let Ok(s) = String::from_utf8(bytes) else {
        return Text::Refused;
    };
    if s.chars().any(char::is_control) {
        return Text::Refused;
    }
    Text::Ok(strip_invisible(&s))
}

/// Decodes standard base64 (`+` and `/`; padding optional). `None` if it is not base64.
fn decode_base64(v: &[u8]) -> Option<Vec<u8>> {
    fn val(b: u8) -> Option<u32> {
        Some(u32::from(match b {
            b'A'..=b'Z' => b - b'A',
            b'a'..=b'z' => b - b'a' + 26,
            b'0'..=b'9' => b - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        }))
    }
    let pad = v.iter().rev().take_while(|&&b| b == b'=').count();
    let data = &v[..v.len() - pad];
    if pad > 2 || (pad > 0 && !(data.len() + pad).is_multiple_of(4)) || data.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(data.len() / 4 * 3 + 2);
    for chunk in data.chunks(4) {
        let mut n = 0u32;
        for &b in chunk {
            n = n << 6 | val(b)?;
        }
        n <<= 6 * (4 - chunk.len() as u32);
        let bytes = n.to_be_bytes();
        out.extend_from_slice(&bytes[1..chunk.len()]);
    }
    Some(out)
}

/// Whether `c` is an invisible format character that could reorder or hide text (bidi
/// overrides, isolates and marks, zero-width spaces, tags). The zero-width (non-)joiners stay:
/// emoji and some scripts need them, and they reorder nothing.
#[must_use]
pub fn is_invisible_format(c: char) -> bool {
    matches!(
        c,
        '\u{00AD}'
            | '\u{061C}'
            | '\u{180E}'
            | '\u{200B}'
            | '\u{200E}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{2064}'
            | '\u{2066}'..='\u{206F}'
            | '\u{FEFF}'
            | '\u{FFF9}'..='\u{FFFB}'
            | '\u{E0001}'
            | '\u{E0020}'..='\u{E007F}'
    )
}

/// `s` without invisible format characters (see [`is_invisible_format`]).
#[must_use]
pub fn strip_invisible(s: &str) -> String {
    s.chars().filter(|&c| !is_invisible_format(c)).collect()
}

/// One program's status as shown to the user.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StatusRecord {
    /// The record's id; empty for the root record.
    pub id: String,
    pub state: ProgramState,
    pub kind: Option<BlockedKind>,
    pub progress: Option<u8>,
    /// The program id: the record's own, else its closest ancestor's (the root's last).
    pub app: Option<String>,
    pub title: Option<String>,
    pub msg: Option<String>,
    /// When the record was last reported (unix milliseconds).
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
struct Entry {
    report: StatusReport,
    updated_at: i64,
    /// Order of updates, for evicting the least recently updated record.
    seq: u64,
}

/// The status records of one terminal. See the [module docs](self).
#[derive(Debug, Clone, Default)]
pub struct StatusBoard {
    /// By id (`""` for the root): a record's children follow it (`a/…` sorts together).
    records: BTreeMap<String, Entry>,
    seq: u64,
    version: u64,
    /// The terminal sent an `OSC 7501` report: `OSC 9;4` is ignored from then on.
    reported: bool,
}

impl StatusBoard {
    #[must_use]
    pub fn new() -> Self {
        Self::default()
    }

    /// Applies a parsed `OSC 7501` command received at `now`; whether the records changed. A
    /// query changes nothing (the terminal answers it, see [`QUERY_REPLY`]).
    pub fn apply(&mut self, command: StatusCommand, now: i64) -> bool {
        if command == StatusCommand::Query {
            return false;
        }
        // The root record `OSC 9;4` made goes with the first report.
        let mut changed =
            !std::mem::replace(&mut self.reported, true) && self.records.remove("").is_some();
        match command {
            StatusCommand::Query => {}
            StatusCommand::Clear { id: None } => {
                changed |= !self.records.is_empty();
                self.records.clear();
            }
            StatusCommand::Clear { id: Some(id) } => changed |= self.remove_tree(&id),
            StatusCommand::Report(report) => {
                let key = report.id.clone().unwrap_or_default();
                self.put(key, report, now);
                return true;
            }
        }
        if changed {
            self.version += 1;
        }
        changed
    }

    /// Applies an `OSC 9;4` progress report to the root record, unless the terminal has sent
    /// an `OSC 7501` report; whether the records changed.
    pub fn progress(&mut self, state: ProgressState, percent: Option<u8>, now: i64) -> bool {
        if self.reported {
            return false;
        }
        let (state, progress) = match state {
            ProgressState::Clear => {
                let changed = self.records.remove("").is_some();
                if changed {
                    self.version += 1;
                }
                return changed;
            }
            ProgressState::Normal | ProgressState::Paused => (ProgramState::Working, percent),
            ProgressState::Indeterminate => (ProgramState::Working, None),
            ProgressState::Error => (ProgramState::Error, None),
        };
        // Repeated progress at the same value (a loop printing it) changes nothing.
        if let Some(e) = self.records.get("")
            && e.report.state == state
            && e.report.progress == progress
        {
            return false;
        }
        let report = StatusReport {
            id: None,
            state,
            kind: None,
            progress,
            app: None,
            title: None,
            msg: None,
        };
        self.put(String::new(), report, now);
        true
    }

    /// A new shell prompt started: the program that reported `idle`, `working` or `blocked`
    /// has ended. Whether the records changed.
    pub fn prompt_started(&mut self) -> bool {
        self.retain(|s| !s.is_live())
    }

    /// The process attached to the terminal exited (same as a new prompt).
    pub fn process_exited(&mut self) -> bool {
        self.prompt_started()
    }

    /// The user has seen the terminal: its `done` and `error` records go. Whether the records
    /// changed.
    pub fn mark_seen(&mut self) -> bool {
        self.retain(ProgramState::is_live)
    }

    /// Whether a `done` or `error` record waits to be seen.
    #[must_use]
    pub fn has_unseen(&self) -> bool {
        self.records.values().any(|e| !e.report.state.is_live())
    }

    /// Counts changes: it grows with each one (an update of the same record included).
    #[must_use]
    pub fn version(&self) -> u64 {
        self.version
    }

    /// Whether the terminal has sent an `OSC 7501` report.
    #[must_use]
    pub fn reported(&self) -> bool {
        self.reported
    }

    #[must_use]
    pub fn len(&self) -> usize {
        self.records.len()
    }

    #[must_use]
    pub fn is_empty(&self) -> bool {
        self.records.is_empty()
    }

    /// The records, by id (the root first), each with its effective `app`.
    #[must_use]
    pub fn records(&self) -> Vec<StatusRecord> {
        self.records
            .iter()
            .map(|(id, e)| StatusRecord {
                id: id.clone(),
                state: e.report.state,
                kind: e.report.kind,
                progress: e.report.progress,
                app: e.report.app.clone().or_else(|| self.inherited_app(id)),
                title: e.report.title.clone(),
                msg: e.report.msg.clone(),
                updated_at: e.updated_at,
            })
            .collect()
    }

    /// The `app` of the closest ancestor of `id` that has one (the root record last).
    fn inherited_app(&self, id: &str) -> Option<String> {
        if id.is_empty() {
            return None;
        }
        let mut cur = id;
        loop {
            cur = cur.rfind('/').map_or("", |i| &cur[..i]);
            if let Some(app) = self.records.get(cur).and_then(|e| e.report.app.as_ref()) {
                return Some(app.clone());
            }
            if cur.is_empty() {
                return None;
            }
        }
    }

    fn put(&mut self, key: String, report: StatusReport, now: i64) {
        self.seq += 1;
        self.version += 1;
        let entry = Entry {
            report,
            updated_at: now,
            seq: self.seq,
        };
        if let Some(e) = self.records.get_mut(&key) {
            *e = entry;
            return;
        }
        if self.records.len() >= MAX_RECORDS
            && let Some(oldest) = self
                .records
                .iter()
                .min_by_key(|(_, e)| e.seq)
                .map(|(k, _)| k.clone())
        {
            self.records.remove(&oldest);
        }
        self.records.insert(key, entry);
    }

    /// Removes the record `id` and its children; whether any was there.
    fn remove_tree(&mut self, id: &str) -> bool {
        let mut changed = self.records.remove(id).is_some();
        let prefix = format!("{id}/");
        let children: Vec<String> = self
            .records
            .range(prefix.clone()..)
            .take_while(|(k, _)| k.starts_with(&prefix))
            .map(|(k, _)| k.clone())
            .collect();
        for k in children {
            self.records.remove(&k);
            changed = true;
        }
        changed
    }

    fn retain(&mut self, keep: impl Fn(ProgramState) -> bool) -> bool {
        let before = self.records.len();
        self.records.retain(|_, e| keep(e.report.state));
        let changed = self.records.len() != before;
        if changed {
            self.version += 1;
        }
        changed
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use proptest::prelude::*;

    fn b64(s: &str) -> String {
        const A: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let b = s.as_bytes();
        let mut out = String::new();
        for c in b.chunks(3) {
            let n = c
                .iter()
                .enumerate()
                .fold(0u32, |n, (i, &x)| n | u32::from(x) << (16 - 8 * i));
            for i in 0..=c.len() {
                out.push(A[(n >> (18 - 6 * i) & 63) as usize] as char);
            }
            for _ in c.len()..3 {
                out.push('=');
            }
        }
        out
    }

    fn report(body: &str) -> StatusReport {
        match parse_status(body.as_bytes()) {
            Some(StatusCommand::Report(r)) => r,
            other => panic!("{body}: {other:?}"),
        }
    }

    #[test]
    fn parses_reports() {
        let r = report(&format!(
            "state=blocked:kind=permission:progress=40:app=claude-code:title={}:msg={}",
            b64("Claude"),
            b64("Allow rm -rf build? ✓")
        ));
        assert_eq!(
            r,
            StatusReport {
                id: None,
                state: ProgramState::Blocked,
                kind: Some(BlockedKind::Permission),
                progress: Some(40),
                app: Some("claude-code".into()),
                title: Some("Claude".into()),
                msg: Some("Allow rm -rf build? ✓".into()),
            }
        );
        let r = report("id=build/test:state=working:progress=100");
        assert_eq!(r.id.as_deref(), Some("build/test"));
        assert_eq!(r.progress, Some(100));
        // `kind` belongs to `blocked`, `progress` to `working` and `blocked`.
        let r = report("state=done:kind=question:progress=5");
        assert_eq!((r.kind, r.progress), (None, None));
    }

    #[test]
    fn query_and_reply() {
        assert_eq!(parse_status(b"?"), Some(StatusCommand::Query));
        // A reply (perhaps echoed back) is not a query.
        let reply = &QUERY_REPLY.as_bytes()[7..QUERY_REPLY.len() - 2];
        assert!(reply.starts_with(b"?states="));
        assert_eq!(parse_status(reply), None);
        assert_eq!(parse_status(b"??"), None);
    }

    #[test]
    fn malformed_pairs_are_skipped_and_last_wins() {
        let r = report(
            "junk:=x:state=:progress=101:progress=7:progress=x:kind=nope:state=working:foo=bar:app=a b",
        );
        assert_eq!(r.state, ProgramState::Working);
        assert_eq!(r.progress, Some(7));
        assert_eq!(r.app, None);
        // Not base64: skipped.
        let r = report(&format!("state=idle:title={}:title=%%%", b64("t")));
        assert_eq!(r.title.as_deref(), Some("t"));
        assert_eq!(report("state=error:state=idle").state, ProgramState::Idle);
    }

    #[test]
    fn whole_report_discarded() {
        for body in [
            String::new(),
            "progress=5".to_owned(),
            "state=sleeping".to_owned(),
            "state=working:state=sleeping".to_owned(),
            format!("state=idle:msg={}", b64("a\u{1b}[2Jb")),
            format!("state=idle:title={}", b64("line\nbreak")),
            format!("state=idle:msg={}", b64("c1 \u{9b} control")),
            "state=idle:msg=/w==".to_owned(), // invalid UTF-8
            format!("state=idle:msg={}", b64(&"x".repeat(MAX_MSG_LEN + 1))),
            format!("state=idle:title={}", b64(&"x".repeat(MAX_TITLE_LEN + 1))),
            "state=idle:id=a//b".to_owned(),
            "state=idle:id=/a".to_owned(),
            "state=idle:id=a/".to_owned(),
            "state=idle:id=a b".to_owned(),
            format!("state=idle:id={}", "a".repeat(MAX_ID_SEGMENT_LEN + 1)),
            format!("state=idle:id={}", ["a"; MAX_ID_DEPTH + 1].join("/")),
            format!("state=idle:id={}", ["abcdefghijklmnop"; 8].join("/")),
            format!("state=idle:app={}", "a".repeat(MAX_BODY_LEN)),
        ] {
            assert!(
                !matches!(
                    parse_status(body.as_bytes()),
                    Some(StatusCommand::Report(_))
                ),
                "{body}"
            );
        }
        // At the limits it is fine.
        let r = report(&format!(
            "state=idle:msg={}:title={}:id={}",
            b64(&"é".repeat(MAX_MSG_LEN / 2)),
            b64(&"x".repeat(MAX_TITLE_LEN)),
            ["a"; MAX_ID_DEPTH].join("/")
        ));
        assert_eq!(r.msg.unwrap().len(), MAX_MSG_LEN);
    }

    #[test]
    fn texts_lose_invisible_format_characters() {
        let r = report(&format!(
            "state=idle:msg={}",
            b64("safe\u{202E}txt.exe \u{2066}x\u{2069} 👩\u{200D}💻")
        ));
        assert_eq!(r.msg.as_deref(), Some("safetxt.exe x 👩\u{200D}💻"));
        // Nothing left: no text.
        assert_eq!(
            report(&format!("state=idle:msg={}", b64("\u{200B}"))).msg,
            None
        );
    }

    #[test]
    fn base64() {
        for s in ["", "f", "fo", "foo", "foob", "fooba", "foobar", "Grüße ✓"] {
            let enc = b64(s);
            assert_eq!(decode_base64(enc.as_bytes()).unwrap(), s.as_bytes());
            let bare = enc.trim_end_matches('=');
            assert_eq!(decode_base64(bare.as_bytes()).unwrap(), s.as_bytes());
        }
        for bad in [&b"a"[..], b"ab=", b"abc==", b"a===", b"ab-_", b"ab\0c"] {
            assert_eq!(decode_base64(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn sequence_limit() {
        let pad = "x".repeat(MAX_BODY_LEN - "state=idle:p=".len());
        let body = format!("state=idle:p={pad}");
        assert_eq!(body.len(), MAX_BODY_LEN);
        assert!(parse_status(body.as_bytes()).is_some());
        let body = format!("state=idle:p={pad}x");
        assert_eq!(parse_status(body.as_bytes()), None);
    }

    fn apply(board: &mut StatusBoard, body: &str, now: i64) -> bool {
        board.apply(parse_status(body.as_bytes()).unwrap(), now)
    }

    fn states(board: &StatusBoard) -> Vec<(String, ProgramState)> {
        board
            .records()
            .into_iter()
            .map(|r| (r.id, r.state))
            .collect()
    }

    #[test]
    fn reports_replace_their_record() {
        let mut b = StatusBoard::new();
        assert!(apply(
            &mut b,
            &format!("state=working:progress=10:msg={}", b64("m")),
            1
        ));
        assert!(apply(&mut b, "state=working", 2));
        let r = &b.records()[0];
        assert_eq!((r.progress, &r.msg, r.updated_at), (None, &None, 2));
        assert_eq!(b.len(), 1);
    }

    #[test]
    fn children_inherit_app_and_clear_with_parent() {
        let mut b = StatusBoard::new();
        apply(&mut b, "state=idle:app=root-app", 1);
        apply(&mut b, "id=build:state=working:app=make", 1);
        apply(&mut b, "id=build/test/unit:state=working", 1);
        apply(&mut b, "id=build-2:state=working", 1);
        apply(&mut b, "id=lint:state=done", 1);
        let apps: Vec<_> = b.records().into_iter().map(|r| (r.id, r.app)).collect();
        assert_eq!(
            apps,
            [
                (String::new(), Some("root-app".into())),
                ("build".into(), Some("make".into())),
                ("build-2".into(), Some("root-app".into())),
                ("build/test/unit".into(), Some("make".into())),
                ("lint".into(), Some("root-app".into())),
            ]
        );
        assert!(apply(&mut b, "id=build:state=clear", 2));
        assert_eq!(
            states(&b),
            [
                (String::new(), ProgramState::Idle),
                ("build-2".into(), ProgramState::Working),
                ("lint".into(), ProgramState::Done),
            ]
        );
        assert!(!apply(&mut b, "id=nothing:state=clear", 3));
        assert!(apply(&mut b, "state=clear", 3));
        assert!(b.is_empty());
        assert!(!apply(&mut b, "state=clear", 3));
    }

    #[test]
    fn lifetime() {
        let mut b = StatusBoard::new();
        for s in ["idle", "working", "blocked", "done", "error"] {
            apply(&mut b, &format!("id={s}:state={s}"), 1);
        }
        assert!(b.mark_seen());
        assert_eq!(b.len(), 3);
        for s in ["done", "error"] {
            apply(&mut b, &format!("id={s}:state={s}"), 1);
        }
        assert!(b.has_unseen());
        assert!(b.prompt_started());
        assert_eq!(
            states(&b),
            [
                ("done".into(), ProgramState::Done),
                ("error".into(), ProgramState::Error)
            ]
        );
        assert!(!b.prompt_started());
        let v = b.version();
        assert!(b.mark_seen());
        assert!(b.version() > v);
        assert!(b.is_empty() && !b.has_unseen());
        assert!(!b.mark_seen());
        apply(&mut b, "state=blocked", 1);
        assert!(b.process_exited());
        assert!(b.is_empty());
    }

    #[test]
    fn evicts_the_least_recently_updated() {
        let mut b = StatusBoard::new();
        for i in 0..MAX_RECORDS {
            apply(&mut b, &format!("id=r{i}:state=working"), i as i64);
        }
        // r0 is updated again: r1 is now the oldest.
        apply(&mut b, "id=r0:state=working", 1000);
        apply(&mut b, "id=new:state=working", 1001);
        assert_eq!(b.len(), MAX_RECORDS);
        let ids: Vec<_> = b.records().into_iter().map(|r| r.id).collect();
        assert!(ids.contains(&"r0".to_owned()) && ids.contains(&"new".to_owned()));
        assert!(!ids.contains(&"r1".to_owned()));
    }

    #[test]
    fn progress_until_the_first_report() {
        let mut b = StatusBoard::new();
        assert!(b.progress(ProgressState::Normal, Some(30), 1));
        assert!(!b.progress(ProgressState::Normal, Some(30), 2));
        let r = &b.records()[0];
        assert_eq!(
            (r.id.as_str(), r.state, r.progress),
            ("", ProgramState::Working, Some(30))
        );
        assert!(b.progress(ProgressState::Indeterminate, None, 3));
        assert_eq!(b.records()[0].progress, None);
        assert!(b.progress(ProgressState::Error, Some(50), 4));
        assert_eq!(b.records()[0].state, ProgramState::Error);
        assert!(b.progress(ProgressState::Paused, Some(60), 5));
        assert_eq!(b.records()[0].progress, Some(60));
        assert!(b.progress(ProgressState::Clear, None, 6));
        assert!(b.is_empty());
        assert!(!b.progress(ProgressState::Clear, None, 6));
        // The first report takes the root record of `OSC 9;4` with it, and 9;4 is ignored then.
        b.progress(ProgressState::Normal, Some(10), 7);
        assert!(apply(&mut b, "id=x:state=working", 8));
        assert_eq!(states(&b), [("x".into(), ProgramState::Working)]);
        assert!(!b.progress(ProgressState::Normal, Some(20), 9));
        assert!(b.reported());
        let mut b = StatusBoard::new();
        b.progress(ProgressState::Normal, Some(10), 1);
        assert!(apply(&mut b, "id=x:state=clear", 2));
        assert!(b.is_empty());
    }

    proptest! {
        #[test]
        fn never_panics(body in proptest::collection::vec(any::<u8>(), 0..600)) {
            let mut b = StatusBoard::new();
            if let Some(c) = parse_status(&body) {
                b.apply(c, 0);
            }
            prop_assert!(b.len() <= 1);
        }

        #[test]
        fn structured_reports_never_panic(
            pairs in proptest::collection::vec(
                ("(state|id|kind|progress|app|title|msg|x)", "[ -9;-~]{0,40}"),
                0..8,
            )
        ) {
            let body = pairs.iter().map(|(k, v)| format!("{k}={v}")).collect::<Vec<_>>().join(":");
            let mut b = StatusBoard::new();
            if let Some(StatusCommand::Report(r)) = parse_status(body.as_bytes()) {
                prop_assert!(r.msg.as_ref().is_none_or(|m| m.len() <= MAX_MSG_LEN));
                prop_assert!(r.id.as_ref().is_none_or(|i| i.len() <= MAX_ID_LEN));
                b.apply(StatusCommand::Report(r), 0);
                prop_assert_eq!(b.len(), 1);
            }
        }
    }
}
