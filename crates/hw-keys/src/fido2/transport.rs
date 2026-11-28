// SPDX-License-Identifier: GPL-3.0-or-later
//! Choosing between raw CTAP2 over HID and the Windows WebAuthn API, and mapping WebAuthn
//! API errors. Pure logic, tested on every platform.

use crate::error::Error;

use super::DeviceSelector;

/// How a FIDO2 operation reaches the authenticator.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum Transport {
    /// CTAP2 over USB HID, driven by this crate (`ctap-hid-fido2`). PINs go through the
    /// app's [`PinProvider`](crate::PinProvider).
    Hid,
    /// The Windows WebAuthn API (`webauthn.dll`). Windows shows its own dialogs for the
    /// PIN and the touch, and supports USB, NFC and BLE authenticators.
    WebAuthn,
}

/// The FIDO2 operation a transport is chosen for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum Operation {
    Enroll,
    Sign,
    LoadResident,
}

/// The facts the choice depends on.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct Environment {
    pub(crate) windows: bool,
    /// The process token is elevated (administrator).
    pub(crate) elevated: bool,
    /// `WebAuthNGetApiVersionNumber()`, if `webauthn.dll` could be loaded.
    pub(crate) webauthn_api_version: Option<u32>,
}

/// Lowest `webauthn.dll` API version we use. Version 1 (Windows 10 1903) already has
/// everything needed: `makeCredential` with resident keys and user verification
/// preferences, and `getAssertion` with an allow list. Newer versions add extensions
/// and platform credential management we do not need.
pub(crate) const MIN_WEBAUTHN_API_VERSION: u32 = 1;

/// Why resident keys cannot be loaded without raw HID access.
pub(crate) const RESIDENT_NEEDS_HID: &str = "loading resident keys from a security key needs raw USB access, which Windows only \
     grants to programs running as administrator; the Windows WebAuthn API cannot list \
     the keys stored on a security key. Start Vaultport as administrator once to import \
     them, or run `ssh-keygen -K` and import the files";

impl Environment {
    fn webauthn_usable(self) -> bool {
        self.windows
            && self
                .webauthn_api_version
                .is_some_and(|v| v >= MIN_WEBAUTHN_API_VERSION)
    }
}

/// The transports to try, in order. The next one is only tried when the previous one
/// found no authenticator ([`Error::NoDevice`]).
///
/// * An explicit HID device path always means HID.
/// * Outside Windows, and on Windows without a usable `webauthn.dll` (before 10 1903,
///   where unelevated HID access still works), HID is the only transport.
/// * On Windows ≥ 10 1903 unelevated processes cannot open FIDO HID devices, so
///   enrollment and signing go through WebAuthn, and resident keys cannot be loaded.
/// * Elevated processes prefer HID (our PIN dialog, `no-touch-required`, credential
///   management) and fall back to WebAuthn for authenticators HID cannot see (NFC, BLE).
pub(crate) fn plan(
    env: Environment,
    operation: Operation,
    selector: &DeviceSelector,
) -> Result<&'static [Transport], Error> {
    const HID: &[Transport] = &[Transport::Hid];
    const WEBAUTHN: &[Transport] = &[Transport::WebAuthn];
    const HID_THEN_WEBAUTHN: &[Transport] = &[Transport::Hid, Transport::WebAuthn];

    if matches!(selector, DeviceSelector::Path(_)) || !env.webauthn_usable() {
        return Ok(HID);
    }
    Ok(match (operation, env.elevated) {
        (Operation::LoadResident, true) => HID,
        (Operation::LoadResident, false) => return Err(Error::Unsupported(RESIDENT_NEEDS_HID)),
        (Operation::Enroll | Operation::Sign, true) => HID_THEN_WEBAUTHN,
        (Operation::Enroll | Operation::Sign, false) => WEBAUTHN,
    })
}

// HRESULTs returned by webauthn.dll (winerror.h).
const NTE_EXISTS: u32 = 0x8009_000F;
const NTE_NOT_FOUND: u32 = 0x8009_0011;
const NTE_INVALID_PARAMETER: u32 = 0x8009_0027;
const NTE_NOT_SUPPORTED: u32 = 0x8009_0029;
const NTE_DEVICE_NOT_FOUND: u32 = 0x8009_0035;
const NTE_USER_CANCELLED: u32 = 0x8009_0036;
const E_INVALIDARG: u32 = 0x8007_0057;
const E_ACCESSDENIED: u32 = 0x8007_0005;
const HRESULT_ERROR_CANCELLED: u32 = 0x8007_04C7;
const HRESULT_ERROR_TIMEOUT: u32 = 0x8007_05B4;
const NTE_TOKEN_KEYSET_STORAGE_FULL: u32 = 0x8009_0023;

