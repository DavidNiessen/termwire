// SPDX-License-Identifier: GPL-3.0-or-later
//! Local shell sessions through a pseudo terminal (ConPTY on Windows).

use super::profiles::{self, ProfilesPrefs, TerminalProfile};
use super::{EventSink, Input, LocalCommand, SessionPhase};
use crate::error::{CmdError, CmdResult};
use crate::prefs::TerminalPrefs;
use portable_pty::{CommandBuilder, PtySize, native_pty_system};
use std::io::{Read, Write};
use term_intel::scripts::Shell;
use tokio::sync::mpsc;

/// Program, arguments, environment and start directory for a local terminal.
#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct ShellCmd {
    pub program: String,
    pub args: Vec<String>,
    pub env: Vec<(String, String)>,
    /// Directory to start in, if one was asked for (see [`start_dir`]).
    pub cwd: Option<String>,
}

/// The system default shell, used when there is no terminal profile: `$SHELL` as a login
/// shell on Unix (else `/bin/sh`), Windows PowerShell on Windows.
#[cfg(not(windows))]
fn system_shell(env_shell: Option<String>) -> ShellCmd {
    let program = env_shell
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| "/bin/sh".into());
    let name = program.rsplit('/').next().unwrap_or(&program);
    let args = if profiles::LOGIN_SHELLS.contains(&name) {
        vec!["-l".to_owned()]
    } else {
        Vec::new()
    };
    ShellCmd {
        program,
        args,
        env: Vec::new(),
        cwd: None,
    }
}

#[cfg(windows)]
fn system_shell(system_root: Option<String>) -> ShellCmd {
    let program = system_root.map_or_else(
        || "powershell.exe".into(),
        |root| format!("{root}\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"),
    );
    ShellCmd {
        program,
        args: vec!["-NoLogo".to_owned()],
        env: Vec::new(),
        cwd: None,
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

/// File name of `program` without directories.
fn file_name(program: &str) -> &str {
    program.rsplit(['/', '\\']).next().unwrap_or(program)
}

/// What a local terminal runs for `profile` (`None`: the system default shell), opened from a
/// tab in `requested`. The profile's own start directory wins over `requested`.
fn shell_for(
    profile: Option<&TerminalProfile>,
    requested: Option<&str>,
    system: Option<String>,
) -> ShellCmd {
    let Some(p) = profile else {
        return ShellCmd {
            cwd: requested.map(str::to_owned),
            ..system_shell(system)
        };
    };
    let mut args = p.args.clone();
    let own = p.cwd.as_deref().map(str::trim).filter(|d| !d.is_empty());
    let mut cwd = own.or(requested).map(str::to_owned);
    if p.is_wsl() {
        (args, cwd) = profiles::wsl_start(&args, cwd.as_deref());
    }
    let program = p.program.trim().to_owned();
    if !cfg!(windows) && args.is_empty() && profiles::LOGIN_SHELLS.contains(&file_name(&program)) {
        args.push("-l".to_owned());
    }
    ShellCmd {
        program,
        args,
        env: p
            .env
            .iter()
            .filter(|e| !e.name.trim().is_empty())
            .map(|e| (e.name.trim().to_owned(), e.value.clone()))
            .collect(),
        cwd,
    }
}

/// The profile a new local terminal starts (see [`ProfilesPrefs::resolve`]).
fn load_profile(app: &tauri::AppHandle, id: Option<&str>) -> Option<TerminalProfile> {
    let prefs: ProfilesPrefs = crate::prefs::load(app, crate::prefs::PROFILES);
    prefs.resolve(id).cloned()
}

/// Fills in the shell (`powershell`, `cmd`, `zsh`, …), the operating system when it is not
/// this computer's, and the WSL distribution of a local terminal started with `profile_id`
/// (for the AI's context and path completion).
pub fn describe(app: &tauri::AppHandle, profile_id: Option<&str>, info: &mut super::SessionInfo) {
    if let Some(p) = load_profile(app, profile_id) {
        info.shell = p.shell_name();
        info.os = p.os_name();
        info.wsl_distro = p.wsl_distro();
        return;
    }
    let program = system_shell(system_shell_env()).program;
    info.shell = Shell::from_path(&program).map_or_else(
        || {
            let base = file_name(&program);
            let base = base.strip_suffix(".exe").unwrap_or(base);
            (!base.is_empty()).then(|| base.to_owned())
        },
        |shell| Some(shell.name().to_owned()),
    );
}

/// Loads the shell integration script into bash, zsh, fish, PowerShell or cmd (Settings →
/// Terminal → Shell integration) by rewriting the arguments and returning extra environment
/// variables. Profile arguments the integration cannot be combined with, and failures to
/// write the startup files, leave the command unchanged.
fn with_integration(
    app: &tauri::AppHandle,
    shell: &mut ShellCmd,
    kind: Shell,
    nonce: &str,
    control: Option<term_intel::scripts::Control<'_>>,
) -> Vec<(String, String)> {
    use tauri::Manager;
    let dir = app
        .state::<crate::state::AppState>()
        .data_dir
        .join("shell-integration");
    let zdotdir = std::env::var("ZDOTDIR").ok();
    let launch =
        term_intel::scripts::local_launch_with(kind, &dir, zdotdir.as_deref(), nonce, control);
    let Some(args) = profiles::integrated_args(kind, &shell.args, launch.args) else {
        log::info!(
            "{} starts without shell integration: its arguments replace the shell's startup",
            shell.program
        );
        return Vec::new();
    };
    let written = std::fs::create_dir_all(&dir).is_ok()
        && launch
            .files
            .iter()
            .all(|(path, body)| write_startup_file(path, body.as_bytes()).is_ok());
    if !written {
        log::warn!(
            "could not write the shell integration files to {}",
            dir.display()
        );
        return Vec::new();
    }
    shell.args = args;
    launch.env
}

/// Writes a shell integration startup file, shared by every local terminal: left alone when
/// it already holds `body`, else replaced whole (written next to it, then renamed over it),
/// so a shell starting meanwhile in another tab never reads it empty or half written.
fn write_startup_file(path: &std::path::Path, body: &[u8]) -> std::io::Result<()> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);
    if std::fs::read(path).is_ok_and(|old| old == body) {
        return Ok(());
    }
    let mut name = path.file_name().unwrap_or_default().to_os_string();
    name.push(format!(
        ".{}-{}.tmp",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    ));
    let tmp = path.with_file_name(name);
    let written = std::fs::write(&tmp, body).and_then(|()| std::fs::rename(&tmp, path));
    if written.is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
    written
}

