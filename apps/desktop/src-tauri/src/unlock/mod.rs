// SPDX-License-Identifier: GPL-3.0-or-later
//! Unlock methods: turns user gestures (Windows Hello, Touch ID, a PIN, a passkey, the OS key
//! store) into the inputs of the vault's key slots (`vault::slots`).
//!
//! Every platform service sits behind a small trait ([`KeyStore`], [`DeviceUnlock`],
//! [`PasskeyAuth`]) so the logic here is unit-tested with fakes; the real implementations
//! are in [`platform`].
//!
//! The work is split in two phases because the vault lives behind a mutex that must not be
//! held across a biometric or security-key prompt: first a slot's inputs are gathered from
//! a snapshot of the slots (`*_input`, async), then they are applied to the vault (`apply_*`,
//! synchronous, under the lock).
//!
//! | Slot          | Factor                                   | Public metadata (`meta`)            |
//! | ------------- | ---------------------------------------- | ----------------------------------- |
//! | device        | Hello signature / SE-unwrapped secret / key-store key | see [`platform`]       |
//! | pin           | 32 random bytes in the key store, or sealed by the TPM (Windows) | `account`, or `type: tpm`, `key`, `wrapped` |
//! | passkey       | `hmac-secret` output                     | `rpId`, `credentialId`, `prfInput`  |
//! | passwordPasskey | `hmac-secret` output (+ password)      | as passkey                          |
//! | autoUnlock    | 32 random bytes in the key store         | `account`                           |

pub mod platform;
pub mod registry;

use crate::error::{CmdError, CmdResult, ErrorCode};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::Serialize;
use serde_json::{Value, json};
use specta::Type;
use uuid::Uuid;
use vault::{KdfParams, NewSlot, Slot, SlotKind, SlotSecret, UnlockOutcome, Vault, VaultError};
use zeroize::Zeroizing;

/// Minimum PIN length (characters). Digits only are fine; letters are allowed too.
pub const MIN_PIN_LEN: usize = 4;
/// Maximum PIN length (characters).
pub const MAX_PIN_LEN: usize = 64;

/// A small secret store (the OS key store in the app, a map in tests).
pub trait KeyStore: Send + Sync {
    fn get(&self, account: &str) -> CmdResult<Option<Zeroizing<Vec<u8>>>>;
    fn set(&self, account: &str, secret: &[u8]) -> CmdResult<()>;
    fn delete(&self, account: &str) -> CmdResult<()>;
    /// The TPM that guards stored PINs on this device instead of the key store, if any
    /// (Windows, see [`PinTpm`]).
    fn pin_tpm(&self) -> Option<&dyn PinTpm> {
        None
    }
}

/// A TPM that holds a stored PIN's device secret: the secret is encrypted to a TPM key whose
/// authorization value is the PIN, so the TPM checks every PIN itself and locks itself after
/// too many wrong ones (its dictionary-attack protection). Nothing on disk then allows
/// guessing the PIN offline.
pub trait PinTpm: Send + Sync {
    /// Whether a TPM can be used now.
    fn available(&self) -> bool;
    /// Creates TPM key `name` authorized by `pin` and encrypts `secret` to it.
    fn seal(&self, name: &str, pin: &str, secret: &[u8]) -> CmdResult<Vec<u8>>;
    /// Decrypts `wrapped` with key `name` if `pin` is right; `Ok(None)` for a wrong PIN.
    fn unseal(
        &self,
        name: &str,
        pin: &str,
        wrapped: &[u8],
    ) -> CmdResult<Option<Zeroizing<Vec<u8>>>>;
    /// Deletes key `name` (missing is fine).
    fn delete(&self, name: &str) -> CmdResult<()>;
}

/// `meta.type` of a PIN slot whose device secret a TPM holds ([`PinTpm`]).
pub const PIN_TPM: &str = "tpm";

fn pin_in_tpm(slot: &Slot) -> bool {
    slot.kind == SlotKind::Pin && meta_str(&slot.meta, "type").ok() == Some(PIN_TPM)
}

/// What "unlock with this device" means on this platform.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code, reason = "each platform constructs its own variant")]
pub enum DeviceKind {
    /// Windows Hello (face, fingerprint or Hello PIN), bound to a TPM-backed key.
    WindowsHello,
    /// Touch ID or the Mac password, bound to a Secure Enclave key.
    TouchId,
    /// A key in the OS key store (Linux Secret Service, iOS Keychain, Android Keystore).
    KeyStore,
}

