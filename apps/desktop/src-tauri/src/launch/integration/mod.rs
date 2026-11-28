// SPDX-License-Identifier: GPL-3.0-or-later
//! Registers Vaultport with the OS as a terminal and `ssh://` handler, as far as each OS
//! allows. Every change is per user and switched off again by the same setting.

#[cfg(any(test, target_os = "linux"))]
pub mod linux;
#[cfg(any(test, target_os = "macos"))]
pub mod macos;
#[cfg(any(test, windows))]
pub mod windows;

use super::types::{DefaultTerminalStatus, OsIntegration};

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

/// The OS page where the user confirms a default app, if there is one.
pub fn os_settings_url() -> Option<&'static str> {
    // Windows 11 opens Vaultport's own page in Default apps.
    cfg!(windows).then_some("ms-settings:defaultapps?registeredAppUser=Vaultport")
}
