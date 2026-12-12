// SPDX-License-Identifier: GPL-3.0-or-later
//! Commands sent to the background (`cmd &`) in fish and PowerShell run in hidden shells that
//! Termwire starts next to the terminal's (see `background.rs`), with `TERMWIRE_BG=1` and the
//! session's control key.
//!
//! Each installed shell runs with its integration script in a pseudo-terminal (ConPTY on
//! Windows: PowerShell 7 and Windows PowerShell), and the test plays Termwire: it waits for the
//! shell's `TermwireCtl` report, reads and checks the request (`bg <shell> <program> <runner>
//! <cwd> <command>`), deletes it, starts the runner as the app does (in a pseudo-terminal of its
//! own, with the test's environment) and answers. The hidden shell reports that it starts the
//! command (`BgReady`), and what it prints shows the context it restored: the folder the line
//! went to before the command, variables (exported or not, lists, a hashtable), a function, an
//! alias, a module's function, and a variable the shell had removed is gone. The line runs where
//! Termwire sends it (`TERMWIRE_EDITOR=1`) and with the shell's own Enter, and the shell reports
//! and keeps the line as typed. Which parts of a line go (only those of the line itself, by the
//! shell's own rules) and what still runs in the terminal is checked without starting hidden
//! shells; when Termwire refuses, the shell says so and runs the part as a job.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::io::Read as _;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use common::{COLS, CSI, FN, Keys, PART, PS, ROWS, command_parts, has_input_mark, nonce, on_path};
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use term_intel::background::{Background, ReadyScanner, runner_folder};
use term_intel::control::{self, Command};
use term_intel::scripts::{Control, EDITOR_VAR, Shell, local_launch_with};

/// Set in the environment the shells start with; the user's shell removes it, so the hidden
/// shell (which starts with Termwire's environment, where it is) must not have it.
const GONE: &str = "TW_TEST_GONE";

/// A shell to try: fish (not on Windows), PowerShell 7, and Windows PowerShell on Windows.
struct Case {
    name: &'static str,
    shell: Shell,
    program: PathBuf,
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
    if !cfg!(windows) {
        add(
            "fish",
            Shell::Fish,
            on_path("fish").filter(|f| fish_routes(f)),
        );
    }
    add("pwsh", Shell::PowerShell, on_path("pwsh"));
    if cfg!(windows) {
        add("powershell", Shell::PowerShell, on_path("powershell"));
    }
    out
}

/// fish 3.3 and later (`--no-config`) sends commands to hidden shells.
fn fish_routes(fish: &Path) -> bool {
    let Ok(out) = std::process::Command::new(fish).arg("--version").output() else {
        return false;
    };
    let text = String::from_utf8_lossy(&out.stdout);
    let version = text.rsplit(' ').next().unwrap_or_default().trim();
    let mut parts = version.split('.').map(|p| p.parse::<u32>().unwrap_or(0));
    (parts.next().unwrap_or(0), parts.next().unwrap_or(0)) >= (3, 3)
}

/// A control key for this run (never a literal: see `control::valid_key`).
fn random_key() -> String {
    use std::fmt::Write as _;
    use std::hash::{BuildHasher as _, Hasher as _};
    let mut key = String::new();
    while key.len() < 48 {
        let mut h = std::collections::hash_map::RandomState::new().build_hasher();
        h.write_usize(key.len());
        h.write_u128(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos(),
        );
        write!(key, "{:016x}", h.finish()).unwrap();
    }
    assert!(control::valid_key(&key));
    key
}

/// A program in a pseudo-terminal: what it wrote so far (read on a thread of its own), and its
/// keyboard. Answers what a terminal answers (where the cursor is, what it is).
struct Pty {
    out: Arc<Mutex<Vec<u8>>>,
    writer: Box<dyn std::io::Write + Send>,
    answered: usize,
    child: Box<dyn Child + Send + Sync>,
    _master: Box<dyn MasterPty + Send>,
}

impl Drop for Pty {
    fn drop(&mut self) {
        let _ = self.child.kill();
    }
}

