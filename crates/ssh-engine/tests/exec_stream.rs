// SPDX-License-Identifier: GPL-3.0-or-later
//! [`ssh_engine::Connection::exec_stream`] against an in-process russh server (no docker).

#![allow(clippy::unwrap_used)]

use async_trait::async_trait;
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Session};
use russh::{Channel, ChannelId};
use ssh_engine::{
    AuthMethod, ConnectOptions, Hop, HostKeyCheck, HostKeyDecision, Interaction, MemoryKnownHosts,
    connect,
};
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

struct TrustOnce;

#[async_trait]
impl Interaction for TrustOnce {
    async fn verify_host_key(&self, _: &HostKeyCheck) -> HostKeyDecision {
        HostKeyDecision::AcceptOnce
    }
}

/// Echoes stdin to stdout, announces the command on stderr, exits 7 after EOF.
struct Echo;

impl server::Handler for Echo {
    type Error = russh::Error;

    async fn auth_password(&mut self, _: &str, _: &str) -> Result<Auth, Self::Error> {
        Ok(Auth::Accept)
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
        if data == b"refuse" {
            return session.channel_failure(channel);
        }
        session.channel_success(channel)?;
        let note = format!("running {}\n", String::from_utf8_lossy(data));
        session.extended_data(channel, 1, note.into_bytes())
    }

    async fn data(
        &mut self,
        channel: ChannelId,
        data: &[u8],
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.data(channel, data.to_vec())
    }

    async fn channel_eof(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.exit_status_request(channel, 7)?;
        session.eof(channel)?;
        session.close(channel)
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn exec_stream_pipes_stdin_and_stdout() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).unwrap();
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let running = server::run_stream(config, socket, Echo).await.unwrap();
        let _ = running.await;
    });

    let opts = ConnectOptions::new(
        Hop::new("127.0.0.1", port, "git").with_auth(AuthMethod::password("pw")),
    );
    let conn = connect(
        opts,
        Arc::new(TrustOnce),
        Arc::new(MemoryKnownHosts::default()),
    )
    .await
    .unwrap();

    // More than the channel window and the stream buffers, in both directions at once.
    let stream = conn
        .exec_stream("git-upload-pack 'me/vault.git'")
        .await
        .unwrap();
    let stderr = stream.stderr_reader();
    let data: Vec<u8> = (0..1_500_000u32).map(|i| (i % 251) as u8).collect();
    let (mut read, mut write) = tokio::io::split(stream);
    let sending = async {
        write.write_all(&data).await.unwrap();
        write.shutdown().await.unwrap();
    };
    let receiving = async {
        let mut out = Vec::new();
        read.read_to_end(&mut out).await.unwrap();
        out
    };
    let ((), echoed) = tokio::join!(sending, receiving);
    assert_eq!(echoed.len(), data.len());
    assert!(
        echoed.iter().zip(&data).all(|(a, b)| a == b),
        "echo differs"
    );
    assert_eq!(stderr(), "running git-upload-pack 'me/vault.git'\n");
    let stream = read.unsplit(write);
    assert_eq!(stream.exit_status(), Some(7));

    // A second command on the same connection; a refused one is an error.
    let mut again = conn.exec_stream("cat").await.unwrap();
    again.write_all(b"ping").await.unwrap();
    again.shutdown().await.unwrap();
    let mut out = String::new();
    again.read_to_string(&mut out).await.unwrap();
    assert_eq!(out, "ping");
    assert!(conn.exec_stream("refuse").await.is_err());
    conn.close().await;
}
