// SPDX-License-Identifier: GPL-3.0-or-later
//! Encrypted export/import (pairing is in `pairing.rs`).

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used)]

mod common;

use common::{add_host, labels, new_vault, opts};
use sync::{
    ExportKey, SyncError, export_file, export_file_keyed, export_file_with, import_file,
    inspect_file,
};
use vault::{KdfParams, Vault};

/// A passphrase for a test, random per run (not a hard-coded secret).
fn passphrase() -> String {
    uuid::Uuid::new_v4().simple().to_string()
}

/// No passphrase at all, which exports refuse.
fn empty() -> Vec<u8> {
    Vec::new()
}

#[test]
fn export_import_roundtrip_and_failures() {
    let pass = passphrase();
    let wrong = passphrase();
    let tmp = tempfile::tempdir().unwrap();
    let mut a = new_vault(tmp.path(), "a.db");
    add_host(&mut a, "web");
    add_host(&mut a, "db");
    let secret = a.put_secret(b"hunter2", false).unwrap();
    a.put_secret(b"device-only", true).unwrap();

    let file = export_file_with(&a, pass.as_bytes(), KdfParams::insecure_for_tests()).unwrap();
    assert_eq!(&file[..8], b"VAULTPRT");
    assert!(!file.windows(7).any(|w| w == b"hunter2"));
    let info = inspect_file(&file).unwrap();
    assert_eq!(info.vault_id, a.vault_id());
    assert_eq!(info.op_count, a.all_syncable_ops().unwrap().len());

    // Wrong passphrase: nothing is created.
    let dest = tmp.path().join("imported.db");
    assert!(matches!(
        import_file(&file, wrong.as_bytes(), &dest, &opts()),
        Err(SyncError::Authentication)
    ));
    assert!(!dest.exists());

    // Tampering with the header or the payload is detected.
    let header_end = 14 + u32::from_be_bytes(file[10..14].try_into().unwrap()) as usize;
    let mut t = file.clone();
    let pos = t[14..header_end]
        .windows(9)
        .position(|w| w == b"createdAt")
        .unwrap()
        + 14
        + 12;
    t[pos] = if t[pos] == b'1' { b'2' } else { b'1' };
    assert!(matches!(
        import_file(&t, pass.as_bytes(), &dest, &opts()),
        Err(SyncError::Authentication)
    ));
    let mut t = file.clone();
    let last = t.len() - 1;
    t[last] ^= 1;
    assert!(matches!(
        import_file(&t, pass.as_bytes(), &dest, &opts()),
        Err(SyncError::Authentication)
    ));
    assert!(matches!(
        import_file(b"VAULTPRT\0\x09", b"x", &dest, &opts()),
        Err(SyncError::Format(_))
    ));
    assert!(!dest.exists());

    let b = import_file(&file, pass.as_bytes(), &dest, &opts()).unwrap();
    assert_eq!(b.vault_id(), a.vault_id());
    assert_ne!(b.device_id(), a.device_id());
    assert_eq!(labels(&b), labels(&a));
    assert_eq!(&*b.get_secret(secret).unwrap(), b"hunter2");
    drop(b);
    // The import is a normal vault protected by its own local unlock method.
    let mut reopened = Vault::open(&dest).unwrap();
    reopened.unlock_with_password(b"pw").unwrap();
    assert_eq!(labels(&reopened), vec!["db", "web"]);

    assert!(export_file_with(&a, &empty(), KdfParams::insecure_for_tests()).is_err());
}

#[test]
fn export_with_a_key_derived_beforehand() {
    let pass = passphrase();
    let wrong = passphrase();
    let tmp = tempfile::tempdir().unwrap();
    let mut a = new_vault(tmp.path(), "a.db");
    add_host(&mut a, "web");
    assert!(ExportKey::derive_with(&empty(), KdfParams::insecure_for_tests()).is_err());
    // Derived without the vault (as the app does before it takes the vault's lock).
    let key = ExportKey::derive_with(pass.as_bytes(), KdfParams::insecure_for_tests()).unwrap();
    let file = export_file_keyed(&a, &key).unwrap();
    assert!(import_file(&file, wrong.as_bytes(), &tmp.path().join("x.db"), &opts()).is_err());
    let b = import_file(&file, pass.as_bytes(), &tmp.path().join("b.db"), &opts()).unwrap();
    assert_eq!(labels(&b), vec!["web"]);
}

#[test]
fn export_with_default_kdf() {
    let pass = passphrase();
    let tmp = tempfile::tempdir().unwrap();
    let mut a = new_vault(tmp.path(), "a.db");
    add_host(&mut a, "web");
    let file = export_file(&a, pass.as_bytes()).unwrap();
    let b = import_file(&file, pass.as_bytes(), &tmp.path().join("b.db"), &opts()).unwrap();
    assert_eq!(labels(&b), vec!["web"]);
}