/// The directory a new local shell starts in: `requested` if it is an existing absolute
/// directory (`~` and `~/…` are in the home directory), else the home directory.
fn start_dir(requested: Option<&str>) -> Option<std::ffi::OsString> {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    if let Some(dir) = requested.map(str::trim).filter(|d| !d.is_empty()) {
        let path = match dir
            .strip_prefix('~')
            .map(|r| r.trim_start_matches(['/', '\\']))
        {
            Some("") => home.as_ref().map(std::path::PathBuf::from),
            Some(rest) if dir.len() > rest.len() + 1 => {
                home.as_ref().map(|h| std::path::Path::new(h).join(rest))
            }
            _ => Some(std::path::PathBuf::from(dir)),
        };
        if let Some(path) = path
            && path.is_absolute()
            && path.is_dir()
        {
            return Some(path.into_os_string());
        }
    }
    home
}

/// Variables Windows programs rely on: without `SystemRoot`, `ComSpec` or `PATHEXT`,
/// starting other programs (Scoop's shims, `cmd /c`, …) fails in odd ways.
const WINDOWS_ESSENTIAL_ENV: &[&str] = &[
    "SystemRoot",
    "windir",
    "ComSpec",
    "PATHEXT",
    "Path",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "TEMP",
    "TMP",
];

/// What looks wrong with `env`, the environment a local shell starts with: essential
/// variables that are missing or empty (`PATH` elsewhere) and, on Windows, where names are
/// case-insensitive, variables set more than once under different cases (`Path` and `PATH`).
/// Logged when a shell starts, to tell an incomplete environment from other causes when
/// programs started from the shell fail.
fn env_problems<'a>(
    env: impl IntoIterator<Item = (&'a str, &'a str)>,
    windows: bool,
) -> Vec<String> {
    let mut seen: Vec<(&str, &str)> = Vec::new();
    let mut problems = Vec::new();
    for (name, value) in env {
        if windows && let Some((first, _)) = seen.iter().find(|(n, _)| n.eq_ignore_ascii_case(name))
        {
            problems.push(format!("{name} is set more than once (also as {first})"));
            continue;
        }
        seen.push((name, value));
    }
    let essential: &[&str] = if windows {
        WINDOWS_ESSENTIAL_ENV
    } else {
        &["PATH"]
    };
    for want in essential {
        let value = seen.iter().find(|(n, _)| {
            if windows {
                n.eq_ignore_ascii_case(want)
            } else {
                n == want
            }
        });
        match value {
            None => problems.push(format!("{want} is not set")),
            Some((_, v)) if v.trim().is_empty() => problems.push(format!("{want} is empty")),
            Some(_) => {}
        }
    }
    problems
}