/// Why "unlock with this device" cannot be set up here.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
#[allow(dead_code, reason = "each platform constructs its own variant")]
pub enum DeviceUnavailable {
    /// The platform feature is not configured (e.g. Windows Hello has no PIN yet).
    NotSetUp,
    /// This build of the app is not signed for it (macOS: no provisioning profile that grants
    /// the keychain entitlement the Secure Enclave needs).
    UnsignedBuild,
}

/// A device slot's factor right after enrollment.
#[derive(Debug)]
pub struct Enrolled {
    pub meta: Value,
    pub factor: Zeroizing<Vec<u8>>,
}

/// Device-bound unlock (Windows Hello, Touch ID, or the key store).
#[async_trait::async_trait]
pub trait DeviceUnlock: Send + Sync {
    fn kind(&self) -> DeviceKind;
    /// `None` when it can be set up now, otherwise why not.
    async fn unavailable(&self) -> Option<DeviceUnavailable>;
    /// Creates the device credential (may prompt) and returns the slot's metadata and factor.
    async fn enroll(&self, label: &str) -> CmdResult<Enrolled>;
    /// Recomputes the factor from the metadata (prompts for Hello / Touch ID).
    async fn factor(&self, meta: &Value) -> CmdResult<Zeroizing<Vec<u8>>>;
    /// Deletes the device credential (best effort; missing is fine).
    async fn remove(&self, meta: &Value) -> CmdResult<()>;
}

/// Passkeys / security keys with `hmac-secret` (WebAuthn PRF).
#[async_trait::async_trait]
pub trait PasskeyAuth: Send + Sync {
    /// `None` when passkeys can be used here, otherwise why not.
    fn unavailable(&self) -> Option<String>;
    /// Whether the app must ask for the security key's PIN (raw HID path); on Windows the
    /// system asks itself.
    fn needs_pin(&self) -> bool;
    /// Registers a credential and returns its id.
    async fn register(&self, label: &str, pin: Option<&str>) -> CmdResult<Vec<u8>>;
    /// Evaluates the PRF of whichever credential the user presents.
    async fn evaluate(
        &self,
        credentials: &[(Vec<u8>, [u8; 32])],
        pin: Option<&str>,
    ) -> CmdResult<(Vec<u8>, Zeroizing<[u8; 32]>)>;
}

// ----- helpers -------------------------------------------------------------------------------

fn random<const N: usize>() -> CmdResult<[u8; N]> {
    let mut b = [0u8; N];
    getrandom::fill(&mut b).map_err(|e| CmdError::internal(format!("os rng failure: {e}")))?;
    Ok(b)
}

pub(crate) fn meta_str<'a>(meta: &'a Value, key: &str) -> CmdResult<&'a str> {
    meta.get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| CmdError::internal(format!("unlock method data lacks `{key}`")))
}

pub(crate) fn meta_bytes(meta: &Value, key: &str) -> CmdResult<Vec<u8>> {
    B64.decode(meta_str(meta, key)?)
        .map_err(|_| CmdError::internal(format!("unlock method data has a bad `{key}`")))
}

pub(crate) fn random_hex<const N: usize>() -> CmdResult<String> {
    use std::fmt::Write as _;
    Ok(random::<N>()?
        .iter()
        .fold(String::with_capacity(N * 2), |mut s, b| {
            let _ = write!(s, "{b:02x}");
            s
        }))
}

fn account(purpose: &str, vault_id: Uuid) -> CmdResult<String> {
    Ok(format!("vault-{purpose}:{vault_id}:{}", random_hex::<8>()?))
}

/// The key-store account of a format version 1 device wrap.
fn legacy_account(vault_id: Uuid) -> String {
    format!("vault-device-key:{vault_id}")
}

fn slot_account(slot: &Slot, vault_id: Uuid) -> CmdResult<String> {
    if slot.legacy && slot.kind == SlotKind::AutoUnlock {
        Ok(legacy_account(vault_id))
    } else {
        meta_str(&slot.meta, "account").map(str::to_owned)
    }
}

fn find(slots: &[Slot], kind: SlotKind) -> CmdResult<&Slot> {
    slots.iter().find(|s| s.kind == kind).ok_or_else(|| {
        CmdError::new(
            ErrorCode::Invalid,
            "this unlock method is not set up for this vault",
        )
    })
}

/// Checks a PIN's format.
pub fn check_pin(pin: &str) -> CmdResult<()> {
    let n = pin.chars().count();
    if !(MIN_PIN_LEN..=MAX_PIN_LEN).contains(&n) || pin.chars().any(char::is_control) {
        return Err(CmdError::invalid(format!(
            "the PIN must have {MIN_PIN_LEN} to {MAX_PIN_LEN} characters"
        )));
    }
    Ok(())
}

