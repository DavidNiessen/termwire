// SPDX-License-Identifier: GPL-3.0-or-later
//! FIDO2 security keys: CTAP2 over USB HID, using the pure-Rust `ctap-hid-fido2` crate on
//! top of `hidapi` (Linux: hidraw + libudev, macOS: IOKit, Windows: HID API), and on
//! Windows also the Windows WebAuthn API (`webauthn.dll`).
//!
//! The protocol mapping follows OpenSSH's `sk-usbhid.c`:
//!
//! * **Enrollment** is `authenticatorMakeCredential` with relying party id = the
//!   application (`ssh:` by default), a random 32-byte challenge and a random 32-byte user
//!   id (so resident credentials never overwrite each other), requesting ES256 or EdDSA.
//! * **Signing** is `authenticatorGetAssertion` with the stored key handle in the allow
//!   list and `clientDataHash = SHA256(data)`; the authenticator data flags and counter are
//!   copied into the `sk-*` signature ([`SkSignature`]).
//! * A PIN is only requested when needed: for keys enrolled with
//!   `verify-required`, for resident credentials, when the authenticator demands it
//!   (`CTAP2_ERR_PIN_REQUIRED`, e.g. `alwaysUv`), and for enrollment on authenticators
//!   that require it. Keys without a PIN but with built-in user verification (biometric
//!   keys) use the `uv` option instead.
//! * **Loading resident keys** ([`load_resident_keys`], like `ssh-keygen -K`) uses CTAP
//!   2.1 credential management (`credMgmt` or the `credentialMgmtPreview` command) with
//!   the PIN, keeps relying parties whose id starts with `ssh:` (case-insensitive) and
//!   sets the flags OpenSSH sets: touch required, resident, and verification required for
//!   `credProtect` level 3 credentials.
//!
//! All device I/O is blocking and runs on tokio's blocking pool; operations are serialized
//! process-wide because authenticators handle one CTAP transaction at a time.
//!
//! # Platform access and transport choice
//!
//! * Linux: the user needs read/write access to the authenticator's `/dev/hidraw*` node
//!   (systemd `uaccess` rules or libfido2's `70-u2f.rules`).
//! * macOS: works for non-sandboxed apps; sandboxed apps need the USB device entitlement.
//! * Windows ≥ 10 1903 only lets elevated processes talk to FIDO devices over raw HID.
//!   Unelevated processes enroll and sign through the Windows WebAuthn API instead
//!   ([`Transport::WebAuthn`]); elevated ones use HID and fall back to WebAuthn when HID
//!   finds no authenticator (NFC, BLE). Without `webauthn.dll` (older Windows) HID is
//!   used, which works unelevated there. The choice is automatic; an explicit
//!   [`DeviceSelector::Path`] always means HID.
//!
//! # The Windows WebAuthn API
//!
//! `webauthn.dll` hashes the client data itself and has no way to pass a precomputed
//! `clientDataHash` (checked up to API version 9). We pass the SSH message as the client
//! data, as libfido2's Windows backend and OpenSSH do, so the authenticator signs
//! `authData || SHA256(message)` and the result is an ordinary `sk-*` signature that any
//! OpenSSH ≥ 8.2 server accepts, for **both Ed25519 and ECDSA** keys (the authenticator
//! and Windows must support EdDSA for `ed25519-sk`; YubiKey ≥ 5.2.3 do). Every signature
//! is verified before use; should Windows ever reject or rewrite non-JSON client data,
//! ECDSA keys switch (once per process) to real WebAuthn client data JSON and OpenSSH's
//! `webauthn-sk-ecdsa-sha2-nistp256@openssh.com` signature format (OpenSSH ≥ 8.4
//! servers), while Ed25519 keys fail with [`Error::Unsupported`] because OpenSSH has no
//! WebAuthn format for them.
//!
//! Differences from HID on that path: Windows shows its own dialogs for the PIN and the
//! touch (the [`PinProvider`] is only used for the touch banner); `no-touch-required`
//! cannot be honoured (Windows always asks for a touch, which servers accept); and
//! resident keys cannot be loaded, because the API has no credential management for
//! security keys (`WebAuthNGetPlatformCredentialList`, API v4+, lists credentials
//! Windows itself stores and returns no public keys). [`load_resident_keys`] then fails with a
//! message asking to run elevated once.
//!
//! # Limitations
//!
//! * `ctap-hid-fido2` copies the PIN into non-zeroized buffers internally; our copies are
//!   zeroized.
//! * There is no cancellation: an operation waiting for a touch ends when the
//!   authenticator times out (typically 30 s; 60 s in the Windows dialog).

use std::sync::{Arc, Mutex, MutexGuard};

use ctap_hid_fido2::fidokey::credential_management::credential_management_params::CredentialProtectionPolicy;
use ctap_hid_fido2::fidokey::get_info::InfoOption;
use ctap_hid_fido2::fidokey::{
    CredentialSupportedKeyType, GetAssertionArgsBuilder, MakeCredentialArgsBuilder,
};
use ctap_hid_fido2::public_key::PublicKeyType;
use ctap_hid_fido2::public_key_credential_user_entity::PublicKeyCredentialUserEntity;
use ctap_hid_fido2::{FidoKeyHid, FidoKeyHidFactory, HidParam, LibCfg};
use sha2::{Digest as _, Sha256};
use zeroize::Zeroizing;