/// Logs how a local shell is started (not its arguments or variable values, which may hold
/// secrets) and what looks wrong with its environment.
fn log_start(cmd: &CommandBuilder) {
    let argv = cmd.get_argv();
    let program = argv.first().map(|p| p.to_string_lossy());
    let program = program.as_deref().unwrap_or("the shell");
    let cwd = cmd.get_cwd().map(|d| d.to_string_lossy());
    log::info!(
        "starting {program} ({} arguments) in {} with {} environment variables",
        argv.len().saturating_sub(1),
        cwd.as_deref().unwrap_or("the default directory"),
        cmd.iter_full_env_as_str().count()
    );
    let problems = env_problems(cmd.iter_full_env_as_str(), cfg!(windows));
    if !problems.is_empty() {
        log::warn!(
            "the environment of {program} looks incomplete: {}",
            problems.join("; ")
        );
    }
}

/// The cursor position query (`ESC [ 6 n`) ConPTY sends before anything else.
const CURSOR_QUERY: &[u8] = b"\x1b[6n";

/// Answers ConPTY's startup cursor position query itself, at the top left of a new screen.
/// ConPTY waits for the answer before the shell can print anything, and the terminal in the
/// UI may not be listening yet when the query arrives (e.g. a tab restored on start), which
/// would leave the tab blank for good. Returns the output without the query, or `None` when
/// `first` (the session's first output) does not start with one.
fn answer_startup_query(first: &[u8], reply: &PtyWriter) -> Option<Vec<u8>> {
    let rest = first.strip_prefix(CURSOR_QUERY)?;
    reply.write(b"\x1b[1;1R".to_vec());
    Some(rest.to_vec())
}

/// Pieces of input waiting for a pseudo terminal's writer thread (see [`PtyWriter`]).
const INPUT_QUEUE: usize = 256;

/// Writes to a pseudo terminal on a thread of its own, in order: a write that waits for the
/// program to read its input (a program that does not read it, a paste larger than the
/// terminal's queue) holds up nothing else, so the session goes on handling resizes and the
/// tab closing. Input for a program that has not read the last [`INPUT_QUEUE`] pieces is
/// dropped (as in the session host). Dropping the last handle ends the thread once what was
/// queued is written.
#[derive(Clone)]
pub(crate) struct PtyWriter {
    tx: mpsc::Sender<Vec<u8>>,
}

impl PtyWriter {
    /// Starts writing to `writer`. The receiver resolves when writing failed (the terminal
    /// is gone) or every handle was dropped.
    pub(crate) fn spawn(
        mut writer: Box<dyn Write + Send>,
    ) -> (Self, tokio::sync::oneshot::Receiver<()>) {
        let (tx, mut rx) = mpsc::channel::<Vec<u8>>(INPUT_QUEUE);
        let (failed_tx, failed) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            while let Some(data) = rx.blocking_recv() {
                if writer
                    .write_all(&data)
                    .and_then(|()| writer.flush())
                    .is_err()
                {
                    break;
                }
            }
            drop(writer);
            let _ = failed_tx.send(());
        });
        (Self { tx }, failed)
    }

    /// Queues `data`; it is dropped once writing failed, or while the program has not read
    /// the last [`INPUT_QUEUE`] pieces.
    pub(crate) fn write(&self, data: Vec<u8>) {
        if data.is_empty() {
            return;
        }
        if let Err(mpsc::error::TrySendError::Full(_)) = self.tx.try_send(data) {
            log::warn!("input to a program that does not read it was dropped");
        }
    }
}

