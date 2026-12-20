// SPDX-License-Identifier: GPL-3.0-or-later
//! Sans-IO shell integration parser.
//!
//! Feed terminal *output* to [`ShellIntegrationParser::feed`] in whatever chunks it arrives;
//! sequences split across chunks are reassembled. Recognized sequences:
//!
//! | Sequence | Meaning |
//! |---|---|
//! | `OSC 7 ; file://host/path` | working directory (percent-decoded) |
//! | `OSC 133 ; A` / `B` / `C` / `D [; exit]` | prompt start, command start, executed, finished |
//! | `OSC 133 ; C ; cmdline_url=… ; nonce=…` | executed, with percent-encoded command line |
//! | `OSC 633 ; A`–`D`, `E ; cmdline ; nonce`, `P ; Cwd=…` | VS Code variant |
//! | `OSC 633 ; P ; TermwireCtl=nonce;dir` | a `tw` control request (see [`crate::control`]) |
//! | `OSC 1337 ; CurrentDir=…` | iTerm2 working directory |
//! | `OSC 9 ; 4 ; state ; percent` | ConEmu / Windows Terminal progress |
//! | `OSC 7501 ; key=value:…` / `OSC 7501 ; ?` | program status (see [`crate::status`]) |
//!
//! Any program can print these sequences, so a reported command line is only trusted when it
//! carries the session's nonce (see [`ShellIntegrationParser::with_nonce`]), which only the
//! integration scripts know; without a nonce command lines are ignored. Command lines with
//! control characters (other than tab and newline) are ignored too.
//!
//! In addition, the last visible output line is checked after every chunk for a password
//! prompt (see [`is_password_prompt`]). [`ShellEvent::PasswordPrompt`] is emitted once per
//! prompt, and [`ShellEvent::PasswordPromptEnded`] when the line is finished (newline) or a new
//! prompt / command starts. Use these to toggle sensitive mode in session recording.

use crate::status::{StatusCommand, parse_status};
use crate::vt::{LineBuf, VtEvent, VtScanner};
use serde::{Deserialize, Serialize};

/// Maximum length of a command line taken from `OSC 633 ; E`.
const MAX_COMMAND_LEN: usize = 4 * 1024;

/// An event recognized in the output stream.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "type", content = "data")]
#[non_exhaustive]
pub enum ShellEvent {
    /// The shell reported its working directory (absolute path on the remote host).
    Cwd(String),
    /// The prompt is about to be drawn (`133;A`).
    PromptStart,
    /// The prompt is done; user input starts here (`133;B`).
    CommandStart,
    /// The command line was accepted and is executing (`133;C`).
    CommandExecuted {
        /// The command line, if the shell reported it (`633;E` or `cmdline_url`).
        command: Option<String>,
    },
    /// The command finished (`133;D`).
    CommandFinished {
        /// Exit status, if reported.
        exit: Option<i32>,
    },
    /// Progress indicator (`OSC 9;4`).
    Progress {
        state: ProgressState,
        /// 0–100, where the state carries a value.
        percent: Option<u8>,
    },
    /// A program reported its status or asked whether the terminal supports that
    /// (`OSC 7501`, see [`crate::status`]).
    ProgramStatus(StatusCommand),
    /// The last output line looks like a password prompt.
    PasswordPrompt,
    /// A previously reported password prompt is no longer active.
    PasswordPromptEnded,
    /// `tw` asked Termwire to control a terminal (`OSC 633 ; P ; TermwireCtl=<nonce>;<dir>`,
    /// with the session's nonce): the request is in folder `dir` (see [`crate::control`]).
    ControlRequest { dir: String },
}

/// State of an `OSC 9;4` progress report.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProgressState {
    /// Hide the progress indicator (`0`).
    Clear,
    /// Normal progress (`1`).
    Normal,
    /// Error state (`2`).
    Error,
    /// Busy without a known percentage (`3`).
    Indeterminate,
    /// Paused / warning (`4`).
    Paused,
}

/// Incremental shell integration parser. See the [module docs](self).
#[derive(Debug, Clone)]
pub struct ShellIntegrationParser {
    scanner: VtScanner,
    line: LineBuf,
    pending_command: Option<String>,
    password_active: bool,
    nonce: Option<String>,
}

impl Default for ShellIntegrationParser {
    fn default() -> Self {
        Self::new()
    }
}