/// Argon2id parameters for PINs: deliberately heavier than for the master password, since a
/// PIN has little entropy and only the app enforces the attempt limit (see the docs).
pub fn pin_kdf() -> CmdResult<KdfParams> {
    if cfg!(test) {
        return Ok(KdfParams::insecure_for_tests());
    }
    let p = if cfg!(any(target_os = "android", target_os = "ios")) {
        KdfParams::with_cost(128 * 1024, 4, 1)
    } else {
        KdfParams::with_cost(512 * 1024, 4, 1)
    };
    Ok(p?)
}

// ----- slots to add --------------------------------------------------------------------------

/// A slot ready to be added, owning its secrets, plus what to undo if adding fails.
pub struct Prepared {
    pub kind: SlotKind,
    pub label: String,
    pub meta: Value,
    pub kdf: Option<KdfParams>,
    pub password: Option<Zeroizing<Vec<u8>>>,
    pub factor: Option<Zeroizing<Vec<u8>>>,
    /// Key-store account written while preparing.
    pub account: Option<String>,
    /// TPM key created while preparing (a stored PIN on Windows).
    pub tpm_key: Option<String>,
}

impl std::fmt::Debug for Prepared {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Prepared")
            .field("kind", &self.kind)
            .finish_non_exhaustive()
    }
}

impl Prepared {
    pub fn as_new(&self) -> NewSlot<'_> {
        NewSlot {
            kind: self.kind,
            label: self.label.clone(),
            meta: self.meta.clone(),
            kdf: self.kdf.clone(),
            secret: SlotSecret {
                password: self.password.as_deref().map(Vec::as_slice),
                factor: self.factor.as_deref().map(Vec::as_slice),
            },
        }
    }

    /// Undoes the key-store write (or TPM key) after a failed add.
    pub fn discard(&self, ks: &dyn KeyStore) {
        if let Some(a) = &self.account {
            let _ = ks.delete(a);
        }
        if let (Some(k), Some(tpm)) = (&self.tpm_key, ks.pin_tpm()) {
            let _ = tpm.delete(k);
        }
    }
}

/// A device slot (Windows Hello / Touch ID / key store). Prompts.
pub async fn prepare_device(dev: &dyn DeviceUnlock, label: &str) -> CmdResult<Prepared> {
    let enrolled = dev.enroll(label).await?;
    Ok(Prepared {
        kind: SlotKind::Device,
        label: String::new(),
        meta: enrolled.meta,
        kdf: None,
        password: None,
        factor: Some(enrolled.factor),
        account: None,
        tpm_key: None,
    })
}

/// A stored PIN slot: keeps a fresh device secret in the TPM where one guards PINs
/// ([`KeyStore::pin_tpm`]), otherwise in the key store.
pub fn prepare_pin(ks: &dyn KeyStore, vault_id: Uuid, pin: &str) -> CmdResult<Prepared> {
    check_pin(pin)?;
    let kdf = pin_kdf()?;
    let secret = Zeroizing::new(random::<32>()?.to_vec());
    if let Some(tpm) = ks.pin_tpm().filter(|t| t.available()) {
        let name = format!("Termwire vault PIN {vault_id} {}", random_hex::<8>()?);
        match tpm.seal(&name, pin, &secret) {
            Ok(wrapped) => {
                return Ok(Prepared {
                    kind: SlotKind::Pin,
                    label: String::new(),
                    meta: json!({ "type": PIN_TPM, "key": name, "wrapped": B64.encode(wrapped) }),
                    kdf: Some(kdf),
                    password: Some(Zeroizing::new(pin.as_bytes().to_vec())),
                    factor: Some(secret),
                    account: None,
                    tpm_key: Some(name),
                });
            }
            Err(e) => tracing::warn!(
                error = %e,
                "could not create a TPM key for the PIN; keeping its secret in the key store"
            ),
        }
    }
    let account = account("pin", vault_id)?;
    ks.set(&account, &secret)?;
    Ok(Prepared {
        kind: SlotKind::Pin,
        label: String::new(),
        meta: json!({ "account": account }),
        kdf: Some(kdf),
        password: Some(Zeroizing::new(pin.as_bytes().to_vec())),
        factor: Some(secret),
        account: Some(account),
        tpm_key: None,
    })
}

/// An auto-unlock slot: stores a fresh key in the key store.
pub fn prepare_auto_unlock(ks: &dyn KeyStore, vault_id: Uuid) -> CmdResult<Prepared> {
    let key = Zeroizing::new(random::<32>()?.to_vec());
    let account = account("auto-unlock", vault_id)?;
    ks.set(&account, &key)?;
    Ok(Prepared {
        kind: SlotKind::AutoUnlock,
        label: String::new(),
        meta: json!({ "account": account }),
        kdf: None,
        password: None,
        factor: Some(key),
        account: Some(account),
        tpm_key: None,
    })
}

