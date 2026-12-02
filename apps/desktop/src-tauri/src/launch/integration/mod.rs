// SPDX-License-Identifier: GPL-3.0-or-later
//! Registers Termwire with the OS as a terminal and `ssh://` handler, and its editor for file
//! types, as far as each OS allows. Every change is per user and switched off again by the
//! same setting.

pub mod file_types;
#[cfg(any(test, target_os = "linux"))]
pub mod linux;
#[cfg(any(test, target_os = "macos"))]
pub mod macos;
#[cfg(any(test, windows))]
pub mod windows;

use super::types::{DefaultTerminalStatus, FileAssociation, FileAssociationsStatus, OsIntegration};

/// Which file types open in Termwire's editor.
pub fn file_status() -> FileAssociationsStatus {
    #[cfg(windows)]
    let associations = windows::file_status();
    #[cfg(target_os = "linux")]
    let associations = linux::file_status();
    #[cfg(target_os = "macos")]
    let associations = macos::file_status();
    FileAssociationsStatus {
        associations,
        has_os_settings: cfg!(windows),
    }
}

/// Switches one file association on or off.
pub fn set_files(id: FileAssociation, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    return windows::set_files(id, enabled);
    #[cfg(target_os = "linux")]
    return linux::set_files(id, enabled);
    #[cfg(target_os = "macos")]
    return macos::set_files(id, enabled);
}

/// The current registration state.
pub fn status() -> DefaultTerminalStatus {
    #[cfg(windows)]
    let integrations = windows::status();
    #[cfg(target_os = "linux")]
    let integrations = linux::status();
    #[cfg(target_os = "macos")]
    let integrations = macos::status();
    DefaultTerminalStatus {
        integrations,
        has_os_settings: cfg!(windows),
    }
}

/// Switches one integration on or off.
pub fn set(id: OsIntegration, enabled: bool) -> Result<(), String> {
    #[cfg(windows)]
    return windows::set(id, enabled);
    #[cfg(target_os = "linux")]
    return linux::set(id, enabled);
    #[cfg(target_os = "macos")]
    return macos::set(id, enabled);
}

/// Brings registrations made by older versions up to date (run once at startup).
pub fn upgrade() {
    #[cfg(windows)]
    windows::upgrade();
}

/// The OS page where the user confirms a default app, if there is one.
pub fn os_settings_url() -> Option<&'static str> {
    // Windows 11 opens Termwire's own page in Default apps.
    cfg!(windows).then_some("ms-settings:defaultapps?registeredAppUser=Termwire")
}
