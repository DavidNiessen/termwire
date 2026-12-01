// SPDX-License-Identifier: GPL-3.0-or-later
//! Slot logic with fake key stores, devices and security keys.
#![allow(clippy::unwrap_used)]

use super::platform::KeyStoreDevice;
use super::*;
use std::collections::HashMap;
use std::sync::Mutex;
use vault::CreateOptions;

/// The test vault's master password, random per run (not a hard-coded secret).
fn master() -> &'static str {
    static PW: std::sync::LazyLock<String> =
        std::sync::LazyLock::new(|| uuid::Uuid::now_v7().simple().to_string());
    &PW
}

/// Test PINs, random per run (not hard-coded secrets): the right one, a wrong one.
fn pins() -> &'static (String, String) {
    static PINS: std::sync::LazyLock<(String, String)> = std::sync::LazyLock::new(|| {
        let n = uuid::Uuid::now_v7().as_u128() % 9000;
        let pin = 1000 + n;
        (pin.to_string(), (1000 + (n + 4500) % 9000).to_string())
    });
    &PINS
}

#[derive(Default)]
struct MemKeyStore(Mutex<HashMap<String, Vec<u8>>>, Option<FakeTpm>);

/// A TPM that keeps (PIN, secret) per key and counts wrong PINs.
#[derive(Default)]
struct FakeTpm {
    keys: Mutex<HashMap<String, (String, Vec<u8>)>>,
    wrong: Mutex<u32>,
}

impl PinTpm for FakeTpm {
    fn available(&self) -> bool {
        true
    }
    fn seal(&self, name: &str, pin: &str, secret: &[u8]) -> CmdResult<Vec<u8>> {
        self.keys
            .lock()
            .unwrap()
            .insert(name.to_owned(), (pin.to_owned(), secret.to_vec()));
        // The "ciphertext" is opaque to the caller.
        Ok(b"sealed".to_vec())
    }
    fn unseal(
        &self,
        name: &str,
        pin: &str,
        wrapped: &[u8],
    ) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
        assert_eq!(wrapped, b"sealed");
        let keys = self.keys.lock().unwrap();
        let (right, secret) = keys
            .get(name)
            .ok_or_else(|| CmdError::new(ErrorCode::Authentication, "no such TPM key"))?;
        if right == pin {
            Ok(Some(Zeroizing::new(secret.clone())))
        } else {
            *self.wrong.lock().unwrap() += 1;
            Ok(None)
        }
    }
    fn delete(&self, name: &str) -> CmdResult<()> {
        self.keys.lock().unwrap().remove(name);
        Ok(())
    }
}

impl MemKeyStore {
    fn len(&self) -> usize {
        self.0.lock().unwrap().len()
    }
}

impl KeyStore for MemKeyStore {
    fn get(&self, account: &str) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
        Ok(self
            .0
            .lock()
            .unwrap()
            .get(account)
            .map(|v| Zeroizing::new(v.clone())))
    }
    fn set(&self, account: &str, secret: &[u8]) -> CmdResult<()> {
        self.0
            .lock()
            .unwrap()
            .insert(account.to_owned(), secret.to_vec());
        Ok(())
    }
    fn delete(&self, account: &str) -> CmdResult<()> {
        self.0.lock().unwrap().remove(account);
        Ok(())
    }
    fn pin_tpm(&self) -> Option<&dyn PinTpm> {
        self.1.as_ref().map(|t| t as &dyn PinTpm)
    }
}

impl KeyStore for &MemKeyStore {
    fn get(&self, account: &str) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
        (**self).get(account)
    }
    fn set(&self, account: &str, secret: &[u8]) -> CmdResult<()> {
        (**self).set(account, secret)
    }
    fn delete(&self, account: &str) -> CmdResult<()> {
        (**self).delete(account)
    }
    fn pin_tpm(&self) -> Option<&dyn PinTpm> {
        (**self).pin_tpm()
    }
}

/// Security keys: each holds credentials with a secret; the "PRF" is secret XOR input.
#[derive(Default)]
struct FakeKeys {
    creds: Mutex<HashMap<Vec<u8>, [u8; 32]>>,
    /// The key the user is holding: ids it can answer for.
    present: Mutex<Vec<Vec<u8>>>,
    next: Mutex<u8>,
}

impl FakeKeys {
    fn hold(&self, ids: &[Vec<u8>]) {
        *self.present.lock().unwrap() = ids.to_vec();
    }
}