/// A passkey slot, or with `password` a two-factor (password + passkey) slot. Registers a
/// credential and evaluates its PRF once (two touches).
pub async fn prepare_passkey(
    pk: &dyn PasskeyAuth,
    label: &str,
    pin: Option<&str>,
    password: Option<(&str, KdfParams)>,
) -> CmdResult<Prepared> {
    if let Some(reason) = pk.unavailable() {
        return Err(CmdError::new(ErrorCode::Unsupported, reason));
    }
    let credential_id = pk.register(label, pin).await?;
    let input = random::<32>()?;
    let (answered, output) = pk.evaluate(&[(credential_id.clone(), input)], pin).await?;
    if answered != credential_id {
        return Err(CmdError::new(
            ErrorCode::Authentication,
            "a different security key answered; use the key you just registered",
        ));
    }
    let meta = json!({
        "rpId": PASSKEY_RP_ID,
        "credentialId": B64.encode(&credential_id),
        "prfInput": B64.encode(input),
    });
    let (kind, kdf, password) = match password {
        Some((pw, kdf)) => (
            SlotKind::PasswordPasskey,
            Some(kdf),
            Some(Zeroizing::new(pw.as_bytes().to_vec())),
        ),
        None => (SlotKind::Passkey, None, None),
    };
    Ok(Prepared {
        kind,
        label: label.chars().take(64).collect(),
        meta,
        kdf,
        password,
        factor: Some(Zeroizing::new(output.to_vec())),
        account: None,
        tpm_key: None,
    })
}

/// Relying party id of vault passkeys (`hw_keys::fido2::prf::VAULT_RP_ID`, which is only
/// compiled on desktop).
pub const PASSKEY_RP_ID: &str = "termwire-vault";

// ----- unlocking -----------------------------------------------------------------------------

/// Inputs for one slot, gathered without holding the vault lock.
pub struct Inputs {
    pub slot_id: Uuid,
    pub password: Option<Zeroizing<Vec<u8>>>,
    pub factor: Option<Zeroizing<Vec<u8>>>,
}

impl std::fmt::Debug for Inputs {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Inputs")
            .field("slot_id", &self.slot_id)
            .finish_non_exhaustive()
    }
}

impl Inputs {
    fn secret(&self) -> SlotSecret<'_> {
        SlotSecret {
            password: self.password.as_deref().map(Vec::as_slice),
            factor: self.factor.as_deref().map(Vec::as_slice),
        }
    }
}

/// The master password (password-only slot).
pub fn password_input(slots: &[Slot], password: &str) -> CmdResult<Inputs> {
    Ok(Inputs {
        slot_id: find(slots, SlotKind::Password)?.id,
        password: Some(Zeroizing::new(password.as_bytes().to_vec())),
        factor: None,
    })
}

/// The device factor (prompts for Hello / Touch ID).
pub async fn device_input(slots: &[Slot], dev: &dyn DeviceUnlock) -> CmdResult<Inputs> {
    let slot = find(slots, SlotKind::Device)?;
    Ok(Inputs {
        slot_id: slot.id,
        password: None,
        factor: Some(dev.factor(&slot.meta).await?),
    })
}

/// PIN + the device secret from the key store.
pub fn pin_input(
    slots: &[Slot],
    ks: &dyn KeyStore,
    vault_id: Uuid,
    pin: &str,
) -> CmdResult<Inputs> {
    let slot = find(slots, SlotKind::Pin)?;
    let secret = if pin_in_tpm(slot) {
        let tpm = ks.pin_tpm().ok_or_else(|| {
            CmdError::new(
                ErrorCode::Unsupported,
                "this PIN is held by the TPM, which is not available; use another unlock method",
            )
        })?;
        let wrapped = meta_bytes(&slot.meta, "wrapped")?;
        match tpm.unseal(meta_str(&slot.meta, "key")?, pin, &wrapped)? {
            Some(secret) => secret,
            // A wrong PIN: the vault counts the attempt like any other wrong PIN (and removes
            // the slot at the limit), so it gets a factor that cannot open the slot.
            None => Zeroizing::new(random::<32>()?.to_vec()),
        }
    } else {
        ks.get(&slot_account(slot, vault_id)?)?.ok_or_else(|| {
            CmdError::new(
                ErrorCode::Authentication,
                "the PIN's key is missing from the system key store; use another unlock method",
            )
        })?
    };
    Ok(Inputs {
        slot_id: slot.id,
        password: Some(Zeroizing::new(pin.as_bytes().to_vec())),
        factor: Some(secret),
    })
}

