// SPDX-License-Identifier: GPL-3.0-or-later
#![allow(clippy::unwrap_used)]

use crate::*;
use base64::Engine as _;
use core_model::{Group, Host, KeyAlgorithm, KeyId, KeyMeta, KeyStorage};
use rusqlite::Connection;

fn opts(pw: &[u8]) -> CreateOptions<'_> {
    CreateOptions::with_password(pw, KdfParams::insecure_for_tests())
}

fn factor_slot(kind: SlotKind, factor: &[u8]) -> NewSlot<'_> {
    NewSlot {
        kind,
        label: String::new(),
        meta: serde_json::json!({ "test": true }),
        kdf: None,
        secret: SlotSecret::factor(factor),
    }
}

/// A master password for a test, random per run (not a hard-coded secret).
fn random_password() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

// Test secrets, random per run (not hard-coded credentials). The PINs differ from each other.
static PW: std::sync::LazyLock<String> = std::sync::LazyLock::new(random_password);
static OTHER_PW: std::sync::LazyLock<String> = std::sync::LazyLock::new(random_password);
static PINS: std::sync::LazyLock<[String; 3]> = std::sync::LazyLock::new(|| {
    let base = u32::from_le_bytes(uuid::Uuid::new_v4().as_bytes()[..4].try_into().unwrap()) % 9000;
    std::array::from_fn(|i| (1000 + (base + i as u32 * 3) % 9000).to_string())
});
static SECRET: std::sync::LazyLock<[u8; 32]> = std::sync::LazyLock::new(random_bytes);
static DEVICE: std::sync::LazyLock<[u8; 32]> = std::sync::LazyLock::new(random_bytes);

fn random_bytes() -> [u8; 32] {
    let mut out = [0u8; 32];
    out[..16].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    out[16..].copy_from_slice(uuid::Uuid::new_v4().as_bytes());
    out
}

fn pin() -> &'static [u8] {
    PINS[0].as_bytes()
}

fn wrong_pin() -> &'static [u8] {
    PINS[1].as_bytes()
}

fn new_pin() -> &'static [u8] {
    PINS[2].as_bytes()
}

fn pin_slot<'a>(pin: &'a [u8], secret: &'a [u8]) -> NewSlot<'a> {
    NewSlot {
        kind: SlotKind::Pin,
        label: String::new(),
        meta: serde_json::Value::Null,
        kdf: Some(KdfParams::insecure_for_tests()),
        secret: SlotSecret::both(pin, secret),
    }
}

#[test]
fn create_unlock_lock_cycle() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let host = Host::new("web", "10.0.0.1");
    {
        let mut v = Vault::create(&path, &opts(b"hunter2")).unwrap();
        assert!(v.put(&host).unwrap());
        assert!(!v.put(&host).unwrap(), "no-op writes are skipped");
    }
    let mut v = Vault::open(&path).unwrap();
    assert!(v.is_locked());
    assert!(matches!(v.list::<Host>(), Err(VaultError::Locked)));
    assert!(matches!(
        v.unlock_with_password(b"wrong"),
        Err(VaultError::Authentication)
    ));
    v.unlock_with_password(b"hunter2").unwrap();
    assert_eq!(v.list::<Host>().unwrap(), vec![host.clone()]);
    v.lock();
    assert!(v.get::<Host>(&host.id.to_string()).is_err());
}

#[cfg(unix)]
#[test]
fn vault_files_are_private() {
    use std::os::unix::fs::PermissionsExt;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let file = |suffix: &str| {
        let mut p = path.clone().into_os_string();
        p.push(suffix);
        std::path::PathBuf::from(p)
    };
    let mode = |suffix: &str| {
        std::fs::metadata(file(suffix))
            .unwrap()
            .permissions()
            .mode()
            & 0o777
    };
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    v.put(&Group::new("prod")).unwrap();
    for suffix in ["", "-wal", "-shm"] {
        assert_eq!(mode(suffix), 0o600, "{suffix}");
    }
    // Opening tightens side files left readable by older versions.
    std::fs::set_permissions(file("-wal"), std::fs::Permissions::from_mode(0o644)).unwrap();
    let _other = Vault::open(&path).unwrap();
    assert_eq!(mode("-wal"), 0o600);
    assert!(matches!(
        Vault::create(&path, &opts(PW.as_bytes())),
        Err(VaultError::Invalid(_))
    ));
}

#[test]
fn create_options_do_not_print_the_password() {
    let pw = random_password();
    let printed = format!("{:?}", opts(pw.as_bytes()));
    assert!(!printed.contains(&pw), "the password is printed");
    // Not as bytes either.
    assert!(
        !printed.contains(&format!("{:?}", pw.as_bytes())),
        "the password's bytes are printed"
    );
}

#[test]
fn validation_is_enforced() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let bad = Host::new("", "not a host");
    assert!(matches!(v.put(&bad), Err(VaultError::Validation(_))));
}

