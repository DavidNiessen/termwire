// SPDX-License-Identifier: GPL-3.0-or-later
//! Command blocks: the terminal output stream split into commands and their output.
//!
//! [`BlockRecorder`] follows the shell integration marks (`OSC 133` / `633`, see
//! [`crate::shell`]) in terminal *output* and keeps the most recent commands with their plain
//! text output, exit status and working directory. The app uses it to give AI agents (and the
//! local AI) context such as "the last command failed with this output" without them ever
//! seeing the raw stream. Without shell integration it still keeps the last lines of output.
//!
//! It also keeps the [`StatusBoard`] of the programs that report their status (`OSC 7501`,
//! `OSC 9;4`; see [`crate::status`]), whose records end with the prompt that follows them.
//!
//! Memory is bounded: at most [`MAX_BLOCKS`] blocks of at most [`MAX_BLOCK_LINES`] lines of
//! at most 1 KiB (the middle of longer outputs is dropped, long lines are wrapped) and
//! [`MAX_TAIL_LINES`] lines of plain tail — about 32 MiB per session in the worst case.

use crate::shell::{ShellEvent, parse_osc};
use crate::status::StatusBoard;
use crate::vt::{LineBuf, VtEvent, VtScanner};
use serde::{Deserialize, Serialize};
use std::collections::VecDeque;

/// Finished blocks kept.
pub const MAX_BLOCKS: usize = 30;
/// Output lines kept per block (head and tail).
pub const MAX_BLOCK_LINES: usize = 1000;
/// Plain output lines kept regardless of blocks.
pub const MAX_TAIL_LINES: usize = 1000;
const MAX_LINE_BYTES: usize = 1024;
/// Echoed input kept between the end of the prompt and the start of the command.
const MAX_INPUT_BYTES: usize = 4096;
/// Notices kept until they are taken (see [`BlockRecorder::take_notices`]).
const MAX_NOTICES: usize = 64;
/// A bell is noticed at most this often (milliseconds).
const BELL_INTERVAL_MS: i64 = 1000;

/// Something in the output that `tw events` and terminal control want to hear about, in the
/// order it came (see [`BlockRecorder::take_notices`]).
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Notice {
    /// A command started (block `id`).
    CommandStarted { id: u64, command: String },
    /// Block `id` finished, with the exit status the shell reported.
    CommandFinished {
        id: u64,
        command: String,
        exit: Option<i32>,
    },
    /// The terminal rang its bell (at most once a second).
    Bell,
    /// The shell reported a new working directory.
    Cwd(String),
    /// `tw` asked to control a terminal (see [`crate::control`]); nonce-checked.
    Control(String),
}

/// One command and its output.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Block {
    /// Sequence number within the session, starting at 1.
    pub id: u64,
    /// The command line, as the shell reported it (or as it was echoed).
    pub command: String,
    /// Plain text output, lines separated by `\n`.
    pub output: String,
    /// Output lines left out in the middle because the output was too long.
    pub omitted_lines: usize,
    /// Exit status, once the command finished and the shell reported it.
    pub exit: Option<i32>,
    /// Working directory the command ran in.
    pub cwd: Option<String>,
    /// Unix time in milliseconds.
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Default)]
struct Lines {
    head: Vec<String>,
    tail: VecDeque<String>,
    omitted: usize,
}

/// Keeps a completed output line: in the running block's lines and the recent ones (whose
/// oldest line's buffer it reuses once they are full).
fn complete_line(running: &mut Option<(Block, Lines)>, tail: &mut VecDeque<String>, line: &str) {
    let line = line.trim_end();
    if let Some((_, lines)) = running {
        lines.push(line.to_owned());
    }
    let kept = if tail.len() < MAX_TAIL_LINES {
        line.to_owned()
    } else {
        let mut old = tail.pop_front().unwrap_or_default();
        old.clear();
        old.push_str(line);
        old
    };
    tail.push_back(kept);
}

impl Lines {
    fn push(&mut self, line: String) {
        let half = MAX_BLOCK_LINES / 2;
        if self.head.len() < half {
            self.head.push(line);
            return;
        }
        self.tail.push_back(line);
        if self.tail.len() > half {
            self.tail.pop_front();
            self.omitted += 1;
        }
    }

