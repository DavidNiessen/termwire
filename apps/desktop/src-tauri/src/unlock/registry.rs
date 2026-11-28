// SPDX-License-Identifier: GPL-3.0-or-later
//! The vaults known on this device (`vaults.json` in the app data folder) and the startup
//! decision.
//!
//! Each vault is its own file `vaults/<name>.vault`; the files are the source of truth for
//! which vaults exist. The registry adds what the files cannot say without opening them —
//! the vault id and when it was last opened — and remembers the last selected vault. It
//! holds no secrets.
//!
//! **Auto-unlock at startup:** only the last selected vault, only once per process (a manual
//! lock or the auto-lock timeout shows the lock screen until the app is restarted), and only
//! if its header has an auto-unlock slot. The slot still needs its key from the OS key
//! store, so a vault without one can never skip the lock screen.

use crate::error::CmdResult;
use serde::{Deserialize, Serialize};
use std::path::Path;
use uuid::Uuid;

/// One known vault.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub name: String,
    #[serde(default)]
    pub id: Option<Uuid>,
    /// Milliseconds since the epoch.
    #[serde(default)]
    pub last_opened: Option<i64>,
}

/// The registry file.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Registry {
    #[serde(default)]
    pub vaults: Vec<Entry>,
    #[serde(default)]
    pub last_selected: Option<String>,
}

impl Registry {
    /// Reads the registry; a missing or unreadable file is an empty registry.
    pub fn load(path: &Path) -> Self {
        std::fs::read(path)
            .ok()
            .and_then(|b| serde_json::from_slice(&b).ok())
            .unwrap_or_default()
    }

    /// Writes the registry (atomically: temporary file, then rename).
    pub fn save(&self, path: &Path) -> CmdResult<()> {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_extension("json.tmp");
        std::fs::write(
            &tmp,
            serde_json::to_vec_pretty(self)
                .map_err(|e| crate::error::CmdError::internal(e.to_string()))?,
        )?;
        std::fs::rename(&tmp, path)?;
        Ok(())
    }

    /// Adds vault files that are not registered yet and drops entries without a file.
    pub fn reconcile(&mut self, on_disk: &[String]) {
        self.vaults.retain(|e| on_disk.contains(&e.name));
        for name in on_disk {
            if !self.vaults.iter().any(|e| &e.name == name) {
                self.vaults.push(Entry {
                    name: name.clone(),
                    id: None,
                    last_opened: None,
                });
            }
        }
        self.vaults.sort_by(|a, b| a.name.cmp(&b.name));
        if self
            .last_selected
            .as_ref()
            .is_some_and(|n| !on_disk.contains(n))
        {
            self.last_selected = None;
        }
    }

    /// Records that `name` was selected (shown on the lock screen or opened).
    pub fn select(&mut self, name: &str) {
        self.last_selected = Some(name.to_owned());
    }

    /// Records a successful unlock.
    pub fn opened(&mut self, name: &str, id: Uuid, now_ms: i64) {
        match self.vaults.iter_mut().find(|e| e.name == name) {
            Some(e) => {
                e.id = Some(id);
                e.last_opened = Some(now_ms);
            }
            None => self.vaults.push(Entry {
                name: name.to_owned(),
                id: Some(id),
                last_opened: Some(now_ms),
            }),
        }
        self.select(name);
    }

    /// The vault to show first: the last selected one, else the most recently opened, else
    /// the first by name.
    pub fn preferred(&self, on_disk: &[String]) -> Option<String> {
        if let Some(n) = &self.last_selected
            && on_disk.contains(n)
        {
            return Some(n.clone());
        }
        // Most recently opened; ties (never opened) go to the first name.
        self.vaults
            .iter()
            .filter(|e| on_disk.contains(&e.name))
            .max_by(|a, b| {
                a.last_opened
                    .cmp(&b.last_opened)
                    .then_with(|| b.name.cmp(&a.name))
            })
            .map(|e| e.name.clone())
            .or_else(|| on_disk.first().cloned())
    }
}

/// What to do when the app starts.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Startup {
    /// Show the lock screen for this vault (`None`: no vault yet, show "create").
    LockScreen(Option<String>),
    /// Try to open this vault with its auto-unlock slot (falls back to the lock screen).
    AutoUnlock(String),
}

