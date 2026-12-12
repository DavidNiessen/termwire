// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal control requests from `tw` (shell integration): `tw run`, `send`, `key`, `capture`,
//! `wait`, `events`, `ls`, `close`, and `tw open URL` (see [`crate::link`]).
//!
//! Anything a terminal shows can contain escape sequences (`cat evil.txt`), so a request is
//! never taken from the output alone. The integration scripts:
//!
//! 1. create a private folder (`mktemp -d`, mode `0700`) named `termwire-ctl-XXXXXXXXXX`;
//! 2. write the request file `q` there: [`REQUEST_VERSION`], the session's control key (from
//!    [`KEY_VAR`], which only the shell's environment holds and which is never printed), then
//!    the arguments, one per line, escaped like other `633` reports (`\\`, `\xHH`); `tw send`
//!    with text on standard input puts it into the file `i`;
//! 3. print `OSC 633 ; P ; TermwireCtl=<nonce> ; <folder>` ([`REPORT`]) to the terminal.
//!
//! The app reads and deletes `q` over the session's own file channel (the local disk, or SFTP
//! for SSH), checks the key in constant time ([`parse_request`]) and ignores the request on
//! any mismatch, silently. Reading deletes the request, so the report cannot be replayed; the
//! app also remembers the folders it saw. The reply goes into the same folder: output in
//! chunks `o.1`, `o.2`, … (each written under another name, then renamed) that the shell
//! prints and deletes in order, and last `x`, the exit status and an optional message for
//! standard error.
//!
//! Programs the shell starts (such as one that runs `$BROWSER`) do not have that key. A
//! session has a second key for them, [`LINK_KEY_VAR`], that only opens links: a request with
//! it is taken only for `open` ([`KeyScope::Links`]).
//!
//! Everything here is pure and bounded: requests of at most [`MAX_REQUEST_BYTES`] and
//! [`MAX_ARGS`] arguments, linear parsers that never panic on untrusted input.

use std::time::Duration;

/// Environment variable with the session's control key (see [`valid_key`]). Never printed.
pub const KEY_VAR: &str = "TERMWIRE_CTL_KEY";
/// Environment variable with the session's second key, which only opens links (see
/// [`KeyScope::Links`]): kept in the environment for `termwire-browser`, the `$BROWSER` of SSH
/// sessions.
pub const LINK_KEY_VAR: &str = "TERMWIRE_LINK_KEY";
/// Set to `1` for the scripts to set `$BROWSER` to `termwire-browser` (unless it is set).
pub const BROWSER_VAR: &str = "TERMWIRE_BROWSER";
/// Environment variable with the id of the terminal a shell runs in (`tw ls` lists it).
pub const TERMINAL_VAR: &str = "TERMWIRE_TERMINAL";
/// The `OSC 633 ; P` report a request is announced with: `TermwireCtl=<nonce>;<folder>`.
pub const REPORT: &str = "TermwireCtl";
/// The start of the name of a request folder; 6 to 32 letters and digits follow.
pub const DIR_PREFIX: &str = "termwire-ctl-";
/// The first line of a request file.
pub const REQUEST_VERSION: &str = "tw1";
/// The request file in the folder.
pub const REQUEST_FILE: &str = "q";
/// Text for `tw send` from standard input, next to the request.
pub const STDIN_FILE: &str = "i";
/// The file with the exit status (and a message for standard error), written last.
pub const EXIT_FILE: &str = "x";
/// The largest request file.
pub const MAX_REQUEST_BYTES: usize = 16 * 1024;
/// The most arguments a request may have.
pub const MAX_ARGS: usize = 256;
/// The most text `tw send` takes (from its arguments or from standard input).
pub const MAX_TEXT_BYTES: usize = 64 * 1024;
/// The longest command line `tw run` types.
pub const MAX_COMMAND_BYTES: usize = 4096;
/// The most keys one `tw key` presses.
pub const MAX_KEYS: usize = 64;
/// The longest label of a terminal.
pub const MAX_LABEL_CHARS: usize = 64;
/// The longest path (a folder to run in, a request folder).
pub const MAX_PATH_BYTES: usize = 1024;
/// The longest a wait may last.
pub const MAX_WAIT: Duration = Duration::from_hours(7 * 24);
/// The most lines `tw capture` prints.
pub const MAX_CAPTURE_LINES: usize = 1000;
/// The most command blocks `tw capture` prints.
pub const MAX_CAPTURE_BLOCKS: usize = 20;

/// Exit status of `tw` when Termwire refused or could not do something (no such terminal,
/// denied, read-only mode).
pub const EXIT_ERROR: i32 = 1;
/// Exit status of `tw` for arguments it does not understand.
pub const EXIT_USAGE: i32 = 2;
/// Exit status of `tw wait` and `tw run --wait` when the time ran out (as `timeout(1)`).
pub const EXIT_TIMEOUT: i32 = 124;
/// Exit status of `tw wait` and `tw run --wait` when `tw` itself failed, or the command ended
/// without an exit status Termwire could see.
pub const EXIT_WAIT_FAILED: i32 = 125;

/// Whether `key` can be a control key: 32 to 128 ASCII letters and digits.
#[must_use]
pub fn valid_key(key: &str) -> bool {
    (32..=128).contains(&key.len()) && key.bytes().all(|b| b.is_ascii_alphanumeric())
}

