// SPDX-License-Identifier: GPL-3.0-or-later
//! The quick terminal: a terminal window that drops in over other apps on a system-wide hotkey
//! (or `termwire --toggle-quick`), and hides again on the same hotkey or when it loses focus
//! (Settings → Terminal → Quick terminal; desktop only). The user moves it by its grab bar and
//! resizes it from its edges; it comes back where it was left, always wholly on a screen (see
//! [`geometry`]).
//!
//! It is a window of its own (label [`LABEL`]) showing the same UI in its quick mode
//! (`index.html?window=quick`): one local shell with the chosen terminal profile, kept alive
//! while the window is hidden. Like every other terminal it needs the unlocked vault: locking
//! closes its session (the core closes them all), and while the vault is locked the window
//! offers to unlock in the main window.
//!
//! The settings are device-local and live outside the vault (`quick-terminal.json` in the app
//! data folder), because the hotkey has to work before the vault is unlocked. They hold no
//! secrets. Where the window was left is kept next to them (`quick-terminal-window.json`), apart
//! from the settings the UI saves. Only the core registers the hotkey and moves the window: the
//! web UI gets no global-shortcut or window permissions.

// Phones and tablets have no quick terminal: only its settings types are used there.
#![cfg_attr(mobile, allow(dead_code))]

pub mod geometry;
pub mod hotkey;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(desktop)]
mod runtime;

#[cfg(desktop)]
pub use runtime::*;

use hotkey::{Hotkey, HotkeyProblem};
use serde::{Deserialize, Serialize};
use specta::Type;

/// Label of the quick terminal's window.
pub const LABEL: &str = "quick";
/// The command-line flag that shows or hides the quick terminal (`termwire --toggle-quick`),
/// for desktops where apps cannot register global shortcuts.
pub const TOGGLE_FLAG: &str = "--toggle-quick";
/// File the settings are kept in, in the app data folder.
pub const SETTINGS_FILE: &str = "quick-terminal.json";
/// File where the user left the window is kept, in the app data folder.
pub const PLACEMENT_FILE: &str = "quick-terminal-window.json";
/// The hotkey a new install starts with: Ctrl+Alt+` (⌃⌥` on a Mac), the key below Escape.
/// No OS, desktop or common app uses it (unlike Ctrl+` in editors, Win+` in Windows Terminal,
/// Alt+` in GNOME, Ctrl+Alt+T on Linux or F12 in browsers), and it is the same physical key on
/// every layout. If another app has it anyway, the settings say so and offer to change it.
pub const DEFAULT_HOTKEY: &str = "Ctrl+Alt+Backquote";
/// Longest terminal profile id kept.
const MAX_PROFILE_ID: usize = 128;

/// Which screen the quick terminal shows on.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum QuickTerminalScreen {
    /// The screen it was last moved to (the one with the mouse pointer if that is gone).
    #[default]
    Last,
    /// The screen with the mouse pointer.
    Cursor,
    /// The main screen.
    Primary,
}

/// Device-local quick terminal settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct QuickTerminalSettings {
    /// On for new installs; a saved choice is kept.
    pub enabled: bool,
    /// The hotkey (see [`hotkey`]); [`DEFAULT_HOTKEY`] until the user picks another or none.
    pub hotkey: Option<String>,
    /// Where it shows. Its place and size on that screen are the user's: they move and resize
    /// the window itself (older files' `edge` and `size` are ignored).
    pub screen: QuickTerminalScreen,
    /// Hide when another window gets the focus.
    pub hide_on_blur: bool,
    /// Terminal profile of its shell; none: the default profile.
    pub profile_id: Option<String>,
}

impl Default for QuickTerminalSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            hotkey: Some(DEFAULT_HOTKEY.to_owned()),
            screen: QuickTerminalScreen::Last,
            hide_on_blur: true,
            profile_id: None,
        }
    }
}

/// A hotkey the last save could not use (the previous one stays).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct HotkeyRejection {
    pub hotkey: String,
    pub problem: HotkeyProblem,
}