#[test]
fn slot_management() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let device = *DEVICE;
    let passkey = [5u8; 32];
    let device_id;
    {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        v.put(&Group::new("prod")).unwrap();
        device_id = v.add_slot(&factor_slot(SlotKind::Device, &device)).unwrap();
        v.add_slot(&factor_slot(SlotKind::Passkey, &passkey))
            .unwrap();
        v.remove_password().unwrap();
        let ids: Vec<_> = v.slots().iter().map(|s| s.id).collect();
        v.remove_slot(ids[0]).unwrap();
        assert!(matches!(
            v.remove_slot(ids[1]),
            Err(VaultError::LastUnlockMethod)
        ));
    }
    let mut v = Vault::open(&path).unwrap();
    assert_eq!(v.slots().len(), 1);
    assert_eq!(v.slots()[0].kind, SlotKind::Passkey);
    assert!(matches!(
        v.unlock_with_password(PW.as_bytes()),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    assert!(matches!(
        v.unlock(device_id, &SlotSecret::factor(&device)),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    let id = v.slots()[0].id;
    assert!(v.unlock(id, &SlotSecret::factor(&device)).is_err());
    assert!(v.is_locked());
    assert_eq!(
        v.unlock(id, &SlotSecret::factor(&passkey)).unwrap(),
        UnlockOutcome::Done
    );
    assert_eq!(v.list::<Group>().unwrap().len(), 1);
    v.set_password(b"new", KdfParams::insecure_for_tests())
        .unwrap();
    v.lock();
    v.unlock_with_password(b"new").unwrap();
    // Slot changes need the vault key.
    v.lock();
    assert!(matches!(
        v.add_slot(&factor_slot(SlotKind::Device, &device)),
        Err(VaultError::Locked)
    ));
    assert!(matches!(v.remove_slot(id), Err(VaultError::Locked)));
}

#[test]
fn create_needs_a_standalone_slot() {
    let dir = tempfile::tempdir().unwrap();
    let secret = [1u8; 32];
    let none = CreateOptions {
        password: None,
        kdf: KdfParams::insecure_for_tests(),
        slots: Vec::new(),
    };
    assert!(matches!(
        Vault::create(dir.path().join("a.db"), &none),
        Err(VaultError::LastUnlockMethod)
    ));
    let pin_only = CreateOptions {
        password: None,
        kdf: KdfParams::insecure_for_tests(),
        slots: vec![pin_slot(b"1234", &secret)],
    };
    assert!(matches!(
        Vault::create(dir.path().join("b.db"), &pin_only),
        Err(VaultError::LastUnlockMethod)
    ));
    assert!(!dir.path().join("b.db").exists(), "nothing is written");
    let device_only = CreateOptions {
        password: None,
        kdf: KdfParams::insecure_for_tests(),
        slots: vec![factor_slot(SlotKind::Device, &secret)],
    };
    let v = Vault::create(dir.path().join("c.db"), &device_only).unwrap();
    assert_eq!(v.slots().len(), 1);
}

#[test]
fn auto_unlock_is_never_the_only_way_in() {
    let dir = tempfile::tempdir().unwrap();
    let pw = random_password();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(pw.as_bytes())).unwrap();
    v.add_slot(&factor_slot(SlotKind::AutoUnlock, &[1u8; 32]))
        .unwrap();
    // Auto-unlock alone would hang the vault on one key-store entry.
    assert!(matches!(
        v.remove_password(),
        Err(VaultError::LastUnlockMethod)
    ));
    // With a real method besides it, the password may go.
    v.add_slot(&factor_slot(SlotKind::Device, &[2u8; 32]))
        .unwrap();
    v.remove_password().unwrap();
    let device = v.slot_of(SlotKind::Device).unwrap().id;
    assert!(matches!(
        v.remove_slot(device),
        Err(VaultError::LastUnlockMethod)
    ));
    // Nor can a vault be created with auto-unlock only.
    let only_auto = CreateOptions {
        password: None,
        kdf: KdfParams::insecure_for_tests(),
        slots: vec![factor_slot(SlotKind::AutoUnlock, &[3u8; 32])],
    };
    assert!(Vault::create(dir.path().join("w.db"), &only_auto).is_err());
}

#[test]
fn recovery_codes_work_once() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let host = Host::new("web", "10.0.0.1");
    let forgotten = random_password();
    let codes = {
        let mut v = Vault::create(&path, &opts(forgotten.as_bytes())).unwrap();
        v.put(&host).unwrap();
        let first = v.new_recovery_codes().unwrap();
        // A new set replaces the old one.
        let codes = v.new_recovery_codes().unwrap();
        assert_eq!(codes.len(), RECOVERY_CODE_COUNT);
        assert_eq!(
            v.slots()
                .iter()
                .filter(|s| s.kind == SlotKind::RecoveryCode)
                .count(),
            RECOVERY_CODE_COUNT
        );
        v.lock();
        assert!(matches!(
            v.unlock_with_recovery_code(&first[0]),
            Err(VaultError::Authentication)
        ));
        codes
    };
    let mut v = Vault::open(&path).unwrap();
    assert!(matches!(
        v.unlock_with_recovery_code("0000-0000-0000-0000-0000"),
        Err(VaultError::Authentication)
    ));
    assert!(matches!(
        v.unlock_with_recovery_code("not a code"),
        Err(VaultError::Authentication)
    ));
    // Typed in lower case without dashes.
    let typed = codes[3].replace('-', " ").to_lowercase();
    assert_eq!(
        v.unlock_with_recovery_code(&typed).unwrap(),
        RECOVERY_CODE_COUNT - 1
    );
    assert_eq!(v.list::<Host>().unwrap(), vec![host]);
    // The used code is gone, also from the file.
    v.lock();
    let mut v = Vault::open(&path).unwrap();
    assert!(matches!(
        v.unlock_with_recovery_code(&codes[3]),
        Err(VaultError::Authentication)
    ));
    v.unlock_with_recovery_code(&codes[0]).unwrap();
    // A new master password; the codes never are the last way in.
    v.set_password(
        random_password().as_bytes(),
        KdfParams::insecure_for_tests(),
    )
    .unwrap();
    assert!(matches!(
        v.remove_password(),
        Err(VaultError::LastUnlockMethod)
    ));
    v.remove_recovery_codes().unwrap();
    assert!(v.slots().iter().all(|s| s.kind != SlotKind::RecoveryCode));
}

#[test]
fn pin_attempts_are_limited() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let secret = *SECRET;
    let pin_id = {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        v.add_slot(&pin_slot(pin(), &secret)).unwrap()
    };
    let mut v = Vault::open(&path).unwrap();
    // A correct PIN resets the counter.
    for _ in 0..3 {
        assert!(matches!(
            v.unlock(pin_id, &SlotSecret::both(wrong_pin(), &secret)),
            Err(VaultError::Authentication)
        ));
    }
    assert_eq!(v.slots()[1].failures, 3);
    v.unlock(pin_id, &SlotSecret::both(pin(), &secret)).unwrap();
    assert_eq!(v.slots()[1].failures, 0);
    v.lock();
    // The counter survives reopening (it is persisted before each attempt).
    for _ in 0..2 {
        assert!(v.unlock(pin_id, &SlotSecret::both(b"1", &secret)).is_err());
    }
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    assert_eq!(v.slots()[1].failures, 2);
    for _ in 0..2 {
        assert!(matches!(
            v.unlock(pin_id, &SlotSecret::both(b"1", &secret)),
            Err(VaultError::Authentication)
        ));
    }
    // The fifth wrong PIN deletes the slot.
    assert!(matches!(
        v.unlock(pin_id, &SlotSecret::both(b"1", &secret)),
        Err(VaultError::SlotWiped)
    ));
    assert_eq!(v.slots().len(), 1);
    assert!(matches!(
        v.unlock(pin_id, &SlotSecret::both(pin(), &secret)),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    // The PIN slot can never be the last one.
    v.unlock_with_password(PW.as_bytes()).unwrap();
    let pin_id = v.add_slot(&pin_slot(pin(), &secret)).unwrap();
    let pw_id = v.slot_of(SlotKind::Password).unwrap().id;
    assert!(matches!(
        v.remove_slot(pw_id),
        Err(VaultError::LastUnlockMethod)
    ));
    v.remove_slot(pin_id).unwrap();
}

#[test]
fn pin_attempts_are_counted_across_handles() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let secret = *SECRET;
    let pin_id = {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        v.add_slot(&pin_slot(pin(), &secret)).unwrap()
    };
    let mut a = Vault::open(&path).unwrap();
    let mut b = Vault::open(&path).unwrap();
    let wrong = SlotSecret::both(wrong_pin(), &secret);
    let mut failed = 0;
    let wiped = loop {
        let v = if failed % 2 == 0 { &mut a } else { &mut b };
        match v.unlock(pin_id, &wrong) {
            Err(VaultError::Authentication) => failed += 1,
            other => break other,
        }
        assert!(failed < 10, "the limit was not enforced");
    };
    assert!(matches!(wiped, Err(VaultError::SlotWiped)));
    assert_eq!(failed, MAX_PIN_ATTEMPTS - 1);
    // The handle that saw the slot last does not bring it back.
    assert!(matches!(
        b.unlock(pin_id, &SlotSecret::both(pin(), &secret)),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    assert_eq!(Vault::open(&path).unwrap().slots().len(), 1);
}

#[test]
fn proofs_check_a_method_without_unlocking() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let secret = *SECRET;
    let (pin_id, codes) = {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        let pin_id = v.add_slot(&pin_slot(pin(), &secret)).unwrap();
        (pin_id, v.new_recovery_codes().unwrap())
    };
    let mut v = Vault::open(&path).unwrap();
    let pw_id = v.slot_of(SlotKind::Password).unwrap().id;
    v.prove(pw_id, &SlotSecret::password(PW.as_bytes()))
        .unwrap();
    assert!(v.is_locked());
    assert!(matches!(
        v.prove(pw_id, &SlotSecret::password(OTHER_PW.as_bytes())),
        Err(VaultError::Authentication)
    ));
    // A recovery code is used up.
    assert_eq!(
        v.prove_with_recovery_code(&codes[0]).unwrap(),
        RECOVERY_CODE_COUNT - 1
    );
    assert!(matches!(
        v.prove_with_recovery_code(&codes[0]),
        Err(VaultError::Authentication)
    ));
    // PIN proofs count against the limit; a right PIN resets it.
    let wrong = SlotSecret::both(wrong_pin(), &secret);
    assert!(v.prove(pin_id, &wrong).is_err());
    v.prove(pin_id, &SlotSecret::both(pin(), &secret)).unwrap();
    assert_eq!(v.slot_of(SlotKind::Pin).unwrap().failures, 0);
    for _ in 1..MAX_PIN_ATTEMPTS {
        assert!(matches!(
            v.prove(pin_id, &wrong),
            Err(VaultError::Authentication)
        ));
    }
    assert!(matches!(
        v.prove(pin_id, &wrong),
        Err(VaultError::SlotWiped)
    ));
    // Proofs work on an unlocked vault too.
    v.unlock_with_password(PW.as_bytes()).unwrap();
    v.prove(pw_id, &SlotSecret::password(PW.as_bytes()))
        .unwrap();
}

#[test]
fn stale_handles_do_not_undo_header_changes() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let secret = *SECRET;
    let device = *DEVICE;
    let pin_id = {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        v.add_slot(&pin_slot(pin(), &secret)).unwrap()
    };
    let mut stale = Vault::open(&path).unwrap();
    stale.unlock_with_password(PW.as_bytes()).unwrap();
    let mut other = Vault::open(&path).unwrap();
    for _ in 0..MAX_PIN_ATTEMPTS {
        let _ = other.unlock(pin_id, &SlotSecret::both(wrong_pin(), &secret));
    }
    // A slot change through the stale handle keeps the wipe and adds its slot.
    stale
        .add_slot(&factor_slot(SlotKind::Device, &device))
        .unwrap();
    let kinds: Vec<_> = Vault::open(&path)
        .unwrap()
        .slots()
        .iter()
        .map(|s| s.kind)
        .collect();
    assert_eq!(kinds, [SlotKind::Password, SlotKind::Device]);
    assert_eq!(stale.slots().len(), 2);
    // A change to a slot that is gone fails instead of writing it back.
    assert!(matches!(
        stale.replace_slot(pin_id, &pin_slot(new_pin(), &secret)),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    // `refresh` picks up changes made elsewhere.
    other.refresh().unwrap();
    assert_eq!(other.slots().len(), 2);
}

#[test]
fn replace_slot_turns_on_two_factor() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let prf = [6u8; 32];
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let pw_id = v.slot_of(SlotKind::Password).unwrap().id;
    let combined = v
        .replace_slot(
            pw_id,
            &NewSlot {
                kind: SlotKind::PasswordPasskey,
                label: "YubiKey".into(),
                meta: serde_json::json!({ "credentialId": "AAEC" }),
                kdf: Some(KdfParams::insecure_for_tests()),
                secret: SlotSecret::both(PW.as_bytes(), &prf),
            },
        )
        .unwrap();
    assert_eq!(v.slots().len(), 1);
    v.lock();
    assert!(matches!(
        v.unlock_with_password(PW.as_bytes()),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    assert!(
        v.unlock(combined, &SlotSecret::password(PW.as_bytes()))
            .is_err()
    );
    assert!(v.unlock(combined, &SlotSecret::factor(&prf)).is_err());
    assert!(matches!(
        v.unlock(combined, &SlotSecret::both(OTHER_PW.as_bytes(), &prf)),
        Err(VaultError::Authentication)
    ));
    v.unlock(combined, &SlotSecret::both(PW.as_bytes(), &prf))
        .unwrap();
}

/// Writes a format version 1 header (password and device wrap) for `v`.
fn write_v1_header(v: &Vault, path: &std::path::Path, pw: &[u8], dk: &SymmetricKey) {
    let t = SymmetricKey::generate().unwrap();
    let vk = unwrap_exported_key(&t, &v.export_wrapped_key(&t).unwrap(), v.vault_id()).unwrap();
    let kdf = KdfParams::insecure_for_tests();
    let pw_blob = kdf
        .derive(pw)
        .unwrap()
        .seal(
            crate::slots::legacy_aad("password", v.vault_id()).as_bytes(),
            vk.as_bytes(),
        )
        .unwrap();
    let b64 = base64::engine::general_purpose::STANDARD;
    let header = serde_json::json!({
        "version": 1,
        "vaultId": v.vault_id(),
        "createdAt": 1,
        "password": { "kdf": kdf, "blob": b64.encode(pw_blob) },
        "device": { "blob": v.export_wrapped_key(dk).unwrap() },
    });
    let c = Connection::open(path).unwrap();
    c.execute(
        "UPDATE meta SET value = ?1 WHERE key = 'header'",
        [header.to_string()],
    )
    .unwrap();
}

#[test]
fn version_1_headers_are_upgraded() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let dk = SymmetricKey::generate().unwrap();
    {
        let mut v = Vault::create(&path, &opts(b"other")).unwrap();
        v.put(&Group::new("old")).unwrap();
        write_v1_header(&v, &path, PW.as_bytes(), &dk);
    }
    let mut v = Vault::open(&path).unwrap();
    assert_eq!(v.slots().len(), 2);
    assert!(v.slots().iter().all(|s| s.legacy));
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(v.list::<Group>().unwrap().len(), 1);
    // The password wrap was replaced by a version 2 slot.
    let pw = v.slot_of(SlotKind::Password).unwrap();
    assert!(!pw.legacy);
    v.lock();
    drop(v);

    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    v.lock();
    // The old device wrap is an auto-unlock slot the app must re-key.
    let legacy = v.slot_of(SlotKind::AutoUnlock).unwrap().clone();
    assert!(legacy.legacy);
    let outcome = v
        .unlock(legacy.id, &SlotSecret::factor(dk.as_bytes()))
        .unwrap();
    assert_eq!(outcome, UnlockOutcome::LegacyAutoUnlock(legacy.id));
    let fresh = [2u8; 32];
    let new_id = v
        .replace_slot(legacy.id, &factor_slot(SlotKind::AutoUnlock, &fresh))
        .unwrap();
    v.lock();
    v.unlock(new_id, &SlotSecret::factor(&fresh)).unwrap();
    assert!(v.slots().iter().all(|s| !s.legacy));
}

#[test]
fn secrets_are_stored_encrypted_and_not_cached() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let id = v.put_secret(b"super-secret-password", false).unwrap();
    assert_eq!(&*v.get_secret(id).unwrap(), b"super-secret-password");
    v.update_secret(id, b"rotated", false).unwrap();
    assert_eq!(&*v.get_secret(id).unwrap(), b"rotated");

    // The plaintext never touches the database file.
    let raw = std::fs::read(&path).unwrap();
    let wal = std::fs::read(path.with_extension("db-wal")).unwrap_or_default();
    for hay in [&raw, &wal] {
        assert!(!hay.windows(7).any(|w| w == b"rotated"));
        assert!(!hay.windows(5).any(|w| w == b"super"));
    }

    assert!(v.delete_secret(id).unwrap());
    assert!(v.get_secret(id).is_err());
}

#[test]
fn tampered_records_fail_authentication() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        v.put(&Host::new("a", "a.example")).unwrap();
        v.put(&Host::new("b", "b.example")).unwrap();
    }
    {
        // Swap the ciphertexts of two records: AAD binding must reject it.
        let c = Connection::open(&path).unwrap();
        let rows: Vec<(String, Vec<u8>)> = c
            .prepare("SELECT record, blob FROM docs")
            .unwrap()
            .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
            .unwrap()
            .map(Result::unwrap)
            .collect();
        c.execute(
            "UPDATE docs SET blob = ?1 WHERE record = ?2",
            rusqlite::params![rows[1].1, rows[0].0],
        )
        .unwrap();
    }
    let mut v = Vault::open(&path).unwrap();
    assert!(matches!(
        v.unlock_with_password(PW.as_bytes()),
        Err(VaultError::Authentication)
    ));
}

