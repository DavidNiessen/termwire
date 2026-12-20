// SPDX-License-Identifier: GPL-3.0-or-later
//! Background blocks: a command line that ends in `&` runs in a hidden shell of its own, which
//! Termwire starts next to the terminal's (on the same computer, the same SSH connection, the
//! same session host), instead of as a job of the terminal's shell.
//!
//! When the shell is about to run a line, the integration script looks for commands sent to the
//! background (`pnpm dev &`, `a & b &`, `cd web && npm start &`: an `&` that ends a command of
//! the line itself, not one inside a loop or a function). It runs the rest of the line as
//! usual, and for each of those:
//!
//! 1. creates a private folder ([`FOLDER_PREFIX`], `mktemp -d`, mode `0700`) and writes a
//!    *runner* there ([`RUNNER`], [`RUNNER_PS1`] for PowerShell): a script in the shell's own
//!    language that restores the shell's context as it is at that moment (working directory,
//!    environment, unexported variables, functions, aliases and options), deletes the folder,
//!    reports that it starts the command ([`READY`]), runs the command and exits with its
//!    status;
//! 2. asks Termwire, as `tw` does (see [`crate::control`], with the session's key), to run
//!    that runner: `bg <shell> <program> <runner> <cwd> <command>` ([`Background`]);
//! 3. waits for the answer. When Termwire cannot start the hidden shell, the command runs as a
//!    job of the shell after all, as in any terminal.
//!
//! The scripts do this only with [`BG_VAR`] set, which Termwire sets where it can start hidden
//! shells. The history and the command block show the line as typed.
//!
//! Termwire starts `program` with the arguments of [`Background::argv`] in a pseudo-terminal of
//! its own (the hidden terminal), shows what it writes in the block's pinned row, interrupts it
//! with Ctrl+C written to that terminal and force quits it by killing its processes, all of
//! them. The runner's first report ([`READY`], with the session's nonce and its process id) is
//! taken out of the output; the command's output comes after it, so it cannot forge one.

use crate::scripts::Shell;

/// Set (to `1`) where Termwire starts hidden shells for background blocks: the scripts send a
/// line's commands that end in `&` there.
pub const BG_VAR: &str = "TERMWIRE_BG";
/// The start of the name of a runner's folder; 6 to 32 letters and digits follow.
pub const FOLDER_PREFIX: &str = "termwire-bg-";
/// The runner of bash, zsh and fish in its folder.
pub const RUNNER: &str = "r";
/// The runner of PowerShell in its folder.
pub const RUNNER_PS1: &str = "r.ps1";
/// The `OSC 633 ; P` report a runner starts its command with:
/// `BgReady=<nonce>;<process id>`.
pub const READY: &str = "BgReady";
/// The `tw` command that asks for a hidden shell (not listed in `tw help`).
pub const COMMAND: &str = "bg";
/// The longest command line shown for a background block.
pub const MAX_COMMAND_BYTES: usize = 4096;

/// A request for a hidden shell (`bg <shell> <program> <runner> <cwd> <command>`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Background {
    pub shell: Shell,
    /// The shell's program: an absolute path or a name on `PATH`.
    pub program: String,
    /// The runner (see the [module docs](self)), checked with [`runner_folder`].
    pub runner: String,
    /// The working directory, as the shell reported it (for the pinned row; the runner goes
    /// there itself).
    pub cwd: String,
    /// The command as typed, without its `&`.
    pub command: String,
}

/// Why a request for a hidden shell is not taken.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Invalid(pub &'static str);

impl std::fmt::Display for Invalid {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(self.0)
    }
}

impl std::error::Error for Invalid {}

