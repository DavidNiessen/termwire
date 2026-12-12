// SPDX-License-Identifier: GPL-3.0-or-later
//! Background blocks in bash and zsh: each command of a line sent to the background (`cmd &`)
//! runs in a hidden shell that Termwire starts next to the user's (see `background.rs`).
//!
//! Each installed shell runs with its integration script in a pseudo-terminal (ConPTY on Windows,
//! for Git Bash), with a control key and hidden shells on. The test plays Termwire: it takes the
//! shell's `tw bg` request from its folder, checks it, starts the runner the way Termwire does
//! (`Background::argv`, in a pseudo-terminal of its own, with an environment of its own) and
//! answers. The hidden shell has the context of the user's shell as it was at that command's
//! turn in the line; the user's shell runs the rest of the line itself, and its history and its
//! command report keep the line as typed. Where Termwire cannot start a hidden shell, the
//! command runs as a job, as in any terminal.
#![allow(clippy::unwrap_used, clippy::expect_used)]

mod common;

use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use common::*;
use portable_pty::CommandBuilder;
use term_intel::background::{Background, ReadyScanner};
use term_intel::control::{self, Command};
use term_intel::scripts::{Control, Shell};
use term_intel::{ShellEvent, ShellIntegrationParser};

/// A variable that Termwire's environment has and the user's shell does not.
const GONE: &str = "TW_GONE";

/// How the test answers a request, as Termwire would.
#[derive(Clone, Copy, PartialEq, Eq)]
enum Answer {
    /// Starts the hidden shell.
    Run,
    /// Says it started one (and deletes the runner): for the requests only.
    Skip,
    /// Cannot start one.
    Refuse,
}

/// A request the shell made.
struct Request {
    bg: Background,
    /// The hidden shell (with [`Answer::Run`]).
    hidden: Option<Term>,
}

/// The shells that send commands to hidden shells.
fn shells() -> Vec<Case> {
    cases()
        .into_iter()
        .filter(|c| matches!(c.shell, Shell::Bash | Shell::Zsh))
        .collect()
}

/// A shell with a control key and hidden shells on, at its prompt.
struct Session {
    t: Term,
    key: String,
    nonce: String,
    editor: bool,
    what: String,
}

impl Session {
    fn open(case: &Case, editor: bool, tag: &str) -> Self {
        // Made at random for each run, as Termwire does.
        let key = format!("{}{}", nonce(), nonce());
        let nonce = nonce();
        let launch = Launch {
            editor,
            control: Some(Control {
                key: &key,
                terminal: "0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b",
                link_key: None,
                background: true,
            }),
            env: vec![(GONE, "from-termwire")],
            ..Launch::default()
        };
        let mut t = start_with(case, &launch, &nonce, tag);
        t.wait("prompt", 0, has_input_mark);
        t.quiet();
        let what = format!("{} ({})", case.name, if editor { "editor" } else { "keys" });
        let mut s = Self {
            t,
            key,
            nonce,
            editor,
            what,
        };
        if case.shell == Shell::Zsh {
            // Comments at the prompt, as most configurations of zsh have them.
            s.run("setopt interactivecomments", Answer::Run);
        }
        s
    }

    /// Runs `line` as Termwire runs a command (or as typed, a line at a time), answers the
    /// requests that come, and waits for the next prompt: what came meanwhile, and the
    /// requests.
    fn run(&mut self, line: &str, answer: Answer) -> (String, Vec<Request>) {
        let from = self.t.len();
        if self.editor {
            self.t.send(&format!("{}{line}{}", CSI.clear, CSI.accept));
        } else {
            for part in line.split('\n') {
                self.t.send(&format!("{part}\r"));
                std::thread::sleep(Duration::from_millis(100));
            }
        }
        let report = format!("\x1b]633;P;{}={};", control::REPORT, self.nonce);
        let mut requests = Vec::new();
        let mut done = 0;
        let end = Instant::now() + Duration::from_secs(30);
        loop {
            self.t.answer();
            let text = self.t.since(from);
            let mut at = 0;
            let mut seen = 0;
            while let Some(i) = text[at..].find(&report) {
                let start = at + i + report.len();
                let Some(len) = text[start..].find('\x07') else {
                    break;
                };
                at = start + len;
                seen += 1;
                if seen > done {
                    let dir = PathBuf::from(control::unescape_report(&text.as_bytes()[start..at]));
                    requests.push(self.answer(&dir, answer));
                    done = seen;
                }
            }
            // The next prompt: a line that runs nothing (a comment) reports no end.
            if text[at..].contains("\x1b]133;A") {
                return (self.t.since(from), requests);
            }
            assert!(
                Instant::now() < end,
                "{}: {line:?} did not end: {:?}",
                self.what,
                self.t.since(from)
            );
            std::thread::sleep(Duration::from_millis(20));
        }
    }