#[test]
fn delete_and_resurrect() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let h = Host::new("a", "a.example");
    v.put(&h).unwrap();
    assert!(v.delete::<Host>(&h.id.to_string()).unwrap());
    assert!(!v.delete::<Host>(&h.id.to_string()).unwrap());
    assert!(v.list::<Host>().unwrap().is_empty());
    v.put(&h).unwrap();
    assert_eq!(v.list::<Host>().unwrap(), vec![h]);
}

#[test]
fn other_devices_cannot_write_this_devices_own_records() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Vault::create(dir.path().join("a.db"), &opts(PW.as_bytes())).unwrap();
    let transfer = SymmetricKey::generate().unwrap();
    let wrapped = a.export_wrapped_key(&transfer).unwrap();
    let vk = unwrap_exported_key(&transfer, &wrapped, a.vault_id()).unwrap();
    let mut b =
        Vault::create_replica(dir.path().join("b.db"), a.vault_id(), &vk, &opts(b"pw-b")).unwrap();

    let mine = serde_json::json!({ "servers": ["prod:22"] });
    a.put_settings("routes", &mine, true).unwrap();
    let secret = a.put_secret(b"local", true).unwrap();
    // Nothing of it leaves A, not even its deletion.
    assert!(a.delete_secret(secret).unwrap());
    assert!(a.local_ops_since(0).unwrap().0.is_empty());

    // B writes (synced) records under the same names; A ignores them.
    let theirs = serde_json::json!({ "servers": ["attacker:22"] });
    b.put_settings("routes", &theirs, false).unwrap();
    b.update_secret(secret, b"theirs", false).unwrap();
    b.put_settings("fresh", &theirs, false).unwrap();
    let (ops, _) = b.local_ops_since(0).unwrap();
    a.apply_remote(&ops).unwrap();
    assert_eq!(a.get_device_settings("routes").unwrap(), Some(mine.clone()));
    assert!(a.get_secret(secret).is_err());
    // A synced document is not taken for one of this device's own.
    assert_eq!(a.get_settings("fresh").unwrap(), Some(theirs.clone()));
    assert_eq!(a.get_device_settings("fresh").unwrap(), None);
    // Writing it for this device starts afresh, and it stays local after a reopen.
    let own = serde_json::json!({ "n": 1 });
    a.put_settings("fresh", &own, true).unwrap();
    assert_eq!(a.get_device_settings("fresh").unwrap(), Some(own.clone()));
    let path = dir.path().join("a.db");
    drop(a);
    let mut a = Vault::open(&path).unwrap();
    a.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(a.get_device_settings("fresh").unwrap(), Some(own));
    assert_eq!(a.get_device_settings("routes").unwrap(), Some(mine));

    // A record that starts to sync is sent whole.
    let shared = serde_json::json!({ "a": 1, "b": 2 });
    a.put_settings("prefs", &shared, true).unwrap();
    let (_, cursor) = a.local_ops_since(0).unwrap();
    a.put_settings("prefs", &shared, false).unwrap();
    let (ops, _) = a.local_ops_since(cursor).unwrap();
    b.apply_remote(&ops).unwrap();
    assert_eq!(b.get_settings("prefs").unwrap(), Some(shared));
}

