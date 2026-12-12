// SPDX-License-Identifier: GPL-3.0-or-later
//! The key that has the shell draw its prompt again under output of a process in the background
//! (`ESC [2431~`, or Ctrl+Alt+Shift+F7 where the shell reads only keys a keyboard has), which
//! Termwire sends where another program paints the screen and it cannot move the prompt itself.
//!
//! Each installed shell runs with its integration script in a pseudo-terminal: on Windows that is
//! ConPTY, which paints the screen itself, as in Termwire's local terminals there (Git Bash,
//! PowerShell 7 and Windows PowerShell). A job prints two lines while the prompt waits; after the
//! key, the prompt is on the screen under them, and they are still there: with the user's prompt
//! and with Termwire's (rows over the line typed on), and where the job's last line has no line
//! break yet (but in bash, which clears the row the cursor is on first: Termwire keeps what it
//! showed of it). A bash before 4.4 (macOS's 3.2) leaves the line to bash: the integration does
//! not report the editor there.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use common::*;
use term_intel::scripts::Shell;

/// How the prompt looks and how the job's output ends.
#[derive(Clone, Copy, Debug)]
struct Variant {
    /// Termwire's prompt (two empty rows for its chips, then the line typed on) instead of the
    /// user's (`PROMPT> `).
    termwire_prompt: bool,
    /// The job's last line has no line break.
    open_line: bool,
}

/// What starts the job: two lines (`JOB1`, `JOB2`), which are not in the command as the shell
/// shows it, after a moment.
fn job(shell: Shell, open_line: bool) -> String {
    if shell == Shell::PowerShell {
        // A program that writes to the console while PowerShell reads the line.
        let last = if open_line {
            "<nul set /p=JO^B2"
        } else {
            "echo JO^B2"
        };
        return format!("saps -NoN cmd '/c ping -n 2 ::1>nul&echo JO^B1&{last}'");
    }
    // It runs on after them: the shells say so when a job ends, and draw the prompt again then.
    let end = if open_line { "" } else { "\\n" };
    format!("sh -c 'sleep 1; printf \"JO\"\"B1\\nJO\"\"B2{end}\"; sleep 60' &")
}

#[test]
fn the_prompt_is_drawn_again_under_output_of_the_background() {
    for case in &cases() {
        for termwire_prompt in [false, true] {
            for open_line in [false, true] {
                // bash clears the row the cursor is on before it draws the prompt there.
                if open_line && case.shell == Shell::Bash {
                    continue;
                }
                check(
                    case,
                    Variant {
                        termwire_prompt,
                        open_line,
                    },
                );
            }
        }
    }
}

/// macOS's bash 3.2 cannot run commands bound to keys of a keymap: the line stays bash's.
#[test]
fn bash_before_4_4_edits_its_line_itself() {
    let Some(program) = bash(false) else { return };
    let case = Case {
        name: "old bash",
        shell: Shell::Bash,
        program,
    };
    let nonce = nonce();
    let mut t = start(&case, false, &nonce, "old");
    t.wait("prompt", 0, has_input_mark);
    t.quiet();
    assert!(
        !t.text().contains("633;P;Editor="),
        "the editor was reported: {:?}",
        t.text()
    );
}

