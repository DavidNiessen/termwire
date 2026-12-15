// SPDX-License-Identifier: GPL-3.0-or-later
//! Ports the programs of a terminal listen on, and forwards to them made in one click.
//!
//! The terminal finds ports in what its programs print (see `features/ports/detect.ts`); on a
//! Linux host it can also list the ports listened on, read from `/proc/net/tcp` over the
//! session's own SFTP channel (nothing is run on the server). A forward goes through the
//! session's own SSH connection (or, for a Mosh session, whose SSH connection is gone, the
//! pooled connection of its saved host) and stops when the session ends: these forwards are
//! not saved rules (a rule can be saved from one in the UI).

use crate::error::{CmdError, CmdResult};
use crate::net::ConnectionPool;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use specta::Type;
use ssh_engine::{Connection, ForwardHandle};
use std::collections::HashMap;
use std::net::{IpAddr, Ipv4Addr, SocketAddr};
use std::sync::Arc;
use std::time::Duration;
use tauri::{AppHandle, Manager, State};
use term_intel::ports as proc_ports;

/// How long opening an SFTP channel and reading the socket tables may take.
const READ_TIMEOUT: Duration = Duration::from_secs(3);
/// At most this many forwards per session (each holds a local listening socket).
const MAX_FORWARDS: usize = 32;

/// The SSH connection a terminal session runs on.
struct SessionLink {
    conn: Connection,
    /// The terminal's programs run on the machine the connection reaches (an SSH shell), not
    /// in a container there: its `/proc/net` lists their ports.
    same_machine: bool,
    /// An SFTP channel opened for the socket tables, when the session has none of its own.
    fs: Option<Arc<dyn sftp_engine::FileSystem>>,
}

/// A forward made for a terminal session.
struct AdHoc {
    session_id: String,
    remote_host: String,
    remote_port: u16,
    handle: ForwardHandle,
}

/// The connections of terminal sessions and the forwards made for them.
#[derive(Default)]
pub struct PortsState {
    links: Mutex<HashMap<String, SessionLink>>,
    forwards: tokio::sync::Mutex<HashMap<String, AdHoc>>,
}

impl PortsState {
    /// Remembers the SSH connection of a terminal session, for its forwards and (when
    /// `same_machine`) for reading its listening ports.
    pub fn attach(&self, session_id: &str, conn: &Connection, same_machine: bool) {
        self.links.lock().insert(
            session_id.to_owned(),
            SessionLink {
                conn: conn.clone(),
                same_machine,
                fs: None,
            },
        );
    }

    /// Forgets a session that ended and stops its forwards.
    pub fn detach(&self, app: &AppHandle, session_id: &str) {
        self.links.lock().remove(session_id);
        let (app, id) = (app.clone(), session_id.to_owned());
        tauri::async_runtime::spawn(async move {
            let ports = app.state::<PortsState>();
            let stopped: Vec<AdHoc> = {
                let mut forwards = ports.forwards.lock().await;
                let ids: Vec<String> = forwards
                    .iter()
                    .filter(|(_, f)| f.session_id == id)
                    .map(|(k, _)| k.clone())
                    .collect();
                ids.iter().filter_map(|k| forwards.remove(k)).collect()
            };
            for f in stopped {
                f.handle.stop().await;
            }
        });
    }

    /// Stops every forward and forgets every connection (the vault locks).
    pub async fn clear(&self) {
        self.links.lock().clear();
        let all: Vec<AdHoc> = self.forwards.lock().await.drain().map(|(_, f)| f).collect();
        for f in all {
            f.handle.stop().await;
        }
    }

    /// The forwards of a session that still run (ended ones are dropped).
    async fn of_session(&self, session_id: &str) -> Vec<PortForward> {
        let mut forwards = self.forwards.lock().await;
        forwards.retain(|_, f| f.handle.is_running());
        let mut out: Vec<PortForward> = forwards
            .iter()
            .filter(|(_, f)| f.session_id == session_id)
            .map(|(id, f)| info(id, f))
            .collect();
        out.sort_by_key(|f| f.remote_port);
        out
    }
}