impl Background {
    /// Reads the arguments after [`COMMAND`].
    ///
    /// # Errors
    ///
    /// When one is missing or invalid, or there are more.
    pub fn parse(args: &[String]) -> Result<Self, Invalid> {
        let [shell, program, runner, cwd, command] = args else {
            return Err(Invalid("a background request has five arguments"));
        };
        let shell = match shell.as_str() {
            "bash" => Shell::Bash,
            "zsh" => Shell::Zsh,
            "fish" => Shell::Fish,
            "powershell" | "pwsh" => Shell::PowerShell,
            _ => return Err(Invalid("unknown shell")),
        };
        let bad = |s: &str| s.chars().any(char::is_control);
        if program.trim().is_empty()
            || program.len() > crate::control::MAX_PATH_BYTES
            || bad(program)
        {
            return Err(Invalid("invalid program"));
        }
        if runner_folder(shell, runner).is_none() {
            return Err(Invalid("invalid runner"));
        }
        if cwd.len() > crate::control::MAX_PATH_BYTES || bad(cwd) {
            return Err(Invalid("invalid folder"));
        }
        if command.trim().is_empty() || command.len() > MAX_COMMAND_BYTES {
            return Err(Invalid("invalid command"));
        }
        Ok(Self {
            shell,
            program: program.clone(),
            runner: runner.clone(),
            cwd: cwd.clone(),
            command: command.clone(),
        })
    }

    /// The program and arguments that start the hidden shell: the shell, without its startup
    /// files, running the runner.
    #[must_use]
    pub fn argv(&self) -> Vec<String> {
        let mut argv = vec![self.program.clone()];
        let args: &[&str] = match self.shell {
            Shell::Bash => &["--noprofile", "--norc"],
            Shell::Zsh => &["-f"],
            Shell::Fish => &["--no-config"],
            Shell::PowerShell => &[
                "-NoLogo",
                "-NoProfile",
                "-NonInteractive",
                "-ExecutionPolicy",
                "Bypass",
                "-File",
            ],
            Shell::Cmd => &[],
        };
        argv.extend(args.iter().map(|s| (*s).to_owned()));
        argv.push(self.runner.clone());
        argv
    }

    /// The folder of the runner (to delete when the hidden shell cannot be started).
    #[must_use]
    pub fn folder(&self) -> &str {
        runner_folder(self.shell, &self.runner).unwrap_or_default()
    }

    /// Whether the runner is a Windows path (`C:\…`): the hidden shell runs on Windows.
    #[must_use]
    pub fn on_windows(&self) -> bool {
        let b = self.runner.as_bytes();
        b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\'
    }
}

/// The folder of `runner` if it can be a runner of `shell`: an absolute path (`/…`, or `C:\…`)
/// without `..` that ends in a folder named [`FOLDER_PREFIX`] and 6 to 32 letters and digits,
/// and the runner's name ([`RUNNER`], or [`RUNNER_PS1`] for PowerShell).
#[must_use]
pub fn runner_folder(shell: Shell, runner: &str) -> Option<&str> {
    if runner.len() > crate::control::MAX_PATH_BYTES || runner.chars().any(char::is_control) {
        return None;
    }
    let b = runner.as_bytes();
    let windows = b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && b[2] == b'\\';
    if !(runner.starts_with('/') || windows) || crate::shell::is_unc_path(runner) {
        return None;
    }
    if runner.split(['/', '\\']).any(|p| p == "..") {
        return None;
    }
    let cut = runner.rfind(['/', '\\'])?;
    let (folder, name) = (&runner[..cut], &runner[cut + 1..]);
    let want = if shell == Shell::PowerShell {
        RUNNER_PS1
    } else {
        RUNNER
    };
    if name != want {
        return None;
    }
    let last = folder.rsplit(['/', '\\']).next()?;
    let rest = last.strip_prefix(FOLDER_PREFIX)?;
    ((6..=32).contains(&rest.len()) && rest.bytes().all(|c| c.is_ascii_alphanumeric()))
        .then_some(folder)
}

/// The most output held back while looking for the [`READY`] report: a runner whose context
/// does not restore cleanly may print errors first.
const MAX_HELD: usize = 64 * 1024;

/// Takes the runner's [`READY`] report out of a hidden shell's output (split anywhere), once.
/// What came before it is passed on as it is; after it, everything is.
#[derive(Debug)]
pub struct ReadyScanner {
    prefix: Vec<u8>,
    held: Vec<u8>,
    ready: Option<u32>,
}