use crate::error::{Error, Result, fill_random};
use crate::pin::PinProvider;
use crate::signer::HardwareSigner;
use crate::sk::{DEFAULT_APPLICATION, SkAlgorithm, SkKey, SkSignature, auth_data_flags, key_flags};
use crate::task::blocking;

pub mod prf;
mod resident;
mod transport;
#[cfg(windows)]
mod webauthn;

pub use resident::ResidentKey;
pub use transport::Transport;
use transport::{Environment, Operation};

/// The facts the transport choice depends on, probed now (cheap; `webauthn.dll` is
/// loaded at most once).
fn environment() -> Environment {
    #[cfg(windows)]
    {
        Environment {
            windows: true,
            elevated: webauthn::is_elevated(),
            webauthn_api_version: webauthn::api_version(),
        }
    }
    #[cfg(not(windows))]
    {
        Environment {
            windows: false,
            elevated: false,
            webauthn_api_version: None,
        }
    }
}

/// The transport enrollment and signing try first in this process (for display).
pub fn preferred_transport() -> Transport {
    transport::plan(environment(), Operation::Sign, &DeviceSelector::Auto)
        .ok()
        .and_then(|plan| plan.first().copied())
        .unwrap_or(Transport::Hid)
}

/// Serializes all CTAP transactions in this process.
static DEVICE_LOCK: Mutex<()> = Mutex::new(());

fn device_lock() -> MutexGuard<'static, ()> {
    // A poisoned lock only means a previous operation panicked; the guarded state is `()`.
    DEVICE_LOCK
        .lock()
        .unwrap_or_else(std::sync::PoisonError::into_inner)
}

/// A connected FIDO2 HID authenticator.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DeviceInfo {
    /// Platform HID path; pass it back in [`DeviceSelector::Path`].
    pub path: String,
    /// USB vendor id.
    pub vendor_id: u16,
    /// USB product id.
    pub product_id: u16,
    /// Product string reported by the device.
    pub product: String,
}

/// Which authenticator to use.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub enum DeviceSelector {
    /// The only connected authenticator. When signing with several connected, the one
    /// holding the credential is found with a silent (no-touch) probe.
    #[default]
    Auto,
    /// A specific device from [`list_devices`].
    Path(String),
}

/// Lists connected FIDO2 HID authenticators.
pub async fn list_devices() -> Result<Vec<DeviceInfo>> {
    blocking(|| {
        let _guard = device_lock();
        enumerate()
    })
    .await
}

/// `ctap-hid-fido2` panics if the HID subsystem cannot be initialised; probe it first
/// (hidapi keeps one global context, so a successful probe makes the library's own
/// initialisation succeed too).
fn ensure_hid() -> Result<()> {
    hidapi::HidApi::new()
        .map(drop)
        .map_err(|_| Error::Authenticator("the HID subsystem is not available".to_owned()))
}

fn enumerate() -> Result<Vec<DeviceInfo>> {
    ensure_hid()?;
    Ok(ctap_hid_fido2::get_fidokey_devices()
        .into_iter()
        .filter_map(|d| match d.param {
            HidParam::Path(path) => Some(DeviceInfo {
                path,
                vendor_id: d.vid,
                product_id: d.pid,
                product: d.product_string,
            }),
            HidParam::VidPid { .. } => None,
        })
        .collect())
}

fn lib_cfg() -> LibCfg {
    let mut cfg = LibCfg::init();
    // Never print to stdout/stderr; prompts go through `PinProvider::touch_prompt`.
    cfg.enable_log = false;
    cfg.enable_keep_alive_msg = false;
    cfg.keep_alive_msg.clear();
    cfg
}

fn open(path: &str) -> Result<FidoKeyHid> {
    ensure_hid()?;
    FidoKeyHidFactory::create_by_params(&[HidParam::Path(path.to_owned())], &lib_cfg())
        .map_err(|e| map_ctap_error(&e.to_string()))
}

/// Maps a `ctap-hid-fido2` error message (which embeds the CTAP status name) to [`Error`].
fn map_ctap_error(message: &str) -> Error {
    const CANCELLED: [&str; 4] = [
        "CTAP2_ERR_OPERATION_DENIED",
        "CTAP2_ERR_USER_ACTION_TIMEOUT",
        "CTAP2_ERR_ACTION_TIMEOUT",
        "CTAP2_ERR_KEEPALIVE_CANCEL",
    ];
    let has = |code: &str| message.contains(code);
    if has("CTAP2_ERR_PIN_INVALID") {
        Error::PinInvalid
    } else if has("CTAP2_ERR_PIN_BLOCKED") || has("CTAP2_ERR_PIN_AUTH_BLOCKED") {
        Error::PinBlocked
    } else if has("CTAP2_ERR_PIN_REQUIRED") {
        Error::PinRequired
    } else if has("CTAP2_ERR_PIN_NOT_SET") {
        Error::VerificationUnavailable
    } else if has("CTAP2_ERR_NO_CREDENTIALS") || has("CTAP2_ERR_INVALID_CREDENTIAL") {
        Error::KeyNotFound
    } else if has("CTAP2_ERR_CREDENTIAL_EXCLUDED") {
        Error::AlreadyExists
    } else if has("CTAP2_ERR_UNSUPPORTED_ALGORITHM") {
        Error::Unsupported("the security key does not support this key type")
    } else if CANCELLED.iter().any(|c| has(c)) {
        Error::Cancelled
    } else {
        // Bounded, and free of secrets: the crate's messages only describe status codes.
        Error::Authenticator(message.chars().take(200).collect())
    }
}

