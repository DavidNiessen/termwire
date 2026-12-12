// SPDX-License-Identifier: GPL-3.0-or-later
//! What the tests that run the installed shells with their integration scripts share: each shell
//! in a pseudo-terminal (ConPTY on Windows, which paints the screen itself, as in Termwire's
//! local terminals there), and the keys Termwire sends it.
#![allow(dead_code, clippy::unwrap_used, clippy::expect_used)]

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use term_intel::scripts::{Control, EDITOR_VAR, PROMPT_VAR, Shell, local_launch_with};

pub const COLS: u16 = 80;
pub const ROWS: u16 = 30;

/// The keys of a set the scripts report (`OSC 633;P;Keys=<nonce>;<set>`), as `integrationKeys.ts`
/// in the app has them.
pub struct Keys {
    pub clear: &'static str,
    pub accept: &'static str,
    pub redraw: &'static str,
    /// The command goes as data keys (PowerShell).
    pub put: bool,
    /// Its data keys are `ESC [2440~` to `ESC [2455~` (else [`data_key`]'s).
    pub csi_data: bool,
}

impl Keys {
    /// The data key for half byte `n`.
    pub fn data(&self, n: u8) -> String {
        if self.csi_data {
            format!("\x1b[{}~", 2440 + u16::from(n))
        } else {
            data_key(n)
        }
    }
}

pub const CSI: Keys = Keys {
    clear: "\x1b[2430~",
    accept: "\x1b[2432~",
    redraw: "\x1b[2431~",
    put: false,
    csi_data: true,
};
pub const FN: Keys = Keys {
    clear: "\x1b[21;8~",
    accept: "\x1b[24;8~",
    redraw: "\x1b[18;8~",
    put: false,
    csi_data: false,
};
pub const PS: Keys = Keys { put: true, ..FN };

