// SPDX-License-Identifier: GPL-3.0-or-later
//! CRUD commands for vault entities, plus secret storage.
//!
//! Secrets flow **one way**: the UI can store a secret and receives an opaque [`SecretRef`],
//! but there is no command that returns secret material to the UI.

use crate::commands::blocking;
use crate::error::{CmdError, CmdResult, JsonValue};
use core_model::{
    Group, GroupId, Host, HostId, Identity, KeyMeta, KnownHost, PackageId, PortForwardRule,
    ResolvedConfig, Resolver, Runbook, SecretRef, Snippet, SnippetPackage,
};
use serde::Serialize;
use specta::Type;
use std::collections::BTreeSet;
use tauri::{AppHandle, Emitter};
use vault::Vault;
use zeroize::Zeroizing;

/// Event emitted whenever vault data changes so every window can refresh.
pub const VAULT_CHANGED: &str = "vault://changed";

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct VaultChanged {
    pub kind: String,
}

/// [`VaultChanged`] for a settings document: says which, so that only what reads it is
/// refreshed (some documents change all the time, e.g. the open tabs).
#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct SettingsChanged {
    /// Always `settings`.
    pub kind: &'static str,
    pub name: String,
}

fn notify_settings(app: &AppHandle, name: &str) {
    let _ = app.emit(
        VAULT_CHANGED,
        SettingsChanged {
            kind: "settings",
            name: name.to_owned(),
        },
    );
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn notify(app: &AppHandle, kind: &str) {
    let _ = app.emit(
        VAULT_CHANGED,
        VaultChanged {
            kind: kind.to_owned(),
        },
    );
}

// --- Saved passwords ---------------------------------------------------------------------------
//
// The UI may be compromised (docs/security/app-isolation.md), so it must not be able to send a
// secret to a server of its choosing by saving a host, group or identity that refers to it:
// - a password reference must be one [`store_secret`] created in this run (typed by the user)
//   or one a host, group or identity already uses as a password. Other secrets (private keys,
//   passphrases, cloud and sync credentials) never become a password.
// - which saved password may go to which server is tracked in `crate::password_routes`: a
//   password typed for a host may go to it; any other new pairing is confirmed in a native
//   dialog before the first connection.

/// Secrets [`store_secret`] created in this run that no saved entity uses yet.
static FRESH_SECRETS: parking_lot::Mutex<BTreeSet<SecretRef>> =
    parking_lot::const_mutex(BTreeSet::new());

/// Checks the password references of a host, group or identity about to be saved, and lets
/// the passwords typed for it go where it sends them.
fn guard_passwords(
    v: &mut Vault,
    passwords: &[SecretRef],
    apply: impl FnOnce(&mut Sign),
) -> CmdResult<()> {
    if passwords.is_empty() {
        return Ok(());
    }
    let before: Sign = (v.list()?, v.list()?, v.list()?);
    let known = crate::password_routes::known_passwords(&before.0, &before.1, &before.2);
    let mut fresh = FRESH_SECRETS.lock();
    if passwords
        .iter()
        .any(|p| !known.contains(p) && !fresh.contains(p))
    {
        return Err(CmdError::invalid(
            "this sign-in refers to a secret that is not a saved password; enter the password \
             again",
        ));
    }
    let typed: Vec<SecretRef> = passwords
        .iter()
        .copied()
        .filter(|p| fresh.contains(p))
        .collect();
    if !typed.is_empty() {
        let mut after = before;
        apply(&mut after);
        let routes = crate::password_routes::routes(&after.0, &after.1, &after.2)
            .into_iter()
            .filter(|(p, _)| typed.contains(p));
        crate::password_routes::approve(v, routes)?;
        for p in &typed {
            fresh.remove(p);
        }
    }
    Ok(())
}

/// The vault's hosts, groups and identities.
type Sign = (Vec<Host>, Vec<Group>, Vec<Identity>);

fn upsert<T: Clone>(list: &mut Vec<T>, item: &T, same: impl Fn(&T) -> bool) {
    match list.iter_mut().find(|x| same(x)) {
        Some(x) => *x = item.clone(),
        None => list.push(item.clone()),
    }
}

fn guard_host(v: &mut Vault, e: &Host) -> CmdResult<()> {
    let passwords = crate::password_routes::config_passwords(&e.config);
    guard_passwords(v, &passwords, |s| upsert(&mut s.0, e, |x| x.id == e.id))
}

fn guard_group(v: &mut Vault, e: &Group) -> CmdResult<()> {
    let passwords = crate::password_routes::config_passwords(&e.config);
    guard_passwords(v, &passwords, |s| upsert(&mut s.1, e, |x| x.id == e.id))
}

fn guard_identity(v: &mut Vault, e: &Identity) -> CmdResult<()> {
    let passwords: Vec<SecretRef> = e.password.into_iter().collect();
    guard_passwords(v, &passwords, |s| upsert(&mut s.2, e, |x| x.id == e.id))
}

/// For entities without passwords.
#[allow(clippy::unnecessary_wraps)]
fn no_guard<T>(_: &mut Vault, _: &T) -> CmdResult<()> {
    Ok(())
}

macro_rules! crud {
    ($ty:ty, $list:ident, $save:ident, $delete:ident, $kind:literal, $guard:path, |$e:ident| $touch:block) => {
        #[tauri::command]
        #[specta::specta]
        pub async fn $list(app: AppHandle) -> CmdResult<Vec<$ty>> {
            blocking(app, |state| state.with_vault(|v| Ok(v.list::<$ty>()?))).await
        }

        #[tauri::command]
        #[specta::specta]
        pub async fn $save(app: AppHandle, entity: $ty) -> CmdResult<$ty> {
            let mut $e = entity;
            $touch;
            let saved = $e;
            let (changed, saved) = blocking(app.clone(), move |state| {
                let changed = state.with_vault(|v| {
                    $guard(v, &saved)?;
                    Ok(v.put(&saved)?)
                })?;
                Ok((changed, saved))
            })
            .await?;
            if changed {
                notify(&app, $kind);
            }
            Ok(saved)
        }

        #[allow(dead_code, reason = "some kinds wrap deletion in a custom command")]
        #[tauri::command]
        #[specta::specta]
        pub async fn $delete(app: AppHandle, id: String) -> CmdResult<bool> {
            let deleted = blocking(app.clone(), move |state| {
                state.with_vault(|v| Ok(v.delete::<$ty>(&id)?))
            })
            .await?;
            if deleted {
                notify(&app, $kind);
            }
            Ok(deleted)
        }
    };
}

crud!(
    Host,
    list_hosts,
    save_host,
    delete_host_record,
    "host",
    guard_host,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
        e.tags.sort_unstable_by_key(|t| t.to_lowercase());
        e.tags.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    }
);
crud!(
    Group,
    list_groups,
    save_group_record,
    delete_group_record,
    "group",
    guard_group,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
    }
);
crud!(
    Identity,
    list_identities,
    save_identity,
    delete_identity,
    "identity",
    guard_identity,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
    }
);
crud!(
    KeyMeta,
    list_keys,
    save_key_meta,
    delete_key_meta,
    "key",
    no_guard,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
    }
);
crud!(
    Snippet,
    list_snippets,
    save_snippet,
    delete_snippet,
    "snippet",
    no_guard,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
    }
);
crud!(
    Runbook,
    list_runbooks,
    save_runbook,
    delete_runbook_record,
    "runbook",
    no_guard,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
        e.tags.sort_unstable_by_key(|t| t.to_lowercase());
        e.tags.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
    }
);
crud!(
    SnippetPackage,
    list_packages,
    save_package,
    delete_package_record,
    "package",
    no_guard,
    |e| {
        if e.created_at == 0 {
            e.created_at = now_ms();
        }
    }
);
crud!(
    PortForwardRule,
    list_forwards,
    save_forward,
    delete_forward,
    "forward",
    no_guard,
    |e| {
        let now = now_ms();
        if e.created_at == 0 {
            e.created_at = now;
        }
        e.updated_at = now;
    }
);
crud!(
    KnownHost,
    list_known_hosts,
    save_known_host,
    delete_known_host,
    "knownHost",
    no_guard,
    |e| {
        if e.added_at == 0 {
            e.added_at = now_ms();
        }
    }
);

