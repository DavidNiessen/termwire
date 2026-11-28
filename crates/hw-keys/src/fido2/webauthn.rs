// SPDX-License-Identifier: GPL-3.0-or-later
//! The Windows WebAuthn API (`webauthn.dll`, Windows 10 1903+): the only way unelevated
//! processes can reach FIDO2 authenticators on current Windows.
//!
//! `webauthn.dll` is loaded at run time (`LoadLibraryExW` from System32 +
//! `GetProcAddress`) rather than imported, so the app still starts on Windows versions
//! without it. SSH keys only use API version 1 structures and fields; vault unlock passkeys
//! ([`get_assertion_prf`]) need version 4 for PRF / `hmac-secret` inputs and outputs.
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
    WEBAUTHN_API_VERSION_4, WEBAUTHN_ASSERTION, WEBAUTHN_ASSERTION_VERSION_3,
    WEBAUTHN_ATTESTATION_CONVEYANCE_PREFERENCE_DIRECT, WEBAUTHN_ATTESTATION_DECODE_COMMON,
    WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY, WEBAUTHN_AUTHENTICATOR_ATTACHMENT_CROSS_PLATFORM,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_1,
    WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_6,
    WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS,
    WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_1, WEBAUTHN_CLIENT_DATA,
    WEBAUTHN_CLIENT_DATA_CURRENT_VERSION, WEBAUTHN_COMMON_ATTESTATION,
    WEBAUTHN_COSE_CREDENTIAL_PARAMETER, WEBAUTHN_COSE_CREDENTIAL_PARAMETER_CURRENT_VERSION,
    WEBAUTHN_COSE_CREDENTIAL_PARAMETERS, WEBAUTHN_CRED_WITH_HMAC_SECRET_SALT, WEBAUTHN_CREDENTIAL,
    WEBAUTHN_CREDENTIAL_ATTESTATION, WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
    WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY, WEBAUTHN_CREDENTIALS, WEBAUTHN_EXTENSION,
    WEBAUTHN_EXTENSIONS, WEBAUTHN_EXTENSIONS_IDENTIFIER_HMAC_SECRET,
    WEBAUTHN_HASH_ALGORITHM_SHA_256, WEBAUTHN_HMAC_SECRET_SALT, WEBAUTHN_HMAC_SECRET_SALT_VALUES,
    WEBAUTHN_RP_ENTITY_INFORMATION, WEBAUTHN_RP_ENTITY_INFORMATION_CURRENT_VERSION,
    WEBAUTHN_USER_ENTITY_INFORMATION, WEBAUTHN_USER_ENTITY_INFORMATION_CURRENT_VERSION,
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
use windows::core::{BOOL, HRESULT, HSTRING, PCWSTR, s, w};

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
    /// Request the CTAP2 `hmac-secret` extension (vault unlock passkeys).
    pub(crate) hmac_secret: bool,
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
    // The `hmac-secret` extension input is a BOOL (TRUE) since API version 1.
    let hmac_secret_flag = BOOL::from(true);
    let mut hmac_secret_extension = WEBAUTHN_EXTENSION {
        pwszExtensionIdentifier: WEBAUTHN_EXTENSIONS_IDENTIFIER_HMAC_SECRET,
        cbExtension: size_of::<BOOL>() as u32,
        pvExtension: (&raw const hmac_secret_flag).cast_mut().cast(),
    };
    let extensions = if req.hmac_secret {
        WEBAUTHN_EXTENSIONS {
            cExtensions: 1,
            pExtensions: &raw mut hmac_secret_extension,
        }
    } else {
        WEBAUTHN_EXTENSIONS::default()
    };
    let options = WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS {
        dwVersion: WEBAUTHN_AUTHENTICATOR_MAKE_CREDENTIAL_OPTIONS_VERSION_1,
        dwTimeoutMilliseconds: TIMEOUT_MS,
        Extensions: extensions,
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

/// Lowest API version whose `getAssertion` takes PRF / `hmac-secret` inputs
/// (`WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_6`, `pHmacSecretSaltValues`) and
/// whose assertion returns the output (`WEBAUTHN_ASSERTION_VERSION_3`, `pHmacSecret`).
const PRF_API_VERSION: u32 = super::prf::WEBAUTHN_PRF_API_VERSION;
const _: () = assert!(PRF_API_VERSION == WEBAUTHN_API_VERSION_4);

/// What [`get_assertion_prf`] returns.
pub(crate) struct PrfAssertion {
    pub(crate) auth_data: Vec<u8>,
    pub(crate) credential_id: Vec<u8>,
    /// First PRF output, if the authenticator returned one.
    pub(crate) output: Option<zeroize::Zeroizing<Vec<u8>>>,
}

/// `WebAuthNAuthenticatorGetAssertion` with user verification required and a WebAuthn PRF
/// input per allowed credential. Windows turns each input into the CTAP `hmac-secret`
/// salt `SHA-256("WebAuthn PRF" ‖ 0x00 ‖ input)` (we do not set
/// `WEBAUTHN_AUTHENTICATOR_HMAC_SECRET_VALUES_FLAG`), runs the extension's key agreement
/// with the authenticator and returns the decrypted output.
pub(crate) fn get_assertion_prf(
    rp_id: &str,
    credentials: &[(&[u8], &[u8; 32])],
    challenge: &[u8; 32],
) -> Result<std::result::Result<PrfAssertion, WebAuthnError>> {
    let api = loaded()?;
    if api.version < PRF_API_VERSION {
        return Err(Error::Unsupported(
            "this version of Windows cannot use passkeys to unlock the vault (the WebAuthn API \
             needs version 4, Windows 11 22H2 or later); use another unlock method",
        ));
    }
    if credentials.is_empty() {
        return Err(Error::KeyNotFound);
    }
    let rp = HSTRING::from(rp_id);
    let mut allowed = Vec::with_capacity(credentials.len());
    for (id, _) in credentials {
        allowed.push(WEBAUTHN_CREDENTIAL {
            dwVersion: WEBAUTHN_CREDENTIAL_CURRENT_VERSION,
            cbId: len_u32(id, "credential id")?,
            pbId: id.as_ptr().cast_mut(),
            pwszCredentialType: WEBAUTHN_CREDENTIAL_TYPE_PUBLIC_KEY,
        });
    }
    let mut salts: Vec<WEBAUTHN_HMAC_SECRET_SALT> = credentials
        .iter()
        .map(|(_, input)| WEBAUTHN_HMAC_SECRET_SALT {
            cbFirst: 32,
            pbFirst: input.as_ptr().cast_mut(),
            cbSecond: 0,
            pbSecond: ptr::null_mut(),
        })
        .collect();
    let mut per_credential: Vec<WEBAUTHN_CRED_WITH_HMAC_SECRET_SALT> = credentials
        .iter()
        .zip(salts.iter_mut())
        .map(|((id, _), salt)| {
            Ok(WEBAUTHN_CRED_WITH_HMAC_SECRET_SALT {
                cbCredID: len_u32(id, "credential id")?,
                pbCredID: id.as_ptr().cast_mut(),
                pHmacSecretSalt: &raw mut *salt,
            })
        })
        .collect::<Result<_>>()?;
    let mut salt_values = WEBAUTHN_HMAC_SECRET_SALT_VALUES {
        pGlobalHmacSalt: ptr::null_mut(),
        cCredWithHmacSecretSaltList: len_u32_count(per_credential.len())?,
        pCredWithHmacSecretSaltList: per_credential.as_mut_ptr(),
    };
    let data = WEBAUTHN_CLIENT_DATA {
        dwVersion: WEBAUTHN_CLIENT_DATA_CURRENT_VERSION,
        cbClientDataJSON: 32,
        pbClientDataJSON: challenge.as_ptr().cast_mut(),
        pwszHashAlgId: WEBAUTHN_HASH_ALGORITHM_SHA_256,
    };
    let options = WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS {
        dwVersion: WEBAUTHN_AUTHENTICATOR_GET_ASSERTION_OPTIONS_VERSION_6,
        dwTimeoutMilliseconds: TIMEOUT_MS,
        CredentialList: WEBAUTHN_CREDENTIALS {
            cCredentials: len_u32_count(allowed.len())?,
            pCredentials: allowed.as_mut_ptr(),
        },
        // Any authenticator Windows can reach: security keys (USB, NFC, BLE), phones.
        dwAuthenticatorAttachment: WEBAUTHN_AUTHENTICATOR_ATTACHMENT_ANY,
        // The hmac-secret output differs with and without user verification; always
        // requiring it keeps the output stable (and adds the key's PIN as a factor).
        dwUserVerificationRequirement: WEBAUTHN_USER_VERIFICATION_REQUIREMENT_REQUIRED,
        pHmacSecretSaltValues: &raw mut salt_values,
        ..Default::default()
    };

    let mut out: *mut WEBAUTHN_ASSERTION = ptr::null_mut();
    // SAFETY: every pointer refers to a local of this function (`allowed`, `salts`,
    // `per_credential`, `salt_values`, `data`, `options`, `rp`) or to the caller's
    // `credentials`, all of which outlive the call; the API does not keep them.
    let hr = unsafe {
        (api.get_assertion)(
            parent_window(),
            PCWSTR(rp.as_ptr()),
            &raw const data,
            &raw const options,
            &raw mut out,
        )
    };
    if hr.is_err() {
        return Ok(Err(WebAuthnError(hr.0)));
    }
    // SAFETY: on success `out` is null or a valid assertion until freed below.
    let Some(a) = (unsafe { out.cast_const().as_ref() }) else {
        return Err(Error::malformed("getAssertion response", "missing"));
    };
    // SAFETY: `a` stays valid until it is freed below. `pHmacSecret` exists from assertion
    // version 3 on and is only read then; its buffers are described by their lengths.
    let assertion = unsafe {
        let output = if a.dwVersion >= WEBAUTHN_ASSERTION_VERSION_3 && !a.pHmacSecret.is_null() {
            let salt = &*a.pHmacSecret;
            Some(zeroize::Zeroizing::new(copy_bytes(
                salt.pbFirst,
                salt.cbFirst,
            )))
        } else {
            None
        };
        let assertion = PrfAssertion {
            auth_data: copy_bytes(a.pbAuthenticatorData, a.cbAuthenticatorData),
            credential_id: copy_bytes(a.Credential.pbId, a.Credential.cbId),
            output,
        };
        (api.free_assertion)(out);
        assertion
    };
    Ok(Ok(assertion))
}

fn len_u32_count(n: usize) -> Result<u32> {
    u32::try_from(n).map_err(|_| Error::malformed("credential list", "too long"))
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