/// The auto-unlock key from the key store.
pub fn auto_input(slots: &[Slot], ks: &dyn KeyStore, vault_id: Uuid) -> CmdResult<Inputs> {
    let slot = find(slots, SlotKind::AutoUnlock)?;
    let key = ks.get(&slot_account(slot, vault_id)?)?.ok_or_else(|| {
        CmdError::new(
            ErrorCode::Authentication,
            "the auto-unlock key is missing from the system key store",
        )
    })?;
    Ok(Inputs {
        slot_id: slot.id,
        password: None,
        factor: Some(key),
    })
}

/// A passkey (alone, or with the password for two-factor slots). One touch: the
/// authenticator picks whichever registered credential it holds.
pub async fn passkey_input(
    slots: &[Slot],
    pk: &dyn PasskeyAuth,
    password: Option<&str>,
    pin: Option<&str>,
) -> CmdResult<Inputs> {
    if let Some(reason) = pk.unavailable() {
        return Err(CmdError::new(ErrorCode::Unsupported, reason));
    }
    let kind = if password.is_some() {
        SlotKind::PasswordPasskey
    } else {
        SlotKind::Passkey
    };
    let mut credentials = Vec::new();
    let mut ids = Vec::new();
    for s in slots.iter().filter(|s| s.kind == kind) {
        let input: [u8; 32] = meta_bytes(&s.meta, "prfInput")?
            .try_into()
            .map_err(|_| CmdError::internal("bad PRF input"))?;
        credentials.push((meta_bytes(&s.meta, "credentialId")?, input));
        ids.push(s.id);
    }
    if credentials.is_empty() {
        return Err(CmdError::invalid(
            "no passkey is set up for this vault on this device",
        ));
    }
    let (answered, output) = pk.evaluate(&credentials, pin).await?;
    let index = credentials
        .iter()
        .position(|(id, _)| *id == answered)
        .ok_or_else(|| {
            CmdError::new(
                ErrorCode::Authentication,
                "this security key is not registered for this vault",
            )
        })?;
    Ok(Inputs {
        slot_id: ids[index],
        password: password.map(|p| Zeroizing::new(p.as_bytes().to_vec())),
        factor: Some(Zeroizing::new(output.to_vec())),
    })
}

/// Unlocks the vault with gathered inputs. Cleans up after a wiped PIN slot and re-keys a
/// legacy (format version 1) key-store wrap.
pub fn apply_unlock(vault: &mut Vault, inputs: &Inputs, ks: &dyn KeyStore) -> CmdResult<()> {
    // Looked up first: a PIN slot that is wiped is gone afterwards.
    let slot = slot_of(vault, inputs);
    let result = vault.unlock(inputs.slot_id, &inputs.secret());
    finish_unlock(vault, slot, result, ks)
}

fn slot_of(vault: &Vault, inputs: &Inputs) -> Option<Slot> {
    vault
        .slots()
        .iter()
        .find(|s| s.id == inputs.slot_id)
        .cloned()
}

/// Opens the vault key for `inputs` from a copy of the slots, without the vault handle: the
/// Argon2id of a password takes a while, and nobody else should wait for the vault lock
/// meanwhile. `None` for a PIN slot, whose attempts are counted in the file: it is unlocked
/// with [`apply_unlock`] under the lock.
pub fn open_detached(
    vault_id: Uuid,
    slots: &[Slot],
    inputs: &Inputs,
) -> Option<Result<vault::OpenedKey, VaultError>> {
    let slot = slots.iter().find(|s| s.id == inputs.slot_id)?;
    (slot.kind != SlotKind::Pin)
        .then(|| vault::OpenedKey::from_slot(vault_id, slots, inputs.slot_id, &inputs.secret()))
}

/// [`apply_unlock`] with a key from [`open_detached`].
pub fn apply_opened(
    vault: &mut Vault,
    opened: vault::OpenedKey,
    inputs: &Inputs,
    ks: &dyn KeyStore,
) -> CmdResult<()> {
    let slot = slot_of(vault, inputs);
    let result = vault.unlock_opened(opened, &inputs.secret());
    finish_unlock(vault, slot, result, ks)
}

fn finish_unlock(
    vault: &mut Vault,
    slot: Option<Slot>,
    result: Result<UnlockOutcome, VaultError>,
    ks: &dyn KeyStore,
) -> CmdResult<()> {
    let vault_id = vault.vault_id();
    match result {
        Ok(UnlockOutcome::LegacyAutoUnlock(id)) => {
            // Move the old Credential Manager / Keychain key to a fresh auto-unlock slot.
            let prepared = prepare_auto_unlock(ks, vault_id)?;
            if let Err(e) = vault.replace_slot(id, &prepared.as_new()) {
                prepared.discard(ks);
                return Err(e.into());
            }
            let _ = ks.delete(&legacy_account(vault_id));
            Ok(())
        }
        Ok(_) => Ok(()),
        Err(e) => Err(after_failure(e, slot.as_ref(), vault_id, ks)),
    }
}

