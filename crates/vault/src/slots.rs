// SPDX-License-Identifier: GPL-3.0-or-later
//! Key slots: independent wraps of the same vault key, one per unlock method.
//!
//! Every slot stores the vault key (VK) encrypted with XChaCha20-Poly1305 under a
//! key-encryption key (KEK) derived from the method's secret inputs:
//!
//! ```text
//! ikm = Argon2id(password or PIN, slot salt)        (kinds with a KDF)
//!     ‖ factor                                      (kinds with a factor)
//! KEK = HKDF-SHA256(salt = "termwire/kek/v2", ikm,
//!                   info = "<vault id>|<slot id>|<kind>")
//! blob = XChaCha20-Poly1305(KEK, VK,
//!        aad = "termwire/vk-wrap/v3|<vault id>|<slot id>|<kind>|"
//!              ‖ hex(SHA-256(kdf, meta, label, created_at)))
//! ```
//!
//! Slots sealed before label and creation time were bound use the `v2` AAD with
//! `hex(SHA-256(kdf, meta))`; they are still opened.
//!
//! | Kind               | Password input        | Factor                                       |
//! | ------------------ | --------------------- | -------------------------------------------- |
//! | `password`         | master password       | —                                            |
//! | `passwordPasskey`  | master password       | FIDO2 `hmac-secret` / WebAuthn PRF output     |
//! | `device`           | —                     | Windows Hello signature / Secure Enclave-unwrapped secret / key-store key |
//! | `pin`              | PIN                   | random device secret in the OS key store     |
//! | `passkey`          | —                     | FIDO2 `hmac-secret` / WebAuthn PRF output     |
//! | `autoUnlock`       | —                     | random key in the OS key store (no prompt)   |
//! | `recoveryCode`     | —                     | a single-use recovery code ([`crate::recovery`]) |
//!
//! The slot's KDF parameters, its public metadata (`meta`: credential ids, salts, public
//! keys, challenges), its label and its creation time are authenticated through the AAD, so
//! they cannot be swapped or altered without the unwrap failing. The header as a whole is not
//! authenticated: slots can be removed, or replaced by an older copy of themselves. The vault crate knows nothing about how a factor
//! is obtained; that is the app's job (Windows Hello, Secure Enclave, security keys, key
//! stores).
//!
//! PIN slots count failed attempts in the header (incremented *before* each attempt, so
//! killing the process mid-attempt does not save a guess) and are deleted after
//! [`MAX_PIN_ATTEMPTS`] failures. That limit is enforced by this code, not by hardware:
//! someone who copies the vault file **and** the device secret out of the OS key store can
//! guess offline against Argon2id.

use crate::crypto::{KEY_LEN, KdfParams, SymmetricKey};
use crate::error::VaultError;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest as _, Sha256};
use uuid::Uuid;
use zeroize::Zeroizing;

/// Failed PIN attempts after which a PIN slot is deleted.
pub const MAX_PIN_ATTEMPTS: u32 = 5;

/// Bounds for factor lengths (e.g. 32-byte PRF outputs, 256-byte RSA signatures).
const MIN_FACTOR_LEN: usize = 16;
const MAX_FACTOR_LEN: usize = 1024;

/// What a slot needs to be opened.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SlotKind {
    /// The master password alone.
    Password,
    /// Master password **and** a passkey (two-factor unlock).
    PasswordPasskey,
    /// A device-bound secret: Windows Hello, Touch ID or the OS key store.
    Device,
    /// A short per-device PIN combined with a device secret from the OS key store.
    Pin,
    /// A passkey / security key alone.
    Passkey,
    /// A key in the OS key store, opened without any prompt (opt-in convenience).
    AutoUnlock,
    /// A single-use recovery code (deleted when it is used).
    RecoveryCode,
}

impl SlotKind {
    /// Whether the slot derives part of its key from a password or PIN (Argon2id).
    #[must_use]
    pub const fn uses_password(self) -> bool {
        matches!(self, Self::Password | Self::PasswordPasskey | Self::Pin)
    }

    /// Whether the slot needs a factor besides the password.
    #[must_use]
    pub const fn uses_factor(self) -> bool {
        !matches!(self, Self::Password)
    }