impl ReadyScanner {
    /// For a session with `nonce`.
    #[must_use]
    pub fn new(nonce: &str) -> Self {
        Self {
            prefix: format!("\x1b]633;P;{READY}={nonce};").into_bytes(),
            held: Vec::new(),
            ready: None,
        }
    }

    /// The process id the runner reported, once it did.
    #[must_use]
    pub const fn ready(&self) -> Option<u32> {
        self.ready
    }

    /// What of `data` (and what was held back) is output.
    pub fn push(&mut self, data: &[u8]) -> Vec<u8> {
        if self.ready.is_some() {
            return data.to_vec();
        }
        self.held.extend_from_slice(data);
        if let Some(at) = find(&self.held, &self.prefix) {
            let rest = &self.held[at + self.prefix.len()..];
            let Some(end) = rest.iter().position(|&b| b == 0x07 || b == 0x1b) else {
                // The report is not through yet (unless it is not one).
                if rest.len() <= 16 {
                    return Vec::new();
                }
                return self.release();
            };
            // `ESC \` ends it as well as BEL; an ESC before anything else ends the sequence
            // without completing it (no report).
            let skip = match (rest[end], rest.get(end + 1)) {
                (0x07, _) => 1,
                (_, Some(b'\\')) => 2,
                (_, None) => return Vec::new(),
                (_, Some(_)) => {
                    // Output up to that ESC, which may start the report itself.
                    let cut = at + self.prefix.len() + end;
                    let mut out: Vec<u8> = self.held.drain(..cut).collect();
                    out.extend(self.push(&[]));
                    return out;
                }
            };
            let pid = std::str::from_utf8(&rest[..end])
                .ok()
                .and_then(|s| s.parse::<u32>().ok());
            let after = at + self.prefix.len() + end + skip;
            let mut out = self.held[..at].to_vec();
            out.extend_from_slice(self.held.get(after..).unwrap_or_default());
            self.held.clear();
            self.ready = Some(pid.unwrap_or(0));
            return out;
        }
        // Keep what may be the start of the report.
        let keep = partial_suffix(&self.held, &self.prefix);
        if self.held.len() > MAX_HELD {
            return self.release();
        }
        let cut = self.held.len() - keep;
        let out = self.held[..cut].to_vec();
        self.held.drain(..cut);
        out
    }

    fn release(&mut self) -> Vec<u8> {
        std::mem::take(&mut self.held)
    }
}

fn find(hay: &[u8], needle: &[u8]) -> Option<usize> {
    hay.windows(needle.len()).position(|w| w == needle)
}

