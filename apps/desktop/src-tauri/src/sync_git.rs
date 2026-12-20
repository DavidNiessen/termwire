// SPDX-License-Identifier: GPL-3.0-or-later
//! Git-over-SSH sync targets: the SSH side of [`sync::backends::SmartTransport`].
//!
//! The Git service runs on an exec channel of the app's own SSH engine, so a Git target
//! authenticates and verifies host keys exactly like a saved host:
//!
//! * credentials come from a vault identity or key chosen for the target (the system SSH
//!   agent on desktop when none is chosen), decrypted only while connecting;
//! * host keys are checked against Known Hosts with the default `Ask` policy: an unknown
//!   key is shown in the global host-key prompt (the same one SFTP and port forwarding
//!   use) and can be trusted and saved there; a changed key is reported as such.
//!
//! Each target has a local working repository under the app data directory; it is only a
//! cache of the remote branch and can be deleted at any time.
//!
//! # Pairing
//!
//! The referenced key is a vault entity, so a newly paired device only has it after its
//! first sync — which needs the key. The pairing offer therefore carries a *bootstrap*
//! credential for Git targets (the private key and passphrase, sealed with the pairing
//! code like any backend secret) and the Known Hosts entries of the Git server (inside the
//! backend configuration, which is bound to the code). The new device stores the bootstrap
//! as the target's secret and uses it after the referenced credential.

use crate::error::{CmdError, CmdResult};
use crate::net::{self, Asker};
use crate::sessions::resolve;
use async_trait::async_trait;
use core_model::{Credential, HostKeyPolicy, Identity, KeyMeta, KeyStorage, KnownHost};
use serde::{Deserialize, Serialize};
use ssh_engine::{AuthMethod, CloseCategory, ConnectOptions, Connection, Zeroizing};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use sync::SyncError;
use sync::backends::{GitConnector, GitService, ServiceConnection, SshRemote};
use tauri::AppHandle;
use zeroize::Zeroize;

/// Directory of the local working repository of target `id`.
pub fn repo_dir(data_dir: &Path, id: &str) -> CmdResult<PathBuf> {
    let id: uuid::Uuid = id
        .parse()
        .map_err(|_| CmdError::invalid("invalid sync target id"))?;
    Ok(data_dir.join("sync").join("git").join(id.to_string()))
}

/// Credential handed to a paired device for its first sync (see the module docs).
#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Bootstrap {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    private_key: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    passphrase: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
}

impl Drop for Bootstrap {
    fn drop(&mut self) {
        for s in [
            &mut self.private_key,
            &mut self.passphrase,
            &mut self.password,
        ]
        .into_iter()
        .flatten()
        {
            s.zeroize();
        }
    }
}

fn secret_string(v: &vault::Vault, r: core_model::SecretRef) -> CmdResult<String> {
    Ok(String::from_utf8_lossy(&v.get_secret(r)?).into_owned())
}

/// `(username, password, keys)` of a credential, as far as the vault knows it.
fn resolve_credential(
    v: &vault::Vault,
    credential: Option<&Credential>,
) -> CmdResult<(
    Option<String>,
    Option<core_model::SecretRef>,
    Vec<core_model::KeyId>,
)> {
    Ok(match credential {
        Some(Credential::Identity { id }) => v
            .get::<Identity>(&id.to_string())?
            .map_or((None, None, Vec::new()), |i| {
                (Some(i.username), i.password, i.keys)
            }),
        Some(Credential::Inline {
            username,
            password,
            keys,
        }) => (username.clone(), *password, keys.clone()),
        None => (None, None, Vec::new()),
    })
}