/// The request folder named in a [`REPORT`] (already unescaped), if it can be one: an absolute
/// path (`/…`, or `C:\…` on Windows) of at most [`MAX_PATH_BYTES`] without control characters
/// or `..`, whose last part is [`DIR_PREFIX`] and 6 to 32 letters and digits.
#[must_use]
pub fn parse_dir(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > MAX_PATH_BYTES || raw.chars().any(char::is_control) {
        return None;
    }
    let b = raw.as_bytes();
    let windows = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\';
    if !(raw.starts_with('/') || windows) || crate::shell::is_unc_path(raw) {
        return None;
    }
    let trimmed = raw.trim_end_matches(['/', '\\']);
    let mut parts = trimmed.split(['/', '\\']);
    if parts.any(|p| p == "..") {
        return None;
    }
    let name = trimmed.rsplit(['/', '\\']).next()?;
    let rest = name.strip_prefix(DIR_PREFIX)?;
    ((6..=32).contains(&rest.len()) && rest.bytes().all(|c| c.is_ascii_alphanumeric()))
        .then(|| trimmed.to_owned())
}

/// Decodes a folder as the scripts escape it in a [`REPORT`]: `\\`, `\xHH` and (PowerShell,
/// for characters past ASCII) `\uHHHH`; other text is kept as it is.
#[must_use]
pub fn unescape_report(s: &[u8]) -> String {
    let text = String::from_utf8_lossy(s);
    let mut out = String::with_capacity(text.len());
    let mut bytes: Vec<u8> = Vec::new();
    let mut chars = text.char_indices().peekable();
    let hex = |s: &str| {
        s.bytes()
            .all(|b| b.is_ascii_hexdigit())
            .then(|| u32::from_str_radix(s, 16).ok())
            .flatten()
    };
    let flush = |bytes: &mut Vec<u8>, out: &mut String| {
        if !bytes.is_empty() {
            out.push_str(&String::from_utf8_lossy(bytes));
            bytes.clear();
        }
    };
    while let Some((i, c)) = chars.next() {
        if c == '\\' {
            let rest = &text[i + 1..];
            if rest.starts_with('\\') {
                flush(&mut bytes, &mut out);
                out.push('\\');
                chars.next();
                continue;
            }
            if let Some(h) = rest
                .strip_prefix('x')
                .and_then(|r| r.get(..2))
                .and_then(hex)
            {
                bytes.push(u8::try_from(h).unwrap_or(b'?'));
                for _ in 0..3 {
                    chars.next();
                }
                continue;
            }
            if let Some(u) = rest
                .strip_prefix('u')
                .and_then(|r| r.get(..4))
                .and_then(hex)
                .and_then(char::from_u32)
            {
                flush(&mut bytes, &mut out);
                out.push(u);
                for _ in 0..5 {
                    chars.next();
                }
                continue;
            }
        }
        flush(&mut bytes, &mut out);
        out.push(c);
    }
    flush(&mut bytes, &mut out);
    out
}

/// Why a request file was not taken. The app drops such requests without an answer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RequestError {
    TooLarge,
    NotUtf8,
    /// Not a request of this version (or not one at all).
    Version,
    /// The key is missing or wrong.
    Key,
    TooManyArgs,
}

impl std::fmt::Display for RequestError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            Self::TooLarge => "the request is too large",
            Self::NotUtf8 => "the request is not UTF-8 text",
            Self::Version => "not a tw request of this version",
            Self::Key => "the request does not carry the session's key",
            Self::TooManyArgs => "the request has too many arguments",
        })
    }
}

impl std::error::Error for RequestError {}

/// What the key a request carries allows.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KeyScope {
    /// The session's control key: any command.
    Full,
    /// The key for links ([`LINK_KEY_VAR`]): `open` only.
    Links,
}

/// Compares in time that depends on the lengths only.
fn same(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    a.iter().zip(b).fold(0u8, |acc, (x, y)| acc | (x ^ y)) == 0
}

/// The arguments of request file `data` if it carries `key` (see the [module docs](self)).
/// Lines may end in CR LF (PowerShell on Windows); an argument's own line breaks are escaped.
///
/// # Errors
///
/// When the file is too large, not UTF-8, of another version, has another key (or `key` is
/// not [valid](valid_key)) or too many arguments.
pub fn parse_request(data: &[u8], key: &str) -> Result<Vec<String>, RequestError> {
    parse_request_scoped(data, key, "").map(|(args, _)| args)
}

/// [`parse_request`] for a session with a control key and a key for links (empty: none):
/// also says which of them the request carries.
///
/// # Errors
///
/// As [`parse_request`]; [`RequestError::Key`] when it carries neither key.
pub fn parse_request_scoped(
    data: &[u8],
    key: &str,
    link_key: &str,
) -> Result<(Vec<String>, KeyScope), RequestError> {
    if data.len() > MAX_REQUEST_BYTES {
        return Err(RequestError::TooLarge);
    }
    let text = std::str::from_utf8(data).map_err(|_| RequestError::NotUtf8)?;
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = text
        .strip_suffix('\n')
        .unwrap_or(text)
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l));
    if lines.next() != Some(REQUEST_VERSION) {
        return Err(RequestError::Version);
    }
    let given = lines.next().unwrap_or_default();
    // All checked, so that a wrong key and an invalid one take the same time.
    let full = valid_key(key) & same(given.as_bytes(), key.as_bytes());
    let links = valid_key(link_key) & same(given.as_bytes(), link_key.as_bytes());
    let scope = match (full, links) {
        (true, _) => KeyScope::Full,
        (false, true) => KeyScope::Links,
        (false, false) => return Err(RequestError::Key),
    };
    let mut args = Vec::new();
    for line in lines {
        if args.len() == MAX_ARGS {
            return Err(RequestError::TooManyArgs);
        }
        args.push(crate::shell::vscode_unescape(line.as_bytes()));
    }
    Ok((args, scope))
}

/// Where `tw run` opens its terminal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Split {
    Right,
    Left,
    Up,
    Down,
}

impl Split {
    #[must_use]
    pub fn parse(s: &str) -> Option<Self> {
        match s.to_ascii_lowercase().as_str() {
            "right" | "r" => Some(Self::Right),
            "left" | "l" => Some(Self::Left),
            "up" | "u" | "above" | "top" => Some(Self::Up),
            "down" | "d" | "below" | "bottom" => Some(Self::Down),
            _ => None,
        }
    }

