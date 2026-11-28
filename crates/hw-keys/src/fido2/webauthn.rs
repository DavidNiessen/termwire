// SPDX-License-Identifier: GPL-3.0-or-later
//! The Windows WebAuthn API (`webauthn.dll`, Windows 10 1903+): the only way unelevated
//! processes can reach FIDO2 authenticators on current Windows.
//!
//! `webauthn.dll` is loaded at run time (`LoadLibraryExW` from System32 +
//! `GetProcAddress`) rather than imported, so the app still starts on Windows versions
//! without it. Only API version 1 structures and fields are used.
//!
//! # Client data
//!
//! The API takes client data bytes and hashes them itself (`pwszHashAlgId = SHA-256`)
//! to form CTAP's `clientDataHash`; it does not accept a precomputed hash (checked up to
//! API version 9). Like libfido2's `winhello.c` and OpenSSH's `sk-usbhid.c`
//! (`fido_assert_set_clientdata`), we pass the SSH message itself as the "client data",
//! so the authenticator signs `authData || SHA256(message)`: a standard `sk-*`
//! signature, for Ed25519 and ECDSA alike. If Windows ever rejects or rewrites
//! non-JSON client data, the caller falls back to real WebAuthn client data JSON and
//! OpenSSH's `webauthn-sk-ecdsa-sha2-nistp256@openssh.com` format (ECDSA only).
//!
//! All `unsafe` in this crate's FIDO2 support is in this file: FFI calls whose pointer
//! arguments borrow locals that outlive the call, and reads of the result structures,
//! which are copied out and freed with the matching `WebAuthNFree*` function.

#![allow(unsafe_code)]

use std::ptr;
use std::sync::OnceLock;

use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND};
use windows::Win32::Networking::WindowsWebServices::{
    WEBAUTHN_ASSERTION, WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_DIRECT,
    WEBAUTHN_ATTESTATION_DECODE_COMMON, WEBAUTHN_AUTHENTICATOR_ATTACHMENT_CROSS_PLATFORM,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_1,
    WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS,
    WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_1, WEBAUTHN_CLIENT_DATA,
    WEBAUTHN_CLIENT_DATA_CURRENT_VERSION, WEBAUTHN_COMMON_ATTESTATION,
    WEBAUTHN_COSE_CREDENTIAL_PARAMETER, WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
    WEBAUTHN_COSE_CREDENTIAL_PARAMETERS, WEBAUTHN_CREDENTIAL, WEBAUTHN_CREDENTIAL_ATTESTATION,
    WEBAUTHN_CREDENTIAL_CURRENT_VERSION, WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, WEBAUTHN_CREDENTIALS,
    WEBAUTHN_HASH_ALGORITHM_SHA_256, WEBAUTHN_RP_ENTITY_INFORMATION,
    WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION, WEBAUTHN_USER_ENTITY_INFORMATION,
    WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
    WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED,
    WEBAUTHN_USER_VERIFICATION_REQUIREMENT_PREFERRED,
    WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED,
};
use windows::Win32::Security::{GetTokenInformation, TOKEN_ELEVATION, TOKEN_QUERY, TokenElevation};
use windows::Win32::System::LibraryLoader::{
    GetProcAddress, LOAD_LIBRARY_SEARCH_SYSTEM32, LoadLibraryExW,
};
use windows::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
use windows::Win32::UI::WindowsAndMessaging::GetForegroundWindow;
use windows::core::{HRESULT, HSTRING, PCWSTR, s, w};

use crate::error::{Error, Result};
use crate::sk::SkAlgorithm;

use super::transport::map_hresult;

/// How long Windows waits for the user (its dialog shows a countdown).
const TIMEOUT_MS: u32 = 60_000;

type GetApiVersionNumberFn = unsafe extern "system" fn() -> u32;
type MakeCredentialFn = unsafe extern "system" fn(
    HWND,
    *const WEBAUTHN_RP_ENTITY_INFORMATION,
    *const WEBAUTHN_USER_ENTITY_INFORMATION,
    *const WEBAUTHN_COSE_CREDENTIAL_PARAMETERS,
    *const WEBAUTHN_CLIENT_DATA,
    *const WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS,
    *mut *mut WEBAUTHN_CREDENTIAL_ATTESTATION,
) -> HRESULT;
type GetAssertionFn = unsafe extern "system" fn(
    HWND,
    PCWSTR,
    *const WEBAUTHN_CLIENT_DATA,
    *const WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS,
    *mut *mut WEBAUTHN_ASSERTION,
) -> HRESULT;
type FreeCredentialAttestationFn =
    unsafe extern "system" fn(*const WEBAUTHN_CREDENTIAL_ATTESTATION);