#[cfg_attr(not(windows), allow(dead_code))]
/// Whether webauthn.dll rejected the request itself as malformed (before any user
/// interaction), e.g. client data it refuses to pass on.
pub(crate) const fn is_invalid_request(hresult: i32) -> bool {
    matches!(hresult as u32, NTE_INVALID_PARAMETER | E_INVALIDARG)
}

#[cfg_attr(not(windows), allow(dead_code))]
/// Maps a webauthn.dll HRESULT to [`Error`]. Windows collapses most authenticator
/// failures (wrong PIN, timeout, user cancel) into `NTE_USER_CANCELLED`, and shows the
/// details in its own dialog.
pub(crate) fn map_hresult(hresult: i32, what: &str) -> Error {
    match hresult as u32 {
        NTE_USER_CANCELLED | HRESULT_ERROR_CANCELLED | HRESULT_ERROR_TIMEOUT => Error::Cancelled,
        NTE_NOT_FOUND => Error::KeyNotFound,
        NTE_EXISTS => Error::AlreadyExists,
        NTE_DEVICE_NOT_FOUND => Error::NoDevice,
        NTE_NOT_SUPPORTED => Error::Unsupported(
            "Windows or the security key does not support this request (for Ed25519 keys, \
             try ECDSA or update Windows and the key's firmware)",
        ),
        NTE_TOKEN_KEYSET_STORAGE_FULL => {
            Error::Authenticator("the security key has no room for another resident key".into())
        }
        E_ACCESSDENIED => Error::Authenticator(format!(
            "Windows denied access to the security key during {what}"
        )),
        code => Error::Authenticator(format!(
            "Windows WebAuthn {what} failed (HRESULT {code:#010x})"
        )),
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    const fn env(windows: bool, elevated: bool, api: Option<u32>) -> Environment {
        Environment {
            windows,
            elevated,
            webauthn_api_version: api,
        }
    }

    #[test]
    fn non_windows_and_old_windows_use_hid() {
        let auto = DeviceSelector::Auto;
        for e in [
            env(false, false, None),
            env(false, true, Some(7)),
            env(true, false, None),
            env(true, false, Some(0)),
        ] {
            for op in [Operation::Enroll, Operation::Sign, Operation::LoadResident] {
                assert_eq!(
                    plan(e, op, &auto).unwrap(),
                    &[Transport::Hid],
                    "{e:?} {op:?}"
                );
            }
        }
    }

    #[test]
    fn unelevated_windows_uses_webauthn() {
        let auto = DeviceSelector::Auto;
        let e = env(true, false, Some(1));
        assert_eq!(
            plan(e, Operation::Enroll, &auto).unwrap(),
            &[Transport::WebAuthn]
        );
        assert_eq!(
            plan(e, Operation::Sign, &auto).unwrap(),
            &[Transport::WebAuthn]
        );
        assert!(matches!(
            plan(e, Operation::LoadResident, &auto),
            Err(Error::Unsupported(RESIDENT_NEEDS_HID))
        ));
    }

    #[test]
    fn elevated_windows_prefers_hid() {
        let auto = DeviceSelector::Auto;
        let e = env(true, true, Some(4));
        assert_eq!(
            plan(e, Operation::Sign, &auto).unwrap(),
            &[Transport::Hid, Transport::WebAuthn]
        );
        assert_eq!(
            plan(e, Operation::Enroll, &auto).unwrap(),
            &[Transport::Hid, Transport::WebAuthn]
        );
        assert_eq!(
            plan(e, Operation::LoadResident, &auto).unwrap(),
            &[Transport::Hid]
        );
    }

    #[test]
    fn explicit_hid_path_wins() {
        let path = DeviceSelector::Path("\\\\?\\hid#vid_1050".into());
        let e = env(true, false, Some(7));
        for op in [Operation::Enroll, Operation::Sign, Operation::LoadResident] {
            assert_eq!(plan(e, op, &path).unwrap(), &[Transport::Hid]);
        }
    }

    #[test]
    fn maps_hresults() {
        let cases: [(u32, &str); 8] = [
            (0x8009_0036, "Cancelled"),
            (0x8007_04C7, "Cancelled"),
            (0x8007_05B4, "Cancelled"),
            (0x8009_0011, "KeyNotFound"),
            (0x8009_000F, "AlreadyExists"),
            (0x8009_0035, "NoDevice"),
            (0x8009_0029, "Unsupported"),
            (0x8000_4005, "Authenticator"),
        ];
        for (code, expected) in cases {
            let got = format!("{:?}", map_hresult(code as i32, "signing"));
            assert!(got.starts_with(expected), "{code:#x} -> {got}");
        }
        assert!(
            map_hresult(0x8000_4005_u32 as i32, "signing")
                .to_string()
                .contains("0x80004005")
        );
        assert!(is_invalid_request(0x8009_0027_u32 as i32));
        assert!(is_invalid_request(0x8007_0057_u32 as i32));
        assert!(!is_invalid_request(0x8009_0036_u32 as i32));
    }
}