#[async_trait::async_trait]
impl PasskeyAuth for FakeKeys {
    fn unavailable(&self) -> Option<String> {
        None
    }
    fn needs_pin(&self) -> bool {
        true
    }
    async fn register(&self, _label: &str, pin: Option<&str>) -> CmdResult<Vec<u8>> {
        assert_eq!(pin, Some("1111"));
        let mut n = self.next.lock().unwrap();
        *n += 1;
        let id = vec![*n; 16];
        self.creds.lock().unwrap().insert(id.clone(), [*n; 32]);
        self.present.lock().unwrap().push(id.clone());
        Ok(id)
    }
    async fn evaluate(
        &self,
        credentials: &[(Vec<u8>, [u8; 32])],
        _pin: Option<&str>,
    ) -> CmdResult<(Vec<u8>, Zeroizing<[u8; 32]>)> {
        let present = self.present.lock().unwrap().clone();
        let creds = self.creds.lock().unwrap();
        for (id, input) in credentials {
            if present.contains(id)
                && let Some(secret) = creds.get(id)
            {
                let mut out = [0u8; 32];
                for i in 0..32 {
                    out[i] = secret[i] ^ input[i];
                }
                return Ok((id.clone(), Zeroizing::new(out)));
            }
        }
        // A key that holds none of the credentials still answers (with its own id).
        let other = present.first().cloned().unwrap_or_else(|| vec![0xee; 16]);
        Ok((other, Zeroizing::new([0u8; 32])))
    }
}

fn new_vault(dir: &std::path::Path) -> Vault {
    Vault::create(
        dir.join("v.vault"),
        &CreateOptions::with_password(master().as_bytes(), KdfParams::insecure_for_tests()),
    )
    .unwrap()
}

#[tokio::test]
async fn device_slot_roundtrip() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let dev = KeyStoreDevice(&ks);
    let mut v = new_vault(dir.path());
    let prepared = prepare_device(&dev, "laptop").await.unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    v.lock();
    let inputs = device_input(v.slots(), &dev).await.unwrap();
    apply_unlock(&mut v, &inputs, &ks).unwrap();
    assert!(!v.is_locked());

    // The device credential vanished (e.g. Windows was reinstalled): a clear error.
    v.lock();
    ks.0.lock().unwrap().clear();
    let err = device_input(v.slots(), &dev).await.unwrap_err();
    assert_eq!(err.code, ErrorCode::Authentication);
    // The password still works.
    let inputs = password_input(v.slots(), master()).unwrap();
    apply_unlock(&mut v, &inputs, &ks).unwrap();
}

/// A key-store device key opens the vault without any prompt, like auto-unlock: it cannot be
/// the only way in.
#[tokio::test]
async fn a_key_store_device_slot_cannot_replace_the_password() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let dev = KeyStoreDevice(&ks);
    let mut v = new_vault(dir.path());
    let prepared = prepare_device(&dev, "laptop").await.unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    assert!(!v.slot_of(SlotKind::Device).unwrap().can_stand_alone());
    let methods = MethodsInfo::of(v.slots());
    assert!(methods.password && methods.device && !methods.can_remove_password);
    assert!(matches!(
        v.remove_password(),
        Err(VaultError::LastUnlockMethod)
    ));
}

#[tokio::test]
async fn pin_is_wiped_after_five_wrong_attempts() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let mut v = new_vault(dir.path());
    let vault_id = v.vault_id();
    assert!(prepare_pin(&ks, vault_id, "12").is_err(), "too short");
    let prepared = prepare_pin(&ks, vault_id, &pins().0).unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    assert_eq!(ks.len(), 1);
    v.lock();

    let ok = pin_input(v.slots(), &ks, vault_id, &pins().0).unwrap();
    apply_unlock(&mut v, &ok, &ks).unwrap();
    v.lock();
    for left in (1..5).rev() {
        let bad = pin_input(v.slots(), &ks, vault_id, &pins().1).unwrap();
        let err = apply_unlock(&mut v, &bad, &ks).unwrap_err();
        assert_eq!(err.code, ErrorCode::Authentication);
        assert_eq!(MethodsInfo::of(v.slots()).pin_attempts_left, left);
    }
    let bad = pin_input(v.slots(), &ks, vault_id, &pins().1).unwrap();
    let err = apply_unlock(&mut v, &bad, &ks).unwrap_err();
    assert!(err.message.contains("PIN"), "{err:?}");
    // Slot and device secret are gone; the right PIN no longer helps.
    assert!(!MethodsInfo::of(v.slots()).pin);
    assert_eq!(ks.len(), 0);
    assert!(pin_input(v.slots(), &ks, vault_id, &pins().0).is_err());
    let inputs = password_input(v.slots(), master()).unwrap();
    apply_unlock(&mut v, &inputs, &ks).unwrap();
}