fn check(case: &Case, v: Variant) {
    let nonce = nonce();
    let tag = format!("{}{}", u8::from(v.termwire_prompt), u8::from(v.open_line));
    let mut t = start(case, v.termwire_prompt, &nonce, &tag);

    // The prompt, with the editor reported (and the key that draws it again).
    let editor = format!("633;P;Editor={nonce}");
    t.wait("prompt", 0, |t| {
        t.find(&editor)
            .is_some_and(|at| t[at..].contains(";redraw") && has_input_mark(&t[at..]))
    });
    let text = t.text();
    let keys = if text.contains(&format!("Keys={nonce};ps")) {
        &PS
    } else if text.contains(&format!("Keys={nonce};f")) {
        &FN
    } else {
        &CSI
    };
    t.quiet();

    // The job, then its lines while the prompt waits.
    let from = t.len();
    let mut parts = command_parts(keys, &job(case.shell, v.open_line)).into_iter();
    t.send(&parts.next().unwrap());
    for (i, part) in parts.enumerate() {
        let got = format!("633;P;Got={nonce};{}\x07", (i + 1) * PART);
        t.wait("acknowledged part", from, |t| t.contains(&got));
        t.send(&part);
    }
    t.wait("job's output", from, |t| t.contains("JOB2"));
    t.quiet();
    let what = format!("{} {v:?}", case.name);
    let user = case.prompt();
    let before = screen(&t.text());
    let shown = before
        .lines()
        .swap_remove(before.cursor_line(&before.lines()))
        .text;
    assert!(
        v.termwire_prompt || !shown.starts_with(user),
        "{what}: the prompt is under the output already: {before:?}"
    );

    let from = t.len();
    t.send(keys.redraw);
    t.wait("prompt drawn again", from, |t| {
        t.find("133;P;k=i")
            .is_some_and(|at| has_input_mark(&t[at..]))
    });
    t.quiet();
    let after = screen(&t.text());
    drop(t);

    // The lines (the first one after the prompt it came at), the last ones of them.
    let lines = after.lines();
    let line = |s: &str| lines.iter().rposition(|l| l.text.ends_with(s));
    let (Some(job1), Some(job2)) = (line("JOB1"), line("JOB2")) else {
        panic!("{what}: the job's lines are gone: {after:?}");
    };
    assert_eq!(job1 + 1, job2, "{what}: {after:?}");
    // Under them: the prompt (Termwire's has two empty rows over the line typed on, a long one
    // wraps), and nothing else.
    let at = after.cursor_line(&lines);
    let gap = if v.termwire_prompt { 2 } else { 0 };
    assert!(
        at > job2 + gap,
        "{what}: the prompt is not under the job's lines: {after:?}"
    );
    assert!(
        lines[job2 + 1..at].iter().all(|l| l.text.is_empty()),
        "{what}: {after:?}"
    );
    let shown = &lines[at].text;
    if v.termwire_prompt {
        assert!(shown.is_empty(), "{what}: {after:?}");
    } else {
        assert!(shown.starts_with(user), "{what}: {after:?}");
    }
}

/// The screen as a terminal would show what the shell (or ConPTY) wrote: enough of VT for what
/// the shells and ConPTY write.
#[derive(Debug)]
struct Screen {
    rows: Vec<String>,
    /// Rows the terminal wrapped the one before onto.
    continued: Vec<bool>,
    /// The cursor's row.
    y: usize,
}

/// A line on the screen, over the rows the terminal wrapped it onto.
struct Line {
    text: String,
    last: usize,
}

impl Screen {
    /// Which of `lines` the cursor is on.
    fn cursor_line(&self, lines: &[Line]) -> usize {
        lines
            .iter()
            .position(|l| l.last >= self.y)
            .unwrap_or(lines.len() - 1)
    }

    fn lines(&self) -> Vec<Line> {
        let mut out: Vec<Line> = Vec::new();
        for (y, row) in self.rows.iter().enumerate() {
            match out.last_mut() {
                Some(line) if self.continued[y] => {
                    // The row before was full: its blank cells at the end were not trimmed off.
                    line.text = format!("{:<w$}{row}", line.text, w = usize::from(COLS));
                    line.last = y;
                }
                _ => out.push(Line {
                    text: row.clone(),
                    last: y,
                }),
            }
        }
        out
    }
}

fn screen(data: &str) -> Screen {
    let mut vt = Vt::new(usize::from(COLS), usize::from(ROWS));
    let chars: Vec<char> = data.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        i += 1;
        match c {
            '\x1b' => i = vt.escape(&chars, i),
            '\r' => {
                vt.col = 0;
                vt.wrap = false;
            }
            '\n' => {
                vt.wrap = false;
                vt.line_feed();
            }
            '\x08' => vt.col = vt.col.saturating_sub(1),
            '\t' => vt.col = ((vt.col / 8 + 1) * 8).min(vt.width - 1),
            c if c >= ' ' => vt.print(c),
            _ => {}
        }
    }
    Screen {
        rows: vt
            .grid
            .into_iter()
            .map(|r| r.into_iter().collect::<String>().trim_end().to_owned())
            .collect(),
        continued: vt.continued,
        y: vt.row,
    }
}

/// A terminal as far as the shells use it to draw the prompt and the line.
struct Vt {
    grid: Vec<Vec<char>>,
    /// Rows the terminal wrapped the one before onto.
    continued: Vec<bool>,
    width: usize,
    col: usize,
    row: usize,
    saved: (usize, usize),
    /// The last column was written: the next character goes to the next row.
    wrap: bool,
}

impl Vt {
    fn new(width: usize, height: usize) -> Self {
        Self {
            grid: vec![vec![' '; width]; height],
            continued: vec![false; height],
            width,
            col: 0,
            row: 0,
            saved: (0, 0),
            wrap: false,
        }
    }