impl Pty {
    fn spawn(cmd: CommandBuilder) -> Self {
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
        }
    }

    fn bytes(&self) -> Vec<u8> {
        self.out.lock().unwrap().clone()
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.bytes()).into_owned()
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
        let limit = Duration::from_secs(40);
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

    /// The exit code, once the program ended (within a while).
    fn exit_code(&mut self) -> u32 {
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            self.answer();
            if let Some(status) = self.child.try_wait().unwrap() {
                return status.exit_code();
            }
            assert!(Instant::now() < end, "it did not end: {:?}", self.text());
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

/// The user's shell, with what Termwire set up around it.
struct Session {
    pty: Pty,
    shell: Shell,
    nonce: String,
    key: String,
    /// Its home, the folder it starts in.
    home: PathBuf,
    tmp: PathBuf,
    /// Termwire edits the line (else the shell's own Enter runs it).
    editor: bool,
    keys: &'static Keys,
    /// Where the requests seen so far end in the output.
    seen: usize,
}

impl Drop for Session {
    fn drop(&mut self) {
        let _ = self.pty.child.kill();
        let _ = std::fs::remove_dir_all(&self.tmp);
    }
}

/// The environment a shell (the user's or a hidden one) starts with: the test's, as the app's.
fn base_env(cmd: &mut CommandBuilder, home: &Path) {
    cmd.env("TERM", "xterm-256color");
    cmd.env("HOME", home);
    cmd.env("XDG_CONFIG_HOME", home.join(".config"));
    cmd.env("XDG_DATA_HOME", home.join(".local/share"));
    cmd.env(GONE, "1");
}

fn start(case: &Case, editor: bool, background: bool, tag: &str) -> Session {
    let tmp = std::env::temp_dir().join(format!(
        "termwire-bgtest-{}-{}-{tag}",
        std::process::id(),
        case.name
    ));
    let _ = std::fs::remove_dir_all(&tmp);
    let (home, dir) = (tmp.join("home"), tmp.join("launch"));
    std::fs::create_dir_all(home.join("sub")).unwrap();
    std::fs::create_dir_all(&dir).unwrap();
    if case.shell == Shell::Fish {
        let config = home.join(".config/fish/config.fish");
        std::fs::create_dir_all(config.parent().unwrap()).unwrap();
        std::fs::write(&config, "function fish_prompt; echo -n 'PROMPT> '; end\n").unwrap();
    } else {
        std::fs::write(
            home.join("twmod.psm1"),
            "function Get-TwMod { 'mod:ok' }\nExport-ModuleMember -Function Get-TwMod\n",
        )
        .unwrap();
    }
    let nonce = nonce();
    let key = random_key();
    let launch = local_launch_with(
        case.shell,
        &dir,
        None,
        &nonce,
        Some(Control {
            key: &key,
            terminal: "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b",
            link_key: None,
            background,
        }),
    );
    for (path, body) in &launch.files {
        std::fs::write(path, body).unwrap();
    }
    let mut cmd = CommandBuilder::new(&case.program);
    cmd.args(&launch.args);
    for (k, v) in &launch.env {
        cmd.env(k, v);
    }
    if editor {
        cmd.env(EDITOR_VAR, "1");
    }
    base_env(&mut cmd, &home);
    cmd.cwd(&home);
    let mut pty = Pty::spawn(cmd);
    // The first prompt (and with it, the keys it binds).
    pty.wait("prompt", 0, has_input_mark);
    let text = pty.text();
    let keys = if text.contains(&format!("Keys={nonce};ps")) || case.shell == Shell::PowerShell {
        &PS
    } else if text.contains(&format!("Keys={nonce};f")) {
        &FN
    } else {
        &CSI
    };
    if editor {
        pty.wait("editor", 0, |t| {
            t.contains(&format!("633;P;Editor={nonce}"))
        });
    }
    Session {
        pty,
        shell: case.shell,
        nonce,
        key,
        home,
        tmp,
        editor,
        keys,
        seen: 0,
    }
}

impl Session {
    /// Runs `line` as the user would (Termwire sends it, or it is typed and Enter pressed), and
    /// returns where its output starts.
    fn type_line(&mut self, line: &str) -> usize {
        // What the prompt drew settles first (PowerShell asks where the cursor is).
        std::thread::sleep(Duration::from_millis(200));
        self.pty.answer();
        let from = self.pty.len();
        if self.editor {
            let mut parts = command_parts(self.keys, line).into_iter();
            self.pty.send(&parts.next().unwrap());
            for (i, part) in parts.enumerate() {
                let got = format!("633;P;Got={};{}\x07", self.nonce, (i + 1) * PART);
                self.pty
                    .wait("acknowledged part", from, |t| t.contains(&got));
                self.pty.send(&part);
            }
        } else {
            self.pty.send(line);
            std::thread::sleep(Duration::from_millis(100));
            self.pty.send("\r");
        }
        from
    }

    /// The command line the shell reported (`OSC 633;E`) after `from`, once it did.
    fn reported(&mut self, from: usize) -> String {
        let nonce = self.nonce.clone();
        self.pty.wait("command line", from, |t| {
            t.find("\x1b]633;E;")
                .is_some_and(|at| t[at..].contains(&format!(";{nonce}\x07")))
        });
        let text = String::from_utf8_lossy(&self.pty.bytes()[from..]).into_owned();
        let at = text.find("\x1b]633;E;").unwrap() + 8;
        let end = at + text[at..].find(&format!(";{nonce}\x07")).unwrap();
        control::unescape_report(&text.as_bytes()[at..end])
    }

    /// Waits for the prompt after the command that started at `from`.
    fn prompt_after(&mut self, from: usize) {
        self.pty.wait("prompt after the command", from, |t| {
            t.find("\x1b]633;E;")
                .is_some_and(|at| has_input_mark(&t[at..]))
        });
    }

    /// The next request for a hidden shell, read (and deleted) as the app does.
    fn request(&mut self) -> (PathBuf, Background) {
        let marker = format!("\x1b]633;P;{}={};", control::REPORT, self.nonce);
        let from = self.seen;
        self.pty.wait("request", from, |t| {
            t.contains(&marker) && t[t.find(&marker).unwrap()..].contains('\x07')
        });
        let text = String::from_utf8_lossy(&self.pty.bytes()[from..]).into_owned();
        let at = text.find(&marker).unwrap() + marker.len();
        let end = at + text[at..].find('\x07').unwrap();
        self.seen = from + end;
        let dir = control::parse_dir(&control::unescape_report(&text.as_bytes()[at..end]))
            .expect("a request folder");
        let dir = PathBuf::from(dir);
        let q = dir.join(control::REQUEST_FILE);
        let args = control::parse_request(&std::fs::read(&q).unwrap(), &self.key).unwrap();
        std::fs::remove_file(&q).unwrap();
        let Command::Background(b) = control::parse_command(&args).unwrap() else {
            panic!("not a request for a hidden shell: {args:?}");
        };
        // The runner is in a private folder of its own.
        let folder = runner_folder(b.shell, &b.runner).expect("a runner");
        assert!(Path::new(&b.runner).is_file(), "no runner: {b:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = std::fs::metadata(folder).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700, "{folder}");
        }
        let _ = folder;
        (dir, b)
    }

    /// No request came from `from` on.
    fn no_request(&self, from: usize) {
        let text = String::from_utf8_lossy(&self.pty.bytes()[from..]).into_owned();
        assert!(
            !text.contains(&format!("633;P;{}=", control::REPORT)),
            "{:?}: a request came: {text:?}",
            self.shell
        );
    }
}

/// Answers a request: its exit status and message.
fn answer(dir: &Path, text: &str) {
    let tmp = dir.join(".x");
    std::fs::write(&tmp, text).unwrap();
    std::fs::rename(&tmp, dir.join(control::EXIT_FILE)).unwrap();
}

/// Starts the hidden shell of `b` as the app does, in a pseudo-terminal of its own, with the
/// environment the user's shell started with (`GONE` too).
fn run_hidden(b: &Background, home: &Path) -> Pty {
    let argv = b.argv();
    let mut cmd = CommandBuilder::new(&argv[0]);
    cmd.args(&argv[1..]);
    base_env(&mut cmd, home);
    cmd.cwd(std::env::temp_dir());
    Pty::spawn(cmd)
}

/// What the hidden shell printed after its `BgReady` report (which must come, with its process
/// id), once it ended, and its exit code.
fn hidden_output(mut pty: Pty, nonce: &str) -> (String, u32) {
    let code = pty.exit_code();
    // Its last output may still be on its way.
    std::thread::sleep(Duration::from_millis(300));
    let mut scanner = ReadyScanner::new(nonce);
    let out = scanner.push(&pty.bytes());
    assert!(
        scanner.ready().is_some_and(|pid| pid > 0),
        "no BgReady in {:?}",
        pty.text()
    );
    (term_intel::strip_ansi(&out), code)
}

fn plain(t: &Pty, from: usize) -> String {
    term_intel::strip_ansi(&t.bytes()[from..])
}

/// Whether `out` has a line that is `w` (output, not the line typed, which the prompt is
/// before), or an error record's line about it.
fn has_line(out: &str, w: &str) -> bool {
    out.split(['\r', '\n'])
        .map(str::trim)
        .any(|l| l == w || l.ends_with(&format!(": {w}")))
}

/// What the user's shell is set up with before the line: variables, a function, an alias (and
/// a module in PowerShell), and `GONE` removed.
fn setup_line(shell: Shell) -> &'static str {
    if shell == Shell::Fish {
        "set -gx MYEXP 'ex port'; set -g myglob 'g lob'; set -g mylist a 'b c' d; \
         function myfn; echo fn:$argv; end; alias myal 'echo al:'; set -e TW_TEST_GONE; \
         echo SETUP-DONE"
    } else {
        "$env:MYEXP = 'ex port'; $Global:myglob = 'g lob'; $Global:mylist = 'a', 'b c', 'd'; \
         $Global:myhash = @{ k = 'hv' }; function Global:myfn { \"fn:$args\" }; \
         Set-Alias -Name myal -Value myfn -Scope Global; Remove-Item Env:TW_TEST_GONE; \
         Import-Module ./twmod.psm1; 'SETUP-' + 'DONE'"
    }
}

