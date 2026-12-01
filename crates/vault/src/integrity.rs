// SPDX-License-Identifier: GPL-3.0-or-later
//! Header integrity: a MAC over the vault header's list of key slots and device settings.
//!
//! Each slot authenticates itself (its AAD binds kind, metadata, label and creation time),
//! but the header as a whole is plain JSON: someone who can write the vault file could put
//! back a slot that was removed (an old password, a lost security key, a used recovery code),
//! replace the session PIN, or flip a setting. The header therefore carries
//!
//! ```text
//! integrity = { slots: [hex(SHA-256(json(slot without its failure counter)))],
//!               quickPin: hex(SHA-256(json(session PIN))) | null,
//!               sessionBound, mac }
//! mac = HMAC-SHA256(K, json(vault id, slots, quickPin, sessionBound))
//! K   = HKDF-SHA256(salt = vault id, VK, info = "termwire/header-mac/v1")
//! ```
//!
//! It is written with every header change made while the vault is unlocked, and checked on
//! every unlock and whenever another handle changed the header. Slots that are listed but
//! missing are fine (a PIN slot wiped after too many wrong PINs, a recovery code used while
//! locked). Slots that are present but not listed, a session PIN that differs from the listed
//! one and a changed setting are undone and reported. A header whose MAC does not verify is
//! reported as a whole, and rotating the vault key is suggested: which slots are foreign
//! cannot be told any more.
//!
//! A header without a record (written by an older version) is sealed on its next unlock
//! without a warning, so deleting the record defeats the check; so does a flipped setting
//! for the one unlock before the check runs (PIN and device unlock are still needed).
//!
//! This detects slots and settings spliced into the current header. It cannot detect a
//! rollback of the whole header (an old header carries its own valid record, and nothing in
//! the file is out of reach of someone who can write it), and it cannot stop someone who
//! holds an old copy of the file and an old secret from decrypting it: both need the vault
//! key to change, which is what [`crate::Vault::rotate_key`] does.

use crate::crypto::SymmetricKey;
use crate::error::VaultError;
use crate::quick::QuickPin;
use crate::slots::Slot;
use hkdf::hmac::{Hmac, Mac as _};
use serde::{Deserialize, Serialize};
use sha2::{Digest as _, Sha256};
use uuid::Uuid;

/// The integrity record stored in the header.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Integrity {
    pub slots: Vec<String>,
    #[serde(default)]
    pub quick_pin: Option<String>,
    #[serde(default)]
    pub session_bound: Option<bool>,
    pub mac: String,
}

fn sha256_hex(bytes: &[u8]) -> String {
    hex::encode(Sha256::digest(bytes))
}

/// A slot's digest: everything but its failure counter (state) and its legacy flag.
pub(crate) fn slot_digest(slot: &Slot) -> Result<String, VaultError> {
    let fields = (
        slot.id,
        slot.kind,
        &slot.label,
        slot.created_at,
        &slot.kdf,
        &slot.meta,
        &slot.blob,
    );
    Ok(sha256_hex(&serde_json::to_vec(&fields)?))
}

pub(crate) fn quick_digest(pin: Option<&QuickPin>) -> Result<Option<String>, VaultError> {
    pin.map(|p| Ok(sha256_hex(&serde_json::to_vec(p)?)))
        .transpose()
}

fn mac(
    vk: &SymmetricKey,
    vault_id: Uuid,
    slots: &[String],
    quick_pin: Option<&String>,
    session_bound: Option<bool>,
) -> Result<Hmac<Sha256>, VaultError> {
    let hk = hkdf::Hkdf::<Sha256>::new(Some(vault_id.as_bytes()), vk.as_bytes());
    let mut key = zeroize::Zeroizing::new([0u8; 32]);
    hk.expand(b"termwire/header-mac/v1", key.as_mut())
        .map_err(|_| VaultError::Crypto("hkdf expand".into()))?;
    let mut m = <Hmac<Sha256>>::new_from_slice(key.as_ref())
        .map_err(|_| VaultError::Crypto("hmac key".into()))?;
    m.update(&serde_json::to_vec(&(
        vault_id,
        slots,
        quick_pin,
        session_bound,
    ))?);
    Ok(m)
}

impl Integrity {
    /// The record for the given header contents.
    pub fn seal(
        vk: &SymmetricKey,
        vault_id: Uuid,
        slots: &[Slot],
        quick_pin: Option<&QuickPin>,
        session_bound: Option<bool>,
    ) -> Result<Self, VaultError> {
        let mut digests = slots
            .iter()
            .map(slot_digest)
            .collect::<Result<Vec<_>, _>>()?;
        digests.sort();
        let quick = quick_digest(quick_pin)?;
        let tag = mac(vk, vault_id, &digests, quick.as_ref(), session_bound)?
            .finalize()
            .into_bytes();
        Ok(Self {
            slots: digests,
            quick_pin: quick,
            session_bound,
            mac: hex::encode(tag),
        })
    }

    /// Whether the MAC verifies (in constant time).
    pub fn verify(&self, vk: &SymmetricKey, vault_id: Uuid) -> Result<bool, VaultError> {
        let Ok(tag) = hex::decode(&self.mac) else {
            return Ok(false);
        };
        let m = mac(
            vk,
            vault_id,
            &self.slots,
            self.quick_pin.as_ref(),
            self.session_bound,
        )?;
        Ok(m.verify_slice(&tag).is_ok())
    }
}