#[derive(Debug, Clone, Copy, Default)]
struct Capabilities {
    client_pin: bool,
    built_in_uv: bool,
    make_cred_uv_not_required: bool,
    credential_management: bool,
    credential_management_preview: bool,
}

fn capabilities(device: &FidoKeyHid) -> Result<Capabilities> {
    let info = device
        .get_info()
        .map_err(|e| map_ctap_error(&e.to_string()))?;
    let option = |name: &str| {
        info.options
            .iter()
            .any(|(key, value)| key == name && *value)
    };
    Ok(Capabilities {
        client_pin: option(InfoOption::ClientPin.as_ref()),
        built_in_uv: option(InfoOption::Uv.as_ref()),
        make_cred_uv_not_required: option(InfoOption::MakeCredUvNotRqd.as_ref()),
        credential_management: option(InfoOption::CredMgmt.as_ref()),
        credential_management_preview: option(InfoOption::CredentialMgmtPreview.as_ref()),
    })
}

/// How the user is verified for one CTAP request.
enum Verification {
    None,
    Pin(Zeroizing<String>),
    BuiltIn,
}

async fn ask_pin(provider: &dyn PinProvider) -> Result<Verification> {
    provider
        .pin()
        .await
        .map(Verification::Pin)
        .ok_or(Error::PinRequired)
}

/// Picks the verification method when user verification is mandatory.
async fn required_verification(
    caps: Capabilities,
    provider: &dyn PinProvider,
) -> Result<Verification> {
    if caps.client_pin {
        ask_pin(provider).await
    } else if caps.built_in_uv {
        Ok(Verification::BuiltIn)
    } else {
        Err(Error::VerificationUnavailable)
    }
}

/// Runs `op` once, and once more with a PIN if the authenticator demanded one.
async fn with_pin_retry<T, F>(
    mut verification: Verification,
    caps: Capabilities,
    provider: &dyn PinProvider,
    touch: bool,
    op: F,
) -> Result<T>
where
    T: Send + 'static,
    F: Fn(Verification) -> Result<T> + Clone + Send + Sync + 'static,
{
    let mut retried = false;
    loop {
        if touch {
            provider.touch_prompt();
        }
        let attempt = op.clone();
        let result = blocking(move || {
            let _guard = device_lock();
            attempt(verification)
        })
        .await;
        if touch {
            provider.touch_done();
        }
        match result {
            Err(Error::PinRequired) if !retried && caps.client_pin => {
                retried = true;
                verification = ask_pin(provider).await?;
            }
            other => return other,
        }
    }
}

/// Options for [`enroll`]. The defaults match `ssh-keygen -t ed25519-sk`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnrollOptions {
    /// Key type. Ed25519 needs a reasonably recent authenticator (e.g. YubiKey ≥ 5.2.3);
    /// ECDSA P-256 works everywhere.
    pub algorithm: SkAlgorithm,
    /// FIDO application; must start with `ssh:` (OpenSSH rule).
    pub application: String,
    /// User name stored with resident credentials.
    pub user_name: String,
    /// Create a resident (discoverable) credential (`-O resident`). Requires a PIN.
    pub resident: bool,
    /// Require a touch for every signature (cleared by `-O no-touch-required`).
    pub require_user_presence: bool,
    /// Require PIN / biometric verification for every signature (`-O verify-required`).
    pub require_user_verification: bool,
    /// Which authenticator to enroll on.
    pub device: DeviceSelector,
}

impl Default for EnrollOptions {
    fn default() -> Self {
        Self {
            algorithm: SkAlgorithm::Ed25519,
            application: DEFAULT_APPLICATION.to_owned(),
            user_name: "openssh".to_owned(),
            resident: false,
            require_user_presence: true,
            require_user_verification: false,
            device: DeviceSelector::Auto,
        }
    }
}

impl EnrollOptions {
    fn key_flags(&self) -> u8 {
        let mut flags = 0;
        if self.require_user_presence {
            flags |= key_flags::USER_PRESENCE_REQUIRED;
        }
        if self.require_user_verification {
            flags |= key_flags::USER_VERIFICATION_REQUIRED;
        }
        if self.resident {
            flags |= key_flags::RESIDENT_KEY;
        }
        flags
    }
}

/// Attestation returned by the authenticator at enrollment (for optional verification
/// against vendor roots; OpenSSH's `-O write-attestation`).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnrollmentAttestation {
    /// Attestation statement format (`packed`, `fido-u2f`, `none`, ...).
    pub format: String,
    /// Raw authenticator data from `makeCredential`.
    pub authenticator_data: Vec<u8>,
    /// Attestation signature.
    pub signature: Vec<u8>,
    /// Attestation certificate chain (DER), leaf first. May be empty.
    pub certificates: Vec<Vec<u8>>,
    /// The challenge whose SHA-256 was used as client data hash.
    pub challenge: [u8; 32],
    /// Authenticator model id.
    pub aaguid: Vec<u8>,
}

