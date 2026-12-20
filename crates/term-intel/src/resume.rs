// SPDX-License-Identifier: GPL-3.0-or-later
//! Program resume records (`OSC 7577`): programs tell the terminal the command that restores
//! them, so a terminal reopened after a restart can start them again.
//!
//! A report is `ESC ] 7577 ; <body> ST`. The body is `key=value` pairs separated by `:`, the
//! last of which is always `mac`:
//!
//! | Key | Value |
//! |---|---|
//! | `pid` | the process the command restores (decimal) |
//! | `time` | Unix seconds when the report was made (decimal) |
//! | `argv` | the restore command: comma-separated base64 elements, one literal argument each; the first is a bare command name or an absolute path |
//! | `cwd` | optional: base64 absolute directory to run it in |
//! | `clear` | `1`: forget the program's record (sent on an intentional exit) |
//! | `need` | comma-separated keys the terminal must understand, else it rejects the report |
//! | `mac` | lowercase hex SHA-256 of `<body before ":mac=">:<token>` |
//!
//! The token is random per terminal and reaches programs only through the environment
//! ([`TOKEN_ENV`]); programs never print it. So text that merely passes through the terminal
//! (a file shown with `cat`, a remote server's output) cannot make or change records: without
//! the token its `mac` is wrong.
//!
//! [`ResumeTracker`] keeps the records of one terminal:
//!
//! * a report with a wrong `mac`, a `time` far from the terminal's clock ([`TIME_WINDOW_SECS`])
//!   or older than the last one accepted from that `pid` is ignored and changes nothing;
//! * a report that passes those checks but is otherwise invalid is rejected and removes the
//!   records of its `pid`: the command it registered before is no longer known to be right;
//! * a record also goes when the shell reports (`OSC 133 ; D`) the end of the command during
//!   which it was registered, unless that command was stopped (`Ctrl+Z`) rather than ended:
//!   then the records go with the next command (`fg`), and with its end unless it is stopped
//!   too. A process that reports again goes with the command running then.
//!
//! Memory is bounded: at most [`MAX_RECORDS`] records of at most [`MAX_ARGV`] arguments, and
//! the replay times of at most [`MAX_SEEN`] processes. Parsing is linear in the report.

use base64::Engine as _;
use sha2::{Digest as _, Sha256};
use std::collections::VecDeque;

/// The environment variable that carries a terminal's token to the programs in it.
pub const TOKEN_ENV: &str = "OSC7577_TOKEN";
/// The OSC number of program resume reports.
pub const OSC_CODE: &str = "7577";
/// Records kept per terminal; a new program's report is ignored while all are in use.
pub const MAX_RECORDS: usize = 8;
/// Arguments in a restore command, the program included.
pub const MAX_ARGV: usize = 64;
/// Bytes of one decoded argument or directory.
pub const MAX_ELEMENT_LEN: usize = 4096;
/// How far a report's `time` may be from the terminal's clock, in seconds (either way: the
/// clocks of servers reached over SSH are seldom exactly the same).
pub const TIME_WINDOW_SECS: u64 = 300;
/// Processes whose last accepted report time is remembered (replay protection).
pub const MAX_SEEN: usize = 64;
/// Shortest and longest token a terminal hands out.
pub const TOKEN_LEN: std::ops::RangeInclusive<usize> = 22..=64;

/// The keys this terminal understands (what a `need` list may ask for).
const KNOWN_KEYS: &[&str] = &["pid", "time", "argv", "cwd", "clear", "need", "mac"];

/// Whether `token` is usable: 22 to 64 characters from `[A-Za-z0-9_-]`, so it can go into an
/// environment variable and a shell script without quoting.
#[must_use]
pub fn is_valid_token(token: &str) -> bool {
    TOKEN_LEN.contains(&token.len())
        && token
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// The `mac` of a report body `signed` (everything before `:mac=`) under `token`: lowercase hex
/// SHA-256 of `signed:token`.
#[must_use]
pub fn mac(signed: &[u8], token: &str) -> String {
    let mut h = Sha256::new();
    h.update(signed);
    h.update(b":");
    h.update(token.as_bytes());
    let digest = h.finalize();
    let mut out = String::with_capacity(64);
    for b in digest {
        use std::fmt::Write as _;
        let _ = write!(out, "{b:02x}");
    }
    out
}

/// Compares two byte strings in time that depends only on their lengths.
fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// A program that registered the command that restores it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Record {
    /// The process the command restores.
    pub pid: u32,
    /// The command: a bare program name or an absolute path, then its arguments.
    pub argv: Vec<String>,
    /// The absolute directory to run it in, if the program named one.
    pub cwd: Option<String>,
    /// Registration order within the terminal (a process keeps its first one).
    order: u64,
    /// The shell's command (`OSC 133 ; C`) that was running when the program registered.
    command: Option<u64>,
}