    /// Stable name used in key derivation and AAD.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Password => "password",
            Self::PasswordPasskey => "password-passkey",
            Self::Device => "device",
            Self::Pin => "pin",
            Self::Passkey => "passkey",
            Self::AutoUnlock => "auto-unlock",
            Self::RecoveryCode => "recovery-code",
        }
    }

    /// Whether this kind can be the only way into a vault. A PIN slot deletes itself after
    /// too many wrong PINs and a recovery code when it is used. Auto-unlock is a convenience
    /// on top of a real method: alone, the vault would hang on one key-store entry that any
    /// program of the user can read, and be lost with it. See also [`Slot::can_stand_alone`],
    /// which also looks at how a device slot's factor is kept.
    #[must_use]
    pub const fn can_stand_alone(self) -> bool {
        !matches!(self, Self::Pin | Self::RecoveryCode | Self::AutoUnlock)
    }
}

/// One wrap of the vault key, as stored in the vault header.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Slot {
    pub id: Uuid,
    pub kind: SlotKind,
    /// User-visible name (e.g. the security key's nickname).
    #[serde(default)]
    pub label: String,
    pub created_at: i64,
    /// Argon2id parameters for kinds that use a password or PIN.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kdf: Option<KdfParams>,
    /// Public, method-specific data (authenticated, never secret).
    #[serde(default, skip_serializing_if = "Value::is_null")]
    pub meta: Value,
    /// Consecutive failed attempts (PIN slots only). Not authenticated: it is state.
    #[serde(default, skip_serializing_if = "is_zero")]
    pub failures: u32,
    /// A wrap carried over from format version 1 (see [`crate::Vault::open`]); replaced by
    /// a version 2 slot on the first successful unlock.
    #[serde(default, skip_serializing_if = "is_false")]
    pub legacy: bool,
    pub(crate) blob: String,
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_zero(n: &u32) -> bool {
    *n == 0
}

#[allow(clippy::trivially_copy_pass_by_ref)]
fn is_false(b: &bool) -> bool {
    !*b
}

/// `meta.type` of a [`SlotKind::Device`] slot whose factor is a plain key in the OS key store
/// (Linux, iOS, Android), opened without a prompt of its own.
pub const KEY_STORE_DEVICE: &str = "keyStore";

impl Slot {
    /// Whether this slot can be the only way into the vault: its kind can
    /// ([`SlotKind::can_stand_alone`]), and it is not a device slot whose factor sits in the
    /// OS key store ([`KEY_STORE_DEVICE`]). Such a slot is opened without any prompt, like
    /// auto-unlock, so alone it would leave the vault hanging on one key-store entry that the
    /// user's programs can read, and lose it with that entry.
    #[must_use]
    pub fn can_stand_alone(&self) -> bool {
        self.kind.can_stand_alone()
            && !(self.kind == SlotKind::Device
                && self.meta.get("type").and_then(Value::as_str) == Some(KEY_STORE_DEVICE))
    }
}

/// The secret inputs that open a slot.
#[derive(Clone, Copy, Default)]
pub struct SlotSecret<'a> {
    /// Master password or PIN.
    pub password: Option<&'a [u8]>,
    /// Device secret, passkey PRF output, Windows Hello signature, ...
    pub factor: Option<&'a [u8]>,
}

impl std::fmt::Debug for SlotSecret<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SlotSecret")
            .field("password", &self.password.map(|_| "<redacted>"))
            .field("factor", &self.factor.map(|_| "<redacted>"))
            .finish()
    }
}

impl<'a> SlotSecret<'a> {
    /// Only a password (or PIN).
    #[must_use]
    pub const fn password(password: &'a [u8]) -> Self {
        Self {
            password: Some(password),
            factor: None,
        }
    }

    /// Only a factor.
    #[must_use]
    pub const fn factor(factor: &'a [u8]) -> Self {
        Self {
            password: None,
            factor: Some(factor),
        }
    }

    /// A password (or PIN) and a factor.
    #[must_use]
    pub const fn both(password: &'a [u8], factor: &'a [u8]) -> Self {
        Self {
            password: Some(password),
            factor: Some(factor),
        }
    }
}

