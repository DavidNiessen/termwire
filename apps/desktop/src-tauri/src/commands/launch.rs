// SPDX-License-Identifier: GPL-3.0-or-later
//! Tabs requested from outside the app, and the "Default terminal" and "Open files with
//! Termwire" settings.

use crate::error::{CmdError, CmdResult};
use crate::launch::types::{
    DefaultTerminalStatus, FileAssociation, FileAssociationsStatus, LaunchRequest, OsIntegration,
};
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

/// Which file types open in Termwire's editor (empty on mobile).
#[tauri::command]
#[specta::specta]
pub async fn file_associations_status() -> CmdResult<FileAssociationsStatus> {
    #[cfg(desktop)]
    {
        tauri::async_runtime::spawn_blocking(crate::launch::integration::file_status)
            .await
            .map_err(|e| CmdError::internal(e.to_string()))
    }
    #[cfg(mobile)]
    {
        Ok(FileAssociationsStatus {
            associations: Vec::new(),
            has_os_settings: false,
        })
    }
}

/// Switches a file association on or off and returns the new state.
#[tauri::command]
#[specta::specta]
pub async fn file_associations_set(
    association: FileAssociation,
    enabled: bool,
) -> CmdResult<FileAssociationsStatus> {
    #[cfg(desktop)]
    {
        tauri::async_runtime::spawn_blocking(move || {
            crate::launch::integration::set_files(association, enabled)
                .map_err(CmdError::internal)?;
            Ok(crate::launch::integration::file_status())
        })
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?
    }
    #[cfg(mobile)]
    {
        let _ = (association, enabled);
        Err(CmdError::new(
            crate::error::ErrorCode::Unsupported,
            "not available on this platform",
        ))
    }
}

/// Opens the OS page where the user picks Termwire as the default (Windows: Default apps), for
/// the terminal and for file types alike.
#[tauri::command]
#[specta::specta]
pub async fn default_terminal_open_settings(app: tauri::AppHandle) -> CmdResult<()> {
    #[cfg(desktop)]
    {
        use tauri_plugin_opener::OpenerExt;
        let url = crate::launch::integration::os_settings_url()
            .ok_or_else(|| CmdError::invalid("this OS has no such settings page"))?;
        // Starts a program (e.g. `xdg-open`): not on the main thread.
        crate::commands::run_blocking(move || {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|e| CmdError::internal(e.to_string()))
        })
        .await
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(CmdError::invalid("this OS has no such settings page"))
    }
}