/// A report that changed nothing, and why (for tests and logs).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ignored {
    /// Not well-formed enough to check, or `mac` is wrong.
    Mac,
    /// `time` is missing, far from the clock or older than the last one from that process.
    Time,
    /// All [`MAX_RECORDS`] are in use by other programs.
    Full,
}

/// What a report did.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Outcome {
    /// It changed nothing.
    Ignored(Ignored),
    /// It registered or replaced a program's record.
    Registered,
    /// It removed the program's record (`clear=1`).
    Cleared,
    /// It was rejected as invalid (passing `mac` and `time`); the records of its process, if
    /// any, were removed.
    Rejected,
}

/// What a report asks for, once checked.
enum Request {
    Set {
        argv: Vec<String>,
        cwd: Option<String>,
    },
    Clear,
}

/// The records of one terminal. See the [module docs](self).
#[derive(Debug, Clone)]
pub struct ResumeTracker {
    token: String,
    records: Vec<Record>,
    /// Per process: the last accepted `time` and whether that report cleared its record.
    seen: VecDeque<(u32, u64, bool)>,
    next_order: u64,
    /// The shell's command running now (between `OSC 133 ; C` and `D`), by number.
    running: Option<u64>,
    next_command: u64,
    /// The last command, if it was stopped rather than ended: its records go with the next.
    stopped: Option<u64>,
}

impl ResumeTracker {
    /// A tracker for a terminal whose programs got `token`; `None` if it is not a valid token
    /// (see [`is_valid_token`]).
    #[must_use]
    pub fn new(token: &str) -> Option<Self> {
        is_valid_token(token).then(|| Self {
            token: token.to_owned(),
            records: Vec::new(),
            seen: VecDeque::new(),
            next_order: 0,
            running: None,
            next_command: 0,
            stopped: None,
        })
    }

    /// The terminal's token.
    #[must_use]
    pub fn token(&self) -> &str {
        &self.token
    }

    /// The records, in the order the programs registered.
    #[must_use]
    pub fn records(&self) -> &[Record] {
        &self.records
    }

    /// Takes an OSC payload from the terminal's output (`now`: Unix seconds) and returns
    /// whether the records changed. Reads program resume reports and the shell integration's
    /// command marks (`OSC 133` / `633` `C`, `D` and `A`); anything else is passed over.
    pub fn feed_osc(&mut self, payload: &[u8], now: u64) -> bool {
        let Some((code, rest)) = split_once(payload, b';') else {
            return false;
        };
        match code {
            b"7577" => {
                // Reports are rare and the records few: compared as they were.
                let before = self.records.clone();
                let _ = self.report(rest, now);
                self.records != before
            }
            b"133" | b"633" => {
                let (kind, params) = split_once(rest, b';').unwrap_or((rest, &[]));
                match kind {
                    b"C" => {
                        let command = self.next_command;
                        self.running = Some(command);
                        self.next_command += 1;
                        // The programs of a stopped command may go on in this one (`fg`): they
                        // go when it ends.
                        if let Some(stopped) = self.stopped.take() {
                            for r in &mut self.records {
                                if r.command == Some(stopped) {
                                    r.command = Some(command);
                                }
                            }
                        }
                        false
                    }
                    b"D" => {
                        let exit = params
                            .split(|&b| b == b';')
                            .next()
                            .and_then(|s| std::str::from_utf8(s).ok())
                            .and_then(|s| s.trim().parse::<i32>().ok());
                        self.command_ended(exit)
                    }
                    // A prompt after a command without `D` (some shells leave it out).
                    b"A" => self.command_ended(None),
                    _ => false,
                }
            }
            _ => false,
        }
    }

    /// The running command ended with `exit`: the programs that registered during it are gone,
    /// unless it was stopped (128 + SIGTSTP, SIGSTOP, SIGTTIN or SIGTTOU on Linux or macOS), as
    /// with `Ctrl+Z`, which leaves the program waiting in the background: then they go with the
    /// next command, which may bring it back (`fg`).
    fn command_ended(&mut self, exit: Option<i32>) -> bool {
        let Some(command) = self.running.take() else {
            return false;
        };
        if exit.is_some_and(|e| (145..=150).contains(&e)) {
            self.stopped = Some(command);
            return false;
        }
        let before = self.records.len();
        self.records.retain(|r| r.command != Some(command));
        self.records.len() != before
    }