/// A port a machine listens on (on its loopback interface or on every interface).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct ListeningPort {
    pub port: u16,
    /// What a forward connects to on the machine: `localhost` (every interface), or the
    /// loopback address listened on (`127.0.0.1`, `::1`).
    pub host: String,
}

/// A forward made for a terminal session: `localhost:local_port` here reaches
/// `remote_host:remote_port` on the session's machine.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PortForward {
    pub id: String,
    pub session_id: String,
    pub remote_host: String,
    pub remote_port: u16,
    pub local_port: u16,
    pub connections: u32,
}

fn info(id: &str, f: &AdHoc) -> PortForward {
    PortForward {
        id: id.to_owned(),
        session_id: f.session_id.clone(),
        remote_host: f.remote_host.clone(),
        remote_port: f.remote_port,
        local_port: f.handle.local_addr().map_or(0, |a| a.port()),
        connections: u32::try_from(f.handle.stats().connections_active).unwrap_or(u32::MAX),
    }
}

/// The ports the machine of an SSH terminal session listens on, from its `/proc/net/tcp` and
/// `/proc/net/tcp6`. `None` when they cannot be read: not a shell on an SSH host, no SFTP, or
/// no `/proc` (not Linux).
#[tauri::command]
#[specta::specta]
pub async fn ports_listening(
    completions: State<'_, crate::commands::complete::CompletionState>,
    ports: State<'_, PortsState>,
    session_id: String,
) -> CmdResult<Option<Vec<ListeningPort>>> {
    let (conn, cached) = {
        let links = ports.links.lock();
        match links.get(&session_id) {
            Some(l) if l.same_machine => (l.conn.clone(), l.fs.clone()),
            _ => return Ok(None),
        }
    };
    // The session's own SFTP channel (autocomplete opens one), else one of ours, kept.
    let fs = if let Some(fs) = completions.session_fs(&session_id).or(cached) {
        fs
    } else {
        let Ok(Ok(sftp)) = tokio::time::timeout(READ_TIMEOUT, conn.sftp()).await else {
            return Ok(None);
        };
        let fs: Arc<dyn sftp_engine::FileSystem> = Arc::new(sftp_engine::Remote::new(sftp));
        if let Some(l) = ports.links.lock().get_mut(&session_id) {
            l.fs = Some(Arc::clone(&fs));
        }
        fs
    };
    let read = |path: &'static str| {
        let fs = Arc::clone(&fs);
        async move {
            tokio::time::timeout(
                READ_TIMEOUT,
                crate::commands::discover::read_text(fs.as_ref(), path),
            )
            .await
            .ok()
            .flatten()
        }
    };
    let (v4, v6) = tokio::join!(read(proc_ports::TCP), read(proc_ports::TCP6));
    if v4.is_none() && v6.is_none() {
        return Ok(None);
    }
    let v4 = v4
        .map(|t| proc_ports::listeners(&t, false))
        .unwrap_or_default();
    let v6 = v6
        .map(|t| proc_ports::listeners(&t, true))
        .unwrap_or_default();
    Ok(Some(
        proc_ports::merge(&v4, &v6)
            .into_iter()
            .map(|l| ListeningPort {
                port: l.port,
                host: l.connect_host(),
            })
            .collect(),
    ))
}

/// The ports this device listens on (loopback or every interface), for telling whether a
/// port found in a local terminal's output is still listened on: the kernel's socket tables on
/// Linux, `netstat` on macOS and Windows. `None` when they cannot be read (and on phones).
#[tauri::command]
#[specta::specta]
pub async fn ports_local_listening() -> CmdResult<Option<Vec<ListeningPort>>> {
    let found = tauri::async_runtime::spawn_blocking(local_listeners)
        .await
        .map_err(|e| CmdError::internal(e.to_string()))?;
    Ok(found.map(|v| {
        v.into_iter()
            .map(|l| ListeningPort {
                port: l.port,
                host: l.connect_host(),
            })
            .collect()
    }))
}

