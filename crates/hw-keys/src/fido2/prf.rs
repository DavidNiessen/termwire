// SPDX-License-Identifier: GPL-3.0-or-later
//! Passkeys as a vault unlock factor: the CTAP2 `hmac-secret` extension, addressed the way
//! WebAuthn's PRF extension does it.
//!
//! * **Registration** creates a non-resident ES256 credential under the dedicated relying
//!   party id [`VAULT_RP_ID`] (never `ssh:`, so it cannot be confused with an SSH key) with
//!   `hmac-secret` enabled.
//! * **Evaluation** asks the authenticator for `HMAC-SHA-256(CredRandom, salt)` with
//!   `salt = SHA-256("WebAuthn PRF" ‖ 0x00 ‖ input)` ([`prf_salt`]), where `input` is a random
//!   32-byte value stored with the vault's key slot. Over raw HID we compute the salt
//!   ourselves; the Windows WebAuthn API computes it from the PRF input, so both paths give
//!   the same output for the same credential.
//! * **User verification is always required** (the key's PIN or built-in biometric):
//!   `hmac-secret` uses a different `CredRandom` with and without UV, so a fixed choice keeps
//!   the output stable, and it makes the security key's PIN part of the factor.
//!
//! Transports ([`prf_transport`]): on Windows with a WebAuthn API that supports PRF inputs
//! (version 4, Windows 11 22H2+) always `webauthn.dll` (USB, NFC, BLE keys and phones,
//! Windows shows its own PIN and touch dialogs); elsewhere CTAP2 over USB HID with the PIN
//! from the [`PinProvider`]. Unelevated processes on older Windows 10/11 builds cannot use
//! passkeys for the vault and get an explanatory [`Error::Unsupported`].

use std::sync::Arc;

use ctap_hid_fido2::fidokey::{
    AssertionExtension, CredentialExtension, CredentialSupportedKeyType, GetAssertionArgsBuilder,
    MakeCredentialArgsBuilder,
};
use ctap_hid_fido2::public_key_credential_user_entity::PublicKeyCredentialUserEntity;
use sha2::{Digest as _, Sha256};
use zeroize::Zeroizing;

use super::transport::Environment;
use super::{
    Capabilities, DeviceSelector, Transport, Verification, capabilities, device_lock, enumerate,
    environment, map_ctap_error, open, required_verification, resolve_single, with_pin_retry,
};
use crate::error::{Error, Result, fill_random};
use crate::pin::PinProvider;
use crate::task::blocking;

/// Relying party id of vault unlock credentials.
pub const VAULT_RP_ID: &str = "vaultport-vault";

/// Lowest Windows WebAuthn API version that takes PRF inputs in `getAssertion`.
pub(crate) const WEBAUTHN_PRF_API_VERSION: u32 = 4;

/// Unelevated Windows with an older WebAuthn API: no PRF and no raw HID access.
pub(crate) const OLD_WINDOWS: &str = "this version of Windows cannot use passkeys to unlock the vault: its WebAuthn API has no \
     PRF support (needs Windows 11 22H2 or later), and only programs running as \
     administrator may talk to security keys directly; use another unlock method";

/// The CTAP `hmac-secret` salt for a WebAuthn PRF `input`.
#[must_use]
pub fn prf_salt(input: &[u8]) -> [u8; 32] {
    let mut h = Sha256::new();
    h.update(b"WebAuthn PRF");
    h.update([0u8]);
    h.update(input);
    h.finalize().into()
}

/// Which transport vault passkeys use in this environment.
pub(crate) fn prf_transport(env: Environment) -> Result<Transport> {
    if !env.windows {
        return Ok(Transport::Hid);
    }
    match env.webauthn_api_version {
        Some(v) if v >= WEBAUTHN_PRF_API_VERSION => Ok(Transport::WebAuthn),
        // webauthn.dll exists but is too old: raw HID only works elevated.
        Some(v) if v >= 1 && !env.elevated => Err(Error::Unsupported(OLD_WINDOWS)),
        // Elevated, or Windows before 10 1903 (no webauthn.dll, HID works unelevated).
        _ => Ok(Transport::Hid),
    }
}

/// The transport vault passkeys would use now, or why they cannot be used.
pub fn transport() -> Result<Transport> {
    prf_transport(environment())
}

/// The output of one PRF evaluation.
#[derive(Clone)]
pub struct PrfOutput {
    /// The credential that answered.
    pub credential_id: Vec<u8>,
    /// `HMAC-SHA-256(CredRandomWithUV, prf_salt(input))`.
    pub output: Zeroizing<[u8; 32]>,
}

impl std::fmt::Debug for PrfOutput {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("PrfOutput")
            .field("credential_id", &hex::encode(&self.credential_id))
            .finish_non_exhaustive()
    }
}