    /// Takes a report body (after `7577;`) made at `now` (Unix seconds).
    pub fn report(&mut self, body: &[u8], now: u64) -> Outcome {
        // `mac` is always the last key, and its value is 64 hex digits.
        let Some(at) = rfind(body, b":mac=") else {
            return Outcome::Ignored(Ignored::Mac);
        };
        let (signed, given) = (&body[..at], &body[at + 5..]);
        if given.len() != 64
            || !same(
                &given.to_ascii_lowercase(),
                mac(signed, &self.token).as_bytes(),
            )
        {
            return Outcome::Ignored(Ignored::Mac);
        }
        let mut pairs: Vec<(&[u8], &[u8])> = Vec::new();
        let mut malformed = false;
        for part in signed.split(|&b| b == b':') {
            match split_once(part, b'=') {
                Some((k, v)) if !k.is_empty() => pairs.push((k, v)),
                _ => malformed = true,
            }
        }
        let value = |key: &str| {
            let mut it = pairs.iter().filter(|(k, _)| *k == key.as_bytes());
            let first = it.next().map(|(_, v)| *v);
            // A key given twice is ambiguous: as if not given, and the report is invalid.
            if it.next().is_some() { None } else { first }
        };
        let pid = value("pid")
            .and_then(parse_decimal::<u32>)
            .filter(|p| *p > 0);
        // Time first: a report from another time changes nothing, whatever else it says.
        let Some(time) = value("time").and_then(parse_decimal::<u64>) else {
            return Outcome::Ignored(Ignored::Time);
        };
        if time.abs_diff(now) > TIME_WINDOW_SECS {
            return Outcome::Ignored(Ignored::Time);
        }
        let clear = value("clear");
        if let Some(pid) = pid
            && let Some(&(_, last, cleared)) = self.seen.iter().find(|(p, ..)| *p == pid)
            // A report made in the same second as the last one counts, unless that one cleared
            // the record and this one would bring it back.
            && (time < last || (time == last && cleared && clear.is_none()))
        {
            return Outcome::Ignored(Ignored::Time);
        }
        let Some(pid) = pid else {
            // Without a process there are no records to take away.
            return Outcome::Rejected;
        };
        self.remember(pid, time, clear.is_some());
        let duplicate = pairs
            .iter()
            .enumerate()
            .any(|(i, (k, _))| pairs[..i].iter().any(|(j, _)| j == k));
        let request = if malformed || duplicate {
            None
        } else {
            request(value("argv"), value("cwd"), clear, value("need"))
        };
        match request {
            None => {
                self.remove(pid);
                Outcome::Rejected
            }
            Some(Request::Clear) => {
                self.remove(pid);
                Outcome::Cleared
            }
            Some(Request::Set { argv, cwd }) => self.set(pid, argv, cwd),
        }
    }

    fn remember(&mut self, pid: u32, time: u64, cleared: bool) {
        self.seen.retain(|(p, ..)| *p != pid);
        if self.seen.len() >= MAX_SEEN {
            self.seen.pop_front();
        }
        self.seen.push_back((pid, time, cleared));
    }

    fn remove(&mut self, pid: u32) {
        self.records.retain(|r| r.pid != pid);
    }

    fn set(&mut self, pid: u32, argv: Vec<String>, cwd: Option<String>) -> Outcome {
        if let Some(r) = self.records.iter_mut().find(|r| r.pid == pid) {
            r.argv = argv;
            r.cwd = cwd;
            // It goes with the command running now (a stopped program brought back by `fg`).
            r.command = self.running;
            return Outcome::Registered;
        }
        if self.records.len() >= MAX_RECORDS {
            // The programs that registered first are kept: an ancestor registers before the
            // programs it starts.
            return Outcome::Ignored(Ignored::Full);
        }
        self.records.push(Record {
            pid,
            argv,
            cwd,
            order: self.next_order,
            command: self.running,
        });
        self.next_order += 1;
        Outcome::Registered
    }

    /// Keeps only the records `keep` agrees to (e.g. of processes still running); returns
    /// whether any went.
    pub fn retain(&mut self, mut keep: impl FnMut(&Record) -> bool) -> bool {
        let before = self.records.len();
        self.records.retain(|r| keep(r));
        self.records.len() != before
    }

    /// The record to resume the terminal with: of the programs whose ancestors (by
    /// `is_ancestor(a, b)`: `a` is an ancestor of `b`) did not register, the one that
    /// registered first. Without knowledge of the process tree, the first to register.
    #[must_use]
    pub fn choose(&self, is_ancestor: impl Fn(u32, u32) -> bool) -> Option<&Record> {
        self.records
            .iter()
            .filter(|r| {
                !self
                    .records
                    .iter()
                    .any(|o| o.pid != r.pid && is_ancestor(o.pid, r.pid))
            })
            .min_by_key(|r| r.order)
    }
}

