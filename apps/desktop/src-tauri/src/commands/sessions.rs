// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal session commands.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::sessions::{
    self, Input, OpenSessionRequest, ProgramStatusSnapshot, PromptResponse, SessionEvent,
    SessionManager,
};
use tauri::ipc::Channel;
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
    events: Channel<SessionEvent>,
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
    events: Channel<SessionEvent>,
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
    #[cfg(desktop)]
    if let sessions::SessionTarget::Local { profile_id, .. } = &request.target {
        sessions::local::describe(app, profile_id.as_deref(), &mut info);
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
    let (id, input, sink) = manager.register(app, events, info, window);
    if let Err(e) = sessions::spawn(app, id.clone(), request, input, sink) {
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
pub fn session_has_password(
    app: AppHandle,
    manager: State<'_, SessionManager>,
    id: String,
) -> bool {
    manager
        .get(&id)
        .is_some_and(|(info, _)| saved_password(&app, &info).ok().flatten().is_some())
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
    id: String,
    cols: u16,
    rows: u16,
) -> CmdResult<()> {
    if cols == 0 || rows == 0 || cols > 1000 || rows > 1000 {
        return Err(CmdError::invalid("invalid terminal size"));
    }
    manager.send(&id, Input::Resize { cols, rows })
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
