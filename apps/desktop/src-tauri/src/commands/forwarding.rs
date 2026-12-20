// SPDX-License-Identifier: GPL-3.0-or-later
//! Port forwarding rule activation (local, remote and dynamic/SOCKS tunnels).

use crate::error::{CmdError, CmdResult, ErrorCode};
use crate::net::ConnectionPool;
use crate::state::AppState;
use core_model::{ForwardKind, PortForwardRule};
use parking_lot::Mutex;
use serde::Serialize;
use specta::Type;
use ssh_engine::ForwardHandle;
use std::collections::HashMap;
use std::net::SocketAddr;
use tauri::{AppHandle, Manager, State};

#[derive(Debug, Clone, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ForwardStatus {
    pub rule_id: String,
    pub connections: u32,
    pub local_addr: String,
}

/// Running tunnels by rule id.
#[derive(Default)]
pub struct ForwardManager {
    tunnels: Mutex<Tunnels>,
}

#[derive(Default)]
struct Tunnels {
    active: HashMap<String, Tunnel>,
    next: u64,
}

enum Tunnel {
    /// Being started; the number tells this start from a later one. A start that finds its
    /// entry gone (stopped, or the vault locked, meanwhile) stops the tunnel it made.
    Starting(u64),
    Running(ForwardHandle),
}

/// What [`Tunnels::begin`] found.
#[derive(Debug)]
enum Begin {
    /// Start the tunnel, with this number.
    Start(u64),
    /// It runs already.
    Running(ForwardStatus),
}

impl Tunnels {
    /// Notes that `rule_id` is starting, unless it already is or runs (then its status).
    fn begin(&mut self, rule_id: &str) -> CmdResult<Begin> {
        match self.active.get(rule_id) {
            Some(Tunnel::Running(h)) if h.is_running() => {
                return Ok(Begin::Running(status(rule_id, h)));
            }
            Some(Tunnel::Starting(_)) => {
                return Err(CmdError::new(
                    ErrorCode::Conflict,
                    "the tunnel is starting already",
                ));
            }
            _ => {}
        }
        self.next += 1;
        self.active
            .insert(rule_id.to_owned(), Tunnel::Starting(self.next));
        Ok(Begin::Start(self.next))
    }

    /// Whether `start` is still the start of `rule_id` (not stopped meanwhile).
    fn is_current(&self, rule_id: &str, start: u64) -> bool {
        matches!(self.active.get(rule_id), Some(Tunnel::Starting(s)) if *s == start)
    }

    /// Forgets a start that failed.
    fn abandon(&mut self, rule_id: &str, start: u64) {
        if self.is_current(rule_id, start) {
            self.active.remove(rule_id);
        }
    }

    /// Records a tunnel that started, or gives it back when its start was withdrawn.
    fn finish(
        &mut self,
        rule_id: &str,
        start: u64,
        handle: ForwardHandle,
    ) -> Result<(), ForwardHandle> {
        if !self.is_current(rule_id, start) {
            return Err(handle);
        }
        self.active
            .insert(rule_id.to_owned(), Tunnel::Running(handle));
        Ok(())
    }

    /// Takes a tunnel out (a start in progress is withdrawn).
    fn take(&mut self, rule_id: &str) -> Option<ForwardHandle> {
        match self.active.remove(rule_id)? {
            Tunnel::Running(h) => Some(h),
            Tunnel::Starting(_) => None,
        }
    }
}

impl ForwardManager {
    /// Number of running tunnels.
    pub fn count(&self) -> usize {
        self.tunnels
            .lock()
            .active
            .values()
            .filter(|t| matches!(t, Tunnel::Running(_)))
            .count()
    }

    pub async fn stop_all(&self) {
        let all: Vec<Tunnel> = self.tunnels.lock().active.drain().map(|(_, t)| t).collect();
        for t in all {
            if let Tunnel::Running(h) = t {
                h.stop().await;
            }
        }
    }
}

fn status(rule_id: &str, h: &ForwardHandle) -> ForwardStatus {
    ForwardStatus {
        rule_id: rule_id.to_owned(),
        connections: u32::try_from(h.stats().connections_active).unwrap_or(u32::MAX),
        local_addr: h
            .local_addr()
            .map(|a| a.to_string())
            .or_else(|| h.remote_bind().map(|(host, port)| format!("{host}:{port}")))
            .unwrap_or_default(),
    }
}

