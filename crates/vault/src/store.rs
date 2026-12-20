// SPDX-License-Identifier: GPL-3.0-or-later
//! The encrypted vault store.

use crate::KdfParams;
use crate::crdt::{Change, Doc, Op, diff};
use crate::crypto::{SymmetricKey, random_bytes};
use crate::entity::{Entity, SECRET_KIND, SETTINGS_KIND};
use crate::error::VaultError;
use crate::hlc::{Clock, DeviceId, Hlc};
use crate::integrity::{Integrity, quick_digest, slot_digest};
use crate::quick::{QuickPin, QuickUnlock};
use crate::slots::{
    MAX_PIN_ATTEMPTS, NewSlot, Slot, SlotKind, SlotSecret, check_change, check_remaining,
    legacy_aad,
};
use base64::Engine as _;
use base64::engine::general_purpose::STANDARD as B64;
use core_model::SecretRef;
use rusqlite::{Connection, OptionalExtension, Transaction, TransactionBehavior, params};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use uuid::Uuid;
use zeroize::Zeroizing;

/// On-disk format version. Version 2 introduced key slots; version 1 headers (one password
/// wrap and/or one device wrap) are still read and upgraded on the first unlock.
pub const FORMAT_VERSION: u32 = 2;

const SCHEMA: &str = r"
CREATE TABLE IF NOT EXISTS meta (
    key   TEXT PRIMARY KEY NOT NULL,
    value TEXT NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS ops (
    seq    INTEGER PRIMARY KEY AUTOINCREMENT,
    id     TEXT    NOT NULL UNIQUE,
    local  INTEGER NOT NULL,
    remote INTEGER NOT NULL,
    blob   BLOB    NOT NULL
) STRICT;
CREATE TABLE IF NOT EXISTS docs (
    record TEXT PRIMARY KEY NOT NULL,
    blob   BLOB NOT NULL
) STRICT;
";

/// A format-version-1 wrapped copy of the vault key (read only, for migration).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct LegacyWrapped {
    #[serde(default)]
    kdf: Option<KdfParams>,
    blob: String,
}

/// Plaintext vault header. It contains no secrets: every slot is an AEAD ciphertext bound to
/// the vault id, the slot id, its kind and its metadata. The header is per device: slots are
/// never synced (another device has its own header for the same vault key).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Header {
    version: u32,
    vault_id: Uuid,
    created_at: i64,
    #[serde(default)]
    slots: Vec<Slot>,
    /// The session PIN, if one is set up (see [`crate::quick`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    quick_pin: Option<QuickPin>,
    /// Whether PIN and device unlock are tied to the app's session (see
    /// [`Vault::session_bound`]); `None` is the default, on.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    session_bound: Option<bool>,
    /// MAC over the slots and settings (see [`crate::integrity`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    integrity: Option<Integrity>,
    /// A way in was removed or replaced since the vault key was last rotated: whoever held
    /// it and an old copy of the file can still decrypt the vault (see [`Vault::rotate_key`]).
    #[serde(default, skip_serializing_if = "is_false")]
    rotate_suggested: bool,
    // Format version 1 only: converted to legacy slots on open, never written again.
    #[serde(default, skip_serializing)]
    password: Option<LegacyWrapped>,
    #[serde(default, skip_serializing)]
    device: Option<LegacyWrapped>,
}

impl Header {
    fn new(vault_id: Uuid) -> Self {
        Self {
            version: FORMAT_VERSION,
            vault_id,
            created_at: now_ms(),
            slots: Vec::new(),
            quick_pin: None,
            session_bound: None,
            integrity: None,
            rotate_suggested: false,
            password: None,
            device: None,
        }
    }

    /// Turns the wraps of a version 1 header into legacy slots. A version 1 device wrap (a
    /// raw key in the OS key store, opened without a prompt) becomes an
    /// [`SlotKind::AutoUnlock`] slot, which is what it always was.
    fn upgrade(&mut self) {
        if let Some(w) = self.password.take() {
            self.slots.push(Slot::legacy(
                SlotKind::Password,
                w.kdf,
                w.blob,
                self.created_at,
            ));
        }
        if let Some(w) = self.device.take() {
            self.slots.push(Slot::legacy(
                SlotKind::AutoUnlock,
                None,
                w.blob,
                self.created_at,
            ));
        }
        self.version = FORMAT_VERSION;
    }

    /// Writes the integrity record for the current contents.
    fn reseal(&mut self, vk: &SymmetricKey) -> Result<(), VaultError> {
        self.integrity = Some(Integrity::seal(
            vk,
            self.vault_id,
            &self.slots,
            self.quick_pin.as_ref(),
            self.session_bound,
        )?);
        Ok(())
    }

    /// Checks the header against its integrity record and undoes what was added or changed
    /// outside Termwire. Returns what was found.
    fn sanitize(&mut self, vk: &SymmetricKey) -> Result<Vec<String>, VaultError> {
        let Some(integrity) = self.integrity.clone() else {
            // Written by a version without integrity records: sealed from now on.
            return Ok(Vec::new());
        };
        if !integrity.verify(vk, self.vault_id)? {
            // Which slots are foreign cannot be told any more. Only a new vault key makes
            // sure that none of them opens the vault: suggest it.
            self.rotate_suggested = true;
            return Ok(vec![
                "the vault's list of unlock methods was changed outside Termwire; rotate the vault key to be sure that only your methods open it".to_owned(),
            ]);
        }
        let mut issues = Vec::new();
        let mut foreign = Vec::new();
        for slot in &self.slots {
            if !integrity.slots.contains(&slot_digest(slot)?) {
                foreign.push(slot.id);
                issues.push(format!(
                    "an unlock method that Termwire did not add ({}) was found in the vault file and removed",
                    slot.kind.as_str()
                ));
            }
        }
        self.slots.retain(|s| !foreign.contains(&s.id));
        if self.quick_pin.is_some() && quick_digest(self.quick_pin.as_ref())? != integrity.quick_pin
        {
            self.quick_pin = None;
            issues.push(
                "a PIN that Termwire did not set was found in the vault file and removed"
                    .to_owned(),
            );
        }
        if self.session_bound != integrity.session_bound {
            self.session_bound = integrity.session_bound;
            issues.push("a setting changed outside Termwire was restored".to_owned());
        }
        Ok(issues)
    }

    fn slot(&self, id: Uuid) -> Result<&Slot, VaultError> {
        self.slots
            .iter()
            .find(|s| s.id == id)
            .ok_or(VaultError::NoSuchUnlockMethod)
    }
}

/// Options for creating a vault: an optional master password plus any other slots.
pub struct CreateOptions<'a> {
    pub password: Option<&'a [u8]>,
    /// Argon2id parameters for the password slot.
    pub kdf: KdfParams,
    /// Further slots (device, passkey, ...). At least one slot must result.
    pub slots: Vec<NewSlot<'a>>,
}

impl std::fmt::Debug for CreateOptions<'_> {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("CreateOptions")
            .field("password", &self.password.map(|_| "<redacted>"))
            .field("kdf", &self.kdf)
            .field("slots", &self.slots)
            .finish()
    }
}

impl<'a> CreateOptions<'a> {
    /// A vault protected by a master password only.
    #[must_use]
    pub fn with_password(password: &'a [u8], kdf: KdfParams) -> Self {
        Self {
            password: Some(password),
            kdf,
            slots: Vec::new(),
        }
    }

    fn all_slots(&self) -> Vec<NewSlot<'a>> {
        let mut out = Vec::new();
        if let Some(pw) = self.password {
            out.push(NewSlot::password(pw, self.kdf.clone()));
        }
        out.extend(self.slots.iter().cloned());
        out
    }
}

/// Outcome of a successful unlock that the app may have to act on.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub enum UnlockOutcome {
    /// Nothing to do.
    Done,
    /// A format version 1 key-store wrap was used: the app should store a fresh key in the
    /// key store and call [`Vault::replace_slot`] for this slot id (a legacy wrap's raw key
    /// cannot be re-derived by the vault itself).
    LegacyAutoUnlock(Uuid),
}

/// A vault key opened without the vault handle: the slow part of an unlock (Argon2id) runs on
/// a copy of the slots ([`Self::from_slot`]) or on the session PIN's in-memory wrap
/// ([`Self::from_quick`]), so whoever guards the handle need not wait for it.
/// [`Vault::unlock_opened`] then loads it, if the way in is still there.
pub struct OpenedKey {
    vault_id: Uuid,
    source: OpenedFrom,
    key: SymmetricKey,
}

enum OpenedFrom {
    Slot(Slot),
    Quick { pin_id: Uuid },
}

impl std::fmt::Debug for OpenedKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenedKey")
            .field("vault_id", &self.vault_id)
            .finish_non_exhaustive()
    }
}

impl OpenedKey {
    /// Opens slot `slot_id` of `slots` (as [`Vault::slots`] returned them) with `secret`.
    /// PIN slots count their attempts in the file, so they are refused: unlock those with
    /// [`Vault::unlock`].
    pub fn from_slot(
        vault_id: Uuid,
        slots: &[Slot],
        slot_id: Uuid,
        secret: &SlotSecret<'_>,
    ) -> Result<Self, VaultError> {
        let slot = slots
            .iter()
            .find(|s| s.id == slot_id)
            .ok_or(VaultError::NoSuchUnlockMethod)?;
        if slot.kind == SlotKind::Pin {
            return Err(VaultError::Invalid(
                "PIN slots count their attempts: unlock with the vault handle".into(),
            ));
        }
        let key = slot.open(vault_id, secret)?;
        Ok(Self {
            vault_id,
            source: OpenedFrom::Slot(slot.clone()),
            key,
        })
    }