    #[must_use]
    pub const fn name(self) -> &'static str {
        match self {
            Self::Right => "right",
            Self::Left => "left",
            Self::Up => "up",
            Self::Down => "down",
        }
    }
}

/// `tw run`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Run {
    /// The command line typed into the new terminal (the words after `--`, joined by spaces).
    pub command: String,
    /// `None`: a new tab.
    pub split: Option<Split>,
    pub label: Option<String>,
    pub cwd: Option<String>,
    pub focus: bool,
    pub keep_open: bool,
    pub wait: bool,
    pub timeout: Option<Duration>,
    pub json: bool,
}

/// A `tw` control command (see [`parse_command`]). `target: None` is the calling terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Command {
    Help,
    Run(Run),
    Send {
        target: Option<String>,
        /// `None`: the text comes from standard input.
        text: Option<String>,
        submit: bool,
        json: bool,
    },
    Key {
        target: Option<String>,
        keys: Vec<String>,
        json: bool,
    },
    Capture {
        target: Option<String>,
        lines: Option<usize>,
        blocks: Option<usize>,
        json: bool,
    },
    Wait {
        target: Option<String>,
        timeout: Option<Duration>,
        json: bool,
    },
    Events {
        target: Option<String>,
        json: bool,
    },
    Ls {
        json: bool,
    },
    Close {
        target: String,
        json: bool,
    },
    /// `tw open URL…`: links for the browser of Termwire's device.
    Open {
        links: Vec<crate::link::Link>,
        json: bool,
    },
    /// A command of the line sent to the background, for a hidden shell (the shell asks: see
    /// [`crate::background`]).
    Background(crate::background::Background),
}

impl Command {
    /// Whether the answer is JSON.
    #[must_use]
    pub fn json(&self) -> bool {
        match self {
            Self::Help => false,
            Self::Run(r) => r.json,
            Self::Send { json, .. }
            | Self::Key { json, .. }
            | Self::Capture { json, .. }
            | Self::Wait { json, .. }
            | Self::Events { json, .. }
            | Self::Ls { json }
            | Self::Close { json, .. }
            | Self::Open { json, .. } => *json,
            Self::Background(_) => false,
        }
    }

    /// Whether this command's exit status is that of a command it waited for (then `tw`'s
    /// own failures exit with [`EXIT_WAIT_FAILED`] instead of [`EXIT_ERROR`]).
    #[must_use]
    pub fn waits(&self) -> bool {
        matches!(self, Self::Wait { .. } | Self::Run(Run { wait: true, .. }))
    }
}

/// The subcommands [`parse_command`] knows (the others open files, see `tw open`; the shell
/// sends `open` with links only).
pub const SUBCOMMANDS: &[&str] = &[
    "run", "send", "key", "capture", "wait", "events", "ls", "close", "help", "open",
];

/// What `tw help` prints.
pub const USAGE: &str = "\
Usage: tw COMMAND [OPTIONS]

Open and edit files, open links:
  tw FILE[:LINE[:COL]]...      open files in Termwire's editor (--wait: until closed)
  tw folder|files|diff|log     see Termwire's documentation (Opening files)
  tw open URL...               open http, https or mailto links in the browser of
                               the device Termwire runs on (it asks you first)

Control terminals (Termwire asks you first, as for AI agents):
  tw run [--split right|left|up|down] [--label L] [--cwd DIR] [--no-focus]
         [--keep-open] [--wait [--timeout T]] [--json] -- COMMAND...
                               run COMMAND in a new tab or split; prints its id
  tw send [-t TARGET] [--submit] [TEXT...]
                               type TEXT (or standard input) into a terminal
  tw key [-t TARGET] KEY...    press keys: enter, tab, esc, up, ctrl+c, alt+x, f5, q...
  tw capture [-t TARGET] [--lines N | --blocks N] [--json]
                               print recent output, or the last command blocks
  tw wait -t TARGET [--timeout T] [--json]
                               wait for the running command; exit with its status
  tw events [-t TARGET] [--json]
                               print events (command started/finished, bell, closed)
  tw ls [--json]               list terminals
  tw close -t TARGET           close a terminal

TARGET is a terminal id (or the start of one), or its label; the default is this terminal.
T is a duration such as 90, 30s, 10m or 1h. Exit status: 0 ok, 1 error or denied,
2 usage; wait and run --wait: the command's status, 124 timeout, 125 tw failed.
";

/// A usage error, shown as `tw: <message>`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct UsageError(pub String);

impl std::fmt::Display for UsageError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for UsageError {}

fn usage(msg: impl Into<String>) -> UsageError {
    UsageError(msg.into())
}

/// Reads options of `args` one by one: `--name value`, `--name=value`, `-t value` and flags;
/// `--` ends them.
struct Opts<'a> {
    args: &'a [String],
    i: usize,
    /// After `--` or the first word that is not an option (with `stop_at_words`).
    rest: bool,
}