/// Saves a group, rejecting parent changes that would create a cycle.
#[tauri::command]
#[specta::specta]
pub async fn save_group(app: AppHandle, entity: Group) -> CmdResult<Group> {
    let checked = entity.clone();
    blocking(app.clone(), move |state| {
        state.with_vault(|v| {
            let hosts = v.list::<Host>()?;
            let mut groups = v.list::<Group>()?;
            groups.retain(|g| g.id != checked.id);
            groups.push(checked.clone());
            let r = Resolver::new(&hosts, &groups);
            if let Some(parent) = checked.parent
                && r.would_create_cycle(checked.id, Some(parent))
            {
                return Err(CmdError::invalid(
                    "a group cannot be moved into its own subgroup",
                ));
            }
            Ok(())
        })
    })
    .await?;
    save_group_record(app, entity).await
}

/// Deletes a group. Child groups and hosts move up to the deleted group's parent.
#[tauri::command]
#[specta::specta]
pub async fn delete_group(app: AppHandle, id: String) -> CmdResult<bool> {
    let gid: GroupId = id
        .parse()
        .map_err(|_| CmdError::invalid("invalid group id"))?;
    let deleted = blocking(app.clone(), move |state| {
        state.with_vault(|v| {
            let Some(group) = v.get::<Group>(&id)? else {
                return Ok(false);
            };
            for mut h in v.list::<Host>()? {
                if h.group == Some(gid) {
                    h.group = group.parent;
                    h.updated_at = now_ms();
                    v.put(&h)?;
                }
            }
            for mut g in v.list::<Group>()? {
                if g.parent == Some(gid) {
                    g.parent = group.parent;
                    g.updated_at = now_ms();
                    v.put(&g)?;
                }
            }
            Ok(v.delete::<Group>(&id)?)
        })
    })
    .await?;
    if deleted {
        notify(&app, "group");
        notify(&app, "host");
    }
    Ok(deleted)
}