/// The bootstrap credential for pairing, or `None` if the target has nothing to hand over
/// (system agent, hardware-bound key).
pub fn pairing_secret(
    v: &vault::Vault,
    credential: Option<&Credential>,
    stored: Option<core_model::SecretRef>,
) -> CmdResult<Option<Zeroizing<Vec<u8>>>> {
    let (username, password, keys) = resolve_credential(v, credential)?;
    let (mut private_key, mut passphrase) = (None, None);
    for kid in &keys {
        if let Some(meta) = v.get::<KeyMeta>(&kid.to_string())?
            && let KeyStorage::Vault { secret } = meta.storage
        {
            private_key = Some(secret_string(v, secret)?);
            passphrase = meta.passphrase.map(|p| secret_string(v, p)).transpose()?;
            break;
        }
    }
    let b = Bootstrap {
        username: username.filter(|u| !u.is_empty()),
        private_key,
        passphrase,
        password: password.map(|p| secret_string(v, p)).transpose()?,
    };
    if b.private_key.is_none() && b.password.is_none() {
        // A device paired from a paired device passes its own bootstrap on.
        return Ok(match stored {
            Some(r) => Some(v.get_secret(r)?),
            None => None,
        });
    }
    let json = serde_json::to_vec(&b).map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(Some(Zeroizing::new(json)))
}

fn port_of(remote: &SshRemote) -> u16 {
    remote.port.unwrap_or(core_model::Defaults::SSH_PORT)
}

/// Known Hosts entries of the Git server, shared with a paired device.
pub fn known_hosts_for(v: &vault::Vault, remote: &str) -> CmdResult<Vec<KnownHost>> {
    let Ok(remote) = SshRemote::parse(remote) else {
        return Ok(Vec::new());
    };
    Ok(v.list::<KnownHost>()?
        .into_iter()
        .filter(|k| k.matches(&remote.host, port_of(&remote)))
        .collect())
}

/// Stores Known Hosts entries received while pairing (keeping existing ones).
pub fn import_known_hosts(v: &mut vault::Vault, entries: &serde_json::Value) -> CmdResult<()> {
    let Ok(entries) = serde_json::from_value::<Vec<KnownHost>>(entries.clone()) else {
        return Ok(());
    };
    let existing: HashSet<String> = v
        .list::<KnownHost>()?
        .into_iter()
        .map(|k| k.id.to_string())
        .collect();
    for k in entries {
        if !existing.contains(&k.id.to_string()) {
            v.put(&k)?;
        }
    }
    Ok(())
}

/// Starts Git services over SSH. One SSH connection is opened lazily and reused for every
/// service of a sync run; call [`Self::close`] at the end.
pub struct SshGitConnector {
    app: AppHandle,
    remote: SshRemote,
    opts: ConnectOptions,
    conn: tokio::sync::Mutex<Option<Connection>>,
}

impl SshGitConnector {
    /// Prepares the connection to `remote` with the credentials of the target (decrypted
    /// from the vault now; they live only as long as this connector). Like every SSH
    /// connection, asks the user before a saved password goes to a server it was not sent to
    /// with their consent ([`crate::password_routes::ensure`]).
    pub async fn new(
        app: &AppHandle,
        remote: &str,
        credential: Option<&Credential>,
        bootstrap: Option<&[u8]>,
    ) -> CmdResult<Self> {
        let remote = SshRemote::parse(remote).map_err(|e| CmdError::invalid(e.to_string()))?;
        let bootstrap: Bootstrap = bootstrap
            .and_then(|b| serde_json::from_slice(b).ok())
            .unwrap_or_default();
        let state = tauri::Manager::state::<crate::state::AppState>(app);
        let (username, password, keys) = state.with_vault(|v| resolve_credential(v, credential))?;
        let username = remote
            .user
            .clone()
            .or(username.filter(|u| !u.is_empty()))
            .or_else(|| bootstrap.username.clone())
            .unwrap_or_else(|| "git".to_owned());
        let resolve::Plan::Ssh(mut plan) =
            resolve::plan_for_quick(app, remote.host.clone(), remote.port, Some(username))?
        else {
            return Err(CmdError::internal("unexpected plan"));
        };
        plan.label = format!("Git sync ({})", remote.host);
        if let Some(hop) = plan.hops.last_mut() {
            hop.keys = keys;
            hop.password = password;
            hop.host_key_policy = HostKeyPolicy::Ask;
        }
        crate::password_routes::ensure(app, &plan).await?;
        let asker = Asker::Global(app.clone());
        let mut opts = net::connect_options(app, &plan, &asker)?;
        if let Some(hop) = opts.hops.last_mut() {
            // The bootstrap key goes after the vault's own keys, before agent and passwords.
            let at = hop
                .auth
                .iter()
                .position(|m| !matches!(m, AuthMethod::PrivateKey { .. } | AuthMethod::External(_)))
                .unwrap_or(hop.auth.len());
            if let Some(key) = &bootstrap.private_key {
                hop.auth.insert(
                    at,
                    AuthMethod::PrivateKey {
                        key_pem: Zeroizing::new(key.clone()),
                        passphrase: bootstrap.passphrase.clone().map(Zeroizing::new),
                        certificate: None,
                    },
                );
            }
            if password.is_none()
                && let Some(p) = &bootstrap.password
            {
                hop.auth.insert(
                    hop.auth.len().saturating_sub(1),
                    AuthMethod::Password(Zeroizing::new(p.clone())),
                );
            }
        }
        Ok(Self {
            app: app.clone(),
            remote,
            opts,
            conn: tokio::sync::Mutex::new(None),
        })
    }