/// What the keys of a report (with `mac` and `time` passed) ask for, `None` if it is invalid.
fn request(
    argv: Option<&[u8]>,
    cwd: Option<&[u8]>,
    clear: Option<&[u8]>,
    need: Option<&[u8]>,
) -> Option<Request> {
    if let Some(need) = need {
        let understood = need
            .split(|&b| b == b',')
            .all(|k| KNOWN_KEYS.iter().any(|known| known.as_bytes() == k));
        if !understood {
            return None;
        }
    }
    if let Some(clear) = clear {
        return (clear == b"1").then_some(Request::Clear);
    }
    let argv = parse_argv(argv?)?;
    let cwd = match cwd {
        Some(c) => Some(decode(c).filter(|d| is_absolute(d))?),
        None => None,
    };
    Some(Request::Set { argv, cwd })
}

/// The restore command: comma-separated base64 elements, at most [`MAX_ARGV`].
fn parse_argv(v: &[u8]) -> Option<Vec<String>> {
    let mut argv = Vec::new();
    for element in v.split(|&b| b == b',') {
        if argv.len() == MAX_ARGV {
            return None;
        }
        argv.push(decode(element)?);
    }
    let program = argv.first()?;
    is_program(program).then_some(argv)
}

/// Whether `p` names a program: a bare command name (no path separators, not `.` or `..`) or
/// an absolute path, never a relative one; nothing that reads as an option or as a variable
/// assignment (`-x`, `A=b`) where it is run.
fn is_program(p: &str) -> bool {
    if p.is_empty() || p.starts_with('-') || p.contains('=') {
        return false;
    }
    if is_absolute(p) {
        return true;
    }
    !p.contains(['/', '\\']) && p != "." && p != ".." && !p.contains(':')
}

/// Whether `p` is an absolute path: `/…`, or `C:\…` / `C:/…` on Windows. A UNC or device
/// path (`\\server\share`, `//server`) is not taken: looking at one on Windows connects to the
/// server with the user's credentials.
fn is_absolute(p: &str) -> bool {
    if crate::shell::is_unc_path(p) {
        return false;
    }
    let b = p.as_bytes();
    b.first() == Some(&b'/')
        || (b.len() >= 3
            && b[0].is_ascii_alphabetic()
            && b[1] == b':'
            && matches!(b[2], b'\\' | b'/'))
}

/// A base64 element as text: at most [`MAX_ELEMENT_LEN`] bytes of UTF-8 without control
/// characters (which would do something else than they show when typed into a shell).
fn decode(v: &[u8]) -> Option<String> {
    // Four base64 characters per three bytes.
    if v.len() > MAX_ELEMENT_LEN.div_ceil(3) * 4 {
        return None;
    }
    let bytes = BASE64.decode(v).ok()?;
    if bytes.len() > MAX_ELEMENT_LEN {
        return None;
    }
    let s = String::from_utf8(bytes).ok()?;
    (!s.chars().any(char::is_control)).then_some(s)
}

/// Standard base64, with or without padding.
const BASE64: base64::engine::GeneralPurpose = base64::engine::GeneralPurpose::new(
    &base64::alphabet::STANDARD,
    base64::engine::GeneralPurposeConfig::new()
        .with_decode_padding_mode(base64::engine::DecodePaddingMode::Indifferent),
);

/// A decimal number of plain ASCII digits (no sign, no spaces), at most 20 of them.
fn parse_decimal<T: std::str::FromStr>(v: &[u8]) -> Option<T> {
    if v.is_empty() || v.len() > 20 || !v.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(v).ok()?.parse().ok()
}

fn split_once(b: &[u8], sep: u8) -> Option<(&[u8], &[u8])> {
    let i = b.iter().position(|&x| x == sep)?;
    Some((&b[..i], &b[i + 1..]))
}

fn rfind(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).rposition(|w| w == needle)
}

/// Builds a signed report body (`…:mac=…`) for `pairs` under `token`, as a program would.
/// For tests and documentation examples.
#[must_use]
pub fn sign(pairs: &str, token: &str) -> String {
    format!("{pairs}:mac={}", mac(pairs.as_bytes(), token))
}

/// Base64 of `s` (standard, padded), as programs encode `argv` elements and `cwd`.
#[must_use]
pub fn encode(s: &str) -> String {
    base64::engine::general_purpose::STANDARD.encode(s)
}

#[cfg(test)]
mod tests {
    use super::*;

