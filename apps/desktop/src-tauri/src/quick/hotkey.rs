// SPDX-License-Identifier: GPL-3.0-or-later
//! The quick terminal's hotkey: its text form, checks and canonical spelling.
//!
//! The UI records a key press as modifiers and the key's physical position (the DOM
//! `KeyboardEvent.code`, e.g. `Backquote`), so a hotkey means the same key whatever the keyboard
//! layout: `Ctrl+Alt+Backquote`, `Super+KeyT`, `F12`. Modifiers come first, in the order
//! `Ctrl`, `Alt`, `Shift`, `Super` (⌘ on macOS, the Windows key elsewhere). This is also a form
//! the global-shortcut plugin parses.

use serde::{Deserialize, Serialize};
use specta::Type;

/// Longest hotkey text accepted, in bytes.
pub const MAX_LEN: usize = 64;

/// Why a hotkey cannot be used.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum HotkeyProblem {
    /// Not a hotkey (empty parts, two keys, modifiers after the key, too long…).
    Invalid,
    /// A key the OS cannot register as a global shortcut.
    UnsupportedKey,
    /// Typing would trigger it: it needs Ctrl, Alt or ⌘/Super (function keys may go without).
    NeedsModifier,
    /// A key everyone relies on (copy, paste, switching apps, quitting…).
    Reserved,
    /// The OS refused it: another app or the system has it.
    Taken,
    /// This desktop does not let apps register global shortcuts (Wayland).
    Unavailable,
}

/// A checked hotkey.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Hotkey {
    pub ctrl: bool,
    pub alt: bool,
    pub shift: bool,
    pub super_key: bool,
    /// The key's code (`KeyT`, `Backquote`, `F12`…), one of [`KEYS`].
    pub key: &'static str,
}

/// Keys a hotkey can use: DOM `KeyboardEvent.code` names the global-shortcut plugin knows.
pub const KEYS: &[&str] = &[
    "KeyA",
    "KeyB",
    "KeyC",
    "KeyD",
    "KeyE",
    "KeyF",
    "KeyG",
    "KeyH",
    "KeyI",
    "KeyJ",
    "KeyK",
    "KeyL",
    "KeyM",
    "KeyN",
    "KeyO",
    "KeyP",
    "KeyQ",
    "KeyR",
    "KeyS",
    "KeyT",
    "KeyU",
    "KeyV",
    "KeyW",
    "KeyX",
    "KeyY",
    "KeyZ",
    "Digit0",
    "Digit1",
    "Digit2",
    "Digit3",
    "Digit4",
    "Digit5",
    "Digit6",
    "Digit7",
    "Digit8",
    "Digit9",
    "F1",
    "F2",
    "F3",
    "F4",
    "F5",
    "F6",
    "F7",
    "F8",
    "F9",
    "F10",
    "F11",
    "F12",
    "F13",
    "F14",
    "F15",
    "F16",
    "F17",
    "F18",
    "F19",
    "F20",
    "F21",
    "F22",
    "F23",
    "F24",
    "Backquote",
    "Minus",
    "Equal",
    "BracketLeft",
    "BracketRight",
    "Backslash",
    "Semicolon",
    "Quote",
    "Comma",
    "Period",
    "Slash",
    "Space",
    "Enter",
    "Tab",
    "Escape",
    "Backspace",
    "Delete",
    "Insert",
    "Home",
    "End",
    "PageUp",
    "PageDown",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
    "Numpad0",
    "Numpad1",
    "Numpad2",
    "Numpad3",
    "Numpad4",
    "Numpad5",
    "Numpad6",
    "Numpad7",
    "Numpad8",
    "Numpad9",
    "NumpadAdd",
    "NumpadSubtract",
    "NumpadMultiply",
    "NumpadDivide",
    "NumpadDecimal",
    "NumpadEnter",
    "Pause",
    "ScrollLock",
];

/// Hotkeys taken from everyone else if registered system-wide: on Apple platforms (`apple`)
/// and elsewhere.
const RESERVED_APPLE: &[&str] = &[
    "Super+KeyC",
    "Super+KeyV",
    "Super+KeyX",
    "Super+KeyZ",
    "Super+KeyA",
    "Super+KeyQ",
    "Super+Tab",
    "Super+Shift+Tab",
];
const RESERVED_OTHER: &[&str] = &[
    "Ctrl+KeyC",
    "Ctrl+KeyV",
    "Ctrl+KeyX",
    "Ctrl+KeyZ",
    "Ctrl+KeyA",
    "Alt+Tab",
    "Alt+Shift+Tab",
    "Alt+F4",
    "Ctrl+Alt+Delete",
    "Super+KeyL",
];

fn is_function_key(key: &str) -> bool {
    key.strip_prefix('F')
        .and_then(|n| n.parse::<u8>().ok())
        .is_some_and(|n| (1..=24).contains(&n))
}