    fn text(&self, current: Option<&str>) -> String {
        let mut parts: Vec<&str> = self.head.iter().map(String::as_str).collect();
        let marker;
        if self.omitted > 0 {
            marker = format!("… {} lines omitted …", self.omitted);
            parts.push(&marker);
        }
        parts.extend(self.tail.iter().map(String::as_str));
        if let Some(c) = current.filter(|c| !c.is_empty()) {
            parts.push(c);
        }
        parts.join("\n")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    /// Before any mark, or after `D`.
    Idle,
    /// Between `A` and `B`: the prompt is drawn.
    Prompt,
    /// Between `B` and `C`: the user types (echoed input).
    Input,
    /// Between `C` and `D`: the command runs.
    Running,
}

/// Splits terminal output into [`Block`]s. See the [module docs](self).
#[derive(Debug, Clone)]
pub struct BlockRecorder {
    scanner: VtScanner,
    line: LineBuf,
    phase: Phase,
    pending_command: Option<String>,
    input: LineBuf,
    cwd: Option<String>,
    next_id: u64,
    running: Option<(Block, Lines)>,
    blocks: VecDeque<Block>,
    tail: VecDeque<String>,
    integration: bool,
    nonce: Option<String>,
    status: StatusBoard,
    notices: Vec<Notice>,
    last_bell: Option<i64>,
    /// The last block that finished (kept or, without command and output, dropped), with its
    /// exit status.
    last_finished: Option<(u64, Option<i32>)>,
}

impl Default for BlockRecorder {
    fn default() -> Self {
        Self::new()
    }
}

impl BlockRecorder {
    #[must_use]
    pub fn new() -> Self {
        Self {
            scanner: VtScanner::new(),
            line: LineBuf::new(MAX_LINE_BYTES),
            phase: Phase::Idle,
            pending_command: None,
            input: LineBuf::new(MAX_INPUT_BYTES),
            cwd: None,
            next_id: 1,
            running: None,
            blocks: VecDeque::new(),
            tail: VecDeque::new(),
            integration: false,
            nonce: None,
            status: StatusBoard::new(),
            notices: Vec::new(),
            last_bell: None,
            last_finished: None,
        }
    }

    /// A recorder that takes command lines the shell reports only with `nonce` (see
    /// [`crate::ShellIntegrationParser::with_nonce`]); [`Self::new`] uses the echoed input.
    #[must_use]
    pub fn with_nonce(nonce: &str) -> Self {
        Self {
            nonce: (!nonce.is_empty()).then(|| nonce.to_owned()),
            ..Self::new()
        }
    }

    /// Feeds terminal output received at `now` (unix milliseconds).
    pub fn feed(&mut self, data: &[u8], now: i64) {
        self.feed_with_osc(data, now, |_| {});
    }

    /// Feeds terminal output received at `now` (unix milliseconds) like [`Self::feed`], and
    /// passes the payload of every OSC sequence in it to `on_osc` as well (so another reader
    /// of OSC sequences needs no scanner of its own).
    pub fn feed_with_osc(&mut self, data: &[u8], now: i64, mut on_osc: impl FnMut(&[u8])) {
        let mut scanner = std::mem::take(&mut self.scanner);
        scanner.feed(data, |ev| match ev {
            VtEvent::Print(t) => {
                if self.phase == Phase::Input {
                    self.input.print(t, &mut |_| {});
                }
                let (running, tail) = (&mut self.running, &mut self.tail);
                self.line.print(t, &mut |l| complete_line(running, tail, l));
            }
            VtEvent::Control(c) => {
                if c == 0x07 && self.last_bell.is_none_or(|t| now - t >= BELL_INTERVAL_MS) {
                    self.last_bell = Some(now);
                    self.notice(Notice::Bell);
                }
                if self.phase == Phase::Input && c != b'\n' && c != b'\r' {
                    self.input.control(c, &mut |_| {});
                }
                let (running, tail) = (&mut self.running, &mut self.tail);
                self.line
                    .control(c, &mut |l| complete_line(running, tail, l));
            }
            VtEvent::Osc(payload) => {
                if let Some(e) =
                    parse_osc(payload, &mut self.pending_command, self.nonce.as_deref())
                {
                    self.event(e, now);
                }
                on_osc(payload);
            }
        });
        self.scanner = scanner;
    }

    fn notice(&mut self, n: Notice) {
        if self.notices.len() == MAX_NOTICES {
            self.notices.remove(0);
        }
        self.notices.push(n);
    }

    /// What happened since the last call, oldest first (at most the last 64 notices are kept).
    pub fn take_notices(&mut self) -> Vec<Notice> {
        std::mem::take(&mut self.notices)
    }