#[test]
fn records_written_before_the_local_flag_are_still_local() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let mine = serde_json::json!({ "n": 1 });
    v.put_settings("mine", &mine, true).unwrap();
    v.put_settings("shared", &mine, false).unwrap();
    let secret = v.put_secret(b"s", true).unwrap();
    v.forget_local_flags().unwrap();
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(v.get_device_settings("mine").unwrap(), Some(mine));
    assert_eq!(v.get_device_settings("shared").unwrap(), None);
    // Deleting the local secret is not synced.
    let (_, cursor) = v.local_ops_since(0).unwrap();
    assert!(v.delete_secret(secret).unwrap());
    assert!(v.local_ops_since(cursor).unwrap().0.is_empty());
    // The operations that told which records were local are gone once they did.
    assert_eq!(local_ops(&path), 0);
}

/// Operations kept for this device's own records (`local = 1`) in the vault file at `path`.
fn local_ops(path: &std::path::Path) -> i64 {
    Connection::open(path)
        .unwrap()
        .query_row("SELECT COUNT(*) FROM ops WHERE local = 1", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn device_only_records_keep_no_operations() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let ops = |path: &std::path::Path| -> i64 {
        Connection::open(path)
            .unwrap()
            .query_row("SELECT COUNT(*) FROM ops", [], |r| r.get(0))
            .unwrap()
    };
    let before = ops(&path);
    // The output of a terminal, saved again and again, and a secret of this device, changed
    // and deleted: none of their versions is kept but the last.
    for i in 0..20 {
        let log = serde_json::json!({ "cards": [format!("line {i}").repeat(1000)], "savedAt": i });
        v.put_settings("terminalLog-1", &log, true).unwrap();
    }
    let secret = v.put_secret(b"first", true).unwrap();
    v.update_secret(secret, b"second", true).unwrap();
    assert!(v.delete_secret(secret).unwrap());
    assert_eq!(ops(&path), before);
    assert!(v.local_ops_since(0).unwrap().0.is_empty());
    let size = std::fs::metadata(&path).unwrap().len()
        + std::fs::metadata(dir.path().join("v.db-wal")).map_or(0, |m| m.len());
    assert!(size < 2_000_000, "the vault file grew to {size} bytes");
    // What is kept is the last version, also after a reopen.
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    let last = serde_json::json!({ "cards": ["line 19".repeat(1000)], "savedAt": 19 });
    assert_eq!(v.get_device_settings("terminalLog-1").unwrap(), Some(last));
    // A record that syncs still has its operations.
    v.put_settings("shared", &serde_json::json!({ "a": 1 }), false)
        .unwrap();
    assert_eq!(ops(&path), before + 1);
}

#[test]
fn two_devices_converge() {
    let dir = tempfile::tempdir().unwrap();
    let pa = dir.path().join("a.db");
    let pb = dir.path().join("b.db");
    let mut a = Vault::create(&pa, &opts(PW.as_bytes())).unwrap();

    let mut host = Host::new("web", "10.0.0.1");
    a.put(&host).unwrap();

    // Pair device B: transfer the vault key, then replay A's ops.
    let transfer = SymmetricKey::generate().unwrap();
    let wrapped = a.export_wrapped_key(&transfer).unwrap();
    let vk = unwrap_exported_key(&transfer, &wrapped, a.vault_id()).unwrap();
    let mut b = Vault::create_replica(&pb, a.vault_id(), &vk, &opts(b"pw-b")).unwrap();
    let (ops, cursor_a) = a.local_ops_since(0).unwrap();
    b.apply_remote(&ops).unwrap();
    assert_eq!(b.list::<Host>().unwrap(), vec![host.clone()]);

    // Concurrent edits to different fields on both devices.
    host.config.ssh.port = Some(2222);
    a.put(&host).unwrap();
    let mut host_b = b.get::<Host>(&host.id.to_string()).unwrap().unwrap();
    host_b.tags = vec!["prod".into()];
    b.put(&host_b).unwrap();

    let (from_a, _) = a.local_ops_since(cursor_a).unwrap();
    let (from_b, _) = b.local_ops_since(0).unwrap();
    let events = b.apply_remote(&from_a).unwrap();
    assert_eq!(events.len(), 1);
    a.apply_remote(&from_b).unwrap();
    // Re-applying is idempotent.
    assert!(a.apply_remote(&from_b).unwrap().is_empty());

    let ha = a.list::<Host>().unwrap();
    let hb = b.list::<Host>().unwrap();
    assert_eq!(ha, hb);
    assert_eq!(ha[0].config.ssh.port, Some(2222));
    assert_eq!(ha[0].tags, vec!["prod".to_owned()]);
}

#[test]
fn device_local_records_are_not_replicated() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let key = KeyMeta {
        id: KeyId::new(),
        label: "Secure Enclave".into(),
        algorithm: KeyAlgorithm::EcdsaP256,
        bits: None,
        public_key: "ecdsa-sha2-nistp256 AAAA".into(),
        fingerprint: "SHA256:x".into(),
        storage: KeyStorage::Hardware {
            platform_ref: "se:1".into(),
            device: "mac".into(),
        },
        encrypted: false,
        passphrase: None,
        certificate: None,
        created_at: 0,
        updated_at: 0,
    };
    v.put(&key).unwrap();
    v.put_secret(b"local", true).unwrap();
    let (ops, _) = v.local_ops_since(0).unwrap();
    assert!(ops.is_empty());
    assert!(v.all_syncable_ops().unwrap().is_empty());
}

#[test]
fn runbooks_sync_but_their_run_logs_stay_on_the_device() {
    use core_model::{
        HostId, HostRunResult, RunStatus, Runbook, RunbookId, RunbookRun, RunbookRunId,
        RunbookStep, StepResult,
    };
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let rb = Runbook {
        id: RunbookId::new(),
        label: "Patch".into(),
        description: String::new(),
        steps: vec![RunbookStep {
            label: "Update".into(),
            script: "sudo apt-get upgrade -y".into(),
            confirm: true,
            continue_on_error: false,
            expect: None,
            timeout_secs: Some(900),
        }],
        tags: Vec::new(),
        targets: Vec::new(),
        run_count: 0,
        created_at: 0,
        updated_at: 0,
    };
    let before = v.local_ops_since(0).unwrap().0.len();
    v.put(&rb).unwrap();
    let with_runbook = v.local_ops_since(0).unwrap().0.len();
    assert!(with_runbook > before, "the runbook is replicated");

    let run = RunbookRun {
        id: RunbookRunId::new(),
        runbook: rb.id,
        label: rb.label.clone(),
        step_labels: vec!["Update".into()],
        status: RunStatus::Succeeded,
        waiting_step: None,
        hosts: vec![HostRunResult {
            host: HostId::new(),
            label: "web-1".into(),
            steps: vec![StepResult::pending()],
        }],
        started_at: 1,
        finished_at: Some(2),
    };
    v.put(&run).unwrap();
    let (ops, _) = v.local_ops_since(0).unwrap();
    assert_eq!(ops.len(), with_runbook, "the run log is not replicated");
    assert_eq!(v.list::<RunbookRun>().unwrap(), vec![run]);

    let mut invalid = rb;
    invalid.steps.clear();
    assert!(v.put(&invalid).is_err());
}

