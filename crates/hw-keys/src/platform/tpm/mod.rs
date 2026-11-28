// SPDX-License-Identifier: GPL-3.0-or-later
//! TPM 2.0 keys on Linux, talking to the kernel's TPM device directly (no `libtss2`).
//!
//! # How keys are made and used
//!
//! Every operation opens `/dev/tpmrm0` (the kernel resource manager), or `/dev/tpm0` when
//! the resource manager is missing, and writes raw TPM 2.0 command buffers to it
//! ([`marshal`]):
//!
//! 1. `TPM2_CreatePrimary` under the owner hierarchy with the TCG ECC P-256 **SRK
//!    template** (`fixedTPM | fixedParent | sensitiveDataOrigin | userWithAuth | noDA |
//!    restricted | decrypt`, AES-128-CFB, zero `unique`). Primary keys are derived from
//!    the hierarchy seed, so this re-creates the same storage key every time and nothing
//!    has to be persisted in the TPM.
//! 2. **Create:** `TPM2_Create` under the SRK with an unrestricted ECC P-256 signing key
//!    (`fixedTPM | fixedParent | sensitiveDataOrigin | userWithAuth | noDA | sign`,
//!    scheme ECDSA/SHA-256, empty auth value). The TPM returns the public area and the
//!    private area wrapped (encrypted and integrity-protected) by the SRK.
//! 3. **Sign:** `TPM2_Load` of both blobs under the SRK, `TPM2_Sign` over
//!    `SHA-256(data)` with a null hash-check ticket, then `TPM2_FlushContext` for the key
//!    and the SRK.
//!
//! All authorizations are password sessions (`TPM_RS_PW`) with an empty password, so the
//! owner hierarchy must not have an owner password (the default on Linux).
//!
//! # Persistence
//!
//! The `platform_ref` is `tpm2:v1:<public>:<private>`, where both parts are the
//! unpadded base64url encodings of the `TPM2B_PUBLIC` and `TPM2B_PRIVATE` returned by
//! `TPM2_Create`. The private blob can only be loaded by the TPM that created it (and
//! only until that TPM is cleared, which changes the owner seed); any other TPM rejects
//! it with `TPM_RC_INTEGRITY`, reported as [`Error::KeyNotFound`]. Nothing is stored in
//! the TPM, so [`delete`](PlatformKeyBackend::delete) only validates the reference:
//! forgetting the reference destroys the key.
//!
//! # User presence
//!
//! A TPM has no biometric sensor or confirmation prompt, so unlike the Secure Enclave,
//! Windows Hello and Android backends, signatures are **not** gated by a per-use user
//! check and [`AccessPolicy`] is ignored. What the TPM guarantees is that the private key
//! cannot be extracted or used on another machine. Any process that can open the TPM
//! device and read the reference (which lives in the vault, so it needs the unlocked
//! vault) can sign with the key on this machine.
//!
//! # Device access
//!
//! `/dev/tpmrm0` is usually `root:tss`, mode `0660`.
//! [`check_available`](PlatformKeyBackend::check_available)
//! tells "no TPM" (firmware TPM disabled, no device node) apart from "permission denied"
//! (the user is not in the `tss` group and no udev rule grants access).

pub(crate) mod marshal;

#[cfg(target_os = "linux")]
mod device;
#[cfg(feature = "fuzzing")]
pub(crate) mod fuzzing;

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests;

use std::fmt;
use std::sync::{Arc, Mutex, PoisonError};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use sha2::{Digest as _, Sha256};
use ssh_key::PublicKey;

use self::marshal::{
    DECRYPT, EccPublic, MAX_RESPONSE, P256_LEN, RESTRICTED, Reader, ResponseCode,
    SIGNING_KEY_ATTRIBUTES, TPM_ALG_ECDSA, TPM_ALG_NULL, TPM_ALG_SHA256, TPM_CAP_ECC_CURVES,
    TPM_CAP_TPM_PROPERTIES, TPM_CC_CREATE, TPM_CC_CREATE_PRIMARY, TPM_CC_LOAD, TPM_CC_SIGN,
    TPM_ECC_NIST_P256, TPM_FAMILY_2_0, TPM_PT_FAMILY_INDICATOR,
};
use super::{AccessPolicy, PlatformKeyBackend, PlatformKeyInfo, PlatformSignature};
use crate::error::{Error, Result};
use crate::pubkey::ecdsa_p256_public_key;

