// SPDX-License-Identifier: GPL-3.0-or-later
//! Local shell sessions through a pseudo terminal (ConPTY on Windows).

use super::{EventSink, Input, LocalCommand, SessionPhase};
use crate::error::{CmdError, CmdResult};
use crate::prefs::TerminalPrefs;
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use std::io::{Read, Write};
use tokio::sync::mpsc;

/// Program and arguments for a local terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
struct ShellCmd {
    program: String,
    args: Vec<String>,
}

/// Shells that accept `-l` to start as a login shell.
#[cfg(not(windows))]
const LOGIN_SHELLS: &[&str] = &["bash", "zsh", "fish", "sh", "dash", "ksh", "mksh", "yash"];

/// Picks the local shell: the configured program (Settings → Terminal → Local shell), else the
/// system default (`$SHELL` on Unix, Windows PowerShell on Windows).
#[cfg(not(windows))]
fn shell_cmd(configured: &str, env_shell: Option<String>) -> ShellCmd {
    let configured = configured.trim();
    let program = if configured.is_empty() {
        env_shell
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "/bin/sh".into())
    } else {
        configured.to_owned()
    };
    let name = program.rsplit('/').next().unwrap_or(&program);
    let args = if LOGIN_SHELLS.contains(&name) {
        vec!["-l".to_owned()]
    } else {
        Vec::new()
    };
    ShellCmd { program, args }
}