#[test]
fn hostile_ops_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Vault::create(dir.path().join("a.db"), &opts(PW.as_bytes())).unwrap();
    let mut b = Vault::create(dir.path().join("b.db"), &opts(PW.as_bytes())).unwrap();
    a.put(&Host::new("x", "x.example")).unwrap();
    let (mut ops, _) = a.local_ops_since(0).unwrap();
    // Ops from another vault (different key) must fail.
    assert!(matches!(
        b.apply_remote(&ops),
        Err(VaultError::Authentication)
    ));
    // Bit flips must fail.
    let n = ops[0].blob.len();
    ops[0].blob[n - 1] ^= 0x80;
    assert!(
        a.apply_remote(&ops).is_ok(),
        "already-known op ids are skipped"
    );
    ops[0].id = uuid::Uuid::now_v7();
    assert!(a.apply_remote(&ops).is_err());
}

/// Seals `op` like a peer device would.
fn seal_op(vk: &SymmetricKey, vault_id: uuid::Uuid, op: &crdt::Op) -> SealedOp {
    let aad = format!("termwire/op/v1|{vault_id}|{}", op.id);
    SealedOp {
        id: op.id,
        blob: vk
            .seal(aad.as_bytes(), &serde_json::to_vec(op).unwrap())
            .unwrap(),
    }
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64
}

#[test]
fn local_secret_writes_win_over_synced_ones_dated_ahead() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let vault_id = v.vault_id();
    let transfer = SymmetricKey::generate().unwrap();
    let vk = unwrap_exported_key(
        &transfer,
        &v.export_wrapped_key(&transfer).unwrap(),
        vault_id,
    )
    .unwrap();
    let id = v.put_secret(b"old", false).unwrap();
    // A peer whose clock runs hours ahead (within the tolerated skew) changes the secret.
    let theirs = crdt::Op {
        id: uuid::Uuid::now_v7(),
        hlc: hlc::Hlc {
            wall_ms: now_ms() + hlc::MAX_SKEW_MS / 2,
            counter: 0,
            device: hlc::DeviceId(u64::MAX),
        },
        record: format!("secret:{id}"),
        kind: "secret".into(),
        change: crdt::Change::Set {
            path: "/v".into(),
            value: serde_json::json!(base64::engine::general_purpose::STANDARD.encode(b"theirs")),
        },
    };
    v.apply_remote(&[seal_op(&vk, vault_id, &theirs)]).unwrap();
    assert_eq!(&v.get_secret(id).unwrap()[..], b"theirs");

    // After a restart the clock has not seen the secret's timestamp (secrets are not loaded
    // on unlock); a change made here must still win.
    let reopen = |v: Vault| {
        drop(v);
        let mut v = Vault::open(&path).unwrap();
        v.unlock_with_password(PW.as_bytes()).unwrap();
        v
    };
    let mut v = reopen(v);
    v.update_secret(id, b"mine", false).unwrap();
    assert_eq!(&v.get_secret(id).unwrap()[..], b"mine");
    let mut v = reopen(v);
    assert_eq!(&v.get_secret(id).unwrap()[..], b"mine");
    // So must a deletion.
    assert!(v.delete_secret(id).unwrap());
    assert!(v.get_secret(id).is_err());
    let v = reopen(v);
    assert!(v.get_secret(id).is_err());
}

#[test]
fn failed_remote_import_leaves_the_cache_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let vault_id = v.vault_id();
    let transfer = SymmetricKey::generate().unwrap();
    let vk = unwrap_exported_key(
        &transfer,
        &v.export_wrapped_key(&transfer).unwrap(),
        vault_id,
    )
    .unwrap();
    let id = v.put_secret(b"old", false).unwrap();
    // The secret's stored document is damaged, so importing a change to it fails.
    Connection::open(&path)
        .unwrap()
        .execute(
            "UPDATE docs SET blob = x'00' WHERE record = ?1",
            [format!("secret:{id}")],
        )
        .unwrap();
    let op = |record: String, path: &str, value: serde_json::Value| crdt::Op {
        id: uuid::Uuid::now_v7(),
        hlc: hlc::Hlc {
            wall_ms: now_ms(),
            counter: 0,
            device: hlc::DeviceId(7),
        },
        kind: record.split(':').next().unwrap().into(),
        record,
        change: crdt::Change::Set {
            path: path.into(),
            value,
        },
    };
    let settings = op("settings:peer".into(), "/theme", serde_json::json!("dark"));
    let secret = op(format!("secret:{id}"), "/v", serde_json::json!("eA=="));
    assert!(
        v.apply_remote(&[
            seal_op(&vk, vault_id, &settings),
            seal_op(&vk, vault_id, &secret)
        ])
        .is_err()
    );
    // Nothing of the import was committed, and the cache shows none of it either.
    assert_eq!(v.get_settings("peer").unwrap(), None);
}

#[test]
fn far_future_ops_are_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let vault_id = v.vault_id();
    let transfer = SymmetricKey::generate().unwrap();
    let vk = unwrap_exported_key(
        &transfer,
        &v.export_wrapped_key(&transfer).unwrap(),
        vault_id,
    )
    .unwrap();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_millis() as u64;
    // A peer's op dated `ahead_ms` from now, sealed like a real one.
    let op_at = |ahead_ms: u64| {
        let op = crdt::Op {
            id: uuid::Uuid::now_v7(),
            hlc: hlc::Hlc {
                wall_ms: now + ahead_ms,
                counter: 0,
                device: hlc::DeviceId(7),
            },
            record: "settings:peer".into(),
            kind: SETTINGS_KIND.into(),
            change: crdt::Change::Set {
                path: "/theme".into(),
                value: serde_json::json!("dark"),
            },
        };
        let aad = format!("termwire/op/v1|{vault_id}|{}", op.id);
        SealedOp {
            id: op.id,
            blob: vk
                .seal(aad.as_bytes(), &serde_json::to_vec(&op).unwrap())
                .unwrap(),
        }
    };
    assert!(matches!(
        v.apply_remote(&[op_at(2 * hlc::MAX_SKEW_MS)]),
        Err(VaultError::Corrupt(_))
    ));
    assert_eq!(v.get_settings("peer").unwrap(), None);
    // Within the tolerated skew, the op applies.
    v.apply_remote(&[op_at(60_000)]).unwrap();
    assert!(v.get_settings("peer").unwrap().is_some());
}

#[test]
fn settings_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let s = serde_json::json!({"theme": "dark", "terminal": {"fontSize": 14}});
    v.put_settings("app", &s, false).unwrap();
    assert_eq!(v.get_settings("app").unwrap(), Some(s));
    assert!(v.put_settings("app", &serde_json::json!(1), false).is_err());
}

