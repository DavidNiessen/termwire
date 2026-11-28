// SPDX-License-Identifier: GPL-3.0-or-later
//! Git over SSH end to end: [`SmartTransport`] on exec channels of the app's SSH engine,
//! against an in-process SSH server that runs the real `git upload-pack` /
//! `git receive-pack` for each exec request (like `sshd` does).
//!
//! Skipped when `git` is not on `PATH`.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used)]

mod common;

use async_trait::async_trait;
use common::{add_host, labels, new_vault, replica};
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Session};
use russh::{Channel, ChannelId};
use ssh_engine::{
    AuthMethod, ConnectOptions, Connection, Hop, HostKeyCheck, HostKeyDecision, Interaction,
    MemoryKnownHosts,
};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::Arc;
use sync::backends::{
    GitBackend, GitConnector, GitService, ServiceConnection, SmartTransport, SshRemote,
};
use sync::{SyncEngine, SyncError, SyncState};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;
use tokio::sync::mpsc;

fn have_git() -> bool {
    let ok = std::process::Command::new("git")
        .arg("--version")
        .output()
        .is_ok_and(|o| o.status.success());
    if !ok {
        eprintln!("skipping: git is not installed");
    }
    ok
}

/// Serves `git-upload-pack '<path>'` / `git-receive-pack '<path>'` for repositories below
/// `root`.
struct GitServer {
    root: PathBuf,
    stdin: HashMap<ChannelId, mpsc::UnboundedSender<Vec<u8>>>,
}

impl server::Handler for GitServer {
    type Error = russh::Error;

    async fn auth_password(&mut self, user: &str, _: &str) -> Result<Auth, Self::Error> {
        Ok(if user == "git" {
            Auth::Accept
        } else {
            Auth::reject()
        })
    }

    async fn channel_open_session(
        &mut self,
        _channel: Channel<Msg>,
        reply: ChannelOpenHandle,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        reply.accept().await;
        Ok(())
    }

    async fn exec_request(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        let cmd = String::from_utf8_lossy(data).into_owned();
        let parsed = cmd.split_once(' ').and_then(|(program, path)| {
            let service = match program {
                "git-upload-pack" => "upload-pack",
                "git-receive-pack" => "receive-pack",
                _ => return None,
            };
            let path = path.strip_prefix('\'')?.strip_suffix('\'')?;
            Some((service, self.root.join(path.trim_start_matches('/'))))
        });
        let Some((service, path)) = parsed else {
            return session.channel_failure(channel);
        };
        let mut child = tokio::process::Command::new("git")
            .arg(service)
            .arg(path)
            .env_remove("GIT_PROTOCOL")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true)
            .spawn()
            .unwrap();
        session.channel_success(channel)?;
        let (mut stdin, mut stdout, mut stderr) = (
            child.stdin.take().unwrap(),
            child.stdout.take().unwrap(),
            child.stderr.take().unwrap(),
        );
        let (tx, mut rx) = mpsc::unbounded_channel::<Vec<u8>>();
        self.stdin.insert(channel, tx);
        tokio::spawn(async move {
            while let Some(d) = rx.recv().await {
                if stdin.write_all(&d).await.is_err() {
                    break;
                }
            }
            // Dropping stdin is the EOF.
        });
        let handle = session.handle();
        tokio::spawn(async move {
            let errors = {
                let handle = handle.clone();
                tokio::spawn(async move {
                    let mut buf = vec![0u8; 8192];
                    while let Ok(n @ 1..) = stderr.read(&mut buf).await {
                        let _ = handle.extended_data(channel, 1, buf[..n].to_vec()).await;
                    }
                })
            };
            let mut buf = vec![0u8; 32 * 1024];
            while let Ok(n @ 1..) = stdout.read(&mut buf).await {
                if handle.data(channel, buf[..n].to_vec()).await.is_err() {
                    break;
                }
            }
            let _ = errors.await;
            let status = child.wait().await.ok().and_then(|s| s.code()).unwrap_or(1);
            let _ = handle.exit_status_request(channel, status as u32).await;
            let _ = handle.eof(channel).await;
            let _ = handle.close(channel).await;
        });
        Ok(())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        if let Some(tx) = self.stdin.get(&channel) {
            let _ = tx.send(data.to_vec());
        }
        Ok(())
    }

    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        _: &mut Session,
    ) -> Result<(), Self::Error> {
        self.stdin.remove(&channel);
        Ok(())
    }
}