    /// Opens the session PIN's in-memory wrap with `pin`.
    pub fn from_quick(wrap: &QuickUnlock, pin: &[u8]) -> Result<Self, VaultError> {
        let key = wrap.open(pin)?;
        Ok(Self {
            vault_id: wrap.vault_id(),
            source: OpenedFrom::Quick {
                pin_id: wrap.pin_id(),
            },
            key,
        })
    }
}

/// Seals new slots without the vault handle (Argon2id for a password or PIN slot), for
/// [`Vault::add_sealed`], [`Vault::replace_sealed`] and [`Vault::set_password_sealed`].
pub struct SlotSealer {
    vault_id: Uuid,
    key: SymmetricKey,
}

impl std::fmt::Debug for SlotSealer {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SlotSealer")
            .field("vault_id", &self.vault_id)
            .finish_non_exhaustive()
    }
}

impl SlotSealer {
    /// Wraps the vault key into a new slot.
    pub fn seal(&self, new: &NewSlot<'_>) -> Result<SealedSlot, VaultError> {
        Ok(SealedSlot {
            vault_id: self.vault_id,
            key: self.key.clone(),
            slot: Slot::seal(&self.key, self.vault_id, new, now_ms())?,
        })
    }
}

/// A slot sealed by a [`SlotSealer`], not stored yet.
pub struct SealedSlot {
    vault_id: Uuid,
    /// The key it wraps, to check that it is still the vault's key when stored.
    key: SymmetricKey,
    slot: Slot,
}

impl std::fmt::Debug for SealedSlot {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SealedSlot")
            .field("vault_id", &self.vault_id)
            .field("slot", &self.slot.id)
            .finish_non_exhaustive()
    }
}

impl SealedSlot {
    /// The id the slot gets.
    #[must_use]
    pub fn id(&self) -> Uuid {
        self.slot.id
    }
}

/// The outcome of [`Vault::rotate_key`].
#[derive(Debug)]
#[non_exhaustive]
pub struct Rotated {
    /// The vault id before the rotation.
    pub old_vault_id: Uuid,
    /// Every slot of the old header, none of which opens the vault any more.
    pub removed: Vec<Slot>,
    /// The new recovery codes, formatted for display (empty unless asked for).
    pub recovery_codes: Vec<Zeroizing<String>>,
}

/// Summary of a change applied to the vault, used to notify the UI.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangeEvent {
    pub kind: String,
    pub record: String,
    pub deleted: bool,
}

/// A serialized op ready for replication. The blob is encrypted with the vault key.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SealedOp {
    pub id: Uuid,
    #[serde(with = "b64_bytes")]
    pub blob: Vec<u8>,
}

mod b64_bytes {
    use base64::Engine as _;
    use base64::engine::general_purpose::STANDARD;
    use serde::{Deserialize, Deserializer, Serializer};

    pub fn serialize<S: Serializer>(v: &[u8], s: S) -> Result<S::Ok, S::Error> {
        s.serialize_str(&STANDARD.encode(v))
    }
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Vec<u8>, D::Error> {
        let s = String::deserialize(d)?;
        STANDARD.decode(s).map_err(serde::de::Error::custom)
    }
}

struct Unlocked {
    key: SymmetricKey,
    docs: HashMap<String, Doc>,
}

/// An encrypted, CRDT-backed vault stored in a single SQLite file.
pub struct Vault {
    path: PathBuf,
    conn: Connection,
    header: Header,
    /// The header as last read from or written to the database, to notice changes made
    /// through another handle of the same file.
    header_raw: String,
    clock: Clock,
    state: Option<Unlocked>,
    /// Tampering found in the header by this handle (see [`crate::integrity`]).
    integrity_issues: Vec<String>,
    /// Inside [`Self::batch`].
    batch: Option<Batch>,
}

/// A [`Vault::batch`] under way.
#[derive(Default)]
struct Batch {
    /// The cached documents as they were before the batch wrote them (`None`: not cached),
    /// put back if it rolls back.
    undo: HashMap<String, Option<Doc>>,
    /// Why a write of the batch failed. SQLite may have rolled the transaction back itself
    /// then (`SQLITE_FULL`, `SQLITE_IOERR`, `RAISE(ROLLBACK)`...), and a later write would
    /// commit on its own: none is made, and the batch fails even if its caller went on.
    failed: Option<String>,
}

impl std::fmt::Debug for Vault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Vault")
            .field("path", &self.path)
            .field("vault_id", &self.header.vault_id)
            .field("locked", &self.state.is_none())
            .finish_non_exhaustive()
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn open_connection(path: &Path) -> Result<Connection, VaultError> {
    let conn = Connection::open(path)?;
    conn.execute_batch(
        "PRAGMA journal_mode = WAL;
         PRAGMA synchronous = NORMAL;
         PRAGMA secure_delete = ON;
         PRAGMA foreign_keys = ON;
         PRAGMA trusted_schema = OFF;",
    )?;
    conn.execute_batch(SCHEMA)?;
    Ok(conn)
}

fn read_header_raw(conn: &Connection) -> Result<String, VaultError> {
    conn.query_row("SELECT value FROM meta WHERE key = 'header'", [], |r| {
        r.get(0)
    })
    .optional()?
    .ok_or_else(|| VaultError::Corrupt("missing header".into()))
}

fn parse_header(raw: &str) -> Result<Header, VaultError> {
    let mut header: Header = serde_json::from_str(raw)?;
    if header.version > FORMAT_VERSION {
        return Err(VaultError::UnsupportedVersion(header.version));
    }
    if header.version < FORMAT_VERSION {
        header.upgrade();
    }
    Ok(header)
}

/// SQLite's side files. They hold recent writes (the header too) until a checkpoint.
#[cfg(unix)]
const SIDE_FILES: [&str; 3] = ["-wal", "-shm", "-journal"];

/// Creates the empty vault file, readable only by the user. Fails if it exists.
fn create_file(path: &Path) -> Result<(), VaultError> {
    let mut options = std::fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    match options.open(path) {
        Ok(_) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => Err(VaultError::Invalid(
            format!("{} already exists", path.display()),
        )),
        Err(e) => Err(e.into()),
    }
}

/// Makes the vault file and its side files readable only by the user.
#[cfg(unix)]
fn restrict_permissions(path: &Path) -> Result<(), VaultError> {
    use std::os::unix::fs::PermissionsExt;
    let mode = std::fs::Permissions::from_mode(0o600);
    std::fs::set_permissions(path, mode.clone())?;
    for suffix in SIDE_FILES {
        let mut side = path.as_os_str().to_owned();
        side.push(suffix);
        match std::fs::set_permissions(&side, mode.clone()) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
            r => r?,
        }
    }
    Ok(())
}

#[cfg(not(unix))]
#[expect(
    clippy::unnecessary_wraps,
    reason = "same signature as the Unix version"
)]
fn restrict_permissions(_path: &Path) -> Result<(), VaultError> {
    Ok(())
}

impl Vault {
    /// Creates a new vault at `path`. Fails if a vault already exists there.
    pub fn create(path: impl AsRef<Path>, opts: &CreateOptions<'_>) -> Result<Self, VaultError> {
        let vk = SymmetricKey::generate()?;
        Self::create_with_key(path.as_ref(), Uuid::new_v4(), vk, opts)
    }

    /// Creates a local replica of an existing vault on a newly paired device. `vault_key` is
    /// the key received through the pairing channel; the new device gets its own device id and
    /// its own key slots.
    pub fn create_replica(
        path: impl AsRef<Path>,
        vault_id: Uuid,
        vault_key: &SymmetricKey,
        opts: &CreateOptions<'_>,
    ) -> Result<Self, VaultError> {
        Self::create_with_key(path.as_ref(), vault_id, vault_key.clone(), opts)
    }

    fn create_with_key(
        path: &Path,
        vault_id: Uuid,
        vk: SymmetricKey,
        opts: &CreateOptions<'_>,
    ) -> Result<Self, VaultError> {
        let path = path.to_path_buf();
        // Early, before the slots are sealed; `create_file` checks again atomically.
        if path.exists() {
            return Err(VaultError::Invalid(format!(
                "{} already exists",
                path.display()
            )));
        }
        let mut header = Header::new(vault_id);
        // Seal every slot before touching the disk, so bad inputs create nothing.
        for new in opts.all_slots() {
            header
                .slots
                .push(Slot::seal(&vk, vault_id, &new, header.created_at)?);
        }
        check_remaining(&header.slots)?;
        header.reseal(&vk)?;
        // SQLite gives its side files the mode of the database file.
        create_file(&path)?;
        let conn = open_connection(&path)?;
        restrict_permissions(&path)?;
        let mut dev = [0u8; 8];
        random_bytes(&mut dev)?;
        let device = DeviceId(u64::from_le_bytes(dev));
        let header_raw = serde_json::to_string(&header)?;
        conn.execute(
            "INSERT INTO meta (key, value) VALUES ('header', ?1), ('device', ?2)",
            params![header_raw, device.to_string()],
        )?;
        Ok(Self {
            path,
            conn,
            header,
            header_raw,
            clock: Clock::new(device),
            state: Some(Unlocked {
                key: vk,
                docs: HashMap::new(),
            }),
            integrity_issues: Vec::new(),
            batch: None,
        })
    }

