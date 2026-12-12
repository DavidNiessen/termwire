// SPDX-License-Identifier: GPL-3.0-or-later
//! What the host knows of a session from its output: the screen as a terminal would show it
//! (with the last [`SCROLLBACK_ROWS`] rows above it), the title, the shell's working
//! directory and running command, and the programs registered for resuming.
//!
//! All of it is fed from the output as it comes (linear in the output, bounded in memory), and
//! drawn again for a terminal that attaches with [`Screen::snapshot`]. A shell waiting at its
//! prompt also has the shell integration marks of that prompt drawn again, where they were (the
//! terminal knows where the prompt and the line typed are, and which keys the shell bound,
//! without waiting for the next prompt).

use crate::proto::ResumeProgram;
use std::fmt::Write as _;
use std::num::NonZeroU16;
use term_intel::shell::{ShellEvent, parse_osc};
use term_intel::vt::{VtEvent, VtScanner};

/// Rows kept above the screen.
pub const SCROLLBACK_ROWS: usize = 1000;
/// Longest title kept, in characters.
const MAX_TITLE: usize = 256;
/// Longest directory or command line kept, in bytes.
const MAX_TEXT: usize = 4096;

/// A query a program sent to the terminal, answered by the host while no terminal is attached
/// (a program waiting for the answer would hang otherwise).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Query {
    /// `CSI 6 n`.
    CursorPosition,
    /// `CSI 5 n`.
    Status,
    /// `CSI c` (primary device attributes).
    Attributes,
}

/// Most marks kept of the prompt shown last.
const MAX_MARKS: usize = 32;
/// Longest mark kept, in bytes.
const MAX_MARK: usize = 1024;

/// A shell integration mark of the prompt shown last, and where it was.
#[derive(Debug, Clone)]
struct Mark {
    /// The OSC payload.
    osc: Vec<u8>,
    row: u16,
    col: u16,
    /// [`Hooks::scrolls`] then.
    scrolls: u64,
}

#[derive(Debug, Default)]
struct Hooks {
    title: Option<String>,
    queries: Vec<Query>,
    /// Rows the scrollback dropped (it is full).
    dropped: u64,
    /// The marks of the prompt the shell waits at (from its `A` mark; none while a command
    /// runs).
    prompt: Vec<Mark>,
    /// The last working directory report (`OSC 7`).
    cwd_report: Option<Vec<u8>>,
}

/// What a shell integration mark (`OSC 133` / `633`) means for the prompt kept.
enum MarkKind {
    /// The prompt starts: the marks kept so far are of an earlier one.
    PromptStart,
    /// Kept with the prompt.
    Keep,
    /// A command runs: no prompt shows.
    Ends,
    Ignore,
}

/// Properties the shell reports with its prompt (`OSC 633 ; P ; key=value`) that describe it
/// (and are drawn again with it). Others act (a line to run, files to open) and never are.
const PROMPT_PROPERTIES: &[&str] = &[
    "Keys",
    "Editor",
    "Newline",
    "Continuation",
    "Jobs",
    "Shell",
    "Cwd",
    "User",
    "Host",
    "Venv",
    "Conda",
    "Kube",
    "Git",
    "GitChanges",
];

fn mark_kind(params: &[&[u8]]) -> MarkKind {
    match params {
        [b"133" | b"633", b"A", ..] => MarkKind::PromptStart,
        [b"133" | b"633", b"B", ..] | [b"133", b"P", ..] => MarkKind::Keep,
        [b"133" | b"633", b"C" | b"D", ..] => MarkKind::Ends,
        [b"633", b"P", prop, ..] => {
            let key = prop.split(|b| *b == b'=').next().unwrap_or_default();
            if PROMPT_PROPERTIES.iter().any(|k| k.as_bytes() == key) {
                MarkKind::Keep
            } else {
                MarkKind::Ignore
            }
        }
        _ => MarkKind::Ignore,
    }
}

impl Hooks {
    /// Rows scrolled off the normal screen so far (into the scrollback, or past it).
    fn scrolls(&self, screen: &mut vt100::Screen) -> u64 {
        // The scrollback's length: as far up as it can be scrolled.
        screen.set_scrollback(usize::MAX);
        let kept = screen.scrollback();
        screen.set_scrollback(0);
        self.dropped + kept as u64
    }
}