/// The line with a part for the background, what that part is, and what the foreground prints.
fn context_line(shell: Shell) -> (&'static str, &'static str) {
    if shell == Shell::Fish {
        let bg = "begin; echo \"pwd=$PWD\"; echo \"exp=$MYEXP\"; echo \"glob=$myglob\"; \
                  echo \"list=\"(count $mylist)\"/$mylist[2]\"; echo \"gone=[$TW_TEST_GONE]\"; \
                  myfn x; myal y; echo BG-END; end";
        let line = "cd sub; echo FG-RAN; begin; echo \"pwd=$PWD\"; echo \"exp=$MYEXP\"; \
                    echo \"glob=$myglob\"; echo \"list=\"(count $mylist)\"/$mylist[2]\"; \
                    echo \"gone=[$TW_TEST_GONE]\"; myfn x; myal y; echo BG-END; end &";
        (line, bg)
    } else {
        let bg = "& { \"pwd=$((Get-Location).Path)\"; \"exp=$env:MYEXP\"; \"glob=$myglob\"; \
                  \"list=$($mylist.Count)/$($mylist[1])\"; \"hash=$($myhash.k)\"; \
                  \"gone=[$env:TW_TEST_GONE]\"; myfn x; myal y; Get-TwMod; 'BG-END' }";
        let line = "cd sub; 'FG-RAN'; & { \"pwd=$((Get-Location).Path)\"; \"exp=$env:MYEXP\"; \
                    \"glob=$myglob\"; \"list=$($mylist.Count)/$($mylist[1])\"; \
                    \"hash=$($myhash.k)\"; \"gone=[$env:TW_TEST_GONE]\"; myfn x; myal y; \
                    Get-TwMod; 'BG-END' } &";
        (line, bg)
    }
}