impl ShellIntegrationParser {
    /// Creates a parser that trusts no reported command line (`CommandExecuted` always has
    /// `command: None`).
    #[must_use]
    pub fn new() -> Self {
        Self {
            scanner: VtScanner::new(),
            line: LineBuf::new(512),
            pending_command: None,
            password_active: false,
            nonce: None,
        }
    }

    /// Creates a parser that takes command lines only from `OSC 633 ; E ; cmd ; <nonce>` (or
    /// `OSC 133 ; C ; cmdline_url=… ; nonce=<nonce>`). An empty nonce trusts nothing.
    #[must_use]
    pub fn with_nonce(nonce: &str) -> Self {
        Self {
            nonce: (!nonce.is_empty()).then(|| nonce.to_owned()),
            ..Self::new()
        }
    }

    /// Feeds an output chunk and returns the events it completed.
    pub fn feed(&mut self, data: &[u8]) -> Vec<ShellEvent> {
        let mut out = Vec::new();
        self.feed_with(data, |e| out.push(e));
        out
    }

    /// Feeds an output chunk, passing each completed event to `emit`.
    pub fn feed_with(&mut self, data: &[u8], mut emit: impl FnMut(ShellEvent)) {
        let Self {
            scanner,
            line,
            pending_command,
            password_active,
            nonce,
        } = self;
        scanner.feed(data, |ev| match ev {
            VtEvent::Print(t) => line.print(t, &mut |_| {}),
            VtEvent::Control(c) => {
                let mut completed = false;
                line.control(c, &mut |_| completed = true);
                if completed && *password_active {
                    *password_active = false;
                    emit(ShellEvent::PasswordPromptEnded);
                }
            }
            VtEvent::Osc(payload) => {
                if let Some(e) = parse_osc(payload, pending_command, nonce.as_deref()) {
                    if *password_active
                        && matches!(
                            e,
                            ShellEvent::PromptStart | ShellEvent::CommandExecuted { .. }
                        )
                    {
                        *password_active = false;
                        emit(ShellEvent::PasswordPromptEnded);
                    }
                    if matches!(e, ShellEvent::PromptStart) {
                        line.clear();
                        // A command line reported after its `C` mark must not leak into the
                        // next command.
                        *pending_command = None;
                    }
                    emit(e);
                }
            }
        });
        if !self.password_active && is_password_prompt_bytes(self.line.current_bytes()) {
            self.password_active = true;
            emit(ShellEvent::PasswordPrompt);
        }
    }

    /// Whether a password prompt is currently believed to be active.
    #[must_use]
    pub fn password_prompt_active(&self) -> bool {
        self.password_active
    }

    /// The current (last, incomplete) output line without escape sequences.
    #[must_use]
    pub fn current_line(&self) -> String {
        self.line.current()
    }
}

/// The shell integration event in the payload of one OSC sequence (after `ESC ]`, without
/// its terminator), for a reader that scans the output itself. `pending_command` carries a
/// command line reported (`633 ; E`) before its `C` mark; `nonce` is as in
/// [`ShellIntegrationParser::with_nonce`].
pub fn parse_osc(
    payload: &[u8],
    pending_command: &mut Option<String>,
    nonce: Option<&str>,
) -> Option<ShellEvent> {
    let (code, rest) = split_once(payload, b';').unwrap_or((payload, &[]));
    let event = match code {
        b"7" => parse_file_url(rest).map(ShellEvent::Cwd),
        b"133" | b"633" => parse_semantic(rest, code == b"633", pending_command, nonce),
        b"1337" => rest
            .strip_prefix(b"CurrentDir=")
            .filter(|p| !p.is_empty())
            .map(|p| ShellEvent::Cwd(String::from_utf8_lossy(p).into_owned())),
        // ConEmu / Windows Terminal: `OSC 9 ; 9 ; "C:\dir"` (cmd prompts emit it).
        b"9" if rest.starts_with(b"9;") => {
            let p = String::from_utf8_lossy(&rest[2..]);
            let p = p.trim().trim_matches('"');
            (!p.is_empty()).then(|| ShellEvent::Cwd(p.to_owned()))
        }
        b"7501" => parse_status(rest).map(ShellEvent::ProgramStatus),
        b"9" => parse_progress(
            rest.strip_prefix(b"4;")
                .or_else(|| if rest == b"4" { Some(&[][..]) } else { None })?,
        ),
        _ => None,
    };
    // Looking at a UNC or device path (`//server/share`, `\\?\…`) on Windows connects to the
    // server and sends the user's NTLM credentials: such a reported cwd is ignored.
    event.filter(|e| !matches!(e, ShellEvent::Cwd(p) if is_unc_path(p)))
}

