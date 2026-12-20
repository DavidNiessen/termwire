// SPDX-License-Identifier: GPL-3.0-or-later
//! Session-bound quick unlock: a PIN that only opens the vault again within one run of the
//! app, after it was unlocked with another method.
//!
//! A persistent PIN slot ([`crate::SlotKind::Pin`]) is stored in the vault file next to a
//! device secret in the OS key store, so whoever copies both can guess the PIN offline. A
//! *session* PIN avoids that:
//!
//! ```text
//! P    = Argon2id(PIN, salt)                                  (32 bytes)
//! file : QuickPin { id, kdf, created_at, blob = XChaCha20-Poly1305(VK, P,
//!          aad = "termwire/quick-pin/v1|<vault id>|<id>|" ‖ hex(SHA-256(json(kdf, created_at)))) }
//! RAM  : QuickUnlock { salt (random per run), blob = XChaCha20-Poly1305(KEK, VK,
//!          aad = "termwire/quick-unlock/v1|<vault id>|<id>") }
//!        KEK = HKDF-SHA256(salt, P, info = "termwire/quick-unlock/v1|<vault id>|<id>")
//! ```
//!
//! The file holds `P` only encrypted with the vault key, so it is useless without another
//! way in. After an unlock, the app asks the vault for a [`QuickUnlock`] (which decrypts `P`
//! and wraps the vault key under it) and keeps it in memory; the PIN then re-derives `P` to
//! open that wrap. When the process ends, the wrap is gone: after a restart the vault must
//! be opened with another method first. Attempts are counted by the app, in memory.

use crate::crypto::{KdfParams, SymmetricKey};
use crate::error::VaultError;
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

/// The session PIN as stored in the vault header: its Argon2id output, encrypted with the
/// vault key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct QuickPin {
    pub id: Uuid,
    pub created_at: i64,
    pub kdf: KdfParams,
    pub blob: String,
}

fn pin_aad(vault_id: Uuid, pin: &QuickPin) -> Result<Vec<u8>, VaultError> {
    let bound = serde_json::to_vec(&(&pin.kdf, pin.created_at))?;
    Ok(format!(
        "termwire/quick-pin/v1|{vault_id}|{}|{}",
        pin.id,
        hex::encode(Sha256::digest(&bound))
    )
    .into_bytes())
}

fn unlock_info(vault_id: Uuid, pin_id: Uuid) -> String {
    format!("termwire/quick-unlock/v1|{vault_id}|{pin_id}")
}

impl QuickPin {
    /// Derives `P` from `pin` and seals it with the vault key.
    pub fn seal(
        vk: &SymmetricKey,
        vault_id: Uuid,
        pin: &[u8],
        kdf: KdfParams,
        created_at: i64,
    ) -> Result<(Self, SymmetricKey), VaultError> {
        if pin.is_empty() {
            return Err(VaultError::Invalid("the PIN must not be empty".into()));
        }
        let p = kdf.derive(pin)?;
        let mut out = Self {
            id: Uuid::new_v4(),
            created_at,
            kdf,
            blob: String::new(),
        };
        out.blob = B64.encode(vk.seal(&pin_aad(vault_id, &out)?, p.as_bytes())?);
        Ok((out, p))
    }

    /// The same session PIN for a vault with a new key and id (after a key rotation).
    pub fn reseal(
        &self,
        old_vk: &SymmetricKey,
        old_vault_id: Uuid,
        new_vk: &SymmetricKey,
        new_vault_id: Uuid,
    ) -> Result<Self, VaultError> {
        let p = self.open(old_vk, old_vault_id)?;
        let mut out = Self {
            id: Uuid::new_v4(),
            created_at: self.created_at,
            kdf: self.kdf.clone(),
            blob: String::new(),
        };
        out.blob = B64.encode(new_vk.seal(&pin_aad(new_vault_id, &out)?, p.as_bytes())?);
        Ok(out)
    }

    /// Decrypts `P` with the vault key.
    pub fn open(&self, vk: &SymmetricKey, vault_id: Uuid) -> Result<SymmetricKey, VaultError> {
        let blob = B64
            .decode(&self.blob)
            .map_err(|_| VaultError::Corrupt("session PIN encoding".into()))?;
        SymmetricKey::from_slice(&vk.open(&pin_aad(vault_id, self)?, &blob)?)
    }
}

/// The in-memory wrap of the vault key under a session PIN. Lives only as long as the
/// process; never written anywhere.
#[derive(Clone)]
pub struct QuickUnlock {
    vault_id: Uuid,
    pin_id: Uuid,
    kdf: KdfParams,
    /// Random per wrap (drawn like a key).
    salt: SymmetricKey,
    blob: Vec<u8>,
}