/// Result of [`enroll`].
#[derive(Debug, Clone)]
pub struct Enrollment {
    /// The new key. Persist [`SkKey::key_handle`] in the vault (encrypted) and the public
    /// key in `KeyMeta`; [`SkKey::to_openssh_private_key`] exports it for OpenSSH.
    pub key: SkKey,
    /// Attestation data.
    pub attestation: EnrollmentAttestation,
}

/// Creates a new credential on a security key (`ssh-keygen -t *-sk`).
///
/// The user must touch the key; a PIN is requested through `pin` when required (or by
/// Windows itself on the [`Transport::WebAuthn`] path).
pub async fn enroll(options: &EnrollOptions, pin: &dyn PinProvider) -> Result<Enrollment> {
    if !options.application.starts_with(DEFAULT_APPLICATION)
        || options.application.len() > 255
        || options.user_name.is_empty()
        || options.user_name.len() > 64
    {
        return Err(Error::malformed(
            "enrollment options",
            "application must start with \"ssh:\" and names must be 1-64 bytes",
        ));
    }
    let plan = transport::plan(environment(), Operation::Enroll, &options.device)?;
    for (i, transport) in plan.iter().enumerate() {
        let result = match transport {
            Transport::Hid => enroll_hid(options, pin).await,
            Transport::WebAuthn => enroll_webauthn(options, pin).await,
        };
        match result {
            Err(Error::NoDevice) if i + 1 < plan.len() => {}
            other => return other,
        }
    }
    Err(Error::NoDevice)
}

async fn enroll_hid(options: &EnrollOptions, pin: &dyn PinProvider) -> Result<Enrollment> {
    let selector = options.device.clone();
    let (path, caps) = blocking(move || {
        let _guard = device_lock();
        let path = resolve_single(&selector)?;
        let caps = capabilities(&open(&path)?)?;
        Ok((path, caps))
    })
    .await?;

    let pin_needed = caps.client_pin
        && (options.resident
            || options.require_user_verification
            || !caps.make_cred_uv_not_required);
    let verification = if pin_needed {
        ask_pin(pin).await?
    } else if options.require_user_verification {
        required_verification(caps, pin).await?
    } else {
        Verification::None
    };

    let mut challenge = [0u8; 32];
    fill_random(&mut challenge)?;
    let mut user_id = [0u8; 32];
    fill_random(&mut user_id)?;

    let request = Arc::new(MakeCredentialRequest {
        path,
        application: options.application.clone(),
        user_name: options.user_name.clone(),
        user_id,
        challenge,
        algorithm: options.algorithm,
        resident: options.resident,
    });
    let attestation = with_pin_retry(verification, caps, pin, true, move |v| {
        make_credential(&request, &v)
    })
    .await?;

    let key = key_from_attestation(options, &attestation)?;
    Ok(Enrollment {
        key,
        attestation: EnrollmentAttestation {
            format: attestation.fmt,
            authenticator_data: attestation.auth_data,
            signature: attestation.attstmt_sig,
            certificates: attestation.attstmt_x5c,
            challenge,
            aaguid: attestation.aaguid,
        },
    })
}

#[derive(Debug)]
struct MakeCredentialRequest {
    path: String,
    application: String,
    user_name: String,
    user_id: [u8; 32],
    challenge: [u8; 32],
    algorithm: SkAlgorithm,
    resident: bool,
}

fn make_credential(
    req: &MakeCredentialRequest,
    verification: &Verification,
) -> Result<ctap_hid_fido2::fidokey::make_credential::Attestation> {
    let device = open(&req.path)?;
    let user = PublicKeyCredentialUserEntity::new(
        Some(&req.user_id),
        Some(&req.user_name),
        Some(&req.user_name),
    );
    let key_type = match req.algorithm {
        SkAlgorithm::Ed25519 => CredentialSupportedKeyType::Ed25519,
        SkAlgorithm::EcdsaP256 => CredentialSupportedKeyType::Ecdsa256,
    };
    let mut builder = MakeCredentialArgsBuilder::new(&req.application, &req.challenge)
        .key_type(key_type)
        .user_entity(&user);
    if req.resident {
        builder = builder.resident_key();
    }
    builder = match verification {
        Verification::None => builder.without_pin_and_uv(),
        Verification::Pin(pin) => builder.pin(pin.as_str()),
        // `new` requests `uv: true` by default.
        Verification::BuiltIn => builder,
    };
    device
        .make_credential_with_args(&builder.build())
        .map_err(|e| map_ctap_error(&e.to_string()))
}

fn key_from_attestation(
    options: &EnrollOptions,
    attestation: &ctap_hid_fido2::fidokey::make_credential::Attestation,
) -> Result<SkKey> {
    const WHAT: &str = "makeCredential response";
    let auth_data = &attestation.auth_data;
    if auth_data.len() < 37 || auth_data[..32] != Sha256::digest(options.application.as_bytes())[..]
    {
        return Err(Error::malformed(
            WHAT,
            "rpIdHash does not match the application",
        ));
    }
    if auth_data[32] & auth_data_flags::ATTESTED_CREDENTIAL_DATA == 0 {
        return Err(Error::malformed(WHAT, "no attested credential data"));
    }
    let type_ok = matches!(
        (
            &attestation.credential_publickey.key_type,
            options.algorithm
        ),
        (PublicKeyType::Ed25519, SkAlgorithm::Ed25519)
            | (PublicKeyType::Ecdsa256, SkAlgorithm::EcdsaP256)
    );
    if !type_ok {
        return Err(Error::malformed(WHAT, "unexpected credential key type"));
    }
    SkKey::new(
        options.algorithm,
        &attestation.credential_publickey.der,
        options.application.clone(),
        options.key_flags(),
        attestation.credential_descriptor.id.clone(),
    )
}