/// Prefix of the `platform_ref` of TPM keys (format version 1).
const REF_PREFIX: &str = "tpm2:v1:";
/// Upper bound for the stored blobs (a P-256 public area is about 90 bytes, the wrapped
/// private area about 130).
const MAX_BLOB: usize = 1024;
/// How often a command is re-sent after `TPM_RC_RETRY`, `TPM_RC_YIELDED` or
/// `TPM_RC_TESTING`.
const RETRIES: u32 = 5;

/// One connection to a TPM: sends a complete command buffer and returns the complete
/// response buffer.
pub(crate) trait Transport {
    fn transact(&mut self, command: &[u8]) -> Result<Vec<u8>>;
}

type OpenFn = dyn Fn() -> Result<Box<dyn Transport>> + Send + Sync;

/// Serializes TPM sessions within the process: `/dev/tpm0` (without resource manager)
/// accepts only one open file, and sharing `/dev/tpmrm0` buys nothing.
static TPM_LOCK: Mutex<()> = Mutex::new(());

/// TPM 2.0 backend (Linux).
#[derive(Clone)]
pub struct TpmBackend {
    open: Arc<OpenFn>,
}

impl fmt::Debug for TpmBackend {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("TpmBackend").finish_non_exhaustive()
    }
}

#[cfg(target_os = "linux")]
impl Default for TpmBackend {
    fn default() -> Self {
        Self::new()
    }
}

impl TpmBackend {
    /// The backend for the system TPM: `/dev/tpmrm0`, falling back to `/dev/tpm0`.
    #[cfg(target_os = "linux")]
    pub fn new() -> Self {
        Self::with_transport(device::open_default)
    }

    /// A backend for one specific TPM character device (e.g. a `swtpm` vTPM proxy).
    #[cfg(target_os = "linux")]
    pub fn with_device(path: impl Into<std::path::PathBuf>) -> Self {
        let path = path.into();
        Self::with_transport(move || device::open(std::slice::from_ref(&path)))
    }

    /// A backend that opens connections with `open` (tests feed canned responses).
    pub(crate) fn with_transport<F, T>(open: F) -> Self
    where
        F: Fn() -> Result<T> + Send + Sync + 'static,
        T: Transport + 'static,
    {
        Self {
            open: Arc::new(move || open().map(|t| Box::new(t) as Box<dyn Transport>)),
        }
    }

    /// Runs `f` with exclusive access to a fresh TPM connection.
    fn session<T>(&self, f: impl FnOnce(&mut Tpm) -> Result<T>) -> Result<T> {
        let _guard = TPM_LOCK.lock().unwrap_or_else(PoisonError::into_inner);
        let mut tpm = Tpm {
            transport: (self.open)()?,
        };
        f(&mut tpm)
    }

    /// Runs `f` in a TPM session on the blocking thread pool.
    async fn run<T, F>(&self, f: F) -> Result<T>
    where
        T: Send + 'static,
        F: FnOnce(&mut Tpm) -> Result<T> + Send + 'static,
    {
        // Not `crate::task::blocking`, which is not compiled on every OS this module is
        // tested on.
        let this = self.clone();
        tokio::task::spawn_blocking(move || this.session(f))
            .await
            .map_err(|_| Error::Task)?
    }
}

/// A TPM connection with typed commands.
pub(crate) struct Tpm {
    transport: Box<dyn Transport>,
}

impl Tpm {
    /// Sends `command` (retrying transient warnings) and parses the response.
    fn execute(
        &mut self,
        code: u32,
        command: &[u8],
        with_sessions: bool,
        handle_count: usize,
    ) -> Result<(Vec<u32>, Vec<u8>)> {
        let mut attempt = 0;
        loop {
            let response = self.transport.transact(command)?;
            if response.len() > MAX_RESPONSE {
                return Err(Error::malformed("TPM response", "response too large"));
            }
            match marshal::parse_response(&response, with_sessions, handle_count)? {
                Ok(parsed) => return Ok((parsed.handles, parsed.params.to_vec())),
                Err(rc) if rc.is_retryable() && attempt < RETRIES => {
                    attempt += 1;
                    std::thread::sleep(Duration::from_millis(20 * u64::from(attempt)));
                }
                Err(rc) => return Err(map_response_code(code, rc)),
            }
        }
    }