impl std::fmt::Debug for QuickUnlock {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("QuickUnlock")
            .field("vault_id", &self.vault_id)
            .field("pin_id", &self.pin_id)
            .finish_non_exhaustive()
    }
}

fn kek(p: &SymmetricKey, salt: &[u8], info: &str) -> Result<SymmetricKey, VaultError> {
    let hk = hkdf::Hkdf::<Sha256>::new(Some(salt), p.as_bytes());
    let mut key = SymmetricKey::zeroed();
    hk.expand(info.as_bytes(), key.as_mut_bytes())
        .map_err(|_| VaultError::Crypto("hkdf expand".into()))?;
    Ok(key)
}

impl QuickUnlock {
    /// Wraps `vk` under `p` (the session PIN's Argon2id output) with a fresh salt.
    pub(crate) fn wrap(
        vk: &SymmetricKey,
        vault_id: Uuid,
        pin: &QuickPin,
        p: &SymmetricKey,
    ) -> Result<Self, VaultError> {
        let salt = SymmetricKey::generate()?;
        let info = unlock_info(vault_id, pin.id);
        let blob = kek(p, salt.as_bytes(), &info)?.seal(info.as_bytes(), vk.as_bytes())?;
        Ok(Self {
            vault_id,
            pin_id: pin.id,
            kdf: pin.kdf.clone(),
            salt,
            blob,
        })
    }

    /// The vault this wrap belongs to.
    #[must_use]
    pub fn vault_id(&self) -> Uuid {
        self.vault_id
    }

    /// The session PIN this wrap belongs to.
    pub(crate) fn pin_id(&self) -> Uuid {
        self.pin_id
    }

    /// Opens the wrap with `pin` (runs Argon2id).
    pub(crate) fn open(&self, pin: &[u8]) -> Result<SymmetricKey, VaultError> {
        if pin.is_empty() {
            return Err(VaultError::Authentication);
        }
        let p = self.kdf.derive(pin)?;
        let info = unlock_info(self.vault_id, self.pin_id);
        let vk = kek(&p, self.salt.as_bytes(), &info)?.open(info.as_bytes(), &self.blob)?;
        SymmetricKey::from_slice(&vk)
    }

    /// Whether this wrap belongs to `pin` (the session PIN stored now).
    pub(crate) fn matches(&self, vault_id: Uuid, pin: Option<&QuickPin>) -> bool {
        self.vault_id == vault_id && pin.is_some_and(|p| p.id == self.pin_id)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    /// A test PIN, random per run (not a hard-coded secret), and a different one.
    fn pins() -> (Vec<u8>, Vec<u8>) {
        let n = Uuid::new_v4().as_u128() % 9000;
        (
            (1000 + n).to_string().into_bytes(),
            (1000 + (n + 1) % 9000).to_string().into_bytes(),
        )
    }

    #[test]
    fn the_wrap_opens_only_with_the_pin() {
        let (right, wrong) = pins();
        let vk = SymmetricKey::generate().unwrap();
        let vault_id = Uuid::new_v4();
        let (pin, p) =
            QuickPin::seal(&vk, vault_id, &right, KdfParams::insecure_for_tests(), 3).unwrap();
        assert_eq!(pin.open(&vk, vault_id).unwrap().as_bytes(), p.as_bytes());
        // Bound to the vault and to its parameters.
        assert!(pin.open(&vk, Uuid::new_v4()).is_err());
        let mut moved = pin.clone();
        moved.created_at = 4;
        assert!(moved.open(&vk, vault_id).is_err());
        assert!(
            pin.open(&SymmetricKey::generate().unwrap(), vault_id)
                .is_err()
        );

        let q = QuickUnlock::wrap(&vk, vault_id, &pin, &p).unwrap();
        assert_eq!(q.open(&right).unwrap().as_bytes(), vk.as_bytes());
        assert!(matches!(q.open(&wrong), Err(VaultError::Authentication)));
        let empty = Vec::new();
        assert!(matches!(q.open(&empty), Err(VaultError::Authentication)));
        // Every wrap has its own salt.
        let q2 = QuickUnlock::wrap(&vk, vault_id, &pin, &p).unwrap();
        assert_ne!(q.salt.as_bytes(), q2.salt.as_bytes());
        assert!(q.matches(vault_id, Some(&pin)));
        assert!(!q.matches(vault_id, None));
        let (other, _) =
            QuickPin::seal(&vk, vault_id, &right, KdfParams::insecure_for_tests(), 3).unwrap();
        assert!(!q.matches(vault_id, Some(&other)));
    }
}