fn resolve_single(selector: &DeviceSelector) -> Result<String> {
    match selector {
        DeviceSelector::Path(path) => Ok(path.clone()),
        DeviceSelector::Auto => {
            let mut devices = enumerate()?;
            match devices.len() {
                0 => Err(Error::NoDevice),
                1 => Ok(devices.remove(0).path),
                _ => Err(Error::MultipleDevices),
            }
        }
    }
}

/// Finds the authenticator that holds `key_handle` with a silent assertion (`up: false`),
/// as OpenSSH does when several keys are plugged in.
fn resolve_for_credential(
    selector: &DeviceSelector,
    application: &str,
    key_handle: &[u8],
) -> Result<String> {
    if let DeviceSelector::Path(path) = selector {
        return Ok(path.clone());
    }
    let devices = enumerate()?;
    match devices.len() {
        0 => Err(Error::NoDevice),
        1 => Ok(devices[0].path.clone()),
        _ => devices
            .into_iter()
            .find(|d| {
                let probe = || -> Result<()> {
                    let device = open(&d.path)?;
                    let args = GetAssertionArgsBuilder::new(application, b"probe")
                        .credential_id(key_handle)
                        .without_pin_and_uv()
                        .without_up()
                        .build();
                    device
                        .get_assertion_with_args(&args)
                        .map(|_| ())
                        .map_err(|e| map_ctap_error(&e.to_string()))
                };
                probe().is_ok()
            })
            .map(|d| d.path)
            .ok_or(Error::KeyNotFound),
    }
}

#[derive(Debug)]
struct AssertionRequest {
    path: String,
    application: String,
    key_handle: Zeroizing<Vec<u8>>,
    data: Vec<u8>,
    user_presence: bool,
}

fn get_assertion(
    req: &AssertionRequest,
    verification: &Verification,
) -> Result<(Vec<u8>, Vec<u8>)> {
    let device = open(&req.path)?;
    let mut builder =
        GetAssertionArgsBuilder::new(&req.application, &req.data).credential_id(&req.key_handle);
    builder = match verification {
        Verification::None => builder.without_pin_and_uv(),
        Verification::Pin(pin) => builder.pin(pin.as_str()),
        // `uv: true` is the builder default.
        Verification::BuiltIn => builder,
    };
    if !req.user_presence {
        builder = builder.without_up();
    }
    let assertions = device
        .get_assertion_with_args(&builder.build())
        .map_err(|e| map_ctap_error(&e.to_string()))?;
    let assertion = assertions
        .into_iter()
        .next()
        .ok_or(Error::malformed("getAssertion response", "no assertion"))?;
    if !assertion.credential_id.is_empty() && assertion.credential_id != *req.key_handle {
        return Err(Error::malformed(
            "getAssertion response",
            "wrong credential",
        ));
    }
    Ok((assertion.auth_data, assertion.signature))
}

/// Signs `data` with a security key and returns the complete SSH signature: `sk-*`, or
/// on the WebAuthn fallback described in the module docs
/// `webauthn-sk-ecdsa-sha2-nistp256@openssh.com`.
///
/// The signature is verified against the key before it is returned.
pub async fn sign(
    key: &SkKey,
    device: &DeviceSelector,
    pin: &dyn PinProvider,
    data: &[u8],
) -> Result<Vec<u8>> {
    let plan = transport::plan(environment(), Operation::Sign, device)?;
    for (i, transport) in plan.iter().enumerate() {
        let result = match transport {
            Transport::Hid => sign_hid(key, device, pin, data).await,
            Transport::WebAuthn => sign_webauthn(key, pin, data).await,
        };
        match result {
            Err(Error::NoDevice) if i + 1 < plan.len() => {}
            other => return other,
        }
    }
    Err(Error::NoDevice)
}

async fn sign_hid(
    key: &SkKey,
    device: &DeviceSelector,
    pin: &dyn PinProvider,
    data: &[u8],
) -> Result<Vec<u8>> {
    let selector = device.clone();
    let application = key.application().to_owned();
    let handle = Zeroizing::new(key.key_handle().to_vec());
    let (path, caps) = {
        let application = application.clone();
        let handle = handle.clone();
        blocking(move || {
            let _guard = device_lock();
            let path = resolve_for_credential(&selector, &application, &handle)?;
            let caps = capabilities(&open(&path)?)?;
            Ok((path, caps))
        })
        .await?
    };

    let verification = if key.requires_user_verification() {
        required_verification(caps, pin).await?
    } else {
        Verification::None
    };

    let request = Arc::new(AssertionRequest {
        path,
        application,
        key_handle: handle,
        data: data.to_vec(),
        user_presence: key.requires_user_presence(),
    });
    let (auth_data, raw_signature) = with_pin_retry(
        verification,
        caps,
        pin,
        key.requires_user_presence(),
        move |v| get_assertion(&request, &v),
    )
    .await?;

    let signature = SkSignature::from_assertion(key, &auth_data, &raw_signature)?;
    let blob = signature.encode();
    key.verify(data, &blob)?;
    Ok(blob)
}

