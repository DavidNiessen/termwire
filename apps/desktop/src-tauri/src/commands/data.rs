// SPDX-License-Identifier: GPL-3.0-or-later
//! Importing from other clients and cloud inventories.

use crate::commands::blocking;
use crate::commands::entities::{VAULT_CHANGED, VaultChanged};
use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::state::AppState;
use core_model::{CloudIntegration, CloudProvider, Group, GroupId, Host, IntegrationId};
use importers::{Format, ImportBundle};
use serde::{Deserialize, Serialize};
use specta::Type;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Emitter, State};
use zeroize::Zeroizing;

const MAX_FILE: u64 = 16 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Deserialize, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub enum ImportFormat {
    OpenSshConfig,
    KnownHosts,
    Csv,
    PuttyReg,
    MobaXterm,
    SecureCrtXml,
}

impl From<ImportFormat> for Format {
    fn from(f: ImportFormat) -> Self {
        match f {
            ImportFormat::OpenSshConfig => Self::OpenSshConfig,
            ImportFormat::KnownHosts => Self::KnownHosts,
            ImportFormat::Csv => Self::Csv,
            ImportFormat::PuttyReg => Self::PuttyReg,
            ImportFormat::MobaXterm => Self::MobaXterm,
            ImportFormat::SecureCrtXml => Self::SecureCrtXml,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ImportSummary {
    pub hosts: u32,
    pub groups: u32,
    pub keys: u32,
    pub known_hosts: u32,
    pub forwards: u32,
    pub warnings: Vec<String>,
}

fn notify_all(app: &AppHandle) {
    for kind in ["host", "group", "key", "identity", "knownHost", "forward"] {
        let _ = app.emit(VAULT_CHANGED, VaultChanged { kind: kind.into() });
    }
}

/// `\\server\share`, `//server/share`, `\\?\…`, `\\.\…` and `\??\…`: on Windows these open a
/// network share (sending the user's NTLM credentials to the server) or a raw device.
pub(crate) fn is_unc_or_device_path(path: &str) -> bool {
    let sep = |c: Option<char>| matches!(c, Some('\\' | '/'));
    let mut chars = path.chars();
    (sep(chars.next()) && sep(chars.next())) || path.starts_with(r"\??\")
}

/// Refuses paths that Windows would resolve to a network share or a device.
pub(crate) fn check_local_path(path: &Path) -> CmdResult<()> {
    if cfg!(windows) && is_unc_or_device_path(&path.to_string_lossy()) {
        return Err(CmdError::invalid(
            "network and device paths are not supported",
        ));
    }
    Ok(())
}

/// Reads a regular local file of at most `max` bytes. The limit is enforced while reading:
/// some files (e.g. under /proc) report a length of 0.
pub(crate) fn read_bounded(path: &Path, max: u64) -> CmdResult<Vec<u8>> {
    use std::io::Read as _;
    check_local_path(path)?;
    // Checked before opening, so that FIFOs and devices are never opened.
    if !std::fs::metadata(path)?.is_file() {
        return Err(CmdError::invalid("not a file"));
    }
    let file = std::fs::File::open(path)?;
    if !file.metadata()?.is_file() {
        return Err(CmdError::invalid("not a file"));
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes)?;
    if bytes.len() as u64 > max {
        return Err(CmdError::invalid(format!(
            "the file is too large (max {} KiB)",
            max / 1024
        )));
    }
    Ok(bytes)
}

pub(crate) fn read_limited(path: &Path) -> CmdResult<Vec<u8>> {
    read_bounded(path, MAX_FILE)
}

/// Asks for a file to open in the native dialog, so the path comes from the user and never
/// from the UI. `None` when cancelled.
pub(crate) async fn pick_open_path(window: &tauri::Window, title: &str) -> Option<PathBuf> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    file_dialog(window, title).pick_file(move |p| {
        let _ = tx.send(p);
    });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok())
}

/// Asks for a destination in the native save dialog (see [`pick_open_path`]).
pub(crate) async fn pick_save_path(
    window: &tauri::Window,
    title: &str,
    file_name: &str,
    filter: (&str, &[&str]),
) -> Option<PathBuf> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    file_dialog(window, title)
        .set_file_name(file_name)
        .add_filter(filter.0, filter.1)
        .save_file(move |p| {
            let _ = tx.send(p);
        });
    rx.await.ok().flatten().and_then(|p| p.into_path().ok())
}

fn file_dialog(
    window: &tauri::Window,
    title: &str,
) -> tauri_plugin_dialog::FileDialogBuilder<tauri::Wry> {
    use tauri_plugin_dialog::DialogExt as _;
    let title: String = title
        .chars()
        .filter(|c| !c.is_control())
        .take(120)
        .collect();
    let builder = window.dialog().file().set_title(title);
    #[cfg(desktop)]
    let builder = builder.set_parent(window);
    builder
}

fn ssh_dir() -> Option<PathBuf> {
    std::env::var_os("HOME")
        .or_else(|| std::env::var_os("USERPROFILE"))
        .map(|h| PathBuf::from(h).join(".ssh"))
}

/// Path of the user's OpenSSH client configuration, if it exists.
#[tauri::command]
#[specta::specta]
pub async fn default_ssh_config_path() -> Option<String> {
    tauri::async_runtime::spawn_blocking(|| {
        let p = ssh_dir()?.join("config");
        p.is_file().then(|| p.to_string_lossy().into_owned())
    })
    .await
    .ok()
    .flatten()
}

/// Stores an import bundle in the vault (secrets first, then entities).
fn apply_bundle(state: &AppState, bundle: ImportBundle) -> CmdResult<ImportSummary> {
    let mut summary = ImportSummary {
        warnings: bundle.warnings.iter().map(ToString::to_string).collect(),
        ..ImportSummary::default()
    };
    let key_files: Vec<_> = bundle.keys;
    // One transaction for the whole import rather than one per record. A host the vault
    // refuses (it does not validate) is left out with a warning; a write that fails (a full
    // disk) fails the whole batch, also when it is a host's, and nothing is imported.
    state.with_vault(|v| {
        v.batch(|v| {
            for s in &bundle.secrets {
                v.update_secret(s.slot, &s.value, false)?;
            }
            for g in &bundle.groups {
                if v.put(g)? {
                    summary.groups += 1;
                }
            }
            for h in &bundle.hosts {
                match v.put(h) {
                    Ok(true) => summary.hosts += 1,
                    Ok(false) => {}
                    Err(e) => summary.warnings.push(format!("{}: {e}", h.label)),
                }
            }
            for i in &bundle.identities {
                v.put(i)?;
            }
            for k in &bundle.known_hosts {
                if v.put(k)? {
                    summary.known_hosts += 1;
                }
            }
            for f in &bundle.forwards {
                if v.put(f)? {
                    summary.forwards += 1;
                }
            }
            Ok(())
        })
    })?;
    for key in key_files {
        match crate::commands::keys::import_key_file(state, &key) {
            Ok(()) => summary.keys += 1,
            Err(e) => summary
                .warnings
                .push(format!("key {}: {}", key.label, e.message)),
        }
    }
    Ok(summary)
}

/// Imports a file from another client. `format` is detected when `None`.
#[tauri::command]
#[specta::specta]
pub async fn import_file(
    app: AppHandle,
    path: String,
    format: Option<ImportFormat>,
) -> CmdResult<ImportSummary> {
    let summary = blocking(app.clone(), move |state| import(state, path, format)).await?;
    notify_all(&app);
    Ok(summary)
}

fn import(
    state: &AppState,
    path: String,
    format: Option<ImportFormat>,
) -> CmdResult<ImportSummary> {
    let path = PathBuf::from(path);
    let bytes = read_limited(&path)?;
    let format: Format = match format {
        Some(f) => f.into(),
        None => importers::detect_format(&bytes)
            .ok_or_else(|| CmdError::invalid("the file format was not recognised"))?,
    };
    let bundle = if matches!(format, Format::OpenSshConfig) {
        let main = String::from_utf8_lossy(&bytes).into_owned();
        let base = path.parent().map(Path::to_path_buf).or_else(ssh_dir);
        importers::ssh_config::parse_with_includes(&main, |inc| {
            let expanded = inc.strip_prefix("~/").map_or_else(
                || PathBuf::from(inc),
                |rest| {
                    ssh_dir()
                        .and_then(|d| d.parent().map(|h| h.join(rest)))
                        .unwrap_or_default()
                },
            );
            let full = if expanded.is_absolute() {
                expanded
            } else {
                base.clone()?.join(expanded)
            };
            read_limited(&full)
                .ok()
                .map(|b| String::from_utf8_lossy(&b).into_owned())
        })
    } else {
        importers::import(format, &bytes)
    }
    .map_err(|e| CmdError::invalid(e.to_string()))?;
    apply_bundle(state, bundle)
}

/// Settings key under which cloud reconciliation state is kept.
const MANAGED_STATE: &str = "managedState";

fn provider_from(s: &str) -> CmdResult<CloudProvider> {
    match s {
        "aws" => Ok(CloudProvider::Aws),
        "digitalocean" => Ok(CloudProvider::Digitalocean),
        "azure" => Ok(CloudProvider::Azure),
        _ => Err(CmdError::invalid("unknown provider")),
    }
}

/// Adds a cloud inventory integration (credentials stay on this device) and syncs it once.
/// Returns the number of hosts in the group after syncing.
#[tauri::command]
#[specta::specta]
pub async fn cloud_add_integration(
    app: AppHandle,
    state: State<'_, AppState>,
    provider: String,
    label: String,
    credentials: String,
    settings: BTreeMap<String, String>,
) -> CmdResult<u32> {
    let provider = provider_from(&provider)?;
    let credentials = Zeroizing::new(credentials);
    let label = if label.trim().is_empty() {
        format!("{provider:?}")
    } else {
        label
    };
    let id = state.with_vault(|v| {
        let secret = v.put_secret(credentials.as_bytes(), true)?;
        let mut group = Group::new(label.clone());
        let integration = CloudIntegration {
            id: IntegrationId::new(),
            label: label.clone(),
            provider,
            group: group.id,
            settings: settings
                .into_iter()
                .map(|(k, val)| (k, serde_json::Value::String(val)))
                .collect(),
            credentials: secret,
            sync_credentials: false,
            last_sync_at: None,
            last_error: None,
        };
        group.integration = Some(integration.id);
        v.put(&group)?;
        v.put(&integration)?;
        Ok(integration.id)
    })?;
    cloud_sync(app, state, id.to_string()).await
}

/// Re-syncs a cloud integration. Returns the number of hosts in its group.
#[tauri::command]
#[specta::specta]
pub async fn cloud_sync(app: AppHandle, state: State<'_, AppState>, id: String) -> CmdResult<u32> {
    let (integration, secret) = state.with_vault(|v| {
        let i = v
            .get::<CloudIntegration>(&id)?
            .ok_or_else(|| CmdError::not_found("integration not found"))?;
        let s = v.get_secret(i.credentials)?;
        Ok((i, s))
    })?;
    let result =
        cloud_inventory::fetch_inventory(integration.provider, &integration.settings, &secret)
            .await;
    drop(secret);
    let inventory = match result {
        Ok(inv) => inv,
        Err(e) => {
            let msg = e.to_string();
            state.with_vault(|v| {
                let mut i = integration.clone();
                i.last_error = Some(msg.clone());
                v.put(&i)?;
                Ok(())
            })?;
            return Err(CmdError::new(ErrorCode::Network, msg));
        }
    };
    let count = state.with_vault(|v| {
        let group: GroupId = integration.group;
        let existing: Vec<Host> = v
            .list::<Host>()?
            .into_iter()
            .filter(|h| h.group == Some(group))
            .collect();
        let previous = integration
            .settings
            .get(MANAGED_STATE)
            .and_then(|s| serde_json::from_value(s.clone()).ok())
            .unwrap_or_default();
        let diff = cloud_inventory::sync_group(&inventory, &existing, group, &previous);
        for h in diff.add.iter().chain(diff.update.iter()) {
            v.put(h)?;
        }
        for h in &diff.remove {
            v.delete::<Host>(&h.id.to_string())?;
        }
        let mut i = integration.clone();
        i.settings.insert(
            MANAGED_STATE.into(),
            serde_json::to_value(&diff.state).map_err(|e| CmdError::internal(e.to_string()))?,
        );
        i.last_sync_at = Some(
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_millis() as i64),
        );
        i.last_error = None;
        v.put(&i)?;
        let n = existing.len() + diff.add.len() - diff.remove.len();
        Ok(u32::try_from(n).unwrap_or(u32::MAX))
    })?;
    notify_all(&app);
    Ok(count)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn unc_and_device_paths_are_recognised() {
        for p in [
            r"\\server\share\id_ed25519",
            "//server/share/config",
            r"\/server\x",
            r"\\?\C:\Users\me\.ssh\id",
            r"\\?\UNC\server\share",
            r"\\.\pipe\x",
            r"\??\C:\x",
        ] {
            assert!(is_unc_or_device_path(p), "{p}");
        }
        for p in [
            r"C:\Users\me\.ssh\id",
            "/home/me/.ssh/id",
            r"\Users\me",
            "id_rsa",
        ] {
            assert!(!is_unc_or_device_path(p), "{p}");
        }
    }

    #[test]
    fn bounded_reads_stop_at_the_limit() {
        let dir = std::env::temp_dir().join(format!("termwire-read-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("f");
        std::fs::write(&file, [7u8; 10]).unwrap();
        assert_eq!(read_bounded(&file, 10).unwrap().len(), 10);
        assert!(read_bounded(&file, 9).is_err());
        assert!(read_bounded(&dir, 100).is_err());
        // procfs reports a length of 0 for files that are not empty.
        #[cfg(target_os = "linux")]
        assert!(read_bounded(Path::new("/proc/self/maps"), 1).is_err());
        std::fs::remove_dir_all(&dir).unwrap();
    }
}