/// Starts the server and returns its port. Serves `connections` connections.
async fn start_server(root: PathBuf, connections: usize) -> u16 {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).unwrap();
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    tokio::spawn(async move {
        for _ in 0..connections {
            let (socket, _) = listener.accept().await.unwrap();
            let handler = GitServer {
                root: root.clone(),
                stdin: HashMap::new(),
            };
            let config = config.clone();
            tokio::spawn(async move {
                let running = server::run_stream(config, socket, handler).await.unwrap();
                let _ = running.await;
            });
        }
    });
    port
}

struct TrustOnce;

#[async_trait]
impl Interaction for TrustOnce {
    async fn verify_host_key(&self, _: &HostKeyCheck) -> HostKeyDecision {
        HostKeyDecision::AcceptOnce
    }
}

/// What the app's connector does: one SSH connection, one exec channel per service.
struct SshGit {
    conn: Connection,
    remote: SshRemote,
}

#[async_trait]
impl GitConnector for SshGit {
    async fn connect(&self, service: GitService) -> Result<ServiceConnection, SyncError> {
        let stream = self
            .conn
            .exec_stream(&self.remote.command(service))
            .await
            .map_err(|e| SyncError::Backend(e.to_string()))?;
        let stderr = stream.stderr_reader();
        Ok(ServiceConnection::new(stream).with_stderr(stderr))
    }
}

async fn transport(port: u16, remote: &str) -> SmartTransport<SshGit> {
    let remote = SshRemote::parse(remote).unwrap();
    let hop = Hop::new(
        remote.host.clone(),
        remote.port.unwrap(),
        remote.user.clone().unwrap(),
    )
    .with_auth(AuthMethod::password("unused"));
    assert_eq!(remote.port, Some(port));
    let conn = ssh_engine::connect(
        ConnectOptions::new(hop),
        Arc::new(TrustOnce),
        Arc::new(MemoryKnownHosts::default()),
    )
    .await
    .unwrap();
    SmartTransport::new(SshGit { conn, remote })
}

#[tokio::test(flavor = "multi_thread")]
async fn two_devices_sync_through_git_over_ssh() {
    if !have_git() {
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("srv");
    std::fs::create_dir_all(&root).unwrap();
    let out = std::process::Command::new("git")
        .args(["init", "--bare", "-q"])
        .arg(root.join("vault.git"))
        .output()
        .unwrap();
    assert!(out.status.success());
    let port = start_server(root, 2).await;
    let url = format!("ssh://git@127.0.0.1:{port}/vault.git");
    let (ta, tb) = (transport(port, &url).await, transport(port, &url).await);

    let ga = GitBackend::init(tmp.path().join("a.git")).unwrap();
    let gb = GitBackend::init(tmp.path().join("b.git")).unwrap();
    let engine = SyncEngine::default();
    let mut a = new_vault(tmp.path(), "a.db");
    let mut b = replica(&a, tmp.path(), "b.db");
    let (mut sa, mut sb) = (SyncState::new(a.vault_id()), SyncState::new(b.vault_id()));

    // The app's cycle: exchange (pull), engine sync, exchange (push).
    add_host(&mut a, "a0");
    ga.exchange(&ta).await.unwrap();
    engine.sync(&mut a, &ga, &mut sa).await.unwrap();
    assert!(ga.exchange(&ta).await.unwrap().pushed);

    gb.exchange(&tb).await.unwrap();
    engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    gb.exchange(&tb).await.unwrap();
    assert_eq!(labels(&b), vec!["a0"]);

    // Concurrent changes: B pushes first, A's push is refused, A merges and pushes.
    add_host(&mut a, "a1");
    add_host(&mut b, "b1");
    engine.sync(&mut b, &gb, &mut sb).await.unwrap();
    assert!(gb.exchange(&tb).await.unwrap().pushed);
    engine.sync(&mut a, &ga, &mut sa).await.unwrap();
    let r = ga.exchange(&ta).await.unwrap();
    assert!(r.merged && r.pushed, "{r:?}");
    for _ in 0..2 {
        gb.exchange(&tb).await.unwrap();
        engine.sync(&mut b, &gb, &mut sb).await.unwrap();
        ga.exchange(&ta).await.unwrap();
        engine.sync(&mut a, &ga, &mut sa).await.unwrap();
    }
    assert_eq!(labels(&a), vec!["a0", "a1", "b1"]);
    assert_eq!(labels(&b), labels(&a));

    // Errors from the remote carry its stderr.
    let missing = SmartTransport::new(SshGit {
        conn: ta.connector().conn.clone(),
        remote: SshRemote::parse(&format!("ssh://git@127.0.0.1:{port}/nope.git")).unwrap(),
    });
    let e = ga.exchange(&missing).await.unwrap_err().to_string();
    assert!(e.contains("nope.git"), "{e}");
}