/// Set once Windows refused (or altered) the SSH message as client data; ECDSA keys then
/// sign WebAuthn client data JSON for the rest of the process.
#[cfg(windows)]
static WEBAUTHN_JSON_CLIENT_DATA: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

#[cfg(windows)]
fn webauthn_json_mode() -> bool {
    WEBAUTHN_JSON_CLIENT_DATA.load(std::sync::atomic::Ordering::Relaxed)
}

#[cfg(not(windows))]
const fn webauthn_json_mode() -> bool {
    false
}

#[cfg(windows)]
const ED25519_NEEDS_RAW_CLIENT_DATA: &str = "this version of Windows does not pass SSH data to the security key unchanged, and \
     OpenSSH has no WebAuthn signature format for Ed25519 keys; use an ECDSA security key, \
     or run Vaultport as administrator so it can talk to the key directly";

#[cfg(windows)]
async fn enroll_webauthn(options: &EnrollOptions, pin: &dyn PinProvider) -> Result<Enrollment> {
    let mut challenge = [0u8; 32];
    fill_random(&mut challenge)?;
    let mut user_id = [0u8; 32];
    fill_random(&mut user_id)?;
    let application = options.application.clone();
    let user_name = options.user_name.clone();
    let algorithm = options.algorithm;
    let resident = options.resident;
    let user_verification = options.require_user_verification;

    pin.touch_prompt();
    let result = blocking(move || {
        let _guard = device_lock();
        webauthn::make_credential(&webauthn::MakeCredential {
            application: &application,
            user_name: &user_name,
            user_id: &user_id,
            challenge: &challenge,
            algorithm,
            resident,
            user_verification,
            hmac_secret: false,
        })
    })
    .await;
    pin.touch_done();
    let made = result?.map_err(|e| e.into_error("enrollment"))?;

    let credential = crate::cose::parse_attested_auth_data(&made.auth_data, &options.application)?;
    if credential.algorithm != options.algorithm {
        return Err(Error::malformed(
            "makeCredential response",
            "unexpected credential key type",
        ));
    }
    if !made.credential_id.is_empty() && made.credential_id != credential.credential_id {
        return Err(Error::malformed(
            "makeCredential response",
            "credential id mismatch",
        ));
    }
    let key = SkKey::new(
        options.algorithm,
        &credential.public_key,
        options.application.clone(),
        options.key_flags(),
        credential.credential_id,
    )?;
    Ok(Enrollment {
        key,
        attestation: EnrollmentAttestation {
            format: made.format,
            authenticator_data: made.auth_data,
            signature: made.signature,
            certificates: made.certificates,
            challenge,
            aaguid: credential.aaguid.to_vec(),
        },
    })
}

#[cfg(not(windows))]
#[allow(clippy::unused_async)]
async fn enroll_webauthn(_options: &EnrollOptions, _pin: &dyn PinProvider) -> Result<Enrollment> {
    Err(Error::Unsupported(
        "the WebAuthn API is only used on Windows",
    ))
}

/// Outcome of one WebAuthn signing attempt.
#[cfg(windows)]
enum WebAuthnAttempt {
    Signed(Vec<u8>),
    /// Windows rejected the raw SSH message as client data, or the signature does not
    /// cover `SHA256(message)`: retry with WebAuthn client data JSON.
    NeedsJsonClientData,
}

#[cfg(windows)]
async fn webauthn_attempt(
    key: &SkKey,
    pin: &dyn PinProvider,
    data: &[u8],
    json: bool,
) -> Result<WebAuthnAttempt> {
    let client_data = if json {
        crate::sk::client_data_json(data, key.application())?
    } else {
        data.to_vec()
    };
    let application = key.application().to_owned();
    let handle = Zeroizing::new(key.key_handle().to_vec());
    let user_verification = key.requires_user_verification();
    let request_data = client_data.clone();

    pin.touch_prompt();
    let result = blocking(move || {
        let _guard = device_lock();
        webauthn::get_assertion(&application, &handle, &request_data, user_verification)
    })
    .await;
    pin.touch_done();
    let assertion = match result? {
        Ok(assertion) => assertion,
        Err(e) if !json && transport::is_invalid_request(e.0) => {
            return Ok(WebAuthnAttempt::NeedsJsonClientData);
        }
        Err(e) => return Err(e.into_error("signing")),
    };
    if !assertion.credential_id.is_empty() && assertion.credential_id != key.key_handle() {
        return Err(Error::malformed(
            "getAssertion response",
            "wrong credential",
        ));
    }
    let signature = if json {
        SkSignature::from_webauthn_assertion(
            key,
            &assertion.auth_data,
            &assertion.signature,
            key.application(),
            &client_data,
        )?
    } else {
        SkSignature::from_assertion(key, &assertion.auth_data, &assertion.signature)?
    };
    let blob = signature.encode();
    match key.verify(data, &blob) {
        Ok(_) => Ok(WebAuthnAttempt::Signed(blob)),
        Err(Error::InvalidSignature) if !json => Ok(WebAuthnAttempt::NeedsJsonClientData),
        Err(e) => Err(e),
    }
}