    const TOKEN: &str = "abcdefghijklmnopqrstuvwxyz012345";
    const NOW: u64 = 1_800_000_000;

    fn argv(args: &[&str]) -> String {
        args.iter().map(|a| encode(a)).collect::<Vec<_>>().join(",")
    }

    fn tracker() -> ResumeTracker {
        ResumeTracker::new(TOKEN).expect("valid token")
    }

    /// Feeds `pairs`, signed, as an OSC payload.
    fn feed(t: &mut ResumeTracker, pairs: &str) -> bool {
        t.feed_osc(format!("7577;{}", sign(pairs, TOKEN)).as_bytes(), NOW)
    }

    fn set(pid: u32, time: u64, args: &[&str]) -> String {
        format!("pid={pid}:time={time}:argv={}", argv(args))
    }

    #[test]
    fn tokens_are_checked() {
        assert!(is_valid_token(TOKEN));
        assert!(is_valid_token(&"a".repeat(22)));
        assert!(!is_valid_token(&"a".repeat(21)));
        assert!(!is_valid_token(&"a".repeat(65)));
        assert!(!is_valid_token("abcdefghijklmnopqrstuvwxyz 12345"));
        assert!(!is_valid_token("abcdefghijklmnopqrstuvwxyz'12345"));
        assert!(ResumeTracker::new("short").is_none());
    }

    #[test]
    fn mac_is_sha256_of_the_body_and_token() {
        // printf '%s' 'pid=1:time=2:abcdefghijklmnopqrstuvwxyz012345' | sha256sum
        assert_eq!(
            mac(b"pid=1:time=2", TOKEN),
            "7cc3713dc3ec9d3b3e7c795584cb17b8f748261d7d45f65c6a274f6e44c85705"
        );
    }

    #[test]
    fn registers_a_program() {
        let mut t = tracker();
        let cwd = encode("/home/me/notes");
        assert!(feed(
            &mut t,
            &format!("{}:cwd={cwd}", set(42, NOW, &["vim", "notes.md", "a b"]))
        ));
        let r = &t.records()[0];
        assert_eq!(r.pid, 42);
        assert_eq!(r.argv, ["vim", "notes.md", "a b"]);
        assert_eq!(r.cwd.as_deref(), Some("/home/me/notes"));
        // An absolute program, an empty argument and no padding are fine.
        let unpadded = format!("{},", encode("/usr/bin/nvim").trim_end_matches('='));
        assert!(feed(&mut t, &format!("pid=43:time={NOW}:argv={unpadded}")));
        assert_eq!(t.records()[1].argv, ["/usr/bin/nvim", ""]);
    }

    #[test]
    fn a_wrong_mac_changes_nothing() {
        let mut t = tracker();
        assert!(feed(&mut t, &set(42, NOW, &["vim"])));
        let pairs = set(42, NOW + 1, &["emacs"]);
        // Signed with another token, cut off, without one, or with a bad one.
        let other = sign(&pairs, "zyxwvutsrqponmlkjihgfedcba9876543");
        let reports = [
            other.clone(),
            other[..other.len() - 1].to_owned(),
            pairs.clone(),
            format!("{pairs}:mac=zz"),
            format!("{pairs}:mac={}", "0".repeat(64)),
        ];
        for r in reports {
            assert_eq!(
                t.report(r.as_bytes(), NOW),
                Outcome::Ignored(Ignored::Mac),
                "{r}"
            );
        }
        // Not even a clear without the token.
        assert_eq!(
            t.report(format!("pid=42:time={NOW}:clear=1").as_bytes(), NOW),
            Outcome::Ignored(Ignored::Mac)
        );
        assert_eq!(t.records()[0].argv, ["vim"]);
        // Upper case hex is the same mac.
        let signed = sign(&set(42, NOW + 1, &["emacs"]), TOKEN);
        let (body, m) = signed.rsplit_once(":mac=").expect("mac");
        let upper = format!("{body}:mac={}", m.to_ascii_uppercase());
        assert_eq!(t.report(upper.as_bytes(), NOW), Outcome::Registered);
    }

    #[test]
    fn mac_must_be_last() {
        let mut t = tracker();
        let signed = sign(&set(42, NOW, &["vim"]), TOKEN);
        let r = format!("{signed}:cwd={}", encode("/tmp"));
        assert_eq!(t.report(r.as_bytes(), NOW), Outcome::Ignored(Ignored::Mac));
    }

