// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal session commands.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::sessions::{
    self, Input, OpenSessionRequest, ProgramStatusSnapshot, PromptResponse, SessionChannel,
    SessionManager,
};
use tauri::{AppHandle, Manager, State};

const MAX_INPUT: usize = 1024 * 1024;

/// Opens a terminal session. Events (output, prompts, closure) arrive on `events`.
///
/// Async, so that it never runs on the main thread: starting a local shell forks the app and
/// writes the shell integration's files (on Windows it starts a console host), and the session
/// reads the vault for its host, profile and log key. On the main thread that held up the
/// window and every other command meanwhile, and tabs reopened on start opened one by one.
#[tauri::command]
#[specta::specta]
pub async fn session_open(
    app: AppHandle,
    window: tauri::Window,
    request: OpenSessionRequest,
    events: SessionChannel,
) -> CmdResult<String> {
    if request.cols == 0 || request.rows == 0 || request.cols > 1000 || request.rows > 1000 {
        return Err(CmdError::invalid("invalid terminal size"));
    }
    let window = window.label().to_owned();
    tauri::async_runtime::spawn_blocking(move || open(&app, &window, request, events))
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
}

/// Opens a session (see [`session_open`]), on a thread that may block.
fn open(
    app: &AppHandle,
    window: &str,
    request: OpenSessionRequest,
    events: SessionChannel,
) -> CmdResult<String> {
    let manager = app.state::<SessionManager>();
    let host_label = match &request.target {
        sessions::SessionTarget::Host { host_id } => uuid::Uuid::parse_str(host_id)
            .ok()
            .and_then(|u| {
                app.state::<crate::state::AppState>()
                    .with_vault(|v| Ok(v.get::<core_model::Host>(&u.to_string())?))
                    .ok()
                    .flatten()
            })
            .map(|h| {
                if h.label.is_empty() {
                    h.address
                } else {
                    h.label
                }
            }),
        _ => None,
    };
    let mut info = sessions::SessionInfo::for_target(&request.target, host_label);
    // A local terminal of the session host to attach to again: found first, as the session
    // takes over its id, shell integration nonce and control key (see `Takeover`).
    #[cfg(desktop)]
    let found = match &request.target {
        sessions::SessionTarget::Local {
            attach: Some(hosted),
            ..
        } => Some(sessions::hosted::lookup(app, hosted)?),
        _ => None,
    };
    #[cfg(mobile)]
    let found: Option<((), ())> = None;
    #[cfg(desktop)]
    match (&found, &request.target) {
        (Some((_, hosted)), _) => sessions::hosted::describe(hosted, &mut info),
        (None, sessions::SessionTarget::Local { profile_id, .. }) => {
            sessions::local::describe(app, profile_id.as_deref(), &mut info);
        }
        _ => {}
    }
    // A terminal `tw run` or an agent asked for (and is still waiting on) takes its label.
    let agents = app.state::<std::sync::Arc<crate::agent::AgentState>>();
    let control = request.control.clone().filter(|rid| {
        let (expected, label) = agents.opening_label(rid);
        if let Some(l) = label.filter(|_| expected) {
            info.label = l;
        }
        expected
    });
    #[cfg(desktop)]
    let takeover = found.as_ref().map(|(_, hosted)| {
        let meta = crate::session_host::Meta::read(hosted);
        sessions::Takeover {
            id: meta.terminal,
            nonce: Some(hosted.nonce.clone()),
            control_key: meta.control_key,
        }
    });
    #[cfg(mobile)]
    let takeover = None;
    let (id, input, sink) = manager.register(
        app,
        events,
        info,
        window,
        takeover,
        (request.cols, request.rows),
    );
    let started = match found {
        #[cfg(desktop)]
        Some((client, hosted)) => {
            sessions::hosted::attach(client, &hosted, (request.cols, request.rows)).map(|h| {
                let label = crate::session_host::Meta::read(&hosted).label;
                sessions::hosted::run(app, id.clone(), h, &label, input, sink);
            })
        }
        _ => sessions::spawn(app, id.clone(), request, input, sink),
    };
    if let Err(e) = started {
        manager.remove(&id);
        if let Some(rid) = &control {
            agents.terminal_opened(rid, Err(e.message.clone()));
        }
        return Err(e);
    }
    if let Some(rid) = &control {
        agents.terminal_opened(rid, Ok(id.clone()));
    }
    crate::mobile::update_keep_alive(app);
    Ok(id)
}