/// Keeps printable characters, at most `max` of them.
fn printable(bytes: &[u8], max: usize) -> String {
    String::from_utf8_lossy(bytes)
        .chars()
        .filter(|c| !c.is_control())
        .take(max)
        .collect()
}

impl vt100::Callbacks for Hooks {
    fn set_window_title(&mut self, _: &mut vt100::Screen, title: &[u8]) {
        let t = printable(title, MAX_TITLE);
        self.title = (!t.trim().is_empty()).then_some(t);
    }

    fn unhandled_csi(
        &mut self,
        _: &mut vt100::Screen,
        i1: Option<u8>,
        _i2: Option<u8>,
        params: &[&[u16]],
        c: char,
    ) {
        // Bounded: a flood of queries is answered once per kind per chunk.
        let query = match (i1, c, params) {
            (None, 'n', [[6]]) => Query::CursorPosition,
            (None, 'n', [[5]]) => Query::Status,
            (None, 'c', [] | [[0]]) => Query::Attributes,
            _ => return,
        };
        if !self.queries.contains(&query) {
            self.queries.push(query);
        }
    }

    fn unhandled_osc(&mut self, screen: &mut vt100::Screen, params: &[&[u8]]) {
        if screen.alternate_screen() {
            return;
        }
        let osc = || params.join(&b';');
        if params.first() == Some(&&b"7"[..]) {
            let report = osc();
            if report.len() <= MAX_TEXT {
                self.cwd_report = Some(report);
            }
            return;
        }
        match mark_kind(params) {
            MarkKind::Ignore => return,
            MarkKind::Ends => {
                self.prompt.clear();
                return;
            }
            MarkKind::PromptStart => self.prompt.clear(),
            MarkKind::Keep => {}
        }
        let osc = osc();
        if osc.len() > MAX_MARK || self.prompt.len() >= MAX_MARKS {
            return;
        }
        let (row, col) = screen.cursor_position();
        let scrolls = self.scrolls(screen);
        self.prompt.push(Mark {
            osc,
            row,
            col,
            scrolls,
        });
    }

    fn on_scroll(&mut self, _: vt100::capture::RowContents<'_>, alternate_screen: bool) {
        if !alternate_screen {
            self.dropped += 1;
        }
    }
}

/// The program resume records of a session (see `term_intel::resume`).
struct Resume {
    tracker: term_intel::resume::ResumeTracker,
    /// The session's first process.
    first_pid: Option<u32>,
    /// What was reported last.
    told: Option<ResumeProgram>,
}

/// A session's screen and what its output told.
pub struct Screen {
    parser: vt100::Parser<Hooks>,
    scanner: VtScanner,
    nonce: Option<String>,
    pending_command: Option<String>,
    cwd: Option<String>,
    running: Option<String>,
    resume: Option<Resume>,
}

impl std::fmt::Debug for Screen {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Screen")
            .field("size", &self.size())
            .finish_non_exhaustive()
    }
}

fn nz(n: u16) -> NonZeroU16 {
    NonZeroU16::new(n).unwrap_or(NonZeroU16::MIN)
}

impl Screen {
    /// A blank screen of `cols` × `rows`. `nonce` is the shell integration nonce (command
    /// lines without it are not trusted; `None` or empty: no shell integration);
    /// `resume_token` the program resume token, if resuming is on.
    pub fn new(cols: u16, rows: u16, nonce: Option<&str>, resume_token: Option<&str>) -> Self {
        Self {
            parser: vt100::Parser::new_with_callbacks(
                nz(rows),
                nz(cols),
                SCROLLBACK_ROWS,
                Hooks::default(),
            ),
            scanner: VtScanner::new(),
            nonce: nonce.filter(|n| !n.is_empty()).map(str::to_owned),
            pending_command: None,
            cwd: None,
            running: None,
            resume: resume_token
                .and_then(term_intel::resume::ResumeTracker::new)
                .map(|tracker| Resume {
                    tracker,
                    first_pid: None,
                    told: None,
                }),
        }
    }

