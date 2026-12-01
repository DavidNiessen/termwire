// SPDX-License-Identifier: GPL-3.0-or-later
//! Whether the operating system's screen is locked, polled by the watcher thread in
//! `sleep.rs` (Settings → Security → "Lock when the screen locks").
//!
//! * Windows: `WTSQuerySessionInformationW(WTSSessionInfoEx)`, the session's lock state.
//! * macOS: `CGSessionCopyCurrentDictionary()["CGSSessionScreenIsLocked"]`.
//! * Linux: the `LockedHint` of the caller's logind session (set by GNOME, KDE and most
//!   screen lockers), over the system D-Bus.
//!
//! `None` means the state is unknown here (no logind, an old Windows, an error): nothing is
//! locked because of it.

/// Reads the screen lock state, keeping whatever connection a platform needs between polls.
#[derive(Debug, Default)]
pub struct Watcher {
    #[cfg(target_os = "linux")]
    bus: Option<zbus::blocking::Connection>,
}

impl Watcher {
    /// Whether the screen is locked now.
    #[cfg(target_os = "linux")]
    pub fn locked(&mut self) -> Option<bool> {
        if self.bus.is_none() {
            self.bus = zbus::blocking::Connection::system().ok();
        }
        let bus = self.bus.as_ref()?;
        // "auto" is the caller's session (systemd 243+), "self" before that.
        for path in [
            "/org/freedesktop/login1/session/auto",
            "/org/freedesktop/login1/session/self",
        ] {
            let Ok(proxy) = zbus::blocking::Proxy::new(
                bus,
                "org.freedesktop.login1",
                path,
                "org.freedesktop.login1.Session",
            ) else {
                continue;
            };
            if let Ok(locked) = proxy.get_property::<bool>("LockedHint") {
                return Some(locked);
            }
        }
        // The bus may have gone away: reconnect on the next poll.
        self.bus = None;
        None
    }

    /// Whether the screen is locked now.
    #[cfg(windows)]
    #[allow(clippy::unused_self, reason = "same signature on every platform")]
    pub fn locked(&mut self) -> Option<bool> {
        windows_impl::locked()
    }

    /// Whether the screen is locked now.
    #[cfg(target_os = "macos")]
    #[allow(clippy::unused_self, reason = "same signature on every platform")]
    pub fn locked(&mut self) -> Option<bool> {
        mac::locked()
    }

    /// Whether the screen is locked now (unknown on this platform).
    #[cfg(not(any(target_os = "linux", windows, target_os = "macos")))]
    #[allow(clippy::unused_self, reason = "same signature on every platform")]
    pub fn locked(&mut self) -> Option<bool> {
        None
    }
}

/// Whether the screen just locked: it is locked now and was not at the previous poll.
pub fn just_locked(previous: Option<bool>, now: Option<bool>) -> bool {
    now == Some(true) && previous != Some(true)
}

#[cfg(windows)]
#[allow(unsafe_code)]
mod windows_impl {
    use windows::Win32::System::RemoteDesktop::{
        WTS_CURRENT_SESSION, WTS_SESSIONSTATE_LOCK, WTS_SESSIONSTATE_UNLOCK, WTSFreeMemory,
        WTSINFOEXW, WTSQuerySessionInformationW, WTSSessionInfoEx,
    };
    use windows::core::PWSTR;

    pub fn locked() -> Option<bool> {
        let mut buffer = PWSTR::null();
        let mut len = 0u32;
        // SAFETY: valid out pointers; the current server (None) and the current session.
        unsafe {
            WTSQuerySessionInformationW(
                None,
                WTS_CURRENT_SESSION,
                WTSSessionInfoEx,
                &raw mut buffer,
                &raw mut len,
            )
        }
        .ok()?;
        if buffer.is_null() {
            return None;
        }
        let state = if len as usize >= std::mem::size_of::<WTSINFOEXW>() {
            // SAFETY: Windows returned a WTSINFOEXW of at least this size (read unaligned:
            // the buffer is typed as a string); level 1 is the only level of the union.
            let info = unsafe { buffer.0.cast::<WTSINFOEXW>().read_unaligned() };
            let flags = unsafe { info.Data.WTSInfoExLevel1.SessionFlags } as u32;
            (info.Level == 1).then_some(flags)
        } else {
            None
        };
        // SAFETY: the buffer was allocated by WTSQuerySessionInformationW and is freed once.
        unsafe { WTSFreeMemory(buffer.0.cast()) };
        match state? {
            WTS_SESSIONSTATE_LOCK => Some(true),
            WTS_SESSIONSTATE_UNLOCK => Some(false),
            _ => None,
        }
    }
}

#[cfg(target_os = "macos")]
#[allow(unsafe_code)]
mod mac {
    use core_foundation::base::{CFType, TCFType as _};
    use core_foundation::boolean::CFBoolean;
    use core_foundation::dictionary::{CFDictionary, CFDictionaryRef};
    use core_foundation::string::CFString;

    #[link(name = "CoreGraphics", kind = "framework")]
    unsafe extern "C" {
        fn CGSessionCopyCurrentDictionary() -> CFDictionaryRef;
    }

    pub fn locked() -> Option<bool> {
        // SAFETY: no arguments; returns an owned dictionary or null (no window server).
        let raw = unsafe { CGSessionCopyCurrentDictionary() };
        if raw.is_null() {
            return None;
        }
        // SAFETY: a non-null dictionary we own (the "Copy" rule).
        let dict: CFDictionary<CFString, CFType> =
            unsafe { CFDictionary::wrap_under_create_rule(raw) };
        // The key is absent while the screen is unlocked.
        let key = CFString::from_static_string("CGSSessionScreenIsLocked");
        Some(
            dict.find(&key)
                .and_then(|v| v.downcast::<CFBoolean>())
                .is_some_and(bool::from),
        )
    }
}

#[cfg(test)]
mod tests {
    use super::just_locked;

    #[test]
    fn only_the_transition_to_locked_counts() {
        assert!(just_locked(Some(false), Some(true)));
        assert!(just_locked(None, Some(true)));
        assert!(!just_locked(Some(true), Some(true)));
        assert!(!just_locked(Some(true), Some(false)));
        assert!(!just_locked(Some(false), None));
    }
}