    /// Takes the request in `dir` and answers it.
    fn answer(&self, dir: &Path, answer: Answer) -> Request {
        let what = &self.what;
        let q = dir.join(control::REQUEST_FILE);
        let data = std::fs::read(&q).unwrap();
        std::fs::remove_file(&q).unwrap();
        let args = control::parse_request(&data, &self.key).unwrap();
        let Ok(Command::Background(bg)) = control::parse_command(&args) else {
            panic!("{what}: not a request for a hidden shell: {args:?}");
        };
        let folder = PathBuf::from(bg.folder());
        assert!(folder.join("r").is_file(), "{what}: no runner: {bg:?}");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&folder).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o700, "{what}: {}", folder.display());
        }
        let put = |name: &str, text: &str| {
            let tmp = dir.join(format!(".{name}"));
            std::fs::write(&tmp, text).unwrap();
            std::fs::rename(&tmp, dir.join(name)).unwrap();
        };
        let mut hidden = None;
        match answer {
            Answer::Run => {
                // As Termwire starts it: its own environment, its own terminal.
                let argv = bg.argv();
                let mut cmd = CommandBuilder::new(&argv[0]);
                cmd.args(&argv[1..]);
                cmd.env(GONE, "from-termwire");
                cmd.env("TERM", "xterm-256color");
                cmd.cwd(std::env::temp_dir());
                hidden = Some(Term::spawn(cmd, None));
                put(control::EXIT_FILE, "0\n");
            }
            Answer::Skip => {
                std::fs::remove_dir_all(&folder).unwrap();
                put(control::EXIT_FILE, "0\n");
            }
            Answer::Refuse => put(control::EXIT_FILE, "1\nnope\n"),
        }
        Request { bg, hidden }
    }

    /// The command lines the shell reported (`OSC 633;E`) in all it wrote.
    fn reported(&self) -> Vec<String> {
        let mut parser = ShellIntegrationParser::with_nonce(&self.nonce);
        parser
            .feed(&self.t.bytes())
            .into_iter()
            .filter_map(|e| match e {
                ShellEvent::CommandExecuted { command } => command,
                _ => None,
            })
            .collect()
    }

    /// The shell's last history entries, as it lists them.
    fn history(&mut self, shell: Shell) -> String {
        let list = if shell == Shell::Zsh {
            "fc -l -6"
        } else {
            "history 6"
        };
        let (out, _) = self.run(list, Answer::Run);
        // What the command printed (after its start mark).
        out.split("\x1b]133;C")
            .nth(1)
            .unwrap_or_default()
            .to_owned()
    }
}