#[tokio::test]
async fn proofs_count_pin_attempts_and_keep_the_vault_as_it_is() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let mut v = new_vault(dir.path());
    let vault_id = v.vault_id();
    let prepared = prepare_pin(&ks, vault_id, &pins().0).unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    let ok = password_input(v.slots(), master()).unwrap();
    apply_proof(&mut v, &ok, &ks).unwrap();
    assert!(!v.is_locked());
    let bad = password_input(v.slots(), &uuid::Uuid::now_v7().simple().to_string()).unwrap();
    assert_eq!(
        apply_proof(&mut v, &bad, &ks).unwrap_err().code,
        ErrorCode::Authentication
    );
    for _ in 1..vault::MAX_PIN_ATTEMPTS {
        let bad = pin_input(v.slots(), &ks, vault_id, &pins().1).unwrap();
        apply_proof(&mut v, &bad, &ks).unwrap_err();
    }
    let bad = pin_input(v.slots(), &ks, vault_id, &pins().1).unwrap();
    let err = apply_proof(&mut v, &bad, &ks).unwrap_err();
    assert!(err.message.contains("PIN"), "{err:?}");
    // The wiped PIN's device secret is gone; the vault stays unlocked.
    assert_eq!(ks.len(), 0);
    assert!(!MethodsInfo::of(v.slots()).pin);
    assert!(!v.is_locked());
}

#[tokio::test]
async fn pin_cannot_be_the_last_method() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let mut v = new_vault(dir.path());
    let prepared = prepare_pin(&ks, v.vault_id(), "abcd").unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    let pw = v.slot_of(SlotKind::Password).unwrap().id;
    let err = apply_remove(&mut v, pw, &ks).unwrap_err();
    assert_eq!(err.code, ErrorCode::Invalid);
    let pin = v.slot_of(SlotKind::Pin).unwrap().id;
    apply_remove(&mut v, pin, &ks).unwrap();
    assert_eq!(ks.len(), 0, "removing the PIN deletes its device secret");
}

#[tokio::test]
async fn several_passkeys() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let keys = FakeKeys::default();
    let mut v = new_vault(dir.path());
    let a = prepare_passkey(&keys, "A", Some("1111"), None)
        .await
        .unwrap();
    apply_add(&mut v, &a, &[], &ks).unwrap();
    let b = prepare_passkey(&keys, "B", Some("1111"), None)
        .await
        .unwrap();
    apply_add(&mut v, &b, &[], &ks).unwrap();
    assert_eq!(MethodsInfo::of(v.slots()).passkeys.len(), 2);
    v.lock();

    // Holding only key B unlocks through B's slot.
    keys.hold(&[vec![2; 16]]);
    let inputs = passkey_input(v.slots(), &keys, None, Some("1111"))
        .await
        .unwrap();
    assert_eq!(inputs.slot_id, v.slots()[2].id);
    apply_unlock(&mut v, &inputs, &ks).unwrap();
    v.lock();

    // An unknown key is rejected before touching the vault.
    keys.hold(&[vec![9; 16]]);
    let err = passkey_input(v.slots(), &keys, None, None)
        .await
        .unwrap_err();
    assert_eq!(err.code, ErrorCode::Authentication);
    assert!(v.is_locked());
}

#[tokio::test]
async fn two_factor_needs_password_and_key() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let keys = FakeKeys::default();
    let mut v = new_vault(dir.path());
    let pw_slot = v.slot_of(SlotKind::Password).unwrap().id;
    let prepared = prepare_passkey(
        &keys,
        "YubiKey",
        Some("1111"),
        Some((master(), KdfParams::insecure_for_tests())),
    )
    .await
    .unwrap();
    apply_add(&mut v, &prepared, &[pw_slot], &ks).unwrap();
    let m = MethodsInfo::of(v.slots());
    assert!(m.two_factor && !m.password);
    v.lock();

    // Password alone: no slot for it any more.
    assert!(password_input(v.slots(), master()).is_err());
    // A passkey alone: no passkey-only slot.
    assert!(passkey_input(v.slots(), &keys, None, None).await.is_err());
    // Wrong password with the right key.
    let wrong = passkey_input(v.slots(), &keys, Some("nope"), None)
        .await
        .unwrap();
    assert_eq!(
        apply_unlock(&mut v, &wrong, &ks).unwrap_err().code,
        ErrorCode::Authentication
    );
    let right = passkey_input(v.slots(), &keys, Some(master()), None)
        .await
        .unwrap();
    apply_unlock(&mut v, &right, &ks).unwrap();
}

