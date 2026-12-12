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
/// Version of the settings file this build writes (its `version` field).
///
/// Version 1 files (no `version`; Termwire 0.12 to 0.14) stored the hotkey in effect, so a
/// default nobody chose was frozen in as if it were a choice: through 0.13 that was no hotkey at
/// all, in 0.14 `Ctrl+Alt+Backquote`. Version 2 stores whether the hotkey is the default one (see
/// [`HotkeyChoice`]), so a new default reaches everyone who never picked one.
pub const SETTINGS_VERSION: u64 = 2;
/// The hotkey a new install starts with on Windows: Ctrl+Space, a Space chord like the one that
/// opens a launcher. Alt+Space opens the window menu there and Win+Space switches the keyboard
/// layout; Ctrl+Space is free unless a Chinese input method turns itself on and off with it (the
/// settings then say another app has it). Editors complete words with it, and so does Termwire's
/// own suggestion list, which keeps Tab.
pub const WINDOWS_DEFAULT_HOTKEY: &str = "Ctrl+Space";
/// The hotkey a new install starts with on macOS and Linux: Ctrl+Shift+Space (⌃⇧Space on a Mac),
/// the Space chord no OS or desktop uses. On macOS ⌘Space is Spotlight, ⌃Space and ⌃⌥Space switch
/// the input source, ⌃⌘Space shows the character viewer, ⌥⌘Space searches in Finder, ⇧⌘Space
/// asks Siri (macOS 27) and ⌥Space is the usual launcher key (Raycast, ChatGPT) and types a
/// non-breaking space. On Linux Super+Space and Ctrl+Space switch or start input methods (GNOME,
/// IBus, Fcitx) and Alt+Space opens the window menu. Editors give it to parameter hints or
/// completion, office apps to a non-breaking space.
pub const OTHER_DEFAULT_HOTKEY: &str = "Ctrl+Shift+Space";
/// The default hotkey of Termwire 0.14 on every platform, as version 1 files hold it.
const V1_DEFAULT_HOTKEY: &str = "Ctrl+Alt+Backquote";

/// The hotkey a new install starts with on this platform (see [`WINDOWS_DEFAULT_HOTKEY`] and
/// [`OTHER_DEFAULT_HOTKEY`]). If another app has it anyway, the settings say so and offer to
/// change it.
pub fn default_hotkey() -> &'static str {
    if cfg!(windows) {
        WINDOWS_DEFAULT_HOTKEY
    } else {
        OTHER_DEFAULT_HOTKEY
    }
}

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

/// The quick terminal's hotkey, as the user chose it.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(tag = "kind", content = "keys", rename_all = "camelCase")]
pub enum HotkeyChoice {
    /// This platform's default ([`default_hotkey`]), whichever it is in this version.
    #[default]
    Default,
    /// No hotkey: the quick terminal opens from the command palette or `--toggle-quick`.
    None,
    /// Keys the user recorded (see [`hotkey`]).
    Custom(String),
}

impl HotkeyChoice {
    /// The hotkey this choice stands for.
    pub fn keys(&self) -> Option<&str> {
        match self {
            Self::Default => Some(default_hotkey()),
            Self::None => None,
            Self::Custom(keys) => Some(keys),
        }
    }
}

/// Device-local quick terminal settings.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase", default)]
pub struct QuickTerminalSettings {
    /// On for new installs; a saved choice is kept.
    pub enabled: bool,
    /// The hotkey: the default one until the user picks another or none.
    pub hotkey: HotkeyChoice,
    /// Where it shows. Its place and size on that screen are the user's: they move and resize
    /// the window itself (older files' `edge` and `size` are ignored).
    pub screen: QuickTerminalScreen,
    /// Hide when another window gets the focus.
    pub hide_on_blur: bool,
    /// Hide on Esc at an empty shell prompt (Esc still goes to programs and typed commands).
    pub hide_on_escape: bool,
    /// Terminal profile of its shell; none: the default profile.
    pub profile_id: Option<String>,
}