/// Active tunnels.
#[tauri::command]
#[specta::specta]
pub async fn forward_status(manager: State<'_, ForwardManager>) -> CmdResult<Vec<ForwardStatus>> {
    let mut tunnels = manager.tunnels.lock();
    tunnels
        .active
        .retain(|_, t| !matches!(t, Tunnel::Running(h) if !h.is_running()));
    Ok(tunnels
        .active
        .iter()
        .filter_map(|(id, t)| match t {
            Tunnel::Running(h) => Some(status(id, h)),
            Tunnel::Starting(_) => None,
        })
        .collect())
}

fn bind(rule: &PortForwardRule) -> CmdResult<SocketAddr> {
    let host = if rule.bind_address == "localhost" {
        "127.0.0.1"
    } else {
        rule.bind_address.as_str()
    };
    let ip: std::net::IpAddr = host
        .parse()
        .map_err(|_| CmdError::invalid("the local bind address must be an IP address"))?;
    Ok(SocketAddr::new(ip, rule.bind_port))
}

/// Starts a saved rule.
#[tauri::command]
#[specta::specta]
pub async fn forward_start(
    app: AppHandle,
    state: State<'_, AppState>,
    manager: State<'_, ForwardManager>,
    rule_id: String,
) -> CmdResult<ForwardStatus> {
    let rule = state.with_vault(|v| {
        v.get::<PortForwardRule>(&rule_id)?
            .ok_or_else(|| CmdError::not_found("rule not found"))
    })?;
    let start = match manager.tunnels.lock().begin(&rule_id)? {
        Begin::Start(start) => start,
        Begin::Running(running) => return Ok(running),
    };
    let started = start_tunnel(&app, &rule).await;
    let handle = match started {
        Ok(h) => h,
        Err(e) => {
            manager.tunnels.lock().abandon(&rule_id, start);
            return Err(e);
        }
    };
    let st = status(&rule_id, &handle);
    let finished = manager.tunnels.lock().finish(&rule_id, start, handle);
    if let Err(handle) = finished {
        handle.stop().await;
        return Err(CmdError::new(
            ErrorCode::Cancelled,
            "the tunnel was stopped while it started",
        ));
    }
    Ok(st)
}

/// Opens the tunnel of `rule`.
async fn start_tunnel(app: &AppHandle, rule: &PortForwardRule) -> CmdResult<ForwardHandle> {
    let pool = app.state::<ConnectionPool>();
    let conn = pool.get(app, &rule.host.to_string()).await?;
    let dest_host = rule.dest_host.clone().unwrap_or_else(|| "localhost".into());
    let dest_port = rule.dest_port.unwrap_or(0);
    match rule.kind {
        ForwardKind::Local => conn.forward_local(bind(rule)?, dest_host, dest_port).await,
        ForwardKind::Remote => {
            conn.forward_remote(
                rule.bind_address.clone(),
                rule.bind_port,
                dest_host,
                dest_port,
            )
            .await
        }
        ForwardKind::Dynamic => conn.forward_dynamic(bind(rule)?).await,
    }
    .map_err(crate::net::map_ssh)
}

/// Stops a running rule.
#[tauri::command]
#[specta::specta]
pub async fn forward_stop(manager: State<'_, ForwardManager>, rule_id: String) -> CmdResult<()> {
    let handle = manager.tunnels.lock().take(&rule_id);
    if let Some(h) = handle {
        h.stop().await;
    }
    Ok(())
}

/// Starts every rule marked "start automatically" (called after unlocking).
pub async fn autostart(app: &AppHandle) {
    let state = app.state::<AppState>();
    let rules: Vec<PortForwardRule> = state
        .with_vault(|v| Ok(v.list::<PortForwardRule>()?))
        .unwrap_or_default();
    for r in rules.into_iter().filter(|r| r.auto_start) {
        let _ = forward_start(
            app.clone(),
            app.state::<AppState>(),
            app.state::<ForwardManager>(),
            r.id.to_string(),
        )
        .await;
    }
}

#[cfg(test)]
mod tests {
    use super::{Begin, Tunnels};

    #[test]
    fn a_tunnel_starts_once_and_a_stop_during_its_start_sticks() {
        let mut t = Tunnels::default();
        let Ok(Begin::Start(a)) = t.begin("r") else {
            panic!("starts")
        };
        // Autostart and a click at once: one start.
        assert!(t.begin("r").is_err());
        // Stopped while starting: the start is withdrawn.
        assert!(t.take("r").is_none());
        assert!(!t.is_current("r", a));
        let Ok(Begin::Start(b)) = t.begin("r") else {
            panic!("starts")
        };
        // The first start failing later leaves the second alone.
        t.abandon("r", a);
        assert!(t.is_current("r", b));
        t.abandon("r", b);
        assert!(t.active.is_empty());
    }
}