#[tokio::test]
async fn auto_unlock_lives_in_the_key_store() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let mut v = new_vault(dir.path());
    let vault_id = v.vault_id();
    assert!(auto_input(v.slots(), &ks, vault_id).is_err());
    let prepared = prepare_auto_unlock(&ks, vault_id).unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    v.lock();
    let inputs = auto_input(v.slots(), &ks, vault_id).unwrap();
    apply_unlock(&mut v, &inputs, &ks).unwrap();
    // Turning it off deletes the key-store entry.
    let id = v.slot_of(SlotKind::AutoUnlock).unwrap().id;
    apply_remove(&mut v, id, &ks).unwrap();
    assert_eq!(ks.len(), 0);
    assert!(!MethodsInfo::of(v.slots()).auto_unlock);
}

#[tokio::test]
async fn failed_add_rolls_back_the_key_store() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let mut v = new_vault(dir.path());
    let prepared = prepare_auto_unlock(&ks, v.vault_id()).unwrap();
    v.lock();
    assert!(apply_add(&mut v, &prepared, &[], &ks).is_err());
    assert_eq!(ks.len(), 0);
}

#[tokio::test]
async fn session_bound_quick_unlock_waits_for_another_method() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let dev = KeyStoreDevice(&ks);
    let mut v = new_vault(dir.path());
    let prepared = prepare_device(&dev, "laptop").await.unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    assert!(v.session_bound());
    // Fresh process: only the master password.
    assert!(!quick_allowed(true, v.slots(), false));
    let m = MethodsInfo::for_vault(&v, None);
    assert!(m.device && !m.device_ready && m.session_bound);
    // After an unlock, device unlock works until the process ends.
    assert!(quick_allowed(true, v.slots(), true));
    let session = QuickSession::after_unlock(&v);
    assert!(MethodsInfo::for_vault(&v, Some(&session)).device_ready);
    // Not tied to the session: as before.
    assert!(quick_allowed(false, v.slots(), false));

    // Without a method that opens the vault after a restart, device unlock must stay
    // usable (here: a Windows Hello-like slot instead of the password).
    let mut w = Vault::create(
        dir.path().join("w.vault"),
        &CreateOptions {
            password: None,
            kdf: KdfParams::insecure_for_tests(),
            slots: vec![vault::NewSlot {
                kind: SlotKind::Device,
                label: String::new(),
                meta: json!({"type": "windowsHello"}),
                kdf: None,
                secret: SlotSecret::factor(&[9u8; 32]),
            }],
        },
    )
    .unwrap();
    assert!(quick_allowed(true, w.slots(), false));
    w.lock();
}

#[test]
fn session_pin_attempts_are_counted_in_memory() {
    let dir = tempfile::tempdir().unwrap();
    let mut v = new_vault(dir.path());
    v.set_quick_pin(pins().0.as_bytes(), KdfParams::insecure_for_tests())
        .unwrap();
    // No session yet (e.g. after a restart): the PIN is set up but cannot be used.
    let m = MethodsInfo::for_vault(&v, None);
    assert!(m.pin && m.session_pin && !m.pin_ready && m.pin_attempts_left == 0);
    assert!(begin_quick_attempt(None).is_err());

    let mut session = QuickSession::after_unlock(&v);
    assert!(MethodsInfo::for_vault(&v, Some(&session)).pin_ready);
    v.lock();
    for left in (0..vault::MAX_PIN_ATTEMPTS).rev() {
        let wrap = begin_quick_attempt(Some(&mut session)).unwrap();
        let r = v.unlock_quick(&wrap, pins().1.as_bytes());
        assert!(matches!(r, Err(VaultError::Authentication)));
        end_quick_attempt(Some(&mut session), &r);
        assert_eq!(session.pin_attempts_left(), left);
    }
    // The wrap is gone: even the right PIN needs another unlock first.
    assert!(session.pin.is_none());
    let err = begin_quick_attempt(Some(&mut session)).unwrap_err();
    assert_eq!(err.code, ErrorCode::Authentication);
    // The session PIN itself stays in the file for the next session.
    assert!(v.has_quick_pin());
    v.unlock_with_password(master().as_bytes()).unwrap();
    let mut session = QuickSession::after_unlock(&v);
    v.lock();
    let wrap = begin_quick_attempt(Some(&mut session)).unwrap();
    let r = v.unlock_quick(&wrap, pins().0.as_bytes());
    end_quick_attempt(Some(&mut session), &r);
    r.unwrap();
    assert_eq!(session.failures, 0);
}