/// Whether `p` starts with two path separators (`\\server`, `//server`, `\/`, `\\?\`, …).
#[must_use]
pub fn is_unc_path(p: &str) -> bool {
    let b = p.as_bytes();
    b.len() >= 2 && matches!(b[0], b'\\' | b'/') && matches!(b[1], b'\\' | b'/')
}

fn parse_semantic(
    rest: &[u8],
    vscode: bool,
    pending_command: &mut Option<String>,
    nonce: Option<&str>,
) -> Option<ShellEvent> {
    let trusted = |n: Option<&[u8]>| nonce.is_some_and(|nonce| n == Some(nonce.as_bytes()));
    let (kind, params) = split_once(rest, b';').unwrap_or((rest, &[]));
    match kind {
        b"A" => Some(ShellEvent::PromptStart),
        b"B" => Some(ShellEvent::CommandStart),
        b"C" => {
            let mut command = pending_command.take();
            let (mut url, mut n) = (None, None);
            for kv in params.split(|&b| b == b';') {
                if let Some(v) = kv.strip_prefix(b"cmdline_url=") {
                    url = Some(v);
                } else if let Some(v) = kv.strip_prefix(b"nonce=") {
                    n = Some(v);
                }
            }
            if let Some(url) = url.filter(|_| trusted(n)) {
                command = clean_command(percent_decode(url));
            }
            Some(ShellEvent::CommandExecuted { command })
        }
        b"D" => {
            let first = params.split(|&b| b == b';').next().unwrap_or_default();
            let exit = std::str::from_utf8(first)
                .ok()
                .and_then(|s| s.trim().parse::<i32>().ok());
            Some(ShellEvent::CommandFinished { exit })
        }
        b"E" if vscode => {
            let mut it = params.split(|&b| b == b';');
            let line = it.next().unwrap_or_default();
            if trusted(it.next()) {
                *pending_command = clean_command(unescape_633(line));
            }
            None
        }
        b"P" if vscode => {
            if let Some(report) = params
                .strip_prefix(crate::control::REPORT.as_bytes())
                .and_then(|r| r.strip_prefix(b"="))
            {
                let (n, dir) = split_once(report, b';')?;
                if !trusted(Some(n)) {
                    return None;
                }
                return crate::control::parse_dir(&crate::control::unescape_report(dir))
                    .map(|dir| ShellEvent::ControlRequest { dir });
            }
            let v = unescape_633(params);
            v.strip_prefix("Cwd=")
                .filter(|p| !p.is_empty())
                .map(|p| ShellEvent::Cwd(p.to_owned()))
        }
        _ => None,
    }
}

fn parse_progress(params: &[u8]) -> Option<ShellEvent> {
    let mut it = params.split(|&b| b == b';');
    let st = it.next().and_then(parse_u32).unwrap_or(0);
    let pr = it.next().and_then(parse_u32).map(|p| p.min(100) as u8);
    let (state, percent) = match st {
        0 => (ProgressState::Clear, None),
        1 => (ProgressState::Normal, Some(pr.unwrap_or(0))),
        2 => (ProgressState::Error, pr),
        3 => (ProgressState::Indeterminate, None),
        4 => (ProgressState::Paused, pr),
        _ => return None,
    };
    Some(ShellEvent::Progress { state, percent })
}

fn parse_u32(b: &[u8]) -> Option<u32> {
    std::str::from_utf8(b).ok()?.trim().parse().ok()
}

fn split_once(b: &[u8], sep: u8) -> Option<(&[u8], &[u8])> {
    let i = b.iter().position(|&x| x == sep)?;
    Some((&b[..i], &b[i + 1..]))
}

/// `s` cut to [`MAX_COMMAND_LEN`], or `None` if it holds control characters other than tab
/// and newline (a carriage return or escape sequence in a command line that is later typed
/// into the shell would run or do something else than it shows).
fn clean_command(mut s: String) -> Option<String> {
    if s.chars().any(|c| c.is_control() && c != '\t' && c != '\n') {
        return None;
    }
    if s.len() > MAX_COMMAND_LEN {
        let mut cut = MAX_COMMAND_LEN;
        while !s.is_char_boundary(cut) {
            cut -= 1;
        }
        s.truncate(cut);
    }
    Some(s)
}