/// Data keys for half bytes 0 to 15: Ctrl+Alt+F5 to F12, then Alt+Shift+F5 to F12.
pub fn data_key(n: u8) -> String {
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
pub fn command_parts(keys: &Keys, text: &str) -> Vec<String> {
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
pub const PART: usize = 128;

/// A shell to try.
pub struct Case {
    pub name: &'static str,
    pub shell: Shell,
    pub program: PathBuf,
}

impl Case {
    /// How the user's prompt starts.
    pub fn prompt(&self) -> &'static str {
        if self.shell == Shell::PowerShell {
            "PS "
        } else {
            "PROMPT>"
        }
    }
}

/// Each `program` on `PATH`, in its order.
pub fn all_on_path(program: &str) -> Vec<PathBuf> {
    let path = std::env::var_os("PATH").unwrap_or_default();
    std::env::split_paths(&path)
        .map(|dir| dir.join(program))
        .filter(|p| p.is_file() || p.with_extension("exe").is_file())
        .collect()
}

pub fn on_path(program: &str) -> Option<PathBuf> {
    all_on_path(program).into_iter().next()
}

/// The major and minor version of `bash`.
pub fn bash_version(bash: &Path) -> Option<(u32, u32)> {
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
pub fn bash(editing: bool) -> Option<PathBuf> {
    all_on_path("bash")
        .into_iter()
        .find(|b| bash_version(b).is_some_and(|v| (v >= (4, 4)) == editing))
}

pub fn cases() -> Vec<Case> {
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

/// The user's startup file with a prompt of its own (`PROMPT> `), read before the script.
pub fn user_prompt(shell: Shell, home: &Path) {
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
pub struct Term {
    out: Arc<Mutex<Vec<u8>>>,
    writer: Box<dyn std::io::Write + Send>,
    answered: usize,
    child: Box<dyn Child + Send + Sync>,
    /// Kept: the pseudo-terminal closes with it.
    _master: Box<dyn MasterPty + Send>,
    /// The shell's home and startup files (deleted with it).
    tmp: Option<PathBuf>,
}

impl Drop for Term {
    fn drop(&mut self) {
        let _ = self.child.kill();
        if let Some(tmp) = &self.tmp {
            let _ = std::fs::remove_dir_all(tmp);
        }
    }
}

impl Term {
    /// Starts `cmd` in a pseudo-terminal of its own; `tmp` is deleted with it.
    pub fn spawn(cmd: CommandBuilder, tmp: Option<PathBuf>) -> Self {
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
        Self {
            out,
            writer: pair.master.take_writer().unwrap(),
            answered: 0,
            child,
            _master: pair.master,
            tmp,
        }
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.out.lock().unwrap()).into_owned()
    }

    /// What came from `from` (a byte offset) on.
    pub fn since(&self, from: usize) -> String {
        let all = self.out.lock().unwrap();
        String::from_utf8_lossy(&all[from.min(all.len())..]).into_owned()
    }

    /// The bytes that came, as they came.
    pub fn bytes(&self) -> Vec<u8> {
        self.out.lock().unwrap().clone()
    }

    /// The shell's home (its working directory at the start).
    pub fn home(&self) -> PathBuf {
        self.tmp.as_ref().unwrap().join("home")
    }

    /// Whether the program ended (and how, if it did).
    pub fn exited(&mut self) -> Option<u32> {
        self.child
            .try_wait()
            .ok()
            .flatten()
            .map(|status| status.exit_code())
    }

    pub fn len(&self) -> usize {
        self.out.lock().unwrap().len()
    }

    pub fn send(&mut self, keys: &str) {
        self.writer.write_all(keys.as_bytes()).unwrap();
        self.writer.flush().unwrap();
    }

    /// Answers the queries that came since the last time.
    pub fn answer(&mut self) {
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
    pub fn wait(&mut self, what: &str, from: usize, done: impl Fn(&str) -> bool) {
        self.wait_up_to(Duration::from_secs(30), what, from, done);
    }

    /// [`Term::wait`], for at most `limit`.
    pub fn wait_up_to(
        &mut self,
        limit: Duration,
        what: &str,
        from: usize,
        done: impl Fn(&str) -> bool,
    ) {
        let end = Instant::now() + limit;
        loop {
            self.answer();
            let text = {
                let all = self.out.lock().unwrap();
                String::from_utf8_lossy(&all[from.min(all.len())..]).into_owned()
            };
            if done(&text) {
                return;
            }
            assert!(
                Instant::now() < end,
                "no {what} within {limit:?} in {:?}",
                self.text()
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Waits until nothing came for a while (ConPTY paints in frames of its own).
    pub fn quiet(&mut self) {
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

/// The session's secret, as Termwire makes one for each session.
pub fn nonce() -> String {
    let nanos = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_nanos();
    format!("shell{}x{nanos}", std::process::id())
}

/// Starts `case`'s shell with its integration (Termwire edits the line), with Termwire's prompt
/// or the user's, in a pseudo-terminal.
pub fn start(case: &Case, termwire_prompt: bool, nonce: &str, tag: &str) -> Term {
    start_with(
        case,
        &Launch {
            termwire_prompt,
            ..Launch::default()
        },
        nonce,
        tag,
    )
}

/// How a shell is started (see [`start_with`]).
pub struct Launch<'a> {
    pub termwire_prompt: bool,
    /// Termwire edits the line.
    pub editor: bool,
    /// Terminal control (`tw`), and hidden shells for background commands.
    pub control: Option<Control<'a>>,
    /// More environment variables.
    pub env: Vec<(&'a str, &'a str)>,
}

impl Default for Launch<'_> {
    fn default() -> Self {
        Self {
            termwire_prompt: false,
            editor: true,
            control: None,
            env: Vec::new(),
        }
    }
}

/// Starts `case`'s shell with its integration as `launch` says, in a pseudo-terminal.
pub fn start_with(case: &Case, launch: &Launch<'_>, nonce: &str, tag: &str) -> Term {
    let tmp = std::env::temp_dir().join(format!(
        "termwire-shell-{}-{}-{tag}",
        std::process::id(),
        case.name.replace(' ', "-"),
    ));
    let (home, dir) = (tmp.join("home"), tmp.join("launch"));
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    user_prompt(case.shell, &home);
    let files = local_launch_with(case.shell, &dir, None, nonce, launch.control);
    for (path, body) in &files.files {
        std::fs::write(path, body).unwrap();
    }
    let mut cmd = CommandBuilder::new(&case.program);
    cmd.args(&files.args);
    for (k, v) in &files.env {
        cmd.env(k, v);
    }
    if launch.editor {
        cmd.env(EDITOR_VAR, "1");
    }
    if launch.termwire_prompt {
        cmd.env(PROMPT_VAR, "1");
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("HOME", &home);
    cmd.env("XDG_CONFIG_HOME", home.join(".config"));
    for (k, v) in &launch.env {
        cmd.env(k, v);
    }
    cmd.cwd(&home);
    Term::spawn(cmd, Some(tmp))
}

pub fn has_input_mark(t: &str) -> bool {
    t.contains("\x1b]133;B") || t.contains("\x1b]633;B")
}
