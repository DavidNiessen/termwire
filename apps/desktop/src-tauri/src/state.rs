// SPDX-License-Identifier: GPL-3.0-or-later
//! Application state shared by all commands.

use crate::error::{CmdError, CmdResult, ErrorCode};
use parking_lot::Mutex;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use vault::Vault;

/// A vault's entry in [`AppState::sessions`]: its name and id.
pub type SessionKey = (String, uuid::Uuid);

/// Name of the active vault plus the open vault itself.
pub struct OpenVault {
    pub name: String,
    pub vault: Vault,
}

impl std::fmt::Debug for OpenVault {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("OpenVault")
            .field("name", &self.name)
            .finish_non_exhaustive()
    }
}

/// Global state managed by Tauri.
pub struct AppState {
    pub data_dir: PathBuf,
    pub vault: Arc<Mutex<Option<OpenVault>>>,
    /// Set once the startup decision (auto-unlock or lock screen) was made in this process.
    pub startup_done: std::sync::atomic::AtomicBool,
    /// Serializes changes to the vault registry file.
    pub registry_lock: Mutex<()>,
    /// The vault (by name) that was just opened with a recovery code: it needs a new master
    /// password before anything else.
    pub recovered: Mutex<Option<String>>,
    /// Vaults being deleted: never selected, opened or listed, so that nothing reopens a
    /// vault between closing it and removing its file (which Windows cannot remove while a
    /// handle is open).
    pub deleting: Mutex<std::collections::HashSet<String>>,
    /// Vaults unlocked since the app started, with their session PIN wrap: PIN and device
    /// unlock of a session-bound vault work only while it has an entry. Keyed by name and id
    /// (a restored copy of a vault keeps its id). Never written anywhere, so a restart needs
    /// another method first.
    pub sessions: Mutex<std::collections::HashMap<SessionKey, crate::unlock::QuickSession>>,
    /// Set by a lock that found the vault's slot empty because sync has borrowed the vault
    /// (`commands::sync::Borrowed`): the vault is locked when it is put back.
    pub lock_pending: Arc<std::sync::atomic::AtomicBool>,
    /// Set while sync has borrowed the unlocked vault out of the slot. Changed only with the
    /// slot's mutex held, so a lock always sees it: whatever the slot holds meanwhile (the
    /// lock screen may open a locked handle of the same vault), a lock sets
    /// [`Self::lock_pending`] so the borrowed vault is locked when it comes back.
    pub sync_borrowed: Arc<std::sync::atomic::AtomicBool>,
}

impl AppState {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            vault: Arc::new(Mutex::new(None)),
            startup_done: std::sync::atomic::AtomicBool::new(false),
            registry_lock: Mutex::new(()),
            recovered: Mutex::new(None),
            deleting: Mutex::new(std::collections::HashSet::new()),
            sessions: Mutex::new(std::collections::HashMap::new()),
            lock_pending: Arc::new(std::sync::atomic::AtomicBool::new(false)),
            sync_borrowed: Arc::new(std::sync::atomic::AtomicBool::new(false)),
        }
    }

    pub fn vaults_dir(&self) -> PathBuf {
        self.data_dir.join("vaults")
    }

    /// The registry of vaults known on this device (`vaults.json`).
    pub fn registry_path(&self) -> PathBuf {
        self.data_dir.join("vaults.json")
    }

    /// Loads the registry, reconciled with the vault files on disk, applies `f` and saves it.
    pub fn update_registry<T>(
        &self,
        f: impl FnOnce(&mut crate::unlock::registry::Registry) -> T,
    ) -> CmdResult<T> {
        let _guard = self.registry_lock.lock();
        let path = self.registry_path();
        let loaded = crate::unlock::registry::Registry::load(&path);
        let mut reg = loaded.clone();
        reg.reconcile(&list_vault_files(&self.vaults_dir())?);
        let out = f(&mut reg);
        if reg != loaded || !path.exists() {
            reg.save(&path)?;
        }
        Ok(out)
    }

    /// The vaults on this device, without those being deleted.
    pub fn vault_names(&self) -> CmdResult<Vec<String>> {
        let mut names = list_vault_files(&self.vaults_dir())?;
        let deleting = self.deleting.lock();
        names.retain(|n| !deleting.contains(n));
        Ok(names)
    }

    pub fn vault_path(&self, name: &str) -> CmdResult<PathBuf> {
        validate_vault_name(name)?;
        Ok(self.vaults_dir().join(format!("{name}.vault")))
    }

    /// Runs `f` with the unlocked vault.
    pub fn with_vault<T>(&self, f: impl FnOnce(&mut Vault) -> CmdResult<T>) -> CmdResult<T> {
        let mut guard = self.vault.lock();
        let open = guard
            .as_mut()
            .ok_or_else(|| CmdError::new(ErrorCode::NoVault, "no vault is open"))?;
        if open.vault.is_locked() {
            return Err(CmdError::new(ErrorCode::Locked, "the vault is locked"));
        }
        f(&mut open.vault)
    }
}

/// Vault names become file names: keep them strictly alphanumeric to rule out traversal.
pub fn validate_vault_name(name: &str) -> CmdResult<()> {
    let ok = !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_');
    if ok {
        Ok(())
    } else {
        Err(CmdError::invalid(
            "vault names may only contain letters, digits, '-' and '_'",
        ))
    }
}

/// Lists vault names present in `dir`.
pub fn list_vault_files(dir: &Path) -> CmdResult<Vec<String>> {
    if !dir.exists() {
        return Ok(Vec::new());
    }
    let mut names = Vec::new();
    for entry in std::fs::read_dir(dir)? {
        let path = entry?.path();
        if path.extension().and_then(|e| e.to_str()) == Some("vault")
            && let Some(stem) = path.file_stem().and_then(|s| s.to_str())
            && validate_vault_name(stem).is_ok()
        {
            names.push(stem.to_owned());
        }
    }
    names.sort();
    Ok(names)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn vaults_being_deleted_are_not_listed() {
        let dir = tempfile::tempdir().unwrap();
        let state = AppState::new(dir.path().to_path_buf());
        std::fs::create_dir_all(state.vaults_dir()).unwrap();
        for n in ["personal", "work"] {
            std::fs::write(state.vault_path(n).unwrap(), b"").unwrap();
        }
        assert_eq!(state.vault_names().unwrap(), ["personal", "work"]);
        state.deleting.lock().insert("work".into());
        assert_eq!(state.vault_names().unwrap(), ["personal"]);
    }

    #[test]
    fn vault_names_are_safe() {
        assert!(validate_vault_name("personal").is_ok());
        assert!(validate_vault_name("work-2").is_ok());
        for bad in ["", "../x", "a/b", "a.b", "a b", &"x".repeat(65)] {
            assert!(validate_vault_name(bad).is_err(), "{bad}");
        }
    }
}