    async fn connection(&self) -> Result<Connection, SyncError> {
        let mut guard = self.conn.lock().await;
        if let Some(c) = guard.as_ref()
            && !c.is_closed()
        {
            return Ok(c.clone());
        }
        let conn = net::connect_with(
            &self.app,
            self.opts.clone(),
            Asker::Global(self.app.clone()),
        )
        .await
        .map_err(map_ssh)?;
        *guard = Some(conn.clone());
        Ok(conn)
    }

    /// Closes the SSH connection.
    pub async fn close(&self) {
        if let Some(c) = self.conn.lock().await.take() {
            c.close().await;
        }
    }
}

fn map_ssh(e: ssh_engine::SshError) -> SyncError {
    match e.category() {
        CloseCategory::AuthFailed => SyncError::Auth(format!(
            "{e} (add the key's public part to the repository with write access, e.g. as a \
             GitHub deploy key)"
        )),
        CloseCategory::HostKeyRejected => {
            SyncError::Backend(format!("{e} (check the server's host key in Known Hosts)"))
        }
        _ => SyncError::Backend(e.to_string()),
    }
}

#[async_trait]
impl GitConnector for SshGitConnector {
    async fn connect(&self, service: GitService) -> Result<ServiceConnection, SyncError> {
        let conn = self.connection().await?;
        let stream = conn
            .exec_stream(&self.remote.command(service))
            .await
            .map_err(|e| {
                SyncError::Backend(format!("could not start {}: {e}", service.program()))
            })?;
        let stderr = stream.stderr_reader();
        Ok(ServiceConnection::new(stream).with_stderr(stderr))
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;

    #[test]
    fn repo_dirs_are_confined_to_the_data_dir() {
        let base = Path::new("data");
        let id = uuid::Uuid::now_v7().to_string();
        assert_eq!(
            repo_dir(base, &id).unwrap(),
            base.join("sync").join("git").join(&id)
        );
        assert!(repo_dir(base, "../../etc").is_err());
    }

    #[test]
    fn bootstrap_round_trips_without_empty_fields() {
        let b = Bootstrap {
            username: None,
            private_key: Some("-----BEGIN OPENSSH PRIVATE KEY-----".into()),
            passphrase: None,
            password: None,
        };
        let json = serde_json::to_string(&b).unwrap();
        assert_eq!(
            json,
            r#"{"privateKey":"-----BEGIN OPENSSH PRIVATE KEY-----"}"#
        );
        let back: Bootstrap = serde_json::from_str(&json).unwrap();
        assert!(back.private_key.is_some() && back.passphrase.is_none());
    }
}