#[cfg(windows)]
fn shell_cmd(configured: &str, system_root: Option<String>) -> ShellCmd {
    let configured = configured.trim();
    if !configured.is_empty() {
        return ShellCmd {
            program: configured.to_owned(),
            args: Vec::new(),
        };
    }
    let program = system_root.map_or_else(
        || "powershell.exe".into(),
        |root| format!("{root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
    );
    ShellCmd {
        program,
        args: vec!["-NoLogo".to_owned()],
    }
}

fn system_shell_env() -> Option<String> {
    #[cfg(windows)]
    {
        std::env::var("SystemRoot").ok()
    }
    #[cfg(not(windows))]
    {
        std::env::var("SHELL").ok()
    }
}

/// The name of the shell a new local terminal runs (`powershell`, `cmd`, `zsh`, …), for the
/// AI's context.
pub fn shell_name(app: &tauri::AppHandle) -> Option<String> {
    let prefs: TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    let program = shell_cmd(&prefs.local_shell, system_shell_env()).program;
    if let Some(shell) = term_intel::scripts::Shell::from_path(&program) {
        return Some(shell.name().to_owned());
    }
    let base = program.rsplit(['/', '\\']).next().unwrap_or(&program);
    let base = base.strip_suffix(".exe").unwrap_or(base);
    (!base.is_empty()).then(|| base.to_owned())
}

/// Loads the shell integration script into bash, zsh, fish, PowerShell or cmd (Settings → Terminal → Shell
/// integration) by rewriting the arguments and returning extra environment variables. Other
/// shells, and failures to write the startup files, leave the command unchanged.
fn with_integration(app: &tauri::AppHandle, shell: &mut ShellCmd) -> Vec<(String, String)> {
    use tauri::Manager;
    let Some(kind) = term_intel::scripts::Shell::from_path(&shell.program) else {
        return Vec::new();
    };
    let dir = app
        .state::<crate::state::AppState>()
        .data_dir
        .join("shell-integration");
    let zdotdir = std::env::var("ZDOTDIR").ok();
    let launch = term_intel::scripts::local_launch(kind, &dir, zdotdir.as_deref());
    let written = std::fs::create_dir_all(&dir).is_ok()
        && launch
            .files
            .iter()
            .all(|(path, body)| std::fs::write(path, body).is_ok());
    if !written {
        log::warn!(
            "could not write the shell integration files to {}",
            dir.display()
        );
        return Vec::new();
    }
    shell.args = launch.args;
    launch.env
}

/// The directory a new local shell starts in: `requested` if it is an existing directory,
/// else the home directory.
fn start_dir(requested: Option<&str>) -> Option<std::ffi::OsString> {
    if let Some(dir) = requested.map(str::trim).filter(|d| !d.is_empty())
        && std::path::Path::new(dir).is_absolute()
        && std::path::Path::new(dir).is_dir()
    {
        return Some(dir.into());
    }
    std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"))
}

/// The cursor position query (`ESC [ 6 n`) ConPTY sends before anything else.
const CURSOR_QUERY: &[u8] = b"\x1b[6n";

/// Answers ConPTY's startup cursor position query itself, at the top left of a new screen.
/// ConPTY waits for the answer before the shell can print anything, and the terminal in the
/// UI may not be listening yet when the query arrives (e.g. a tab restored on start), which
/// would leave the tab blank for good. Returns the output without the query, or `None` when
/// `first` (the session's first output) does not start with one.
fn answer_startup_query(first: &[u8], reply: &mpsc::UnboundedSender<Vec<u8>>) -> Option<Vec<u8>> {
    let rest = first.strip_prefix(CURSOR_QUERY)?;
    let _ = reply.send(b"\x1b[1;1R".to_vec());
    Some(rest.to_vec())
}

pub fn spawn(
    app: &tauri::AppHandle,
    id: String,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    let prefs: TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    let mut shell = shell_cmd(&prefs.local_shell, system_shell_env());
    let mut extra_env = Vec::new();
    if prefs.shell_integration {
        extra_env = with_integration(app, &mut shell);
    }
    spawn_pty(app, id, shell, extra_env, cwd, cols, rows, input, sink)
}

/// Checks a program to run in a local terminal before it is started.
fn validate_command(command: &LocalCommand) -> CmdResult<()> {
    let bad = |s: &str| s.contains('\0');
    if command.program.trim().is_empty() || bad(&command.program) {
        return Err(CmdError::invalid(
            "the program to run is missing or invalid",
        ));
    }
    if command.args.iter().any(|a| bad(a)) {
        return Err(CmdError::invalid("an argument of the program is invalid"));
    }
    if command
        .env
        .iter()
        .any(|(k, v)| k.is_empty() || k.contains('=') || bad(k) || bad(v))
    {
        return Err(CmdError::invalid("an environment variable is invalid"));
    }
    Ok(())
}

/// Opens a local terminal that runs `command` (in `cwd`, else the home directory) instead of
/// the configured shell: `vaultport -e …`, "Open in Vaultport" and scripts opened in Finder.
/// The tab ends when the program exits.
#[allow(clippy::too_many_arguments)]
pub fn spawn_command(
    app: &tauri::AppHandle,
    id: String,
    command: LocalCommand,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    validate_command(&command)?;
    let shell = ShellCmd {
        program: command.program,
        args: command.args,
    };
    spawn_pty(app, id, shell, command.env, cwd, cols, rows, input, sink)
}

/// Starts `shell` in a new pseudo terminal and wires it to the session.
#[allow(clippy::too_many_arguments)]
fn spawn_pty(
    app: &tauri::AppHandle,
    id: String,
    shell: ShellCmd,
    extra_env: Vec<(String, String)>,
    cwd: Option<String>,
    cols: u16,
    rows: u16,
    mut input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    let pty = native_pty_system();
    let pair = pty
        .openpty(PtySize {
            rows: rows.max(1),
            cols: cols.max(1),
            pixel_width: 0,
            pixel_height: 0,
        })
        .map_err(|e| CmdError::internal(format!("could not open a pseudo terminal: {e}")))?;
    let mut cmd = CommandBuilder::new(&shell.program);
    cmd.args(&shell.args);
    for (k, v) in extra_env {
        cmd.env(k, v);
    }
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "vaultport");
    if let Some(dir) = start_dir(cwd.as_deref()) {
        cmd.cwd(dir);
    }
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
        CmdError::internal(format!("could not start the shell {}: {e}", shell.program))
    })?;
    drop(pair.slave);
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| CmdError::internal(e.to_string()))?;
    let mut writer = pair
        .master
        .take_writer()
        .map_err(|e| CmdError::internal(e.to_string()))?;
    let master = pair.master;
    sink.status(SessionPhase::Connected);

    // Blocking reader thread → sink.
    let out = sink.clone();
    let (reply_tx, mut reply_rx) = mpsc::unbounded_channel::<Vec<u8>>();
    // Commands run here go to the history, like those of SSH sessions.
    let mut rec = super::record::Recorder::history_only(app, &shell.program);
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        // ConPTY asks for the cursor position first and blocks until it is answered.
        let mut handshake = cfg!(windows);
        loop {
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = if std::mem::take(&mut handshake)
                        && let Some(rest) = answer_startup_query(&buf[..n], &reply_tx)
                    {
                        rest
                    } else {
                        buf[..n].to_vec()
                    };
                    rec.output(&data);
                    out.output(&data);
                }
            }
        }
        rec.finish();
    });

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut killer = child.clone_killer();
        let (exit_tx, mut exit_rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let status = child.wait().ok();
            let _ = exit_tx.send(status.map(|s| s.exit_code()));
        });
        loop {
            tokio::select! {
                Some(reply) = reply_rx.recv() => {
                    if writer.write_all(&reply).and_then(|()| writer.flush()).is_err() {
                        break;
                    }
                }
                msg = input.recv() => match msg {
                    Some(Input::Data(d)) => {
                        if writer.write_all(&d).and_then(|()| writer.flush()).is_err() {
                            break;
                        }
                    }
                    Some(Input::Resize { cols, rows }) => {
                        let _ = master.resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 });
                    }
                    Some(Input::Close) | None => {
                        let _ = killer.kill();
                        break;
                    }
                },
                code = &mut exit_rx => {
                    let code = code.ok().flatten();
                    sink.closed(code.filter(|c| *c != 0).map(|c| format!("shell exited with status {c}")), false);
                    super::finish(&app, &id);
                    return;
                }
            }
        }
        sink.closed(None, false);
        super::finish(&app, &id);
    });
    Ok(())
}