impl Hotkey {
    /// Parses and checks `text` for a platform (`apple`: macOS).
    pub fn parse(text: &str, apple: bool) -> Result<Self, HotkeyProblem> {
        let text = text.trim();
        if text.is_empty() || text.len() > MAX_LEN {
            return Err(HotkeyProblem::Invalid);
        }
        let mut parts: Vec<&str> = text.split('+').map(str::trim).collect();
        let key_text = parts.pop().ok_or(HotkeyProblem::Invalid)?;
        let mut hotkey = Self {
            ctrl: false,
            alt: false,
            shift: false,
            super_key: false,
            key: "",
        };
        for part in parts {
            let flag = match part.to_ascii_lowercase().as_str() {
                "ctrl" => &mut hotkey.ctrl,
                "alt" => &mut hotkey.alt,
                "shift" => &mut hotkey.shift,
                "super" => &mut hotkey.super_key,
                _ => return Err(HotkeyProblem::Invalid),
            };
            if *flag {
                return Err(HotkeyProblem::Invalid);
            }
            *flag = true;
        }
        if key_text.is_empty() {
            return Err(HotkeyProblem::Invalid);
        }
        hotkey.key = KEYS
            .iter()
            .find(|k| k.eq_ignore_ascii_case(key_text))
            .copied()
            .ok_or(HotkeyProblem::UnsupportedKey)?;
        if !(hotkey.ctrl || hotkey.alt || hotkey.super_key || is_function_key(hotkey.key)) {
            return Err(HotkeyProblem::NeedsModifier);
        }
        let canonical = hotkey.to_string();
        let reserved = if apple {
            RESERVED_APPLE
        } else {
            RESERVED_OTHER
        };
        if reserved.contains(&canonical.as_str()) {
            return Err(HotkeyProblem::Reserved);
        }
        Ok(hotkey)
    }
}

impl std::fmt::Display for Hotkey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        for (on, name) in [
            (self.ctrl, "Ctrl+"),
            (self.alt, "Alt+"),
            (self.shift, "Shift+"),
            (self.super_key, "Super+"),
        ] {
            if on {
                f.write_str(name)?;
            }
        }
        f.write_str(self.key)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok(text: &str, apple: bool) -> String {
        Hotkey::parse(text, apple)
            .unwrap_or_else(|e| panic!("{text}: {e:?}"))
            .to_string()
    }

    #[test]
    fn canonical_spelling() {
        assert_eq!(ok("ctrl+alt+backquote", false), "Ctrl+Alt+Backquote");
        assert_eq!(ok("Super + Shift + KeyT", true), "Shift+Super+KeyT");
        assert_eq!(ok("Shift+Alt+Ctrl+Space", false), "Ctrl+Alt+Shift+Space");
        assert_eq!(ok("F12", false), "F12");
        assert_eq!(ok("Shift+F1", true), "Shift+F1");
        assert_eq!(ok("Ctrl+F24", false), "Ctrl+F24");
    }

    #[test]
    fn malformed_hotkeys_are_invalid() {
        for text in [
            "",
            "   ",
            "+",
            "Ctrl+",
            "+KeyT",
            "Ctrl++KeyT",
            "Ctrl+Ctrl+KeyT",
            "KeyT+Ctrl",
            "Hyper+KeyT",
            "Control+KeyT",
            "Ctrl+KeyT+KeyU",
        ] {
            assert_eq!(
                Hotkey::parse(text, false),
                Err(HotkeyProblem::Invalid),
                "{text:?}"
            );
        }
        let long = format!("Ctrl+{}", "A".repeat(MAX_LEN));
        assert_eq!(Hotkey::parse(&long, false), Err(HotkeyProblem::Invalid));
    }

    #[test]
    fn unknown_keys_are_unsupported() {
        for text in [
            "Ctrl+IntlBackslash",
            "Ctrl+F25",
            "Ctrl+F0",
            "Alt+ü",
            "Ctrl+Fn",
        ] {
            assert_eq!(
                Hotkey::parse(text, false),
                Err(HotkeyProblem::UnsupportedKey),
                "{text}"
            );
        }
    }

    #[test]
    fn typing_keys_need_a_modifier() {
        for text in [
            "KeyT",
            "Shift+KeyT",
            "Backquote",
            "Shift+Space",
            "Enter",
            "Escape",
        ] {
            assert_eq!(
                Hotkey::parse(text, false),
                Err(HotkeyProblem::NeedsModifier),
                "{text}"
            );
        }
        assert!(Hotkey::parse("Alt+Space", false).is_ok());
        assert!(Hotkey::parse("F9", true).is_ok());
    }

    #[test]
    fn keys_everyone_relies_on_are_reserved() {
        assert_eq!(
            Hotkey::parse("Ctrl+KeyC", false),
            Err(HotkeyProblem::Reserved)
        );
        assert_eq!(
            Hotkey::parse("alt+tab", false),
            Err(HotkeyProblem::Reserved)
        );
        assert_eq!(
            Hotkey::parse("Ctrl+Alt+Delete", false),
            Err(HotkeyProblem::Reserved)
        );
        assert_eq!(
            Hotkey::parse("Super+KeyQ", true),
            Err(HotkeyProblem::Reserved)
        );
        // Ctrl+C is the terminal's interrupt on a Mac, not copy: not reserved there.
        assert!(Hotkey::parse("Ctrl+KeyC", true).is_ok());
        assert!(Hotkey::parse("Super+KeyQ", false).is_ok());
    }

    /// Every key the UI may send is one the global-shortcut plugin can register.
    #[cfg(desktop)]
    #[test]
    fn every_key_parses_as_a_global_shortcut() {
        use std::str::FromStr as _;
        for key in KEYS {
            let text = ok(&format!("Ctrl+Alt+Shift+Super+{key}"), false);
            tauri_plugin_global_shortcut::Shortcut::from_str(&text)
                .unwrap_or_else(|e| panic!("{text}: {e}"));
        }
    }
}