    #[test]
    fn reports_from_another_time_change_nothing() {
        let mut t = tracker();
        assert!(feed(&mut t, &set(42, NOW, &["vim"])));
        for time in [NOW - TIME_WINDOW_SECS - 1, NOW + TIME_WINDOW_SECS + 1] {
            assert!(!feed(&mut t, &set(42, time, &["emacs"])));
            assert!(!feed(&mut t, &format!("pid=42:time={time}:clear=1")));
        }
        assert!(!feed(&mut t, &format!("pid=42:argv={}", argv(&["emacs"]))));
        assert!(!feed(
            &mut t,
            &format!("pid=42:time=-5:argv={}", argv(&["emacs"]))
        ));
        assert_eq!(t.records()[0].argv, ["vim"]);
        // Within the window either way is fine (a server's clock may be a bit off).
        assert!(feed(&mut t, &set(7, NOW - TIME_WINDOW_SECS, &["top"])));
        assert!(feed(&mut t, &set(8, NOW + TIME_WINDOW_SECS, &["top"])));
    }

    #[test]
    fn replayed_reports_change_nothing() {
        let mut t = tracker();
        let first = format!("7577;{}", sign(&set(42, NOW - 10, &["vim", "a"]), TOKEN));
        assert!(t.feed_osc(first.as_bytes(), NOW));
        assert!(feed(&mut t, &set(42, NOW - 5, &["vim", "b"])));
        // The older report again (`cat` of a log of the session) is ignored.
        assert_eq!(
            t.report(&first.as_bytes()[5..], NOW),
            Outcome::Ignored(Ignored::Time)
        );
        assert_eq!(t.records()[0].argv, ["vim", "b"]);
        // A clear, then the report it cleared, made in the same second: stays cleared.
        let same = set(42, NOW, &["vim", "c"]);
        assert!(feed(&mut t, &same));
        assert!(feed(&mut t, &format!("pid=42:time={NOW}:clear=1")));
        assert!(!feed(&mut t, &same));
        assert!(t.records().is_empty());
        // A newer one registers again.
        assert!(feed(&mut t, &set(42, NOW + 1, &["vim", "d"])));
        // Other processes have their own times.
        assert!(feed(&mut t, &set(43, NOW - 100, &["top"])));
    }

    #[test]
    fn clear_removes_the_record() {
        let mut t = tracker();
        assert!(feed(&mut t, &set(42, NOW, &["vim"])));
        assert!(feed(&mut t, &set(43, NOW, &["top"])));
        assert!(feed(&mut t, &format!("pid=42:time={NOW}:clear=1")));
        assert_eq!(t.records().len(), 1);
        assert_eq!(t.records()[0].pid, 43);
        // Nothing to clear is no change.
        assert!(!feed(&mut t, &format!("pid=42:time={}:clear=1", NOW + 1)));
    }

    #[test]
    fn invalid_reports_remove_the_programs_records() {
        let bad = [
            // A relative program, an option, an assignment, `.`, a drive-relative path.
            format!("pid=42:time={NOW}:argv={}", argv(&["./vim"])),
            format!("pid=42:time={NOW}:argv={}", argv(&["bin/vim"])),
            format!("pid=42:time={NOW}:argv={}", argv(&["-vim"])),
            format!("pid=42:time={NOW}:argv={}", argv(&["A=b"])),
            format!("pid=42:time={NOW}:argv={}", argv(&[".."])),
            format!("pid=42:time={NOW}:argv={}", argv(&["C:vim"])),
            format!("pid=42:time={NOW}:argv={}", argv(&[""])),
            // A UNC path, as the program or the directory.
            format!(
                "pid=42:time={NOW}:argv={}",
                argv(&["\\\\server\\share\\vim.exe"])
            ),
            format!(
                "pid=42:time={NOW}:argv={}:cwd={}",
                argv(&["vim"]),
                encode("//server/share")
            ),
            // A relative directory.
            format!(
                "pid=42:time={NOW}:argv={}:cwd={}",
                argv(&["vim"]),
                encode("notes")
            ),
            // Control characters (a newline would run what follows it).
            format!("pid=42:time={NOW}:argv={}", argv(&["vim", "a\nrm -rf ~"])),
            format!("pid=42:time={NOW}:argv={}", argv(&["vim\u{1b}[2J"])),
            // Not base64, not UTF-8.
            format!("pid=42:time={NOW}:argv=!!!"),
            format!("pid=42:time={NOW}:argv=/w=="),
            // No command, a key twice, a pair without `=`.
            format!("pid=42:time={NOW}"),
            format!(
                "pid=42:time={NOW}:argv={}:argv={}",
                argv(&["vim"]),
                argv(&["vi"])
            ),
            format!("pid=42:time={NOW}:argv={}:oops", argv(&["vim"])),
            // A clear that is not `1`, a key the terminal must understand and does not.
            format!("pid=42:time={NOW}:clear=yes"),
            format!("pid=42:time={NOW}:argv={}:need=argv,env", argv(&["vim"])),
        ];
        for (i, pairs) in bad.iter().enumerate() {
            let mut t = tracker();
            assert!(feed(&mut t, &set(42, NOW - 1, &["vim", "old"])));
            assert!(feed(&mut t, &set(43, NOW - 1, &["top"])));
            assert_eq!(
                t.report(sign(pairs, TOKEN).as_bytes(), NOW),
                Outcome::Rejected,
                "{i}: {pairs}"
            );
            assert_eq!(t.records().len(), 1, "{i}: {pairs}");
            assert_eq!(t.records()[0].pid, 43);
        }
        // Keys the terminal knows may be needed; unknown ones not needed are passed over.
        let mut t = tracker();
        assert!(feed(
            &mut t,
            &format!(
                "pid=42:time={NOW}:argv={}:need=pid,time,argv,cwd:color=blue",
                argv(&["vim"])
            )
        ));
    }