/// Waits until the hidden shell ended (it wrote what `done` holds for), and checks that it
/// reported itself first and deleted its folder: its output without the report.
fn finish(what: &str, req: &mut Request, nonce: &str, done: impl Fn(&str) -> bool) -> String {
    let hidden = req.hidden.as_mut().unwrap();
    hidden.wait(&format!("{what}: the hidden shell's output"), 0, |t| {
        done(&strip_ansi_text(t))
    });
    let end = Instant::now() + Duration::from_secs(15);
    while hidden.exited().is_none() || Path::new(req.bg.folder()).exists() {
        assert!(
            Instant::now() < end,
            "{what}: the hidden shell did not end, or left {}",
            req.bg.folder()
        );
        std::thread::sleep(Duration::from_millis(50));
    }
    let raw = hidden.bytes();
    let mut scanner = ReadyScanner::new(nonce);
    let out = scanner.push(&raw);
    assert!(
        scanner.ready().is_some_and(|pid| pid > 0),
        "{what}: no report from the runner: {:?}",
        String::from_utf8_lossy(&raw)
    );
    // Nothing before it: the context restored without a word.
    let report = format!("\x1b]633;P;BgReady={nonce};");
    let at = String::from_utf8_lossy(&raw).find(&report).unwrap();
    let before = term_intel::strip_ansi(&raw[..at]);
    assert!(
        before.trim().is_empty(),
        "{what}: the runner wrote {before:?}"
    );
    strip_ansi_text(&String::from_utf8_lossy(&out))
}

fn strip_ansi_text(t: &str) -> String {
    term_intel::strip_ansi(t.as_bytes()).replace('\r', "")
}

/// The context of the user's shell, in the hidden shell: the working directory after a `cd`
/// before the command on the same line, the exported environment (and a variable the user's
/// shell does not have, which Termwire's does), variables, arrays, functions, aliases, the
/// umask and options. Once where an alias runs the line in place of the one typed, once where
/// the line is replaced; with history and the command report as typed.
fn context(case: &Case, editor: bool) {
    let mut s = Session::open(case, editor, if editor { "ctx-e" } else { "ctx-k" });
    let what = s.what.clone();
    s.run(
        &format!(
            "export TW_EXPORTED=exported; TW_PLAIN=plain; tw_arr=(one 'two three'); \
             tw_fn() {{ echo \"fn:$1\"; }}; alias tw_al='echo alias:'; umask 027; \
             set -o pipefail; unset {GONE}; mkdir -p sub"
        ),
        Answer::Run,
    );
    let body = format!(
        "{{ echo \"ctx:$TW_EXPORTED:$TW_PLAIN:${{tw_arr[-1]}}:$(tw_fn x):$(umask -S):${{PWD##*/}}:${{{GONE}-gone}}\"; \
         tw_al hi; [[ -o pipefail ]] && echo pipefail:on; }}"
    );
    let want = "ctx:exported:plain:two three:fn:x:u=rwx,g=rx,o=:sub:gone";
    // `cd` takes the alias; `\cd` cannot (the line is replaced).
    let lines = [
        format!("cd sub; {body} & echo fg-ran"),
        format!("\\cd ..; \\cd sub; {body} & echo fg-ran"),
    ];
    for line in &lines {
        let (out, mut requests) = s.run(line, Answer::Run);
        let what = format!("{what}: {line}");
        assert_eq!(requests.len(), 1, "{what}: {out:?}");
        let req = &mut requests[0];
        assert_eq!(req.bg.shell, case.shell, "{what}");
        assert_eq!(req.bg.command, body, "{what}");
        assert!(req.bg.cwd.ends_with("sub"), "{what}: {:?}", req.bg.cwd);
        let text = strip_ansi_text(&out);
        assert!(text.contains("fg-ran"), "{what}: {out:?}");
        assert!(!text.contains("as a job"), "{what}: {out:?}");
        let hidden = finish(&what, req, &s.nonce, |o| o.contains("pipefail:on"));
        assert!(hidden.contains(want), "{what}: {hidden:?}");
        assert!(hidden.contains("alias: hi"), "{what}: {hidden:?}");
    }
    // As typed: in the history and in the command report.
    let history = s.history(case.shell);
    for line in &lines {
        assert!(history.contains(line.as_str()), "{what}: {history:?}");
    }
    assert!(!history.contains("__sshc"), "{what}: {history:?}");
    let reported = s.reported();
    for line in &lines {
        assert!(reported.contains(line), "{what}: {reported:?}");
    }
    assert!(
        !reported.iter().any(|c| c.contains("__sshc")),
        "{what}: {reported:?}"
    );
}