    /// Opens an existing vault in the locked state.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, VaultError> {
        let path = path.as_ref().to_path_buf();
        if !path.exists() {
            return Err(VaultError::NotFound(path.display().to_string()));
        }
        // Vaults created by older versions may have readable side files.
        if let Err(e) = restrict_permissions(&path) {
            tracing::warn!(error = %e, "could not restrict the vault file's permissions");
        }
        let conn = open_connection(&path)?;
        let header_raw = read_header_raw(&conn)?;
        let header = parse_header(&header_raw)?;
        let device: String = conn
            .query_row("SELECT value FROM meta WHERE key = 'device'", [], |r| {
                r.get(0)
            })
            .optional()?
            .ok_or_else(|| VaultError::Corrupt("missing device id".into()))?;
        let device = u64::from_str_radix(&device, 16)
            .map_err(|_| VaultError::Corrupt("bad device id".into()))?;
        Ok(Self {
            path,
            conn,
            header,
            header_raw,
            clock: Clock::new(DeviceId(device)),
            state: None,
            integrity_issues: Vec::new(),
            batch: None,
        })
    }

    #[must_use]
    pub fn path(&self) -> &Path {
        &self.path
    }

    #[must_use]
    pub fn vault_id(&self) -> Uuid {
        self.header.vault_id
    }

    #[must_use]
    pub fn device_id(&self) -> DeviceId {
        self.clock.device()
    }

    #[must_use]
    pub fn is_locked(&self) -> bool {
        self.state.is_none()
    }

    /// The key slots of this vault on this device (public data only).
    #[must_use]
    pub fn slots(&self) -> &[Slot] {
        &self.header.slots
    }

    /// The first slot of `kind`, if any.
    #[must_use]
    pub fn slot_of(&self, kind: SlotKind) -> Option<&Slot> {
        self.header.slots.iter().find(|s| s.kind == kind)
    }

    /// Unlocks with the master password (the password-only slot).
    pub fn unlock_with_password(&mut self, password: &[u8]) -> Result<(), VaultError> {
        let id = self
            .slot_of(SlotKind::Password)
            .ok_or(VaultError::NoSuchUnlockMethod)?
            .id;
        self.unlock(id, &SlotSecret::password(password)).map(drop)
    }

    /// Unlocks with slot `slot_id`.
    ///
    /// PIN slots: the failure counter is raised and persisted *before* the attempt and reset
    /// on success; the attempt that reaches [`MAX_PIN_ATTEMPTS`] failures deletes the slot
    /// and returns [`VaultError::SlotWiped`] (the app must then delete the slot's device
    /// secret from the key store). The counter lives in the database, so every handle of
    /// the file counts against the same limit.
    pub fn unlock(
        &mut self,
        slot_id: Uuid,
        secret: &SlotSecret<'_>,
    ) -> Result<UnlockOutcome, VaultError> {
        let (slot, vk) = self.open_slot(slot_id, secret)?;
        self.load(vk)?;
        if slot.kind == SlotKind::Pin {
            self.set_failures(slot_id, 0)?;
        }
        if slot.legacy {
            return self.finish_legacy(&slot, secret);
        }
        Ok(UnlockOutcome::Done)
    }

    /// Loads a key opened with [`OpenedKey`]. The way in must still be there as it was
    /// read (a slot removed or replaced meanwhile does not unlock, nor does a session PIN
    /// changed meanwhile). `secret` is what opened it: a version 1 password slot is re-sealed
    /// with it. An unlocked vault is left as it is if the key is its own.
    pub fn unlock_opened(
        &mut self,
        opened: OpenedKey,
        secret: &SlotSecret<'_>,
    ) -> Result<UnlockOutcome, VaultError> {
        if opened.vault_id != self.header.vault_id {
            return Err(VaultError::NoSuchUnlockMethod);
        }
        self.refresh()?;
        let slot = match opened.source {
            OpenedFrom::Slot(slot) => {
                let current = self.header.slot(slot.id)?;
                if current.blob != slot.blob
                    || current.kind != slot.kind
                    || current.legacy != slot.legacy
                {
                    return Err(VaultError::NoSuchUnlockMethod);
                }
                Some(slot)
            }
            OpenedFrom::Quick { pin_id } => {
                if self
                    .header
                    .quick_pin
                    .as_ref()
                    .is_none_or(|p| p.id != pin_id)
                {
                    return Err(VaultError::NoSuchUnlockMethod);
                }
                None
            }
        };
        if !self.is_locked() {
            self.check_same_key(&opened.key)?;
            return Ok(UnlockOutcome::Done);
        }
        self.load(opened.key)?;
        match slot {
            Some(slot) if slot.legacy => self.finish_legacy(&slot, secret),
            _ => Ok(UnlockOutcome::Done),
        }
    }

    /// Whether `wrap` belongs to the session PIN stored now (as [`Self::unlock_quick`]
    /// checks before it runs Argon2id).
    #[must_use]
    pub fn accepts_quick(&self, wrap: &QuickUnlock) -> bool {
        wrap.matches(self.header.vault_id, self.header.quick_pin.as_ref())
    }

    /// Checks `secret` against slot `slot_id` without unlocking or changing anything, e.g.
    /// to confirm the master password before turning on two-factor unlock. Not available for
    /// PIN slots, whose attempts are counted.
    pub fn verify_slot(&self, slot_id: Uuid, secret: &SlotSecret<'_>) -> Result<(), VaultError> {
        let slot = self.header.slot(slot_id)?;
        if slot.kind == SlotKind::Pin {
            return Err(VaultError::Invalid("PIN slots cannot be verified".into()));
        }
        slot.open(self.header.vault_id, secret).map(drop)
    }

    /// Checks that `secret` opens slot `slot_id`, without unlocking or loading anything: proof
    /// that the user can open the vault, asked before sensitive changes. PIN attempts are
    /// counted (and a PIN slot wiped) as by [`Self::unlock`]; a legacy slot is not re-keyed.
    pub fn prove(&mut self, slot_id: Uuid, secret: &SlotSecret<'_>) -> Result<(), VaultError> {
        let (slot, vk) = self.open_slot(slot_id, secret)?;
        self.check_same_key(&vk)?;
        if slot.kind == SlotKind::Pin {
            self.set_failures(slot_id, 0)?;
        }
        Ok(())
    }

    /// [`Self::prove`] with a recovery code, which is used up. Returns how many are left.
    pub fn prove_with_recovery_code(&mut self, code: &str) -> Result<usize, VaultError> {
        let vk = self.take_recovery_code(code)?;
        self.check_same_key(&vk)?;
        Ok(self.recovery_codes_left())
    }

    /// When unlocked: a slot that opens must give the loaded vault key.
    fn check_same_key(&self, vk: &SymmetricKey) -> Result<(), VaultError> {
        match &self.state {
            Some(s) if s.key.as_bytes() != vk.as_bytes() => Err(VaultError::Authentication),
            _ => Ok(()),
        }
    }

    /// After unlocking through a version 1 wrap: re-wrap what the vault can re-wrap itself
    /// and persist the version 2 header.
    fn finish_legacy(
        &mut self,
        slot: &Slot,
        secret: &SlotSecret<'_>,
    ) -> Result<UnlockOutcome, VaultError> {
        if let (SlotKind::Password, Some(pw), Some(kdf)) = (slot.kind, secret.password, &slot.kdf) {
            // Same cost, fresh salt.
            let kdf = KdfParams::with_cost(kdf.memory_kib, kdf.iterations, kdf.parallelism)?;
            self.replace_slot(slot.id, &NewSlot::password(pw, kdf))?;
            return Ok(UnlockOutcome::Done);
        }
        // Persist the version 2 header.
        self.update_header(|_| Ok(()))?;
        Ok(UnlockOutcome::LegacyAutoUnlock(slot.id))
    }

    /// Opens slot `slot_id` with `secret`, counting the attempt if it is a PIN slot.
    fn open_slot(
        &mut self,
        slot_id: Uuid,
        secret: &SlotSecret<'_>,
    ) -> Result<(Slot, SymmetricKey), VaultError> {
        if self.header.slot(slot_id)?.kind != SlotKind::Pin {
            let slot = self.header.slot(slot_id)?.clone();
            let vk = slot.open(self.header.vault_id, secret)?;
            return Ok((slot, vk));
        }
        // Raise the counter in the database (not in this handle's copy of the header) and
        // decide from the stored value.
        let slot = self.update_header(|h| {
            let pos = h
                .slots
                .iter()
                .position(|s| s.id == slot_id)
                .ok_or(VaultError::NoSuchUnlockMethod)?;
            if h.slots[pos].failures >= MAX_PIN_ATTEMPTS {
                h.slots.remove(pos);
                return Ok(None);
            }
            h.slots[pos].failures += 1;
            Ok(Some(h.slots[pos].clone()))
        })?;
        let slot = slot.ok_or(VaultError::SlotWiped)?;
        match slot.open(self.header.vault_id, secret) {
            Ok(vk) => Ok((slot, vk)),
            Err(VaultError::Authentication) if slot.failures >= MAX_PIN_ATTEMPTS => {
                self.drop_slot(slot_id)?;
                Err(VaultError::SlotWiped)
            }
            Err(e) => Err(e),
        }
    }

    fn set_failures(&mut self, slot_id: Uuid, failures: u32) -> Result<(), VaultError> {
        self.update_header(|h| {
            if let Some(s) = h.slots.iter_mut().find(|s| s.id == slot_id) {
                s.failures = failures;
            }
            Ok(())
        })
    }

    /// Removes a slot without the "last method" check (a PIN slot is never the last one
    /// that can stand alone, see [`SlotKind::can_stand_alone`]). Returns whether it was
    /// still there.
    fn drop_slot(&mut self, slot_id: Uuid) -> Result<bool, VaultError> {
        self.update_header(|h| {
            let before = h.slots.len();
            h.slots.retain(|s| s.id != slot_id);
            Ok(h.slots.len() != before)
        })
    }

    /// Re-reads the header if another handle of the file changed it (e.g. a PIN attempt or a
    /// slot change made through a second [`Vault::open`]).
    pub fn refresh(&mut self) -> Result<(), VaultError> {
        let raw = read_header_raw(&self.conn)?;
        if raw != self.header_raw {
            self.header = parse_header(&raw)?;
            self.header_raw = raw;
        }
        Ok(())
    }

    /// Locks the vault, dropping the vault key and all decrypted records from memory.
    pub fn lock(&mut self) {
        self.state = None;
    }

    fn load(&mut self, key: SymmetricKey) -> Result<(), VaultError> {
        let vault_id = self.header.vault_id;
        let mut docs = HashMap::new();
        let mut stmt = self.conn.prepare("SELECT record, blob FROM docs")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
        })?;
        let mut max_hlc = Hlc::ZERO;
        for row in rows {
            let (record, blob) = row?;
            if record.starts_with("secret:") {
                continue;
            }
            let plain = key.open(doc_aad(vault_id, &record).as_bytes(), &blob)?;
            let doc: Doc = serde_json::from_slice(&plain)?;
            max_hlc = max_hlc.max(doc.latest());
            docs.insert(record, doc);
        }
        drop(stmt);
        self.mark_local_docs(&key, &mut docs)?;
        self.drop_local_ops()?;
        self.clock.observe(max_hlc);
        self.state = Some(Unlocked { key, docs });
        // Check the header as stored now, undo foreign changes and seal it. If that fails,
        // the vault stays locked: callers report the error.
        if let Err(e) = self.update_header_with(true, |_| Ok(())) {
            self.state = None;
            return Err(e);
        }
        Ok(())
    }

    /// Tampering with the header found since this handle was opened (see
    /// [`crate::integrity`]): unlock methods or settings that were added or changed outside
    /// Termwire and have been undone.
    #[must_use]
    pub fn integrity_issues(&self) -> &[String] {
        &self.integrity_issues
    }

    /// Whether a way in was removed or replaced since the vault key was last rotated (see
    /// [`Self::rotate_key`]).
    #[must_use]
    pub fn rotation_suggested(&self) -> bool {
        self.header.rotate_suggested
    }

    fn unlocked(&self) -> Result<&Unlocked, VaultError> {
        self.state.as_ref().ok_or(VaultError::Locked)
    }

    // ----- key slot management ------------------------------------------------------------

    /// Adds a slot (requires the vault to be unlocked). Returns its id.
    pub fn add_slot(&mut self, new: &NewSlot<'_>) -> Result<Uuid, VaultError> {
        let sealed = self.sealer()?.seal(new)?;
        self.add_sealed(sealed)
    }

    /// A [`SlotSealer`] for this vault's key (requires the vault to be unlocked).
    pub fn sealer(&self) -> Result<SlotSealer, VaultError> {
        Ok(SlotSealer {
            vault_id: self.header.vault_id,
            key: self.unlocked()?.key.clone(),
        })
    }

    /// The slot of a sealed slot, if it wraps this vault's key (requires the vault to be
    /// unlocked; the key may have been rotated since it was sealed).
    fn check_sealed(&self, sealed: SealedSlot) -> Result<Slot, VaultError> {
        if sealed.vault_id != self.header.vault_id
            || self.unlocked()?.key.as_bytes() != sealed.key.as_bytes()
        {
            return Err(VaultError::Invalid(
                "the vault key changed while the unlock method was set up".into(),
            ));
        }
        Ok(sealed.slot)
    }

    /// [`Self::add_slot`] with a slot sealed beforehand. Returns its id.
    pub fn add_sealed(&mut self, sealed: SealedSlot) -> Result<Uuid, VaultError> {
        let slot = self.check_sealed(sealed)?;
        let id = slot.id;
        self.update_header(|h| {
            h.slots.push(slot);
            Ok(())
        })?;
        Ok(id)
    }

    /// Replaces slot `slot_id` by `new` in one header write (change the password or PIN,
    /// turn two-factor unlock on or off). Returns the new slot's id.
    pub fn replace_slot(&mut self, slot_id: Uuid, new: &NewSlot<'_>) -> Result<Uuid, VaultError> {
        let sealed = self.sealer()?.seal(new)?;
        self.replace_sealed(slot_id, sealed)
    }

    /// [`Self::replace_slot`] with a slot sealed beforehand. Returns its id.
    pub fn replace_sealed(
        &mut self,
        slot_id: Uuid,
        sealed: SealedSlot,
    ) -> Result<Uuid, VaultError> {
        let slot = self.check_sealed(sealed)?;
        let id = slot.id;
        self.update_header(|h| {
            let before = h.slots.clone();
            let pos = h
                .slots
                .iter()
                .position(|s| s.id == slot_id)
                .ok_or(VaultError::NoSuchUnlockMethod)?;
            h.rotate_suggested |= revokes(&h.slots[pos]);
            h.slots[pos] = slot;
            check_change(&before, &h.slots)
        })?;
        Ok(id)
    }

    /// Removes slot `slot_id`. At least one slot that can stand alone must remain.
    pub fn remove_slot(&mut self, slot_id: Uuid) -> Result<Slot, VaultError> {
        self.unlocked()?;
        self.update_header(|h| {
            let before = h.slots.clone();
            let removed = h.slot(slot_id)?.clone();
            h.slots.retain(|s| s.id != slot_id);
            check_change(&before, &h.slots)?;
            h.rotate_suggested |= revokes(&removed);
            Ok(removed)
        })
    }

    /// Replaces the vault's recovery codes by a fresh set of [`crate::RECOVERY_CODE_COUNT`]
    /// and returns them, formatted for display. They are not stored anywhere else: the user
    /// has to write them down now.
    pub fn new_recovery_codes(&mut self) -> Result<Vec<Zeroizing<String>>, VaultError> {
        let vault_id = self.header.vault_id;
        let key = &self.unlocked()?.key;
        let mut slots = Vec::with_capacity(crate::RECOVERY_CODE_COUNT);
        let mut codes = Vec::with_capacity(crate::RECOVERY_CODE_COUNT);
        for _ in 0..crate::RECOVERY_CODE_COUNT {
            let code = crate::recovery::generate_code()?;
            let factor = crate::recovery::normalize_code(&code)
                .ok_or_else(|| VaultError::Crypto("generated an invalid recovery code".into()))?;
            let new = NewSlot {
                kind: SlotKind::RecoveryCode,
                label: String::new(),
                meta: Value::Null,
                kdf: None,
                secret: SlotSecret::factor(factor.as_bytes()),
            };
            slots.push(Slot::seal(key, vault_id, &new, now_ms())?);
            codes.push(code);
        }
        self.update_header(|h| {
            h.rotate_suggested |= revokes_recovery_codes(&h.slots);
            h.slots.retain(|s| s.kind != SlotKind::RecoveryCode);
            h.slots.extend(slots);
            Ok(())
        })?;
        Ok(codes)
    }

    /// Removes every recovery code (requires the vault to be unlocked).
    pub fn remove_recovery_codes(&mut self) -> Result<(), VaultError> {
        self.unlocked()?;
        self.update_header(|h| {
            h.rotate_suggested |= revokes_recovery_codes(&h.slots);
            h.slots.retain(|s| s.kind != SlotKind::RecoveryCode);
            Ok(())
        })
    }

    /// Unlocks with a recovery code and deletes it, so it works only once. The code's slot is
    /// deleted (and the header written) before the vault is loaded: a failure afterwards costs
    /// the code rather than leaving it usable again. Returns how many codes are left.
    pub fn unlock_with_recovery_code(&mut self, code: &str) -> Result<usize, VaultError> {
        let vk = self.take_recovery_code(code)?;
        self.load(vk)?;
        Ok(self.recovery_codes_left())
    }

    fn recovery_codes_left(&self) -> usize {
        self.header
            .slots
            .iter()
            .filter(|s| s.kind == SlotKind::RecoveryCode)
            .count()
    }

    /// Finds the recovery slot that `code` opens and deletes it. Returns the vault key.
    fn take_recovery_code(&mut self, code: &str) -> Result<SymmetricKey, VaultError> {
        let factor = crate::recovery::normalize_code(code).ok_or(VaultError::Authentication)?;
        let secret = SlotSecret::factor(factor.as_bytes());
        let vault_id = self.header.vault_id;
        let candidates: Vec<Slot> = self
            .header
            .slots
            .iter()
            .filter(|s| s.kind == SlotKind::RecoveryCode)
            .cloned()
            .collect();
        for slot in candidates {
            match slot.open(vault_id, &secret) {
                Ok(vk) => {
                    // Used up through another handle in the meantime.
                    if !self.drop_slot(slot.id)? {
                        return Err(VaultError::Authentication);
                    }
                    return Ok(vk);
                }
                Err(VaultError::Authentication) => {}
                Err(e) => return Err(e),
            }
        }
        Err(VaultError::Authentication)
    }

    /// Sets or replaces the master password (the password-only slot).
    pub fn set_password(&mut self, password: &[u8], kdf: KdfParams) -> Result<(), VaultError> {
        let sealed = self.sealer()?.seal(&NewSlot::password(password, kdf))?;
        self.set_password_sealed(sealed)
    }

    /// [`Self::set_password`] with a password slot sealed beforehand.
    pub fn set_password_sealed(&mut self, sealed: SealedSlot) -> Result<(), VaultError> {
        if sealed.slot.kind != SlotKind::Password {
            return Err(VaultError::Invalid("not a password slot".into()));
        }
        match self.slot_of(SlotKind::Password).map(|s| s.id) {
            Some(id) => self.replace_sealed(id, sealed).map(drop),
            None => self.add_sealed(sealed).map(drop),
        }
    }

    // ----- session-bound quick unlock ----------------------------------------------------

    /// Whether PIN and device unlock (Windows Hello, Touch ID, the key store) are tied to the
    /// app's session on this device: after the app starts, the vault must first be opened
    /// with another method (the app enforces this), and a PIN is a session PIN
    /// ([`crate::quick`]) rather than a [`SlotKind::Pin`] slot. On unless turned off.
    #[must_use]
    pub fn session_bound(&self) -> bool {
        self.header.session_bound.unwrap_or(true)
    }

    /// Turns [`Self::session_bound`] on or off (requires the vault to be unlocked). The caller
    /// removes the PIN of the other kind.
    pub fn set_session_bound(&mut self, on: bool) -> Result<(), VaultError> {
        self.unlocked()?;
        self.update_header(|h| {
            h.session_bound = Some(on);
            Ok(())
        })
    }

    /// Whether a session PIN is set up.
    #[must_use]
    pub fn has_quick_pin(&self) -> bool {
        self.header.quick_pin.is_some()
    }

    /// Sets or replaces the session PIN (requires the vault to be unlocked) and returns the
    /// in-memory wrap that opens the vault with it until the process ends.
    pub fn set_quick_pin(&mut self, pin: &[u8], kdf: KdfParams) -> Result<QuickUnlock, VaultError> {
        let vault_id = self.header.vault_id;
        let vk = self.unlocked()?.key.clone();
        let (quick, p) = QuickPin::seal(&vk, vault_id, pin, kdf, now_ms())?;
        let wrap = QuickUnlock::wrap(&vk, vault_id, &quick, &p)?;
        self.update_header(|h| {
            h.quick_pin = Some(quick);
            Ok(())
        })?;
        Ok(wrap)
    }

    /// Removes the session PIN (requires the vault to be unlocked). Returns whether there
    /// was one.
    pub fn remove_quick_pin(&mut self) -> Result<bool, VaultError> {
        self.unlocked()?;
        self.update_header(|h| Ok(h.quick_pin.take().is_some()))
    }

    /// The in-memory wrap for the session PIN, if one is set up (requires the vault to be
    /// unlocked). The app asks for it after every unlock and keeps it until it exits.
    pub fn quick_unlock(&self) -> Result<Option<QuickUnlock>, VaultError> {
        let vault_id = self.header.vault_id;
        let vk = &self.unlocked()?.key;
        let Some(pin) = &self.header.quick_pin else {
            return Ok(None);
        };
        let p = pin.open(vk, vault_id)?;
        QuickUnlock::wrap(vk, vault_id, pin, &p).map(Some)
    }

    /// Opens the vault key of `wrap` with the session `pin`, checking that the wrap belongs to
    /// the session PIN stored now (not one that was changed or removed since).
    fn open_quick(&self, wrap: &QuickUnlock, pin: &[u8]) -> Result<SymmetricKey, VaultError> {
        if !wrap.matches(self.header.vault_id, self.header.quick_pin.as_ref()) {
            return Err(VaultError::NoSuchUnlockMethod);
        }
        wrap.open(pin)
    }

    /// Unlocks with the session PIN through its in-memory wrap. The app counts attempts.
    pub fn unlock_quick(&mut self, wrap: &QuickUnlock, pin: &[u8]) -> Result<(), VaultError> {
        let vk = self.open_quick(wrap, pin)?;
        self.load(vk)
    }

    /// [`Self::prove`] with the session PIN.
    pub fn prove_quick(&self, wrap: &QuickUnlock, pin: &[u8]) -> Result<(), VaultError> {
        let vk = self.open_quick(wrap, pin)?;
        self.check_same_key(&vk)
    }

    /// Removes the master password slot.
    pub fn remove_password(&mut self) -> Result<(), VaultError> {
        let id = self
            .slot_of(SlotKind::Password)
            .ok_or(VaultError::NoSuchUnlockMethod)?
            .id;
        self.remove_slot(id).map(drop)
    }

    /// Changes the header with `f` in one write transaction. `f` sees the header as stored
    /// now (re-read if another handle changed it), so changes made elsewhere are neither
    /// lost nor undone. Nothing is written if `f` fails.
    fn update_header<R>(
        &mut self,
        f: impl FnOnce(&mut Header) -> Result<R, VaultError>,
    ) -> Result<R, VaultError> {
        self.update_header_with(false, f)
    }

    /// [`Self::update_header`]. While the vault is unlocked, a header that another handle
    /// changed (or any header, with `verify`) is checked against its integrity record first,
    /// and the record is renewed afterwards.
    fn update_header_with<R>(
        &mut self,
        verify: bool,
        f: impl FnOnce(&mut Header) -> Result<R, VaultError>,
    ) -> Result<R, VaultError> {
        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let raw = read_header_raw(&tx)?;
        // Not re-parsed when unchanged: a version 1 header gets fresh legacy slot ids on every
        // parse.
        let current = if raw == self.header_raw {
            self.header.clone()
        } else {
            parse_header(&raw)?
        };
        let mut header = current.clone();
        let vk = self.state.as_ref().map(|s| s.key.clone());
        if let Some(vk) = &vk
            && (verify || raw != self.header_raw)
        {
            for issue in header.sanitize(vk)? {
                tracing::warn!(%issue, "vault header integrity");
                if !self.integrity_issues.contains(&issue) {
                    self.integrity_issues.push(issue);
                }
            }
        }
        let out = match f(&mut header).and_then(|out| {
            if let Some(vk) = &vk {
                header.reseal(vk)?;
            }
            Ok(out)
        }) {
            Ok(out) => out,
            Err(e) => {
                drop(tx);
                self.header = current;
                self.header_raw = raw;
                return Err(e);
            }
        };
        let new_raw = serde_json::to_string(&header)?;
        if new_raw != raw {
            tx.execute(
                "UPDATE meta SET value = ?1 WHERE key = 'header'",
                params![new_raw],
            )?;
        }
        tx.commit()?;
        self.header = header;
        self.header_raw = new_raw;
        Ok(out)
    }

    // ----- key rotation -----------------------------------------------------------------

    /// Rotates the vault key: re-encrypts every record and op under a fresh random key and a
    /// new vault id (`new_vault_id`), in one transaction. Anyone who held the old key — an
    /// old slot together with its secret (a removed password, security key or recovery code),
    /// a former paired device, an export and its passphrase — can no longer decrypt the
    /// vault's data from now on.
    ///
    /// The new header has the slots `keep` (sealed with the new key), a fresh set of recovery
    /// codes if `recovery_codes`, the session PIN and the settings; every old slot is returned
    /// in [`Rotated::removed`] so the app can delete what they keep outside the file (key-store
    /// entries, TPM, Windows Hello and Secure Enclave keys). Records for which `drop_record`
    /// returns `true` are deleted with their ops (e.g. per-device sync state of the old id).
    /// All ops count as this device's again, so they are uploaded under the new id.
    ///
    /// Other devices of the vault keep the old key and id: they have to be paired again.
    pub fn rotate_key(
        &mut self,
        new_vault_id: Uuid,
        keep: &[NewSlot<'_>],
        recovery_codes: bool,
        drop_record: &dyn Fn(&str) -> bool,
    ) -> Result<Rotated, VaultError> {
        let old_vk = self.unlocked()?.key.clone();
        let old_id = self.header.vault_id;
        if new_vault_id == old_id {
            return Err(VaultError::Invalid("the new vault id must differ".into()));
        }
        let new_vk = SymmetricKey::generate()?;
        let now = now_ms();

        let tx = Transaction::new_unchecked(&self.conn, TransactionBehavior::Immediate)?;
        let mut stored = parse_header(&read_header_raw(&tx)?)?;
        for issue in stored.sanitize(&old_vk)? {
            if !self.integrity_issues.contains(&issue) {
                self.integrity_issues.push(issue);
            }
        }
        let mut header = Header::new(new_vault_id);
        header.created_at = stored.created_at;
        header.session_bound = stored.session_bound;
        for new in keep {
            header
                .slots
                .push(Slot::seal(&new_vk, new_vault_id, new, now)?);
        }
        let mut codes = Vec::new();
        if recovery_codes {
            for _ in 0..crate::RECOVERY_CODE_COUNT {
                let code = crate::recovery::generate_code()?;
                let factor = crate::recovery::normalize_code(&code).ok_or_else(|| {
                    VaultError::Crypto("generated an invalid recovery code".into())
                })?;
                let new = NewSlot {
                    kind: SlotKind::RecoveryCode,
                    label: String::new(),
                    meta: Value::Null,
                    kdf: None,
                    secret: SlotSecret::factor(factor.as_bytes()),
                };
                header
                    .slots
                    .push(Slot::seal(&new_vk, new_vault_id, &new, now)?);
                codes.push(code);
            }
        }
        check_remaining(&header.slots)?;
        if let Some(pin) = &stored.quick_pin {
            header.quick_pin = Some(pin.reseal(&old_vk, old_id, &new_vk, new_vault_id)?);
        }
        header.reseal(&new_vk)?;

        // Ops: re-sealed under the new key and id, or dropped with their record.
        let ops: Vec<(i64, String, Vec<u8>)> = {
            let mut stmt = tx.prepare("SELECT seq, id, blob FROM ops")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        for (seq, id, blob) in ops {
            let op_id = Uuid::parse_str(&id).map_err(|_| VaultError::Corrupt("op id".into()))?;
            let plain = old_vk.open(op_aad(old_id, op_id).as_bytes(), &blob)?;
            let op: Op = serde_json::from_slice(&plain)?;
            if drop_record(&op.record) {
                tx.execute("DELETE FROM ops WHERE seq = ?1", [seq])?;
            } else {
                let blob = new_vk.seal(op_aad(new_vault_id, op_id).as_bytes(), &plain)?;
                tx.execute(
                    "UPDATE ops SET blob = ?1, remote = 0 WHERE seq = ?2",
                    params![blob, seq],
                )?;
            }
        }
        // Documents.
        let docs: Vec<(String, Vec<u8>)> = {
            let mut stmt = tx.prepare("SELECT record, blob FROM docs")?;
            let rows = stmt.query_map([], |r| Ok((r.get(0)?, r.get(1)?)))?;
            rows.collect::<Result<_, _>>()?
        };
        let mut dropped = Vec::new();
        for (record, blob) in docs {
            if drop_record(&record) {
                tx.execute("DELETE FROM docs WHERE record = ?1", [&record])?;
                dropped.push(record);
                continue;
            }
            let plain = old_vk.open(doc_aad(old_id, &record).as_bytes(), &blob)?;
            let blob = new_vk.seal(doc_aad(new_vault_id, &record).as_bytes(), &plain)?;
            tx.execute(
                "UPDATE docs SET blob = ?1 WHERE record = ?2",
                params![blob, record],
            )?;
        }
        let header_raw = serde_json::to_string(&header)?;
        tx.execute(
            "UPDATE meta SET value = ?1 WHERE key = 'header'",
            params![header_raw],
        )?;
        tx.commit()?;
        // Move the old ciphertexts out of the write-ahead log (`secure_delete` already wipes
        // freed pages in the file itself).
        if let Err(e) = self.conn.execute_batch("PRAGMA wal_checkpoint(TRUNCATE);") {
            tracing::warn!(error = %e, "could not checkpoint the vault after rotating its key");
        }

        self.header = header;
        self.header_raw = header_raw;
        if let Some(state) = self.state.as_mut() {
            state.key = new_vk;
            for record in &dropped {
                state.docs.remove(record);
            }
        }
        Ok(Rotated {
            old_vault_id: old_id,
            removed: stored.slots,
            recovery_codes: codes,
        })
    }

    /// Derives a purpose-specific 256-bit subkey from the vault key with HKDF-SHA256
    /// (e.g. `"session-log"`). Subkeys never decrypt vault records.
    pub fn derive_subkey(&self, purpose: &str) -> Result<SymmetricKey, VaultError> {
        if purpose.is_empty() || purpose.starts_with("termwire/") {
            return Err(VaultError::Invalid("invalid subkey purpose".into()));
        }
        let vk = &self.unlocked()?.key;
        let hk =
            hkdf::Hkdf::<sha2::Sha256>::new(Some(self.header.vault_id.as_bytes()), vk.as_bytes());
        let mut subkey = SymmetricKey::zeroed();
        hk.expand(
            format!("termwire/subkey/v1|{purpose}").as_bytes(),
            subkey.as_mut_bytes(),
        )
        .map_err(|_| VaultError::Crypto("hkdf expand".into()))?;
        Ok(subkey)
    }

    /// Exports the vault key wrapped with `transfer_key` for device pairing and backups.
    /// (Same format as version 1 "device" wraps, so existing backups stay readable.)
    pub fn export_wrapped_key(&self, transfer_key: &SymmetricKey) -> Result<String, VaultError> {
        let vk = &self.unlocked()?.key;
        let blob = transfer_key.seal(
            legacy_aad("device", self.header.vault_id).as_bytes(),
            vk.as_bytes(),
        )?;
        Ok(B64.encode(blob))
    }

    // ----- typed entity access ------------------------------------------------------------

    /// Inserts or updates an entity. Returns `true` if anything changed.
    pub fn put<T: Entity>(&mut self, entity: &T) -> Result<bool, VaultError> {
        entity.check()?;
        let record = format!("{}:{}", T::KIND, entity.record_id());
        let value = serde_json::to_value(entity)?;
        if !value.is_object() {
            return Err(VaultError::Invalid(
                "entities must serialize to objects".into(),
            ));
        }
        self.write_value(T::KIND, &record, &value, entity.device_local())
    }

    /// Gets an entity by id.
    pub fn get<T: Entity>(&self, id: &str) -> Result<Option<T>, VaultError> {
        let record = format!("{}:{id}", T::KIND);
        let state = self.unlocked()?;
        match state.docs.get(&record).and_then(Doc::to_value) {
            Some(v) => Ok(Some(serde_json::from_value(v)?)),
            None => Ok(None),
        }
    }

    /// Lists all live entities of a kind. Records that fail to decode (e.g. created by a newer
    /// app version) are skipped and logged rather than failing the whole listing.
    pub fn list<T: Entity>(&self) -> Result<Vec<T>, VaultError> {
        let prefix = format!("{}:", T::KIND);
        let state = self.unlocked()?;
        let mut out = Vec::new();
        for (record, doc) in &state.docs {
            if !record.starts_with(&prefix) {
                continue;
            }
            if let Some(v) = doc.to_value() {
                match serde_json::from_value::<T>(v) {
                    Ok(e) => out.push(e),
                    Err(e) => tracing::warn!(record, error = %e, "skipping undecodable record"),
                }
            }
        }
        Ok(out)
    }

    /// Deletes an entity. Returns `true` if it existed.
    pub fn delete<T: Entity>(&mut self, id: &str) -> Result<bool, VaultError> {
        let record = format!("{}:{id}", T::KIND);
        self.delete_record(T::KIND, &record)
    }

    /// Runs `f` with every entity, settings and secret write it makes in one database
    /// transaction (e.g. an import of many records: one commit instead of one per record).
    /// If `f` fails, nothing it wrote is kept. Other changes (unlock methods, sync) are not
    /// allowed inside. A batch inside a batch is part of the outer one.
    pub fn batch<R, E: From<VaultError>>(
        &mut self,
        f: impl FnOnce(&mut Self) -> Result<R, E>,
    ) -> Result<R, E> {
        self.unlocked()?;
        if self.batch.is_some() {
            return f(self);
        }
        self.conn
            .execute_batch("BEGIN IMMEDIATE")
            .map_err(VaultError::from)?;
        self.batch = Some(Batch::default());
        let out = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(self)));
        let Batch { undo, failed } = self.batch.take().unwrap_or_default();
        let committed = match (&out, failed) {
            (Ok(Ok(_)), Some(why)) => Err(VaultError::BatchFailed(why)),
            (Ok(Ok(_)), None) => self.conn.execute_batch("COMMIT").map_err(VaultError::from),
            _ => Err(VaultError::Invalid("the batch failed".into())),
        };
        if let Err(e) = committed {
            if !self.conn.is_autocommit() {
                let _ = self.conn.execute_batch("ROLLBACK");
            }
            // Nothing of the batch is in the file (no write follows a failed one, see
            // `persist`), so the cache goes back to what it was.
            if let Some(state) = self.state.as_mut() {
                for (record, doc) in undo {
                    match doc {
                        Some(d) => state.docs.insert(record, d),
                        None => state.docs.remove(&record),
                    };
                }
            }
            match out {
                Ok(Ok(_)) => return Err(e.into()),
                Ok(Err(e)) => return Err(e),
                Err(panic) => std::panic::resume_unwind(panic),
            }
        }
        match out {
            Ok(r) => r,
            Err(panic) => std::panic::resume_unwind(panic),
        }
    }

    // ----- settings -----------------------------------------------------------------------

    /// Stores a settings document (an arbitrary JSON object) under `name`.
    pub fn put_settings(
        &mut self,
        name: &str,
        value: &Value,
        local: bool,
    ) -> Result<bool, VaultError> {
        if !value.is_object() {
            return Err(VaultError::Invalid("settings must be an object".into()));
        }
        let record = format!("{SETTINGS_KIND}:{name}");
        self.write_value(SETTINGS_KIND, &record, value, local)
    }

    /// Deletes a settings document. Returns `true` if there was one.
    pub fn delete_settings(&mut self, name: &str) -> Result<bool, VaultError> {
        let record = format!("{SETTINGS_KIND}:{name}");
        self.delete_record(SETTINGS_KIND, &record)
    }

    /// The names of the settings documents that start with `prefix` (deleted ones left out).
    pub fn settings_names(&self, prefix: &str) -> Result<Vec<String>, VaultError> {
        let start = format!("{SETTINGS_KIND}:{prefix}");
        let mut names: Vec<String> = self
            .unlocked()?
            .docs
            .iter()
            .filter(|(record, doc)| record.starts_with(&start) && !doc.is_deleted())
            .filter_map(|(record, _)| record.strip_prefix(SETTINGS_KIND)?.strip_prefix(':'))
            .map(str::to_owned)
            .collect();
        names.sort_unstable();
        Ok(names)
    }

    /// Reads a settings document.
    pub fn get_settings(&self, name: &str) -> Result<Option<Value>, VaultError> {
        let record = format!("{SETTINGS_KIND}:{name}");
        Ok(self.unlocked()?.docs.get(&record).and_then(Doc::to_value))
    }

    /// Reads a settings document stored for this device only (with `local`): one that synced
    /// from another device under the same name is not returned.
    pub fn get_device_settings(&self, name: &str) -> Result<Option<Value>, VaultError> {
        let record = format!("{SETTINGS_KIND}:{name}");
        Ok(self
            .unlocked()?
            .docs
            .get(&record)
            .filter(|d| d.local)
            .and_then(Doc::to_value))
    }

    // ----- secrets ------------------------------------------------------------------------

    /// Stores a secret blob (password, private key, token). Secrets are decrypted only on
    /// demand and never cached in memory.
    pub fn put_secret(&mut self, secret: &[u8], local_only: bool) -> Result<SecretRef, VaultError> {
        let id = SecretRef::new();
        self.update_secret(id, secret, local_only)?;
        Ok(id)
    }

    /// Replaces the value of an existing (or new) secret id.
    pub fn update_secret(
        &mut self,
        id: SecretRef,
        secret: &[u8],
        local_only: bool,
    ) -> Result<(), VaultError> {
        let record = format!("{SECRET_KIND}:{id}");
        let value = serde_json::json!({ "v": B64.encode(secret) });
        let old = self.read_doc(&record)?.filter(|d| d.local || !local_only);
        let hlc = self
            .clock
            .tick_after(old.as_ref().map_or(Hlc::ZERO, Doc::latest));
        let mut doc = old.unwrap_or_else(|| Doc::new(SECRET_KIND));
        doc.local = local_only;
        let change = Change::Set {
            path: "/v".into(),
            value: value["v"].clone(),
        };
        doc.apply(hlc, &change);
        let op = Op {
            id: Uuid::now_v7(),
            hlc,
            record: record.clone(),
            kind: SECRET_KIND.into(),
            change,
        };
        self.persist(&[op], &record, doc, local_only, false)?;
        Ok(())
    }

    /// Reads a secret. The returned buffer is zeroized on drop.
    pub fn get_secret(&self, id: SecretRef) -> Result<Zeroizing<Vec<u8>>, VaultError> {
        let record = format!("{SECRET_KIND}:{id}");
        let doc = self
            .read_doc(&record)?
            .ok_or_else(|| VaultError::NotFound(format!("secret {id}")))?;
        let value = doc
            .to_value()
            .ok_or_else(|| VaultError::NotFound(format!("secret {id}")))?;
        let encoded = value
            .get("v")
            .and_then(Value::as_str)
            .ok_or_else(|| VaultError::Corrupt("secret without value".into()))?;
        let bytes = B64
            .decode(encoded)
            .map_err(|_| VaultError::Corrupt("secret encoding".into()))?;
        Ok(Zeroizing::new(bytes))
    }

    /// Deletes a secret.
    pub fn delete_secret(&mut self, id: SecretRef) -> Result<bool, VaultError> {
        let record = format!("{SECRET_KIND}:{id}");
        self.delete_record(SECRET_KIND, &record)
    }

    // ----- replication --------------------------------------------------------------------

    /// Returns locally created, syncable ops with `seq > cursor`, and the new cursor.
    pub fn local_ops_since(&self, cursor: i64) -> Result<(Vec<SealedOp>, i64), VaultError> {
        self.unlocked()?;
        let mut stmt = self.conn.prepare(
            "SELECT seq, id, blob FROM ops WHERE seq > ?1 AND local = 0 AND remote = 0 ORDER BY seq",
        )?;
        let mut max = cursor;
        let mut out = Vec::new();
        let rows = stmt.query_map([cursor], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, Vec<u8>>(2)?,
            ))
        })?;
        for row in rows {
            let (seq, id, blob) = row?;
            max = max.max(seq);
            let id = Uuid::parse_str(&id).map_err(|_| VaultError::Corrupt("op id".into()))?;
            out.push(SealedOp { id, blob });
        }
        Ok((out, max))
    }

    /// All syncable ops (local and remote) — used for full snapshots / encrypted exports.
    pub fn all_syncable_ops(&self) -> Result<Vec<SealedOp>, VaultError> {
        self.unlocked()?;
        let mut stmt = self
            .conn
            .prepare("SELECT id, blob FROM ops WHERE local = 0 ORDER BY seq")?;
        let rows = stmt.query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
        })?;
        let mut out = Vec::new();
        for row in rows {
            let (id, blob) = row?;
            let id = Uuid::parse_str(&id).map_err(|_| VaultError::Corrupt("op id".into()))?;
            out.push(SealedOp { id, blob });
        }
        Ok(out)
    }

    /// Applies ops received from another device. Unknown or duplicate ops are ignored; ops that
    /// fail authentication abort the import (the backend may be hostile), and so do ops dated
    /// more than [`crate::hlc::MAX_SKEW_MS`] in the future (a broken clock would otherwise win
    /// every later conflict). The sync engine retries a rejected segment on the next run.
    pub fn apply_remote(&mut self, ops: &[SealedOp]) -> Result<Vec<ChangeEvent>, VaultError> {
        let vault_id = self.header.vault_id;
        let key = self.unlocked()?.key.clone();
        let mut decoded = Vec::with_capacity(ops.len());
        let mut seen = std::collections::HashSet::with_capacity(ops.len());
        {
            let mut exists = self
                .conn
                .prepare_cached("SELECT EXISTS(SELECT 1 FROM ops WHERE id = ?1)")?;
            for sealed in ops {
                // The same op twice in one batch is applied once.
                if !seen.insert(sealed.id)
                    || exists.query_row([sealed.id.to_string()], |r| r.get(0))?
                {
                    continue;
                }
                let plain = key.open(op_aad(vault_id, sealed.id).as_bytes(), &sealed.blob)?;
                let op: Op = serde_json::from_slice(&plain)?;
                if op.id != sealed.id {
                    return Err(VaultError::Corrupt("op id mismatch".into()));
                }
                if self.clock.is_too_far_ahead(op.hlc) {
                    return Err(VaultError::Corrupt(format!(
                        "op {} is dated too far in the future",
                        op.id
                    )));
                }
                decoded.push((sealed, op));
            }
        }
        // Every op is applied to its record's document in memory; each document is then
        // sealed and written once, however many ops it got.
        let mut events = Vec::new();
        let mut touched: Vec<(String, Doc)> = Vec::new();
        let mut index: HashMap<String, usize> = HashMap::new();
        let tx = self.conn.unchecked_transaction()?;
        {
            let mut insert_op = tx.prepare_cached(
                "INSERT INTO ops (id, local, remote, blob) VALUES (?1, 0, 1, ?2)",
            )?;
            for (sealed, op) in decoded {
                self.clock.observe(op.hlc);
                let i = if let Some(i) = index.get(&op.record) {
                    *i
                } else {
                    let cached = self.state.as_ref().and_then(|s| s.docs.get(&op.record));
                    let doc = if let Some(d) = cached {
                        d.clone()
                    } else {
                        read_doc_raw(&tx, &key, vault_id, &op.record)?
                            .unwrap_or_else(|| Doc::new(op.kind.clone()))
                    };
                    index.insert(op.record.clone(), touched.len());
                    touched.push((op.record.clone(), doc));
                    touched.len() - 1
                };
                insert_op.execute(params![sealed.id.to_string(), sealed.blob])?;
                let doc = &mut touched[i].1;
                // This device's own records (its sync targets and state, consent lists, local
                // secrets) are never synced, so no other device may write them.
                if doc.local {
                    continue;
                }
                let before = doc.to_value();
                doc.apply(op.hlc, &op.change);
                let after = doc.to_value();
                if before != after {
                    events.push(ChangeEvent {
                        kind: doc.kind.clone(),
                        record: op.record.clone(),
                        deleted: after.is_none(),
                    });
                }
            }
            let mut write_doc = tx.prepare_cached(UPSERT_DOC)?;
            for (record, doc) in &touched {
                if doc.local {
                    continue;
                }
                let blob = key.seal(
                    doc_aad(vault_id, record).as_bytes(),
                    &serde_json::to_vec(doc)?,
                )?;
                write_doc.execute(params![record, blob])?;
            }
        }
        tx.commit()?;
        if let Some(state) = self.state.as_mut() {
            for (record, doc) in touched {
                if !doc.local && !record.starts_with("secret:") {
                    state.docs.insert(record, doc);
                }
            }
        }
        Ok(events)
    }

    /// Makes the vault file look as if written before [`Doc::local`] existed: the records of
    /// this device's own are known by their operations (kept then, see [`Self::persist`]).
    #[cfg(test)]
    pub(crate) fn forget_local_flags(&mut self) -> Result<(), VaultError> {
        let vault_id = self.header.vault_id;
        let key = self.unlocked()?.key.clone();
        let records: Vec<String> = {
            let mut stmt = self.conn.prepare("SELECT record FROM docs")?;
            let rows = stmt.query_map([], |r| r.get(0))?;
            rows.collect::<Result<_, _>>()?
        };
        for record in records {
            let Some(mut doc) = read_doc_raw(&self.conn, &key, vault_id, &record)? else {
                continue;
            };
            if doc.local {
                let op = Op {
                    id: Uuid::now_v7(),
                    hlc: doc.latest(),
                    record: record.clone(),
                    kind: doc.kind.clone(),
                    change: Change::Delete,
                };
                let blob = key.seal(
                    op_aad(vault_id, op.id).as_bytes(),
                    &serde_json::to_vec(&op)?,
                )?;
                self.conn.execute(
                    "INSERT INTO ops (id, local, remote, blob) VALUES (?1, 1, 0, ?2)",
                    params![op.id.to_string(), blob],
                )?;
            }
            doc.local = false;
            let blob = key.seal(
                doc_aad(vault_id, &record).as_bytes(),
                &serde_json::to_vec(&doc)?,
            )?;
            self.conn.execute(
                "UPDATE docs SET blob = ?1 WHERE record = ?2",
                params![blob, record],
            )?;
        }
        self.conn.execute(
            "DELETE FROM meta WHERE key IN ('localDocs', 'localOpsDropped')",
            [],
        )?;
        Ok(())
    }

    // ----- internals ----------------------------------------------------------------------

    /// Once per vault file: flags the records last written for this device only as local
    /// (documents written before [`Doc::local`] existed carry no flag; their operations do).
    fn mark_local_docs(
        &self,
        key: &SymmetricKey,
        docs: &mut HashMap<String, Doc>,
    ) -> Result<(), VaultError> {
        const DONE: &str = "localDocs";
        let done: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM meta WHERE key = ?1)",
            [DONE],
            |r| r.get(0),
        )?;
        if done {
            return Ok(());
        }
        let vault_id = self.header.vault_id;
        let mut latest: HashMap<String, Hlc> = HashMap::new();
        {
            let mut stmt = self
                .conn
                .prepare("SELECT id, blob FROM ops WHERE local = 1")?;
            let rows = stmt.query_map([], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, Vec<u8>>(1)?))
            })?;
            for row in rows {
                let (id, blob) = row?;
                let id = Uuid::parse_str(&id).map_err(|e| VaultError::Corrupt(e.to_string()))?;
                let op: Op =
                    serde_json::from_slice(&key.open(op_aad(vault_id, id).as_bytes(), &blob)?)?;
                let hlc = latest.entry(op.record).or_insert(Hlc::ZERO);
                *hlc = (*hlc).max(op.hlc);
            }
        }
        let tx = self.conn.unchecked_transaction()?;
        for (record, hlc) in latest {
            let cached = docs.get_mut(&record);
            let mut raw = None;
            let doc = match cached {
                Some(d) => d,
                None => match read_doc_raw(&tx, key, vault_id, &record)? {
                    Some(d) => raw.insert(d),
                    None => continue,
                },
            };
            // Written later by another device, or synced since: not this device's own.
            if doc.local || doc.latest() > hlc {
                continue;
            }
            doc.local = true;
            let blob = key.seal(
                doc_aad(vault_id, &record).as_bytes(),
                &serde_json::to_vec(&*doc)?,
            )?;
            tx.execute(
                "UPDATE docs SET blob = ?1 WHERE record = ?2",
                params![blob, record],
            )?;
        }
        tx.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [DONE])?;
        tx.commit()?;
        Ok(())
    }

    /// Once per vault file, after [`Self::mark_local_docs`] (the last to read them): removes
    /// the operations that earlier versions kept of this device's own records (see
    /// [`Self::persist`]). With `secure_delete`, what they held is overwritten.
    fn drop_local_ops(&self) -> Result<(), VaultError> {
        const DONE: &str = "localOpsDropped";
        let done: bool = self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM meta WHERE key = ?1)",
            [DONE],
            |r| r.get(0),
        )?;
        if done {
            return Ok(());
        }
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM ops WHERE local = 1", [])?;
        tx.execute("INSERT INTO meta (key, value) VALUES (?1, '1')", [DONE])?;
        tx.commit()?;
        Ok(())
    }

    fn read_doc(&self, record: &str) -> Result<Option<Doc>, VaultError> {
        let state = self.unlocked()?;
        if let Some(d) = state.docs.get(record) {
            return Ok(Some(d.clone()));
        }
        read_doc_raw(&self.conn, &state.key, self.header.vault_id, record)
    }

    fn write_value(
        &mut self,
        kind: &str,
        record: &str,
        value: &Value,
        local: bool,
    ) -> Result<bool, VaultError> {
        // A record kept on this device does not build on what other devices synced to it.
        let old = self.read_doc(record)?.filter(|d| d.local || !local);
        let old_value = old.as_ref().and_then(Doc::to_value);
        let changes = diff(old_value.as_ref(), value);
        let resurrect = old.as_ref().is_some_and(Doc::is_deleted);
        // A record that starts to sync is sent whole: other devices have none of it.
        let shared = !local && old.as_ref().is_some_and(|d| d.local);
        if changes.is_empty() && !resurrect && !shared {
            return Ok(false);
        }
        let hlc = self
            .clock
            .tick_after(old.as_ref().map_or(Hlc::ZERO, Doc::latest));
        let mut doc = old.unwrap_or_else(|| Doc::new(kind));
        doc.local = local;
        // When resurrecting a deleted record, rewrite every field so it beats the tombstone.
        let changes = if resurrect || shared {
            diff(None, value)
        } else {
            changes
        };
        let mut ops = Vec::new();
        for change in changes {
            // A record of this device's own has no operations (see `persist`).
            if local {
                doc.apply_owned(hlc, change);
                continue;
            }
            doc.apply(hlc, &change);
            ops.push(Op {
                id: Uuid::now_v7(),
                hlc,
                record: record.to_owned(),
                kind: kind.to_owned(),
                change,
            });
        }
        self.persist(&ops, record, doc, local, true)?;
        Ok(true)
    }

    fn delete_record(&mut self, kind: &str, record: &str) -> Result<bool, VaultError> {
        let Some(mut doc) = self.read_doc(record)? else {
            return Ok(false);
        };
        if doc.is_deleted() {
            return Ok(false);
        }
        let hlc = self.clock.tick_after(doc.latest());
        doc.apply(hlc, &Change::Delete);
        // A record of this device only takes no other device's writes (they are ignored, see
        // `apply_remote`), and this device's own are newer than the tombstone: what it held is
        // gone for good, so the tombstone keeps none of it. It keeps the record local.
        if doc.local {
            doc.fields.clear();
        }
        let op = Op {
            id: Uuid::now_v7(),
            hlc,
            record: record.to_owned(),
            kind: kind.to_owned(),
            change: Change::Delete,
        };
        let cache = !record.starts_with("secret:");
        let local = doc.local;
        self.persist(&[op], record, doc, local, cache)?;
        Ok(true)
    }

    /// Stores `doc` and, for a record that syncs, its new operations. A record of this
    /// device's own keeps none: they are never sent anywhere, its document is all there is of
    /// it, and each of its versions kept as an operation (the output of a terminal, saved again
    /// and again) would only grow the file and keep what was overwritten or deleted.
    fn persist(
        &mut self,
        ops: &[Op],
        record: &str,
        doc: Doc,
        local: bool,
        cache: bool,
    ) -> Result<(), VaultError> {
        let vault_id = self.header.vault_id;
        let key = self.unlocked()?.key.clone();
        if let Some(batch) = self.batch.as_mut() {
            // Inside a batch, its transaction holds the writes; once one failed, or the
            // transaction is gone, nothing more is written.
            if let Some(why) = &batch.failed {
                return Err(VaultError::BatchFailed(why.clone()));
            }
            let written = if self.conn.is_autocommit() {
                Err(VaultError::BatchFailed(
                    "the database ended the transaction".into(),
                ))
            } else {
                write_rows(&self.conn, &key, vault_id, ops, record, &doc, local)
            };
            if let Err(e) = &written {
                batch.failed = Some(e.to_string());
            }
            written?;
        } else {
            let tx = self.conn.unchecked_transaction()?;
            write_rows(&tx, &key, vault_id, ops, record, &doc, local)?;
            tx.commit()?;
        }
        if cache && let Some(state) = self.state.as_mut() {
            let before = state.docs.insert(record.to_owned(), doc);
            if let Some(batch) = self.batch.as_mut() {
                batch.undo.entry(record.to_owned()).or_insert(before);
            }
        }
        Ok(())
    }
}