/// How long the end of `hay` that is a start of `needle` is.
fn partial_suffix(hay: &[u8], needle: &[u8]) -> usize {
    (1..needle.len().min(hay.len() + 1))
        .rev()
        .find(|&n| hay.ends_with(&needle[..n]))
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn reads_a_request() {
        let b = Background::parse(&args(&[
            "bash",
            "/bin/bash",
            "/tmp/termwire-bg-abc123/r",
            "/home/me",
            "pnpm dev",
        ]))
        .unwrap();
        assert_eq!(b.shell, Shell::Bash);
        assert_eq!(b.folder(), "/tmp/termwire-bg-abc123");
        assert_eq!(
            b.argv(),
            args(&[
                "/bin/bash",
                "--noprofile",
                "--norc",
                "/tmp/termwire-bg-abc123/r"
            ])
        );
        assert!(!b.on_windows());
        let p = Background::parse(&args(&[
            "pwsh",
            "pwsh",
            r"C:\Users\me\AppData\Local\Temp\termwire-bg-abc123\r.ps1",
            r"C:\src",
            "npm run dev",
        ]))
        .unwrap();
        assert!(p.on_windows());
        assert_eq!(p.argv().last().unwrap(), &p.runner);
        assert!(p.argv().contains(&"-File".to_owned()));
    }

    #[test]
    fn refuses_other_runners() {
        let r = |shell, runner: &str| runner_folder(shell, runner).is_some();
        assert!(r(Shell::Zsh, "/tmp/termwire-bg-abcdef/r"));
        assert!(!r(Shell::Zsh, "/tmp/termwire-bg-abcdef/r.ps1"));
        assert!(!r(Shell::PowerShell, "/tmp/termwire-bg-abcdef/r"));
        assert!(!r(Shell::Bash, "/tmp/termwire-ctl-abcdef/r"));
        assert!(!r(Shell::Bash, "/tmp/termwire-bg-abc/r"));
        assert!(!r(Shell::Bash, "tmp/termwire-bg-abcdef/r"));
        assert!(!r(Shell::Bash, "/tmp/../termwire-bg-abcdef/r"));
        assert!(!r(Shell::Bash, "/tmp/termwire-bg-abc-def/r"));
        assert!(!r(Shell::Bash, "/tmp/termwire-bg-abcdef/r\n"));
        assert!(!r(Shell::Bash, r"\\server\share\termwire-bg-abcdef\r"));
        let five = |a: &[&str]| Background::parse(&args(a)).is_ok();
        assert!(!five(&[
            "sh",
            "/bin/sh",
            "/tmp/termwire-bg-abcdef/r",
            "/",
            "x"
        ]));
        assert!(!five(&[
            "bash",
            "/bin/bash",
            "/tmp/termwire-bg-abcdef/r",
            "/",
            " "
        ]));
        assert!(!five(&["bash", "", "/tmp/termwire-bg-abcdef/r", "/", "x"]));
        assert!(!five(&[
            "bash",
            "/bin/bash",
            "/tmp/termwire-bg-abcdef/r",
            "/"
        ]));
    }

    /// A session's secret, drawn for each run as Termwire draws one for each session.
    fn nonce() -> String {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        format!("n{}x{nanos}", std::process::id())
    }

    #[test]
    fn takes_the_ready_report_out_once() {
        let n = nonce();
        let mut s = ReadyScanner::new(&n);
        let all =
            format!("oops\r\n\x1b]633;P;BgReady={n};4242\x07hello \x1b]633;P;BgReady={n};1\x07");
        let mut out = Vec::new();
        for chunk in all.as_bytes().chunks(3) {
            out.extend(s.push(chunk));
        }
        assert_eq!(s.ready(), Some(4242));
        assert_eq!(
            out,
            format!("oops\r\nhello \x1b]633;P;BgReady={n};1\x07").as_bytes()
        );
    }

    #[test]
    fn the_report_ends_with_a_whole_string_terminator() {
        let n = nonce();
        // Split between ESC and `\`: nothing of the terminator is output.
        let mut s = ReadyScanner::new(&n);
        let mut out = s.push(format!("a\x1b]633;P;BgReady={n};7\x1b").as_bytes());
        assert_eq!(s.ready(), None);
        out.extend(s.push(b"\\b"));
        assert_eq!(s.ready(), Some(7));
        assert_eq!(out, b"ab");
        // An ESC before anything else ends the sequence: no report, all of it is output.
        let mut s = ReadyScanner::new(&n);
        let bad = format!("\x1b]633;P;BgReady={n};7\x1b[0mz");
        let mut out = s.push(bad.as_bytes());
        assert_eq!(s.ready(), None);
        // A whole report after it is still taken out.
        out.extend(s.push(format!("\x1b]633;P;BgReady={n};8\x07").as_bytes()));
        assert_eq!(s.ready(), Some(8));
        assert_eq!(out, bad.as_bytes());
    }

    #[test]
    fn passes_on_what_is_no_report() {
        let mut s = ReadyScanner::new(&nonce());
        let mut out = s.push(b"a\x1b]633;P;Bg");
        out.extend(s.push(b"Other=1\x07b"));
        assert_eq!(out, b"a\x1b]633;P;BgOther=1\x07b");
        assert_eq!(s.ready(), None);
        // A report with another nonce is output.
        let mut out = s.push(b"\x1b]633;P;BgReady=other;1\x07");
        out.extend(s.push(b"x"));
        assert_eq!(out, b"\x1b]633;P;BgReady=other;1\x07x");
    }
}