/// Sends keystrokes / pasted text to a session.
#[tauri::command]
#[specta::specta]
pub fn session_write(
    manager: State<'_, SessionManager>,
    id: String,
    data: String,
) -> CmdResult<()> {
    if data.len() > MAX_INPUT {
        return Err(CmdError::invalid("input too large"));
    }
    manager.send(&id, Input::Data(data.into_bytes()))
}

/// The terminal of session `id` parsed `bytes` more of its output (its background blocks'
/// included): the session reads on while the terminal keeps up (see `sessions::flow`).
#[tauri::command]
#[specta::specta]
pub fn session_ack(manager: State<'_, SessionManager>, id: String, bytes: u32) {
    manager.ack(&id, bytes as usize);
}

/// The user has seen the terminal of a session: the `done` and `error` status records its
/// programs reported go. Returns the records left.
#[tauri::command]
#[specta::specta]
pub fn session_status_seen(
    manager: State<'_, SessionManager>,
    id: String,
) -> CmdResult<ProgramStatusSnapshot> {
    manager.status_seen(&id)
}

/// The password saved for the host of a session (its own or its identity's, after group
/// inheritance), if it has one.
fn saved_password(
    app: &AppHandle,
    info: &sessions::SessionInfo,
) -> CmdResult<Option<core_model::SecretRef>> {
    let Some(host_id) = info.host_id.as_deref() else {
        return Ok(None);
    };
    Ok(match sessions::resolve::plan_for_host(app, host_id)? {
        sessions::resolve::Plan::Ssh(plan) => plan.hops.last().and_then(|h| h.password),
        sessions::resolve::Plan::Telnet(_) => None,
    })
}

/// Whether the host of session `id` has a saved password the terminal can offer at a
/// password prompt. Never returns the password.
#[tauri::command]
#[specta::specta]
pub async fn session_has_password(app: AppHandle, id: String) -> bool {
    let Some((info, _)) = app.state::<SessionManager>().get(&id) else {
        return false;
    };
    // Plans the connection from the vault: not on the main thread.
    tauri::async_runtime::spawn_blocking(move || {
        saved_password(&app, &info).ok().flatten().is_some()
    })
    .await
    .unwrap_or(false)
}