/// Registers a new vault unlock credential on a security key or passkey provider and
/// returns its credential id. Requires user verification and a touch.
pub async fn register(user_name: &str, pin: &dyn PinProvider) -> Result<Vec<u8>> {
    let user_name: String = user_name.chars().take(64).collect();
    let user_name = if user_name.is_empty() {
        "vault".to_owned()
    } else {
        user_name
    };
    match transport()? {
        Transport::Hid => register_hid(user_name, pin).await,
        Transport::WebAuthn => register_webauthn(user_name, pin).await,
    }
}

/// Evaluates the PRF of whichever of `credentials` (credential id, PRF input) the user
/// presents. Requires user verification and a touch.
pub async fn evaluate(
    credentials: &[(Vec<u8>, [u8; 32])],
    pin: &dyn PinProvider,
) -> Result<PrfOutput> {
    if credentials.is_empty() {
        return Err(Error::KeyNotFound);
    }
    match transport()? {
        Transport::Hid => evaluate_hid(credentials.to_vec(), pin).await,
        Transport::WebAuthn => evaluate_webauthn(credentials, pin).await,
    }
}

// ----- raw CTAP2 over HID -------------------------------------------------------------------

#[derive(Debug)]
struct Registration {
    path: String,
    user_name: String,
    user_id: [u8; 32],
    challenge: [u8; 32],
}

async fn register_hid(user_name: String, pin: &dyn PinProvider) -> Result<Vec<u8>> {
    let (path, caps) = device_and_capabilities().await?;
    let verification = required_verification(caps, pin).await?;
    let mut user_id = [0u8; 32];
    fill_random(&mut user_id)?;
    let mut challenge = [0u8; 32];
    fill_random(&mut challenge)?;
    let req = Arc::new(Registration {
        path,
        user_name,
        user_id,
        challenge,
    });
    let attestation = with_pin_retry(verification, caps, pin, true, move |v| {
        make_credential(&req, &v)
    })
    .await?;
    if attestation.auth_data.len() < 37
        || attestation.auth_data[..32] != Sha256::digest(VAULT_RP_ID.as_bytes())[..]
    {
        return Err(Error::malformed(
            "makeCredential response",
            "rpIdHash does not match",
        ));
    }
    let hmac_secret = attestation
        .extensions
        .iter()
        .any(|e| matches!(e, CredentialExtension::HmacSecret(Some(true))));
    if !hmac_secret {
        return Err(Error::Unsupported(
            "this security key does not support the hmac-secret extension",
        ));
    }
    Ok(attestation.credential_descriptor.id)
}

async fn device_and_capabilities() -> Result<(String, Capabilities)> {
    blocking(|| {
        let _guard = device_lock();
        let path = resolve_single(&DeviceSelector::Auto)?;
        let caps = capabilities(&open(&path)?)?;
        Ok((path, caps))
    })
    .await
}

fn make_credential(
    req: &Registration,
    verification: &Verification,
) -> Result<ctap_hid_fido2::fidokey::make_credential::Attestation> {
    let device = open(&req.path)?;
    let user = PublicKeyCredentialUserEntity::new(
        Some(&req.user_id),
        Some(&req.user_name),
        Some(&req.user_name),
    );
    let mut builder = MakeCredentialArgsBuilder::new(VAULT_RP_ID, &req.challenge)
        .key_type(CredentialSupportedKeyType::Ecdsa256)
        .user_entity(&user)
        .extensions(&[CredentialExtension::HmacSecret(Some(true))]);
    builder = match verification {
        Verification::None => builder.without_pin_and_uv(),
        Verification::Pin(pin) => builder.pin(pin.as_str()),
        Verification::BuiltIn => builder,
    };
    device
        .make_credential_with_args(&builder.build())
        .map_err(|e| map_ctap_error(&e.to_string()))
}

#[derive(Debug)]
struct Evaluation {
    path: String,
    credential_id: Vec<u8>,
    salt: [u8; 32],
    challenge: [u8; 32],
}

/// Finds a connected authenticator holding one of `credentials` with silent (no touch)
/// probes. Returns the device path and the index of the credential.
fn locate(credentials: &[(Vec<u8>, [u8; 32])]) -> Result<(String, usize)> {
    let devices = enumerate()?;
    if devices.is_empty() {
        return Err(Error::NoDevice);
    }
    if devices.len() == 1 && credentials.len() == 1 {
        return Ok((devices[0].path.clone(), 0));
    }
    for d in &devices {
        for (i, (id, _)) in credentials.iter().enumerate() {
            let probe = || -> Result<()> {
                let device = open(&d.path)?;
                let args = GetAssertionArgsBuilder::new(VAULT_RP_ID, b"probe")
                    .credential_id(id)
                    .without_pin_and_uv()
                    .without_up()
                    .build();
                device
                    .get_assertion_with_args(&args)
                    .map(drop)
                    .map_err(|e| map_ctap_error(&e.to_string()))
            };
            if probe().is_ok() {
                return Ok((d.path.clone(), i));
            }
        }
    }
    Err(Error::KeyNotFound)
}