type FreeAssertionFn = unsafe extern "system" fn(*const WEBAUTHN_ASSERTION);

/// The `webauthn.dll` entry points we use. The library stays loaded for the process
/// lifetime, so the function pointers remain valid.
struct Api {
    version: u32,
    make_credential: MakeCredentialFn,
    get_assertion: GetAssertionFn,
    free_credential_attestation: FreeCredentialAttestationFn,
    free_assertion: FreeAssertionFn,
}

fn api() -> Option<&'static Api> {
    static API: OnceLock<Option<Api>> = OnceLock::new();
    API.get_or_init(load).as_ref()
}

fn load() -> Option<Api> {
    // SAFETY: loading a system library by name from System32 only; it is never freed.
    let module =
        unsafe { LoadLibraryExW(w!("webauthn.dll"), None, LOAD_LIBRARY_SEARCH_SYSTEM32) }.ok()?;
    // SAFETY: `module` is a valid module handle and the names are NUL-terminated. Each
    // pointer is transmuted to the signature documented in webauthn.h for that export.
    unsafe {
        let version: GetApiVersionNumberFn =
            std::mem::transmute(GetProcAddress(module, s!("WebAuthNGetApiVersionNumber"))?);
        let make_credential: MakeCredentialFn = std::mem::transmute(GetProcAddress(
            module,
            s!("WebAuthNAuthenticatorMakeCredential"),
        )?);
        let get_assertion: GetAssertionFn = std::mem::transmute(GetProcAddress(
            module,
            s!("WebAuthNAuthenticatorGetAssertion"),
        )?);
        let free_credential_attestation: FreeCredentialAttestationFn = std::mem::transmute(
            GetProcAddress(module, s!("WebAuthNFreeCredentialAttestation"))?,
        );
        let free_assertion: FreeAssertionFn =
            std::mem::transmute(GetProcAddress(module, s!("WebAuthNFreeAssertion"))?);
        Some(Api {
            version: version(),
            make_credential,
            get_assertion,
            free_credential_attestation,
            free_assertion,
        })
    }
}

/// `WebAuthNGetApiVersionNumber()`, or `None` when `webauthn.dll` is unavailable.
pub(crate) fn api_version() -> Option<u32> {
    api().map(|a| a.version)
}

/// Whether this process runs with an elevated (administrator) token.
pub(crate) fn is_elevated() -> bool {
    let mut token = HANDLE::default();
    // SAFETY: the pseudo handle from GetCurrentProcess needs no closing; `token` is an
    // out parameter we close below.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &raw mut token) }.is_err() {
        return false;
    }
    let mut elevation = TOKEN_ELEVATION::default();
    let mut returned = 0u32;
    // SAFETY: the buffer is a TOKEN_ELEVATION of exactly the size passed.
    let ok = unsafe {
        GetTokenInformation(
            token,
            TokenElevation,
            Some((&raw mut elevation).cast()),
            size_of::<TOKEN_ELEVATION>() as u32,
            &raw mut returned,
        )
    }
    .is_ok();
    // SAFETY: `token` was opened above and is closed exactly once.
    let _ = unsafe { CloseHandle(token) };
    ok && elevation.TokenIsElevated != 0
}

fn loaded() -> Result<&'static Api> {
    api().ok_or(Error::Unsupported(
        "the Windows WebAuthn API (webauthn.dll) is not available",
    ))
}

/// Windows parents its dialog to this window; the user just interacted with the app, so
/// the foreground window is ours (libfido2 does the same).
fn parent_window() -> HWND {
    // SAFETY: no preconditions.
    unsafe { GetForegroundWindow() }
}

fn len_u32(bytes: &[u8], what: &'static str) -> Result<u32> {
    u32::try_from(bytes.len()).map_err(|_| Error::malformed(what, "too long"))
}

/// Copies `len` bytes from an API-owned buffer.
///
/// # Safety
/// `ptr` must be null or valid for reads of `len` bytes.
unsafe fn copy_bytes(ptr: *const u8, len: u32) -> Vec<u8> {
    if ptr.is_null() || len == 0 {
        Vec::new()
    } else {
        // SAFETY: guaranteed by the caller.
        unsafe { std::slice::from_raw_parts(ptr, len as usize) }.to_vec()
    }
}