/// Whether this desktop lets apps register system-wide hotkeys.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HotkeySupport {
    Available,
    /// A Wayland session: only the desktop's own shortcut settings can start commands.
    Wayland,
    /// Phones and tablets.
    Unsupported,
}

/// The quick terminal's settings and state, for Settings → Terminal.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct QuickTerminalStatus {
    /// Whether this device has a quick terminal (desktop).
    pub supported: bool,
    pub hotkeys: HotkeySupport,
    pub settings: QuickTerminalSettings,
    /// Whether the hotkey is registered with the OS right now.
    pub registered: bool,
    /// Why the saved hotkey is not registered, if it is not.
    pub problem: Option<HotkeyProblem>,
    /// Set by a save whose new hotkey could not be used.
    pub rejected: Option<HotkeyRejection>,
    /// The command that shows or hides the quick terminal, to bind in the desktop's settings.
    pub toggle_command: String,
    /// Whether the user moved or resized it (it comes back there; it can be reset).
    pub placed: bool,
    /// Whether the compositor places windows (Wayland): the quick terminal keeps its size, but
    /// the compositor chooses where it appears.
    pub compositor_places: bool,
}

impl QuickTerminalSettings {
    /// Brings every value into range, and the hotkey into its canonical spelling. A hotkey that
    /// cannot be used is returned as an error, with the settings otherwise cleaned.
    pub fn sanitized(mut self, apple: bool) -> (Self, Result<(), HotkeyRejection>) {
        self.profile_id = self
            .profile_id
            .map(|p| p.trim().to_owned())
            .filter(|p| !p.is_empty() && p.len() <= MAX_PROFILE_ID && !p.contains('\0'));
        let mut result = Ok(());
        self.hotkey = match self.hotkey.as_deref().map(str::trim) {
            None | Some("") => None,
            Some(text) => match Hotkey::parse(text, apple) {
                Ok(h) => Some(h.to_string()),
                Err(problem) => {
                    result = Err(HotkeyRejection {
                        hotkey: text.chars().take(hotkey::MAX_LEN).collect(),
                        problem,
                    });
                    None
                }
            },
        };
        (self, result)
    }

    /// Reads the saved settings (defaults for a missing or unreadable file). A saved hotkey
    /// that is no longer valid is dropped.
    pub fn from_json(bytes: Option<&[u8]>, apple: bool) -> Self {
        bytes
            .and_then(|b| serde_json::from_slice::<Self>(b).ok())
            .unwrap_or_default()
            .sanitized(apple)
            .0
    }
}

/// Whether this platform is an Apple one (⌘ is the main modifier).
pub const APPLE: bool = cfg!(any(target_os = "macos", target_os = "ios"));

/// Whether apps can register global hotkeys, from the session's environment (`var`).
pub fn hotkey_support(var: impl Fn(&str) -> Option<String>) -> HotkeySupport {
    if cfg!(mobile) {
        return HotkeySupport::Unsupported;
    }
    if !cfg!(target_os = "linux") {
        return HotkeySupport::Available;
    }
    let set = |name: &str| var(name).is_some_and(|v| !v.trim().is_empty());
    let session = var("XDG_SESSION_TYPE").unwrap_or_default();
    // An X11 app on Wayland (XWayland) only sees keys while one of its windows has the focus.
    if set("WAYLAND_DISPLAY") || session.trim().eq_ignore_ascii_case("wayland") {
        HotkeySupport::Wayland
    } else {
        HotkeySupport::Available
    }
}

/// Whether the compositor alone places windows (a native Wayland session: apps can neither
/// read nor set where their windows are, only ask the compositor to start a move or resize
/// under the pointer). From the session's environment (`var`).
pub fn compositor_places_windows(var: impl Fn(&str) -> Option<String>) -> bool {
    if !cfg!(target_os = "linux") {
        return false;
    }
    // GTK takes the first usable backend in GDK_BACKEND (`x11`, `wayland,x11`, `*`).
    let backend = var("GDK_BACKEND").unwrap_or_default();
    let first = backend.split(',').next().unwrap_or_default().trim();
    if first.eq_ignore_ascii_case("x11") {
        return false;
    }
    var("WAYLAND_DISPLAY").is_some_and(|v| !v.trim().is_empty())
}

