// SPDX-License-Identifier: GPL-3.0-or-later
//! TPM-guarded secrets on Windows through the NCrypt **Microsoft Platform Crypto Provider**
//! (PCP), for the vault's stored PIN.
//!
//! [`seal`] creates a per-user RSA-2048 decryption key in the TPM whose *usage
//! authorization* is the PIN (`NCRYPT_PIN_PROPERTY`), then encrypts a secret to its public
//! half (PKCS #1 v1.5; a public-key operation that needs no PIN). [`unseal`] opens the key,
//! hands the TPM the PIN and asks it to decrypt. The private key never leaves the TPM, and
//! the TPM checks the PIN itself: every wrong PIN counts against its dictionary-attack
//! protection, which locks the TPM for a while after too many failures. So the ciphertext,
//! the vault file and anything else on disk give nothing to guess the PIN against offline.
//!
//! Everything runs with `NCRYPT_SILENT_FLAG`: the provider must never show its own PIN
//! dialog.
//!
//! The NCrypt calls are FFI, hence the local `unsafe` allowance (`unsafe_code` is denied
//! everywhere else but the WebAuthn bindings). Every handle is freed by a guard.

#![allow(unsafe_code)]

use windows::Win32::Security::Cryptography::{
    BCRYPT_RSA_ALGORITHM, CERT_KEY_SPEC, MS_PLATFORM_CRYPTO_PROVIDER, NCRYPT_ALLOW_DECRYPT_FLAG,
    NCRYPT_FLAGS, NCRYPT_HANDLE, NCRYPT_KEY_HANDLE, NCRYPT_KEY_USAGE_PROPERTY,
    NCRYPT_LENGTH_PROPERTY, NCRYPT_PAD_PKCS1_FLAG, NCRYPT_PIN_PROPERTY, NCRYPT_PROV_HANDLE,
    NCRYPT_SILENT_FLAG, NCryptCreatePersistedKey, NCryptDecrypt, NCryptDeleteKey, NCryptEncrypt,
    NCryptFinalizeKey, NCryptFreeObject, NCryptOpenKey, NCryptOpenStorageProvider,
    NCryptSetProperty,
};
use windows::core::HSTRING;
use zeroize::Zeroizing;

use crate::error::{Error, Result};

/// RSA modulus length of PIN keys.
const KEY_BITS: u32 = 2048;
/// Largest secret that fits a 2048-bit PKCS #1 v1.5 encryption block.
const MAX_SECRET: usize = 245;

/// What [`unseal`] can tell apart.
#[derive(Debug)]
pub enum Unsealed {
    /// The PIN was right.
    Secret(Zeroizing<Vec<u8>>),
    /// The TPM rejected the PIN (the attempt counted against its lockout).
    WrongPin,
}

/// Frees an NCrypt handle when dropped.
struct Handle(NCRYPT_HANDLE);

impl Handle {
    fn provider() -> Result<(Self, NCRYPT_PROV_HANDLE)> {
        let mut provider = NCRYPT_PROV_HANDLE::default();
        // SAFETY: `provider` is a valid out pointer; the provider name is a static string.
        unsafe { NCryptOpenStorageProvider(&raw mut provider, MS_PLATFORM_CRYPTO_PROVIDER, 0) }
            .map_err(|_| Error::Unsupported("no TPM is available to Windows on this PC"))?;
        Ok((Self(provider.into()), provider))
    }
}

impl Drop for Handle {
    fn drop(&mut self) {
        if self.0.0 != 0 {
            // SAFETY: the handle came from NCrypt and is freed exactly once.
            let _ = unsafe { NCryptFreeObject(self.0) };
        }
    }
}

fn platform(context: &str, e: &windows::core::Error) -> Error {
    Error::Platform(format!("{context} failed (HRESULT {:#010x})", e.code().0))
}