/// A HRESULT failure of a WebAuthn call, kept raw so callers can decide on fallbacks.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct WebAuthnError(pub(crate) i32);

impl WebAuthnError {
    pub(crate) fn into_error(self, what: &str) -> Error {
        map_hresult(self.0, what)
    }
}

/// Parameters of [`make_credential`].
pub(crate) struct MakeCredential<'a> {
    pub(crate) application: &'a str,
    pub(crate) user_name: &'a str,
    pub(crate) user_id: &'a [u8; 32],
    pub(crate) challenge: &'a [u8; 32],
    pub(crate) algorithm: SkAlgorithm,
    pub(crate) resident: bool,
    pub(crate) user_verification: bool,
}

/// What [`make_credential`] returns, copied out of the API's structures.
pub(crate) struct MadeCredential {
    pub(crate) format: String,
    pub(crate) auth_data: Vec<u8>,
    pub(crate) credential_id: Vec<u8>,
    pub(crate) signature: Vec<u8>,
    pub(crate) certificates: Vec<Vec<u8>>,
}

/// `WebAuthNAuthenticatorMakeCredential` for a cross-platform authenticator (security
/// key), with the 32-byte challenge as client data.
pub(crate) fn make_credential(
    req: &MakeCredential<'_>,
) -> Result<std::result::Result<MadeCredential, WebAuthnError>> {
    let api = loaded()?;
    let rp_id = HSTRING::from(req.application);
    let user_name = HSTRING::from(req.user_name);
    let rp = WEBAUTHN_RP_ENTITY_INFORMATION {
        dwVersion: WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION,
        pwszId: PCWSTR(rp_id.as_ptr()),
        pwszName: PCWSTR(rp_id.as_ptr()),
        pwszIcon: PCWSTR::null(),
    };
    let user = WEBAUTHN_USER_ENTITY_INFORMATION {
        dwVersion: WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
        cbId: 32,
        pbId: req.user_id.as_ptr().cast_mut(),
        pwszName: PCWSTR(user_name.as_ptr()),
        pwszIcon: PCWSTR::null(),
        pwszDisplayName: PCWSTR(user_name.as_ptr()),
    };
    let mut parameter = WEBAUTHN_COSE_CREDENTIAL_PARAMETER {
        dwVersion: WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
        pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
        lAlg: req.algorithm.cose_algorithm(),
    };
    let parameters = WEBAUTHN_COSE_CREDENTIAL_PARAMETERS {
        cCredentialParameters: 1,
        pCredentialParameters: &raw mut parameter,
    };
    let client_data = WEBAUTHN_CLIENT_DATA {
        dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
        cbClientDataJSON: 32,
        pbClientDataJSON: req.challenge.as_ptr().cast_mut(),
        pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
    };
    let options = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS {
        dwVersion: WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_1,
        dwTimeoutMilliseconds: TIMEOUT_MS,
        dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_CROSS_PLATFORM,
        bRequireResidentKey: req.resident.into(),
        dwUserVerificationRequirement: if req.user_verification {
            WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED
        } else if req.resident {
            // Resident credentials need a PIN on most keys; let Windows ask for it.
            WEBAUTHN_USER_VERIFICATION_REQUIREMENT_PREFERRED
        } else {
            WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED
        },
        dwAttestationConveyancePreference: WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_DIRECT,
        ..Default::default()
    };

    let mut out: *mut WEBAUTHN_CREDENTIAL_ATTESTATION = ptr::null_mut();
    // SAFETY: every pointer refers to a local (or a static string) that lives until the
    // call returns; the API does not keep them. `out` receives an API-owned structure.
    let hr = unsafe {
        (api.make_credential)(
            parent_window(),
            &raw const rp,
            &raw const user,
            &raw const parameters,
            &raw const client_data,
            &raw const options,
            &raw mut out,
        )
    };
    if hr.is_err() {
        return Ok(Err(WebAuthnError(hr.0)));
    }
    // SAFETY: on success `out` is null or points to a valid attestation until it is freed
    // below; `as_ref` maps null to `None`.
    let Some(a) = (unsafe { out.cast_const().as_ref() }) else {
        return Err(Error::malformed("makeCredential response", "missing"));
    };
    // SAFETY: `a` stays valid until it is freed below; all lengths describe the buffers next
    // to them.
    let made = unsafe {
        let format = if a.pwszFormatType.is_null() {
            String::new()
        } else {
            a.pwszFormatType.to_string().unwrap_or_default()
        };
        let mut signature = Vec::new();
        let mut certificates = Vec::new();
        if a.dwAttestationDecodeType == WEBAUTHN_ATTESTATION_DECODE_COMMON
            && !a.pvAttestationDecode.is_null()
        {
            let common = &*a.pvAttestationDecode.cast::<WEBAUTHN_COMMON_ATTESTATION>();
            signature = copy_bytes(common.pbSignature, common.cbSignature);
            if !common.pX5c.is_null() {
                for i in 0..common.cX5c as usize {
                    let cert = &*common.pX5c.add(i);
                    certificates.push(copy_bytes(cert.pbData, cert.cbData));
                }
            }
        }
        let made = MadeCredential {
            format,
            auth_data: copy_bytes(a.pbAuthenticatorData, a.cbAuthenticatorData),
            credential_id: copy_bytes(a.pbCredentialId, a.cbCredentialId),
            signature,
            certificates,
        };
        (api.free_credential_attestation)(out);
        made
    };
    Ok(Ok(made))
}