/// Types the password saved for the session's host into the session, followed by Enter, when
/// its last line is a password prompt (`[sudo] password for me:`). The password goes from
/// the vault straight to the session and never reaches the web UI. Refused at the shell's
/// own prompt (with shell integration), where it would end up on the command line.
///
/// The prompt is only text in the terminal, which the server (or a compromised UI, by typing
/// `printf 'Password: '; cat`) can print, and whatever reads the terminal gets the password:
/// another server after `ssh`, or a program that echoes it. So the user confirms each fill in a
/// native dialog that names the host, the prompt and the command running.
#[tauri::command]
#[specta::specta]
pub async fn session_fill_password(
    app: AppHandle,
    manager: State<'_, SessionManager>,
    id: String,
) -> CmdResult<()> {
    let waiting = |manager: &SessionManager| -> CmdResult<(String, Option<String>)> {
        let (_, blocks) = manager
            .get(&id)
            .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
        let b = blocks.lock();
        if b.has_integration() && !b.is_running() {
            return Err(CmdError::invalid("no command is waiting for a password"));
        }
        let last = b.tail(1).pop().unwrap_or_default();
        if !term_intel::password_prompt::is_password_prompt(&last) {
            return Err(CmdError::invalid(
                "the terminal is not asking for a password",
            ));
        }
        Ok((last, b.running().map(|r| r.command)))
    };
    let (prompt, command) = waiting(&manager)?;
    let (info, _) = manager
        .get(&id)
        .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "session not found"))?;
    let secret = saved_password(&app, &info)?
        .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "no password is saved for this host"))?;
    let mut message = format!(
        "Type the saved password of “{}” into this terminal?\n\nThe terminal shows: {}",
        crate::confirm::shown(&info.label, 80),
        crate::confirm::shown(&prompt, 120),
    );
    if let Some(command) = command.filter(|c| !c.trim().is_empty()) {
        message.push_str("\nRunning: ");
        message.push_str(&crate::confirm::shown(&command, 160));
    }
    message.push_str(
        "\n\nThe password goes to whatever reads the terminal now, which may be another \
         server (after ssh to it) or a program that shows what it reads.",
    );
    if !crate::confirm::native_confirm(&app, "Type the saved password?", &message, "Type it").await
    {
        return Err(CmdError::new(
            ErrorCode::Cancelled,
            "the password was not typed",
        ));
    }
    // Still the same prompt: nothing ran meanwhile that the user did not see.
    if waiting(&manager)?.0 != prompt {
        return Err(CmdError::invalid(
            "the terminal changed; offer the password again",
        ));
    }
    let mut data = app
        .state::<crate::state::AppState>()
        .with_vault(|v| Ok(v.get_secret(secret)?))?;
    data.push(b'\r');
    // Moved, not copied: the only copy left is the one the session writes (as typed input).
    manager.send(&id, Input::Data(std::mem::take(&mut *data)))
}

/// Resizes the remote pseudo terminal.
#[tauri::command]
#[specta::specta]
pub fn session_resize(
    manager: State<'_, SessionManager>,
    jobs: State<'_, sessions::jobs::Jobs>,
    id: String,
    cols: u16,
    rows: u16,
) -> CmdResult<()> {
    if cols == 0 || rows == 0 || cols > 1000 || rows > 1000 {
        return Err(CmdError::invalid("invalid terminal size"));
    }
    manager.send(&id, Input::Resize { cols, rows })?;
    // Its background blocks' hidden terminals are as wide.
    jobs.resized(&id, cols, rows);
    Ok(())
}

/// Stops background block `job` of terminal `id`: interrupts it (Ctrl+C) or kills it with every
/// process it started. Works at any time, whatever the terminal's shell is doing.
#[tauri::command]
#[specta::specta]
pub fn job_stop(
    jobs: State<'_, sessions::jobs::Jobs>,
    id: String,
    job: String,
    how: sessions::jobs::Stop,
) -> CmdResult<()> {
    jobs.stop(&id, &job, how)
}

/// Closes a session.
#[tauri::command]
#[specta::specta]
pub fn session_close(manager: State<'_, SessionManager>, id: String) -> CmdResult<()> {
    // Closing an already-finished session is not an error.
    let _ = manager.send(&id, Input::Close);
    Ok(())
}

/// Answers a prompt (host key decision, keyboard-interactive answers).
#[tauri::command]
#[specta::specta]
pub fn session_respond(
    manager: State<'_, SessionManager>,
    id: String,
    prompt_id: String,
    response: PromptResponse,
) -> CmdResult<()> {
    manager.respond(&id, &prompt_id, response)
}

#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct SerialPort {
    pub path: String,
    pub description: Option<String>,
}

/// Finds the shells installed on this computer for terminal profiles (none on mobile, which
/// has no local terminals). Runs off the main thread: on Windows it asks `wsl.exe` for its
/// distributions, which is given a few seconds at most.
#[tauri::command]
#[specta::specta]
pub async fn terminal_profiles_detect() -> CmdResult<Vec<sessions::profiles::TerminalProfile>> {
    if cfg!(mobile) {
        return Ok(Vec::new());
    }
    tauri::async_runtime::spawn_blocking(sessions::profiles::detect_system)
        .await
        .map_err(|e| CmdError::internal(e.to_string()))
}

