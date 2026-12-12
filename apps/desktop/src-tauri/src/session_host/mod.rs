// SPDX-License-Identifier: GPL-3.0-or-later
//! Local terminals that keep running when Termwire closes (Settings → General → Keep local
//! terminals running): the app's side of the session host (see the `session-host` crate).
//!
//! New local terminals run in this build's host, started on demand ([`Hosts::primary`]). The
//! tabs remember their terminal's id with the reopened tabs in the vault; on the next start
//! (or after unlocking) they attach to it again, on whichever host runs it, and see its screen.
//! Hosts of earlier builds (after an update) keep serving their terminals until those end.
//!
//! Each terminal carries a small document of the app's ([`Meta`]): who it belongs to (the vault
//! it was opened in, so another vault on this device does not see it), its label and shell.

pub mod endpoint;
pub mod run;

use crate::error::{CmdError, CmdResult, ErrorCode};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use session_host::{Client, ClientError, SessionId, SessionInfo};
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::Arc;

/// The subcommand that runs a host (`termwire session-host`).
pub const SUBCOMMAND: &str = "session-host";

/// The app's data kept with a terminal in the host.
#[derive(Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Meta {
    /// The vault the terminal was opened in (its name on this device).
    pub owner: String,
    /// What the tab is called by default (the profile's name, or the program).
    pub label: String,
    pub profile_id: Option<String>,
    /// The shell (`zsh`, `powershell`, …).
    pub shell: Option<String>,
    pub os: Option<String>,
    pub wsl_distro: Option<String>,
    /// The id of the session that started it, which its shell has as `TERMWIRE_TERMINAL`: a
    /// session attaching to it takes it over (if no open session has it).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub terminal: Option<String>,
    /// The terminal control key its shell has (`tw`, see [`crate::control`]): a session
    /// attaching to it takes it over, so `tw` keeps working. Kept like the shell integration
    /// nonce, by the host of this user only; never sent to the UI.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub control_key: Option<String>,
    /// A background block of a terminal (its hidden shell), not a terminal of its own: it
    /// comes back with that terminal (see `sessions::jobs`).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub job: Option<JobMeta>,
}

/// The terminal a background block in the host belongs to, and what it shows.
#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct JobMeta {
    /// The terminal's id in the host.
    pub parent: String,
    pub command: String,
    pub cwd: Option<String>,
    /// Unix milliseconds.
    pub started_at: f64,
}

impl Eq for JobMeta {}

impl std::fmt::Debug for Meta {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Meta")
            .field("owner", &self.owner)
            .field("label", &self.label)
            .field("profile_id", &self.profile_id)
            .field("shell", &self.shell)
            .field("os", &self.os)
            .field("wsl_distro", &self.wsl_distro)
            .field("terminal", &self.terminal)
            .finish_non_exhaustive()
    }
}

impl Meta {
    pub fn read(info: &SessionInfo) -> Self {
        serde_json::from_str(&info.meta).unwrap_or_default()
    }
}

fn host_error(e: &ClientError) -> CmdError {
    if e.is_not_found() {
        return CmdError::new(ErrorCode::NotFound, "the terminal has ended");
    }
    CmdError::internal(format!("the session host is not available: {e}"))
}

/// The connections to session hosts (managed state, desktop only).
pub struct Hosts {
    data_dir: PathBuf,
    /// This build's host, which runs new terminals.
    primary: tokio::sync::Mutex<Option<Arc<Client>>>,
    /// Hosts of other builds, by tag, connected to when their terminals are listed or attached.
    others: Mutex<HashMap<String, Arc<Client>>>,
}

impl std::fmt::Debug for Hosts {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Hosts").finish_non_exhaustive()
    }
}

impl Hosts {
    pub fn new(data_dir: PathBuf) -> Self {
        Self {
            data_dir,
            primary: tokio::sync::Mutex::default(),
            others: Mutex::default(),
        }
    }

    /// The connection to this build's host, which is started if it does not run.
    pub async fn primary(&self) -> CmdResult<Arc<Client>> {
        let mut slot = self.primary.lock().await;
        if let Some(c) = slot.as_ref().filter(|c| c.is_alive()) {
            return Ok(c.clone());
        }
        let client = Arc::new(self.connect_or_start().await?);
        *slot = Some(client.clone());
        Ok(client)
    }