#[cfg(target_os = "linux")]
fn local_listeners() -> Option<Vec<proc_ports::Listener>> {
    let read = |p: &str| std::fs::read_to_string(p).ok();
    let (v4, v6) = (read(proc_ports::TCP), read(proc_ports::TCP6));
    if v4.is_none() && v6.is_none() {
        return None;
    }
    let v4 = v4
        .map(|t| proc_ports::listeners(&t, false))
        .unwrap_or_default();
    let v6 = v6
        .map(|t| proc_ports::listeners(&t, true))
        .unwrap_or_default();
    Some(proc_ports::merge(&v4, &v6))
}

#[cfg(target_os = "macos")]
fn local_listeners() -> Option<Vec<proc_ports::Listener>> {
    let out = netstat("/usr/sbin/netstat", &["-an", "-p", "tcp"])?;
    Some(proc_ports::merge(&proc_ports::netstat_bsd(&out), &[]))
}

#[cfg(windows)]
fn local_listeners() -> Option<Vec<proc_ports::Listener>> {
    let root = std::env::var("SystemRoot").unwrap_or_else(|_| r"C:\Windows".to_owned());
    let program = format!(r"{root}\System32\netstat.exe");
    let v4 = netstat(&program, &["-an", "-p", "TCP"]);
    let v6 = netstat(&program, &["-an", "-p", "TCPv6"]);
    if v4.is_none() && v6.is_none() {
        return None;
    }
    let v4 = v4
        .map(|t| proc_ports::netstat_windows(&t))
        .unwrap_or_default();
    let v6 = v6
        .map(|t| proc_ports::netstat_windows(&t))
        .unwrap_or_default();
    Some(proc_ports::merge(&v4, &v6))
}

#[cfg(not(any(target_os = "linux", target_os = "macos", windows)))]
fn local_listeners() -> Option<Vec<proc_ports::Listener>> {
    None
}

/// The output of `netstat` (`program`, by its full path) with `args`, if it ran in time.
#[cfg(any(target_os = "macos", windows))]
fn netstat(program: &str, args: &[&str]) -> Option<String> {
    use std::io::Read;
    use std::process::{Command, Stdio};
    let mut cmd = Command::new(program);
    cmd.args(args)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null());
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // No console window flashing up.
        cmd.creation_flags(0x0800_0000);
    }
    let mut child = cmd.spawn().ok()?;
    let mut stdout = child.stdout.take()?;
    // Read on a thread so a hung netstat is given up on (and killed) after the time limit.
    let reader = std::thread::spawn(move || {
        let mut text = String::new();
        stdout
            .by_ref()
            .take(8 * 1024 * 1024)
            .read_to_string(&mut text)
            .ok()
            .map(|_| text)
    });
    let deadline = std::time::Instant::now() + READ_TIMEOUT;
    loop {
        match child.try_wait() {
            Ok(Some(status)) if status.success() => return reader.join().ok().flatten(),
            Ok(Some(_)) | Err(_) => return None,
            Ok(None) if std::time::Instant::now() >= deadline => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(20)),
        }
    }
}

#[derive(Debug, Clone, Deserialize, Type)]
#[serde(rename_all = "camelCase")]
pub struct PortForwardRequest {
    pub session_id: String,
    /// The session's saved host: its pooled connection carries the forward when the session
    /// has no SSH connection of its own (Mosh).
    pub host_id: Option<String>,
    /// `localhost` or a loopback address on the session's machine.
    pub remote_host: String,
    pub remote_port: u16,
}

/// Only the session's machine itself is reached: `localhost` or a loopback address.
fn check_remote_host(host: &str) -> CmdResult<String> {
    let host = host.trim();
    if host.eq_ignore_ascii_case("localhost") {
        return Ok("localhost".to_owned());
    }
    match host
        .trim_start_matches('[')
        .trim_end_matches(']')
        .parse::<IpAddr>()
    {
        Ok(ip) if ip.is_loopback() => Ok(ip.to_string()),
        _ => Err(CmdError::invalid(
            "a detected port is forwarded to the session's own machine only",
        )),
    }
}