// Async so that it never runs on the main thread: on Android, listing calls into the native
// plugin, which itself needs the main thread.
/// Serial ports available on this device (attached USB serial adapters on Android).
#[tauri::command]
#[specta::specta]
pub async fn serial_list_ports(app: AppHandle) -> CmdResult<Vec<SerialPort>> {
    let ports = sessions::serial::list_ports(&app)
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(ports
        .into_iter()
        .map(|p| SerialPort {
            path: p.path,
            description: p.description,
        })
        .collect())
}

/// A local terminal that runs in the session host (Settings → General → Background
/// terminals).
#[derive(Debug, Clone, serde::Serialize, specta::Type)]
#[serde(rename_all = "camelCase")]
pub struct BackgroundTerminal {
    /// Its id in the host (a tab's `hosted`).
    pub id: String,
    /// The tab's default name (the terminal profile's, or the program's).
    pub label: String,
    pub profile_id: Option<String>,
    /// The shell (`zsh`, `powershell`, …).
    pub shell: Option<String>,
    /// The title the shell or program set last.
    pub title: Option<String>,
    /// The working directory the shell reported last (with shell integration).
    pub cwd: Option<String>,
    /// The command running (with shell integration).
    pub running: Option<String>,
    /// Unix milliseconds.
    pub started_at: f64,
    /// A tab of this app shows it.
    pub attached: bool,
    /// It runs in the host of an earlier version of Termwire.
    pub older: bool,
}

/// The local terminals of the open vault that run in the session host (none on mobile).
#[tauri::command]
#[specta::specta]
pub async fn session_host_list(app: AppHandle) -> CmdResult<Vec<BackgroundTerminal>> {
    #[cfg(desktop)]
    {
        let Some(owner) = crate::session_host::owner(&app) else {
            return Err(CmdError::new(ErrorCode::Locked, "the vault is locked"));
        };
        let hosts = app.state::<crate::session_host::Hosts>();
        let own = env!("CARGO_PKG_VERSION");
        let all = hosts.list(&owner).await;
        // A background block belongs to its terminal and comes back with it. One whose terminal
        // ended is listed as a terminal of its own (it can be opened as a tab).
        let ids: std::collections::HashSet<String> =
            all.iter().map(|(_, info)| info.id.to_string()).collect();
        let mut out: Vec<BackgroundTerminal> = all
            .into_iter()
            .filter(|(_, info)| {
                crate::session_host::Meta::read(info)
                    .job
                    .is_none_or(|j| !ids.contains(&j.parent))
            })
            .map(|(client, info)| {
                let meta = crate::session_host::Meta::read(&info);
                BackgroundTerminal {
                    id: info.id.to_string(),
                    label: meta.label,
                    profile_id: meta.profile_id,
                    shell: meta.shell,
                    title: info.title,
                    cwd: info.cwd,
                    running: info.running,
                    started_at: info.started_at as f64,
                    attached: info.attached,
                    older: client.welcome().build != own,
                }
            })
            .collect();
        out.sort_by(|a, b| a.started_at.total_cmp(&b.started_at));
        Ok(out)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Ok(Vec::new())
    }
}

/// Ends a local terminal of the open vault that runs in the session host (its tab, if one
/// shows it, sees it end).
#[tauri::command]
#[specta::specta]
pub async fn session_host_end(app: AppHandle, id: String) -> CmdResult<()> {
    #[cfg(desktop)]
    {
        let owner = crate::session_host::owner(&app)
            .ok_or_else(|| CmdError::new(ErrorCode::Locked, "the vault is locked"))?;
        let id = session_host::SessionId::parse(&id)
            .ok_or_else(|| CmdError::invalid("invalid terminal id"))?;
        app.state::<crate::session_host::Hosts>()
            .end(&owner, id)
            .await
    }
    #[cfg(mobile)]
    {
        let _ = (app, id);
        Err(CmdError::new(
            ErrorCode::Unsupported,
            "local terminals are not available on this platform",
        ))
    }
}