/// After an unlock with a stored PIN while PIN unlock is tied to the session: turns it into a
/// session PIN, so that neither the vault file nor the key store keeps anything to guess the
/// PIN against offline any more.
pub fn migrate_pin(vault: &mut Vault, inputs: &Inputs, ks: &dyn KeyStore) -> CmdResult<()> {
    let Some(pin) = inputs.password.as_deref() else {
        return Ok(());
    };
    let is_pin = vault
        .slots()
        .iter()
        .any(|s| s.id == inputs.slot_id && s.kind == SlotKind::Pin);
    if !is_pin || !vault.session_bound() {
        return Ok(());
    }
    vault.set_quick_pin(pin, pin_kdf()?)?;
    apply_remove(vault, inputs.slot_id, ks)?;
    Ok(())
}

/// Deletes a wiped PIN slot's device secret from the key store.
fn after_failure(
    e: VaultError,
    slot: Option<&Slot>,
    vault_id: Uuid,
    ks: &dyn KeyStore,
) -> CmdError {
    if matches!(e, VaultError::SlotWiped)
        && let Some(slot) = slot
    {
        let _ = forget_secret(slot, vault_id, ks);
    }
    e.into()
}

/// Checks gathered inputs against the vault without unlocking it (proof before a sensitive
/// change). Cleans up after a wiped PIN slot like [`apply_unlock`].
pub fn apply_proof(vault: &mut Vault, inputs: &Inputs, ks: &dyn KeyStore) -> CmdResult<()> {
    let vault_id = vault.vault_id();
    let slot = vault
        .slots()
        .iter()
        .find(|s| s.id == inputs.slot_id)
        .cloned();
    vault
        .prove(inputs.slot_id, &inputs.secret())
        .map_err(|e| after_failure(e, slot.as_ref(), vault_id, ks))
}

/// Adds a prepared slot (the vault must be unlocked), undoing key-store writes on failure.
/// `replace`: replace these slots instead (the first is replaced, the rest removed). The app
/// seals outside the vault lock and calls [`apply_add_sealed`]; this is the one-step form.
#[cfg(test)]
pub fn apply_add(
    vault: &mut Vault,
    prepared: &Prepared,
    replace: &[Uuid],
    ks: &dyn KeyStore,
) -> CmdResult<Uuid> {
    match vault.sealer().and_then(|s| s.seal(&prepared.as_new())) {
        Ok(sealed) => apply_add_sealed(vault, sealed, prepared, replace, ks),
        Err(e) => {
            prepared.discard(ks);
            Err(e.into())
        }
    }
}

/// [`apply_add`] with the slot of `prepared` sealed beforehand, without the vault lock (see
/// [`vault::SlotSealer`]).
pub fn apply_add_sealed(
    vault: &mut Vault,
    sealed: vault::SealedSlot,
    prepared: &Prepared,
    replace: &[Uuid],
    ks: &dyn KeyStore,
) -> CmdResult<Uuid> {
    let result = match replace.split_first() {
        None => vault.add_sealed(sealed),
        Some((first, rest)) => vault.replace_sealed(*first, sealed).and_then(|id| {
            for r in rest {
                vault.remove_slot(*r)?;
            }
            Ok(id)
        }),
    };
    result.map_err(|e| {
        prepared.discard(ks);
        e.into()
    })
}

/// Removes a slot and its key-store entry. Device credentials (Hello, Secure Enclave keys)
/// are returned so the caller can delete them outside the lock.
pub fn apply_remove(vault: &mut Vault, slot_id: Uuid, ks: &dyn KeyStore) -> CmdResult<Slot> {
    let vault_id = vault.vault_id();
    let removed = vault.remove_slot(slot_id)?;
    match removed.kind {
        SlotKind::Pin | SlotKind::AutoUnlock => forget_secret(&removed, vault_id, ks)?,
        SlotKind::Device => {
            if meta_str(&removed.meta, "type").ok() == Some(vault::KEY_STORE_DEVICE)
                && let Ok(a) = meta_str(&removed.meta, "account")
            {
                ks.delete(a)?;
            }
        }
        _ => {}
    }
    Ok(removed)
}

