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

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use term_intel::scripts::{EDITOR_VAR, PROMPT_VAR, Shell, local_launch};

const COLS: u16 = 80;
const ROWS: u16 = 30;

/// The keys of a set the scripts report (`OSC 633;P;Keys=<nonce>;<set>`), as `integrationKeys.ts`
/// in the app has them.
struct Keys {
    clear: &'static str,
    accept: &'static str,
    redraw: &'static str,
    /// The command goes as data keys (PowerShell).
    put: bool,
}

const CSI: Keys = Keys {
    clear: "\x1b[2430~",
    accept: "\x1b[2432~",
    redraw: "\x1b[2431~",
    put: false,
};
const FN: Keys = Keys {
    clear: "\x1b[21;8~",
    accept: "\x1b[24;8~",
    redraw: "\x1b[18;8~",
    put: false,
};
const PS: Keys = Keys { put: true, ..FN };

/// Data keys for half bytes 0 to 15: Ctrl+Alt+F5 to F12, then Alt+Shift+F5 to F12.
fn data_key(n: u8) -> String {
    const CODES: [u8; 8] = [15, 17, 18, 19, 20, 21, 23, 24];
    let (code, m) = if n < 8 {
        (CODES[usize::from(n)], 7)
    } else {
        (CODES[usize::from(n - 8)], 4)
    };
    format!("\x1b[{code};{m}~")
}

/// What runs `text` in the shell, in the parts to send (see `commandParts` in the app): as
/// typed, or as data keys in parts of 128, each once the shell acknowledged the one before.
fn command_parts(keys: &Keys, text: &str) -> Vec<String> {
    if !keys.put {
        return vec![format!("{}{text}{}", keys.clear, keys.accept)];
    }
    let bytes = text.as_bytes();
    let len = u32::try_from(bytes.len()).unwrap();
    let mut nibbles: Vec<u8> = (0..8).map(|i| ((len >> (28 - 4 * i)) & 15) as u8).collect();
    for b in bytes {
        nibbles.push(b >> 4);
        nibbles.push(b & 15);
    }
    let mut parts: Vec<String> = nibbles
        .chunks(PART)
        .map(|c| c.iter().copied().map(data_key).collect())
        .collect();
    parts[0] = format!("{}{}", keys.clear, parts[0]);
    if nibbles.len().is_multiple_of(PART) {
        parts.push(keys.accept.to_owned());
    } else {
        parts.last_mut().unwrap().push_str(keys.accept);
    }
    parts
}

/// Data keys in a part (`PUT_PART` in the app).
const PART: usize = 128;

/// A shell to try.
struct Case {
    name: &'static str,
    shell: Shell,
    program: PathBuf,
}

impl Case {
    /// How the user's prompt starts.
    fn prompt(&self) -> &'static str {
        if self.shell == Shell::PowerShell {
            "PS "
        } else {
            "PROMPT>"
        }
    }
}

/// How the prompt looks and how the job's output ends.
#[derive(Clone, Copy, Debug)]
struct Variant {
    /// Termwire's prompt (two empty rows for its chips, then the line typed on) instead of the
    /// user's (`PROMPT> `).
    termwire_prompt: bool,
    /// The job's last line has no line break.
    open_line: bool,
}

/// Each `program` on `PATH`, in its order.
fn all_on_path(program: &str) -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|dir| dir.join(program))
        .filter(|p| p.is_file() || p.with_extension("exe").is_file())
        .collect()
}

fn on_path(program: &str) -> Option<PathBuf> {
    all_on_path(program).into_iter().next()
}

