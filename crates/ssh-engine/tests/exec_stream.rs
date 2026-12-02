// SPDX-License-Identifier: GPL-3.0-or-later
//! [`ssh_engine::Connection::exec_stream`] against an in-process russh server (no docker).

#![allow(clippy::unwrap_used)]

use async_trait::async_trait;
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Msg, Session};
use russh::{Channel, ChannelId};
use ssh_engine::{
    AuthMethod, ConnectOptions, Connection, ExecStream, Hop, HostKeyCheck, HostKeyDecision,
    Interaction, MemoryKnownHosts, ShellEvent, connect,
};
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpSocket};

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

/// Starts the echo server on `listener` with `config`, connects to it and returns the
/// connection.
async fn connect_to_echo(listener: TcpListener, config: server::Config) -> Connection {
    let port = listener.local_addr().unwrap().port();
    let key = PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).unwrap();
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..config
    });
    tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let running = server::run_stream(config, socket, Echo).await.unwrap();
        let _ = running.await;
    });
    let opts = ConnectOptions::new(
        Hop::new("127.0.0.1", port, "git").with_auth(AuthMethod::password("pw")),
    );
    connect(
        opts,
        Arc::new(TrustOnce),
        Arc::new(MemoryKnownHosts::default()),
    )
    .await
    .unwrap()
}

/// Writes `len` bytes to `stream` while reading the echo concurrently; returns the stream.
/// A stall fails the test after a while instead of waiting for the server's 10-minute
/// inactivity timeout.
async fn echo_concurrently(stream: ExecStream, len: u32) -> ExecStream {
    let data: Vec<u8> = (0..len).map(|i| (i % 251) as u8).collect();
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
    let ((), echoed) = tokio::time::timeout(Duration::from_secs(60), async {
        tokio::join!(sending, receiving)
    })
    .await
    .expect("the echo stalled");
    assert_eq!(echoed.len(), data.len());
    assert!(
        echoed.iter().zip(&data).all(|(a, b)| a == b),
        "echo differs"
    );
    read.unsplit(write)
}

#[tokio::test(flavor = "multi_thread")]
async fn exec_stream_pipes_stdin_and_stdout() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let conn = connect_to_echo(listener, server::Config::default()).await;

    // More than the channel window and the stream buffers, in both directions at once.
    let stream = conn
        .exec_stream("git-upload-pack 'me/vault.git'")
        .await
        .unwrap();
    let stderr = stream.stderr_reader();
    let stream = echo_concurrently(stream, 1_500_000).await;
    assert_eq!(stderr(), "running git-upload-pack 'me/vault.git'\n");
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

/// russh's server, like its client, stops reading while its writes are blocked. When more
/// data is in flight than the socket buffers hold, both ends used to block writing and the
/// echo stalled until the server's inactivity timeout (what intermittently failed the test
/// above on macOS, whose loopback buffers are smaller than the 2 MiB windows). Tiny server
/// socket buffers and a huge server window make that state certain on any platform.
#[tokio::test(flavor = "multi_thread")]
async fn exec_stream_survives_a_peer_that_stops_reading_while_writing() {
    let socket = TcpSocket::new_v4().unwrap();
    socket.set_send_buffer_size(4096).unwrap();
    socket.set_recv_buffer_size(4096).unwrap();
    socket.bind("127.0.0.1:0".parse().unwrap()).unwrap();
    let listener = socket.listen(1).unwrap();
    let config = server::Config {
        window_size: 64 << 20,
        ..Default::default()
    };
    let conn = connect_to_echo(listener, config).await;
    let stream = conn.exec_stream("cat").await.unwrap();
    let stream = echo_concurrently(stream, 4_000_000).await;
    assert_eq!(stream.exit_status(), Some(7));
    conn.close().await;
}

#[tokio::test(flavor = "multi_thread")]
async fn exec_events_report_output_and_exit() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let conn = connect_to_echo(listener, server::Config::default()).await;

    let mut events = conn.exec_events("cat", Some(b"hello")).await.unwrap();
    let (mut out, mut err, mut exit, mut closed) = (Vec::new(), Vec::new(), None, false);
    while let Some(e) = tokio::time::timeout(Duration::from_secs(30), events.next())
        .await
        .expect("the command stalled")
    {
        match e {
            ShellEvent::Data(d) => out.extend(d),
            ShellEvent::ExtendedData { data, .. } => err.extend(data),
            ShellEvent::ExitStatus(c) => exit = Some(c),
            ShellEvent::Closed => closed = true,
            _ => {}
        }
    }
    assert_eq!(out, b"hello");
    assert_eq!(err, b"running cat\n");
    assert_eq!(exit, Some(7));
    assert!(closed);

    // A command still running (no EOF sent) is stopped; the connection stays usable.
    let running = conn.exec_events("cat", None).await.unwrap();
    tokio::time::timeout(Duration::from_secs(10), running.kill())
        .await
        .expect("kill returns");
    drop(conn.exec_events("cat", None).await.unwrap());
    let mut again = conn.exec_events("cat", Some(b"x")).await.unwrap();
    let mut echoed = Vec::new();
    while let Some(e) = again.next().await {
        if let ShellEvent::Data(d) = e {
            echoed.extend(d);
        }
    }
    assert_eq!(echoed, b"x");
    assert!(conn.exec_events("refuse", None).await.is_err());
    conn.close().await;
}