/// A slot to add.
#[derive(Debug, Clone)]
pub struct NewSlot<'a> {
    pub kind: SlotKind,
    pub label: String,
    pub meta: Value,
    /// Required for kinds that use a password or PIN.
    pub kdf: Option<KdfParams>,
    pub secret: SlotSecret<'a>,
}

impl<'a> NewSlot<'a> {
    /// A master password slot.
    #[must_use]
    pub fn password(password: &'a [u8], kdf: KdfParams) -> Self {
        Self {
            kind: SlotKind::Password,
            label: String::new(),
            meta: Value::Null,
            kdf: Some(kdf),
            secret: SlotSecret::password(password),
        }
    }
}

fn check_inputs(
    kind: SlotKind,
    kdf: Option<&KdfParams>,
    secret: &SlotSecret<'_>,
) -> Result<(), VaultError> {
    if kind.uses_password() {
        let Some(pw) = secret.password else {
            return Err(VaultError::Invalid(format!(
                "a {} slot needs a password",
                kind.as_str()
            )));
        };
        if pw.is_empty() {
            return Err(VaultError::Invalid("password must not be empty".into()));
        }
        if kdf.is_none() {
            return Err(VaultError::Corrupt("missing kdf parameters".into()));
        }
    } else if secret.password.is_some() {
        return Err(VaultError::Invalid(format!(
            "a {} slot takes no password",
            kind.as_str()
        )));
    }
    if kind.uses_factor() {
        let Some(f) = secret.factor else {
            return Err(VaultError::Invalid(format!(
                "a {} slot needs a device or passkey factor",
                kind.as_str()
            )));
        };
        if !(MIN_FACTOR_LEN..=MAX_FACTOR_LEN).contains(&f.len()) {
            return Err(VaultError::Invalid("factor has an invalid length".into()));
        }
    } else if secret.factor.is_some() {
        return Err(VaultError::Invalid(format!(
            "a {} slot takes no factor",
            kind.as_str()
        )));
    }
    Ok(())
}

fn derive_kek(
    vault_id: Uuid,
    slot_id: Uuid,
    kind: SlotKind,
    kdf: Option<&KdfParams>,
    secret: &SlotSecret<'_>,
) -> Result<SymmetricKey, VaultError> {
    check_inputs(kind, kdf, secret)?;
    let mut ikm = Zeroizing::new(Vec::with_capacity(KEY_LEN + MAX_FACTOR_LEN));
    if let (Some(kdf), Some(pw)) = (kdf, secret.password) {
        ikm.extend_from_slice(kdf.derive(pw)?.as_bytes());
    }
    if let Some(f) = secret.factor {
        ikm.extend_from_slice(f);
    }
    let hk = hkdf::Hkdf::<Sha256>::new(Some(b"termwire/kek/v2"), &ikm);
    let mut kek = SymmetricKey::zeroed();
    hk.expand(
        format!("{vault_id}|{slot_id}|{}", kind.as_str()).as_bytes(),
        kek.as_mut_bytes(),
    )
    .map_err(|_| VaultError::Crypto("hkdf expand".into()))?;
    Ok(kek)
}

/// The AAD of a slot. `v3` also binds the label and the creation time; slots sealed by older
/// versions use the `v2` AAD without them.
fn slot_aad(vault_id: Uuid, slot: &Slot, v3: bool) -> Result<Vec<u8>, VaultError> {
    let (version, bound) = if v3 {
        let fields = (&slot.kdf, &slot.meta, &slot.label, slot.created_at);
        (3, serde_json::to_vec(&fields)?)
    } else {
        (2, serde_json::to_vec(&(&slot.kdf, &slot.meta))?)
    };
    let digest = hex::encode(Sha256::digest(&bound));
    Ok(format!(
        "termwire/vk-wrap/v{version}|{vault_id}|{}|{}|{digest}",
        slot.id,
        slot.kind.as_str()
    )
    .into_bytes())
}

/// The AAD of format-version-1 wraps (also used for pairing and backup transfer wraps).
pub(crate) fn legacy_aad(method: &str, vault_id: Uuid) -> String {
    format!("termwire/vk-wrap/v1|{method}|{vault_id}")
}