async fn evaluate_hid(
    credentials: Vec<(Vec<u8>, [u8; 32])>,
    pin: &dyn PinProvider,
) -> Result<PrfOutput> {
    let (path, caps, credential_id, input) = blocking(move || {
        let _guard = device_lock();
        let (path, i) = locate(&credentials)?;
        let caps = capabilities(&open(&path)?)?;
        let (id, input) = credentials.into_iter().nth(i).ok_or(Error::KeyNotFound)?;
        Ok((path, caps, id, input))
    })
    .await?;
    let verification = required_verification(caps, pin).await?;
    let mut challenge = [0u8; 32];
    fill_random(&mut challenge)?;
    let req = Arc::new(Evaluation {
        path,
        credential_id: credential_id.clone(),
        salt: prf_salt(&input),
        challenge,
    });
    let output = with_pin_retry(verification, caps, pin, true, move |v| {
        get_assertion(&req, &v)
    })
    .await?;
    Ok(PrfOutput {
        credential_id,
        output,
    })
}

fn get_assertion(req: &Evaluation, verification: &Verification) -> Result<Zeroizing<[u8; 32]>> {
    let device = open(&req.path)?;
    let mut builder = GetAssertionArgsBuilder::new(VAULT_RP_ID, &req.challenge)
        .credential_id(&req.credential_id)
        .extensions(&[AssertionExtension::HmacSecret(Some(req.salt))]);
    builder = match verification {
        Verification::None => builder.without_pin_and_uv(),
        Verification::Pin(pin) => builder.pin(pin.as_str()),
        Verification::BuiltIn => builder,
    };
    let assertion = device
        .get_assertion_with_args(&builder.build())
        .map_err(|e| map_ctap_error(&e.to_string()))?
        .into_iter()
        .next()
        .ok_or(Error::malformed("getAssertion response", "no assertion"))?;
    if !assertion.credential_id.is_empty() && assertion.credential_id != req.credential_id {
        return Err(Error::malformed(
            "getAssertion response",
            "wrong credential",
        ));
    }
    if !assertion.flags.user_verified_result {
        return Err(Error::VerificationUnavailable);
    }
    assertion
        .extensions
        .iter()
        .find_map(|e| match e {
            AssertionExtension::HmacSecret(Some(out)) => Some(Zeroizing::new(*out)),
            _ => None,
        })
        .ok_or(Error::Unsupported(
            "the security key returned no hmac-secret output",
        ))
}

// ----- Windows WebAuthn API ----------------------------------------------------------------

#[cfg(windows)]
async fn register_webauthn(user_name: String, pin: &dyn PinProvider) -> Result<Vec<u8>> {
    use super::webauthn;
    let mut challenge = [0u8; 32];
    fill_random(&mut challenge)?;
    let mut user_id = [0u8; 32];
    fill_random(&mut user_id)?;
    pin.touch_prompt();
    let result = blocking(move || {
        let _guard = device_lock();
        webauthn::make_credential(&webauthn::MakeCredential {
            application: VAULT_RP_ID,
            user_name: &user_name,
            user_id: &user_id,
            challenge: &challenge,
            algorithm: crate::sk::SkAlgorithm::EcdsaP256,
            resident: false,
            user_verification: true,
            hmac_secret: true,
        })
    })
    .await;
    pin.touch_done();
    let made = result?.map_err(|e| e.into_error("registration"))?;
    let credential = crate::cose::parse_attested_auth_data(&made.auth_data, VAULT_RP_ID)?;
    if !made.credential_id.is_empty() && made.credential_id != credential.credential_id {
        return Err(Error::malformed(
            "makeCredential response",
            "credential id mismatch",
        ));
    }
    Ok(credential.credential_id)
}