fn run_setup(s: &mut Session) {
    let from = s.type_line(setup_line(s.shell));
    s.prompt_after(from);
    let out = plain(&s.pty, from);
    assert!(out.contains("SETUP-DONE"), "{:?}: {out:?}", s.shell);
}

/// The history's last lines (the one asking included, where the shell has it already).
fn history_line(shell: Shell) -> &'static str {
    if shell == Shell::Fish {
        "for h in $history[1..3]; echo \"H:$h\"; end"
    } else {
        "\"H:$((Get-History -Count 1).CommandLine)\"; \
         \"H:$(@([Microsoft.PowerShell.PSConsoleReadLine]::GetHistoryItems())[-2].CommandLine)\""
    }
}

#[test]
fn a_background_part_runs_in_a_hidden_shell_with_the_context() {
    for case in &cases() {
        for editor in [true, false] {
            check_context(case, editor);
        }
    }
}

fn check_context(case: &Case, editor: bool) {
    let what = format!("{} editor={editor}", case.name);
    let mut s = start(case, editor, true, if editor { "ctx-e" } else { "ctx" });
    run_setup(&mut s);
    let (line, bg) = context_line(case.shell);
    let from = s.type_line(line);
    // The line as typed is what the shell reports.
    assert_eq!(s.reported(from), line, "{what}");
    s.seen = from;
    let (dir, b) = s.request();
    assert_eq!(b.shell, case.shell, "{what}");
    assert_eq!(b.command, bg, "{what}");
    // Where it runs: after the `cd` of the line.
    let sub = std::fs::canonicalize(s.home.join("sub")).unwrap();
    assert_eq!(std::fs::canonicalize(&b.cwd).unwrap(), sub, "{what}: {b:?}");
    assert!(Path::new(&b.program).is_absolute(), "{what}: {b:?}");
    let hidden = run_hidden(&b, &s.home);
    answer(&dir, "0\n");
    s.prompt_after(from);
    let fg = plain(&s.pty, from);
    assert!(has_line(&fg, "FG-RAN"), "{what}: {fg:?}");
    assert!(
        !has_line(&fg, "BG-END") && !fg.contains("termwire:"),
        "{what}: {fg:?}"
    );
    let (out, code) = hidden_output(hidden, &s.nonce);
    assert_eq!(code, 0, "{what}: {out:?}");
    // The runner deleted its folder.
    assert!(!Path::new(&b.folder()).exists(), "{what}");
    let mut want = vec![
        "exp=ex port".to_owned(),
        "glob=g lob".to_owned(),
        "list=3/b c".to_owned(),
        "gone=[]".to_owned(),
        "fn:x".to_owned(),
        "BG-END".to_owned(),
    ];
    if case.shell == Shell::Fish {
        want.push("al: y".to_owned());
    } else {
        want.extend(["hash=hv", "fn:y", "mod:ok"].map(str::to_owned));
    }
    let flat = out.replace(['\r', '\n'], " ");
    for w in &want {
        assert!(flat.contains(w.as_str()), "{what}: no {w:?} in {out:?}");
    }
    // The folder (the next line says `exp=`; a long one may be wrapped, and a link in it may
    // make it look different).
    let joined = out.replace(['\r', '\n'], "");
    let shown = joined
        .split("pwd=")
        .nth(1)
        .and_then(|r| r.split("exp=").next())
        .unwrap_or_default()
        .trim();
    assert_eq!(
        std::fs::canonicalize(shown).ok().as_ref(),
        Some(&sub),
        "{what}: {out:?}"
    );

    // The history has the line as typed (and not what ran instead).
    let from = s.type_line(history_line(case.shell));
    s.prompt_after(from);
    let hist = plain(&s.pty, from);
    let typed = format!("H:{line}");
    assert!(
        hist.replace(['\r', '\n'], "")
            .contains(&typed.replace(['\r', '\n'], "")),
        "{what}: {hist:?}"
    );
    assert!(
        !hist.contains("__sshc_bl") && !hist.contains("__VpBg"),
        "{what}: {hist:?}"
    );

    // The shell took the variables for hidden shells out of the environment (programs, and the
    // hidden shells, do not get them).
    let from = s.type_line(if case.shell == Shell::Fish {
        "echo \"vars=[$TERMWIRE_BG$TERMWIRE_CTL_KEY]\""
    } else {
        "\"vars=[$env:TERMWIRE_BG$env:TERMWIRE_CTL_KEY]\""
    });
    s.prompt_after(from);
    assert!(has_line(&plain(&s.pty, from), "vars=[]"), "{what}");

    // fish showed what ran instead on the prompt's row: it is shown again as typed there.
    if case.shell == Shell::Fish && !editor {
        let all = s.pty.text();
        assert!(
            all.contains(&format!("\x1b[A\r\x1b[JPROMPT> {line}")),
            "{what}: {all:?}"
        );
    }
}