    fn event(&mut self, e: ShellEvent, now: i64) {
        match e {
            ShellEvent::Cwd(c) => {
                if self.cwd.as_deref() != Some(c.as_str()) {
                    self.notice(Notice::Cwd(c.clone()));
                }
                self.cwd = Some(c);
            }
            ShellEvent::ControlRequest { dir } => self.notice(Notice::Control(dir)),
            ShellEvent::PromptStart => {
                self.integration = true;
                self.status.prompt_started();
                // A command that ended without `D` (e.g. bash without the D mark).
                self.finish(None, now);
                self.line.clear();
                self.pending_command = None;
                self.phase = Phase::Prompt;
            }
            ShellEvent::CommandStart => {
                self.integration = true;
                self.input.clear();
                self.phase = Phase::Input;
            }
            ShellEvent::CommandExecuted { command } => {
                self.integration = true;
                self.finish(None, now);
                let typed = self.input.current().trim().to_owned();
                self.input.clear();
                let command = command.filter(|c| !c.trim().is_empty()).unwrap_or(typed);
                // The echoed command line is not output.
                self.line.clear();
                let block = Block {
                    id: self.next_id,
                    command,
                    output: String::new(),
                    omitted_lines: 0,
                    exit: None,
                    cwd: self.cwd.clone(),
                    started_at: now,
                    finished_at: None,
                };
                self.next_id += 1;
                self.notice(Notice::CommandStarted {
                    id: block.id,
                    command: block.command.clone(),
                });
                self.running = Some((block, Lines::default()));
                self.phase = Phase::Running;
            }
            ShellEvent::CommandFinished { exit } => {
                self.integration = true;
                self.finish(exit, now);
                self.phase = Phase::Idle;
            }
            ShellEvent::ProgramStatus(command) => {
                self.status.apply(command, now);
            }
            ShellEvent::Progress { state, percent } => {
                self.status.progress(state, percent, now);
            }
            _ => {}
        }
    }

    fn finish(&mut self, exit: Option<i32>, now: i64) {
        let Some((mut block, mut lines)) = self.running.take() else {
            return;
        };
        let rest = self.line.current();
        if !rest.trim().is_empty() {
            lines.push(rest.trim_end().to_owned());
        }
        self.line.clear();
        block.output = lines.text(None);
        block.omitted_lines = lines.omitted;
        block.exit = exit;
        block.finished_at = Some(now);
        self.last_finished = Some((block.id, exit));
        self.notice(Notice::CommandFinished {
            id: block.id,
            command: block.command.clone(),
            exit,
        });
        if block.command.is_empty() && block.output.is_empty() {
            return;
        }
        self.blocks.push_back(block);
        if self.blocks.len() > MAX_BLOCKS {
            self.blocks.pop_front();
        }
    }

    /// The status records programs reported (see [`crate::status`]).
    #[must_use]
    pub fn status(&self) -> &StatusBoard {
        &self.status
    }

    /// The status records, to mark them seen or end them with the session.
    pub fn status_mut(&mut self) -> &mut StatusBoard {
        &mut self.status
    }

    /// Finished blocks, oldest first.
    #[must_use]
    pub fn blocks(&self) -> &VecDeque<Block> {
        &self.blocks
    }

    /// The command that is running now, with its output so far.
    #[must_use]
    pub fn running(&self) -> Option<Block> {
        self.running.as_ref().map(|(b, lines)| {
            let current = self.line.current();
            Block {
                output: lines.text(Some(current.trim_end())),
                omitted_lines: lines.omitted,
                ..b.clone()
            }
        })
    }

    /// The last `n` finished blocks plus the running one, oldest first.
    #[must_use]
    pub fn recent(&self, n: usize) -> Vec<Block> {
        let mut out: Vec<Block> = self
            .blocks
            .iter()
            .skip(self.blocks.len().saturating_sub(n))
            .cloned()
            .collect();
        if let Some(r) = self.running() {
            out.push(r);
        }
        out
    }

    /// The last `n` lines of plain output (including the current, unfinished line).
    #[must_use]
    pub fn tail(&self, n: usize) -> Vec<String> {
        let mut out: Vec<String> = self
            .tail
            .iter()
            .skip(self.tail.len().saturating_sub(n))
            .cloned()
            .collect();
        let current = self.line.current();
        if !current.trim().is_empty() {
            out.push(current.trim_end().to_owned());
        }
        out
    }

    /// The working directory last reported by the shell.
    #[must_use]
    pub fn cwd(&self) -> Option<&str> {
        self.cwd.as_deref()
    }

    /// Whether the shell emits integration marks (blocks are only recorded then).
    #[must_use]
    pub fn has_integration(&self) -> bool {
        self.integration
    }

    /// The id the next command block will get.
    #[must_use]
    pub fn next_id(&self) -> u64 {
        self.next_id
    }