    #[test]
    fn limits_are_kept() {
        let mut t = tracker();
        let many: Vec<String> = (0..MAX_ARGV).map(|i| format!("a{i}")).collect();
        let refs: Vec<&str> = many.iter().map(String::as_str).collect();
        let mut args = vec!["vim"];
        args.extend(&refs[1..]);
        assert!(feed(&mut t, &set(1, NOW, &args)));
        args.push("one too many");
        assert_eq!(
            t.report(sign(&set(1, NOW + 1, &args), TOKEN).as_bytes(), NOW),
            Outcome::Rejected
        );
        let long = "x".repeat(MAX_ELEMENT_LEN);
        assert!(feed(&mut t, &set(2, NOW, &["vim", &long])));
        let longer = "x".repeat(MAX_ELEMENT_LEN + 1);
        assert_eq!(
            t.report(
                sign(&set(2, NOW + 1, &["vim", &longer]), TOKEN).as_bytes(),
                NOW
            ),
            Outcome::Rejected
        );
        // At most MAX_RECORDS programs; the first ones stay.
        let mut t = tracker();
        for pid in 1..=u32::try_from(MAX_RECORDS).expect("small") {
            assert!(feed(&mut t, &set(pid, NOW, &["vim"])));
        }
        assert_eq!(
            t.report(sign(&set(99, NOW, &["vim"]), TOKEN).as_bytes(), NOW),
            Outcome::Ignored(Ignored::Full)
        );
        // A program that has a record can still change it.
        assert!(feed(&mut t, &set(1, NOW, &["emacs"])));
        // The replay times are bounded too.
        for pid in 100..300 {
            let _ = feed(&mut t, &set(pid, NOW, &["vim"]));
        }
        assert!(t.seen.len() <= MAX_SEEN);
    }

    #[test]
    fn reports_of_2048_bytes_are_supported() {
        let mut t = tracker();
        let arg = "y".repeat(1500);
        let pairs = set(5, NOW, &["vim", &arg]);
        let report = format!("7577;{}", sign(&pairs, TOKEN));
        assert!(report.len() > 2048);
        // Through the scanner, as the app reads it, in small chunks.
        let mut scanner = crate::vt::VtScanner::new();
        let stream = format!("out\x1b]{report}\x1b\\more");
        let mut changed = false;
        for chunk in stream.as_bytes().chunks(5) {
            scanner.feed(chunk, |ev| {
                if let crate::vt::VtEvent::Osc(p) = ev {
                    changed |= t.feed_osc(p, NOW);
                }
            });
        }
        assert!(changed);
        assert_eq!(t.records()[0].argv[1], arg);
    }

