// SPDX-License-Identifier: GPL-3.0-or-later
//! X11 forwarding against an in-process russh server (no docker): the server only ever sees
//! the fake cookie, and the local display only ever sees the real one.

#![cfg(unix)]
#![allow(clippy::unwrap_used)]

use async_trait::async_trait;
use russh::keys::{Algorithm, PrivateKey};
use russh::server::{self, Auth, ChannelOpenHandle, Handle, Msg, Session};
use russh::{Channel, ChannelId};
use ssh_engine::{
    AuthMethod, ConnectOptions, Connection, Hop, HostKeyCheck, HostKeyDecision, Interaction,
    MemoryKnownHosts, ShellRequest, X11Display, X11Forward, Zeroizing, connect,
};
use std::path::PathBuf;
use std::sync::Arc;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, UnixListener};
use tokio::sync::mpsc;

const MIT: &str = "MIT-MAGIC-COOKIE-1";
const REAL: [u8; 16] = [0xAB; 16];

struct TrustOnce;

#[async_trait]
impl Interaction for TrustOnce {
    async fn verify_host_key(&self, _: &HostKeyCheck) -> HostKeyDecision {
        HostKeyDecision::AcceptOnce
    }
}

/// What the server learned from an `x11-req`.
struct X11Req {
    protocol: String,
    cookie: String,
    screen: u32,
    handle: Handle,
}

struct Server {
    allow_x11: bool,
    requests: mpsc::UnboundedSender<X11Req>,
}

impl server::Handler for Server {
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

    async fn x11_request(
        &mut self,
        channel: ChannelId,
        _single_connection: bool,
        protocol: &str,
        cookie: &str,
        screen: u32,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        if !self.allow_x11 {
            return session.channel_failure(channel);
        }
        let _ = self.requests.send(X11Req {
            protocol: protocol.to_owned(),
            cookie: cookie.to_owned(),
            screen,
            handle: session.handle(),
        });
        session.channel_success(channel)
    }

    async fn shell_request(
        &mut self,
        channel: ChannelId,
        session: &mut Session,
    ) -> Result<(), Self::Error> {
        session.channel_success(channel)?;
        session.data(channel, b"$ ".to_vec())
    }
}

async fn start(allow_x11: bool) -> (Connection, mpsc::UnboundedReceiver<X11Req>) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = listener.local_addr().unwrap().port();
    let key = PrivateKey::random(&mut russh::keys::key::safe_rng(), Algorithm::Ed25519).unwrap();
    let config = Arc::new(server::Config {
        keys: vec![key],
        ..Default::default()
    });
    let (tx, rx) = mpsc::unbounded_channel();
    tokio::spawn(async move {
        let (socket, _) = listener.accept().await.unwrap();
        let handler = Server {
            allow_x11,
            requests: tx,
        };
        let running = server::run_stream(config, socket, handler).await.unwrap();
        let _ = running.await;
    });
    let opts = ConnectOptions::new(
        Hop::new("127.0.0.1", port, "alice").with_auth(AuthMethod::password("pw")),
    );
    let conn = connect(
        opts,
        Arc::new(TrustOnce),
        Arc::new(MemoryKnownHosts::default()),
    )
    .await
    .unwrap();
    (conn, rx)
}

/// A fake X server on a Unix socket, reachable as display `<dir>/X:0.3`.
fn fake_display() -> (UnixListener, X11Display, PathBuf) {
    let mut tag = [0u8; 8];
    getrandom::fill(&mut tag).unwrap();
    let dir = std::env::temp_dir().join(format!("termwire-x11-it-{}", hex::encode(tag)));
    std::fs::create_dir_all(&dir).unwrap();
    let display = X11Display::parse(&format!("{}/X:0.3", dir.display())).unwrap();
    let listener = UnixListener::bind(dir.join("X:0")).unwrap();
    (listener, display, dir)
}