/// A part whose hidden shell ends with an exit code: the code is the hidden shell's.
#[test]
fn the_hidden_shell_exits_with_the_commands_status() {
    for case in &cases() {
        let mut s = start(case, true, true, "exit");
        let cmd = match case.shell {
            Shell::PowerShell if cfg!(windows) => "cmd /c exit 3",
            _ => "sh -c 'exit 3'",
        };
        let from = s.type_line(&format!("{cmd} &"));
        s.seen = from;
        let (dir, b) = s.request();
        assert_eq!(b.command, cmd, "{}", case.name);
        let hidden = run_hidden(&b, &s.home);
        answer(&dir, "0\n");
        s.prompt_after(from);
        let (out, code) = hidden_output(hidden, &s.nonce);
        assert_eq!(code, 3, "{}: {out:?}", case.name);
    }
}

/// What a line sends to the background, and what still runs in the terminal.
struct Split {
    line: &'static str,
    /// The parts sent, in order.
    sent: &'static [&'static str],
    /// What the terminal shows (the parts not sent).
    shows: &'static [&'static str],
    /// What it does not show (what the parts sent print).
    not: &'static [&'static str],
}

fn splits(shell: Shell, pwsh7: bool) -> Vec<Split> {
    let s = |line, sent, shows, not| Split {
        line,
        sent,
        shows,
        not,
    };
    if shell == Shell::Fish {
        return vec![
            s("echo A1 & echo A2", &["echo A1"], &["A2"], &["A1"]),
            s(
                "echo B1 & echo B2 &",
                &["echo B1", "echo B2"],
                &[],
                &["B1", "B2"],
            ),
            s("true; echo C1 &", &["echo C1"], &[], &["C1"]),
            s("echo 'D & 1'", &[], &["D & 1"], &[]),
            s("echo \"D & 2\" \\& D3", &[], &["D & 2 & D3"], &[]),
            s("echo E1 2>&1 &", &["echo E1 2>&1"], &[], &["E1"]),
            s("echo F1 &>/dev/null; echo F2", &[], &["F2"], &["F1"]),
            s("echo G1&G2", &[], &["G1&G2"], &[]),
            s("begin; echo H1 &; end; wait", &[], &["H1"], &[]),
            s("for i in 1; echo I$i &; end; wait", &[], &["I1"], &[]),
            s("echo (echo J1 &)", &[], &["J1"], &[]),
            s(
                "begin; echo K1; end &",
                &["begin; echo K1; end"],
                &[],
                &["K1"],
            ),
            // fish sends `b` of `a && b &` to the background, after `a` ran here.
            s("echo L1 && echo L2 &", &["echo L2"], &["L1"], &["L2"]),
            s("false; or echo M1 &", &["echo M1"], &[], &["M1"]),
            s("echo N1 & # a comment &", &["echo N1"], &[], &["N1"]),
        ];
    }
    let mut out = vec![
        s("echo A1 & echo A2", &["echo A1"], &["A2"], &["A1"]),
        s(
            "echo B1 & echo B2 &",
            &["echo B1", "echo B2"],
            &[],
            &["B1", "B2"],
        ),
        s("$null; echo C1 &", &["echo C1"], &[], &["C1"]),
        s("echo 'D & 1'", &[], &["D & 1"], &[]),
        // The call operator is no background.
        s("& { 'E1' }", &[], &["E1"], &[]),
        s("echo F1 2>&1 &", &["echo F1 2>&1"], &[], &["F1"]),
        s("& { 'K1' } &", &["& { 'K1' }"], &[], &["K1"]),
    ];
    if pwsh7 {
        // `&` in a block stays PowerShell's (a job of this shell), and all of `a && b &` goes,
        // as PowerShell has it.
        out.push(s(
            "$null = foreach ($i in 1) { echo G1 & }; 'G2'",
            &[],
            &["G2"],
            &[],
        ));
        out.push(s(
            "'L0'; $true && echo L1 &",
            &["$true && echo L1"],
            &["L0"],
            &["L1"],
        ));
    } else {
        // Windows PowerShell 5.1 knows no `&` there: the line runs as typed (and fails).
        out.push(s(
            "foreach ($i in 1) { echo G1 & }; 'G2'",
            &[],
            &["AmpersandNotAllowed"],
            &["G2"],
        ));
    }
    out
}