#[cfg(windows)]
async fn sign_webauthn(key: &SkKey, pin: &dyn PinProvider, data: &[u8]) -> Result<Vec<u8>> {
    let ecdsa = key.algorithm() == SkAlgorithm::EcdsaP256;
    match webauthn_attempt(key, pin, data, ecdsa && webauthn_json_mode()).await? {
        WebAuthnAttempt::Signed(blob) => Ok(blob),
        WebAuthnAttempt::NeedsJsonClientData if ecdsa => {
            WEBAUTHN_JSON_CLIENT_DATA.store(true, std::sync::atomic::Ordering::Relaxed);
            match webauthn_attempt(key, pin, data, true).await? {
                WebAuthnAttempt::Signed(blob) => Ok(blob),
                WebAuthnAttempt::NeedsJsonClientData => Err(Error::InvalidSignature),
            }
        }
        WebAuthnAttempt::NeedsJsonClientData => {
            Err(Error::Unsupported(ED25519_NEEDS_RAW_CLIENT_DATA))
        }
    }
}

#[cfg(not(windows))]
#[allow(clippy::unused_async)]
async fn sign_webauthn(_key: &SkKey, _pin: &dyn PinProvider, _data: &[u8]) -> Result<Vec<u8>> {
    Err(Error::Unsupported(
        "the WebAuthn API is only used on Windows",
    ))
}

/// Loads the resident (discoverable) SSH keys stored on a security key, like
/// `ssh-keygen -K`. Asks for the PIN through `pin` (credential management requires it).
///
/// Needs raw HID access; on Windows ≥ 10 1903 that means an elevated process, otherwise
/// this fails with [`Error::Unsupported`] explaining why. Credentials of other key types
/// (e.g. RS256) are skipped. Returns an empty list when the key holds no SSH credentials.
pub async fn load_resident_keys(
    device: &DeviceSelector,
    pin: &dyn PinProvider,
) -> Result<Vec<ResidentKey>> {
    transport::plan(environment(), Operation::LoadResident, device)?;
    let selector = device.clone();
    let (path, caps) = blocking(move || {
        let _guard = device_lock();
        let path = resolve_single(&selector)?;
        let caps = capabilities(&open(&path)?)?;
        Ok((path, caps))
    })
    .await?;
    if !caps.credential_management && !caps.credential_management_preview {
        return Err(Error::Unsupported(
            "this security key cannot list its resident keys (no CTAP 2.1 credential management)",
        ));
    }
    if !caps.client_pin {
        // Credential management needs a PIN token; keys without a PIN set cannot hold
        // PIN-protected resident credentials either.
        return Err(Error::VerificationUnavailable);
    }
    let pin = pin.pin().await.ok_or(Error::PinRequired)?;
    blocking(move || {
        let _guard = device_lock();
        enumerate_resident(&path, caps, &pin)
    })
    .await
}

fn enumerate_resident(path: &str, caps: Capabilities, pin: &str) -> Result<Vec<ResidentKey>> {
    let mut device = open(path)?;
    // Prefer the CTAP 2.1 command; YubiKey 5 < 5.2.3 only have the preview one.
    device.use_pre_credential_management = !caps.credential_management;
    let rps = match device.credential_management_enumerate_rps(Some(pin)) {
        Ok(rps) => rps,
        Err(e) => {
            return match map_ctap_error(&e.to_string()) {
                Error::KeyNotFound => Ok(Vec::new()),
                other => Err(other),
            };
        }
    };
    let mut out = Vec::new();
    for rp in rps {
        let rp_id = rp.public_key_credential_rp_entity.id;
        if !resident::is_ssh_application(&rp_id) {
            continue;
        }
        let credentials =
            match device.credential_management_enumerate_credentials(Some(pin), &rp.rpid_hash) {
                Ok(credentials) => credentials,
                Err(e) => match map_ctap_error(&e.to_string()) {
                    Error::KeyNotFound => continue,
                    other => return Err(other),
                },
            };
        for credential in credentials {
            let algorithm = match credential.public_key.key_type {
                PublicKeyType::Ed25519 => SkAlgorithm::Ed25519,
                PublicKeyType::Ecdsa256 => SkAlgorithm::EcdsaP256,
                PublicKeyType::Unknown => continue,
            };
            let cred_protect = match credential.cred_protect {
                CredentialProtectionPolicy::UserVerificationOptional => 1,
                CredentialProtectionPolicy::UserVerificationOptionalWithCredentialIdList => 2,
                CredentialProtectionPolicy::UserVerificationRequired => {
                    resident::CRED_PROTECT_UV_REQUIRED
                }
                CredentialProtectionPolicy::Unknown => 0,
            };
            let user = &credential.public_key_credential_user_entity;
            out.push(resident::resident_key(
                &rp_id,
                algorithm,
                &credential.public_key.der,
                credential.public_key_credential_descriptor.id.clone(),
                &user.name,
                &user.id,
                cred_protect,
            )?);
        }
    }
    Ok(out)
}

/// A [`HardwareSigner`] for a FIDO2 security key.
#[derive(Clone)]
pub struct Fido2Signer {
    key: SkKey,
    device: DeviceSelector,
    pin: Arc<dyn PinProvider>,
}

impl std::fmt::Debug for Fido2Signer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Fido2Signer")
            .field("key", &self.key)
            .field("device", &self.device)
            .finish_non_exhaustive()
    }
}