    fn height(&self) -> usize {
        self.grid.len()
    }

    fn scroll(&mut self) {
        self.grid.remove(0);
        self.grid.push(vec![' '; self.width]);
        self.continued.remove(0);
        self.continued.push(false);
    }

    fn line_feed(&mut self) {
        if self.row + 1 == self.height() {
            self.scroll();
        } else {
            self.row += 1;
        }
    }

    fn print(&mut self, c: char) {
        if self.wrap {
            self.col = 0;
            self.line_feed();
            self.continued[self.row] = true;
            self.wrap = false;
        }
        self.grid[self.row][self.col] = c;
        if self.col + 1 == self.width {
            self.wrap = true;
        } else {
            self.col += 1;
        }
    }

    /// Blanks columns `cols` of the cursor's row.
    fn blank(&mut self, cols: std::ops::Range<usize>) {
        let end = cols.end.min(self.width);
        self.grid[self.row][cols.start.min(end)..end].fill(' ');
    }

    /// The escape sequence after an ESC at `at - 1`: returns where what follows it starts.
    fn escape(&mut self, chars: &[char], at: usize) -> usize {
        match chars.get(at) {
            Some('[') => {
                let start = at + 1;
                let end = chars[start..]
                    .iter()
                    .position(|c| ('@'..='~').contains(c))
                    .map_or(chars.len(), |n| start + n);
                let params: String = chars[start..end].iter().collect();
                if !params.starts_with(['?', '>', '=']) {
                    let fin = chars.get(end).copied().unwrap_or(' ');
                    let nums: Vec<usize> =
                        params.split(';').map(|p| p.parse().unwrap_or(0)).collect();
                    self.csi(fin, &nums);
                }
                end + 1
            }
            Some(']') => {
                // OSC, up to BEL or ST.
                let mut end = at + 1;
                while end < chars.len()
                    && chars[end] != '\x07'
                    && !(chars[end] == '\x1b' && chars.get(end + 1) == Some(&'\\'))
                {
                    end += 1;
                }
                if chars.get(end) == Some(&'\x07') {
                    end + 1
                } else {
                    end + 2
                }
            }
            Some('7') => {
                self.saved = (self.col, self.row);
                at + 1
            }
            Some('8') => {
                (self.col, self.row) = self.saved;
                at + 1
            }
            Some('(' | ')') => at + 2,
            Some(_) => at + 1,
            None => at,
        }
    }

    fn csi(&mut self, fin: char, nums: &[usize]) {
        // The parameter `k`, or `default` where it is left out or 0.
        let arg = |k: usize, default: usize| match nums.get(k) {
            Some(&v) if v > 0 => v,
            _ => default,
        };
        let (last_col, last_row) = (self.width - 1, self.height() - 1);
        self.wrap = false;
        match fin {
            'A' => self.row = self.row.saturating_sub(arg(0, 1)),
            'B' => self.row = (self.row + arg(0, 1)).min(last_row),
            'C' => self.col = (self.col + arg(0, 1)).min(last_col),
            'D' => self.col = self.col.saturating_sub(arg(0, 1)),
            'E' => (self.col, self.row) = (0, (self.row + arg(0, 1)).min(last_row)),
            'F' => (self.col, self.row) = (0, self.row.saturating_sub(arg(0, 1))),
            'G' | '`' => self.col = (arg(0, 1) - 1).min(last_col),
            'd' => self.row = (arg(0, 1) - 1).min(last_row),
            'H' | 'f' => {
                self.row = (arg(0, 1) - 1).min(last_row);
                self.col = (arg(1, 1) - 1).min(last_col);
            }
            'K' => match nums.first().copied().unwrap_or(0) {
                1 => self.blank(0..self.col + 1),
                2 => self.blank(0..self.width),
                _ => self.blank(self.col..self.width),
            },
            'J' => match nums.first().copied().unwrap_or(0) {
                0 => {
                    self.blank(self.col..self.width);
                    self.grid
                        .iter_mut()
                        .skip(self.row + 1)
                        .for_each(|r| r.fill(' '));
                }
                1 => {
                    self.grid
                        .iter_mut()
                        .take(self.row)
                        .for_each(|r| r.fill(' '));
                    self.blank(0..self.col + 1);
                }
                _ => self.grid.iter_mut().for_each(|r| r.fill(' ')),
            },
            'X' => self.blank(self.col..self.col + arg(0, 1)),
            'S' => {
                for _ in 0..arg(0, 1) {
                    self.scroll();
                }
            }
            _ => {}
        }
    }
}