/// The major and minor version of `bash`.
fn bash_version(bash: &Path) -> Option<(u32, u32)> {
    let out = std::process::Command::new(bash)
        .args(["-c", r#"echo "${BASH_VERSINFO[0]} ${BASH_VERSINFO[1]}""#])
        .output()
        .ok()
        .filter(|o| o.status.success())?;
    let text = String::from_utf8_lossy(&out.stdout);
    let mut parts = text.split_whitespace().map(str::parse::<u32>);
    Some((parts.next()?.ok()?, parts.next()?.ok()?))
}

/// The first bash on `PATH` that Termwire edits the line of (4.4 and later), or not.
fn bash(editing: bool) -> Option<PathBuf> {
    all_on_path("bash")
        .into_iter()
        .find(|b| bash_version(b).is_some_and(|v| (v >= (4, 4)) == editing))
}

fn cases() -> Vec<Case> {
    let mut out = Vec::new();
    let mut add = |name, shell, program: Option<PathBuf>| {
        if let Some(program) = program {
            out.push(Case {
                name,
                shell,
                program,
            });
        }
    };
    if cfg!(windows) {
        // Git Bash (not System32's bash.exe, which is WSL's).
        let git = PathBuf::from(r"C:\Program Files\Git\bin\bash.exe");
        add("git bash", Shell::Bash, git.is_file().then_some(git));
        add("pwsh", Shell::PowerShell, on_path("pwsh"));
        add("powershell", Shell::PowerShell, on_path("powershell"));
    } else {
        add("bash", Shell::Bash, bash(true));
        add("zsh", Shell::Zsh, on_path("zsh"));
        add("fish", Shell::Fish, on_path("fish"));
    }
    out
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

/// The user's startup file with a prompt of its own (`PROMPT> `), read before the script.
fn user_prompt(shell: Shell, home: &Path) {
    let (file, body) = match shell {
        Shell::Bash => (".profile", "PS1='PROMPT> '\n"),
        Shell::Zsh => {
            // Not the system's compinit, which asks about folders others can write to (as on
            // CI's runners) and takes the next key as the answer.
            std::fs::write(home.join(".zshenv"), "skip_global_compinit=1\n").unwrap();
            (".zshrc", "PROMPT='PROMPT> '\n")
        }
        Shell::Fish => (
            ".config/fish/config.fish",
            "function fish_prompt; echo -n 'PROMPT> '; end\n",
        ),
        _ => return,
    };
    let path = home.join(file);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(path, body).unwrap();
}

/// The shell in its pseudo-terminal: what it wrote so far (read on a thread of its own), and
/// its keyboard. Answers what a terminal answers (where the cursor is, what it is).
struct Term {
    out: Arc<Mutex<Vec<u8>>>,
    writer: Box<dyn std::io::Write + Send>,
    answered: usize,
    child: Box<dyn Child + Send + Sync>,
    /// Kept: the pseudo-terminal closes with it.
    _master: Box<dyn MasterPty + Send>,
    /// The shell's home and startup files.
    tmp: PathBuf,
}

impl Drop for Term {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = std::fs::remove_dir_all(&self.tmp);
    }
}

impl Term {
    fn text(&self) -> String {
        String::from_utf8_lossy(&self.out.lock().unwrap()).into_owned()
    }

    fn len(&self) -> usize {
        self.out.lock().unwrap().len()
    }

    fn send(&mut self, keys: &str) {
        self.writer.write_all(keys.as_bytes()).unwrap();
        self.writer.flush().unwrap();
    }

    /// Answers the queries that came since the last time.
    fn answer(&mut self) {
        let text = self.text();
        let new = &text[self.answered.min(text.len())..];
        let mut replies = String::new();
        for (at, _) in new.match_indices("\x1b[") {
            let q = &new[at..];
            if q.starts_with("\x1b[6n") {
                replies.push_str("\x1b[1;1R");
            } else if q.starts_with("\x1b[c") || q.starts_with("\x1b[0c") {
                replies.push_str("\x1b[?62;22c");
            }
        }
        self.answered = text.len();
        if !replies.is_empty() {
            self.send(&replies);
        }
    }

    /// Waits until `done` holds for what came from `from` (a byte offset) on.
    fn wait(&mut self, what: &str, from: usize, done: impl Fn(&str) -> bool) {
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            self.answer();
            let text = {
                let all = self.out.lock().unwrap();
                String::from_utf8_lossy(&all[from.min(all.len())..]).into_owned()
            };
            if done(&text) {
                return;
            }
            assert!(Instant::now() < end, "no {what} in {:?}", self.text());
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Waits until nothing came for a while (ConPTY paints in frames of its own).
    fn quiet(&mut self) {
        let mut last = self.len();
        loop {
            std::thread::sleep(Duration::from_millis(400));
            self.answer();
            let now = self.len();
            if now == last {
                return;
            }
            last = now;
        }
    }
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

/// The session's secret, as Termwire makes one for each session.
fn nonce() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("redraw{}x{nanos}", std::process::id())
}

/// Starts `case`'s shell with its integration (Termwire edits the line), with Termwire's prompt
/// or the user's, in a pseudo-terminal.
fn start(case: &Case, termwire_prompt: bool, nonce: &str, tag: &str) -> Term {
    let tmp = std::env::temp_dir().join(format!(
        "termwire-redraw-{}-{}-{tag}",
        std::process::id(),
        case.name.replace(' ', "-"),
    ));
    let (home, dir) = (tmp.join("home"), tmp.join("launch"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    user_prompt(case.shell, &home);
    let launch = local_launch(case.shell, &dir, None, nonce);
    for (path, body) in &launch.files {
        std::fs::write(path, body).unwrap();
    }
    let mut cmd = CommandBuilder::new(&case.program);
    cmd.args(&launch.args);
    for (k, v) in &launch.env {
        cmd.env(k, v);
    }
    cmd.env(EDITOR_VAR, "1");
    if termwire_prompt {
        cmd.env(PROMPT_VAR, "1");
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("HOME", &home);
    cmd.env("XDG_CONFIG_HOME", home.join(".config"));
    cmd.cwd(&home);

    let pair = native_pty_system()
        .openpty(PtySize {
            rows: ROWS,
            cols: COLS,
            pixel_width: 0,
            pixel_height: 0,
        })
        .unwrap();
    let child = pair.slave.spawn_command(cmd).unwrap();
    drop(pair.slave);
    let mut reader = pair.master.try_clone_reader().unwrap();
    let out = Arc::new(Mutex::new(Vec::new()));
    let sink = Arc::clone(&out);
    std::thread::spawn(move || {
        let mut buf = [0u8; 8192];
        while let Ok(n) = reader.read(&mut buf) {
            if n == 0 {
                break;
            }
            sink.lock().unwrap().extend_from_slice(&buf[..n]);
        }
    });
    Term {
        out,
        writer: pair.master.take_writer().unwrap(),
        answered: 0,
        child,
        _master: pair.master,
        tmp,
    }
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

fn has_input_mark(t: &str) -> bool {
    t.contains("\x1b]133;B") || t.contains("\x1b]633;B")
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