impl Fido2Signer {
    /// Creates a signer for `key` using whichever authenticator holds it.
    pub fn new(key: SkKey, pin: Arc<dyn PinProvider>) -> Self {
        Self {
            key,
            device: DeviceSelector::Auto,
            pin,
        }
    }

    /// Restricts signing to one device.
    #[must_use]
    pub fn with_device(mut self, device: DeviceSelector) -> Self {
        self.device = device;
        self
    }

    /// The security key.
    pub const fn key(&self) -> &SkKey {
        &self.key
    }
}

#[async_trait::async_trait]
impl HardwareSigner for Fido2Signer {
    fn public_key(&self) -> ssh_key::PublicKey {
        self.key.public_key()
    }

    fn signature_algorithm(&self) -> &'static str {
        if self.key.algorithm() == SkAlgorithm::EcdsaP256 && webauthn_json_mode() {
            crate::sk::WEBAUTHN_SK_ECDSA_P256_SIGNATURE
        } else {
            self.key.algorithm().ssh_name()
        }
    }

    async fn sign(&self, data: &[u8]) -> Result<Vec<u8>> {
        sign(&self.key, &self.device, self.pin.as_ref(), data).await
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn maps_ctap_status_messages() {
        let cases = [
            (
                "response_status err = 0x31 CTAP2_ERR_PIN_INVALID   PIN Invalid.",
                "PinInvalid",
            ),
            ("0x32 CTAP2_ERR_PIN_BLOCKED PIN Blocked.", "PinBlocked"),
            (
                "0x36 CTAP2_ERR_PIN_REQUIRED  PIN is required",
                "PinRequired",
            ),
            ("0x2E CTAP2_ERR_NO_CREDENTIALS    No valid", "KeyNotFound"),
            (
                "0x27 CTAP2_ERR_OPERATION_DENIED  Not authorized",
                "Cancelled",
            ),
            ("0x2F CTAP2_ERR_USER_ACTION_TIMEOUT   Timeout", "Cancelled"),
            ("0x19 CTAP2_ERR_CREDENTIAL_EXCLUDED", "AlreadyExists"),
            ("0x26 CTAP2_ERR_UNSUPPORTED_ALGORITHM", "Unsupported"),
            (
                "0x33 CTAP2_ERR_PIN_AUTH_INVALID PIN authentication",
                "Authenticator",
            ),
            ("FIDO device not found.", "Authenticator"),
        ];
        for (message, expected) in cases {
            let got = format!("{:?}", map_ctap_error(message));
            assert!(got.starts_with(expected), "{message} -> {got}");
        }
        let long = "x".repeat(1000);
        assert!(matches!(map_ctap_error(&long), Error::Authenticator(m) if m.len() == 200));
    }

    #[test]
    fn enroll_option_flags() {
        let mut options = EnrollOptions::default();
        assert_eq!(options.key_flags(), key_flags::USER_PRESENCE_REQUIRED);
        options.require_user_presence = false;
        options.require_user_verification = true;
        options.resident = true;
        assert_eq!(
            options.key_flags(),
            key_flags::USER_VERIFICATION_REQUIRED | key_flags::RESIDENT_KEY
        );
    }

    #[tokio::test]
    async fn enroll_rejects_bad_application() {
        let options = EnrollOptions {
            application: "https://example.com".into(),
            ..EnrollOptions::default()
        };
        assert!(matches!(
            enroll(&options, &crate::NoPin).await,
            Err(Error::Malformed { .. })
        ));
    }

    /// A PIN provider for hardware tests reading `HW_KEYS_TEST_PIN`.
    struct EnvPin;

    #[async_trait::async_trait]
    impl PinProvider for EnvPin {
        async fn pin(&self) -> Option<Zeroizing<String>> {
            std::env::var("HW_KEYS_TEST_PIN").ok().map(Zeroizing::new)
        }

        fn touch_prompt(&self) {
            eprintln!("touch the security key");
        }
    }

    /// Needs a FIDO2 key plugged in and touched twice per algorithm.
    /// Run with `cargo test -p hw-keys -- --ignored hardware` (optionally set
    /// `HW_KEYS_TEST_PIN`).
    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a FIDO2 security key"]
    async fn hardware_enroll_and_sign() {
        for algorithm in [SkAlgorithm::EcdsaP256, SkAlgorithm::Ed25519] {
            let options = EnrollOptions {
                algorithm,
                ..EnrollOptions::default()
            };
            let enrollment = enroll(&options, &EnvPin).await.unwrap();
            let key = enrollment.key;
            eprintln!("{}", key.public_key_openssh("hw-keys-test"));
            let signer = Fido2Signer::new(key.clone(), Arc::new(EnvPin));
            let blob = signer.sign(b"hardware test").await.unwrap();
            let sig = key.verify(b"hardware test", &blob).unwrap();
            assert!(sig.satisfies_key_policy(&key));
            // The exported file round-trips.
            let pem = key.to_openssh_private_key("hw-keys-test").unwrap();
            assert_eq!(SkKey::from_openssh_private_key(&pem).unwrap().0, key);
        }
    }

    #[tokio::test(flavor = "multi_thread")]
    #[ignore = "requires a FIDO2 security key"]
    async fn hardware_list_devices() {
        let devices = list_devices().await.unwrap();
        assert!(!devices.is_empty());
    }
}