#[test]
fn a_background_command_runs_in_a_hidden_shell_with_the_context() {
    for case in &shells() {
        for editor in [false, true] {
            context(case, editor);
        }
    }
}

/// Which commands of a line are sent to the background: only one that an `&` of the line
/// itself ends, at its turn; the rest of the line runs as usual.
#[test]
fn only_the_commands_of_the_line_itself_go_to_hidden_shells() {
    // The line, the commands sent, what the rest of the line prints.
    let mut lines: Vec<(&str, Vec<&str>, &str)> = vec![
        ("echo A1 & echo B1", vec!["echo A1"], "B1"),
        ("echo A2 & echo B2 &", vec!["echo A2", "echo B2"], ""),
        ("true && echo A3 &", vec!["true && echo A3"], ""),
        ("false || echo A4 &", vec!["false || echo A4"], ""),
        ("echo A5 | cat &", vec!["echo A5 | cat"], ""),
        ("echo \"x1 &\"", vec![], "x1 &"),
        ("echo 'x2 &'", vec![], "x2 &"),
        ("echo x3 \\&", vec![], "x3 &"),
        ("echo x4 &>/dev/null; echo done4", vec![], "done4"),
        ("echo x5 >&2", vec![], "x5"),
        ("echo A6 2>&1 &", vec!["echo A6 2>&1"], ""),
        ("echo x7 |& cat", vec![], "x7"),
        ("# c &", vec![], ""),
        ("echo A8 & # comment", vec!["echo A8"], ""),
        ("x=$(true &); echo x9", vec![], "x9"),
        ("{ echo x10 & }; wait", vec![], "x10"),
        (
            "while false; do :; done &",
            vec!["while false; do :; done"],
            "",
        ),
        ("case x in x) echo x11 & ;; esac; wait", vec![], "x11"),
        ("cat <<EOF & wait\nx12\nEOF", vec![], "x12"),
        ("tw_f() { echo x13 & }; tw_f; wait", vec![], "x13"),
        ("cd /; echo A14 & cd - >/dev/null", vec!["echo A14"], ""),
    ];
    for case in &shells() {
        if case.shell == Shell::Zsh {
            lines.push(("echo A15 &!", vec!["echo A15"], ""));
            lines.push(("echo A16 &| echo B16", vec!["echo A16"], "B16"));
        }
        let mut s = Session::open(case, false, "lines");
        for (line, sent, prints) in &lines {
            let what = format!("{}: {line:?}", s.what);
            let (out, requests) = s.run(line, Answer::Skip);
            let commands: Vec<&str> = requests.iter().map(|r| r.bg.command.as_str()).collect();
            assert_eq!(&commands, sent, "{what}: {out:?}");
            let text = strip_ansi_text(&out);
            assert!(text.contains(prints), "{what}: {out:?}");
            assert!(!text.contains("as a job"), "{what}: {out:?}");
            if line.starts_with("cd /") {
                assert!(requests[0].bg.cwd == "/" || cfg!(windows), "{what}");
            }
        }
    }
}

/// Where Termwire cannot start a hidden shell, the command runs as a job of the shell, with a
/// note why, and the runner's folder is gone.
#[test]
fn a_command_runs_as_a_job_where_no_hidden_shell_starts() {
    for case in &shells() {
        let mut s = Session::open(case, true, "refused");
        let (out, requests) = s.run("echo J$((1 + 1)) & wait; echo after", Answer::Refuse);
        let what = &s.what;
        assert_eq!(requests.len(), 1, "{what}: {out:?}");
        let text = strip_ansi_text(&out);
        assert!(
            text.contains("termwire: could not start a hidden shell (nope); running it as a job"),
            "{what}: {out:?}"
        );
        assert!(text.contains("J2"), "{what}: {out:?}");
        assert!(text.contains("after"), "{what}: {out:?}");
        assert!(
            !Path::new(requests[0].bg.folder()).exists(),
            "{what}: the runner's folder is left"
        );
    }
}