/// Whether a vault may open without a prompt when the user switches to it: it needs an
/// auto-unlock slot, and must not have been locked by the user (or by auto-lock or sleep)
/// since the app started, unless they unlocked it again in between.
pub const fn may_auto_unlock(has_slot: bool, locked_by_user: bool) -> bool {
    has_slot && !locked_by_user
}

/// Decides between the lock screen and auto-unlock. `has_auto_unlock` reports whether a
/// vault's header has an auto-unlock slot; `first_in_process` is false after the app has
/// already been through startup once (e.g. the window reloaded after a manual lock).
pub fn startup_decision(
    registry: &Registry,
    on_disk: &[String],
    has_auto_unlock: impl Fn(&str) -> bool,
    first_in_process: bool,
) -> Startup {
    let Some(name) = registry.preferred(on_disk) else {
        return Startup::LockScreen(None);
    };
    // Only the vault the user had selected last may open by itself.
    let last = registry.last_selected.as_deref() == Some(name.as_str());
    if first_in_process && last && has_auto_unlock(&name) {
        Startup::AutoUnlock(name)
    } else {
        Startup::LockScreen(Some(name))
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    fn names(n: &[&str]) -> Vec<String> {
        n.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn startup_auto_unlocks_only_the_last_selected_vault_with_the_slot() {
        let disk = names(&["home", "work"]);
        let mut reg = Registry::default();
        reg.reconcile(&disk);
        // Nothing selected yet: lock screen even if a vault could auto-unlock.
        assert_eq!(
            startup_decision(&reg, &disk, |_| true, true),
            Startup::LockScreen(Some("home".into()))
        );
        reg.select("work");
        assert_eq!(
            startup_decision(&reg, &disk, |n| n == "work", true),
            Startup::AutoUnlock("work".into())
        );
        // The selected vault has no auto-unlock slot: never skip the lock screen, even if
        // another vault has one.
        assert_eq!(
            startup_decision(&reg, &disk, |n| n == "home", true),
            Startup::LockScreen(Some("work".into()))
        );
        // Once per process: after a manual lock the lock screen stays.
        assert_eq!(
            startup_decision(&reg, &disk, |_| true, false),
            Startup::LockScreen(Some("work".into()))
        );
    }

    #[test]
    fn switching_respects_manual_locks() {
        assert!(may_auto_unlock(true, false));
        assert!(!may_auto_unlock(true, true));
        assert!(!may_auto_unlock(false, false));
    }

    #[test]
    fn startup_without_vaults_creates_one() {
        let reg = Registry::default();
        assert_eq!(
            startup_decision(&reg, &[], |_| true, true),
            Startup::LockScreen(None)
        );
    }

    #[test]
    fn deleted_vaults_are_forgotten() {
        let mut reg = Registry::default();
        reg.reconcile(&names(&["a", "b"]));
        reg.opened("b", Uuid::nil(), 5);
        reg.reconcile(&names(&["a"]));
        assert_eq!(reg.vaults.len(), 1);
        assert_eq!(reg.last_selected, None);
        let disk = names(&["a"]);
        assert_eq!(
            startup_decision(&reg, &disk, |_| true, true),
            Startup::LockScreen(Some("a".into()))
        );
    }

    #[test]
    fn preferred_falls_back_to_most_recent() {
        let disk = names(&["a", "b", "c"]);
        let mut reg = Registry::default();
        reg.reconcile(&disk);
        reg.opened("c", Uuid::nil(), 10);
        reg.opened("b", Uuid::nil(), 20);
        reg.last_selected = None;
        assert_eq!(reg.preferred(&disk), Some("b".into()));
    }

    #[test]
    fn roundtrips_through_a_file_and_tolerates_garbage() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("vaults.json");
        assert_eq!(Registry::load(&path), Registry::default());
        let mut reg = Registry::default();
        reg.opened("x", Uuid::new_v4(), 1);
        reg.save(&path).unwrap();
        assert_eq!(Registry::load(&path), reg);
        std::fs::write(&path, b"{not json").unwrap();
        assert_eq!(Registry::load(&path), Registry::default());
    }
}