#[cfg(test)]
mod startup_tests {
    use super::*;

    #[test]
    fn conpty_cursor_query_is_answered_and_hidden() {
        let (tx, mut rx) = mpsc::unbounded_channel();
        let rest = answer_startup_query(b"\x1b[6n\x1b[?9001hPS> ", &tx);
        assert_eq!(rest.as_deref(), Some(&b"\x1b[?9001hPS> "[..]));
        assert_eq!(rx.try_recv().ok().as_deref(), Some(&b"\x1b[1;1R"[..]));
        // Anything else is left for the terminal, which answers queries itself.
        assert_eq!(answer_startup_query(b"hello \x1b[6n", &tx), None);
        assert!(rx.try_recv().is_err());
    }

    #[test]
    fn commands_are_checked_before_they_run() {
        let ok = LocalCommand {
            program: "htop".into(),
            args: vec!["-d".into(), "10".into()],
            env: vec![("LANG".into(), "C".into())],
        };
        assert!(validate_command(&ok).is_ok());
        for bad in [
            LocalCommand::default(),
            LocalCommand {
                program: "  ".into(),
                ..ok.clone()
            },
            LocalCommand {
                args: vec!["a\0b".into()],
                ..ok.clone()
            },
            LocalCommand {
                env: vec![("A=B".into(), "c".into())],
                ..ok.clone()
            },
            LocalCommand {
                env: vec![(String::new(), "c".into())],
                ..ok.clone()
            },
        ] {
            assert!(validate_command(&bad).is_err(), "{bad:?}");
        }
    }
}

#[cfg(all(test, not(windows)))]
mod tests {
    use super::*;

    #[test]
    fn system_default_is_a_login_shell() {
        let c = shell_cmd("", Some("/usr/bin/zsh".into()));
        assert_eq!(c.program, "/usr/bin/zsh");
        assert_eq!(c.args, ["-l"]);
        assert_eq!(shell_cmd("  ", None).program, "/bin/sh");
        assert_eq!(shell_cmd("", Some(String::new())).program, "/bin/sh");
    }

    #[test]
    fn start_dir_requires_an_existing_absolute_directory() {
        let tmp = std::env::temp_dir();
        let tmp = tmp.to_string_lossy();
        assert_eq!(start_dir(Some(&tmp)), Some(tmp.as_ref().into()));
        let home = std::env::var_os("HOME");
        assert_eq!(start_dir(Some("relative/dir")), home);
        assert_eq!(start_dir(Some("/definitely/not/here")), home);
        assert_eq!(start_dir(None), home);
    }

    #[test]
    fn configured_shell_wins() {
        let c = shell_cmd(" /opt/homebrew/bin/fish ", Some("/bin/zsh".into()));
        assert_eq!(c.program, "/opt/homebrew/bin/fish");
        assert_eq!(c.args, ["-l"]);
        let c = shell_cmd("/usr/bin/nu", Some("/bin/zsh".into()));
        assert_eq!(c.program, "/usr/bin/nu");
        assert!(c.args.is_empty());
    }
}