    /// Checks that this is a TPM 2.0 that supports ECC P-256.
    fn probe(&mut self) -> Result<()> {
        let cmd = marshal::get_capability(TPM_CAP_TPM_PROPERTIES, TPM_PT_FAMILY_INDICATOR);
        let (_, params) = self.execute(marshal::TPM_CC_GET_CAPABILITY, &cmd, false, 0)?;
        if marshal::parse_tpm_property(&params, TPM_PT_FAMILY_INDICATOR)? != Some(TPM_FAMILY_2_0) {
            return Err(Error::Unsupported("the TPM does not speak TPM 2.0"));
        }
        let cmd = marshal::get_capability(TPM_CAP_ECC_CURVES, u32::from(TPM_ECC_NIST_P256));
        let (_, params) = self.execute(marshal::TPM_CC_GET_CAPABILITY, &cmd, false, 0)?;
        if marshal::parse_ecc_curves(&params)?.first() != Some(&TPM_ECC_NIST_P256) {
            return Err(Error::Unsupported(
                "the TPM does not support ECC P-256 keys",
            ));
        }
        Ok(())
    }

    /// Re-derives the storage root key and returns its transient handle.
    fn create_primary(&mut self) -> Result<u32> {
        let cmd = marshal::create_primary(&[])?;
        let (handles, params) = self.execute(TPM_CC_CREATE_PRIMARY, &cmd, true, 1)?;
        parse_create_primary(&handles, &params)
    }

    /// Creates a signing key under `parent`; returns `(TPM2B_PRIVATE, TPM2B_PUBLIC)`.
    fn create(&mut self, parent: u32) -> Result<(Vec<u8>, Vec<u8>)> {
        let cmd = marshal::create(parent, &[])?;
        let (_, params) = self.execute(TPM_CC_CREATE, &cmd, true, 0)?;
        parse_create(&params)
    }

    fn load(&mut self, parent: u32, key: &StoredKey) -> Result<u32> {
        let cmd = marshal::load(parent, &key.private, &key.public)?;
        let (handles, params) = self.execute(TPM_CC_LOAD, &cmd, true, 1)?;
        parse_load(&handles, &params)
    }

    fn sign(&mut self, key: u32, digest: &[u8; 32]) -> Result<[u8; 2 * P256_LEN]> {
        let cmd = marshal::sign(key, &[], digest)?;
        let (_, params) = self.execute(TPM_CC_SIGN, &cmd, true, 0)?;
        marshal::parse_ecdsa_signature(&params)
    }

    /// Best effort: `/dev/tpmrm0` flushes a connection's transient objects when it is
    /// closed anyway; with `/dev/tpm0` this frees the TPM's object slots.
    fn flush(&mut self, handle: u32) {
        let cmd = marshal::flush_context(handle);
        let _ = self.execute(marshal::TPM_CC_FLUSH_CONTEXT, &cmd, false, 0);
    }

    /// Runs `f` with the storage root key loaded and flushes it afterwards.
    fn with_srk<T>(&mut self, f: impl FnOnce(&mut Self, u32) -> Result<T>) -> Result<T> {
        let srk = self.create_primary()?;
        let result = f(self, srk);
        self.flush(srk);
        result
    }
}

/// The storage root key handle from a `TPM2_CreatePrimary` response.
fn parse_create_primary(handles: &[u32], params: &[u8]) -> Result<u32> {
    let mut r = Reader::new(params, "TPM2_CreatePrimary response");
    r.tpm2b()?; // outPublic
    marshal::skip_creation_outputs(&mut r)?;
    r.tpm2b()?; // name
    r.finish()?;
    handles
        .first()
        .copied()
        .ok_or_else(|| Error::malformed("TPM2_CreatePrimary response", "missing handle"))
}

/// `(TPM2B_PRIVATE, TPM2B_PUBLIC)` from a `TPM2_Create` response.
fn parse_create(params: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut r = Reader::new(params, "TPM2_Create response");
    let private = r.tpm2b_with_size()?.to_vec();
    let public = r.tpm2b_with_size()?.to_vec();
    marshal::skip_creation_outputs(&mut r)?;
    r.finish()?;
    Ok((private, public))
}

/// The loaded key's handle from a `TPM2_Load` response.
fn parse_load(handles: &[u32], params: &[u8]) -> Result<u32> {
    let mut r = Reader::new(params, "TPM2_Load response");
    r.tpm2b()?; // name
    r.finish()?;
    handles
        .first()
        .copied()
        .ok_or_else(|| Error::malformed("TPM2_Load response", "missing handle"))
}