enum Opt<'a> {
    Flag(&'a str),
    Value(&'a str, String),
    Word(&'a str),
}

/// Options that take a value.
const VALUED: &[&str] = &[
    "-t",
    "--target",
    "--split",
    "--label",
    "--cwd",
    "--timeout",
    "--lines",
    "-n",
    "--blocks",
];

impl<'a> Opts<'a> {
    fn new(args: &'a [String]) -> Self {
        Self {
            args,
            i: 0,
            rest: false,
        }
    }

    fn next(&mut self) -> Result<Option<Opt<'a>>, UsageError> {
        let Some(a) = self.args.get(self.i) else {
            return Ok(None);
        };
        self.i += 1;
        if self.rest {
            return Ok(Some(Opt::Word(a)));
        }
        if a == "--" {
            self.rest = true;
            return self.next();
        }
        if !a.starts_with('-') || a == "-" {
            return Ok(Some(Opt::Word(a)));
        }
        if let Some((name, value)) = a.split_once('=')
            && name.starts_with("--")
        {
            if !VALUED.contains(&name) {
                return Err(usage(format!("{name} takes no value")));
            }
            return Ok(Some(Opt::Value(name, value.to_owned())));
        }
        if VALUED.contains(&a.as_str()) {
            let value = self
                .args
                .get(self.i)
                .ok_or_else(|| usage(format!("{a} needs a value")))?;
            self.i += 1;
            return Ok(Some(Opt::Value(a, value.clone())));
        }
        Ok(Some(Opt::Flag(a)))
    }

    /// The words left after the current position (everything after `--`).
    fn remaining(&mut self) -> Vec<String> {
        let rest = self.args[self.i..].to_vec();
        self.i = self.args.len();
        rest
    }
}

/// Parses a duration: `90` (seconds), `30s`, `10m`, `1h`, `2d`, `1h30m`, `500ms`; at most
/// [`MAX_WAIT`].
///
/// # Errors
///
/// When it is not a duration, zero or too long.
pub fn parse_duration(s: &str) -> Result<Duration, UsageError> {
    let bad = || {
        usage(format!(
            "'{s}' is not a duration (such as 90, 30s, 10m or 1h)"
        ))
    };
    let s = s.trim();
    if s.is_empty() || s.len() > 32 {
        return Err(bad());
    }
    if s.bytes().all(|b| b.is_ascii_digit()) {
        let secs: u64 = s.parse().map_err(|_| bad())?;
        return checked(Duration::from_secs(secs), s);
    }
    let mut total = Duration::ZERO;
    let mut rest = s;
    while !rest.is_empty() {
        let digits = rest.bytes().take_while(u8::is_ascii_digit).count();
        if digits == 0 {
            return Err(bad());
        }
        let n: u64 = rest[..digits].parse().map_err(|_| bad())?;
        rest = &rest[digits..];
        let unit = rest.bytes().take_while(u8::is_ascii_alphabetic).count();
        let part = match &rest[..unit] {
            "ms" => Duration::from_millis(n),
            "s" => Duration::from_secs(n),
            "m" => Duration::from_secs(n.saturating_mul(60)),
            "h" => Duration::from_secs(n.saturating_mul(3600)),
            "d" => Duration::from_secs(n.saturating_mul(86_400)),
            _ => return Err(bad()),
        };
        rest = &rest[unit..];
        total = total.saturating_add(part);
    }
    checked(total, s)
}

fn checked(d: Duration, s: &str) -> Result<Duration, UsageError> {
    if d.is_zero() {
        return Err(usage(format!("'{s}' is no time at all")));
    }
    if d > MAX_WAIT {
        return Err(usage(format!("'{s}' is longer than 7 days")));
    }
    Ok(d)
}

fn count(name: &str, value: &str, max: usize) -> Result<usize, UsageError> {
    match value.trim().parse::<usize>() {
        Ok(n) if (1..=max).contains(&n) => Ok(n),
        _ => Err(usage(format!("{name} takes a number from 1 to {max}"))),
    }
}

/// Whether `s` holds control characters other than tab (and, with `lines`, line breaks).
fn has_controls(s: &str, lines: bool) -> bool {
    s.chars()
        .any(|c| c.is_control() && c != '\t' && !(lines && (c == '\n' || c == '\r')))
}

fn target_value(value: &str) -> Result<String, UsageError> {
    let t = value.trim();
    if t.is_empty() || t.len() > 256 || has_controls(t, false) {
        return Err(usage("-t takes a terminal id or label"));
    }
    Ok(t.to_owned())
}

/// Parses the arguments of a `tw` control command (`argv[0]` is the subcommand).
///
/// # Errors
///
/// [`UsageError`] for an unknown command or option, a missing or invalid value.
pub fn parse_command(argv: &[String]) -> Result<Command, UsageError> {
    let Some((sub, args)) = argv.split_first() else {
        return Ok(Command::Help);
    };
    let mut o = Opts::new(args);
    let mut target: Option<String> = None;
    let mut json = false;
    let unknown = |o: &str| usage(format!("tw {sub}: unknown option {o} (see tw help)"));
    match sub.as_str() {
        "help" | "--help" | "-h" => Ok(Command::Help),
        "run" => {
            let mut run = Run {
                command: String::new(),
                split: None,
                label: None,
                cwd: None,
                focus: true,
                keep_open: false,
                wait: false,
                timeout: None,
                json: false,
            };
            let mut words = Vec::new();
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Word(w) => {
                        // The command starts here: the rest is its own.
                        words.push(w.to_owned());
                        words.extend(o.remaining());
                    }
                    Opt::Value("--split", v) => {
                        run.split = Some(
                            Split::parse(&v)
                                .ok_or_else(|| usage("--split takes right, left, up or down"))?,
                        );
                    }
                    Opt::Value("--label", v) => {
                        let v = v.trim();
                        if v.is_empty()
                            || v.chars().count() > MAX_LABEL_CHARS
                            || has_controls(v, false)
                        {
                            return Err(usage(format!(
                                "--label takes a name of 1 to {MAX_LABEL_CHARS} characters"
                            )));
                        }
                        run.label = Some(v.to_owned());
                    }
                    Opt::Value("--cwd", v) => {
                        if v.is_empty() || v.len() > MAX_PATH_BYTES || has_controls(&v, false) {
                            return Err(usage("--cwd takes a folder"));
                        }
                        run.cwd = Some(v);
                    }
                    Opt::Value("--timeout", v) => run.timeout = Some(parse_duration(&v)?),
                    Opt::Flag("--no-focus") => run.focus = false,
                    Opt::Flag("--keep-open") => run.keep_open = true,
                    Opt::Flag("--wait" | "-w") => run.wait = true,
                    Opt::Flag("--json") => run.json = true,
                    Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            run.command = words.join(" ");
            if run.command.trim().is_empty() {
                return Err(usage("tw run: name a command to run, after --"));
            }
            if run.command.len() > MAX_COMMAND_BYTES {
                return Err(usage(format!(
                    "tw run: the command is longer than {MAX_COMMAND_BYTES} bytes"
                )));
            }
            if has_controls(&run.command, false) {
                return Err(usage(
                    "tw run: the command must be one line without control characters",
                ));
            }
            if run.timeout.is_some() && !run.wait {
                return Err(usage("tw run: --timeout goes with --wait"));
            }
            Ok(Command::Run(run))
        }
        "send" => {
            let mut words: Vec<String> = Vec::new();
            let mut submit = false;
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Word(w) => words.push(w.to_owned()),
                    Opt::Value("-t" | "--target", v) => target = Some(target_value(&v)?),
                    Opt::Flag("--submit" | "-s" | "--enter") => submit = true,
                    Opt::Flag("--json") => json = true,
                    Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            let text = (!words.is_empty()).then(|| words.join(" "));
            if let Some(t) = &text {
                check_text(t)?;
            }
            Ok(Command::Send {
                target,
                text,
                submit,
                json,
            })
        }
        "key" | "keys" => {
            let mut keys = Vec::new();
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Word(w) => {
                        if key_bytes(w).is_none() {
                            return Err(usage(format!(
                                "tw key: unknown key '{w}' (such as enter, tab, esc, up, \
                                 ctrl+c, alt+x, f5 or one character)"
                            )));
                        }
                        keys.push(w.to_owned());
                    }
                    Opt::Value("-t" | "--target", v) => target = Some(target_value(&v)?),
                    Opt::Flag("--json") => json = true,
                    // `tw key -` or `tw key -- -`: a dash is a key too.
                    Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            if keys.is_empty() {
                return Err(usage("tw key: name the keys to press"));
            }
            if keys.len() > MAX_KEYS {
                return Err(usage(format!("tw key: at most {MAX_KEYS} keys at a time")));
            }
            Ok(Command::Key { target, keys, json })
        }
        "capture" => {
            let (mut lines, mut blocks) = (None, None);
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Value("-t" | "--target", v) => target = Some(target_value(&v)?),
                    Opt::Value("--lines" | "-n", v) => {
                        lines = Some(count("--lines", &v, MAX_CAPTURE_LINES)?);
                    }
                    Opt::Value("--blocks", v) => {
                        blocks = Some(count("--blocks", &v, MAX_CAPTURE_BLOCKS)?);
                    }
                    Opt::Flag("--json") => json = true,
                    Opt::Word(f) | Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            if lines.is_some() && blocks.is_some() {
                return Err(usage("tw capture: --lines or --blocks, not both"));
            }
            Ok(Command::Capture {
                target,
                lines,
                blocks,
                json,
            })
        }
        "wait" => {
            let mut timeout = None;
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Value("-t" | "--target", v) => target = Some(target_value(&v)?),
                    Opt::Value("--timeout", v) => timeout = Some(parse_duration(&v)?),
                    Opt::Flag("--json") => json = true,
                    Opt::Word(f) | Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            Ok(Command::Wait {
                target,
                timeout,
                json,
            })
        }
        "events" => {
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Value("-t" | "--target", v) => target = Some(target_value(&v)?),
                    Opt::Flag("--json") => json = true,
                    Opt::Word(f) | Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            Ok(Command::Events { target, json })
        }
        "ls" | "list" => {
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Flag("--json") => json = true,
                    Opt::Word(f) | Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            Ok(Command::Ls { json })
        }
        "close" => {
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Value("-t" | "--target", v) => target = Some(target_value(&v)?),
                    Opt::Flag("--json") => json = true,
                    Opt::Word(f) | Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            let target = target.ok_or_else(|| usage("tw close: name the terminal with -t"))?;
            Ok(Command::Close { target, json })
        }
        "open" => {
            let mut links = Vec::new();
            while let Some(opt) = o.next()? {
                match opt {
                    Opt::Word(w) => {
                        if links.len() == crate::link::MAX_LINKS {
                            return Err(usage(format!(
                                "tw open: at most {} links at a time",
                                crate::link::MAX_LINKS
                            )));
                        }
                        links.push(
                            crate::link::parse_link(w)
                                .map_err(|e| usage(format!("tw open: {e}")))?,
                        );
                    }
                    Opt::Flag("--json") => json = true,
                    Opt::Flag(f) | Opt::Value(f, _) => return Err(unknown(f)),
                }
            }
            if links.is_empty() {
                return Err(usage(
                    "tw open: name a link to open (http, https or mailto)",
                ));
            }
            Ok(Command::Open { links, json })
        }
        crate::background::COMMAND => crate::background::Background::parse(args)
            .map(Command::Background)
            .map_err(|e| usage(format!("tw {sub}: {e}"))),
        other => Err(usage(format!("unknown command '{other}' (see tw help)"))),
    }
}

/// Checks text for `tw send`: at most [`MAX_TEXT_BYTES`], no control characters but tab and
/// line breaks (keys such as Escape go with `tw key`).
///
/// # Errors
///
/// When it is too long or has other control characters.
pub fn check_text(text: &str) -> Result<(), UsageError> {
    if text.len() > MAX_TEXT_BYTES {
        return Err(usage(format!(
            "tw send: the text is longer than {} KiB",
            MAX_TEXT_BYTES / 1024
        )));
    }
    if has_controls(text, true) {
        return Err(usage(
            "tw send: the text has control characters; press keys with tw key",
        ));
    }
    Ok(())
}

/// The bytes a terminal sends for text typed: line breaks (LF, CR LF) become Enter (CR).
#[must_use]
pub fn typed(text: &str) -> Vec<u8> {
    let mut out = Vec::with_capacity(text.len());
    let mut prev_cr = false;
    for &b in text.as_bytes() {
        match b {
            b'\n' if prev_cr => {}
            b'\n' => out.push(b'\r'),
            _ => out.push(b),
        }
        prev_cr = b == b'\r';
    }
    out
}

/// The bytes a terminal sends for key `name` (case does not matter): `enter`, `tab`, `esc`,
/// `space`, `backspace`, `delete`, `insert`, `home`, `end`, `pgup`, `pgdn`, `up`, `down`,
/// `left`, `right`, `f1`–`f12`, `shift+tab`, `ctrl+<key>` (also `^C`, `C-c`), `alt+<key>`
/// (also `M-x`), or one character as itself. `None` for anything else.
#[must_use]
pub fn key_bytes(name: &str) -> Option<Vec<u8>> {
    if name.is_empty() || name.len() > 32 {
        return None;
    }
    // One character (`q`, `y`, `-`, `+`) is itself.
    let mut chars = name.chars();
    if let (Some(c), None) = (chars.next(), chars.next()) {
        return (!c.is_control()).then(|| c.to_string().into_bytes());
    }
    let lower = name.to_ascii_lowercase();
    if let Some(k) = lower.strip_prefix('^') {
        return ctrl(k);
    }
    for (prefix, f) in [
        ("ctrl+", ctrl as fn(&str) -> Option<Vec<u8>>),
        ("ctrl-", ctrl),
        ("control+", ctrl),
        ("c-", ctrl),
        ("alt+", alt),
        ("alt-", alt),
        ("meta+", alt),
        ("m-", alt),
        ("option+", alt),
    ] {
        if let Some(k) = lower.strip_prefix(prefix) {
            return f(k);
        }
    }
    if lower == "shift+tab" || lower == "backtab" {
        return Some(b"\x1b[Z".to_vec());
    }
    named(&lower).map(<[u8]>::to_vec)
}

fn named(k: &str) -> Option<&'static [u8]> {
    Some(match k {
        "enter" | "return" | "ret" | "cr" => b"\r",
        "tab" => b"\t",
        "esc" | "escape" => b"\x1b",
        "space" | "spc" => b" ",
        "backspace" | "bs" | "bksp" => b"\x7f",
        "delete" | "del" => b"\x1b[3~",
        "insert" | "ins" => b"\x1b[2~",
        "home" => b"\x1b[H",
        "end" => b"\x1b[F",
        "pgup" | "pageup" => b"\x1b[5~",
        "pgdn" | "pgdown" | "pagedown" => b"\x1b[6~",
        "up" => b"\x1b[A",
        "down" => b"\x1b[B",
        "right" => b"\x1b[C",
        "left" => b"\x1b[D",
        "f1" => b"\x1bOP",
        "f2" => b"\x1bOQ",
        "f3" => b"\x1bOR",
        "f4" => b"\x1bOS",
        "f5" => b"\x1b[15~",
        "f6" => b"\x1b[17~",
        "f7" => b"\x1b[18~",
        "f8" => b"\x1b[19~",
        "f9" => b"\x1b[20~",
        "f10" => b"\x1b[21~",
        "f11" => b"\x1b[23~",
        "f12" => b"\x1b[24~",
        _ => return None,
    })
}