    #[test]
    fn a_finished_command_takes_its_programs_along() {
        let mut t = tracker();
        // Registered at the prompt (a background job): not tied to a command.
        assert!(feed(&mut t, &set(1, NOW, &["server"])));
        assert!(!t.feed_osc(b"133;C", NOW));
        assert!(feed(&mut t, &set(2, NOW, &["vim"])));
        assert!(t.feed_osc(b"133;D;0", NOW));
        assert_eq!(t.records().len(), 1);
        assert_eq!(t.records()[0].pid, 1);
        // Stopped with Ctrl+Z (148 on Linux, 146 on macOS): still there.
        for (stopped, time) in [("148", NOW), ("146", NOW + 1)] {
            assert!(!t.feed_osc(b"633;C", NOW));
            assert!(feed(&mut t, &set(3, time, &["vim"])));
            assert!(!t.feed_osc(format!("633;D;{stopped}").as_bytes(), NOW));
            assert_eq!(t.records().len(), 2);
            assert!(feed(&mut t, &format!("pid=3:time={time}:clear=1")));
        }
        // Stopped, then brought back (`fg`) and ended there: gone with that command.
        assert!(!t.feed_osc(b"633;C", NOW));
        assert!(feed(&mut t, &set(3, NOW + 2, &["vim"])));
        assert!(!t.feed_osc(b"633;D;148", NOW));
        assert!(!t.feed_osc(b"633;A", NOW));
        assert!(!t.feed_osc(b"633;C", NOW));
        assert!(!t.feed_osc(b"633;D;148", NOW));
        assert_eq!(t.records().len(), 2, "stopped again: kept");
        assert!(!t.feed_osc(b"633;C", NOW));
        assert!(t.feed_osc(b"633;D;0", NOW));
        assert_eq!(t.records().len(), 1);
        // A program that reports again goes with the command running then.
        assert!(feed(&mut t, &set(6, NOW, &["top"])));
        assert!(!t.feed_osc(b"633;C", NOW));
        assert!(!t.feed_osc(b"633;D;0", NOW), "registered at the prompt");
        assert!(!t.feed_osc(b"633;C", NOW));
        assert!(feed(&mut t, &set(6, NOW + 1, &["top", "-d", "1"])));
        assert!(t.feed_osc(b"633;D;0", NOW));
        assert_eq!(t.records().len(), 1);
        // A prompt without `D` ends the command too; a `D` without a command does nothing.
        assert!(!t.feed_osc(b"133;C", NOW));
        assert!(feed(&mut t, &set(4, NOW, &["htop"])));
        assert!(t.feed_osc(b"133;A", NOW));
        assert!(!t.feed_osc(b"133;D;0", NOW));
        assert_eq!(t.records().len(), 1);
        // Other OSC sequences are passed over.
        assert!(!t.feed_osc(b"7;file:///tmp", NOW));
        assert!(!t.feed_osc(b"7577", NOW));
    }

    /// The example for program authors in `docs/guide/terminal.md`, run by `sh`.
    #[test]
    fn the_documented_shell_example_registers() {
        let script = r#"
if [ -n "$OSC7577_TOKEN" ]; then
  b64() { printf '%s' "$1" | base64 | tr -d '\n'; }
  body="pid=$$:time=$(date +%s):argv=$(b64 notes),$(b64 --resume):cwd=$(b64 "$PWD")"
  mac=$(printf '%s:%s' "$body" "$OSC7577_TOKEN" |
    { sha256sum 2>/dev/null || shasum -a 256; } | cut -d' ' -f1)
  printf '\033]7577;%s:mac=%s\033\\' "$body" "$mac"
fi
printf '%s' "$PWD" >&2
"#;
        let Ok(out) = std::process::Command::new("sh")
            .arg("-c")
            .arg(script)
            .env(TOKEN_ENV, TOKEN)
            .current_dir("/")
            .output()
        else {
            // No POSIX shell here (Windows).
            return;
        };
        if !out.status.success() || out.stdout.is_empty() {
            // No sha256sum, shasum or base64.
            return;
        }
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map_or(0, |d| d.as_secs());
        let mut t = tracker();
        let mut scanner = crate::vt::VtScanner::new();
        scanner.feed(&out.stdout, |ev| {
            if let crate::vt::VtEvent::Osc(p) = ev {
                let _ = t.feed_osc(p, now);
            }
        });
        let r = t.records().first().expect("registered");
        assert_eq!(r.argv, ["notes", "--resume"]);
        // The shell's own name for the folder (Git Bash on Windows calls `D:\` `/d`).
        let pwd = String::from_utf8_lossy(&out.stderr);
        assert_eq!(r.cwd.as_deref(), Some(pwd.as_ref()));
    }

    #[test]
    fn ancestors_are_chosen_over_their_children() {
        let mut t = tracker();
        assert!(t.choose(|_, _| false).is_none());
        // The child registered first (an agent that registered after starting the editor).
        assert!(feed(&mut t, &set(20, NOW, &["vim"])));
        assert!(feed(&mut t, &set(10, NOW, &["agent"])));
        assert!(feed(&mut t, &set(30, NOW, &["top"])));
        let parent = |a: u32, b: u32| a == 10 && b == 20;
        assert_eq!(t.choose(parent).map(|r| r.pid), Some(10));
        // Without the process tree, the first to register.
        assert_eq!(t.choose(|_, _| false).map(|r| r.pid), Some(20));
        assert!(t.retain(|r| r.pid != 20));
        assert!(!t.retain(|_| true));
        assert_eq!(t.choose(|_, _| false).map(|r| r.pid), Some(10));
    }
}