/// Maps a TPM error to an actionable [`Error`].
fn map_response_code(code: u32, rc: ResponseCode) -> Error {
    match (code, rc.base()) {
        (TPM_CC_LOAD, marshal::TPM_RC_INTEGRITY | marshal::TPM_RC_SIZE) => Error::KeyNotFound,
        (TPM_CC_CREATE_PRIMARY, marshal::TPM_RC_BAD_AUTH | marshal::TPM_RC_AUTH_FAIL) => {
            Error::Platform(
                "the TPM owner hierarchy has a password; Vaultport needs an empty owner \
                 password to derive its storage key"
                    .to_owned(),
            )
        }
        (TPM_CC_CREATE_PRIMARY, marshal::TPM_RC_HIERARCHY) => {
            Error::Platform("the TPM owner hierarchy is disabled".to_owned())
        }
        (_, marshal::TPM_RC_LOCKOUT) => Error::Platform(
            "the TPM is in dictionary-attack lockout; wait for it to recover or clear the \
             lockout (tpm2_dictionarylockout --clear-lockout)"
                .to_owned(),
        ),
        (_, marshal::TPM_RC_DISABLED) => Error::Platform("the TPM is disabled".to_owned()),
        (_, marshal::TPM_RC_FAILURE) => {
            Error::Platform("the TPM is in failure mode; reboot the machine".to_owned())
        }
        (_, marshal::TPM_RC_INITIALIZE) => {
            Error::Platform("the TPM has not been started by the firmware or kernel".to_owned())
        }
        (_, marshal::TPM_RC_OBJECT_MEMORY) => Error::Platform(
            "the TPM has no free object slots; close other programs using the TPM and retry"
                .to_owned(),
        ),
        (_, marshal::TPM_RC_CANCELED) => Error::Cancelled,
        (
            TPM_CC_CREATE | TPM_CC_CREATE_PRIMARY,
            marshal::TPM_RC_CURVE
            | marshal::TPM_RC_ASYMMETRIC
            | marshal::TPM_RC_SCHEME
            | marshal::TPM_RC_KEY_SIZE,
        ) => Error::Unsupported("the TPM does not support ECC P-256 keys"),
        _ => Error::Platform(format!(
            "{} failed with TPM error {:#05x} ({}{})",
            marshal::command_name(code),
            rc.0,
            rc.name(),
            match rc.location() {
                marshal::RcLocation::None => String::new(),
                marshal::RcLocation::Handle(n) => format!(", handle {n}"),
                marshal::RcLocation::Session(n) => format!(", session {n}"),
                marshal::RcLocation::Parameter(n) => format!(", parameter {n}"),
            }
        )),
    }
}

/// A key as stored in its `platform_ref`.
#[derive(Clone, PartialEq, Eq)]
struct StoredKey {
    /// `TPM2B_PUBLIC`, size prefix included.
    public: Vec<u8>,
    /// `TPM2B_PRIVATE`, size prefix included.
    private: Vec<u8>,
    public_key: PublicKey,
}

impl fmt::Debug for StoredKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("StoredKey")
            .field("public", &self.public.len())
            .field("private", &self.private.len())
            .finish_non_exhaustive()
    }
}

impl StoredKey {
    /// Validates the blobs returned by `TPM2_Create` (or read back from a reference).
    fn new(public: Vec<u8>, private: Vec<u8>) -> Result<Self> {
        let what = "TPM key reference";
        if public.len() > MAX_BLOB || private.len() > MAX_BLOB {
            return Err(Error::malformed(what, "blob too large"));
        }
        let mut r = Reader::new(&private, "TPM private area");
        if r.tpm2b()?.is_empty() {
            return Err(Error::malformed("TPM private area", "empty"));
        }
        r.finish()?;
        let public_key = signing_public_key(&marshal::parse_ecc_public(&public)?)?;
        Ok(Self {
            public,
            private,
            public_key,
        })
    }

    fn to_platform_ref(&self) -> String {
        format!(
            "{REF_PREFIX}{}:{}",
            URL_SAFE_NO_PAD.encode(&self.public),
            URL_SAFE_NO_PAD.encode(&self.private)
        )
    }