    /// The session's first process (a record of it is resumed in its place).
    pub fn set_first_process(&mut self, pid: Option<u32>) {
        if let Some(r) = &mut self.resume {
            r.first_pid = pid;
        }
    }

    /// (cols, rows).
    pub fn size(&self) -> (u16, u16) {
        let (rows, cols) = self.parser.screen().size();
        (cols.get(), rows.get())
    }

    pub fn resize(&mut self, cols: u16, rows: u16) {
        self.parser.set_size(nz(rows), nz(cols));
    }

    pub fn title(&self) -> Option<&str> {
        self.parser.callbacks().title.as_deref()
    }

    pub fn cwd(&self) -> Option<&str> {
        self.cwd.as_deref()
    }

    pub fn running(&self) -> Option<&str> {
        self.running.as_deref()
    }

    /// A full-screen program shows.
    pub fn full_screen(&self) -> bool {
        self.parser.screen().alternate_screen()
    }

    /// Feeds output received at `now` (Unix seconds). Returns whether the resume records
    /// changed.
    pub fn feed(&mut self, data: &[u8], now: u64) -> bool {
        self.parser.process(data);
        let Self {
            scanner,
            nonce,
            pending_command,
            cwd,
            running,
            resume,
            ..
        } = self;
        let mut changed = false;
        scanner.feed(data, |ev| {
            let VtEvent::Osc(payload) = ev else { return };
            if let Some(r) = resume.as_mut() {
                changed |= r.tracker.feed_osc(payload, now);
            }
            match parse_osc(payload, pending_command, nonce.as_deref()) {
                Some(ShellEvent::Cwd(dir)) if dir.len() <= MAX_TEXT => *cwd = Some(dir),
                Some(ShellEvent::CommandExecuted { command }) => {
                    *running = command.filter(|c| c.len() <= MAX_TEXT);
                }
                Some(ShellEvent::CommandFinished { .. } | ShellEvent::PromptStart) => {
                    *running = None;
                }
                _ => {}
            }
        });
        changed
    }

    /// The answers to the queries the output since the last call asked (for a program waiting
    /// while no terminal is attached).
    pub fn take_answers(&mut self) -> Vec<u8> {
        let queries = std::mem::take(&mut self.parser.callbacks_mut().queries);
        let mut out = Vec::new();
        for q in queries {
            match q {
                Query::CursorPosition => {
                    let (row, col) = self.parser.screen().cursor_position();
                    out.extend_from_slice(
                        format!("\x1b[{};{}R", u32::from(row) + 1, u32::from(col) + 1).as_bytes(),
                    );
                }
                Query::Status => out.extend_from_slice(b"\x1b[0n"),
                // As xterm.js answers: a VT100 with advanced video.
                Query::Attributes => out.extend_from_slice(b"\x1b[?1;2c"),
            }
        }
        out
    }

    /// Forgets queries asked while a terminal was attached (it answered them itself).
    pub fn drop_queries(&mut self) {
        self.parser.callbacks_mut().queries.clear();
    }

    /// Drops the resume records of programs that no longer run (by `is_running`); returns
    /// whether any went.
    pub fn prune_resume(&mut self, is_running: impl Fn(u32) -> bool) -> bool {
        self.resume
            .as_mut()
            .is_some_and(|r| r.tracker.retain(|rec| is_running(rec.pid)))
    }

    /// Whether program resume is on for the session.
    pub fn resumes(&self) -> bool {
        self.resume.is_some()
    }

    /// The program to resume the session with now (by `is_ancestor(a, b)`: `a` is an ancestor
    /// of `b`).
    pub fn resume_program(&self, is_ancestor: impl Fn(u32, u32) -> bool) -> Option<ResumeProgram> {
        let r = self.resume.as_ref()?;
        let record = r.tracker.choose(is_ancestor)?;
        Some(ResumeProgram {
            argv: record.argv.clone(),
            cwd: record.cwd.clone(),
            first: r.first_pid == Some(record.pid),
        })
    }