#[test]
fn only_the_lines_own_parts_go_to_the_background() {
    for case in &cases() {
        let mut s = start(case, true, true, "split");
        let pwsh7 = case.name == "pwsh";
        for split in splits(case.shell, pwsh7) {
            let what = format!("{}: {:?}", case.name, split.line);
            let from = s.type_line(split.line);
            assert_eq!(s.reported(from), split.line, "{what}");
            s.seen = from;
            for want in split.sent {
                let (dir, b) = s.request();
                assert_eq!(b.command, *want, "{what}");
                // Not started: the runner's folder goes as the app deletes it when it does not
                // start a hidden shell.
                answer(&dir, "0\n");
                let _ = std::fs::remove_dir_all(b.folder());
            }
            s.prompt_after(from);
            // Let late output (a job's) come.
            std::thread::sleep(Duration::from_millis(300));
            s.pty.answer();
            let end = s.pty.len();
            let requests = String::from_utf8_lossy(&s.pty.bytes()[from..end])
                .matches(&format!("633;P;{}=", control::REPORT))
                .count();
            assert_eq!(requests, split.sent.len(), "{what}");
            let out = plain(&s.pty, from);
            for w in split.shows {
                assert!(has_line(&out, w), "{what}: no {w:?} in {out:?}");
            }
            for w in split.not {
                assert!(!has_line(&out, w), "{what}: {w:?} ran here: {out:?}");
            }
            s.seen = s.pty.len();
        }
    }
}