/// What [`get_assertion`] returns.
pub(crate) struct Assertion {
    pub(crate) auth_data: Vec<u8>,
    pub(crate) signature: Vec<u8>,
    pub(crate) credential_id: Vec<u8>,
}

/// `WebAuthNAuthenticatorGetAssertion` for one credential, with `client_data` hashed by
/// Windows (SHA-256) into the CTAP client data hash.
pub(crate) fn get_assertion(
    application: &str,
    key_handle: &[u8],
    client_data: &[u8],
    user_verification: bool,
) -> Result<std::result::Result<Assertion, WebAuthnError>> {
    let api = loaded()?;
    let rp_id = HSTRING::from(application);
    let mut credential = WEBAUTHN_CREDENTIAL {
        dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
        cbId: len_u32(key_handle, "key handle")?,
        pbId: key_handle.as_ptr().cast_mut(),
        pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
    };
    let data = WEBAUTHN_CLIENT_DATA {
        dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
        cbClientDataJSON: len_u32(client_data, "client data")?,
        pbClientDataJSON: client_data.as_ptr().cast_mut(),
        pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
    };
    let options = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS {
        dwVersion: WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_1,
        dwTimeoutMilliseconds: TIMEOUT_MS,
        CredentialList: WEBAUTHN_CREDENTIALS {
            cCredentials: 1,
            pCredentials: &raw mut credential,
        },
        dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_CROSS_PLATFORM,
        // Windows asks for the PIN unless told not to (see OpenSSH's sk-usbhid.c).
        dwUserVerificationRequirement: if user_verification {
            WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED
        } else {
            WEBAUTHN_USER_VERIFICATION_REQUIREMENT_DISCOURAGED
        },
        ..Default::default()
    };

    let mut out: *mut WEBAUTHN_ASSERTION = ptr::null_mut();
    // SAFETY: as in `make_credential`: borrowed locals outlive the call.
    let hr = unsafe {
        (api.get_assertion)(
            parent_window(),
            PCWSTR(rp_id.as_ptr()),
            &raw const data,
            &raw const options,
            &raw mut out,
        )
    };
    if hr.is_err() {
        return Ok(Err(WebAuthnError(hr.0)));
    }
    // SAFETY: on success `out` is null or a valid assertion until freed below; `as_ref` maps
    // null to `None`.
    let Some(a) = (unsafe { out.cast_const().as_ref() }) else {
        return Err(Error::malformed("getAssertion response", "missing"));
    };
    // SAFETY: `a` stays valid until it is freed below.
    let assertion = unsafe {
        let assertion = Assertion {
            auth_data: copy_bytes(a.pbAuthenticatorData, a.cbAuthenticatorData),
            signature: copy_bytes(a.pbSignature, a.cbSignature),
            credential_id: copy_bytes(a.Credential.pbId, a.Credential.cbId),
        };
        (api.free_assertion)(out);
        assertion
    };
    Ok(Ok(assertion))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Runs on every Windows test machine: probing must never panic, and an elevated
    /// test run is reported consistently.
    #[test]
    fn probing_is_safe() {
        let version = api_version();
        if let Some(v) = version {
            assert!(v >= 1, "webauthn.dll reports API version {v}");
        }
        let _ = is_elevated();
        // Cached: same answer twice.
        assert_eq!(api_version(), version);
    }
}