/// Parses `file://host/path` (or `kitty-shell-cwd://host/path`, or a bare absolute path) and
/// returns the percent-decoded path.
fn parse_file_url(url: &[u8]) -> Option<String> {
    let after_scheme = url
        .strip_prefix(b"file://")
        .or_else(|| url.strip_prefix(b"kitty-shell-cwd://"));
    let path = match after_scheme {
        Some(rest) => {
            let slash = rest.iter().position(|&b| b == b'/')?;
            &rest[slash..]
        }
        None if url.first() == Some(&b'/') => url,
        None => return None,
    };
    let path = percent_decode(path);
    // `file://host/C:/Users/me` is the Windows path `C:/Users/me`.
    let b = path.as_bytes();
    if b.len() >= 3 && b[0] == b'/' && b[1].is_ascii_alphabetic() && b[2] == b':' {
        return Some(path[1..].to_owned());
    }
    Some(path)
}

/// Decodes `%HH` escapes (invalid escapes are kept literally), then UTF-8 (lossy).
#[must_use]
pub fn percent_decode(s: &[u8]) -> String {
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i] == b'%'
            && i + 2 < s.len()
            && let (Some(h), Some(l)) = (hex_val(s[i + 1]), hex_val(s[i + 2]))
        {
            out.push(h << 4 | l);
            i += 3;
            continue;
        }
        out.push(s[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

/// Decodes the `OSC 633` escaping the scripts use: VS Code's `\\` and `\xHH` (bytes, decoded
/// as UTF-8 together), and PowerShell's `\uHHHH` for characters past ASCII, where a character
/// outside the Basic Multilingual Plane is a UTF-16 surrogate pair (`\ud83d\ude00`). A lone
/// surrogate becomes U+FFFD; anything else (`\xZZ`, `\u12`, a trailing `\`) is kept as it is.
#[must_use]
pub fn unescape_633(s: &[u8]) -> String {
    let hex = |at: usize, n: usize| -> Option<u32> {
        let d = s.get(at..at + n)?;
        d.iter()
            .try_fold(0u32, |acc, &b| Some(acc << 4 | u32::from(hex_val(b)?)))
    };
    // `\uHHHH` at `at` (pointing at the backslash).
    let unit = |at: usize| -> Option<u32> {
        (s.get(at) == Some(&b'\\') && s.get(at + 1) == Some(&b'u'))
            .then(|| hex(at + 2, 4))
            .flatten()
    };
    let mut out = Vec::with_capacity(s.len());
    let mut i = 0;
    while i < s.len() {
        if s[i] == b'\\' {
            if s.get(i + 1) == Some(&b'\\') {
                out.push(b'\\');
                i += 2;
                continue;
            }
            if s.get(i + 1) == Some(&b'x')
                && let Some(h) = hex(i + 2, 2)
            {
                out.push(u8::try_from(h).unwrap_or(b'?'));
                i += 4;
                continue;
            }
            if let Some(u) = unit(i) {
                let mut c = char::from_u32(u);
                i += 6;
                if (0xD800..0xDC00).contains(&u)
                    && let Some(lo) = unit(i).filter(|lo| (0xDC00..0xE000).contains(lo))
                {
                    c = char::from_u32(0x10000 + ((u - 0xD800) << 10) + (lo - 0xDC00));
                    i += 6;
                }
                let mut buf = [0; 4];
                out.extend_from_slice(
                    c.unwrap_or(char::REPLACEMENT_CHARACTER)
                        .encode_utf8(&mut buf)
                        .as_bytes(),
                );
                continue;
            }
        }
        out.push(s[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

/// Words that mark a secret prompt, lowercase, in several languages.
const SECRET_WORDS: &[&str] = &[
    "password",
    "passphrase",
    "passcode",
    "passwort",
    "kennwort",
    "mot de passe",
    "phrase secrète",
    "phrase de passe",
    "contraseña",
    "contrasena",
    "clave",
    "frase de contraseña",
    "senha",
    "wachtwoord",
    "lösenord",
    "adgangskode",
    "salasana",
    "hasło",
    "heslo",
    "пароль",
    "密码",
    "密碼",
    "パスワード",
    "암호",
    "비밀번호",
    "verification code",
    "enter pin",
    "pin for",
    "pin code",
];

/// Heuristically decides whether `line` (the last output line, escapes stripped) is a
/// prompt for a secret, e.g. `[sudo] password for alice: `, `Password:`,
/// `Enter passphrase for key '/home/a/.ssh/id_ed25519': `, `Passwort:`, `Mot de passe :` or
/// `Contraseña:`.
///
/// The line must end with a colon (optionally followed by whitespace) and contain one of the
/// known secret words near its end.
#[must_use]
pub fn is_password_prompt(line: &str) -> bool {
    let trimmed = line.trim_end();
    let Some(body) = trimmed
        .strip_suffix(':')
        .or_else(|| trimmed.strip_suffix('：'))
    else {
        return false;
    };
    if body.chars().count() > 200 || body.trim().is_empty() {
        return false;
    }
    let lower = body.to_lowercase();
    // Only look at the tail so long log lines mentioning a password do not match.
    let tail_start = lower.char_indices().rev().nth(79).map_or(0, |(i, _)| i);
    let tail = &lower[tail_start..];
    SECRET_WORDS.iter().any(|w| tail.contains(w))
}

fn is_password_prompt_bytes(line: &[u8]) -> bool {
    if line.is_empty() || line.len() > 1024 {
        return false;
    }
    let end = line.iter().rposition(|b| !b.is_ascii_whitespace());
    match end {
        // Cheap pre-check: must end with ':' or the last byte of '：' (U+FF1A = EF BC 9A).
        Some(i) if line[i] == b':' || line[i] == 0x9a => {
            is_password_prompt(&String::from_utf8_lossy(line))
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use proptest::prelude::*;

    /// Feeds `chunks` to a parser with a random nonce; `;nonce` and `=nonce` in them stand
    /// for that nonce.
    fn feed_all(chunks: &[&[u8]]) -> Vec<ShellEvent> {
        let n = crate::test_nonce();
        let mut p = ShellIntegrationParser::with_nonce(n);
        chunks
            .iter()
            .flat_map(|c| {
                let c = replace_bytes(c, b";nonce\x07", format!(";{n}\x07").as_bytes());
                let c = replace_bytes(&c, b"=nonce\x07", format!("={n}\x07").as_bytes());
                p.feed(&c)
            })
            .collect()
    }

    fn replace_bytes(hay: &[u8], from: &[u8], to: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(hay.len());
        let mut i = 0;
        while i < hay.len() {
            if hay[i..].starts_with(from) {
                out.extend_from_slice(to);
                i += from.len();
            } else {
                out.push(hay[i]);
                i += 1;
            }
        }
        out
    }

    fn cwd(p: &str) -> ShellEvent {
        ShellEvent::Cwd(p.into())
    }

    /// `__VpEsc` in powershell.ps1: `\` doubled, `;` and controls as `\xHH`, every UTF-16 unit
    /// past ASCII as `\uHHHH`.
    fn ps_escape(s: &str) -> String {
        use std::fmt::Write as _;
        let mut out = String::new();
        for c in s.chars() {
            let mut units = [0; 2];
            for &u in c.encode_utf16(&mut units).iter() {
                match u {
                    0x5c => out.push_str("\\\\"),
                    0x3b | 0..=0x1f | 0x7f => write!(out, "\\x{u:02x}").unwrap(),
                    0x80.. => write!(out, "\\u{u:04x}").unwrap(),
                    _ => out.push(char::from_u32(u.into()).unwrap()),
                }
            }
        }
        out
    }

    /// `__sshc_esc` in bash.sh (and VS Code's escaping): `\` doubled, `;` and controls as
    /// `\xHH`, other bytes as they are.
    fn bash_escape(s: &str) -> String {
        use std::fmt::Write as _;
        let mut out = String::new();
        for c in s.chars() {
            match c {
                '\\' => out.push_str("\\\\"),
                ';' | '\0'..='\x1f' | '\x7f' => write!(out, "\\x{:02x}", u32::from(c)).unwrap(),
                _ => out.push(c),
            }
        }
        out
    }

    #[test]
    fn unescape_633_decodes_every_script_escaping() {
        assert_eq!(
            unescape_633(br"C:\\Users\\J\u00f6rg\x3bx"),
            r"C:\Users\Jörg;x"
        );
        assert_eq!(unescape_633(br"echo \ud83d\ude00 \u00E9"), "echo 😀 é");
        assert_eq!(unescape_633("ä\\xc3\\xa4".as_bytes()), "ää");
        // Lone surrogates, either half, become U+FFFD; the next character is kept.
        assert_eq!(unescape_633(br"a\ud83db"), "a\u{fffd}b");
        assert_eq!(unescape_633(br"a\ude00\u0041"), "a\u{fffd}A");
        assert_eq!(unescape_633(br"\ud83d\ud83d\ude00"), "\u{fffd}😀");
        // What is no escape is kept.
        assert_eq!(
            unescape_633(br"/tmp/a\xZZ\u12\uZZZZ\q"),
            r"/tmp/a\xZZ\u12\uZZZZ\q"
        );
        assert_eq!(unescape_633(b"\\"), "\\");
        assert_eq!(unescape_633(br"\\u00e9"), r"\u00e9");
    }

    #[test]
    fn powershell_command_lines_and_folders_past_ascii() {
        let line = format!(
            "\x1b]633;E;{};nonce\x07\x1b]633;C\x07",
            ps_escape("echo 'Jörg 😀;x'")
        );
        let folder = format!("\x1b]633;P;Cwd={}\x07", ps_escape(r"C:\Users\Jörg\日本"));
        let ev = feed_all(&[line.as_bytes(), folder.as_bytes()]);
        assert_eq!(
            ev,
            [
                ShellEvent::CommandExecuted {
                    command: Some("echo 'Jörg 😀;x'".into())
                },
                cwd(r"C:\Users\Jörg\日本"),
            ]
        );
    }

    proptest! {
        #[test]
        fn unescape_633_round_trips(s in any::<String>()) {
            prop_assert_eq!(unescape_633(ps_escape(&s).as_bytes()), s.clone());
            prop_assert_eq!(unescape_633(bash_escape(&s).as_bytes()), s);
        }
    }

    #[test]
    fn osc7_is_percent_decoded() {
        let ev = feed_all(&[b"\x1b]7;file://box/home/a/My%20Dir/%C3%A9\x07"]);
        assert_eq!(ev, [cwd("/home/a/My Dir/é")]);
        let ev = feed_all(&[b"\x1b]7;file:///tmp\x1b\\"]);
        assert_eq!(ev, [cwd("/tmp")]);
        let ev = feed_all(&[b"\x1b]7;file://nohostpath\x07"]);
        assert!(ev.is_empty());
        assert_eq!(percent_decode(b"100%"), "100%");
        assert_eq!(percent_decode(b"%4"), "%4");
        assert_eq!(percent_decode(b"%zz%41"), "%zzA");
    }

    #[test]
    fn osc133_lifecycle() {
        let ev = feed_all(&[
            b"\x1b]133;A\x07$ \x1b]133;B\x07",
            b"\x1b]133;C\x07output\r\n\x1b]133;D;127\x07",
            b"\x1b]133;D\x07\x1b]133;D;abc\x07",
        ]);
        assert_eq!(
            ev,
            [
                ShellEvent::PromptStart,
                ShellEvent::CommandStart,
                ShellEvent::CommandExecuted { command: None },
                ShellEvent::CommandFinished { exit: Some(127) },
                ShellEvent::CommandFinished { exit: None },
                ShellEvent::CommandFinished { exit: None },
            ]
        );
    }

    #[test]
    fn osc633_command_line_and_cwd() {
        let ev = feed_all(&[
            b"\x1b]633;E;echo a\\x3bb \\\\ c;nonce\x07\x1b]633;C\x07",
            b"\x1b]633;P;Cwd=/srv/x\x07\x1b]633;C\x07",
        ]);
        assert_eq!(
            ev,
            [
                ShellEvent::CommandExecuted {
                    command: Some("echo a;b \\ c".into())
                },
                cwd("/srv/x"),
                ShellEvent::CommandExecuted { command: None },
            ]
        );
        let ev = feed_all(&[b"\x1b]133;C;cmdline_url=ls%20-la;nonce=nonce\x07"]);
        assert_eq!(
            ev,
            [ShellEvent::CommandExecuted {
                command: Some("ls -la".into())
            }]
        );
    }

    #[test]
    fn command_lines_need_the_nonce() {
        let executed = |command: Option<&str>| ShellEvent::CommandExecuted {
            command: command.map(Into::into),
        };
        // Printed by any program (`cat`), without or with a wrong nonce.
        let forged: &[&[u8]] = &[
            b"\x1b]633;E;rm -rf ~\x07\x1b]633;C\x07",
            b"\x1b]633;E;rm -rf ~;guess\x07\x1b]633;C\x07",
            b"\x1b]133;C;cmdline_url=rm%20-rf%20~\x07",
            b"\x1b]133;C;cmdline_url=rm%20-rf%20~;nonce=guess\x07",
        ];
        for data in forged {
            assert_eq!(feed_all(&[data]), [executed(None)]);
        }
        // A parser without a nonce trusts nothing, not even an empty one.
        let mut p = ShellIntegrationParser::new();
        assert_eq!(
            p.feed(b"\x1b]633;E;ls;\x07\x1b]633;C\x07"),
            [executed(None)]
        );
        let empty = String::new();
        let mut p = ShellIntegrationParser::with_nonce(&empty);
        assert_eq!(
            p.feed(b"\x1b]633;E;ls;\x07\x1b]633;C\x07"),
            [executed(None)]
        );
        // Control characters (a carriage return runs what follows) are refused.
        for data in [
            &b"\x1b]633;E;ls\\x0d rm -rf ~;nonce\x07\x1b]633;C\x07"[..],
            b"\x1b]633;E;ls\\x1b[2K;nonce\x07\x1b]633;C\x07",
            b"\x1b]133;C;cmdline_url=ls%0Dx;nonce=nonce\x07",
            b"\x1b]133;C;cmdline_url=ls%C2%9B;nonce=nonce\x07",
        ] {
            assert_eq!(feed_all(&[data]), [executed(None)]);
        }
        // Tabs and newlines (multi-line commands) are fine.
        assert_eq!(
            feed_all(&[b"\x1b]633;E;for i in 1\\x0ado\\x09:;nonce\x07\x1b]633;C\x07"]),
            [executed(Some("for i in 1\ndo\t:"))]
        );
        // fish 4 marks `C` itself (with an untrusted cmdline_url) after our `E`.
        assert_eq!(
            feed_all(&[b"\x1b]633;E;ls;nonce\x07\x1b]133;C;cmdline_url=evil\x07"]),
            [executed(Some("ls"))]
        );
    }

    #[test]
    fn windows_file_urls() {
        let ev = feed_all(&[b"\x1b]7;file://pc/C%3A/Users/me\x07"]);
        assert_eq!(ev, [cwd("C:/Users/me")]);
    }

    #[test]
    fn unc_working_directories_are_ignored() {
        for data in [
            &b"\x1b]7;file:////evil/share\x07"[..],
            b"\x1b]7;file://h/%2F%2Fevil/share\x07",
            b"\x1b]7;file://h/%5C%5Cevil\\share\x07",
            b"\x1b]633;P;Cwd=\\\\\\\\evil\\\\share\x07",
            b"\x1b]633;P;Cwd=//?/C:/\x07",
            b"\x1b]1337;CurrentDir=//evil/share\x07",
            b"\x1b]9;9;\"\\\\evil\\share\"\x07",
        ] {
            assert!(feed_all(&[data]).is_empty(), "{data:?}");
        }
        assert_eq!(feed_all(&[b"\x1b]7;file://h/srv\x07"]), [cwd("/srv")]);
    }

    #[test]
    fn conemu_cwd() {
        let ev = feed_all(&[b"\x1b]9;9;C:\\Users\\me\x1b\\", b"\x1b]9;9;\"D:\\x y\"\x07"]);
        assert_eq!(ev, [cwd(r"C:\Users\me"), cwd(r"D:\x y")]);
    }

    #[test]
    fn iterm_cwd_and_progress() {
        let ev = feed_all(&[
            b"\x1b]1337;CurrentDir=/var/log\x07",
            b"\x1b]9;4;1;42\x07\x1b]9;4;3\x07\x1b]9;4;0;0\x07\x1b]9;4;2;250\x07\x1b]9;hello\x07",
        ]);
        assert_eq!(
            ev,
            [
                cwd("/var/log"),
                ShellEvent::Progress {
                    state: ProgressState::Normal,
                    percent: Some(42)
                },
                ShellEvent::Progress {
                    state: ProgressState::Indeterminate,
                    percent: None
                },
                ShellEvent::Progress {
                    state: ProgressState::Clear,
                    percent: None
                },
                ShellEvent::Progress {
                    state: ProgressState::Error,
                    percent: Some(100)
                },
            ]
        );
    }

    #[test]
    fn program_status() {
        use crate::status::{ProgramState, StatusCommand};
        let ev = feed_all(&[
            b"\x1b]7501;?\x1b\\\x1b]7501;id=a:state=working\x07",
            b"\x1b]7501;state=bogus\x07\x1b]7501\x07\x1b]7501;state=clear\x07",
        ]);
        assert_eq!(ev.len(), 3);
        assert_eq!(ev[0], ShellEvent::ProgramStatus(StatusCommand::Query));
        assert!(matches!(
            &ev[1],
            ShellEvent::ProgramStatus(StatusCommand::Report(r))
                if r.id.as_deref() == Some("a") && r.state == ProgramState::Working
        ));
        assert_eq!(
            ev[2],
            ShellEvent::ProgramStatus(StatusCommand::Clear { id: None })
        );
    }

    #[test]
    fn byte_by_byte_feeding_matches_whole() {
        let data: &[u8] = b"\x1b]133;A\x07x\x1b]7;file://h/a%20b\x1b\\\x1b[0m\x1b]133;D;1\x07";
        let whole = feed_all(&[data]);
        let mut p = ShellIntegrationParser::new();
        let split: Vec<_> = data.chunks(1).flat_map(|c| p.feed(c)).collect();
        assert_eq!(whole, split);
        assert_eq!(whole.len(), 3);
    }

    #[test]
    fn password_prompt_heuristics() {
        for yes in [
            "[sudo] password for alice: ",
            "Password:",
            "alice@db1's password: ",
            "Enter passphrase for key '/home/a/.ssh/id_ed25519': ",
            "Enter PASSPHRASE:",
            "(current) UNIX password:",
            "Retype new password:",
            "[sudo] Passwort für alice: ",
            "Mot de passe : ",
            "Contraseña:",
            "Password for 'https://git.example.com':",
            "Пароль:",
            "密码：",
            "Verification code: ",
        ] {
            assert!(is_password_prompt(yes), "{yes}");
        }
        for no in [
            "",
            ":",
            "alice@host:~$ ",
            "Password changed.",
            "password: hunter2",
            "Enter your name:",
            "The password policy requires at least eight characters and the following text keeps going on and on and on and on until it is very long:",
        ] {
            assert!(!is_password_prompt(no), "{no}");
        }
    }

    #[test]
    fn password_prompt_events() {
        let mut p = ShellIntegrationParser::new();
        assert!(p.feed(b"\x1b[1m[sudo] pass").is_empty());
        assert_eq!(p.feed(b"word for a: "), [ShellEvent::PasswordPrompt]);
        assert!(p.password_prompt_active());
        // Repeated chunks on the same line do not re-emit.
        assert!(p.feed(b"").is_empty());
        assert_eq!(p.feed(b"\r\n"), [ShellEvent::PasswordPromptEnded]);
        assert!(!p.password_prompt_active());
        assert_eq!(p.feed(b"Password: "), [ShellEvent::PasswordPrompt]);
        assert_eq!(
            p.feed(b"\x1b]133;A\x07"),
            [ShellEvent::PasswordPromptEnded, ShellEvent::PromptStart]
        );
    }

    proptest! {
        #[test]
        fn never_panics_and_split_invariant(data in proptest::collection::vec(any::<u8>(), 0..300), cut in 0usize..300) {
            let cut = cut.min(data.len());
            let a = feed_all(&[&data]);
            let b = feed_all(&[&data[..cut], &data[cut..]]);
            // Password prompt detection is evaluated at chunk ends, so compare OSC events only.
            let strip = |v: Vec<ShellEvent>| v.into_iter().filter(|e| !matches!(e, ShellEvent::PasswordPrompt | ShellEvent::PasswordPromptEnded)).collect::<Vec<_>>();
            prop_assert_eq!(strip(a), strip(b));
        }

        #[test]
        fn osc_fragments_never_panic(s in "\\x1b\\](7|133|633|1337|9|7501);[ -~]{0,40}(\\x07|\\x1b\\\\)?") {
            let _ = feed_all(&[s.as_bytes()]);
        }
    }
}