/// TPM 2.0 response codes (through TBS / PCP: `0x8028_0000 | rc`) and PCP errors that mean
/// the PIN was wrong or the TPM is locked out.
fn classify(e: &windows::core::Error) -> Option<Error> {
    #[allow(clippy::cast_sign_loss, reason = "HRESULTs are bit patterns")]
    let hr = e.code().0 as u32;
    // TPM_E_PCP_AUTHENTICATION_FAILED
    if hr == 0x8029_0404 {
        return Some(Error::PinInvalid);
    }
    if hr & 0xFFFF_0000 != 0x8028_0000 {
        return None;
    }
    let rc = hr & 0xFFFF;
    // Format-one codes carry a handle, session or parameter number in bits 8..11.
    if rc & 0x080 != 0 {
        // TPM_RC_AUTH_FAIL (0x08E) or TPM_RC_BAD_AUTH (0x0A2)
        return matches!(rc & 0x0BF, 0x08E | 0x0A2).then_some(Error::PinInvalid);
    }
    // TPM_RC_LOCKOUT (0x921); TPM 1.2 TPM_E_DEFEND_LOCK_RUNNING (0x803)
    matches!(rc, 0x921 | 0x803).then_some(Error::PinBlocked)
}

/// The PIN as NCrypt wants it: UTF-16, null-terminated, as bytes.
fn pin_bytes(pin: &str) -> Zeroizing<Vec<u8>> {
    let mut out = Zeroizing::new(Vec::with_capacity((pin.len() + 1) * 2));
    for unit in pin.encode_utf16().chain(std::iter::once(0)) {
        out.extend_from_slice(&unit.to_le_bytes());
    }
    out
}

fn set_property(handle: NCRYPT_HANDLE, name: windows::core::PCWSTR, value: &[u8]) -> Result<()> {
    // SAFETY: `handle` is open, `name` a static property name, `value` a valid slice.
    unsafe { NCryptSetProperty(handle, name, value, NCRYPT_SILENT_FLAG) }
        .map_err(|e| platform("setting a TPM key property", &e))
}

/// Encrypts with or decrypts by `key`, sizing the output first.
fn crypt(
    key: NCRYPT_KEY_HANDLE,
    input: &[u8],
    decrypt: bool,
) -> std::result::Result<Zeroizing<Vec<u8>>, windows::core::Error> {
    let flags = NCRYPT_FLAGS(NCRYPT_PAD_PKCS1_FLAG.0 | NCRYPT_SILENT_FLAG.0);
    let run = |out: Option<&mut [u8]>, len: &mut u32| {
        // SAFETY: `key` is open; input and output are valid slices; `len` a valid out
        // pointer. PKCS #1 v1.5 takes no padding info.
        unsafe {
            if decrypt {
                NCryptDecrypt(key, Some(input), None, out, len, flags)
            } else {
                NCryptEncrypt(key, Some(input), None, out, len, flags)
            }
        }
    };
    let mut len = 0u32;
    run(None, &mut len)?;
    let mut out = Zeroizing::new(vec![0u8; len as usize]);
    run(Some(&mut out), &mut len)?;
    out.truncate(len as usize);
    Ok(out)
}

/// Opens the persisted key `name` of the current user.
fn open_key(provider: NCRYPT_PROV_HANDLE, name: &str) -> Result<(Handle, NCRYPT_KEY_HANDLE)> {
    let mut key = NCRYPT_KEY_HANDLE::default();
    // SAFETY: `provider` is open and `key` a valid out pointer.
    unsafe {
        NCryptOpenKey(
            provider,
            &raw mut key,
            &HSTRING::from(name),
            CERT_KEY_SPEC(0),
            NCRYPT_SILENT_FLAG,
        )
    }
    .map_err(|e| {
        // NTE_BAD_KEYSET, NTE_NOT_FOUND: the key is gone; anything else is a real error.
        if matches!(e.code().0 as u32, 0x8009_0016 | 0x8009_0011) {
            Error::KeyNotFound
        } else {
            platform("opening a TPM key", &e)
        }
    })?;
    Ok((Handle(key.into()), key))
}

/// Whether the Platform Crypto Provider (a TPM usable by Windows) is available.
#[must_use]
pub fn available() -> bool {
    Handle::provider().is_ok()
}