#[allow(clippy::too_many_arguments)]
pub fn spawn(
    app: &tauri::AppHandle,
    id: String,
    cwd: Option<String>,
    profile_id: Option<String>,
    cols: u16,
    rows: u16,
    input: mpsc::UnboundedReceiver<Input>,
    sink: EventSink,
) -> CmdResult<()> {
    let prefs: TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    let profile = load_profile(app, profile_id.as_deref());
    let mut shell = shell_for(profile.as_ref(), cwd.as_deref(), system_shell_env());
    let kind = match &profile {
        Some(p) => p.shell(),
        None => Shell::from_path(&shell.program),
    };
    let hosting = prefs.keeps_running() && sink.may_keep_running();
    // Commands sent to the background run in hidden shells next to this one: in the session
    // host with it, or on this computer. Not for WSL's shells, whose files (the runner, the
    // request) are not on this computer's disk.
    let wsl = profile
        .as_ref()
        .is_some_and(super::profiles::TerminalProfile::is_wsl);
    if !wsl {
        sink.set_place(if hosting {
            super::jobs::Place::Hosted(std::sync::Arc::default())
        } else {
            super::jobs::Place::Local
        });
    }
    let mut integration_env = Vec::new();
    if prefs.shell_integration
        && let Some(kind) = kind
    {
        integration_env = with_integration(app, &mut shell, kind, sink.nonce(), sink.control());
        // Termwire draws the prompt: the scripts leave the line for its chips.
        if !integration_env.is_empty() && prefs.prompt == crate::prefs::PromptStyle::Termwire {
            integration_env.push((term_intel::scripts::PROMPT_VAR.to_owned(), "1".to_owned()));
        }
        // Commands show as blocks: Termwire edits the command line itself.
        if !integration_env.is_empty() && prefs.block_rendering {
            integration_env.push((term_intel::scripts::EDITOR_VAR.to_owned(), "1".to_owned()));
        }
        // ConPTY paints the screen: the scripts start each prompt on a line of its own.
        if !integration_env.is_empty() && cfg!(windows) {
            integration_env.push((term_intel::scripts::PAINTS_VAR.to_owned(), "1".to_owned()));
        }
    }
    integration_env.extend(resume_env(&prefs, &sink));
    let label = profile.map_or_else(|| shell.program.clone(), |p| p.name);
    if hosting {
        let cmd = command(&shell, &integration_env);
        log_start(&cmd);
        match super::hosted::create(app, &id, &cmd, &label, profile_id, (cols, rows), &sink) {
            Ok(hosted) => {
                super::hosted::run(app, id, hosted, &label, input, sink);
                return Ok(());
            }
            Err(e) => {
                log::warn!("the terminal runs without the session host: {e}");
                // So do its background blocks.
                if !wsl {
                    sink.set_place(super::jobs::Place::Local);
                }
            }
        }
    }
    spawn_pty(
        app,
        id,
        shell,
        integration_env,
        (session_log::SessionKind::Local, &label),
        cols,
        rows,
        input,
        sink,
    )
}

/// The program resume token for a new local terminal's environment (`OSC7577_TOKEN`), if the
/// settings offer resuming (see [`TerminalPrefs::offers_resume`]). It goes last, so a profile's
/// variables cannot replace it.
fn resume_env(prefs: &TerminalPrefs, sink: &EventSink) -> Option<(String, String)> {
    if !prefs.offers_resume() {
        return None;
    }
    let token = sink.enable_resume(true)?;
    Some((term_intel::resume::TOKEN_ENV.to_owned(), token))
}

/// How often a local terminal looks for registered programs that ended without saying so.
const RESUME_PRUNE: std::time::Duration = std::time::Duration::from_secs(3);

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
/// the configured shell: `termwire -e …`, "Open in Termwire" and scripts opened in Finder.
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
    let label = command.program.clone();
    let shell = ShellCmd {
        program: command.program,
        args: command.args,
        env: command.env,
        cwd,
    };
    let prefs: TerminalPrefs = crate::prefs::load(app, crate::prefs::TERMINAL);
    let env: Vec<_> = resume_env(&prefs, &sink).into_iter().collect();
    if prefs.keeps_running() && sink.may_keep_running() {
        let cmd = self::command(&shell, &env);
        log_start(&cmd);
        match super::hosted::create(app, &id, &cmd, &label, None, (cols, rows), &sink) {
            Ok(hosted) => {
                super::hosted::run(app, id, hosted, &label, input, sink);
                return Ok(());
            }
            Err(e) => log::warn!("the program runs without the session host: {e}"),
        }
    }
    spawn_pty(
        app,
        id,
        shell,
        env,
        (session_log::SessionKind::Local, &label),
        cols,
        rows,
        input,
        sink,
    )
}

/// The command that starts `shell`: this process's whole environment (on Windows refreshed
/// from the registry, as Explorer builds it for a new program, with names compared without
/// regard to case) plus Termwire's variables, the profile's and the integration's.
fn command(shell: &ShellCmd, integration_env: &[(String, String)]) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(&shell.program);
    cmd.args(&shell.args);
    cmd.env("TERM", "xterm-256color");
    cmd.env("COLORTERM", "truecolor");
    cmd.env("TERM_PROGRAM", "termwire");
    // The profile's variables may override the above; the integration's must win.
    for (k, v) in shell.env.iter().chain(integration_env) {
        cmd.env(k, v);
    }
    if let Some(dir) = start_dir(shell.cwd.as_deref()) {
        cmd.cwd(dir);
    }
    cmd
}