#[test]
fn deleting_a_device_only_document_keeps_nothing_of_it() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("a.db");
    let mut a = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let transfer = SymmetricKey::generate().unwrap();
    let wrapped = a.export_wrapped_key(&transfer).unwrap();
    let vk = unwrap_exported_key(&transfer, &wrapped, a.vault_id()).unwrap();
    let mut b = Vault::create_replica(
        dir.path().join("b.db"),
        a.vault_id(),
        &vk,
        &opts(OTHER_PW.as_bytes()),
    )
    .unwrap();

    let big = serde_json::json!({ "cards": ["x".repeat(20_000)], "savedAt": 1 });
    a.put_settings("terminalLog-1", &big, true).unwrap();
    assert!(a.delete_settings("terminalLog-1").unwrap());
    assert!(!a.delete_settings("terminalLog-1").unwrap());
    assert!(!a.delete_settings("never-written").unwrap());
    assert_eq!(a.get_settings("terminalLog-1").unwrap(), None);
    // The tombstone left behind holds none of the document (it was 20 kB).
    let stored: i64 = Connection::open(&path)
        .unwrap()
        .query_row(
            "SELECT length(blob) FROM docs WHERE record = 'settings:terminalLog-1'",
            [],
            |r| r.get(0),
        )
        .unwrap();
    assert!(stored < 1_000, "tombstone of {stored} bytes");
    // Its deletion stays on this device, like the document did.
    assert!(a.local_ops_since(0).unwrap().0.is_empty());

    // Still this device's own: another device's synced writes under the name are ignored.
    let theirs = serde_json::json!({ "cards": ["injected"] });
    b.put_settings("terminalLog-1", &theirs, false).unwrap();
    let (ops, _) = b.local_ops_since(0).unwrap();
    a.apply_remote(&ops).unwrap();
    assert_eq!(a.get_settings("terminalLog-1").unwrap(), None);

    // Written again, it comes back whole, and all of it stays deleted or written after a
    // reopen.
    let again = serde_json::json!({ "cards": ["y"], "savedAt": 2 });
    a.put_settings("terminalLog-1", &again, true).unwrap();
    a.put_settings("openTabs", &serde_json::json!({ "tabs": [] }), true)
        .unwrap();
    assert!(a.delete_settings("openTabs").unwrap());
    drop(a);
    let mut a = Vault::open(&path).unwrap();
    a.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(a.get_device_settings("terminalLog-1").unwrap(), Some(again));
    assert_eq!(a.get_settings("openTabs").unwrap(), None);
    // Listed by name, deleted ones left out.
    let some = serde_json::json!({ "cards": [] });
    a.put_settings("terminalLog-0", &some, true).unwrap();
    a.put_settings("terminal", &some, false).unwrap();
    assert_eq!(
        a.settings_names("terminalLog-").unwrap(),
        vec!["terminalLog-0".to_owned(), "terminalLog-1".to_owned()]
    );
    assert!(a.delete_settings("terminalLog-0").unwrap());
    assert_eq!(
        a.settings_names("terminalLog-").unwrap(),
        vec!["terminalLog-1".to_owned()]
    );
    assert_eq!(a.settings_names("open").unwrap(), Vec::<String>::new());
}

#[test]
fn deleting_a_synced_document_reaches_other_devices() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Vault::create(dir.path().join("a.db"), &opts(PW.as_bytes())).unwrap();
    let transfer = SymmetricKey::generate().unwrap();
    let wrapped = a.export_wrapped_key(&transfer).unwrap();
    let vk = unwrap_exported_key(&transfer, &wrapped, a.vault_id()).unwrap();
    let mut b = Vault::create_replica(
        dir.path().join("b.db"),
        a.vault_id(),
        &vk,
        &opts(OTHER_PW.as_bytes()),
    )
    .unwrap();
    a.put_settings("app", &serde_json::json!({ "theme": "dark" }), false)
        .unwrap();
    let (ops, cursor) = a.local_ops_since(0).unwrap();
    b.apply_remote(&ops).unwrap();
    assert!(b.get_settings("app").unwrap().is_some());
    assert!(a.delete_settings("app").unwrap());
    let (ops, _) = a.local_ops_since(cursor).unwrap();
    assert_eq!(ops.len(), 1);
    b.apply_remote(&ops).unwrap();
    assert_eq!(b.get_settings("app").unwrap(), None);
}

#[test]
fn subkeys_are_deterministic_and_distinct() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let a = v.derive_subkey("session-log").unwrap();
    let b = v.derive_subkey("session-log").unwrap();
    let c = v.derive_subkey("other").unwrap();
    assert_eq!(a.as_bytes(), b.as_bytes());
    assert_ne!(a.as_bytes(), c.as_bytes());
    assert!(v.derive_subkey("").is_err());
    v.lock();
    assert!(matches!(v.derive_subkey("x"), Err(VaultError::Locked)));
}

#[test]
fn session_pin_works_only_through_the_in_memory_wrap() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(
        &path,
        &CreateOptions::with_password(PW.as_bytes(), KdfParams::insecure_for_tests()),
    )
    .unwrap();
    assert!(v.session_bound(), "on by default");
    assert!(v.quick_unlock().unwrap().is_none());
    let wrap = v
        .set_quick_pin(pin(), KdfParams::insecure_for_tests())
        .unwrap();
    assert!(v.has_quick_pin());
    v.prove_quick(&wrap, pin()).unwrap();
    assert!(matches!(
        v.prove_quick(&wrap, wrong_pin()),
        Err(VaultError::Authentication)
    ));
    v.lock();
    // The session PIN is not a slot: it never counts as a way in, and nothing in the file
    // opens with it.
    assert!(v.slots().iter().all(|s| s.kind == SlotKind::Password));
    assert!(matches!(
        v.unlock_quick(&wrap, wrong_pin()),
        Err(VaultError::Authentication)
    ));
    v.unlock_quick(&wrap, pin()).unwrap();
    assert!(!v.is_locked());

    // A new process: the old wrap is gone; after another unlock the vault hands out a new one.
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    assert!(v.has_quick_pin());
    assert!(matches!(v.quick_unlock(), Err(VaultError::Locked)));
    v.unlock_with_password(PW.as_bytes()).unwrap();
    let fresh = v.quick_unlock().unwrap().unwrap();
    v.lock();
    v.unlock_quick(&fresh, pin()).unwrap();

    // A changed PIN invalidates wraps of the old one; a removed PIN all of them.
    let newer = v
        .set_quick_pin(new_pin(), KdfParams::insecure_for_tests())
        .unwrap();
    v.lock();
    assert!(matches!(
        v.unlock_quick(&fresh, pin()),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    v.unlock_quick(&newer, new_pin()).unwrap();
    assert!(v.remove_quick_pin().unwrap());
    v.lock();
    assert!(matches!(
        v.unlock_quick(&newer, new_pin()),
        Err(VaultError::NoSuchUnlockMethod)
    ));
}

#[test]
fn the_session_setting_persists() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(
        &path,
        &CreateOptions::with_password(PW.as_bytes(), KdfParams::insecure_for_tests()),
    )
    .unwrap();
    v.set_session_bound(false).unwrap();
    v.lock();
    assert!(matches!(v.set_session_bound(true), Err(VaultError::Locked)));
    drop(v);
    let v = Vault::open(&path).unwrap();
    assert!(!v.session_bound());
}

fn read_header(path: &std::path::Path) -> String {
    Connection::open(path)
        .unwrap()
        .query_row("SELECT value FROM meta WHERE key = 'header'", [], |r| {
            r.get(0)
        })
        .unwrap()
}

fn write_header(path: &std::path::Path, raw: &str) {
    Connection::open(path)
        .unwrap()
        .execute("UPDATE meta SET value = ?1 WHERE key = 'header'", [raw])
        .unwrap();
}

#[test]
fn slots_put_back_from_an_old_copy_are_removed_and_reported() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    v.add_slot(&factor_slot(SlotKind::Device, &*DEVICE))
        .unwrap();
    assert!(!v.rotation_suggested());
    let old = read_header(&path);
    // The device credential is revoked ...
    let device = v.slot_of(SlotKind::Device).unwrap().id;
    v.remove_slot(device).unwrap();
    assert!(v.rotation_suggested());
    v.lock();
    drop(v);
    // ... and someone who can write the file puts the old slot back into the header.
    let old: serde_json::Value = serde_json::from_str(&old).unwrap();
    let old_slot = old["slots"]
        .as_array()
        .unwrap()
        .iter()
        .find(|s| s["kind"] == "device")
        .unwrap()
        .clone();
    let mut header: serde_json::Value = serde_json::from_str(&read_header(&path)).unwrap();
    header["slots"].as_array_mut().unwrap().push(old_slot);
    write_header(&path, &header.to_string());
    let mut v = Vault::open(&path).unwrap();
    assert!(v.slot_of(SlotKind::Device).is_some());
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert!(
        v.slot_of(SlotKind::Device).is_none(),
        "the foreign slot is removed"
    );
    assert_eq!(v.integrity_issues().len(), 1, "{:?}", v.integrity_issues());
    // Removed from the file too.
    drop(v);
    let v = Vault::open(&path).unwrap();
    assert!(v.slot_of(SlotKind::Device).is_none());
}

#[test]
fn a_forged_integrity_record_is_reported() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    v.lock();
    drop(v);
    let mut header: serde_json::Value = serde_json::from_str(&read_header(&path)).unwrap();
    header["sessionBound"] = serde_json::json!(false);
    header["integrity"]["sessionBound"] = serde_json::json!(false);
    write_header(&path, &header.to_string());
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(v.integrity_issues().len(), 1);
    // Sealed again: the next unlock is quiet.
    v.lock();
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert!(v.integrity_issues().is_empty());
}