/// A big-endian X11 connection setup carrying `cookie`.
fn setup(name: &[u8], cookie: &[u8]) -> Vec<u8> {
    let mut out = vec![b'B', 0, 0, 11, 0, 0];
    out.extend_from_slice(&u16::try_from(name.len()).unwrap().to_be_bytes());
    out.extend_from_slice(&u16::try_from(cookie.len()).unwrap().to_be_bytes());
    out.extend_from_slice(&[0, 0]);
    for field in [name, cookie] {
        out.extend_from_slice(field);
        out.resize(out.len() + (4 - field.len() % 4) % 4, 0);
    }
    out
}

#[tokio::test(flavor = "multi_thread")]
async fn forwards_x11_with_the_real_cookie_only_locally() {
    let (display_listener, display, dir) = fake_display();
    let (conn, mut requests) = start(true).await;
    let forward = X11Forward::with_cookie(display, Some(Zeroizing::new(REAL.to_vec()))).unwrap();
    let (shell, mut events) = conn
        .open_shell(ShellRequest {
            x11: Some(forward),
            ..ShellRequest::default()
        })
        .await
        .unwrap();
    assert!(!shell.x11_refused());
    assert!(events.recv().await.is_some(), "the shell starts");

    let req = requests.recv().await.unwrap();
    assert_eq!(req.protocol, MIT);
    assert_eq!(req.screen, 3);
    let fake = hex::decode(&req.cookie).unwrap();
    assert_eq!(fake.len(), 16);
    assert_ne!(fake, REAL, "the server must never see the real cookie");

    // An X client on the server connects with the fake cookie and reaches the display.
    let channel = req
        .handle
        .channel_open_x11("127.0.0.1", 40000)
        .await
        .unwrap();
    let mut remote = channel.into_stream();
    remote
        .write_all(&setup(MIT.as_bytes(), &fake))
        .await
        .unwrap();
    remote.write_all(b"hello").await.unwrap();
    let (mut local, _) = display_listener.accept().await.unwrap();
    let expected = setup(MIT.as_bytes(), &REAL);
    let mut got = vec![0u8; expected.len() + 5];
    local.read_exact(&mut got).await.unwrap();
    assert_eq!(&got[..expected.len()], expected.as_slice());
    assert_eq!(&got[expected.len()..], b"hello");
    local.write_all(b"world").await.unwrap();
    let mut back = [0u8; 5];
    remote.read_exact(&mut back).await.unwrap();
    assert_eq!(&back, b"world");

    // A client that guesses the cookie is cut off before the display hears of it.
    let channel = req
        .handle
        .channel_open_x11("127.0.0.1", 40001)
        .await
        .unwrap();
    let mut intruder = channel.into_stream();
    intruder
        .write_all(&setup(MIT.as_bytes(), &[0u8; 16]))
        .await
        .unwrap();
    let mut buf = Vec::new();
    let read = tokio::time::timeout(Duration::from_secs(5), intruder.read_to_end(&mut buf)).await;
    assert!(matches!(read, Ok(Ok(0) | Err(_))), "the channel is closed");
    let accepted =
        tokio::time::timeout(Duration::from_millis(200), display_listener.accept()).await;
    assert!(accepted.is_err(), "the display must not be contacted");

    shell.close().await.unwrap();
    conn.close().await;
    let _ = std::fs::remove_dir_all(dir);
}

#[tokio::test(flavor = "multi_thread")]
async fn reports_a_refused_x11_request_and_still_opens_the_shell() {
    let (_display_listener, display, dir) = fake_display();
    let (conn, _requests) = start(false).await;
    let forward = X11Forward::with_cookie(display, None).unwrap();
    let (shell, mut events) = conn
        .open_shell(ShellRequest {
            x11: Some(forward),
            ..ShellRequest::default()
        })
        .await
        .unwrap();
    assert!(shell.x11_refused());
    assert_eq!(
        events.recv().await,
        Some(ssh_engine::ShellEvent::Data(b"$ ".to_vec()))
    );
    conn.close().await;
    let _ = std::fs::remove_dir_all(dir);
}
