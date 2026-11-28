// SPDX-License-Identifier: GPL-3.0-or-later
//! Protocol tests over in-memory streams (and loopback TCP for the listener).

#![allow(clippy::unwrap_used)]

use super::*;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use tokio::io::{AsyncReadExt, AsyncWriteExt, DuplexStream, ReadBuf, duplex};
use vault::KdfParams;

const NOW: i64 = 1_800_000_000_000;

fn opts() -> CreateOptions<'static> {
    CreateOptions {
        password: Some(b"pw"),
        device_key: None,
        kdf: KdfParams::insecure_for_tests(),
    }
}

fn host(v: &mut Vault, label: &str) {
    v.put(&core_model::Host::new(label, "10.0.0.1")).unwrap();
}

fn labels(v: &Vault) -> Vec<String> {
    let mut l: Vec<String> = v
        .list::<core_model::Host>()
        .unwrap()
        .into_iter()
        .map(|h| h.label)
        .collect();
    l.sort();
    l
}

fn offer_for(v: &Vault) -> PairingOffer {
    create_offer_at(v.vault_id(), &[IpAddr::from([127, 0, 0, 1])], 4711, NOW).unwrap()
}

fn wrong_code(offer: &PairingOffer) -> &'static str {
    if offer.code().starts_with('A') {
        "BBBB-BBBB"
    } else {
        "AAAA-AAAA"
    }
}

/// Records everything read through it.
struct Recorder {
    inner: DuplexStream,
    seen: Arc<Mutex<Vec<u8>>>,
}