#[cfg(windows)]
async fn evaluate_webauthn(
    credentials: &[(Vec<u8>, [u8; 32])],
    pin: &dyn PinProvider,
) -> Result<PrfOutput> {
    use super::webauthn;
    use crate::sk::auth_data_flags;
    let credentials = credentials.to_vec();
    let mut challenge = [0u8; 32];
    fill_random(&mut challenge)?;
    pin.touch_prompt();
    let result = blocking(move || {
        let _guard = device_lock();
        let list: Vec<(&[u8], &[u8; 32])> = credentials
            .iter()
            .map(|(id, input)| (id.as_slice(), input))
            .collect();
        let assertion = webauthn::get_assertion_prf(VAULT_RP_ID, &list, &challenge)?;
        Ok(assertion.map(|a| (a, credentials)))
    })
    .await;
    pin.touch_done();
    let (assertion, credentials) = result?.map_err(|e| e.into_error("unlocking"))?;
    let credential_id = if assertion.credential_id.is_empty() && credentials.len() == 1 {
        credentials[0].0.clone()
    } else {
        assertion.credential_id
    };
    if !credentials.iter().any(|(id, _)| *id == credential_id) {
        return Err(Error::malformed(
            "getAssertion response",
            "wrong credential",
        ));
    }
    if assertion.auth_data.len() < 37
        || assertion.auth_data[..32] != Sha256::digest(VAULT_RP_ID.as_bytes())[..]
    {
        return Err(Error::malformed(
            "getAssertion response",
            "rpIdHash does not match",
        ));
    }
    if assertion.auth_data[32] & auth_data_flags::USER_VERIFIED == 0 {
        return Err(Error::VerificationUnavailable);
    }
    let output = assertion.output.ok_or(Error::Unsupported(
        "the passkey returned no PRF output (it may not support hmac-secret / PRF)",
    ))?;
    let output: [u8; 32] = output
        .as_slice()
        .try_into()
        .map_err(|_| Error::malformed("PRF output", "not 32 bytes"))?;
    Ok(PrfOutput {
        credential_id,
        output: Zeroizing::new(output),
    })
}

#[cfg(not(windows))]
#[allow(clippy::unused_async)]
async fn register_webauthn(_user_name: String, _pin: &dyn PinProvider) -> Result<Vec<u8>> {
    Err(Error::Unsupported(
        "the WebAuthn API is only used on Windows",
    ))
}

#[cfg(not(windows))]
#[allow(clippy::unused_async)]
async fn evaluate_webauthn(
    _credentials: &[(Vec<u8>, [u8; 32])],
    _pin: &dyn PinProvider,
) -> Result<PrfOutput> {
    Err(Error::Unsupported(
        "the WebAuthn API is only used on Windows",
    ))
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
    fn transport_choice() {
        assert_eq!(
            prf_transport(env(false, false, None)).unwrap(),
            Transport::Hid
        );
        assert_eq!(
            prf_transport(env(true, false, Some(4))).unwrap(),
            Transport::WebAuthn
        );
        // Elevated processes also use WebAuthn when it can do PRF (one path per machine).
        assert_eq!(
            prf_transport(env(true, true, Some(7))).unwrap(),
            Transport::WebAuthn
        );
        assert_eq!(
            prf_transport(env(true, true, Some(3))).unwrap(),
            Transport::Hid
        );
        assert_eq!(
            prf_transport(env(true, false, None)).unwrap(),
            Transport::Hid
        );
        assert!(matches!(
            prf_transport(env(true, false, Some(3))),
            Err(Error::Unsupported(OLD_WINDOWS))
        ));
    }

    #[test]
    fn prf_salt_follows_webauthn() {
        // SHA-256("WebAuthn PRF" || 0x00 || input), computed independently.
        let mut expected = Sha256::new();
        expected.update(b"WebAuthn PRF\x00abc");
        assert_eq!(prf_salt(b"abc"), <[u8; 32]>::from(expected.finalize()));
        assert_ne!(prf_salt(b"abc"), prf_salt(b"abd"));
    }

    struct Pin;

    #[async_trait::async_trait]
    impl PinProvider for Pin {
        async fn pin(&self) -> Option<Zeroizing<String>> {
            std::env::var("VAULTPORT_TEST_FIDO_PIN")
                .ok()
                .map(Zeroizing::new)
        }

        fn touch_prompt(&self) {}
    }

    /// Needs a security key with hmac-secret and a PIN (in `VAULTPORT_TEST_FIDO_PIN` for the
    /// HID path), and four touches: `cargo test -p hw-keys -- --ignored prf_is_stable`.
    #[tokio::test]
    #[ignore = "needs a FIDO2 security key and a person to touch it"]
    async fn prf_is_stable() {
        let id = register("test", &Pin).await.unwrap();
        let input = [42u8; 32];
        let creds = vec![(id.clone(), input)];
        let a = evaluate(&creds, &Pin).await.unwrap();
        let b = evaluate(&creds, &Pin).await.unwrap();
        assert_eq!(a.credential_id, id);
        assert_eq!(*a.output, *b.output);
        let c = evaluate(&[(id, [43u8; 32])], &Pin).await.unwrap();
        assert_ne!(*a.output, *c.output);
    }
}