#[test]
fn removals_while_locked_are_not_tampering() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    v.add_slot(&pin_slot(pin(), &*SECRET)).unwrap();
    let codes = v.new_recovery_codes().unwrap();
    v.lock();
    let pin_id = v.slot_of(SlotKind::Pin).unwrap().id;
    for _ in 0..MAX_PIN_ATTEMPTS {
        let _ = v.unlock(pin_id, &SlotSecret::both(wrong_pin(), &*SECRET));
    }
    assert!(v.slot_of(SlotKind::Pin).is_none());
    v.unlock_with_recovery_code(&codes[0]).unwrap();
    assert!(v.integrity_issues().is_empty());
    v.lock();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert!(v.integrity_issues().is_empty());
}

#[test]
fn rotating_the_key_locks_out_every_old_way_in() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let host = Host::new("db", "db.example");
    v.put(&host).unwrap();
    let secret = v.put_secret(b"hunter2", false).unwrap();
    v.put_settings("sync-state-x", &serde_json::json!({"head": 1}), true)
        .unwrap();
    v.add_slot(&factor_slot(SlotKind::Device, &*DEVICE))
        .unwrap();
    v.new_recovery_codes().unwrap();
    let wrap = v
        .set_quick_pin(pin(), KdfParams::insecure_for_tests())
        .unwrap();
    let old_id = v.vault_id();
    let old_header = read_header(&path);
    let transfer = SymmetricKey::generate().unwrap();
    let old_key =
        unwrap_exported_key(&transfer, &v.export_wrapped_key(&transfer).unwrap(), old_id).unwrap();

    let new_id = uuid::Uuid::new_v4();
    let keep = [NewSlot::password(
        PW.as_bytes(),
        KdfParams::insecure_for_tests(),
    )];
    let rotated = v
        .rotate_key(new_id, &keep, true, &|r| {
            r.starts_with("settings:sync-state-")
        })
        .unwrap();
    assert_eq!(rotated.old_vault_id, old_id);
    assert_eq!(v.vault_id(), new_id);
    assert_eq!(rotated.recovery_codes.len(), RECOVERY_CODE_COUNT);
    assert!(rotated.removed.iter().any(|s| s.kind == SlotKind::Device));
    assert!(!v.rotation_suggested());
    // The data is all there, under the new key.
    assert_eq!(
        v.get::<Host>(&host.id.to_string()).unwrap(),
        Some(host.clone())
    );
    assert_eq!(&*v.get_secret(secret).unwrap(), b"hunter2");
    assert!(v.get_settings("sync-state-x").unwrap().is_none());
    // Every op is uploaded again under the new id.
    let (ops, _) = v.local_ops_since(0).unwrap();
    assert!(!ops.is_empty());
    // The old in-memory PIN wrap is useless; a new one works.
    v.lock();
    assert!(v.unlock_quick(&wrap, pin()).is_err());
    v.unlock_with_recovery_code(&rotated.recovery_codes[0])
        .unwrap();
    let fresh = v.quick_unlock().unwrap().unwrap();
    v.lock();
    v.unlock_quick(&fresh, pin()).unwrap();
    drop(v);

    // The old key opens nothing in the file any more.
    let c = Connection::open(&path).unwrap();
    let blobs: Vec<(String, Vec<u8>)> = c
        .prepare("SELECT record, blob FROM docs")
        .unwrap()
        .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
        .unwrap()
        .map(Result::unwrap)
        .collect();
    assert!(!blobs.is_empty());
    for (record, blob) in &blobs {
        for id in [old_id, new_id] {
            let aad = format!("termwire/doc/v1|{id}|{record}");
            assert!(old_key.open(aad.as_bytes(), blob).is_err());
        }
    }
    // Nor does an old header put back: its slots unwrap the old key, which fails to load.
    write_header(&path, &old_header);
    let mut v = Vault::open(&path).unwrap();
    assert!(v.unlock_with_password(PW.as_bytes()).is_err());
    let device = v.slot_of(SlotKind::Device).unwrap().id;
    assert!(
        v.unlock(device, &SlotSecret::factor(&*DEVICE)).is_err(),
        "a revoked device credential does not open the rotated data"
    );
}

#[test]
fn rotation_keeps_at_least_one_way_in() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    let id = v.vault_id();
    assert!(matches!(
        v.rotate_key(uuid::Uuid::new_v4(), &[], true, &|_| false),
        Err(VaultError::LastUnlockMethod)
    ));
    assert!(v.rotate_key(id, &[], false, &|_| false).is_err());
    // Nothing changed.
    assert_eq!(v.vault_id(), id);
    v.lock();
    v.unlock_with_password(PW.as_bytes()).unwrap();
}

#[test]
fn first_recovery_codes_do_not_suggest_rotation_but_replacing_them_does() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = Vault::create(dir.path().join("v.db"), &opts(PW.as_bytes())).unwrap();
    v.new_recovery_codes().unwrap();
    assert!(!v.rotation_suggested());
    v.new_recovery_codes().unwrap();
    assert!(v.rotation_suggested());
}

#[test]
fn a_forged_mac_suggests_rotation() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    v.lock();
    drop(v);
    let mut header: serde_json::Value = serde_json::from_str(&read_header(&path)).unwrap();
    header["integrity"]["mac"] = serde_json::json!("00");
    write_header(&path, &header.to_string());
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(v.integrity_issues().len(), 1);
    assert!(v.rotation_suggested());
}

#[test]
fn keys_opened_outside_the_handle_unlock_while_the_way_in_is_there() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let host = Host::new("web", "10.0.0.1");
    let pw_slot = {
        let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
        v.put(&host).unwrap();
        v.slot_of(SlotKind::Password).unwrap().id
    };
    let mut v = Vault::open(&path).unwrap();
    let (id, slots) = (v.vault_id(), v.slots().to_vec());
    let secret = SlotSecret::password(PW.as_bytes());
    assert!(matches!(
        OpenedKey::from_slot(
            id,
            &slots,
            pw_slot,
            &SlotSecret::password(OTHER_PW.as_bytes())
        ),
        Err(VaultError::Authentication)
    ));
    let opened = OpenedKey::from_slot(id, &slots, pw_slot, &secret).unwrap();
    assert_eq!(
        v.unlock_opened(opened, &secret).unwrap(),
        UnlockOutcome::Done
    );
    assert_eq!(v.list::<Host>().unwrap(), vec![host]);
    // Unlocked already: a key of this vault changes nothing.
    let again = OpenedKey::from_slot(id, &slots, pw_slot, &secret).unwrap();
    v.unlock_opened(again, &secret).unwrap();

    // The password changed (through another handle) after the slots were read: the key
    // opened with the old one does not unlock.
    v.lock();
    let stale = OpenedKey::from_slot(id, &slots, pw_slot, &secret).unwrap();
    {
        let mut other = Vault::open(&path).unwrap();
        other.unlock_with_password(PW.as_bytes()).unwrap();
        other
            .set_password(OTHER_PW.as_bytes(), KdfParams::insecure_for_tests())
            .unwrap();
    }
    assert!(matches!(
        v.unlock_opened(stale, &secret),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    assert!(v.is_locked());
    let fresh_slots = v.slots().to_vec();
    let new_secret = SlotSecret::password(OTHER_PW.as_bytes());
    let new_id = v.slot_of(SlotKind::Password).unwrap().id;
    let opened = OpenedKey::from_slot(id, &fresh_slots, new_id, &new_secret).unwrap();
    v.unlock_opened(opened, &new_secret).unwrap();
    assert!(!v.is_locked());
}

#[test]
fn pin_slots_are_not_opened_outside_the_handle() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let pin_id = v.add_slot(&pin_slot(pin(), &*SECRET)).unwrap();
    let secret = SlotSecret {
        password: Some(pin()),
        factor: Some(&*SECRET),
    };
    assert!(matches!(
        OpenedKey::from_slot(v.vault_id(), v.slots(), pin_id, &secret),
        Err(VaultError::Invalid(_))
    ));
}