impl Slot {
    /// Wraps `vk` into a new slot.
    pub(crate) fn seal(
        vk: &SymmetricKey,
        vault_id: Uuid,
        new: &NewSlot<'_>,
        created_at: i64,
    ) -> Result<Self, VaultError> {
        let mut slot = Self {
            id: Uuid::new_v4(),
            kind: new.kind,
            label: new.label.chars().take(64).collect(),
            created_at,
            kdf: new.kdf.clone(),
            meta: new.meta.clone(),
            failures: 0,
            legacy: false,
            blob: String::new(),
        };
        let kek = derive_kek(vault_id, slot.id, new.kind, new.kdf.as_ref(), &new.secret)?;
        let blob = kek.seal(&slot_aad(vault_id, &slot, true)?, vk.as_bytes())?;
        slot.blob = B64.encode(blob);
        Ok(slot)
    }

    /// Unwraps the vault key with `secret`.
    pub(crate) fn open(
        &self,
        vault_id: Uuid,
        secret: &SlotSecret<'_>,
    ) -> Result<SymmetricKey, VaultError> {
        let blob = B64
            .decode(&self.blob)
            .map_err(|_| VaultError::Corrupt("wrapped key encoding".into()))?;
        let vk = if self.legacy {
            check_inputs(self.kind, self.kdf.as_ref(), secret)?;
            let (kek, method) = match (self.kind, &self.kdf, secret.password, secret.factor) {
                (SlotKind::Password, Some(kdf), Some(pw), None) => (kdf.derive(pw)?, "password"),
                (SlotKind::AutoUnlock, None, None, Some(f)) => {
                    (SymmetricKey::from_slice(f)?, "device")
                }
                _ => return Err(VaultError::Corrupt("unsupported legacy wrap".into())),
            };
            kek.open(legacy_aad(method, vault_id).as_bytes(), &blob)?
        } else {
            let kek = derive_kek(vault_id, self.id, self.kind, self.kdf.as_ref(), secret)?;
            match kek.open(&slot_aad(vault_id, self, true)?, &blob) {
                Err(VaultError::Authentication) => {
                    kek.open(&slot_aad(vault_id, self, false)?, &blob)?
                }
                r => r?,
            }
        };
        SymmetricKey::from_slice(&vk)
    }

    /// A legacy (format version 1) wrap.
    pub(crate) fn legacy(
        kind: SlotKind,
        kdf: Option<KdfParams>,
        blob: String,
        created_at: i64,
    ) -> Self {
        Self {
            id: Uuid::new_v4(),
            kind,
            label: String::new(),
            created_at,
            kdf,
            meta: Value::Null,
            failures: 0,
            legacy: true,
            blob,
        }
    }
}

/// Checks that `slots` still let the user in: at least one slot that can stand alone (see
/// [`Slot::can_stand_alone`]).
pub(crate) fn check_remaining(slots: &[Slot]) -> Result<(), VaultError> {
    if slots.iter().any(Slot::can_stand_alone) {
        Ok(())
    } else {
        Err(VaultError::LastUnlockMethod)
    }
}

