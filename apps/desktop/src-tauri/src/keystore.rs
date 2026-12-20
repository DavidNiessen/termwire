// SPDX-License-Identifier: GPL-3.0-or-later
//! Access to the operating system's secret store, for small random secrets of the vault's
//! key slots (see `unlock.rs`): the PIN slot's device secret, the auto-unlock key, and on
//! Linux and mobile the device unlock key.
//!
//! * macOS / iOS: Keychain (`kSecClassGenericPassword`, this-device-only on iOS)
//! * Windows: Credential Manager (DPAPI-protected; readable by every program of the user)
//! * Linux: Secret Service (GNOME Keyring, KWallet) over D-Bus
//! * Android: Android Keystore through the native secure-store plugin
//!
//! Values are stored base64 encoded.

use crate::error::{CmdError, CmdResult, ErrorCode};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use zeroize::Zeroizing;

#[cfg(not(target_os = "android"))]
const SERVICE: &str = "dev.niessen.termwire";

fn decode(s: &str) -> CmdResult<Zeroizing<Vec<u8>>> {
    Ok(Zeroizing::new(STANDARD.decode(s.as_bytes()).map_err(
        |_| CmdError::internal("corrupt entry in the system key store"),
    )?))
}

/// Stores `secret` under `account`.
#[cfg(not(target_os = "android"))]
pub fn set(account: &str, secret: &[u8]) -> CmdResult<()> {
    off_runtime(|| {
        let entry = keyring::Entry::new(SERVICE, account).map_err(map_err)?;
        let encoded = Zeroizing::new(STANDARD.encode(secret));
        entry.set_password(&encoded).map_err(map_err)
    })
}

/// Loads the secret stored under `account`, if any.
#[cfg(not(target_os = "android"))]
pub fn get(account: &str) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
    off_runtime(|| {
        let entry = keyring::Entry::new(SERVICE, account).map_err(map_err)?;
        match entry.get_password() {
            Ok(s) => decode(&Zeroizing::new(s)).map(Some),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(e) => Err(map_err(e)),
        }
    })
}

/// Removes the secret stored under `account` (missing entries are fine).
#[cfg(not(target_os = "android"))]
pub fn delete(account: &str) -> CmdResult<()> {
    off_runtime(|| {
        let entry = keyring::Entry::new(SERVICE, account).map_err(map_err)?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(e) => Err(map_err(e)),
        }
    })
}

/// Runs a key store call where it cannot panic. On Linux (and the BSDs) `keyring` talks to
/// the Secret Service through zbus' blocking API, which drives its own Tokio runtime with
/// `Runtime::block_on`; that panics ("Cannot start a runtime from within a runtime") on a
/// thread that is already inside a Tokio runtime, such as an async command's task. The call
/// therefore runs on a short-lived thread of its own, so callers need not remember
/// `spawn_blocking`. Key store calls are rare (enrolment, unlock), so the thread is cheap.
#[cfg(not(any(target_os = "android", target_os = "ios", target_os = "macos", windows)))]
fn off_runtime<T: Send>(f: impl FnOnce() -> CmdResult<T> + Send) -> CmdResult<T> {
    std::thread::scope(|scope| {
        std::thread::Builder::new()
            .name("keystore".into())
            .spawn_scoped(scope, f)
            .map_err(|e| CmdError::internal(format!("cannot start the key store thread: {e}")))?
            .join()
            .map_err(|_| CmdError::internal("the system key store call panicked"))?
    })
}

/// Apple and Windows key stores are plain synchronous system calls.
#[cfg(any(target_os = "ios", target_os = "macos", windows))]
fn off_runtime<T>(f: impl FnOnce() -> CmdResult<T>) -> CmdResult<T> {
    f()
}

#[cfg(not(target_os = "android"))]
fn map_err(e: keyring::Error) -> CmdError {
    CmdError::new(
        ErrorCode::Unsupported,
        format!("the system key store is unavailable: {e}"),
    )
}

// Android: secrets are stored by the native plugin, wrapped by an AES-256-GCM key that lives
// in the Android Keystore (StrongBox when available).
#[cfg(target_os = "android")]
fn services() -> CmdResult<&'static tauri_plugin_termwire_mobile::MobileServices<tauri::Wry>> {
    use tauri_plugin_termwire_mobile::MobileServicesExt as _;
    crate::mobile::app()
        .map(|a| a.mobile_services())
        .ok_or_else(|| CmdError::internal("the key store is not initialized"))
}

#[cfg(target_os = "android")]
fn map_native(e: tauri_plugin_termwire_mobile::Error) -> CmdError {
    CmdError::new(
        ErrorCode::Unsupported,
        format!("the Android Keystore is unavailable: {e}"),
    )
}

/// Stores `secret` under `account`.
#[cfg(target_os = "android")]
pub fn set(account: &str, secret: &[u8]) -> CmdResult<()> {
    let encoded = Zeroizing::new(STANDARD.encode(secret));
    services()?
        .secure_set(account, &encoded)
        .map_err(map_native)
}

/// Loads the secret stored under `account`, if any.
#[cfg(target_os = "android")]
pub fn get(account: &str) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
    let Some(s) = services()?.secure_get(account).map_err(map_native)? else {
        return Ok(None);
    };
    decode(&Zeroizing::new(s)).map(Some)
}

/// Removes the secret stored under `account`.
#[cfg(target_os = "android")]
pub fn delete(account: &str) -> CmdResult<()> {
    services()?.secure_delete(account).map_err(map_native)
}

/// The OS key store as a [`crate::unlock::KeyStore`].
#[derive(Debug, Default, Clone, Copy)]
pub struct OsKeyStore;

impl crate::unlock::KeyStore for OsKeyStore {
    fn get(&self, account: &str) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
        get(account)
    }

    fn set(&self, account: &str, secret: &[u8]) -> CmdResult<()> {
        set(account, secret)
    }

    fn delete(&self, account: &str) -> CmdResult<()> {
        delete(account)
    }

    /// On Windows, stored PINs go to the TPM: Credential Manager is readable by every
    /// program of the user.
    #[cfg(windows)]
    fn pin_tpm(&self) -> Option<&dyn crate::unlock::PinTpm> {
        Some(&crate::unlock::platform::PcpTpm)
    }
}

#[cfg(all(test, target_os = "linux"))]
mod tests {
    /// Inside a Tokio runtime the Secret Service backend used to panic (zbus' blocking API
    /// nests a runtime). Whether or not a Secret Service is reachable here, the call must
    /// return instead of panicking.
    #[tokio::test]
    async fn get_inside_a_runtime_does_not_panic() {
        let _ = super::get("termwire-test:missing-entry");
    }
}
