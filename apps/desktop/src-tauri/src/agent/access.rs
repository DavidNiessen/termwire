// SPDX-License-Identifier: GPL-3.0-or-later
//! What the device knows about agent access before a vault is unlocked.
//!
//! The agent settings are a device-only document of each vault ([`super::SETTINGS_DOC`]), so
//! turning agent access on in one vault does not grant it in another. Before any vault is
//! unlocked the app (whether to listen, so agents learn that the vault is locked) and
//! `termwire mcp` (whether to start the app at all) only need to know whether some vault on
//! this device allows agents: the ids of those vaults are kept in [`ACCESS_FILE`], and
//! nothing else.
//!
//! Older versions kept every agent setting for the whole device in [`LEGACY_FILE`]. The first
//! vault unlocked afterwards that the file can belong to takes it over (see [`adopt_legacy`]),
//! and the file is removed.

use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::hash::BuildHasher;
use std::io;
use std::path::Path;
use uuid::Uuid;

use super::AgentSettings;
use super::endpoint::write_private;

/// The vaults on this device that allow agents (by id), in the app data directory.
pub const ACCESS_FILE: &str = "agent-access.json";
/// Where versions up to 0.15 kept the agent settings of the whole device.
pub const LEGACY_FILE: &str = "agent.json";

/// The contents of [`ACCESS_FILE`].
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(default)]
struct DeviceAccess {
    vaults: Vec<Uuid>,
}

fn read_access(data_dir: &Path) -> DeviceAccess {
    std::fs::read(data_dir.join(ACCESS_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}

/// Records whether vault `vault` allows agents.
pub fn set_allowed(data_dir: &Path, vault: Uuid, allowed: bool) -> io::Result<()> {
    let mut access = read_access(data_dir);
    let had = access.vaults.contains(&vault);
    if had == allowed {
        return Ok(());
    }
    if allowed {
        access.vaults.push(vault);
    } else {
        access.vaults.retain(|v| *v != vault);
    }
    let bytes = serde_json::to_vec_pretty(&access).map_err(io::Error::other)?;
    write_private(&data_dir.join(ACCESS_FILE), &bytes)
}

/// Whether some vault on this device allows agents (or the settings of an older version that
/// no vault took over yet do).
pub fn allowed_anywhere(data_dir: &Path) -> bool {
    !read_access(data_dir).vaults.is_empty() || read_legacy(data_dir).is_some_and(|s| s.enabled)
}

/// The settings an older version kept for the whole device, if they are still there.
pub fn read_legacy(data_dir: &Path) -> Option<AgentSettings> {
    std::fs::read(data_dir.join(LEGACY_FILE))
        .ok()
        .and_then(|b| serde_json::from_slice(&b).ok())
}

/// Removes the settings of an older version (taken over by a vault).
pub fn remove_legacy(data_dir: &Path) -> io::Result<()> {
    match std::fs::remove_file(data_dir.join(LEGACY_FILE)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
        _ => Ok(()),
    }
}

/// The settings of an older version as vault-owned settings, for a vault whose saved hosts are
/// `hosts` (ids), or `None` when they cannot be this vault's: they name saved hosts (those
/// agents may use, or whose links open without asking) and none of them is in it. Hosts it
/// does not have are left out.
pub fn adopt_legacy<S: BuildHasher>(
    legacy: &AgentSettings,
    hosts: &HashSet<String, S>,
) -> Option<AgentSettings> {
    let named = legacy.hosts.iter().chain(&legacy.link_hosts);
    let mut named = named.peekable();
    if named.peek().is_some() && !named.any(|h| hosts.contains(h)) {
        return None;
    }
    let mut adopted = legacy.clone();
    adopted.hosts.retain(|h| hosts.contains(h));
    adopted.link_hosts.retain(|h| hosts.contains(h));
    Some(adopted)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hosts(ids: &[&str]) -> HashSet<String> {
        ids.iter().map(|s| (*s).to_owned()).collect()
    }

    #[test]
    fn vaults_that_allow_agents_are_recorded_by_id() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let (a, b) = (Uuid::new_v4(), Uuid::new_v4());
        assert!(!allowed_anywhere(dir.path()));
        set_allowed(dir.path(), a, true).unwrap_or_else(|e| panic!("{e}"));
        set_allowed(dir.path(), a, true).unwrap_or_else(|e| panic!("{e}"));
        set_allowed(dir.path(), b, true).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(read_access(dir.path()).vaults, [a, b]);
        set_allowed(dir.path(), a, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(allowed_anywhere(dir.path()));
        set_allowed(dir.path(), b, false).unwrap_or_else(|e| panic!("{e}"));
        assert!(!allowed_anywhere(dir.path()));
        // Nothing but vault ids is written.
        let text =
            std::fs::read_to_string(dir.path().join(ACCESS_FILE)).unwrap_or_else(|e| panic!("{e}"));
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(&text).unwrap_or_else(|e| panic!("{e}")),
            serde_json::json!({ "vaults": [] })
        );
    }

    #[test]
    fn legacy_settings_count_until_a_vault_takes_them() {
        let dir = tempfile::tempdir().unwrap_or_else(|e| panic!("{e}"));
        let on = AgentSettings {
            enabled: true,
            ..AgentSettings::default()
        };
        let bytes = serde_json::to_vec(&on).unwrap_or_else(|e| panic!("{e}"));
        std::fs::write(dir.path().join(LEGACY_FILE), bytes).unwrap_or_else(|e| panic!("{e}"));
        assert!(allowed_anywhere(dir.path()));
        assert!(read_legacy(dir.path()).is_some_and(|s| s.enabled));
        remove_legacy(dir.path()).unwrap_or_else(|e| panic!("{e}"));
        remove_legacy(dir.path()).unwrap_or_else(|e| panic!("{e}"));
        assert!(!allowed_anywhere(dir.path()));
        assert!(read_legacy(dir.path()).is_none());
    }

    #[test]
    fn legacy_settings_go_to_a_vault_with_their_hosts() {
        let legacy = AgentSettings {
            enabled: true,
            all_hosts: false,
            hosts: vec!["h1".into(), "gone".into()],
            link_hosts: vec!["h2".into()],
            ..AgentSettings::default()
        };
        // A vault without any of the hosts named is another vault's.
        assert!(adopt_legacy(&legacy, &hosts(&["other"])).is_none());
        assert!(adopt_legacy(&legacy, &hosts(&[])).is_none());
        // One with some of them takes the settings, without the hosts it does not have.
        let adopted = adopt_legacy(&legacy, &hosts(&["h1", "x"])).unwrap_or_else(|| panic!());
        assert!(adopted.enabled && !adopted.all_hosts);
        assert_eq!(adopted.hosts, ["h1"]);
        assert!(adopted.link_hosts.is_empty());
        let adopted = adopt_legacy(&legacy, &hosts(&["h2"])).unwrap_or_else(|| panic!());
        assert!(adopted.hosts.is_empty());
        assert_eq!(adopted.link_hosts, ["h2"]);
        // Settings that name no host fit any vault.
        let plain = AgentSettings {
            enabled: true,
            ..AgentSettings::default()
        };
        assert!(adopt_legacy(&plain, &hosts(&[])).is_some_and(|s| s.enabled));
    }
}