#[test]
fn session_pin_keys_opened_outside_the_handle() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let wrap = v
        .set_quick_pin(pin(), KdfParams::insecure_for_tests())
        .unwrap();
    v.lock();
    assert!(v.accepts_quick(&wrap));
    assert!(matches!(
        OpenedKey::from_quick(&wrap, wrong_pin()),
        Err(VaultError::Authentication)
    ));
    let opened = OpenedKey::from_quick(&wrap, pin()).unwrap();
    v.unlock_opened(opened, &SlotSecret::default()).unwrap();
    assert!(!v.is_locked());

    // A PIN changed after the key was opened: the old wrap no longer unlocks.
    let stale = OpenedKey::from_quick(&wrap, pin()).unwrap();
    v.set_quick_pin(new_pin(), KdfParams::insecure_for_tests())
        .unwrap();
    v.lock();
    assert!(!v.accepts_quick(&wrap));
    assert!(matches!(
        v.unlock_opened(stale, &SlotSecret::default()),
        Err(VaultError::NoSuchUnlockMethod)
    ));
    assert!(v.is_locked());
}

#[test]
fn slots_sealed_outside_the_handle() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let sealer = v.sealer().unwrap();
    let sealed = sealer
        .seal(&NewSlot::password(
            OTHER_PW.as_bytes(),
            KdfParams::insecure_for_tests(),
        ))
        .unwrap();
    let id = sealed.id();
    v.set_password_sealed(sealed).unwrap();
    assert_eq!(v.slot_of(SlotKind::Password).unwrap().id, id);
    assert_eq!(v.slots().len(), 1, "the old password was replaced");
    v.lock();
    assert!(v.unlock_with_password(PW.as_bytes()).is_err());
    v.unlock_with_password(OTHER_PW.as_bytes()).unwrap();

    // Only a password slot replaces the password.
    let device = v
        .sealer()
        .unwrap()
        .seal(&factor_slot(SlotKind::Device, &*DEVICE))
        .unwrap();
    assert!(v.set_password_sealed(device).is_err());

    // A slot sealed with a key that was rotated away since is refused.
    let old = v.sealer().unwrap();
    let keep = [NewSlot::password(
        OTHER_PW.as_bytes(),
        KdfParams::insecure_for_tests(),
    )];
    v.rotate_key(uuid::Uuid::new_v4(), &keep, false, &|_| false)
        .unwrap();
    let late = old.seal(&factor_slot(SlotKind::Device, &*DEVICE)).unwrap();
    assert!(v.add_sealed(late).is_err());
    assert_eq!(v.slots().len(), 1);
}

#[test]
fn batches_commit_together_or_not_at_all() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let kept = Host::new("kept", "10.0.0.1");
    v.put(&kept).unwrap();
    let mut changed = kept.clone();
    changed.label = "renamed".into();
    let a = Host::new("a", "10.0.0.2");
    let b = Host::new("b", "10.0.0.3");

    // A failed batch leaves nothing behind, in memory or in the file.
    let failed: Result<(), VaultError> = v.batch(|v| {
        v.put(&a)?;
        v.put(&changed)?;
        v.put_secret(b"x", false)?;
        Err(VaultError::Invalid("stop".into()))
    });
    assert!(failed.is_err());
    assert_eq!(v.list::<Host>().unwrap(), vec![kept.clone()]);
    let (ops, _) = v.local_ops_since(0).unwrap();

    let n: Result<usize, VaultError> = v.batch(|v| {
        let mut n = 0;
        for h in [&a, &b, &changed] {
            n += usize::from(v.put(h)?);
        }
        // Reads inside the batch see its writes.
        assert_eq!(v.get::<Host>(&a.id.to_string())?.unwrap(), a);
        Ok(n)
    });
    assert_eq!(n.unwrap(), 3);
    assert!(v.local_ops_since(0).unwrap().0.len() > ops.len());
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    let mut hosts = v.list::<Host>().unwrap();
    hosts.sort_by(|x, y| x.label.cmp(&y.label));
    assert_eq!(hosts, vec![a, b, changed]);
}

/// A batch like an import that turns a failed write into a warning and goes on; `fail` is the
/// trigger action that makes writing `b` fail.
fn batch_with_failed_write(fail: &str) {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("v.db");
    let mut v = Vault::create(&path, &opts(PW.as_bytes())).unwrap();
    let kept = Host::new("kept", "10.0.0.1");
    v.put(&kept).unwrap();
    let (a, b, c) = (
        Host::new("a", "10.0.0.2"),
        Host::new("b", "10.0.0.3"),
        Host::new("c", "10.0.0.4"),
    );
    // Another handle on the file, as SQLite itself would fail (a full disk, an I/O error).
    Connection::open(&path)
        .unwrap()
        .execute_batch(&format!(
            "CREATE TRIGGER fail BEFORE INSERT ON docs WHEN NEW.record = 'host:{}' \
             BEGIN SELECT {fail}; END;",
            b.id
        ))
        .unwrap();

    let mut warnings = Vec::new();
    let out: Result<(), VaultError> = v.batch(|v| {
        v.put(&a)?;
        if let Err(e) = v.put(&b) {
            warnings.push(e.to_string());
        }
        // Not written: it would commit on its own after SQLite rolled back.
        if let Err(e) = v.put(&c) {
            warnings.push(e.to_string());
        }
        Ok(())
    });
    assert!(matches!(out, Err(VaultError::BatchFailed(_))), "{out:?}");
    assert_eq!(warnings.len(), 2, "{warnings:?}");
    // The cache and the file agree: nothing of the batch.
    assert_eq!(v.list::<Host>().unwrap(), vec![kept.clone()]);
    drop(v);
    let mut v = Vault::open(&path).unwrap();
    v.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(v.list::<Host>().unwrap(), vec![kept]);
    // And the vault takes writes again.
    v.put(&a).unwrap();
}

#[test]
fn a_batch_rolled_back_by_sqlite_writes_nothing_more() {
    batch_with_failed_write("RAISE(ROLLBACK, 'database or disk is full')");
}

#[test]
fn a_batch_fails_as_a_whole_after_a_failed_write() {
    batch_with_failed_write("RAISE(ABORT, 'disk I/O error')");
}

#[test]
fn many_remote_ops_on_one_record_apply_like_one_at_a_time() {
    let dir = tempfile::tempdir().unwrap();
    let mut a = Vault::create(dir.path().join("a.db"), &opts(PW.as_bytes())).unwrap();
    let mut host = Host::new("web", "10.0.0.1");
    a.put(&host).unwrap();
    for port in 1..=5 {
        host.config.ssh.port = Some(port);
        host.tags.push(format!("t{port}"));
        a.put(&host).unwrap();
    }
    let other = Host::new("db", "10.0.0.2");
    a.put(&other).unwrap();
    a.delete::<Host>(&other.id.to_string()).unwrap();
    let (ops, _) = a.local_ops_since(0).unwrap();

    let transfer = SymmetricKey::generate().unwrap();
    let wrapped = a.export_wrapped_key(&transfer).unwrap();
    let vk = unwrap_exported_key(&transfer, &wrapped, a.vault_id()).unwrap();
    let replica = |name: &str| {
        Vault::create_replica(
            dir.path().join(name),
            a.vault_id(),
            &vk,
            &opts(PW.as_bytes()),
        )
        .unwrap()
    };
    // All at once (with an op repeated) and one op at a time give the same documents and
    // the same events.
    let mut all = replica("b.db");
    let mut doubled = ops.clone();
    doubled.push(ops[0].clone());
    let events = all.apply_remote(&doubled).unwrap();
    let mut single = replica("c.db");
    let mut single_events = Vec::new();
    for op in &ops {
        single_events.extend(single.apply_remote(std::slice::from_ref(op)).unwrap());
    }
    assert_eq!(events, single_events);
    assert_eq!(all.list::<Host>().unwrap(), vec![host.clone()]);
    assert_eq!(single.list::<Host>().unwrap(), vec![host.clone()]);
    assert!(all.apply_remote(&ops).unwrap().is_empty());

    // What was written is what a fresh handle reads.
    let path = all.path().to_path_buf();
    drop(all);
    let mut reopened = Vault::open(&path).unwrap();
    reopened.unlock_with_password(PW.as_bytes()).unwrap();
    assert_eq!(reopened.list::<Host>().unwrap(), vec![host]);
}