/// Checks a change from `before` to `after`: it may not remove the last slot that can stand
/// alone. A vault that has none already (a format version 1 vault with only its device wrap,
/// now an auto-unlock slot, or a vault whose only other method is a key-store device slot)
/// can still re-key and remove its slots, but not its last one that is not a recovery code:
/// it would never open again.
pub(crate) fn check_change(before: &[Slot], after: &[Slot]) -> Result<(), VaultError> {
    if check_remaining(before).is_err() {
        return if after.iter().any(|s| s.kind != SlotKind::RecoveryCode) {
            Ok(())
        } else {
            Err(VaultError::LastUnlockMethod)
        };
    }
    check_remaining(after)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn kdf() -> KdfParams {
        KdfParams::insecure_for_tests()
    }

    // Test passwords, random per run (not hard-coded credentials).
    static PW: std::sync::LazyLock<String> =
        std::sync::LazyLock::new(|| Uuid::new_v4().simple().to_string());
    static OTHER_PW: std::sync::LazyLock<String> =
        std::sync::LazyLock::new(|| Uuid::new_v4().simple().to_string());

    #[test]
    fn every_kind_roundtrips_and_rejects_wrong_inputs() {
        let vk = SymmetricKey::generate().unwrap();
        let vault_id = Uuid::new_v4();
        let factor = [7u8; 32];
        let other = [8u8; 32];
        let cases: [(SlotKind, SlotSecret<'_>, SlotSecret<'_>); 6] = [
            (
                SlotKind::Password,
                SlotSecret::password(PW.as_bytes()),
                SlotSecret::password(OTHER_PW.as_bytes()),
            ),
            (
                SlotKind::PasswordPasskey,
                SlotSecret::both(PW.as_bytes(), &factor),
                SlotSecret::both(PW.as_bytes(), &other),
            ),
            (
                SlotKind::Device,
                SlotSecret::factor(&factor),
                SlotSecret::factor(&other),
            ),
            (
                SlotKind::Pin,
                SlotSecret::both(b"1234", &factor),
                SlotSecret::both(b"1235", &factor),
            ),
            (
                SlotKind::Passkey,
                SlotSecret::factor(&factor),
                SlotSecret::factor(&other),
            ),
            (
                SlotKind::AutoUnlock,
                SlotSecret::factor(&factor),
                SlotSecret::factor(&other),
            ),
        ];
        for (kind, good, bad) in cases {
            let new = NewSlot {
                kind,
                label: "x".into(),
                meta: serde_json::json!({"credentialId": "abc"}),
                kdf: kind.uses_password().then(kdf),
                secret: good,
            };
            let slot = Slot::seal(&vk, vault_id, &new, 0).unwrap();
            assert_eq!(
                slot.open(vault_id, &good).unwrap().as_bytes(),
                vk.as_bytes()
            );
            assert!(
                matches!(slot.open(vault_id, &bad), Err(VaultError::Authentication)),
                "{kind:?}"
            );
            // Bound to the vault.
            assert!(slot.open(Uuid::new_v4(), &good).is_err());
            // Metadata is authenticated.
            let mut tampered = slot.clone();
            tampered.meta = serde_json::json!({"credentialId": "abd"});
            assert!(tampered.open(vault_id, &good).is_err());
            // The kind is authenticated (a passkey wrap is not a device wrap).
            let mut retyped = slot.clone();
            retyped.kind = if kind == SlotKind::Device {
                SlotKind::Passkey
            } else {
                SlotKind::Device
            };
            assert!(retyped.open(vault_id, &good).is_err());
            // So are the label and the creation time.
            let mut relabeled = slot.clone();
            relabeled.label = "y".into();
            assert!(relabeled.open(vault_id, &good).is_err());
            let mut redated = slot.clone();
            redated.created_at = 1;
            assert!(redated.open(vault_id, &good).is_err());
        }
    }

    #[test]
    fn slots_sealed_with_the_v2_aad_still_open() {
        let vk = SymmetricKey::generate().unwrap();
        let vault_id = Uuid::new_v4();
        let mut slot =
            Slot::seal(&vk, vault_id, &NewSlot::password(PW.as_bytes(), kdf()), 5).unwrap();
        let kek = derive_kek(
            vault_id,
            slot.id,
            slot.kind,
            slot.kdf.as_ref(),
            &SlotSecret::password(PW.as_bytes()),
        )
        .unwrap();
        // The AAD as earlier versions computed it.
        let bound = serde_json::to_vec(&(slot.kdf.as_ref(), &slot.meta)).unwrap();
        let aad = format!(
            "termwire/vk-wrap/v2|{vault_id}|{}|password|{}",
            slot.id,
            hex::encode(Sha256::digest(&bound))
        );
        let blob = kek.seal(aad.as_bytes(), vk.as_bytes()).unwrap();
        slot.blob = B64.encode(blob);
        let opened = slot
            .open(vault_id, &SlotSecret::password(PW.as_bytes()))
            .unwrap();
        assert_eq!(opened.as_bytes(), vk.as_bytes());
        // Their label is not bound.
        slot.label = "renamed".into();
        slot.open(vault_id, &SlotSecret::password(PW.as_bytes()))
            .unwrap();
        assert!(
            slot.open(vault_id, &SlotSecret::password(OTHER_PW.as_bytes()))
                .is_err()
        );
    }

    #[test]
    fn two_factor_needs_both() {
        let vk = SymmetricKey::generate().unwrap();
        let vault_id = Uuid::new_v4();
        let factor = [1u8; 32];
        let new = NewSlot {
            kind: SlotKind::PasswordPasskey,
            label: String::new(),
            meta: Value::Null,
            kdf: Some(kdf()),
            secret: SlotSecret::both(PW.as_bytes(), &factor),
        };
        let slot = Slot::seal(&vk, vault_id, &new, 0).unwrap();
        assert!(matches!(
            slot.open(vault_id, &SlotSecret::password(PW.as_bytes())),
            Err(VaultError::Invalid(_))
        ));
        assert!(matches!(
            slot.open(vault_id, &SlotSecret::factor(&factor)),
            Err(VaultError::Invalid(_))
        ));
    }

    #[test]
    fn inputs_are_validated() {
        let vk = SymmetricKey::generate().unwrap();
        let id = Uuid::new_v4();
        let short = [0u8; 8];
        let mut bad = NewSlot {
            kind: SlotKind::Passkey,
            label: String::new(),
            meta: Value::Null,
            kdf: None,
            secret: SlotSecret::factor(&short),
        };
        assert!(Slot::seal(&vk, id, &bad, 0).is_err());
        bad.kind = SlotKind::Password;
        bad.secret = SlotSecret::password(b"");
        bad.kdf = Some(kdf());
        assert!(Slot::seal(&vk, id, &bad, 0).is_err());
        bad.kdf = None;
        bad.secret = SlotSecret::password(b"x");
        assert!(Slot::seal(&vk, id, &bad, 0).is_err());
    }

    #[test]
    fn pin_slots_cannot_stand_alone() {
        let vk = SymmetricKey::generate().unwrap();
        let id = Uuid::new_v4();
        let f = [3u8; 32];
        let pin = Slot::seal(
            &vk,
            id,
            &NewSlot {
                kind: SlotKind::Pin,
                label: String::new(),
                meta: Value::Null,
                kdf: Some(kdf()),
                secret: SlotSecret::both(b"1234", &f),
            },
            0,
        )
        .unwrap();
        assert!(matches!(
            check_remaining(std::slice::from_ref(&pin)),
            Err(VaultError::LastUnlockMethod)
        ));
        assert!(matches!(
            check_remaining(&[]),
            Err(VaultError::LastUnlockMethod)
        ));
        let pw = Slot::seal(&vk, id, &NewSlot::password(PW.as_bytes(), kdf()), 0).unwrap();
        check_remaining(&[pin, pw]).unwrap();
    }

    #[test]
    fn key_store_device_slots_cannot_stand_alone() {
        let vk = SymmetricKey::generate().unwrap();
        let id = Uuid::new_v4();
        let f = [4u8; 32];
        let device = |meta: Value| {
            Slot::seal(
                &vk,
                id,
                &NewSlot {
                    kind: SlotKind::Device,
                    label: String::new(),
                    meta,
                    kdf: None,
                    secret: SlotSecret::factor(&f),
                },
                0,
            )
            .unwrap()
        };
        let key_store = device(serde_json::json!({"type": KEY_STORE_DEVICE, "account": "a"}));
        assert!(!key_store.can_stand_alone());
        assert!(matches!(
            check_remaining(std::slice::from_ref(&key_store)),
            Err(VaultError::LastUnlockMethod)
        ));
        let hello = device(serde_json::json!({"type": "windowsHello", "credential": "c"}));
        assert!(hello.can_stand_alone());
        check_remaining(&[key_store.clone(), hello]).unwrap();
        // A vault that already depends on such a slot alone can still change it, but not
        // lose it.
        check_change(
            std::slice::from_ref(&key_store),
            std::slice::from_ref(&key_store),
        )
        .unwrap();
        assert!(matches!(
            check_change(std::slice::from_ref(&key_store), &[]),
            Err(VaultError::LastUnlockMethod)
        ));
    }
}
