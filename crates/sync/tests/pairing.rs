// SPDX-License-Identifier: GPL-3.0-or-later
//! Device pairing end to end over loopback TCP: two vaults in temp dirs, no sync storage.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used)]

mod common;

use common::{add_host, labels, new_vault, opts};
use std::net::IpAddr;
use sync::backends::FolderBackend;
use sync::pairing::{
    JoinEvent, PairingContent, PairingListener, PairingPayload, ServeEvent, ServeOutcome,
    create_offer, join, serve,
};
use sync::{SyncEngine, SyncState};
use vault::Vault;

#[tokio::test]
async fn pairs_two_vaults_over_loopback_and_they_keep_syncing() {
    let tmp = tempfile::tempdir().unwrap();
    let mut a = new_vault(tmp.path(), "a.db");
    let web = add_host(&mut a, "web");
    add_host(&mut a, "db");
    let shared = a.put_secret(b"ssh password", false).unwrap();
    let device_only = a.put_secret(b"per-device sync token", true).unwrap();

    // Device A: listen on loopback (the app uses its LAN addresses), offer, serve.
    let loopback: Vec<IpAddr> = vec!["127.0.0.1".parse().unwrap(), "::1".parse().unwrap()];
    let listener = PairingListener::bind(&loopback).await.unwrap();
    let offer = create_offer(a.vault_id(), listener.addrs(), listener.port()).unwrap();
    let qr = offer.payload.to_qr_string().unwrap();
    let code = offer.code().to_owned();
    let content = PairingContent::from_vault(&a, serde_json::Value::Null, None).unwrap();
    let mut content = Some(content);
    let server = tokio::spawn(async move {
        let mut events = Vec::new();
        let outcome = serve(
            listener,
            &offer,
            || {
                content
                    .take()
                    .ok_or_else(|| sync::SyncError::Format("twice".into()))
            },
            |e| events.push(e),
        )
        .await
        .unwrap();
        (outcome, events)
    });

    // Device B: paste the pairing text, type the code.
    let payload = PairingPayload::from_qr_string(&qr).unwrap();
    let mut events = Vec::new();
    let received = join(&payload, &code.to_lowercase(), |e| events.push(e))
        .await
        .unwrap();
    assert!(matches!(events.first(), Some(JoinEvent::Connected(addr)) if addr.ip().is_loopback()));
    assert!(events.contains(&JoinEvent::Authenticated));
    let (outcome, served) = server.await.unwrap();
    assert_eq!(
        outcome,
        ServeOutcome::Paired {
            ops: a.all_syncable_ops().unwrap().len()
        }
    );
    assert!(served.contains(&ServeEvent::Authenticated));
    assert!(received.backend().is_null());
    assert!(received.backend_secret().is_none());

    let b = received
        .create_replica(&tmp.path().join("b.db"), &opts())
        .unwrap();
    assert_eq!(b.vault_id(), a.vault_id());
    assert_ne!(b.device_id(), a.device_id());
    assert_eq!(labels(&b), vec!["db", "web"]);
    assert_eq!(
        b.get::<core_model::Host>(&web.id.to_string())
            .unwrap()
            .unwrap()
            .address,
        "10.0.0.1"
    );
    assert_eq!(&*b.get_secret(shared).unwrap(), b"ssh password");
    assert!(b.get_secret(device_only).is_err());
    drop(b);

    // B is a normal vault with its own unlock method...
    let mut b = Vault::open(tmp.path().join("b.db")).unwrap();
    b.unlock_with_password(b"pw").unwrap();
    assert_eq!(labels(&b), vec!["db", "web"]);

    // ...and a replica of the same vault: both can sync through storage set up later.
    add_host(&mut b, "added-on-b");
    let storage = FolderBackend::new(tmp.path().join("storage"));
    let (mut sa, mut sb) = (SyncState::new(a.vault_id()), SyncState::new(b.vault_id()));
    let engine = SyncEngine::default();
    assert!(
        engine
            .sync(&mut b, &storage, &mut sb)
            .await
            .unwrap()
            .is_clean()
    );
    assert!(
        engine
            .sync(&mut a, &storage, &mut sa)
            .await
            .unwrap()
            .is_clean()
    );
    assert_eq!(labels(&a), vec!["added-on-b", "db", "web"]);
}