/// Starts `shell` in a new pseudo terminal and wires it to the session, recorded as a session
/// of the given kind and label.
#[allow(clippy::too_many_arguments)]
pub(super) fn spawn_pty(
    app: &tauri::AppHandle,
    id: String,
    shell: ShellCmd,
    integration_env: Vec<(String, String)>,
    (kind, label): (session_log::SessionKind, &str),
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
    let cmd = command(&shell, &integration_env);
    log_start(&cmd);
    let mut child = pair.slave.spawn_command(cmd).map_err(|e| {
        CmdError::internal(format!("could not start the shell {}: {e}", shell.program))
    })?;
    sink.set_first_process(child.process_id());
    drop(pair.slave);
    let mut reader = pair
        .master
        .try_clone_reader()
        .map_err(|e| CmdError::internal(e.to_string()))?;
    let writer = pair
        .master
        .take_writer()
        .map_err(|e| CmdError::internal(e.to_string()))?;
    let master = pair.master;
    sink.status(SessionPhase::Connected);
    // Written on a thread of its own: a program that does not read its input must not keep
    // the session from closing or resizing.
    let (writer, mut write_failed) = PtyWriter::spawn(writer);

    // Blocking reader thread → sink.
    let out = sink.clone();
    let reply = writer.clone();
    // Recorded like SSH sessions: a session log (if enabled) and the command history.
    let rec = super::record::Recorder::start(app, kind, None, label, cols, rows, sink.nonce());
    let reader_rec = rec.clone();
    let (reader_done, reader_ended) = tokio::sync::oneshot::channel::<()>();
    std::thread::spawn(move || {
        let mut buf = [0u8; 16 * 1024];
        // ConPTY asks for the cursor position first and blocks until it is answered.
        let mut handshake = cfg!(windows);
        loop {
            // While the terminal in the UI is behind, the program waits for it (as with a slow
            // terminal) instead of the output piling up.
            out.wait_writable();
            match reader.read(&mut buf) {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    let data = if std::mem::take(&mut handshake)
                        && let Some(rest) = answer_startup_query(&buf[..n], &reply)
                    {
                        rest
                    } else {
                        buf[..n].to_vec()
                    };
                    // (The recorder works on a thread of its own: it never holds up the screen.)
                    reader_rec.output(&data);
                    out.output(data);
                }
            }
        }
        drop(reply);
        reader_rec.finish();
        let _ = reader_done.send(());
    });

    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut killer = child.clone_killer();
        let (exit_tx, mut exit_rx) = tokio::sync::oneshot::channel();
        std::thread::spawn(move || {
            let status = child.wait().ok();
            let _ = exit_tx.send(status.map(|s| s.exit_code()));
        });
        // Registered programs that ended (crashed, killed) without clearing their record.
        let resumes = sink.resumes();
        let mut prune = tokio::time::interval(RESUME_PRUNE);
        prune.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
        // `asked`: the tab closed it, so nothing waits for the rest of its output.
        let (reason, asked) = loop {
            tokio::select! {
                _ = prune.tick(), if resumes => sink.prune_resume(),
                _ = &mut write_failed => break (None, false),
                msg = input.recv() => match msg {
                    Some(Input::Data(d)) => writer.write(d),
                    Some(Input::Resize { cols, rows }) => {
                        let _ = master.resize(PtySize { rows: rows.max(1), cols: cols.max(1), pixel_width: 0, pixel_height: 0 });
                        rec.resize(cols, rows);
                    }
                    Some(Input::Close) | None => {
                        let _ = killer.kill();
                        break (None, true);
                    }
                },
                code = &mut exit_rx => {
                    let code = code.ok().flatten();
                    break (code.filter(|c| *c != 0).map(|c| format!("shell exited with status {c}")), false);
                }
            }
        };
        drop(writer);
        let close = move || drop(master);
        if asked {
            sink.closed(reason, false);
            super::finish(&app, &id);
            wait_for_output(close, reader_ended).await;
        } else {
            // The end is shown below the last of the output, and the shell's last command
            // ends before its programs are taken for ended.
            wait_for_output(close, reader_ended).await;
            sink.closed(reason, false);
            super::finish(&app, &id);
        }
        let _ = tauri::async_runtime::spawn_blocking(move || rec.finish()).await;
    });
    Ok(())
}

/// How long the end of a local session waits for the rest of its output before it ends
/// without it.
const READER_GRACE: std::time::Duration = std::time::Duration::from_secs(3);