/// Deletes a host together with its inline secrets and port-forwarding rules.
#[tauri::command]
#[specta::specta]
pub async fn delete_host(app: AppHandle, id: String) -> CmdResult<bool> {
    let hid: HostId = id
        .parse()
        .map_err(|_| CmdError::invalid("invalid host id"))?;
    let deleted = blocking(app.clone(), move |state| {
        state.with_vault(|v| {
            let Some(host) = v.get::<Host>(&id)? else {
                return Ok(false);
            };
            if let Some(core_model::Credential::Inline {
                password: Some(secret),
                ..
            }) = &host.config.ssh.credential
            {
                v.delete_secret(*secret)?;
            }
            for rule in v.list::<PortForwardRule>()? {
                if rule.host == hid {
                    v.delete::<PortForwardRule>(&rule.id.to_string())?;
                }
            }
            Ok(v.delete::<Host>(&id)?)
        })
    })
    .await?;
    if deleted {
        notify(&app, "host");
        notify(&app, "forward");
    }
    Ok(deleted)
}

/// Deletes a snippet package. Its snippets stay and no longer belong to a package.
#[tauri::command]
#[specta::specta]
pub async fn delete_package(app: AppHandle, id: String) -> CmdResult<bool> {
    let pid: PackageId = id
        .parse()
        .map_err(|_| CmdError::invalid("invalid package id"))?;
    let deleted = blocking(app.clone(), move |state| {
        state.with_vault(|v| {
            if v.get::<SnippetPackage>(&id)?.is_none() {
                return Ok(false);
            }
            for mut s in v.list::<Snippet>()? {
                if s.package == Some(pid) {
                    s.package = None;
                    s.updated_at = now_ms();
                    v.put(&s)?;
                }
            }
            Ok(v.delete::<SnippetPackage>(&id)?)
        })
    })
    .await?;
    if deleted {
        notify(&app, "package");
        notify(&app, "snippet");
    }
    Ok(deleted)
}

/// Returns the effective configuration of a host after group inheritance.
#[tauri::command]
#[specta::specta]
pub async fn resolve_host(app: AppHandle, id: String) -> CmdResult<ResolvedConfig> {
    let hid: HostId = id
        .parse()
        .map_err(|_| CmdError::invalid("invalid host id"))?;
    blocking(app, move |state| {
        state.with_vault(|v| {
            let hosts = v.list::<Host>()?;
            let groups = v.list::<Group>()?;
            Ok(Resolver::new(&hosts, &groups).resolve(hid)?)
        })
    })
    .await
}