/// When Termwire does not start a hidden shell, the part runs as a job of the shell, with a
/// note why.
#[test]
fn a_refused_part_runs_as_a_job() {
    for case in &cases() {
        let mut s = start(case, true, true, "refused");
        let cmd = if case.shell == Shell::Fish {
            "echo JOB-RAN"
        } else {
            "'JOB-RAN'"
        };
        let from = s.type_line(&format!("{cmd} &"));
        s.seen = from;
        let (dir, b) = s.request();
        answer(&dir, "1\nnope\n");
        s.prompt_after(from);
        let out = plain(&s.pty, from);
        assert!(
            out.contains("termwire: could not start a hidden shell (nope); running it as a job"),
            "{}: {out:?}",
            case.name
        );
        // Its runner is gone.
        assert!(!Path::new(b.folder()).exists(), "{}", case.name);
        if case.shell == Shell::Fish {
            s.pty
                .wait("the job's output", from, |t| t.contains("JOB-RAN"));
        } else {
            // PowerShell shows the job it started.
            assert!(out.contains("BackgroundJob"), "{}: {out:?}", case.name);
        }
    }
}

/// Without hidden shells (no TERMWIRE_BG), `&` is the shell's own.
#[test]
fn without_hidden_shells_the_shell_runs_its_jobs() {
    for case in &cases() {
        let mut s = start(case, true, false, "nobg");
        let cmd = if case.shell == Shell::Fish {
            "echo JOB-RAN &"
        } else {
            "'JOB-RAN' &"
        };
        let from = s.type_line(cmd);
        s.prompt_after(from);
        std::thread::sleep(Duration::from_millis(300));
        s.pty.answer();
        s.no_request(from);
        if case.shell == Shell::Fish {
            s.pty
                .wait("the job's output", from, |t| t.contains("JOB-RAN"));
        } else {
            let out = plain(&s.pty, from);
            assert!(out.contains("BackgroundJob"), "{}: {out:?}", case.name);
        }
    }
}
