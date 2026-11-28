// SPDX-License-Identifier: GPL-3.0-or-later
//! Terminal session commands.

use crate::error::{CmdError, CmdResult};
use crate::sessions::{
    self, Input, OpenSessionRequest, PromptResponse, SessionEvent, SessionManager,
};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State};

const MAX_INPUT: usize = 1024 * 1024;

/// Opens a terminal session. Events (output, prompts, closure) arrive on `events`.
#[tauri::command]
#[specta::specta]
pub fn session_open(
    app: AppHandle,
    manager: State<'_, SessionManager>,
    request: OpenSessionRequest,
    events: Channel<SessionEvent>,
) -> CmdResult<String> {
    if request.cols == 0 || request.rows == 0 || request.cols > 1000 || request.rows > 1000 {
        return Err(CmdError::invalid("invalid terminal size"));
    }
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
    #[cfg_attr(mobile, allow(unused_mut))]
    let mut info = sessions::SessionInfo::for_target(&request.target, host_label);
    #[cfg(desktop)]
    if let sessions::SessionTarget::Local { profile_id, .. } = &request.target {
        sessions::local::describe(&app, profile_id.as_deref(), &mut info);
    }
    let (id, input, sink) = manager.register(events, info);
    if let Err(e) = sessions::spawn(&app, id.clone(), request, input, sink) {
        manager.remove(&id);
        return Err(e);
    }
    crate::mobile::update_keep_alive(&app);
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