/// How a drag on the quick terminal is carried out.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum QuickTerminalDragMode {
    /// The core follows the pointer: the window sends `quick_terminal_drag_move` on each
    /// pointer move and `quick_terminal_drag_end` when the button is released.
    Tracked,
    /// The compositor moves or resizes the window itself (Wayland); nothing more to send.
    Native,
    /// No drag (the window is hidden or being shown).
    None,
}

/// Whether a command line asks to show or hide the quick terminal: the flag is its only
/// argument (an argument of a program to run, `termwire -e prog --toggle-quick`, is not).
pub fn wants_toggle(argv: &[String]) -> bool {
    let args = argv.get(1..).unwrap_or_default();
    // macOS adds a process serial number when Finder starts an app.
    args.iter().any(|a| a == TOGGLE_FLAG)
        && args
            .iter()
            .all(|a| a == TOGGLE_FLAG || a.starts_with("-psn_"))
}

/// The command to bind to a key in the desktop's own settings.
pub fn toggle_command() -> String {
    let exe = std::env::current_exe().ok().map_or_else(
        || "termwire".to_owned(),
        |p| p.to_string_lossy().into_owned(),
    );
    let exe = if exe.contains(char::is_whitespace) {
        format!("\"{exe}\"")
    } else {
        exe
    };
    format!("{exe} {TOGGLE_FLAG}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn new_installs_have_it_on_with_the_default_hotkey() {
        let s = QuickTerminalSettings::from_json(None, false);
        assert!(s.enabled);
        assert_eq!(s.hotkey.as_deref(), Some(DEFAULT_HOTKEY));
        // The default is a usable hotkey everywhere, in its canonical spelling.
        for apple in [false, true] {
            assert_eq!(
                hotkey::Hotkey::parse(DEFAULT_HOTKEY, apple).map(|h| h.to_string()),
                Ok(DEFAULT_HOTKEY.to_owned())
            );
        }
        assert_eq!(s.screen, QuickTerminalScreen::Last);
        assert!(s.hide_on_blur);
        assert_eq!(
            QuickTerminalSettings::from_json(Some(b"not json"), false),
            QuickTerminalSettings::default()
        );
    }

    #[test]
    fn a_saved_choice_to_turn_it_off_is_kept() {
        // Files are only written by saving the settings, which writes every field.
        let s =
            QuickTerminalSettings::from_json(Some(br#"{"enabled":false,"hotkey":null}"#), false);
        assert!(!s.enabled);
        assert_eq!(s.hotkey, None);
        let s = QuickTerminalSettings::from_json(Some(br#"{"enabled":true,"hotkey":null}"#), false);
        assert!(s.enabled);
        assert_eq!(s.hotkey, None);
    }

    #[test]
    fn saved_files_keep_other_defaults_and_drop_bad_values() {
        let s = QuickTerminalSettings::from_json(
            Some(br#"{"enabled":true,"hotkey":"alt+backquote","screen":"primary"}"#),
            false,
        );
        assert!(s.enabled);
        assert_eq!(s.hotkey.as_deref(), Some("Alt+Backquote"));
        assert_eq!(s.screen, QuickTerminalScreen::Primary);
        assert!(s.hide_on_blur);
        let s =
            QuickTerminalSettings::from_json(Some(br#"{"enabled":false,"hotkey":"KeyT"}"#), false);
        assert_eq!(s.hotkey, None);
        // An unknown screen makes the file unreadable: defaults.
        let s = QuickTerminalSettings::from_json(Some(br#"{"screen":"middle"}"#), false);
        assert_eq!(s, QuickTerminalSettings::default());
    }

    #[test]
    fn files_from_before_the_window_could_be_moved_still_load() {
        // Edge and size were settings; the window is placed by hand now.
        let s = QuickTerminalSettings::from_json(
            Some(br#"{"enabled":true,"hotkey":"F12","edge":"left","size":40,"screen":"cursor","hideOnBlur":false}"#),
            false,
        );
        assert!(s.enabled);
        assert_eq!(s.hotkey.as_deref(), Some("F12"));
        assert_eq!(s.screen, QuickTerminalScreen::Cursor);
        assert!(!s.hide_on_blur);
    }

    #[test]
    fn sanitizing_reports_the_rejected_hotkey() {
        let (s, r) = QuickTerminalSettings {
            hotkey: Some("Shift+KeyQ".into()),
            profile_id: Some("  ".into()),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!(s.hotkey, None);
        assert_eq!(s.profile_id, None);
        assert_eq!(
            r,
            Err(HotkeyRejection {
                hotkey: "Shift+KeyQ".into(),
                problem: HotkeyProblem::NeedsModifier
            })
        );
        let (s, r) = QuickTerminalSettings {
            hotkey: Some(" ".into()),
            profile_id: Some("x".repeat(MAX_PROFILE_ID + 1)),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!((s.hotkey, s.profile_id, r), (None, None, Ok(())));
        let (s, _) = QuickTerminalSettings {
            profile_id: Some(" pwsh ".into()),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!(s.profile_id.as_deref(), Some("pwsh"));
    }

    #[test]
    fn wayland_sessions_have_no_global_hotkeys() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == name)
                    .map(|(_, v)| (*v).to_owned())
            }
        };
        let wayland = hotkey_support(env(&[("WAYLAND_DISPLAY", "wayland-0")]));
        let session = hotkey_support(env(&[("XDG_SESSION_TYPE", "Wayland")]));
        let x11 = hotkey_support(env(&[("XDG_SESSION_TYPE", "x11"), ("DISPLAY", ":0")]));
        let empty = hotkey_support(env(&[("WAYLAND_DISPLAY", " ")]));
        if cfg!(target_os = "linux") {
            assert_eq!(wayland, HotkeySupport::Wayland);
            assert_eq!(session, HotkeySupport::Wayland);
        } else {
            assert_eq!(wayland, HotkeySupport::Available);
        }
        assert_eq!(x11, HotkeySupport::Available);
        assert_eq!(empty, HotkeySupport::Available);
    }

    #[test]
    fn only_native_wayland_windows_are_placed_by_the_compositor() {
        let env = |pairs: &'static [(&'static str, &'static str)]| {
            move |name: &str| {
                pairs
                    .iter()
                    .find(|(k, _)| *k == name)
                    .map(|(_, v)| (*v).to_owned())
            }
        };
        let wayland = compositor_places_windows(env(&[("WAYLAND_DISPLAY", "wayland-0")]));
        let preferred = compositor_places_windows(env(&[
            ("WAYLAND_DISPLAY", "wayland-0"),
            ("GDK_BACKEND", "wayland,x11"),
        ]));
        // XWayland: X11 rules, the app places its windows.
        let xwayland = compositor_places_windows(env(&[
            ("WAYLAND_DISPLAY", "wayland-0"),
            ("GDK_BACKEND", " X11 "),
        ]));
        let x11 = compositor_places_windows(env(&[("DISPLAY", ":0")]));
        assert_eq!(wayland, cfg!(target_os = "linux"));
        assert_eq!(preferred, cfg!(target_os = "linux"));
        assert!(!xwayland);
        assert!(!x11);
    }

    #[test]
    fn the_toggle_flag_is_found_after_the_program() {
        let argv = |a: &[&str]| a.iter().map(|s| (*s).to_owned()).collect::<Vec<_>>();
        assert!(wants_toggle(&argv(&["termwire", "--toggle-quick"])));
        assert!(!wants_toggle(&argv(&["--toggle-quick"])));
        assert!(!wants_toggle(&argv(&["termwire", "-e", "vim"])));
        assert!(!wants_toggle(&argv(&[
            "termwire",
            "-e",
            "vim",
            "--toggle-quick"
        ])));
        assert!(wants_toggle(&argv(&[
            "termwire",
            "-psn_0_123",
            "--toggle-quick"
        ])));
        assert!(toggle_command().ends_with(" --toggle-quick"));
    }
}