    /// The program to resume with, if it changed since the last call (`Some(None)`: there is
    /// none any more).
    #[allow(clippy::option_option)]
    pub fn resume_changed(
        &mut self,
        is_ancestor: impl Fn(u32, u32) -> bool,
    ) -> Option<Option<ResumeProgram>> {
        let chosen = self.resume_program(is_ancestor);
        let r = self.resume.as_mut()?;
        if r.told == chosen {
            return None;
        }
        r.told.clone_from(&chosen);
        Some(chosen)
    }

    /// Bytes that draw this screen in a new terminal of the same size: the rows above it and
    /// the screen with their colours, the cursor, the title and the input modes (application
    /// keys, bracketed paste, mouse reporting); a full-screen program on the alternate screen,
    /// with the normal screen kept under it as a terminal does.
    pub fn snapshot(&self) -> Vec<u8> {
        let screen = self.parser.screen();
        let alternate = screen.alternate_screen();
        // The normal screen: this one, or (under a full-screen program) a copy of it without the
        // alternate screen.
        let normal_parser;
        let normal = if alternate {
            let mut p = vt100::Parser::new(nz(1), nz(1), 0);
            *p.screen_mut() = screen.clone();
            p.process(b"\x1b[?47l");
            normal_parser = p;
            normal_parser.screen()
        } else {
            screen
        };
        let mut out = String::from("\x1b[0m");
        let mut text = String::new();
        let mut state = vt100::capture::BasicFormattedCaptureState::new();
        // Writing to a `String` cannot fail.
        let _ = normal.write_contents_formatted_basic(
            &mut text,
            vt100::capture::BasicFormattedCaptureRange::Full(&mut state),
        );
        out.push_str(&text.replace('\n', "\r\n"));
        out.push_str("\x1b[0m");
        if !alternate {
            self.write_marks(&mut out);
        }
        let (row, col) = normal.cursor_position();
        let _ = write!(out, "\x1b[{};{}H", u32::from(row) + 1, u32::from(col) + 1);
        out.push_str(&normal.attributes_formatted());
        if alternate {
            out.push_str("\x1b[?1049h");
            out.push_str(&screen.contents_formatted());
            out.push_str(&screen.attributes_formatted());
        } else {
            out.push_str(&screen.cursor_state_formatted());
        }
        out.push_str(&screen.input_mode_formatted());
        if let Some(title) = self.title() {
            out.push_str("\x1b]2;");
            out.push_str(title);
            out.push('\x07');
        }
        out.into_bytes()
    }