/// Creates TPM key `name` with `pin` as its authorization value and encrypts `secret` to it.
/// Returns the ciphertext for [`unseal`].
pub fn seal(name: &str, pin: &str, secret: &[u8]) -> Result<Vec<u8>> {
    if secret.is_empty() || secret.len() > MAX_SECRET || pin.is_empty() {
        return Err(Error::Malformed {
            what: "TPM PIN key input",
            reason: "bad length",
        });
    }
    let (_provider_guard, provider) = Handle::provider()?;
    let mut key = NCRYPT_KEY_HANDLE::default();
    // SAFETY: `provider` is open and `key` a valid out pointer; the names are valid strings.
    unsafe {
        NCryptCreatePersistedKey(
            provider,
            &raw mut key,
            BCRYPT_RSA_ALGORITHM,
            &HSTRING::from(name),
            CERT_KEY_SPEC(0),
            NCRYPT_FLAGS(0),
        )
    }
    .map_err(|e| platform("creating a TPM key", &e))?;
    let guard = Handle(key.into());
    let result = (|| {
        set_property(guard.0, NCRYPT_LENGTH_PROPERTY, &KEY_BITS.to_le_bytes())?;
        set_property(
            guard.0,
            NCRYPT_KEY_USAGE_PROPERTY,
            &NCRYPT_ALLOW_DECRYPT_FLAG.to_le_bytes(),
        )?;
        set_property(guard.0, NCRYPT_PIN_PROPERTY, &pin_bytes(pin))?;
        // SAFETY: `key` is an open, not yet finalized key.
        unsafe { NCryptFinalizeKey(key, NCRYPT_SILENT_FLAG) }
            .map_err(|e| platform("creating a TPM key", &e))?;
        let wrapped =
            crypt(key, secret, false).map_err(|e| platform("encrypting to the TPM key", &e))?;
        Ok(wrapped.to_vec())
    })();
    if result.is_err() {
        // SAFETY: `key` is open; NCryptDeleteKey also frees it, so the guard must not.
        if unsafe { NCryptDeleteKey(key, NCRYPT_SILENT_FLAG.0) }.is_ok() {
            std::mem::forget(guard);
        }
    }
    result
}

/// Asks the TPM to decrypt `wrapped` with key `name`, authorized by `pin`.
pub fn unseal(name: &str, pin: &str, wrapped: &[u8]) -> Result<Unsealed> {
    let (_provider_guard, provider) = Handle::provider()?;
    let (guard, key) = open_key(provider, name)?;
    set_property(guard.0, NCRYPT_PIN_PROPERTY, &pin_bytes(pin))?;
    match crypt(key, wrapped, true) {
        Ok(secret) => Ok(Unsealed::Secret(secret)),
        Err(e) => match classify(&e) {
            Some(Error::PinInvalid) => Ok(Unsealed::WrongPin),
            Some(other) => Err(other),
            None => Err(platform("decrypting with the TPM key", &e)),
        },
    }
}

/// Deletes TPM key `name`. A missing key is fine.
pub fn delete(name: &str) -> Result<()> {
    let (_provider_guard, provider) = Handle::provider()?;
    let (guard, key) = match open_key(provider, name) {
        Ok(k) => k,
        Err(Error::KeyNotFound) => return Ok(()),
        Err(e) => return Err(e),
    };
    // SAFETY: `key` is open; NCryptDeleteKey frees it on success, so the guard must not.
    unsafe { NCryptDeleteKey(key, NCRYPT_SILENT_FLAG.0) }
        .map_err(|e| platform("deleting a TPM key", &e))?;
    std::mem::forget(guard);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tpm_response_codes() {
        let err = |hr: u32| windows::core::Error::from_hresult(windows::core::HRESULT(hr as i32));
        assert!(matches!(
            classify(&err(0x8028_098E)),
            Some(Error::PinInvalid)
        ));
        assert!(matches!(
            classify(&err(0x8028_008E)),
            Some(Error::PinInvalid)
        ));
        assert!(matches!(
            classify(&err(0x8028_09A2)),
            Some(Error::PinInvalid)
        ));
        assert!(matches!(
            classify(&err(0x8029_0404)),
            Some(Error::PinInvalid)
        ));
        assert!(matches!(
            classify(&err(0x8028_0921)),
            Some(Error::PinBlocked)
        ));
        assert!(classify(&err(0x8009_0016)).is_none());
        assert!(classify(&err(0x8028_0084)).is_none());
    }

    #[test]
    fn pins_are_utf16_with_a_terminator() {
        assert_eq!(&*pin_bytes("12"), &[b'1', 0, b'2', 0, 0, 0]);
    }
}