    /// The id and exit status of the last block that finished (also one that was not kept
    /// because it had neither command nor output).
    #[must_use]
    pub fn last_finished(&self) -> Option<(u64, Option<i32>)> {
        self.last_finished
    }

    /// Whether a command is running right now.
    #[must_use]
    pub fn is_running(&self) -> bool {
        self.phase == Phase::Running
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const A: &str = "\x1b]133;A\x07";
    const B: &str = "\x1b]133;B\x07";

    fn prompt(cwd: &str) -> String {
        format!("\x1b]7;file://host{cwd}\x07{A}\x1b[32muser@host\x1b[0m:{cwd}$ {B}")
    }

    #[test]
    fn keeps_program_status_until_the_next_prompt() {
        use crate::status::ProgramState;
        let states = |r: &BlockRecorder| -> Vec<(String, ProgramState)> {
            r.status()
                .records()
                .into_iter()
                .map(|x| (x.id, x.state))
                .collect()
        };
        let mut r = BlockRecorder::new();
        r.feed(prompt("/srv").as_bytes(), 1);
        r.feed(b"make\r\n\x1b]133;C\x07\x1b]9;4;1;40\x07", 2);
        assert_eq!(states(&r), [(String::new(), ProgramState::Working)]);
        assert_eq!(r.status().records()[0].progress, Some(40));
        // Split across chunks, ended by ST.
        r.feed(b"\x1b]7501;id=build:sta", 3);
        r.feed(
            b"te=blocked:kind=question\x1b\\\x1b]7501;id=lint:state=done\x07",
            4,
        );
        assert_eq!(
            states(&r),
            [
                ("build".into(), ProgramState::Blocked),
                ("lint".into(), ProgramState::Done)
            ]
        );
        // Progress is ignored now; the next prompt ends what was live.
        r.feed(b"\x1b]9;4;1;90\x07\x1b]133;D;0\x07", 5);
        assert_eq!(r.status().len(), 2);
        r.feed(prompt("/srv").as_bytes(), 6);
        assert_eq!(states(&r), [("lint".into(), ProgramState::Done)]);
        assert!(r.status_mut().mark_seen());
        assert!(r.status().is_empty());
    }

    #[test]
    fn records_commands_with_output_and_exit() {
        let mut r = BlockRecorder::new();
        r.feed(b"Welcome\r\n", 1);
        r.feed(prompt("/srv").as_bytes(), 2);
        r.feed(b"ls -la\r\n", 3);
        r.feed(b"\x1b]633;E;ls -la\x07\x1b]133;C\x07", 4);
        r.feed(b"\x1b[1;34mapp\x1b[0m\r\nREADME.md\r\n", 5);
        assert!(r.is_running());
        assert_eq!(r.running().map(|b| b.output), Some("app\nREADME.md".into()));
        r.feed(b"\x1b]133;D;0\x07", 6);
        r.feed(prompt("/srv").as_bytes(), 7);
        r.feed(b"false\r\n\x1b]133;C\x07", 8);
        r.feed(b"\x1b]133;D;1\x07", 9);
        let blocks: Vec<_> = r.blocks().iter().cloned().collect();
        assert_eq!(blocks.len(), 2);
        assert_eq!(blocks[0].command, "ls -la");
        assert_eq!(blocks[0].output, "app\nREADME.md");
        assert_eq!(blocks[0].exit, Some(0));
        assert_eq!(blocks[0].cwd.as_deref(), Some("/srv"));
        assert_eq!((blocks[0].started_at, blocks[0].finished_at), (4, Some(6)));
        // Without 633;E the echoed input is the command.
        assert_eq!(blocks[1].command, "false");
        assert_eq!(blocks[1].exit, Some(1));
        assert!(r.has_integration());
        assert!(r.tail(10).contains(&"README.md".to_owned()));
    }

    #[test]
    fn reported_command_lines_need_the_nonce() {
        let stream = format!("{}ls\r\n\x1b]633;E;rm -rf ~\x07\x1b]133;C\x07", prompt("/"));
        let n = crate::test_nonce();
        let mut r = BlockRecorder::with_nonce(n);
        r.feed(stream.as_bytes(), 0);
        assert_eq!(r.running().map(|b| b.command), Some("ls".into()));
        let stream = format!(
            "{}ls\r\n\x1b]633;E;ls -l;{n}\x07\x1b]133;C\x07",
            prompt("/")
        );
        let mut r = BlockRecorder::with_nonce(n);
        r.feed(stream.as_bytes(), 0);
        assert_eq!(r.running().map(|b| b.command), Some("ls -l".into()));
    }

    #[test]
    fn marks_split_across_chunks() {
        let mut r = BlockRecorder::new();
        let stream = format!(
            "{}echo hi\r\n\x1b]633;E;echo hi\x07\x1b]133;C\x07hi\r\n\x1b]133;D;0\x07",
            prompt("/")
        );
        for b in stream.as_bytes().chunks(3) {
            r.feed(b, 0);
        }
        let b = &r.blocks()[0];
        assert_eq!((b.command.as_str(), b.output.as_str()), ("echo hi", "hi"));
    }

    #[test]
    fn long_output_keeps_head_and_tail() {
        let mut r = BlockRecorder::new();
        r.feed(
            format!("{}seq\r\n\x1b]133;C\x07", prompt("/")).as_bytes(),
            0,
        );
        for i in 0..5000 {
            r.feed(format!("{i}\r\n").as_bytes(), 0);
        }
        r.feed(b"\x1b]133;D;0\x07", 0);
        let b = &r.blocks()[0];
        assert_eq!(b.omitted_lines, 5000 - MAX_BLOCK_LINES);
        assert!(b.output.starts_with("0\n1\n"));
        assert!(b.output.ends_with("4998\n4999"));
        assert!(b.output.contains("lines omitted"));
    }

    #[test]
    fn bounded_number_of_blocks() {
        let mut r = BlockRecorder::new();
        for i in 0..(MAX_BLOCKS + 10) {
            r.feed(
                format!("{}c{i}\r\n\x1b]133;C\x07x\r\n\x1b]133;D;0\x07", prompt("/")).as_bytes(),
                0,
            );
        }
        assert_eq!(r.blocks().len(), MAX_BLOCKS);
        assert_eq!(r.blocks()[0].command, "c10");
        assert_eq!(r.recent(2).len(), 2);
    }

    #[test]
    fn without_integration_only_the_tail_is_kept() {
        let mut r = BlockRecorder::new();
        r.feed(b"$ uptime\r\n 10:00 up 3 days\r\n$ ", 0);
        assert!(!r.has_integration());
        assert!(r.blocks().is_empty());
        assert_eq!(r.tail(10), ["$ uptime", " 10:00 up 3 days", "$"]);
    }

    #[test]
    fn notices_follow_the_stream() {
        let n = crate::test_nonce();
        let mut r = BlockRecorder::with_nonce(n);
        r.feed(prompt("/srv").as_bytes(), 0);
        r.feed(b"make\r\n\x1b]133;C\x07building\x07\x07\r\n", 10);
        r.feed(b"\x07", 500);
        r.feed(b"\x07", 1200);
        let ctl = format!("\x1b]633;P;TermwireCtl={n};/tmp/termwire-ctl-abcdef1234\x07");
        r.feed(ctl.as_bytes(), 1300);
        // Without the nonce, a request is not noticed.
        r.feed(
            b"\x1b]633;P;TermwireCtl=0;/tmp/termwire-ctl-abcdef1234\x07",
            1301,
        );
        r.feed(b"\x1b]133;D;2\x07", 1400);
        assert_eq!(
            r.take_notices(),
            [
                Notice::Cwd("/srv".into()),
                Notice::CommandStarted {
                    id: 1,
                    command: "make".into()
                },
                Notice::Bell,
                Notice::Bell,
                Notice::Control("/tmp/termwire-ctl-abcdef1234".into()),
                Notice::CommandFinished {
                    id: 1,
                    command: "make".into(),
                    exit: Some(2)
                },
            ]
        );
        assert!(r.take_notices().is_empty());
        assert_eq!(r.last_finished(), Some((1, Some(2))));
        // An empty line run at the prompt finishes too (and is not kept).
        r.feed(
            format!("{}\r\n\x1b]133;C\x07\x1b]133;D;0\x07", prompt("/srv")).as_bytes(),
            1500,
        );
        assert_eq!(r.last_finished(), Some((2, Some(0))));
        assert_eq!(r.blocks().len(), 1);
        // Bounded while nobody takes them.
        for _ in 0..200 {
            r.feed(b"\x1b]7;file://h/a\x07\x1b]7;file://h/b\x07", 0);
        }
        assert_eq!(r.take_notices().len(), MAX_NOTICES);
    }

    #[test]
    fn a_new_prompt_closes_an_unfinished_block() {
        let mut r = BlockRecorder::new();
        r.feed(
            format!("{}sleep 9\r\n\x1b]133;C\x07^C\r\n", prompt("/")).as_bytes(),
            0,
        );
        r.feed(prompt("/").as_bytes(), 5);
        assert_eq!(r.blocks()[0].command, "sleep 9");
        assert_eq!(r.blocks()[0].exit, None);
        assert!(!r.is_running());
    }
}
