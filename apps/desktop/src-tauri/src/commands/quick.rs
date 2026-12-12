// SPDX-License-Identifier: GPL-3.0-or-later
//! The quick terminal (see [`crate::quick`]): its settings, and showing and hiding it.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::quick::{QuickTerminalSettings, QuickTerminalStatus};
use tauri::AppHandle;

#[cfg(mobile)]
fn unsupported() -> CmdError {
    CmdError::new(
        ErrorCode::Unsupported,
        "the quick terminal is a desktop feature",
    )
}

/// The quick terminal's settings and whether its hotkey is registered.
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_status(app: AppHandle) -> QuickTerminalStatus {
    #[cfg(desktop)]
    {
        crate::quick::status(&app)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        QuickTerminalStatus {
            supported: false,
            hotkeys: crate::quick::HotkeySupport::Unsupported,
            settings: QuickTerminalSettings::default(),
            registered: false,
            problem: None,
            rejected: None,
            toggle_command: String::new(),
        }
    }
}

/// Saves the quick terminal's settings and registers its hotkey. A hotkey that cannot be used
/// is not saved (`rejected` says why); one the OS refuses is saved (`problem` says so).
#[tauri::command]
#[specta::specta]
pub async fn quick_terminal_save(
    app: AppHandle,
    settings: QuickTerminalSettings,
) -> CmdResult<QuickTerminalStatus> {
    #[cfg(desktop)]
    {
        crate::quick::save(&app, settings)
    }
    #[cfg(mobile)]
    {
        let _ = (app, settings);
        Err(unsupported())
    }
}

/// Shows the quick terminal, or hides it if it has the focus.
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_toggle(app: AppHandle) -> CmdResult<()> {
    #[cfg(desktop)]
    {
        crate::quick::toggle(&app);
        Ok(())
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(unsupported())
    }
}

/// Hides the quick terminal (from its own window: its shell ended).
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_hide(app: AppHandle, window: tauri::Window) -> CmdResult<()> {
    only_quick(&window)?;
    #[cfg(desktop)]
    crate::quick::hide(&app);
    #[cfg(mobile)]
    let _ = app;
    Ok(())
}

/// Hides the quick terminal and shows the main window, to unlock the vault there.
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_open_main(app: AppHandle, window: tauri::Window) -> CmdResult<()> {
    only_quick(&window)?;
    #[cfg(desktop)]
    crate::quick::open_main(&app);
    #[cfg(mobile)]
    let _ = app;
    Ok(())
}

/// Commands only the quick terminal's own window uses.
fn only_quick(window: &tauri::Window) -> CmdResult<()> {
    if window.label() == crate::quick::LABEL {
        Ok(())
    } else {
        Err(CmdError::new(
            ErrorCode::Invalid,
            "only the quick terminal can do this",
        ))
    }
}