/// Deletes the device secret of a PIN or auto-unlock slot: its key-store entry, or the TPM
/// key of a PIN held by the TPM.
pub fn forget_secret(slot: &Slot, vault_id: Uuid, ks: &dyn KeyStore) -> CmdResult<()> {
    if pin_in_tpm(slot) {
        if let (Some(tpm), Ok(name)) = (ks.pin_tpm(), meta_str(&slot.meta, "key")) {
            tpm.delete(name)?;
        }
    } else if let Ok(a) = slot_account(slot, vault_id) {
        ks.delete(&a)?;
    }
    Ok(())
}

/// Deletes what slot `slot` keeps outside the vault file: its key-store entry (PIN,
/// auto-unlock, key-store device unlock). Returns whether it also has a device credential
/// (Windows Hello / Secure Enclave key) for [`DeviceUnlock::remove`]. Used when a whole vault
/// is deleted.
pub fn forget_slot(slot: &Slot, vault_id: Uuid, ks: &dyn KeyStore) -> bool {
    match slot.kind {
        SlotKind::Pin | SlotKind::AutoUnlock => {
            let _ = forget_secret(slot, vault_id, ks);
            false
        }
        SlotKind::Device => {
            if meta_str(&slot.meta, "type").ok() == Some(vault::KEY_STORE_DEVICE) {
                if let Ok(a) = meta_str(&slot.meta, "account") {
                    let _ = ks.delete(a);
                }
                false
            } else {
                true
            }
        }
        _ => false,
    }
}

// ----- session-bound quick unlock ------------------------------------------------------------

/// What this process remembers about a vault it has unlocked since it started (see
/// `AppState::sessions`). An entry exists once the vault was opened with any method; it is
/// what lets PIN and device unlock in when they are tied to the session
/// (`Vault::session_bound`).
#[derive(Debug, Default)]
pub struct QuickSession {
    /// The in-memory wrap of the session PIN (`None`: no session PIN, or too many wrong
    /// PINs since the last unlock with another method).
    pub pin: Option<vault::QuickUnlock>,
    /// Wrong session PINs since the last successful unlock.
    pub failures: u32,
}

impl QuickSession {
    /// Starts (or restarts) the session after a successful unlock of `vault`.
    pub fn after_unlock(vault: &Vault) -> Self {
        let pin = vault.quick_unlock().unwrap_or_else(|e| {
            tracing::warn!(error = %e, "could not prepare the session PIN");
            None
        });
        Self { pin, failures: 0 }
    }

    /// Wrong PINs left before the session PIN stops working until the next unlock with
    /// another method.
    pub fn pin_attempts_left(&self) -> u32 {
        if self.pin.is_some() {
            vault::MAX_PIN_ATTEMPTS.saturating_sub(self.failures)
        } else {
            0
        }
    }
}

/// Whether a slot of `kind` opens the vault after the app restarts while PIN and device
/// unlock are tied to the session. Recovery codes do not count: they would be used up.
const fn opens_after_restart(kind: SlotKind) -> bool {
    matches!(
        kind,
        SlotKind::Password | SlotKind::PasswordPasskey | SlotKind::Passkey
    )
}

/// Whether PIN and device unlock may be used now: always when they are not tied to the
/// session, otherwise only once the vault was opened with another method since the app
/// started — unless the vault has no such method (its password was removed), which would
/// lock the user out.
pub fn quick_allowed(session_bound: bool, slots: &[Slot], unlocked_in_process: bool) -> bool {
    !session_bound || unlocked_in_process || !slots.iter().any(|s| opens_after_restart(s.kind))
}

/// The error for a PIN or device unlock attempted before the session started.
pub fn quick_not_yet() -> CmdError {
    CmdError::new(
        ErrorCode::Authentication,
        "unlock with your master password or a security key first: PIN and device unlock work again after that, until Termwire exits",
    )
}

/// Takes one session PIN attempt for `session`: counts it before it is made (so a crash
/// does not save a guess) and returns the wrap to try.
pub fn begin_quick_attempt(session: Option<&mut QuickSession>) -> CmdResult<vault::QuickUnlock> {
    let session = session.ok_or_else(quick_not_yet)?;
    let Some(pin) = session.pin.clone() else {
        return Err(quick_not_yet());
    };
    if session.failures >= vault::MAX_PIN_ATTEMPTS {
        session.pin = None;
        return Err(quick_not_yet());
    }
    session.failures += 1;
    Ok(pin)
}

/// Records the outcome of a session PIN attempt: success resets the count; the last allowed
/// failure drops the wrap, so the PIN works again only after an unlock with another method.
pub fn end_quick_attempt(session: Option<&mut QuickSession>, result: &Result<(), VaultError>) {
    let Some(session) = session else { return };
    match result {
        Ok(()) => session.failures = 0,
        Err(VaultError::Authentication) if session.failures >= vault::MAX_PIN_ATTEMPTS => {
            session.pin = None;
        }
        Err(_) => {}
    }
}