/// Stores a secret (password, token, passphrase). Returns an opaque reference.
#[tauri::command]
#[specta::specta]
pub async fn store_secret(
    app: AppHandle,
    value: String,
    existing: Option<SecretRef>,
    device_only: bool,
) -> CmdResult<SecretRef> {
    let value = Zeroizing::new(value);
    blocking(app, move |state| {
        state.with_vault(|v| {
            if let Some(id) = existing {
                v.update_secret(id, value.as_bytes(), device_only)?;
                return Ok(id);
            }
            let id = v.put_secret(value.as_bytes(), device_only)?;
            FRESH_SECRETS.lock().insert(id);
            Ok(id)
        })
    })
    .await
}

/// Deletes a stored secret.
#[tauri::command]
#[specta::specta]
pub async fn delete_secret(app: AppHandle, id: SecretRef) -> CmdResult<bool> {
    blocking(app, move |state| {
        state.with_vault(|v| Ok(v.delete_secret(id)?))
    })
    .await
}

/// Reads a settings document (non-secret application preferences).
#[tauri::command]
#[specta::specta]
pub async fn get_settings(app: AppHandle, name: String) -> CmdResult<Option<JsonValue>> {
    validate_settings_name(&name)?;
    blocking(app, move |state| {
        state.with_vault(|v| Ok(v.get_settings(&name)?.map(JsonValue)))
    })
    .await
}

/// Writes a settings document.
#[tauri::command]
#[specta::specta]
pub async fn save_settings(
    app: AppHandle,
    name: String,
    value: JsonValue,
    device_only: bool,
) -> CmdResult<()> {
    validate_settings_name(&name)?;
    let doc = name.clone();
    let changed = blocking(app.clone(), move |state| {
        state.with_vault(|v| Ok(v.put_settings(&doc, &value.0, device_only)?))
    })
    .await?;
    if changed {
        notify_settings(&app, &name);
    }
    Ok(())
}

/// Deletes a settings document (a device-only one leaves nothing of it behind, see
/// [`vault::Vault::delete_settings`]).
#[tauri::command]
#[specta::specta]
pub async fn delete_settings(app: AppHandle, name: String) -> CmdResult<()> {
    validate_settings_name(&name)?;
    let doc = name.clone();
    let changed = blocking(app.clone(), move |state| {
        state.with_vault(|v| Ok(v.delete_settings(&doc)?))
    })
    .await?;
    if changed {
        notify_settings(&app, &name);
    }
    Ok(())
}

/// The names of the settings documents starting with `prefix` (e.g. the saved output of
/// terminals, to remove those no tab will show again). Those of the core are left out.
#[tauri::command]
#[specta::specta]
pub async fn list_settings(app: AppHandle, prefix: String) -> CmdResult<Vec<String>> {
    // A prefix of a name the UI may use (see `validate_settings_name`).
    if prefix.is_empty()
        || prefix.len() > 64
        || !prefix
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(CmdError::invalid("invalid settings name"));
    }
    let names = blocking(app, move |state| {
        state.with_vault(|v| Ok(v.settings_names(&prefix)?))
    })
    .await?;
    Ok(names
        .into_iter()
        .filter(|n| !core_owned_settings(n))
        .collect())
}

/// Settings documents only the core reads and writes: they hold secret references or decide
/// where secrets go, so the UI's settings commands cannot touch them.
fn core_owned_settings(name: &str) -> bool {
    name == crate::password_routes::SETTINGS
        || name == crate::agent::SETTINGS_DOC
        || name == crate::commands::sync::TARGETS
        || name.starts_with(sync::STATE_SETTINGS_PREFIX)
}

fn validate_settings_name(name: &str) -> CmdResult<()> {
    if core_owned_settings(name) {
        return Err(CmdError::invalid(
            "this settings document belongs to Termwire itself",
        ));
    }
    if name.is_empty()
        || name.len() > 64
        || !name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(CmdError::invalid("invalid settings name"));
    }
    Ok(())
}