    fn from_platform_ref(platform_ref: &str) -> Result<Self> {
        let what = "TPM key reference";
        let rest = platform_ref
            .strip_prefix(REF_PREFIX)
            .ok_or(Error::malformed(what, "not a TPM 2.0 key reference"))?;
        let (public, private) = rest
            .split_once(':')
            .ok_or(Error::malformed(what, "missing private part"))?;
        if public.len() > 2 * MAX_BLOB || private.len() > 2 * MAX_BLOB {
            return Err(Error::malformed(what, "blob too large"));
        }
        let decode = |s: &str| {
            URL_SAFE_NO_PAD
                .decode(s)
                .map_err(|_| Error::malformed(what, "invalid base64url"))
        };
        Self::new(decode(public)?, decode(private)?)
    }
}

/// Checks that a public area is the kind of key we create and returns its SSH key.
fn signing_public_key(public: &EccPublic) -> Result<PublicKey> {
    let what = "TPM public area";
    if public.curve != TPM_ECC_NIST_P256 {
        return Err(Error::malformed(what, "not a P-256 key"));
    }
    if public.scheme != TPM_ALG_ECDSA || public.scheme_hash != TPM_ALG_SHA256 {
        return Err(Error::malformed(what, "not an ECDSA/SHA-256 key"));
    }
    if public.name_alg != TPM_ALG_SHA256
        || public.symmetric != TPM_ALG_NULL
        || public.kdf != TPM_ALG_NULL
        || public.auth_policy_len != 0
    {
        return Err(Error::malformed(what, "unexpected key parameters"));
    }
    // The key must at least be a non-duplicable, TPM-generated, unrestricted signing key.
    let required = SIGNING_KEY_ATTRIBUTES & !marshal::NO_DA;
    if public.attributes & required != required || public.attributes & (RESTRICTED | DECRYPT) != 0 {
        return Err(Error::malformed(what, "unexpected key attributes"));
    }
    let x = marshal::p256_field(&public.x, what)?;
    let y = marshal::p256_field(&public.y, what)?;
    let mut point = [0u8; 1 + 2 * P256_LEN];
    point[0] = 0x04;
    point[1..=P256_LEN].copy_from_slice(&x);
    point[1 + P256_LEN..].copy_from_slice(&y);
    ecdsa_p256_public_key(&point)
}

fn create_key(tpm: &mut Tpm) -> Result<PlatformKeyInfo> {
    let (private, public) = tpm.with_srk(Tpm::create)?;
    let key = StoredKey::new(public, private)?;
    Ok(PlatformKeyInfo {
        platform_ref: key.to_platform_ref(),
        public_key: key.public_key,
    })
}

fn sign_digest(tpm: &mut Tpm, key: &StoredKey, digest: &[u8; 32]) -> Result<[u8; 64]> {
    tpm.with_srk(|tpm, srk| {
        let handle = tpm.load(srk, key)?;
        let result = tpm.sign(handle, digest);
        tpm.flush(handle);
        result
    })
}

#[async_trait::async_trait]
impl PlatformKeyBackend for TpmBackend {
    fn name(&self) -> &'static str {
        "TPM 2.0"
    }

    async fn is_available(&self) -> bool {
        self.check_available().await.is_ok()
    }

    /// Opens the device and asks the TPM for its family and ECC curves.
    async fn check_available(&self) -> Result<()> {
        self.run(Tpm::probe).await
    }

    /// Creates the key. `label` is not stored in the TPM and `policy` cannot be enforced
    /// (see the module docs on user presence).
    async fn create(&self, _label: &str, _policy: AccessPolicy) -> Result<PlatformKeyInfo> {
        self.run(create_key).await
    }

    async fn sign(&self, platform_ref: &str, data: &[u8]) -> Result<PlatformSignature> {
        let key = StoredKey::from_platform_ref(platform_ref)?;
        let digest: [u8; 32] = Sha256::digest(data).into();
        let raw = self.run(move |tpm| sign_digest(tpm, &key, &digest)).await?;
        Ok(PlatformSignature::EcdsaP1363(raw.to_vec()))
    }

    /// Nothing is stored in the TPM: validates the reference and succeeds. The key is gone
    /// once the caller forgets the reference.
    async fn delete(&self, platform_ref: &str) -> Result<()> {
        StoredKey::from_platform_ref(platform_ref).map(|_| ())
    }

    async fn public_key(&self, platform_ref: &str) -> Result<PublicKey> {
        Ok(StoredKey::from_platform_ref(platform_ref)?.public_key)
    }
}
