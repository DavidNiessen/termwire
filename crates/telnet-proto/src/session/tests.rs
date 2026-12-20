// SPDX-License-Identifier: GPL-3.0-or-later
#![allow(clippy::unwrap_used)]

use std::time::Duration;

use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio::time::timeout;

use super::*;
use crate::consts::{DO, IAC, SB, SE, WILL};

const WAIT: Duration = Duration::from_secs(10);
const NAWS: u8 = 31;
const ECHO: u8 = 1;

async fn next_event(events: &mut SessionEvents) -> Event {
    timeout(WAIT, events.recv()).await.unwrap().unwrap()
}

/// Reads from the fake server's side until `needle` has been seen.
async fn read_until<R: tokio::io::AsyncRead + Unpin>(r: &mut R, seen: &mut Vec<u8>, needle: &[u8]) {
    timeout(WAIT, async {
        let mut buf = [0u8; 1024];
        while !seen.windows(needle.len()).any(|w| w == needle) {
            let n = r.read(&mut buf).await.unwrap();
            assert!(n > 0, "client closed early; got {seen:?}");
            seen.extend_from_slice(&buf[..n]);
        }
    })
    .await
    .unwrap();
}

#[tokio::test]
async fn tcp_session_end_to_end() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let (session, mut events) = Session::connect(addr, SessionConfig::default())
        .await
        .unwrap();
    let (mut server, _) = listener.accept().await.unwrap();
    let mut seen = Vec::new();

    // Active negotiation arrives first.
    read_until(&mut server, &mut seen, &[IAC, WILL, NAWS]).await;

    server
        .write_all(&[IAC, DO, NAWS, IAC, WILL, ECHO])
        .await
        .unwrap();
    server.write_all(b"login: ").await.unwrap();
    assert_eq!(
        next_event(&mut events).await,
        Event::Status(Status::OptionChanged {
            option: TelnetOption::NAWS,
            side: Side::Local,
            enabled: true
        })
    );
    assert_eq!(
        next_event(&mut events).await,
        Event::Status(Status::OptionChanged {
            option: TelnetOption::ECHO,
            side: Side::Remote,
            enabled: true
        })
    );
    assert_eq!(
        next_event(&mut events).await,
        Event::Output(b"login: ".to_vec())
    );
    read_until(
        &mut server,
        &mut seen,
        &[IAC, SB, NAWS, 0, 80, 0, 24, IAC, SE],
    )
    .await;

    session.resize(120, 40).await.unwrap();
    read_until(
        &mut server,
        &mut seen,
        &[IAC, SB, NAWS, 0, 120, 0, 40, IAC, SE],
    )
    .await;

    session.write(b"root\r").await.unwrap();
    read_until(&mut server, &mut seen, b"root\r\n").await;

    drop(server);
    assert_eq!(
        next_event(&mut events).await,
        Event::Closed {
            reason: CloseReason::RemoteClosed
        }
    );
    assert!(matches!(session.write(b"x").await, Err(Error::Closed)));
}

#[tokio::test]
async fn local_close_over_any_stream() {
    let (client, mut server) = tokio::io::duplex(4096);
    let (session, mut events) = Session::from_stream(
        client,
        SessionConfig {
            codec: Config {
                active_negotiation: false,
                ..Config::default()
            },
            ..SessionConfig::default()
        },
    );
    server.write_all(b"hi\xff\xff").await.unwrap();
    assert_eq!(
        next_event(&mut events).await,
        Event::Output(b"hi\xff".to_vec())
    );
    session.write(b"bye\xff").await.unwrap();
    session.close().await.unwrap();
    let mut rest = Vec::new();
    timeout(WAIT, server.read_to_end(&mut rest))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(rest, b"bye\xff\xff");
    assert_eq!(
        next_event(&mut events).await,
        Event::Closed {
            reason: CloseReason::LocalClosed
        }
    );
    assert!(events.recv().await.is_none());
}

#[tokio::test]
async fn input_goes_out_while_output_is_not_taken() {
    let (client, mut server) = tokio::io::duplex(4096);
    let (session, mut events) = Session::from_stream(
        client,
        SessionConfig {
            codec: Config {
                active_negotiation: false,
                ..Config::default()
            },
            event_capacity: 1,
            ..SessionConfig::default()
        },
    );
    // A flood nobody takes: the session stops reading it, the stream fills.
    let flood = tokio::spawn(async move {
        let mut written = 0usize;
        let chunk = [b'y'; 1024];
        while timeout(Duration::from_millis(200), server.write_all(&chunk))
            .await
            .is_ok()
        {
            written += chunk.len();
        }
        (server, written)
    });
    let (mut server, written) = timeout(WAIT, flood).await.unwrap().unwrap();
    assert!(written < 64 * 1024, "the session read on: {written}");
    // Ctrl+C still goes out.
    timeout(WAIT, session.write(b"\x03"))
        .await
        .unwrap()
        .unwrap();
    let mut seen = Vec::new();
    read_until(&mut server, &mut seen, b"\x03").await;
    // Taken again: it reads on.
    let mut got = 0;
    while got < written {
        match next_event(&mut events).await {
            Event::Output(d) => got += d.len(),
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(got, written);
}

#[tokio::test]
async fn connect_failure_is_reported() {
    // TEST-NET-1 is never routed: either the timeout fires or the OS rejects the route.
    let cfg = SessionConfig {
        connect_timeout: Duration::from_millis(200),
        ..SessionConfig::default()
    };
    let r = Session::connect("192.0.2.1:23", cfg).await;
    assert!(matches!(r, Err(Error::ConnectTimeout | Error::Io(_))));
}

/// A server that floods negotiation requests without reading the answers is not read
/// further once the answers pile up: they used to be queued without bound.
#[tokio::test]
async fn unread_answers_stop_reading() {
    let (client, mut server) = tokio::io::duplex(4096);
    let (session, events) = Session::from_stream(client, SessionConfig::default());
    drop(events);
    // Every request toggles NAWS, so every one is answered.
    let flood: Vec<u8> =
        std::iter::repeat_n([IAC, DO, NAWS, IAC, crate::consts::DONT, NAWS], 1_000_000)
            .flatten()
            .collect();
    let sent = timeout(Duration::from_secs(2), server.write_all(&flood)).await;
    assert!(
        sent.is_err(),
        "the whole flood was read without its answers being sent"
    );
    drop(session);
}