/// Writes a record's document and, unless it is `local`, its operations (see
/// [`Vault::persist`]).
fn write_rows(
    conn: &Connection,
    key: &SymmetricKey,
    vault_id: Uuid,
    ops: &[Op],
    record: &str,
    doc: &Doc,
    local: bool,
) -> Result<(), VaultError> {
    for op in if local { &[] } else { ops } {
        let blob = key.seal(op_aad(vault_id, op.id).as_bytes(), &serde_json::to_vec(op)?)?;
        conn.prepare_cached("INSERT INTO ops (id, local, remote, blob) VALUES (?1, 0, 0, ?2)")?
            .execute(params![op.id.to_string(), blob])?;
    }
    let blob = key.seal(
        doc_aad(vault_id, record).as_bytes(),
        &serde_json::to_vec(doc)?,
    )?;
    conn.prepare_cached(UPSERT_DOC)?
        .execute(params![record, blob])?;
    Ok(())
}

#[allow(
    clippy::trivially_copy_pass_by_ref,
    reason = "serde's skip_serializing_if signature"
)]
fn is_false(b: &bool) -> bool {
    !*b
}

/// Whether removing or replacing `slot` revokes a way in that someone may still hold together
/// with an old copy of the vault file: a password, a security key, a device credential or a
/// recovery code. (A legacy slot is only re-keyed; PIN and auto-unlock secrets leave the key
/// store with their slot.)
fn revokes(slot: &Slot) -> bool {
    !slot.legacy
        && matches!(
            slot.kind,
            SlotKind::Password
                | SlotKind::PasswordPasskey
                | SlotKind::Passkey
                | SlotKind::Device
                | SlotKind::RecoveryCode
        )
}

