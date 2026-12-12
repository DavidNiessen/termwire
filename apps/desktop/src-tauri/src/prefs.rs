// SPDX-License-Identifier: GPL-3.0-or-later
//! Typed, read-only views of the settings documents the web UI writes to the vault.
//!
//! The defaults here must match the `DEFAULT_*` objects in the TypeScript settings modules:
//! a missing document, a missing field or a locked vault all read as the default.

use crate::state::AppState;
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tauri::Manager;

/// The `security` settings document (`features/settings/security.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
#[cfg_attr(mobile, allow(dead_code))]
pub struct SecurityPrefs {
    pub lock_on_sleep: bool,
    pub lock_on_screen_lock: bool,
}

impl Default for SecurityPrefs {
    fn default() -> Self {
        Self {
            lock_on_sleep: true,
            lock_on_screen_lock: true,
        }
    }
}

/// The `terminal` settings document (`features/terminal/settings.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TerminalPrefs {
    pub shell_integration: bool,
    pub import_history: bool,
    pub detect_os: bool,
    /// Suggestions while typing (also opens an SFTP channel on SSH sessions for them).
    pub autocomplete: bool,
    /// Who draws the prompt: Termwire (its context chips) or the shell (`PS1`).
    pub prompt: PromptStyle,
    /// Commands show as blocks: Termwire edits the command line itself (bash and zsh).
    pub block_rendering: bool,
    /// Reopen the terminal tabs that were open, after unlocking.
    pub restore_tabs: bool,
    /// Reopened terminals run the programs that registered how to restore them (`OSC 7577`).
    pub resume_programs: bool,
    /// Local terminals run in the session host and keep running when the app closes.
    pub keep_running: bool,
}

impl TerminalPrefs {
    /// Whether new terminals offer their programs to register for resuming: tabs are reopened
    /// on start with "Resume programs", and Termwire does not run as root (a program resumed
    /// there would run with every right).
    pub fn offers_resume(&self) -> bool {
        self.restore_tabs && self.resume_programs && !running_as_root()
    }

    /// Whether new local terminals run in the session host, to keep running when the app
    /// quits, crashes or updates: tabs are reopened on start (which attaches them again) with
    /// "Keep local terminals running" (on by default).
    #[cfg_attr(mobile, allow(dead_code))]
    pub fn keeps_running(&self) -> bool {
        self.restore_tabs && self.keep_running
    }
}

/// Whether this process runs as root (Unix).
fn running_as_root() -> bool {
    #[cfg(unix)]
    {
        rustix::process::geteuid().is_root()
    }
    #[cfg(not(unix))]
    {
        false
    }
}

/// Who draws the prompt (`features/terminal/settings.ts`).
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PromptStyle {
    /// Termwire's context chips above the line typed on.
    #[default]
    Termwire,
    /// The shell's own prompt.
    Shell,
}

impl Default for TerminalPrefs {
    fn default() -> Self {
        Self {
            shell_integration: true,
            import_history: false,
            detect_os: true,
            autocomplete: true,
            prompt: PromptStyle::Termwire,
            block_rendering: true,
            restore_tabs: true,
            resume_programs: true,
            keep_running: true,
        }
    }
}

/// The `logging` settings document (`features/settings/logging.ts`).
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct LoggingPrefs {
    pub enabled: bool,
    /// How many logs to keep that are not bookmarked (the most recent ones).
    pub keep_count: u32,
    /// The most all logs together may take up, in MiB.
    pub max_size_mb: u32,
}

impl Default for LoggingPrefs {
    fn default() -> Self {
        Self {
            enabled: true,
            keep_count: 100,
            max_size_mb: 1024,
        }
    }
}

impl LoggingPrefs {
    /// Range of [`Self::keep_count`] (as the settings offer it).
    pub const KEEP_COUNT: std::ops::RangeInclusive<u32> = 1..=10_000;
    /// Range of [`Self::max_size_mb`] (10 MiB to 1 TiB).
    pub const MAX_SIZE_MB: std::ops::RangeInclusive<u32> = 10..=1_048_576;

