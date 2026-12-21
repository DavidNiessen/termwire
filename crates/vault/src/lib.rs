// SPDX-License-Identifier: GPL-3.0-or-later
//! The encrypted local vault.
//!
//! # Design
//!
//! * A random 256-bit **vault key** (VK) encrypts every record and every replicated operation
//!   with XChaCha20-Poly1305. The vault id and the record (or op) id are bound as associated
//!   data, so ciphertexts cannot be swapped between records or vaults.
//! * The VK is stored only **wrapped**, once per **key slot** ([`slots`]): master password,
//!   password + passkey (two-factor), device (Windows Hello, Touch ID, OS key store), PIN,
//!   passkey, opt-in auto-unlock and single-use recovery codes ([`recovery`]). At least one
//!   slot that can stand alone always exists.
//! * A **session PIN** ([`QuickUnlock`]) is not a slot: the file keeps only its Argon2id
//!   output encrypted with the VK, and the app wraps the VK under it in memory after each
//!   unlock, so the PIN works only until the app exits.
//! * Data is an append-only **operation log** with per-field last-writer-wins semantics
//!   ([`crdt`]), materialized into documents. Any two devices that have seen the same set of
//!   operations have the same data, independent of order. This makes sync with dumb,
//!   user-owned storage (a folder, WebDAV, S3, Git) safe without a server.
//! * Secrets (passwords, private keys) are separate records that are only decrypted on demand
//!   and returned in zeroizing buffers.

#![forbid(unsafe_code)]

pub mod crdt;
pub mod crypto;
mod entity;
mod error;
pub mod hlc;
mod integrity;
mod quick;
pub mod recovery;
pub mod slots;
mod store;

pub use crypto::{KdfParams, SymmetricKey};
pub use entity::{Entity, SECRET_KIND, SETTINGS_KIND};
pub use error::VaultError;
pub use quick::QuickUnlock;
pub use recovery::RECOVERY_CODE_COUNT;
pub use slots::{KEY_STORE_DEVICE, MAX_PIN_ATTEMPTS, NewSlot, Slot, SlotKind, SlotSecret};
pub use store::{
    ChangeEvent, CreateOptions, FORMAT_VERSION, OpenedKey, Rotated, SealedOp, SealedSlot,
    SlotSealer, UnlockOutcome, Vault, unwrap_exported_key,
};

#[cfg(test)]
mod tests;