    async fn connect_or_start(&self) -> CmdResult<Client> {
        let token = endpoint::load_or_create_token(&self.data_dir)
            .map_err(|e| CmdError::internal(format!("session host token: {e}")))?;
        let ep = endpoint::endpoint(&self.data_dir, &endpoint::tag())
            .map_err(|e| CmdError::internal(e.to_string()))?;
        if let Ok(c) = endpoint::connect(&ep, &token).await {
            return Ok(c);
        }
        let data_dir = self.data_dir.clone();
        tauri::async_runtime::spawn_blocking(move || endpoint::spawn(&data_dir))
            .await
            .map_err(|e| CmdError::internal(e.to_string()))?
            .map_err(|e| CmdError::internal(format!("could not start the session host: {e}")))?;
        let deadline = tokio::time::Instant::now() + endpoint::START_TIMEOUT;
        let mut wait = std::time::Duration::from_millis(20);
        loop {
            tokio::time::sleep(wait).await;
            wait = (wait * 2).min(std::time::Duration::from_millis(250));
            match endpoint::connect(&ep, &token).await {
                Ok(c) => return Ok(c),
                // Someone else's endpoint, or the token is refused: waiting will not help.
                Err(e @ ClientError::Refused(session_host::proto::RefusedReason::Token)) => {
                    return Err(host_error(&e));
                }
                Err(ClientError::Io(e)) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                    return Err(CmdError::internal(e.to_string()));
                }
                Err(e) if tokio::time::Instant::now() > deadline => return Err(host_error(&e)),
                Err(_) => {}
            }
        }
    }

    /// Connections to every host that runs (this build's first), starting none.
    pub async fn running(&self) -> Vec<Arc<Client>> {
        let Ok(token) = endpoint::read_token(&self.data_dir) else {
            return Vec::new();
        };
        let own = endpoint::tag();
        let mut out = Vec::new();
        {
            let mut slot = self.primary.lock().await;
            match slot.as_ref().filter(|c| c.is_alive()) {
                Some(c) => out.push(c.clone()),
                None => {
                    if let Ok(ep) = endpoint::endpoint(&self.data_dir, &own)
                        && let Ok(c) = endpoint::connect(&ep, &token).await
                    {
                        let c = Arc::new(c);
                        *slot = Some(c.clone());
                        out.push(c);
                    }
                }
            }
        }
        let found = {
            let data_dir = self.data_dir.clone();
            tauri::async_runtime::spawn_blocking(move || endpoint::discover(&data_dir))
                .await
                .unwrap_or_default()
        };
        let mut others = HashMap::new();
        let cached = std::mem::take(&mut *self.others.lock());
        for (tag, ep) in found {
            if tag == own {
                continue;
            }
            let client = match cached.get(&tag).filter(|c| c.is_alive()) {
                Some(c) => c.clone(),
                None => match endpoint::connect(&ep, &token).await {
                    Ok(c) => Arc::new(c),
                    Err(e) => {
                        log::info!("session host {tag} is not available: {e}");
                        continue;
                    }
                },
            };
            others.insert(tag, client.clone());
            out.push(client);
        }
        *self.others.lock() = others;
        out
    }

    /// Every terminal of the vault `owner`, on any host.
    pub async fn list(&self, owner: &str) -> Vec<(Arc<Client>, SessionInfo)> {
        let mut out = Vec::new();
        for client in self.running().await {
            match client.list().await {
                Ok(list) => out.extend(
                    list.into_iter()
                        .filter(|i| Meta::read(i).owner == owner)
                        .map(|i| (client.clone(), i)),
                ),
                Err(e) => log::info!("could not list a session host's terminals: {e}"),
            }
        }
        out
    }

    /// Terminal `id` of the vault `owner` and the host that runs it.
    pub async fn find(&self, owner: &str, id: SessionId) -> Option<(Arc<Client>, SessionInfo)> {
        self.list(owner).await.into_iter().find(|(_, i)| i.id == id)
    }

    /// Ends terminal `id` of the vault `owner`.
    pub async fn end(&self, owner: &str, id: SessionId) -> CmdResult<()> {
        let (client, _) = self
            .find(owner, id)
            .await
            .ok_or_else(|| CmdError::new(ErrorCode::NotFound, "the terminal has ended"))?;
        client.close(id).await.map_err(|e| host_error(&e))
    }
}

/// The name of the open vault, which owns the terminals opened in it.
pub fn owner(app: &tauri::AppHandle) -> Option<String> {
    use tauri::Manager as _;
    app.state::<crate::state::AppState>()
        .vault
        .lock()
        .as_ref()
        .map(|o| o.name.clone())
}

#[cfg(test)]
mod tests {
    use super::Meta;

    #[test]
    fn meta_keeps_what_an_attaching_session_takes_over() {
        let meta = Meta {
            owner: "personal".into(),
            label: "zsh".into(),
            terminal: Some("0193b2c4-5d6e-7f80-9a1b-2c3d4e5f6a7b".into()),
            control_key: Some("ab".repeat(32)),
            ..Meta::default()
        };
        let json = serde_json::to_string(&meta).unwrap_or_default();
        assert_eq!(serde_json::from_str::<Meta>(&json).ok(), Some(meta.clone()));
        // Never in logs.
        assert!(!format!("{meta:?}").contains(&"ab".repeat(32)));
        // Documents of earlier builds have neither.
        let old: Meta =
            serde_json::from_str(r#"{"owner":"personal","label":"zsh"}"#).unwrap_or_default();
        assert_eq!((&old.terminal, &old.control_key), (&None, &None));
        assert!(
            !serde_json::to_string(&old)
                .unwrap_or_default()
                .contains("controlKey")
        );
    }
}