/// Waits for the rest of a local session's output. Closing the pseudo terminal (`close`)
/// ends the output the reader thread sees, and the reader saves the log once it has read the
/// rest (`reader_ended`). Where that end never comes (a program the shell started keeps the
/// terminal open, or ConPTY keeps its output pipe open on some Windows builds), it gives up
/// after [`READER_GRACE`]. Returns whether the output ended.
async fn wait_for_output(
    close: impl FnOnce() + Send + 'static,
    reader_ended: tokio::sync::oneshot::Receiver<()>,
) -> bool {
    // Closing a pseudo console can wait for its console host to exit: not awaited, the
    // reader ending below says when it is done.
    drop(tauri::async_runtime::spawn_blocking(close));
    let ended = tokio::time::timeout(READER_GRACE, reader_ended)
        .await
        .is_ok();
    if !ended {
        log::info!("the terminal's output did not end: closing it without the rest");
    }
    ended
}

#[cfg(test)]
mod startup_tests {
    use super::*;
    use std::sync::Arc;
    use std::sync::atomic::{AtomicBool, Ordering};

    fn flag() -> (Arc<AtomicBool>, impl FnOnce() + Send + 'static) {
        let f = Arc::new(AtomicBool::new(false));
        let set = Arc::clone(&f);
        (f, move || set.store(true, Ordering::SeqCst))
    }