impl Default for QuickTerminalSettings {
    fn default() -> Self {
        Self {
            enabled: true,
            hotkey: HotkeyChoice::Default,
            screen: QuickTerminalScreen::Last,
            hide_on_blur: true,
            hide_on_escape: true,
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
    /// The hotkey the settings stand for (the default one, keys the user chose, or none).
    pub hotkey: Option<String>,
    /// This platform's default hotkey, which "Reset to default" goes back to.
    pub default_hotkey: String,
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
        if let HotkeyChoice::Custom(text) = &self.hotkey {
            let text = text.trim();
            self.hotkey = if text.is_empty() {
                HotkeyChoice::None
            } else {
                match Hotkey::parse(text, apple) {
                    // Recording the default keys is going back to the default.
                    Ok(h) if h.to_string() == default_hotkey() => HotkeyChoice::Default,
                    Ok(h) => HotkeyChoice::Custom(h.to_string()),
                    Err(problem) => {
                        result = Err(HotkeyRejection {
                            hotkey: text.chars().take(hotkey::MAX_LEN).collect(),
                            problem,
                        });
                        HotkeyChoice::None
                    }
                }
            };
        }
        (self, result)
    }

    /// Reads the saved settings (defaults for a missing or unreadable file), brought up to the
    /// current version (see [`SETTINGS_VERSION`]). A saved hotkey that is no longer valid is
    /// dropped.
    pub fn from_json(bytes: Option<&[u8]>, apple: bool) -> Self {
        bytes
            .and_then(|b| serde_json::from_slice::<serde_json::Value>(b).ok())
            .and_then(|v| match v {
                serde_json::Value::Object(map) => Some(map),
                _ => None,
            })
            .map(migrate)
            .and_then(|map| serde_json::from_value::<Self>(serde_json::Value::Object(map)).ok())
            .unwrap_or_default()
            .sanitized(apple)
            .0
    }

    /// The settings file's contents (with its [`SETTINGS_VERSION`]).
    pub fn to_json(&self) -> serde_json::Result<Vec<u8>> {
        let mut value = serde_json::to_value(self)?;
        if let serde_json::Value::Object(map) = &mut value {
            map.insert("version".into(), SETTINGS_VERSION.into());
        }
        serde_json::to_vec_pretty(&value)
    }
}

/// Brings a settings file of an older version up to [`SETTINGS_VERSION`].
fn migrate(
    mut map: serde_json::Map<String, serde_json::Value>,
) -> serde_json::Map<String, serde_json::Value> {
    use serde_json::{Value, json};
    let version = map.get("version").and_then(Value::as_u64).unwrap_or(1);
    if version < 2 {
        // Version 1 held the hotkey in effect. No hotkey was the default until 0.14 (turning the
        // quick terminal on did not ask for one), and 0.14's default is frozen into every file
        // it saved: both are "the default" now. Other keys were recorded by the user.
        let hotkey = match map.get("hotkey") {
            Some(Value::String(keys))
                if !keys.trim().is_empty()
                    && !Hotkey::parse(keys, false)
                        .is_ok_and(|h| h.to_string() == V1_DEFAULT_HOTKEY) =>
            {
                json!({ "kind": "custom", "keys": keys })
            }
            _ => json!({ "kind": "default" }),
        };
        map.insert("hotkey".into(), hotkey);
        // The screen with the pointer was the default until 0.14 (frozen in the same way); the
        // screen it was last moved to is now.
        if map.get("screen").and_then(Value::as_str) == Some("cursor") {
            map.insert("screen".into(), json!("last"));
        }
    }
    map.insert("version".into(), SETTINGS_VERSION.into());
    map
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

    fn load(json: &str) -> QuickTerminalSettings {
        QuickTerminalSettings::from_json(Some(json.as_bytes()), false)
    }

    fn custom(keys: &str) -> HotkeyChoice {
        HotkeyChoice::Custom(keys.to_owned())
    }

    #[test]
    fn new_installs_have_it_on_with_the_default_hotkey() {
        let s = QuickTerminalSettings::from_json(None, false);
        assert!(s.enabled);
        assert_eq!(s.hotkey, HotkeyChoice::Default);
        assert_eq!(s.hotkey.keys(), Some(default_hotkey()));
        // The defaults are usable hotkeys everywhere, in their canonical spelling.
        for keys in [WINDOWS_DEFAULT_HOTKEY, OTHER_DEFAULT_HOTKEY] {
            for apple in [false, true] {
                assert_eq!(
                    hotkey::Hotkey::parse(keys, apple).map(|h| h.to_string()),
                    Ok(keys.to_owned())
                );
            }
        }
        assert_eq!(s.screen, QuickTerminalScreen::Last);
        assert!(s.hide_on_blur);
        assert!(s.hide_on_escape);
        // Files from before it was a setting: on.
        assert!(load(r#"{"version":2,"hideOnBlur":false}"#).hide_on_escape);
        assert!(!load(r#"{"version":2,"hideOnEscape":false}"#).hide_on_escape);
        assert_eq!(load("not json"), QuickTerminalSettings::default());
        assert_eq!(load("[]"), QuickTerminalSettings::default());
    }

    #[test]
    fn windows_starts_on_ctrl_space() {
        let expected = if cfg!(windows) {
            "Ctrl+Space"
        } else {
            "Ctrl+Shift+Space"
        };
        assert_eq!(default_hotkey(), expected);
    }

    #[test]
    fn saved_files_round_trip_with_their_version() {
        for hotkey in [HotkeyChoice::Default, HotkeyChoice::None, custom("Alt+F12")] {
            let s = QuickTerminalSettings {
                hotkey,
                screen: QuickTerminalScreen::Cursor,
                hide_on_blur: false,
                profile_id: Some("pwsh".into()),
                ..QuickTerminalSettings::default()
            };
            let bytes = s.to_json().expect("settings serialize");
            let value: serde_json::Value =
                serde_json::from_slice(&bytes).expect("settings are JSON");
            assert_eq!(value["version"], SETTINGS_VERSION);
            assert_eq!(QuickTerminalSettings::from_json(Some(&bytes), false), s);
        }
    }

    #[test]
    fn a_saved_choice_to_turn_it_off_or_drop_the_hotkey_is_kept() {
        let s = load(r#"{"version":2,"enabled":false,"hotkey":{"kind":"default"}}"#);
        assert!(!s.enabled);
        assert_eq!(s.hotkey, HotkeyChoice::Default);
        let s = load(r#"{"version":2,"enabled":true,"hotkey":{"kind":"none"}}"#);
        assert!(s.enabled);
        assert_eq!(s.hotkey, HotkeyChoice::None);
        assert_eq!(s.hotkey.keys(), None);
        // Version 1 files: turning it off was a choice (0.14 kept it).
        assert!(!load(r#"{"enabled":false,"hotkey":null}"#).enabled);
    }

    #[test]
    fn version_1_files_get_the_default_hotkey_nobody_chose() {
        // Through 0.13 the quick terminal had no hotkey until one was recorded: turning it on
        // saved none. 0.14 read that as a choice, so it stayed without one.
        let s = load(
            r#"{"enabled":true,"hotkey":null,"screen":"cursor","hideOnBlur":true,"profileId":null}"#,
        );
        assert!(s.enabled);
        assert_eq!(s.hotkey, HotkeyChoice::Default);
        assert_eq!(s.hotkey.keys(), Some(default_hotkey()));
        // 0.14's default, frozen in by any save, follows the default too.
        let s = load(r#"{"enabled":true,"hotkey":"Ctrl+Alt+Backquote","screen":"last"}"#);
        assert_eq!(s.hotkey, HotkeyChoice::Default);
        let s = load(r#"{"enabled":true,"hotkey":"alt+ctrl+backquote"}"#);
        assert_eq!(s.hotkey, HotkeyChoice::Default);
        // Keys the user recorded are kept.
        let s = load(r#"{"enabled":true,"hotkey":"alt+backquote","screen":"primary"}"#);
        assert_eq!(s.hotkey, custom("Alt+Backquote"));
        assert_eq!(s.screen, QuickTerminalScreen::Primary);
    }

    #[test]
    fn version_1_files_get_the_screen_default_nobody_chose() {
        // The screen with the pointer was the default through 0.13.
        assert_eq!(
            load(r#"{"screen":"cursor"}"#).screen,
            QuickTerminalScreen::Last
        );
        // Chosen now, it is kept.
        assert_eq!(
            load(r#"{"version":2,"screen":"cursor"}"#).screen,
            QuickTerminalScreen::Cursor
        );
    }

    #[test]
    fn saved_files_keep_other_defaults_and_drop_bad_values() {
        let s = load(r#"{"version":2,"hotkey":{"kind":"custom","keys":"KeyT"}}"#);
        assert_eq!(s.hotkey, HotkeyChoice::None);
        let s = load(r#"{"enabled":false,"hotkey":"KeyT"}"#);
        assert_eq!(s.hotkey, HotkeyChoice::None);
        assert!(s.hide_on_blur);
        // An unknown screen makes the file unreadable: defaults.
        assert_eq!(
            load(r#"{"version":2,"screen":"middle"}"#),
            QuickTerminalSettings::default()
        );
    }

    #[test]
    fn files_from_before_the_window_could_be_moved_still_load() {
        // Edge and size were settings; the window is placed by hand now.
        let s = load(
            r#"{"enabled":true,"hotkey":"F12","edge":"left","size":40,"screen":"primary","hideOnBlur":false}"#,
        );
        assert!(s.enabled);
        assert_eq!(s.hotkey, custom("F12"));
        assert_eq!(s.screen, QuickTerminalScreen::Primary);
        assert!(!s.hide_on_blur);
    }

    #[test]
    fn sanitizing_reports_the_rejected_hotkey() {
        let (s, r) = QuickTerminalSettings {
            hotkey: custom("Shift+KeyQ"),
            profile_id: Some("  ".into()),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!(s.hotkey, HotkeyChoice::None);
        assert_eq!(s.profile_id, None);
        assert_eq!(
            r,
            Err(HotkeyRejection {
                hotkey: "Shift+KeyQ".into(),
                problem: HotkeyProblem::NeedsModifier
            })
        );
        let (s, r) = QuickTerminalSettings {
            hotkey: custom(" "),
            profile_id: Some("x".repeat(MAX_PROFILE_ID + 1)),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!(
            (s.hotkey, s.profile_id, r),
            (HotkeyChoice::None, None, Ok(()))
        );
        let (s, _) = QuickTerminalSettings {
            profile_id: Some(" pwsh ".into()),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!(s.profile_id.as_deref(), Some("pwsh"));
    }

    #[test]
    fn recording_the_default_keys_goes_back_to_the_default() {
        let (s, r) = QuickTerminalSettings {
            hotkey: custom(&default_hotkey().to_lowercase()),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!((s.hotkey, r), (HotkeyChoice::Default, Ok(())));
        let (s, _) = QuickTerminalSettings {
            hotkey: custom("ctrl+alt+keyq"),
            ..QuickTerminalSettings::default()
        }
        .sanitized(false);
        assert_eq!(s.hotkey, custom("Ctrl+Alt+KeyQ"));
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