fn ctrl(k: &str) -> Option<Vec<u8>> {
    let b = match k {
        "space" | "@" | "2" => 0,
        "[" | "3" => 0x1b,
        "\\" | "4" => 0x1c,
        "]" | "5" => 0x1d,
        "^" | "6" => 0x1e,
        "_" | "-" | "7" => 0x1f,
        "?" | "8" => 0x7f,
        _ => {
            let mut c = k.bytes();
            match (c.next(), c.next()) {
                (Some(b @ b'a'..=b'z'), None) => b & 0x1f,
                _ => return None,
            }
        }
    };
    Some(vec![b])
}

fn alt(k: &str) -> Option<Vec<u8>> {
    let mut chars = k.chars();
    let rest = match (chars.next(), chars.next()) {
        (Some(c), None) if !c.is_control() => c.to_string().into_bytes(),
        _ => named(k)?.to_vec(),
    };
    let mut out = vec![0x1b];
    out.extend(rest);
    Some(out)
}

/// An exit status of a command for `tw` to exit with: 0 to 255 as they are; others (negative,
/// or Windows' large ones) as 1, so that a failure never looks like success.
#[must_use]
pub fn exit_code(status: i64) -> i32 {
    i32::try_from(status)
        .ok()
        .filter(|s| (0..=255).contains(s))
        .unwrap_or(1)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn argv(s: &str) -> Vec<String> {
        s.split(' ').map(str::to_owned).collect()
    }

    fn key() -> String {
        format!("{}{}", crate::test_nonce(), crate::test_nonce())
    }

    #[test]
    fn requests_need_the_key() {
        let k = key();
        let ok = format!("tw1\n{k}\nsend\n-t\nweb\\x3bdb\nline\\x0atwo\\\\\n");
        assert_eq!(
            parse_request(ok.as_bytes(), &k).unwrap(),
            ["send", "-t", "web;db", "line\ntwo\\"]
        );
        // CR LF (PowerShell) and a byte order mark.
        let crlf = format!("\u{feff}tw1\r\n{k}\r\nls\r\n");
        assert_eq!(parse_request(crlf.as_bytes(), &k).unwrap(), ["ls"]);
        let wrong = format!("tw1\n{}x\nls\n", &k[..k.len() - 1]);
        assert_eq!(parse_request(wrong.as_bytes(), &k), Err(RequestError::Key));
        assert_eq!(parse_request(b"tw1\n\nls\n", &k), Err(RequestError::Key));
        // No key, or an invalid one, trusts nothing (not even a request without one).
        assert_eq!(parse_request(b"tw1\n\nls\n", ""), Err(RequestError::Key));
        assert_eq!(
            parse_request(b"tw1\nshort\nls\n", "short"),
            Err(RequestError::Key)
        );
        assert_eq!(
            parse_request(format!("tw2\n{k}\nls\n").as_bytes(), &k),
            Err(RequestError::Version)
        );
        assert_eq!(parse_request(b"\xff\xfe", &k), Err(RequestError::NotUtf8));
        let big = format!("tw1\n{k}\n{}\n", "a".repeat(MAX_REQUEST_BYTES));
        assert_eq!(
            parse_request(big.as_bytes(), &k),
            Err(RequestError::TooLarge)
        );
        let many = format!("tw1\n{k}\n{}", "a\n".repeat(MAX_ARGS + 1));
        assert_eq!(
            parse_request(many.as_bytes(), &k),
            Err(RequestError::TooManyArgs)
        );
        assert!(valid_key(&k));
        assert!(!valid_key(&format!("{k};")));
    }

    #[test]
    fn the_link_key_only_opens_links() {
        let (k, l) = (key(), format!("L{}", &key()[1..]));
        let req = |with: &str| format!("tw1\n{with}\nopen\nhttps://a.b/\n");
        assert_eq!(
            parse_request_scoped(req(&k).as_bytes(), &k, &l).unwrap().1,
            KeyScope::Full
        );
        assert_eq!(
            parse_request_scoped(req(&l).as_bytes(), &k, &l).unwrap(),
            (vec!["open".into(), "https://a.b/".into()], KeyScope::Links)
        );
        // Without a key for links, it is not one; an empty key never matches.
        assert_eq!(
            parse_request_scoped(req(&l).as_bytes(), &k, ""),
            Err(RequestError::Key)
        );
        assert_eq!(
            parse_request_scoped(b"tw1\n\nls\n", &k, ""),
            Err(RequestError::Key)
        );
        assert_eq!(
            parse_request(req(&l).as_bytes(), &k),
            Err(RequestError::Key)
        );
    }

    #[test]
    fn open_takes_links() {
        let Command::Open { links, json } = parse_command(&argv(
            "open https://github.com/login/device mailto:a@b.c --json",
        ))
        .unwrap() else {
            panic!()
        };
        assert!(json);
        assert_eq!(links[0].url, "https://github.com/login/device");
        assert_eq!(links[1].scheme, "mailto");
        assert_eq!(
            parse_command(&argv("open file:///etc/passwd"))
                .unwrap_err()
                .0,
            "tw open: only http, https and mailto links open in the browser, not file: links"
        );
        assert!(parse_command(&argv("open")).is_err());
        assert!(parse_command(&argv("open --frob https://a.b")).is_err());
        let many: Vec<String> = std::iter::once("open".to_owned())
            .chain((0..=crate::link::MAX_LINKS).map(|i| format!("https://a.b/{i}")))
            .collect();
        assert!(parse_command(&many).is_err());
        // `--` ends the options: a link may start with a dash only after it (none does).
        assert!(parse_command(&argv("open -- https://a.b")).is_ok());
    }

    #[test]
    fn request_folders() {
        let ok = "/tmp/termwire-ctl-AbC123xyZ0";
        assert_eq!(parse_dir(ok).as_deref(), Some(ok));
        assert_eq!(parse_dir(&format!("{ok}/")).as_deref(), Some(ok));
        let win = r"C:\Users\me\AppData\Local\Temp\termwire-ctl-a1b2c3d4e5";
        assert_eq!(parse_dir(win).as_deref(), Some(win));
        for bad in [
            "",
            "tmp/termwire-ctl-abcdef",
            "/tmp/termwire-ctl-abc",
            "/tmp/termwire-ctl-abc;def",
            "/tmp/other-abcdefghij",
            "/tmp/../etc/termwire-ctl-abcdefgh",
            "/tmp/termwire-ctl-abcdefgh/../x",
            "//server/share/termwire-ctl-abcdefgh",
            r"\\server\share\termwire-ctl-abcdefgh",
            "/tmp/termwire-ctl-abcd\u{7}efgh",
        ] {
            assert_eq!(parse_dir(bad), None, "{bad:?}");
        }
        assert_eq!(parse_dir(&format!("/{}", "a/".repeat(600))), None);
    }

    #[test]
    fn reports_are_unescaped() {
        assert_eq!(
            unescape_report(br"C:\\Users\\J\u00f6rg\x3bx"),
            r"C:\Users\Jörg;x"
        );
        assert_eq!(unescape_report(b"/tmp/a\\xZZ\\u12"), r"/tmp/a\xZZ\u12");
        assert_eq!(unescape_report("/tmp/ä\\xc3\\xa4".as_bytes()), "/tmp/ää");
        assert_eq!(unescape_report(b"\\"), "\\");
    }

    #[test]
    fn run_takes_the_rest_as_its_command() {
        let c = parse_command(&argv(
            "run --split right --label build --no-focus --wait --timeout 10m -- make -j 4",
        ))
        .unwrap();
        assert_eq!(
            c,
            Command::Run(Run {
                command: "make -j 4".into(),
                split: Some(Split::Right),
                label: Some("build".into()),
                cwd: None,
                focus: false,
                keep_open: false,
                wait: true,
                timeout: Some(Duration::from_mins(10)),
                json: false,
            })
        );
        assert!(c.waits());
        // Without `--`, the first word starts the command; its options are its own.
        let Command::Run(r) = parse_command(&argv("run --keep-open npm test --watch")).unwrap()
        else {
            panic!()
        };
        assert_eq!(r.command, "npm test --watch");
        assert!(r.keep_open && r.split.is_none() && r.focus);
        let Command::Run(r) =
            parse_command(&argv("run --split=down --cwd=/srv/app --json -- ls")).unwrap()
        else {
            panic!()
        };
        assert_eq!(
            (r.split, r.cwd.as_deref(), r.json),
            (Some(Split::Down), Some("/srv/app"), true)
        );
        for bad in [
            "run",
            "run --",
            "run --split middle -- ls",
            "run --timeout 5m -- ls",
            "run --label",
            "run --frob -- ls",
            "run --wait=yes -- ls",
        ] {
            assert!(parse_command(&argv(bad)).is_err(), "{bad}");
        }
        let line = vec!["run".to_owned(), "--".to_owned(), "a\nb".to_owned()];
        assert!(parse_command(&line).is_err());
        let long = vec!["run".to_owned(), "x".repeat(MAX_COMMAND_BYTES + 1)];
        assert!(parse_command(&long).is_err());
    }

    #[test]
    fn other_commands() {
        assert_eq!(
            parse_command(&argv("send -t web --submit echo hi")).unwrap(),
            Command::Send {
                target: Some("web".into()),
                text: Some("echo hi".into()),
                submit: true,
                json: false
            }
        );
        // No text: standard input.
        assert_eq!(
            parse_command(&argv("send")).unwrap(),
            Command::Send {
                target: None,
                text: None,
                submit: false,
                json: false
            }
        );
        assert_eq!(
            parse_command(&["send".into(), "--".into(), "-n".into()]).unwrap(),
            Command::Send {
                target: None,
                text: Some("-n".into()),
                submit: false,
                json: false
            }
        );
        assert!(parse_command(&["send".into(), "a\u{1b}b".into()]).is_err());
        assert_eq!(
            parse_command(&argv("key -t 0193 ctrl+c up enter q")).unwrap(),
            Command::Key {
                target: Some("0193".into()),
                keys: vec!["ctrl+c".into(), "up".into(), "enter".into(), "q".into()],
                json: false
            }
        );
        assert!(parse_command(&argv("key nope")).is_err());
        assert!(parse_command(&["key".into()]).is_err());
        assert_eq!(
            parse_command(&argv("capture -n 20 --json")).unwrap(),
            Command::Capture {
                target: None,
                lines: Some(20),
                blocks: None,
                json: true
            }
        );
        assert!(parse_command(&argv("capture --lines 0")).is_err());
        assert!(parse_command(&argv("capture --lines 5 --blocks 2")).is_err());
        assert_eq!(
            parse_command(&argv("wait -t build --timeout 1h30m")).unwrap(),
            Command::Wait {
                target: Some("build".into()),
                timeout: Some(Duration::from_mins(90)),
                json: false
            }
        );
        assert!(parse_command(&argv("wait --timeout 8d")).is_err());
        assert_eq!(
            parse_command(&argv("ls --json")).unwrap(),
            Command::Ls { json: true }
        );
        assert!(parse_command(&argv("close")).is_err());
        assert_eq!(
            parse_command(&argv("close -t=x")).unwrap_err().0,
            "tw close: unknown option -t=x (see tw help)"
        );
        assert!(parse_command(&argv("frob")).is_err());
        assert_eq!(parse_command(&[]).unwrap(), Command::Help);
        assert!(parse_command(&argv("events -t a b")).is_err());
    }

    #[test]
    fn durations() {
        for (s, secs) in [
            ("90", 90),
            ("30s", 30),
            ("10m", 600),
            ("1h", 3600),
            ("1h30m", 5400),
        ] {
            assert_eq!(parse_duration(s).unwrap(), Duration::from_secs(secs), "{s}");
        }
        assert_eq!(parse_duration("500ms").unwrap(), Duration::from_millis(500));
        for bad in ["", "0", "10x", "m", "1.5h", "99999999999999999999", "8d"] {
            assert!(parse_duration(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn keys() {
        assert_eq!(key_bytes("Enter").unwrap(), b"\r");
        assert_eq!(key_bytes("ctrl+c").unwrap(), [3]);
        assert_eq!(key_bytes("^C").unwrap(), [3]);
        assert_eq!(key_bytes("C-d").unwrap(), [4]);
        assert_eq!(key_bytes("ctrl+[").unwrap(), [0x1b]);
        assert_eq!(key_bytes("alt+x").unwrap(), b"\x1bx");
        assert_eq!(key_bytes("alt+enter").unwrap(), b"\x1b\r");
        assert_eq!(key_bytes("up").unwrap(), b"\x1b[A");
        assert_eq!(key_bytes("f5").unwrap(), b"\x1b[15~");
        assert_eq!(key_bytes("shift+tab").unwrap(), b"\x1b[Z");
        assert_eq!(key_bytes("q").unwrap(), b"q");
        assert_eq!(key_bytes("é").unwrap(), "é".as_bytes());
        for bad in [
            "",
            "ctrl+",
            "ctrl+cc",
            "hyper+a",
            "f13",
            "\u{7}",
            "alt+\u{1b}",
        ] {
            assert_eq!(key_bytes(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn text_is_typed_with_enter_for_line_breaks() {
        assert_eq!(typed("a\nb\r\nc\r"), b"a\rb\rc\r");
        assert!(check_text("one\ntwo\tthree").is_ok());
        assert!(check_text("bell\u{7}").is_err());
        assert!(check_text(&"x".repeat(MAX_TEXT_BYTES + 1)).is_err());
    }

    #[test]
    fn exit_codes() {
        assert_eq!(exit_code(0), 0);
        assert_eq!(exit_code(130), 130);
        assert_eq!(exit_code(256), 1);
        assert_eq!(exit_code(-1), 1);
        assert_eq!(exit_code(-1_073_741_510), 1);
    }
}