    #[tokio::test]
    async fn the_output_ends_when_the_reader_does() {
        let (closed, close) = flag();
        let (done, ended) = tokio::sync::oneshot::channel();
        done.send(()).unwrap_or_default();
        let start = tokio::time::Instant::now();
        assert!(wait_for_output(close, ended).await);
        assert!(start.elapsed() < READER_GRACE);
        // The pseudo terminal is closed on another thread, without waiting for it.
        for _ in 0..100 {
            if closed.load(Ordering::SeqCst) {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(closed.load(Ordering::SeqCst));
    }

    #[tokio::test(start_paused = true)]
    async fn output_that_never_ends_is_given_up_on() {
        let (_, close) = flag();
        let (done, ended) = tokio::sync::oneshot::channel::<()>();
        let start = tokio::time::Instant::now();
        assert!(!wait_for_output(close, ended).await);
        assert!(start.elapsed() >= READER_GRACE);
        drop(done);
    }

    /// A pipe end that blocks until `gate` opens, then fails every write.
    struct Stuck(std::sync::mpsc::Receiver<()>);

    impl Write for Stuck {
        fn write(&mut self, _: &[u8]) -> std::io::Result<usize> {
            let _ = self.0.recv();
            Err(std::io::ErrorKind::BrokenPipe.into())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[tokio::test]
    async fn a_blocked_write_holds_up_nothing_else() {
        let (gate, stuck) = std::sync::mpsc::channel();
        let (writer, mut failed) = PtyWriter::spawn(Box::new(Stuck(stuck)));
        // Neither queuing more nor dropping a handle waits for the blocked write.
        writer.write(vec![b'x'; 64 * 1024]);
        writer.write(b"more".to_vec());
        writer.clone().write(b"and more".to_vec());
        assert!(failed.try_recv().is_err());
        gate.send(()).expect("open");
        failed.await.expect("told");
        writer.write(b"after".to_vec());
    }

    #[test]
    fn startup_files_are_replaced_whole_and_only_when_changed() {
        let dir = tempfile::tempdir().expect("dir");
        let path = dir.path().join(".zshrc");
        write_startup_file(&path, b"one").expect("write");
        assert_eq!(std::fs::read(&path).expect("read"), b"one");
        let before = std::fs::metadata(&path).and_then(|m| m.modified()).ok();
        std::thread::sleep(std::time::Duration::from_millis(20));
        write_startup_file(&path, b"one").expect("write");
        assert_eq!(
            std::fs::metadata(&path).and_then(|m| m.modified()).ok(),
            before
        );
        write_startup_file(&path, b"two").expect("write");
        assert_eq!(std::fs::read(&path).expect("read"), b"two");
        // No temporary file is left behind.
        assert_eq!(std::fs::read_dir(dir.path()).expect("list").count(), 1);
    }

    /// A pipe end that hands what is written to it on to a channel.
    struct Capture(std::sync::mpsc::Sender<Vec<u8>>);

    impl Write for Capture {
        fn write(&mut self, data: &[u8]) -> std::io::Result<usize> {
            let _ = self.0.send(data.to_vec());
            Ok(data.len())
        }

        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }

    #[test]
    fn conpty_cursor_query_is_answered_and_hidden() {
        let (tx, rx) = std::sync::mpsc::channel();
        let (writer, _) = PtyWriter::spawn(Box::new(Capture(tx)));
        let rest = answer_startup_query(b"\x1b[6n\x1b[?9001hPS> ", &writer);
        assert_eq!(rest.as_deref(), Some(&b"\x1b[?9001hPS> "[..]));
        let wait = std::time::Duration::from_secs(5);
        assert_eq!(
            rx.recv_timeout(wait).ok().as_deref(),
            Some(&b"\x1b[1;1R"[..])
        );
        // Anything else is left for the terminal, which answers queries itself.
        assert_eq!(answer_startup_query(b"hello \x1b[6n", &writer), None);
        drop(writer);
        // The writer thread ends without writing anything more.
        assert!(rx.recv_timeout(wait).is_err());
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

#[cfg(test)]
mod tests {
    use super::*;
    use profiles::{EnvVar, ProfileKind};

    #[cfg(not(windows))]
    #[test]
    fn system_default_is_a_login_shell() {
        let c = system_shell(Some("/usr/bin/zsh".into()));
        assert_eq!(c.program, "/usr/bin/zsh");
        assert_eq!(c.args, ["-l"]);
        assert_eq!(system_shell(None).program, "/bin/sh");
        assert_eq!(system_shell(Some(" ".into())).program, "/bin/sh");
        assert!(system_shell(Some("/usr/bin/nu".into())).args.is_empty());
    }

    #[cfg(windows)]
    #[test]
    fn system_default_is_windows_powershell() {
        let c = system_shell(Some(r"C:\WINDOWS".into()));
        assert_eq!(
            c.program,
            r"C:\WINDOWS\System32\WindowsPowerShell\v1.0\powershell.exe"
        );
        assert_eq!(c.args, ["-NoLogo"]);
    }

    fn profile(program: &str, args: &[&str]) -> TerminalProfile {
        TerminalProfile {
            id: "p".into(),
            name: "P".into(),
            kind: ProfileKind::Custom,
            program: program.into(),
            args: args.iter().map(|a| (*a).to_owned()).collect(),
            cwd: None,
            env: vec![
                EnvVar {
                    name: "A".into(),
                    value: "1".into(),
                },
                EnvVar {
                    name: " ".into(),
                    value: "x".into(),
                },
            ],
            detected: false,
            hidden: false,
            theme: None,
        }
    }

    #[test]
    fn profiles_set_program_arguments_and_environment() {
        let mut p = profile(" /opt/homebrew/bin/fish ", &["-i"]);
        let c = shell_for(Some(&p), Some("/srv"), None);
        assert_eq!(c.program, "/opt/homebrew/bin/fish");
        assert_eq!(c.args, ["-i"]);
        assert_eq!(c.env, [("A".to_owned(), "1".to_owned())]);
        assert_eq!(c.cwd.as_deref(), Some("/srv"));
        // A profile's own directory wins over the one of the tab it was opened from.
        p.cwd = Some("~/src".into());
        let c = shell_for(Some(&p), Some("/srv"), None);
        assert_eq!(c.cwd.as_deref(), Some("~/src"));
        // Without a profile: the system shell in the requested directory.
        let c = shell_for(None, Some("/srv"), None);
        assert_eq!(c.cwd.as_deref(), Some("/srv"));
        assert!(c.env.is_empty());
    }

    #[test]
    fn login_shells_without_arguments_get_l_on_unix() {
        let c = shell_for(Some(&profile("/bin/zsh", &[])), None, None);
        if cfg!(windows) {
            assert!(c.args.is_empty());
        } else {
            assert_eq!(c.args, ["-l"]);
        }
    }

    #[test]
    fn wsl_profiles_start_in_linux() {
        let mut p = profile(r"C:\WINDOWS\System32\wsl.exe", &["-d", "Ubuntu"]);
        p.kind = ProfileKind::Wsl;
        let c = shell_for(Some(&p), Some("/home/me"), None);
        assert_eq!(c.args, ["-d", "Ubuntu", "--cd", "/home/me"]);
        assert_eq!(c.cwd, None);
        let c = shell_for(Some(&p), None, None);
        assert_eq!(c.args, ["-d", "Ubuntu", "--cd", "~"]);
    }

    fn shell_with_env(env: &[(&str, &str)]) -> ShellCmd {
        ShellCmd {
            program: "sh".into(),
            args: vec!["-i".into()],
            env: env
                .iter()
                .map(|(k, v)| ((*k).to_owned(), (*v).to_owned()))
                .collect(),
            cwd: None,
        }
    }

    #[test]
    fn shells_inherit_the_whole_environment() {
        let shell = shell_with_env(&[("TERM", "dumb"), ("SSHC_TEST_A", "profile")]);
        let integration = [("SSHC_TEST_A".to_owned(), "integration".to_owned())];
        let cmd = command(&shell, &integration);
        let ours = ["TERM", "COLORTERM", "TERM_PROGRAM", "SSHC_TEST_A"];
        for (name, value) in std::env::vars_os() {
            let shown = name.to_string_lossy();
            let got = cmd.get_env(&name);
            assert!(got.is_some(), "{shown} is not passed on");
            // On Windows the registry's current values may replace this process's (`Path`).
            if !cfg!(windows) && !ours.contains(&shown.as_ref()) {
                assert_eq!(got, Some(value.as_os_str()), "{shown} changed");
            }
        }
        // The profile's variables override Termwire's, the integration's override both.
        assert_eq!(cmd.get_env("TERM"), Some("dumb".as_ref()));
        assert_eq!(cmd.get_env("COLORTERM"), Some("truecolor".as_ref()));
        assert_eq!(cmd.get_env("TERM_PROGRAM"), Some("termwire".as_ref()));
        assert_eq!(cmd.get_env("SSHC_TEST_A"), Some("integration".as_ref()));
        assert_eq!(cmd.get_argv().len(), 2);
    }

    #[cfg(windows)]
    #[test]
    fn windows_shells_get_one_of_each_variable_and_system_root() {
        // A profile's `PATH` replaces the inherited `Path` instead of adding a second one.
        let cmd = command(&shell_with_env(&[("PATH", r"C:\tools")]), &[]);
        let paths: Vec<_> = cmd
            .iter_full_env_as_str()
            .filter(|(k, _)| k.eq_ignore_ascii_case("path"))
            .collect();
        assert_eq!(paths, [("PATH", r"C:\tools")]);
        assert!(cmd.get_env("SystemRoot").is_some());
        assert!(cmd.get_env("SYSTEMROOT").is_some());
        let problems = env_problems(cmd.iter_full_env_as_str(), true);
        assert!(problems.is_empty(), "{problems:?}");
    }

    fn windows_env() -> Vec<(&'static str, &'static str)> {
        vec![
            ("ALLUSERSPROFILE", r"C:\ProgramData"),
            ("APPDATA", r"C:\Users\u\AppData\Roaming"),
            ("ComSpec", r"C:\WINDOWS\system32\cmd.exe"),
            ("LOCALAPPDATA", r"C:\Users\u\AppData\Local"),
            ("Path", r"C:\WINDOWS\system32;C:\Users\u\scoop\shims"),
            ("PATHEXT", ".COM;.EXE;.BAT;.CMD"),
            ("SystemRoot", r"C:\WINDOWS"),
            ("TEMP", r"C:\Users\u\AppData\Local\Temp"),
            ("TMP", r"C:\Users\u\AppData\Local\Temp"),
            ("USERPROFILE", r"C:\Users\u"),
            ("windir", r"C:\WINDOWS"),
        ]
    }

    #[test]
    fn a_complete_windows_environment_has_no_problems() {
        assert!(env_problems(windows_env(), true).is_empty());
        // Names are compared without regard to case on Windows.
        let upper: Vec<(String, &str)> = windows_env()
            .into_iter()
            .map(|(k, v)| (k.to_uppercase(), v))
            .collect();
        assert!(env_problems(upper.iter().map(|(k, v)| (k.as_str(), *v)), true).is_empty());
    }

    #[test]
    fn missing_empty_and_repeated_windows_variables_are_reported() {
        let mut env = windows_env();
        env.retain(|(k, _)| *k != "SystemRoot");
        env.push(("PATH", r"C:\other"));
        for (k, v) in &mut env {
            if *k == "PATHEXT" {
                *v = " ";
            }
        }
        assert_eq!(
            env_problems(env, true),
            [
                "PATH is set more than once (also as Path)",
                "SystemRoot is not set",
                "PATHEXT is empty",
            ]
        );
    }

    #[test]
    fn unix_environments_need_path_and_keep_case() {
        assert!(env_problems([("PATH", "/usr/bin"), ("Path", "x")], false).is_empty());
        assert_eq!(
            env_problems([("Path", "/usr/bin")], false),
            ["PATH is not set"]
        );
        assert_eq!(env_problems([("PATH", "")], false), ["PATH is empty"]);
    }

    #[test]
    fn start_dir_requires_an_existing_absolute_directory() {
        let tmp = std::env::temp_dir();
        let tmp = tmp.to_string_lossy();
        assert_eq!(start_dir(Some(&tmp)), Some(tmp.as_ref().into()));
        let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
        assert_eq!(start_dir(Some("relative/dir")), home);
        assert_eq!(start_dir(Some("/definitely/not/here")), home);
        assert_eq!(start_dir(None), home);
        assert_eq!(start_dir(Some("~")), home);
    }
}