/// Forwards a port of a terminal session's machine to this device: the same port number on
/// `127.0.0.1` when it is free, else one the system picks. Forwarding a port that already is
/// returns that forward.
#[tauri::command]
#[specta::specta]
pub async fn ports_forward(
    app: AppHandle,
    ports: State<'_, PortsState>,
    req: PortForwardRequest,
) -> CmdResult<PortForward> {
    let remote_host = check_remote_host(&req.remote_host)?;
    if req.remote_port == 0 {
        return Err(CmdError::invalid("no port"));
    }
    {
        let existing = ports.of_session(&req.session_id).await;
        if let Some(f) = existing.iter().find(|f| f.remote_port == req.remote_port) {
            return Ok(f.clone());
        }
        if existing.len() >= MAX_FORWARDS {
            return Err(CmdError::invalid("too many forwards for this terminal"));
        }
    }
    let own = ports
        .links
        .lock()
        .get(&req.session_id)
        .map(|l| l.conn.clone());
    let conn = match own {
        Some(c) if !c.is_closed() => c,
        _ => {
            // A Mosh session has no SSH connection left: its host's pooled one, while the
            // session runs.
            let live = app
                .state::<crate::sessions::SessionManager>()
                .get(&req.session_id)
                .is_some();
            match req.host_id.as_deref() {
                Some(h) if live => app.state::<ConnectionPool>().get(&app, h).await?,
                _ => return Err(CmdError::not_found("the session has no SSH connection")),
            }
        }
    };
    let loopback = Ipv4Addr::LOCALHOST.into();
    let handle = match conn
        .forward_local(
            SocketAddr::new(loopback, req.remote_port),
            remote_host.clone(),
            req.remote_port,
        )
        .await
    {
        Ok(h) => h,
        // Taken here (or a port this user may not listen on): any free one.
        Err(_) => conn
            .forward_local(
                SocketAddr::new(loopback, 0),
                remote_host.clone(),
                req.remote_port,
            )
            .await
            .map_err(crate::net::map_ssh)?,
    };
    let id = uuid::Uuid::now_v7().to_string();
    let forward = AdHoc {
        session_id: req.session_id.clone(),
        remote_host,
        remote_port: req.remote_port,
        handle,
    };
    let out = info(&id, &forward);
    ports.forwards.lock().await.insert(id, forward);
    // The session may have ended while the forward started: it stops with it either way.
    if app
        .state::<crate::sessions::SessionManager>()
        .get(&req.session_id)
        .is_none()
    {
        ports.detach(&app, &req.session_id);
        return Err(CmdError::not_found("the session ended"));
    }
    Ok(out)
}

/// The forwards running for a terminal session.
#[tauri::command]
#[specta::specta]
pub async fn ports_forwards(
    ports: State<'_, PortsState>,
    session_id: String,
) -> CmdResult<Vec<PortForward>> {
    Ok(ports.of_session(&session_id).await)
}

/// Stops a forward made for a terminal session.
#[tauri::command]
#[specta::specta]
pub async fn ports_stop(ports: State<'_, PortsState>, forward_id: String) -> CmdResult<()> {
    let forward = ports.forwards.lock().await.remove(&forward_id);
    if let Some(f) = forward {
        f.handle.stop().await;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check_remote_host;

    #[test]
    fn forwards_reach_the_sessions_own_machine_only() {
        assert_eq!(
            check_remote_host("localhost").ok().as_deref(),
            Some("localhost")
        );
        assert_eq!(
            check_remote_host("LocalHost").ok().as_deref(),
            Some("localhost")
        );
        assert_eq!(
            check_remote_host("127.0.0.1").ok().as_deref(),
            Some("127.0.0.1")
        );
        assert_eq!(
            check_remote_host("127.0.0.53").ok().as_deref(),
            Some("127.0.0.53")
        );
        assert_eq!(check_remote_host("::1").ok().as_deref(), Some("::1"));
        assert_eq!(check_remote_host("[::1]").ok().as_deref(), Some("::1"));
        for bad in [
            "",
            "0.0.0.0",
            "::",
            "10.0.0.5",
            "db.internal",
            "localhost.evil.example",
            "127.0.0.1:22",
            "169.254.169.254",
        ] {
            assert!(check_remote_host(bad).is_err(), "{bad}");
        }
    }
}
