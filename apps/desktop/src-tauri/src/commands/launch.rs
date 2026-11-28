// SPDX-License-Identifier: GPL-3.0-or-later
//! Tabs requested from outside the app, and the "Default terminal" settings.

use crate::error::{CmdError, CmdResult};
use crate::launch::types::{DefaultTerminalStatus, LaunchRequest, OsIntegration};
use crate::state::AppState;
use tauri::State;

/// Takes the tabs other programs asked for (command line, second launch, `ssh://` links).
/// Returns nothing while the vault is locked: the requests wait for the unlock.
#[tauri::command]
#[specta::specta]
pub fn launch_take_pending(
    app: tauri::AppHandle,
    state: State<'_, AppState>,
) -> Vec<LaunchRequest> {
    if state.with_vault(|_| Ok(())).is_err() {
        return Vec::new();
    }
    #[cfg(desktop)]
    {
        use tauri::Manager;
        app.try_state::<crate::launch::LaunchQueue>()
            .map(|q| q.take())
            .unwrap_or_default()
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Vec::new()
    }
}

/// Which OS integrations are in place (empty on mobile).
#[tauri::command]
#[specta::specta]
pub async fn default_terminal_status() -> CmdResult<DefaultTerminalStatus> {
    #[cfg(desktop)]
    {
        tauri::async_runtime::spawn_blocking(crate::launch::integration::status)
            .await
            .map_err(|e| CmdError::internal(e.to_string()))
    }
    #[cfg(mobile)]
    {
        Ok(DefaultTerminalStatus {
            integrations: Vec::new(),
            has_os_settings: false,
        })
    }
}

/// Switches an OS integration on or off and returns the new state.
#[tauri::command]
#[specta::specta]
pub async fn default_terminal_set(
    integration: OsIntegration,
    enabled: bool,
) -> CmdResult<DefaultTerminalStatus> {
    #[cfg(desktop)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            crate::launch::integration::set(integration, enabled).map_err(CmdError::internal)?;
            Ok(crate::launch::integration::status())
        })
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
    }
    #[cfg(mobile)]
    {
        let _ = (integration, enabled);
        Err(CmdError::new(
            crate::error::ErrorCode::Unsupported,
            "not available on this platform",
        ))
    }
}

/// Opens the OS page where the user picks Vaultport as the default (Windows: Default apps).
#[tauri::command]
#[specta::specta]
pub fn default_terminal_open_settings(app: tauri::AppHandle) -> CmdResult<()> {
    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;
        let url = crate::launch::integration::os_settings_url()
            .ok_or_else(|| CmdError::invalid("this OS has no such settings page"))?;
        app.opener()
            .open_url(url, None::<&str>)
            .map_err(|e| CmdError::internal(e.to_string()))
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(CmdError::invalid("this OS has no such settings page"))
    }
}