    /// What to delete when a session ends, with the numbers brought into range.
    pub fn retention(&self) -> session_log::RetentionPolicy {
        let clamp = |v: u32, r: &std::ops::RangeInclusive<u32>| v.clamp(*r.start(), *r.end());
        session_log::RetentionPolicy {
            keep_last: Some(clamp(self.keep_count, &Self::KEEP_COUNT) as usize),
            max_total_bytes: Some(u64::from(clamp(self.max_size_mb, &Self::MAX_SIZE_MB)) << 20),
        }
    }
}

#[cfg_attr(mobile, allow(dead_code))]
pub const SECURITY: &str = "security";
pub const TERMINAL: &str = "terminal";
pub const LOGGING: &str = "logging";
/// Terminal profiles (device-only; see [`crate::sessions::profiles::ProfilesPrefs`]).
#[cfg_attr(mobile, allow(dead_code))]
pub const PROFILES: &str = "terminalProfiles";

/// Parses a settings document, falling back to the defaults for anything unreadable.
pub fn parse<T: DeserializeOwned + Default>(value: Option<serde_json::Value>) -> T {
    value
        .and_then(|v| serde_json::from_value(v).ok())
        .unwrap_or_default()
}

/// Reads the settings document `name` from the open vault.
pub fn load<T: DeserializeOwned + Default>(app: &tauri::AppHandle, name: &str) -> T {
    let state = app.state::<AppState>();
    parse(
        state
            .with_vault(|v| Ok(v.get_settings(name)?))
            .ok()
            .flatten(),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn missing_documents_use_defaults() {
        assert!(parse::<SecurityPrefs>(None).lock_on_sleep);
        assert!(parse::<SecurityPrefs>(None).lock_on_screen_lock);
        assert!(parse::<LoggingPrefs>(None).enabled);
        let t = parse::<TerminalPrefs>(None);
        assert_eq!(t, TerminalPrefs::default());
        assert!(t.detect_os && !t.import_history && t.shell_integration && t.autocomplete);
    }

    #[test]
    fn new_vaults_reopen_tabs_and_keep_local_terminals_running() {
        // As `DEFAULT_TERMINAL_SETTINGS` in features/terminal/settings.ts.
        let t = parse::<TerminalPrefs>(None);
        assert!(t.restore_tabs && t.resume_programs);
        assert!(t.keeps_running());
        // A saved choice to turn it off is kept, and with it the terminals end with the app.
        let t: TerminalPrefs = parse(Some(json!({ "restoreTabs": false })));
        assert!(!t.restore_tabs);
        assert!(!t.keeps_running());
        assert!(!t.offers_resume());
    }

    #[test]
    fn partial_documents_keep_other_defaults() {
        let t: TerminalPrefs = parse(Some(json!({
            "theme": "nord",
            "importHistory": true,
        })));
        assert!(t.import_history);
        assert!(t.detect_os);
        assert!(t.shell_integration);
        let s: SecurityPrefs = parse(Some(json!({ "lockOnSleep": false, "autoLockMinutes": 5 })));
        assert!(!s.lock_on_sleep);
        assert!(s.lock_on_screen_lock);
        let l: LoggingPrefs = parse(Some(json!({ "enabled": false })));
        assert!(!l.enabled);
        assert_eq!(l.keep_count, 100);
        assert_eq!(l.max_size_mb, 1024);
    }

    #[test]
    fn log_retention_comes_from_the_settings_in_range() {
        let r = LoggingPrefs::default().retention();
        assert_eq!(r.keep_last, Some(100));
        assert_eq!(r.max_total_bytes, Some(1024 * 1024 * 1024));
        let l: LoggingPrefs = parse(Some(json!({ "keepCount": 0, "maxSizeMb": 5_000_000 })));
        let r = l.retention();
        assert_eq!(r.keep_last, Some(1));
        assert_eq!(r.max_total_bytes, Some(1_048_576 << 20));
    }

    #[test]
    fn invalid_documents_use_defaults() {
        assert!(parse::<LoggingPrefs>(Some(json!("on"))).enabled);
        assert!(parse::<SecurityPrefs>(Some(json!({ "lockOnSleep": "no" }))).lock_on_sleep);
    }
}