#[test]
fn a_stored_pin_becomes_a_session_pin_after_its_next_use() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore::default();
    let mut v = new_vault(dir.path());
    let vault_id = v.vault_id();
    // A PIN stored by an earlier version (or with the setting off).
    v.set_session_bound(false).unwrap();
    let prepared = prepare_pin(&ks, vault_id, &pins().0).unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    v.lock();
    let inputs = pin_input(v.slots(), &ks, vault_id, &pins().0).unwrap();
    apply_unlock(&mut v, &inputs, &ks).unwrap();
    // Not tied to the session: nothing changes.
    migrate_pin(&mut v, &inputs, &ks).unwrap();
    assert!(v.slot_of(SlotKind::Pin).is_some() && !v.has_quick_pin());

    v.set_session_bound(true).unwrap();
    migrate_pin(&mut v, &inputs, &ks).unwrap();
    assert!(v.slot_of(SlotKind::Pin).is_none());
    assert!(v.has_quick_pin());
    assert_eq!(ks.len(), 0, "the PIN's device secret left the key store");
    let session = QuickSession::after_unlock(&v);
    v.lock();
    v.unlock_quick(session.pin.as_ref().unwrap(), pins().0.as_bytes())
        .unwrap();
}

#[test]
fn a_stored_pin_is_held_by_the_tpm_where_there_is_one() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore(Mutex::default(), Some(FakeTpm::default()));
    let tpm = ks.1.as_ref().unwrap();
    let mut v = new_vault(dir.path());
    v.set_session_bound(false).unwrap();
    let vault_id = v.vault_id();
    let prepared = prepare_pin(&ks, vault_id, &pins().0).unwrap();
    apply_add(&mut v, &prepared, &[], &ks).unwrap();
    // Nothing in the key store: the secret sits behind the TPM key.
    assert_eq!(ks.len(), 0);
    assert_eq!(tpm.keys.lock().unwrap().len(), 1);
    let slot = v.slot_of(SlotKind::Pin).unwrap().clone();
    assert_eq!(slot.meta["type"], PIN_TPM);
    v.lock();

    let ok = pin_input(v.slots(), &ks, vault_id, &pins().0).unwrap();
    apply_unlock(&mut v, &ok, &ks).unwrap();
    v.lock();
    // A wrong PIN is refused by the TPM and still counted by the vault, which removes the
    // slot and the TPM key at the limit.
    for left in (1..5).rev() {
        let bad = pin_input(v.slots(), &ks, vault_id, &pins().1).unwrap();
        let err = apply_unlock(&mut v, &bad, &ks).unwrap_err();
        assert_eq!(err.code, ErrorCode::Authentication);
        assert_eq!(MethodsInfo::of(v.slots()).pin_attempts_left, left);
    }
    let bad = pin_input(v.slots(), &ks, vault_id, &pins().1).unwrap();
    assert!(apply_unlock(&mut v, &bad, &ks).is_err());
    assert!(v.slot_of(SlotKind::Pin).is_none());
    assert_eq!(*tpm.wrong.lock().unwrap(), 5);
    assert!(tpm.keys.lock().unwrap().is_empty());
}

#[test]
fn removing_a_tpm_pin_deletes_its_key() {
    let dir = tempfile::tempdir().unwrap();
    let ks = MemKeyStore(Mutex::default(), Some(FakeTpm::default()));
    let mut v = new_vault(dir.path());
    let prepared = prepare_pin(&ks, v.vault_id(), &pins().0).unwrap();
    let id = apply_add(&mut v, &prepared, &[], &ks).unwrap();
    apply_remove(&mut v, id, &ks).unwrap();
    assert!(ks.1.as_ref().unwrap().keys.lock().unwrap().is_empty());
}
