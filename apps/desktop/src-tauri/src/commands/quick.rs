// SPDX-License-Identifier: GPL-3.0-or-later
//! The quick terminal (see [`crate::quick`]): its settings, and showing and hiding it.

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::quick::geometry::Grip;
use crate::quick::{QuickTerminalDragMode, QuickTerminalSettings, QuickTerminalStatus};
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
            hotkey: None,
            default_hotkey: crate::quick::default_hotkey().to_owned(),
            registered: false,
            problem: None,
            rejected: None,
            toggle_command: String::new(),
            placed: false,
            compositor_places: false,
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

/// Starts moving (its grab bar) or resizing (an edge or corner) the quick terminal, from its
/// window on a press of the primary button. With `tracked`, the window then reports each
/// pointer move and the release.
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_drag_start(
    app: AppHandle,
    window: tauri::Window,
    grip: Grip,
) -> CmdResult<QuickTerminalDragMode> {
    only_quick(&window)?;
    #[cfg(desktop)]
    {
        crate::quick::drag_start(&app, grip)
    }
    #[cfg(mobile)]
    {
        let _ = (app, grip);
        Err(unsupported())
    }
}

/// The pointer moved during a tracked drag: the window follows it (the core reads the
/// pointer itself).
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_drag_move(app: AppHandle, window: tauri::Window) -> CmdResult<()> {
    only_quick(&window)?;
    #[cfg(desktop)]
    {
        crate::quick::drag_move(&app)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(unsupported())
    }
}

/// The button was released: the drag ends and where the window is now is remembered.
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_drag_end(app: AppHandle, window: tauri::Window) -> CmdResult<()> {
    only_quick(&window)?;
    #[cfg(desktop)]
    crate::quick::drag_end(&app);
    #[cfg(mobile)]
    let _ = app;
    Ok(())
}

/// Forgets where the user moved and sized the quick terminal: it shows centred again.
#[tauri::command]
#[specta::specta]
pub fn quick_terminal_reset_placement(app: AppHandle) -> CmdResult<()> {
    #[cfg(desktop)]
    {
        crate::quick::reset_placement(&app)
    }
    #[cfg(mobile)]
    {
        let _ = app;
        Err(unsupported())
    }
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