impl AsyncRead for Recorder {
    fn poll_read(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<std::io::Result<()>> {
        let before = buf.filled().len();
        let r = Pin::new(&mut self.inner).poll_read(cx, buf);
        let new = buf.filled()[before..].to_vec();
        self.seen.lock().unwrap().extend(new);
        r
    }
}

impl AsyncWrite for Recorder {
    fn poll_write(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<std::io::Result<usize>> {
        Pin::new(&mut self.inner).poll_write(cx, buf)
    }
    fn poll_flush(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_flush(cx)
    }
    fn poll_shutdown(mut self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<std::io::Result<()>> {
        Pin::new(&mut self.inner).poll_shutdown(cx)
    }
}

/// Runs the offerer over one end of a duplex with the content of `vault`.
fn spawn_offerer(
    stream: DuplexStream,
    offer: PairingOffer,
    content: PairingContent,
) -> tokio::task::JoinHandle<(Result<usize, ConnError>, Vec<ServeEvent>)> {
    tokio::spawn(async move {
        let mut events = Vec::new();
        let mut content = Some(content);
        let r = serve_stream(
            stream,
            &offer,
            NOW,
            &mut || {
                content
                    .take()
                    .ok_or(SyncError::Format("called twice".into()))
            },
            &mut |e| events.push(e),
        )
        .await;
        (r, events)
    })
}

fn clone_offer(o: &PairingOffer) -> PairingOffer {
    PairingOffer {
        payload: o.payload.clone(),
        code: o.code.clone(),
    }
}

#[tokio::test]
async fn pairs_over_a_stream_without_device_local_data() {
    let tmp = tempfile::tempdir().unwrap();
    let mut a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    for i in 0..300 {
        host(&mut a, &format!("host-{i:03}"));
    }
    let shared = a.put_secret(b"shared secret", false).unwrap();
    let local = a.put_secret(b"device-only token", true).unwrap();
    a.put_settings("deviceOnly", &serde_json::json!({"x": 1}), true)
        .unwrap();
    a.put_settings("shared", &serde_json::json!({"y": 2}), false)
        .unwrap();

    let offer = offer_for(&a);
    let backend = serde_json::json!({"type": "folder", "path": "/sync"});
    let content = PairingContent::from_vault(&a, backend.clone(), Some(b"target secret")).unwrap();
    assert_eq!(content.op_count(), a.all_syncable_ops().unwrap().len());
    let payload = PairingPayload::from_qr_string(&offer.payload.to_qr_string().unwrap()).unwrap();
    let typed = offer.code().replace('-', " ").to_lowercase();

    let (sa, sb) = duplex(16 * 1024);
    let server = spawn_offerer(sa, clone_offer(&offer), content);
    let mut events = Vec::new();
    let got = join_stream(sb, &payload, &typed, NOW + 1000, |e| events.push(e))
        .await
        .unwrap();
    let (served, served_events) = server.await.unwrap();
    assert_eq!(served.ok(), Some(a.all_syncable_ops().unwrap().len()));
    assert_eq!(served_events.first(), Some(&ServeEvent::Authenticated));
    assert!(matches!(
        served_events.last(),
        Some(ServeEvent::Progress(Progress { done, total })) if done == total
    ));
    assert_eq!(events.first(), Some(&JoinEvent::Authenticated));
    // Several batches were streamed with progress.
    assert!(
        events
            .iter()
            .filter(|e| matches!(e, JoinEvent::Progress(_)))
            .count()
            > 2
    );

    assert_eq!(got.vault_id(), a.vault_id());
    assert_eq!(got.backend(), &backend);
    assert_eq!(got.backend_secret(), Some(&b"target secret"[..]));
    let b = got
        .create_replica(&tmp.path().join("b.db"), &opts())
        .unwrap();
    assert_eq!(b.vault_id(), a.vault_id());
    assert_ne!(b.device_id(), a.device_id());
    assert_eq!(labels(&b), labels(&a));
    assert_eq!(&*b.get_secret(shared).unwrap(), b"shared secret");
    assert!(b.get_secret(local).is_err());
    assert_eq!(b.get_settings("deviceOnly").unwrap(), None);
    assert_eq!(
        b.get_settings("shared").unwrap(),
        Some(serde_json::json!({"y": 2}))
    );
}

#[tokio::test]
async fn wrong_code_fails_without_leaking_anything() {
    let tmp = tempfile::tempdir().unwrap();
    let mut a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    host(&mut a, "secret-host");
    let offer = offer_for(&a);
    let content = PairingContent::from_vault(&a, serde_json::Value::Null, None).unwrap();
    let (sa, sb) = duplex(16 * 1024);
    let server = spawn_offerer(sa, clone_offer(&offer), content);
    let seen = Arc::new(Mutex::new(Vec::new()));
    let rec = Recorder {
        inner: sb,
        seen: seen.clone(),
    };
    let r = join_stream(rec, &offer.payload, wrong_code(&offer), NOW, |_| {}).await;
    assert!(matches!(r, Err(SyncError::Authentication)));
    let (served, events) = server.await.unwrap();
    assert!(matches!(served, Err(ConnError::WrongCode)));
    assert!(events.is_empty());
    // The joiner only ever saw the handshake reply: a length and 66 bytes.
    let seen = seen.lock().unwrap().len();
    assert_eq!(seen, 4 + 1 + wire::SPAKE_MSG_LEN + wire::CONFIRM_LEN);

    // Malformed codes are refused before connecting.
    let (_x, y) = duplex(64);
    assert!(matches!(
        join_stream(y, &offer.payload, "ABC", NOW, |_| {}).await,
        Err(SyncError::Authentication)
    ));
}

/// Forwards bytes between `a` (offerer) and `b` (joiner), flipping one bit in the
/// offerer's frame number `tamper` (0 = the handshake reply).
fn spawn_tampering_proxy(
    mut a: DuplexStream,
    mut b: DuplexStream,
    tamper: usize,
    tamper_at_end: bool,
) {
    tokio::spawn(async move {
        let (mut ar, mut aw) = tokio::io::split(&mut a);
        let (mut br, mut bw) = tokio::io::split(&mut b);
        let down = async {
            let mut n = 0;
            loop {
                let Ok(mut frame) = wire::read_frame(&mut ar, usize::MAX).await else {
                    break;
                };
                if n == tamper {
                    let i = if tamper_at_end { frame.len() - 1 } else { 0 };
                    frame[i] ^= 0x01;
                }
                if wire::write_frame(&mut bw, &frame).await.is_err() {
                    break;
                }
                n += 1;
            }
            let _ = bw.shutdown().await;
        };
        let up = async {
            let _ = tokio::io::copy(&mut br, &mut aw).await;
            let _ = aw.shutdown().await;
        };
        tokio::join!(down, up);
    });
}

#[tokio::test]
async fn tampered_frames_are_rejected() {
    let tmp = tempfile::tempdir().unwrap();
    let mut a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    host(&mut a, "web");
    // Frame 0 is the reply (its last byte is in the confirmation), 1 the manifest, 2 the ops.
    for (frame, at_end) in [(0, true), (0, false), (1, false), (2, true), (3, false)] {
        let offer = offer_for(&a);
        let content = PairingContent::from_vault(&a, serde_json::Value::Null, None).unwrap();
        let (sa, pa) = duplex(16 * 1024);
        let (pb, sb) = duplex(16 * 1024);
        let server = spawn_offerer(sa, clone_offer(&offer), content);
        spawn_tampering_proxy(pa, pb, frame, at_end);
        let r = join_stream(sb, &offer.payload, offer.code(), NOW, |_| {}).await;
        assert!(
            matches!(r, Err(SyncError::Authentication | SyncError::Format(_))),
            "frame {frame}: {r:?}"
        );
        let (served, _) = server.await.unwrap();
        assert!(served.is_err(), "frame {frame}");
        if frame == 0 {
            assert!(matches!(served, Err(ConnError::WrongCode)));
        }
    }
}

#[tokio::test]
async fn stale_offers_and_expiry_are_refused() {
    let tmp = tempfile::tempdir().unwrap();
    let a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    let offer = offer_for(&a);

    // An expired payload is refused before connecting.
    let (_x, y) = duplex(64);
    assert!(matches!(
        join_stream(
            y,
            &offer.payload,
            offer.code(),
            NOW + PAIRING_TTL_MS + 1,
            |_| {}
        )
        .await,
        Err(SyncError::Expired)
    ));
    let mut far = offer.payload.clone();
    far.expires_at = NOW + 2 * PAIRING_TTL_MS;
    let (_x, y) = duplex(64);
    assert!(matches!(
        join_stream(y, &far, offer.code(), NOW, |_| {}).await,
        Err(SyncError::Expired)
    ));

    // A QR code of an earlier offer (other nonce): the offerer says so, no guess is used.
    let old = offer_for(&a);
    let content = PairingContent::from_vault(&a, serde_json::Value::Null, None).unwrap();
    let (sa, sb) = duplex(1024);
    let server = spawn_offerer(sa, clone_offer(&offer), content);
    let r = join_stream(sb, &old.payload, offer.code(), NOW, |_| {}).await;
    assert!(matches!(r, Err(SyncError::Expired)));
    assert!(matches!(
        server.await.unwrap().0,
        Err(ConnError::Other(SyncError::Expired))
    ));

    // Editing the payload (here: the expiry) changes the binding: the handshake fails.
    let mut edited = offer.payload.clone();
    edited.expires_at -= 1;
    let content = PairingContent::from_vault(&a, serde_json::Value::Null, None).unwrap();
    let (sa, sb) = duplex(1024);
    let server = spawn_offerer(sa, clone_offer(&offer), content);
    let r = join_stream(sb, &edited, offer.code(), NOW, |_| {}).await;
    assert!(matches!(r, Err(SyncError::Authentication)));
    assert!(matches!(server.await.unwrap().0, Err(ConnError::WrongCode)));
}

#[tokio::test]
async fn oversized_and_garbage_input_is_rejected_early() {
    let tmp = tempfile::tempdir().unwrap();
    let a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    let offer = offer_for(&a);

    // A peer announcing a 4 GiB handshake frame: the joiner refuses without allocating.
    let (mut fake, sb) = duplex(1024);
    let peer = tokio::spawn(async move {
        let mut hello = vec![0u8; 4 + wire::HELLO_LEN];
        fake.read_exact(&mut hello).await.unwrap();
        fake.write_all(&[0xff; 4]).await.unwrap();
        fake
    });
    let r = join_stream(sb, &offer.payload, offer.code(), NOW, |_| {}).await;
    assert!(matches!(r, Err(SyncError::Format(_))), "{r:?}");
    drop(peer.await.unwrap());

    // The offerer: oversized or non-pairing first frames do not count as guesses.
    for input in [vec![0xff, 0xff, 0xff, 0xff], b"\0\0\0\x05HELLO".to_vec()] {
        let content = PairingContent::from_vault(&a, serde_json::Value::Null, None).unwrap();
        let (sa, mut fake) = duplex(1024);
        let server = spawn_offerer(sa, clone_offer(&offer), content);
        fake.write_all(&input).await.unwrap();
        assert!(matches!(server.await.unwrap().0, Err(ConnError::Other(_))));
    }
}

#[tokio::test]
async fn content_failure_aborts_the_joiner() {
    let tmp = tempfile::tempdir().unwrap();
    let a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    let offer = offer_for(&a);
    let (sa, sb) = duplex(1024);
    let o2 = clone_offer(&offer);
    let server = tokio::spawn(async move {
        serve_stream(
            sa,
            &o2,
            NOW,
            &mut || Err(SyncError::Vault(vault::VaultError::Locked)),
            &mut |_| {},
        )
        .await
    });
    let r = join_stream(sb, &offer.payload, offer.code(), NOW, |_| {}).await;
    assert!(matches!(r, Err(SyncError::PeerAborted(_))), "{r:?}");
    assert!(matches!(server.await.unwrap(), Err(ConnError::Fatal(_))));
}

#[tokio::test]
async fn listener_stops_after_too_many_wrong_codes() {
    let tmp = tempfile::tempdir().unwrap();
    let a = Vault::create(tmp.path().join("a.db"), &opts()).unwrap();
    let listener = PairingListener::bind(&[IpAddr::from([127, 0, 0, 1])])
        .await
        .unwrap();
    let offer = create_offer(a.vault_id(), listener.addrs(), listener.port()).unwrap();
    let payload = offer.payload.clone();
    let wrong = wrong_code(&offer);
    let server = tokio::spawn(async move {
        let mut events = Vec::new();
        let r = serve(
            listener,
            &offer,
            || Err(SyncError::Format("never called".into())),
            |e| events.push(e),
        )
        .await;
        (r, events)
    });
    for _ in 0..MAX_ATTEMPTS {
        assert!(matches!(
            join(&payload, wrong, |_| {}).await,
            Err(SyncError::Authentication)
        ));
    }
    let (r, events) = server.await.unwrap();
    assert_eq!(r.unwrap(), ServeOutcome::TooManyAttempts);
    assert_eq!(
        events,
        vec![
            ServeEvent::WrongCode { remaining: 2 },
            ServeEvent::WrongCode { remaining: 1 }
        ]
    );
    // The listener is closed now.
    assert!(matches!(
        join(&payload, wrong, |_| {}).await,
        Err(SyncError::Unreachable(_))
    ));
}

#[tokio::test]
async fn serve_ends_when_the_offer_expires() {
    let listener = PairingListener::bind(&[IpAddr::from([127, 0, 0, 1])])
        .await
        .unwrap();
    let offer = create_offer_at(
        Uuid::new_v4(),
        listener.addrs(),
        listener.port(),
        now_ms() - PAIRING_TTL_MS + 200,
    )
    .unwrap();
    let r = serve(
        listener,
        &offer,
        || Err(SyncError::Format("never called".into())),
        |_| {},
    )
    .await;
    assert_eq!(r.unwrap(), ServeOutcome::Expired);
}

#[test]
fn payloads_roundtrip_and_are_validated() {
    let offer = create_offer_at(
        Uuid::new_v4(),
        &["192.168.1.20".parse().unwrap(), "fd12::20".parse().unwrap()],
        50_123,
        NOW,
    )
    .unwrap();
    let qr = offer.payload.to_qr_string().unwrap();
    assert!(qr.starts_with("vaultport-pair:2:"));
    // Small enough for a comfortable QR code.
    assert!(qr.len() < 400, "{}", qr.len());
    assert_eq!(PairingPayload::from_qr_string(&qr).unwrap(), offer.payload);
    assert!(!format!("{offer:?}").contains(offer.code()));

    let encode = |p: &PairingPayload| {
        format!(
            "{QR_PREFIX}{}",
            URL_SAFE_NO_PAD.encode(serde_json::to_vec(p).unwrap())
        )
    };
    let mut p = offer.payload.clone();
    p.addrs.clear();
    assert!(PairingPayload::from_qr_string(&encode(&p)).is_err());
    let mut p = offer.payload.clone();
    p.addrs = vec!["0.0.0.0".parse().unwrap()];
    assert!(PairingPayload::from_qr_string(&encode(&p)).is_err());
    let mut p = offer.payload.clone();
    p.port = 0;
    assert!(PairingPayload::from_qr_string(&encode(&p)).is_err());
    let mut p = offer.payload.clone();
    p.nonce = "abcd".into();
    assert!(PairingPayload::from_qr_string(&encode(&p)).is_err());
    let mut p = offer.payload.clone();
    p.version = 1;
    assert!(PairingPayload::from_qr_string(&encode(&p)).is_err());

    assert!(PairingPayload::from_qr_string("https://example.com").is_err());
    assert!(PairingPayload::from_qr_string("vaultport-pair:2:!!!").is_err());
    let legacy = PairingPayload::from_qr_string("vaultport-pair:1:e30").unwrap_err();
    assert!(legacy.to_string().contains("older version"));
    let long = format!("{QR_PREFIX}{}", "A".repeat(MAX_QR + 1));
    assert!(PairingPayload::from_qr_string(&long).is_err());
}

#[test]
fn codes_are_well_formed_and_random() {
    let a = generate_code().unwrap();
    let b = generate_code().unwrap();
    assert_eq!(a.len(), 9);
    assert_eq!(a.as_bytes()[4], b'-');
    assert_ne!(*a, *b);
    assert_eq!(normalize_code(&a.to_lowercase()).unwrap().len(), 8);
    assert_eq!(&*normalize_code("abcd efg0").unwrap(), "ABCDEFGO");
    assert!(normalize_code("ABC").is_err());
    assert!(normalize_code("ABCDEFG9").is_err());
    assert!(normalize_code("ABCDEFGHI").is_err());
}