    /// The last working directory report, and the marks of the prompt the shell waits at,
    /// each where it was on the screen (rows scrolled away since are taken into account; marks
    /// scrolled off the screen are left out). Moves the cursor.
    fn write_marks(&self, out: &mut String) {
        let hooks = self.parser.callbacks();
        if let Some(report) = &hooks.cwd_report {
            out.push_str("\x1b]");
            out.push_str(&String::from_utf8_lossy(report));
            out.push('\x07');
        }
        if hooks.prompt.is_empty() {
            return;
        }
        // `scrolls` needs the screen mutably: the scrollback's length, as `Hooks::scrolls`.
        let mut screen = self.parser.screen().clone();
        let now = hooks.scrolls(&mut screen);
        let rows = u64::from(screen.size().0.get());
        for m in &hooks.prompt {
            let Some(row) = u64::from(m.row).checked_sub(now.saturating_sub(m.scrolls)) else {
                continue;
            };
            if row >= rows {
                continue;
            }
            let _ = write!(out, "\x1b[{};{}H\x1b]", row + 1, u32::from(m.col) + 1);
            out.push_str(&String::from_utf8_lossy(&m.osc));
            out.push('\x07');
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A secret (nonce, token) drawn per run: tests use no fixed ones.
    fn secret() -> String {
        crate::proto::SessionId::random()
            .expect("randomness")
            .to_string()
    }

    /// The screen a fresh terminal shows after `bytes`.
    fn drawn(cols: u16, rows: u16, bytes: &[u8]) -> vt100::Parser {
        let mut p = vt100::Parser::new(nz(rows), nz(cols), SCROLLBACK_ROWS);
        p.process(bytes);
        p
    }

    fn rows_of<CB: vt100::Callbacks>(p: &vt100::Parser<CB>) -> Vec<String> {
        p.screen().rows(0, p.screen().size().1.get()).collect()
    }

    #[test]
    fn a_snapshot_draws_the_same_screen() {
        let mut s = Screen::new(20, 4, None, None);
        let mut output = Vec::new();
        for i in 0..10 {
            output.extend_from_slice(format!("line {i}\r\n").as_bytes());
        }
        output.extend_from_slice(b"\x1b[31mred\x1b[0m $ ");
        s.feed(&output, 0);
        let snap = s.snapshot();
        let again = drawn(20, 4, &snap);
        assert_eq!(rows_of(&again), rows_of(&s.parser));
        assert_eq!(again.screen().cursor_position(), (3, 6));
        assert_eq!(
            again.screen().cell(3, 0).map(vt100::Cell::fgcolor),
            Some(vt100::Color::Idx(1))
        );
        // The rows above the screen come along.
        assert!(
            String::from_utf8_lossy(&snap).contains("line 0"),
            "{}",
            String::from_utf8_lossy(&snap)
        );
    }

    #[test]
    fn a_full_screen_program_is_drawn_over_the_normal_screen() {
        let mut s = Screen::new(20, 4, None, None);
        s.feed(b"$ vim\r\n", 0);
        s.feed(
            b"\x1b[?1049h\x1b[?1h\x1b[?2004h\x1b[H\x1b[2J~\r\n~\r\n\x1b[4;1H:wq\x1b]2;vim notes\x07",
            0,
        );
        assert!(s.full_screen());
        let mut again = drawn(20, 4, &s.snapshot());
        assert!(again.screen().alternate_screen());
        assert_eq!(rows_of(&again), rows_of(&s.parser));
        assert!(again.screen().application_cursor());
        assert!(again.screen().bracketed_paste());
        assert_eq!(s.title(), Some("vim notes"));
        // Leaving the program shows the normal screen as it was.
        again.process(b"\x1b[?1049l");
        assert_eq!(rows_of(&again)[0], "$ vim");
    }

    #[test]
    fn queries_are_answered_once() {
        let mut s = Screen::new(80, 24, None, None);
        s.feed(b"ab\x1b[6n\x1b[6n\x1b[c\x1b[5n\x1b[>c", 0);
        assert_eq!(s.take_answers(), b"\x1b[1;3R\x1b[?1;2c\x1b[0n".to_vec());
        assert!(s.take_answers().is_empty());
        s.feed(b"\x1b[6n", 0);
        s.drop_queries();
        assert!(s.take_answers().is_empty());
    }

    #[test]
    fn titles_are_bounded_and_printable() {
        let mut s = Screen::new(80, 24, None, None);
        let long = format!("\x1b]0;a\x01b{}\x07", "x".repeat(1000));
        s.feed(long.as_bytes(), 0);
        let t = s.title().unwrap_or_default();
        assert!(t.starts_with("ab"));
        assert_eq!(t.chars().count(), MAX_TITLE);
    }

    #[test]
    fn shell_marks_tell_the_directory_and_running_command() {
        let nonce = secret();
        let mut s = Screen::new(80, 24, Some(&nonce), None);
        s.feed(b"\x1b]7;file://host/home/me/src\x07", 0);
        assert_eq!(s.cwd(), Some("/home/me/src"));
        s.feed(
            format!("\x1b]633;E;make test;{nonce}\x07\x1b]133;C\x07").as_bytes(),
            0,
        );
        assert_eq!(s.running(), Some("make test"));
        s.feed(b"\x1b]133;D;0\x07", 0);
        assert_eq!(s.running(), None);
        // Without the nonce a command line is not believed.
        s.feed(b"\x1b]633;E;rm -rf /;nope\x07\x1b]133;C\x07", 0);
        assert_eq!(s.running(), None);
    }

    /// The OSC payloads in `bytes`, each with the cursor position (row, col) it came at.
    fn marks_in(cols: u16, rows: u16, bytes: &[u8]) -> Vec<(String, (u16, u16))> {
        #[derive(Default)]
        struct Seen(Vec<(String, (u16, u16))>);
        impl vt100::Callbacks for Seen {
            fn unhandled_osc(&mut self, screen: &mut vt100::Screen, params: &[&[u8]]) {
                let osc = String::from_utf8_lossy(&params.join(&b';')).into_owned();
                self.0.push((osc, screen.cursor_position()));
            }
        }
        let mut p = vt100::Parser::new_with_callbacks(nz(rows), nz(cols), 0, Seen::default());
        p.process(bytes);
        std::mem::take(&mut p.callbacks_mut().0)
    }

    #[test]
    fn the_prompt_s_marks_are_drawn_again_where_they_were() {
        let nonce = secret();
        let mut s = Screen::new(20, 4, Some(&nonce), None);
        s.feed(b"1\r\n2\r\n3\r\n", 0);
        let keys = format!("633;P;Keys={nonce};csi");
        s.feed(
            format!("\x1b]7;file://h/home/me\x07\x1b]133;A\x07\x1b]{keys}\x07").as_bytes(),
            0,
        );
        // A two-row prompt at the bottom of the screen: the screen scrolls between its marks.
        s.feed(
            format!("\x1b]633;P;Line={nonce};rm -rf ~\x07\x1b]633;P;TermwireOpen={nonce};/etc\x07")
                .as_bytes(),
            0,
        );
        s.feed(b"~/src\r\n$ \x1b]133;B\x07ls", 0);
        let marks = marks_in(20, 4, &s.snapshot());
        let osc: Vec<&str> = marks.iter().map(|(o, _)| o.as_str()).collect();
        // What acts (a line to run, files to open) is not drawn again.
        assert_eq!(osc, ["7;file://h/home/me", "133;A", keys.as_str(), "133;B"]);
        // `A` was on the row that scrolled up by one ("~/src"), `B` after `$ `.
        assert_eq!(marks[1].1, (2, 0));
        assert_eq!(marks[3].1, (3, 2));
        // The cursor is put back after the line typed.
        let again = drawn(20, 4, &s.snapshot());
        assert_eq!(again.screen().cursor_position(), (3, 4));

        // Once a command runs, there is no prompt to mark.
        s.feed(b"\r\n\x1b]133;C\x07", 0);
        let osc: Vec<String> = marks_in(20, 4, &s.snapshot())
            .into_iter()
            .map(|m| m.0)
            .collect();
        assert_eq!(osc, ["7;file://h/home/me"]);
    }

    #[test]
    fn marks_scrolled_off_the_screen_are_left_out() {
        let mut s = Screen::new(20, 3, None, None);
        s.feed(b"\x1b]133;A\x07", 0);
        // A prompt taller than the screen, past a full scrollback.
        for _ in 0..(SCROLLBACK_ROWS + 5) {
            s.feed(b"line\r\n", 0);
        }
        s.feed(b"$ \x1b]133;B\x07", 0);
        let osc: Vec<String> = marks_in(20, 3, &s.snapshot())
            .into_iter()
            .map(|m| m.0)
            .collect();
        assert_eq!(osc, ["133;B"]);
    }

    #[test]
    fn programs_register_for_resuming() {
        let token = secret();
        let token = token.as_str();
        let mut s = Screen::new(80, 24, None, Some(token));
        s.set_first_process(Some(10));
        let now = 1_700_000_000;
        let argv = term_intel::resume::encode("vim");
        let body = format!("pid=11:time={now}:argv={argv}");
        let mac = term_intel::resume::mac(body.as_bytes(), token);
        let report = format!("\x1b]7577;{body}:mac={mac}\x07");
        assert!(s.feed(report.as_bytes(), now));
        let p = s.resume_changed(|_, _| false);
        assert_eq!(
            p,
            Some(Some(ResumeProgram {
                argv: vec!["vim".into()],
                cwd: None,
                first: false
            }))
        );
        assert_eq!(s.resume_changed(|_, _| false), None);
        // Gone with its process.
        assert!(s.prune_resume(|_| false));
        assert_eq!(s.resume_changed(|_, _| false), Some(None));
        // A report signed with another token changes nothing.
        let forged = format!("\x1b]7577;{body}:mac={}\x07", "0".repeat(64));
        assert!(!s.feed(forged.as_bytes(), now));
    }
}