/// Whether replacing or removing the recovery codes among `slots` revokes any.
fn revokes_recovery_codes(slots: &[Slot]) -> bool {
    slots
        .iter()
        .any(|s| s.kind == SlotKind::RecoveryCode && revokes(s))
}

fn read_doc_raw(
    conn: &Connection,
    key: &SymmetricKey,
    vault_id: Uuid,
    record: &str,
) -> Result<Option<Doc>, VaultError> {
    let blob: Option<Vec<u8>> = conn
        .prepare_cached("SELECT blob FROM docs WHERE record = ?1")?
        .query_row([record], |r| r.get(0))
        .optional()?;
    match blob {
        None => Ok(None),
        Some(b) => {
            let plain = key.open(doc_aad(vault_id, record).as_bytes(), &b)?;
            Ok(Some(serde_json::from_slice(&plain)?))
        }
    }
}

const UPSERT_DOC: &str = "INSERT INTO docs (record, blob) VALUES (?1, ?2)
     ON CONFLICT(record) DO UPDATE SET blob = excluded.blob";

fn doc_aad(vault_id: Uuid, record: &str) -> String {
    format!("termwire/doc/v1|{vault_id}|{record}")
}

fn op_aad(vault_id: Uuid, op: Uuid) -> String {
    format!("termwire/op/v1|{vault_id}|{op}")
}

/// Unwraps a vault key exported with [`Vault::export_wrapped_key`] (used during pairing).
pub fn unwrap_exported_key(
    transfer_key: &SymmetricKey,
    blob: &str,
    vault_id: Uuid,
) -> Result<SymmetricKey, VaultError> {
    let blob = B64
        .decode(blob)
        .map_err(|_| VaultError::Corrupt("wrapped key encoding".into()))?;
    let vk = transfer_key.open(legacy_aad("device", vault_id).as_bytes(), &blob)?;
    SymmetricKey::from_slice(&vk)
}