/// The error for a wrong session PIN.
pub fn quick_error(e: VaultError, session: Option<&QuickSession>) -> CmdError {
    match e {
        VaultError::Authentication if session.is_none_or(|s| s.pin.is_none()) => CmdError::new(
            ErrorCode::Authentication,
            "too many wrong PINs: unlock with your master password or a security key; the PIN works again after that",
        ),
        e => e.into(),
    }
}

// ----- state for the UI ----------------------------------------------------------------------

/// A configured passkey.
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PasskeyInfo {
    pub id: String,
    pub label: String,
    pub created_at: f64,
    /// Part of two-factor unlock (password + this key).
    pub two_factor: bool,
}

/// The unlock methods of a vault on this device.
#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct MethodsInfo {
    /// Password alone.
    pub password: bool,
    /// The master password can be removed: another method that can stand alone remains
    /// (see `vault::Slot::can_stand_alone`).
    pub can_remove_password: bool,
    /// Password + security key.
    pub two_factor: bool,
    pub device: bool,
    /// Device unlock can be used on the lock screen now (see [`quick_allowed`]).
    pub device_ready: bool,
    /// A PIN is set up (a session PIN or a stored one).
    pub pin: bool,
    /// The PIN is a session PIN: it works only after another unlock since Termwire started.
    pub session_pin: bool,
    /// The PIN can be used on the lock screen now.
    pub pin_ready: bool,
    /// Wrong PINs left before PIN unlock is removed (a stored PIN) or stops working until
    /// the next unlock with another method (a session PIN).
    pub pin_attempts_left: u32,
    /// PIN and device unlock are tied to Termwire's session on this device (the setting).
    pub session_bound: bool,
    pub passkeys: Vec<PasskeyInfo>,
    pub auto_unlock: bool,
    /// The lock screen may offer auto-unlock as a one-click button: the vault has it and was
    /// locked automatically (inactivity, sleep, the screen locking), not by hand.
    pub auto_unlock_ready: bool,
    /// Unused recovery codes.
    pub recovery_codes: u32,
}

impl MethodsInfo {
    /// The methods of `vault` and whether PIN and device unlock can be used now. `session`:
    /// what this process remembers about the vault, if it was unlocked since it started.
    pub fn for_vault(vault: &Vault, session: Option<&QuickSession>) -> Self {
        let mut m = Self::of(vault.slots());
        m.session_bound = vault.session_bound();
        let allowed = quick_allowed(m.session_bound, vault.slots(), session.is_some());
        m.device_ready = m.device && allowed;
        if vault.has_quick_pin() {
            m.pin = true;
            m.session_pin = true;
            m.pin_attempts_left = session.map_or(0, QuickSession::pin_attempts_left);
            m.pin_ready = m.pin_attempts_left > 0;
        } else {
            m.pin_ready = m.pin_ready && allowed;
        }
        m
    }

    /// The methods of `slots` alone, as if PIN and device unlock were not tied to a session.
    pub fn of(slots: &[Slot]) -> Self {
        let has = |k| slots.iter().any(|s: &Slot| s.kind == k);
        let pin_attempts_left = slots
            .iter()
            .find(|s| s.kind == SlotKind::Pin)
            .map_or(0, |s| vault::MAX_PIN_ATTEMPTS.saturating_sub(s.failures));
        Self {
            password: has(SlotKind::Password),
            can_remove_password: has(SlotKind::Password)
                && slots
                    .iter()
                    .any(|s| s.kind != SlotKind::Password && s.can_stand_alone()),
            two_factor: has(SlotKind::PasswordPasskey),
            device: has(SlotKind::Device),
            device_ready: has(SlotKind::Device),
            pin: has(SlotKind::Pin),
            session_pin: false,
            pin_ready: has(SlotKind::Pin) && pin_attempts_left > 0,
            pin_attempts_left,
            session_bound: false,
            passkeys: slots
                .iter()
                .filter(|s| matches!(s.kind, SlotKind::Passkey | SlotKind::PasswordPasskey))
                .map(|s| PasskeyInfo {
                    id: s.id.to_string(),
                    label: s.label.clone(),
                    created_at: s.created_at as f64,
                    two_factor: s.kind == SlotKind::PasswordPasskey,
                })
                .collect(),
            auto_unlock: has(SlotKind::AutoUnlock),
            auto_unlock_ready: false,
            recovery_codes: slots
                .iter()
                .filter(|s| s.kind == SlotKind::RecoveryCode)
                .count() as u32,
        }
    }
}

#[cfg(test)]
mod tests;
