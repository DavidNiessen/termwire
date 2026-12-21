// SPDX-License-Identifier: GPL-3.0-or-later
//! Multi-device sync through the folder backend, including attacks by the storage.

#![forbid(unsafe_code)]
#![allow(clippy::unwrap_used, clippy::many_single_char_names)]

mod common;

use common::{add_host, labels, new_vault, replica};
use core_model::Host;
use std::path::{Path, PathBuf};
use sync::backends::FolderBackend;
use sync::segment::{SegmentKind, SegmentName, segments_prefix};
use sync::{CompactOptions, Issue, SyncBackend, SyncEngine, SyncState};
use vault::Vault;

struct Device {
    vault: Vault,
    state: SyncState,
}

impl Device {
    fn new(vault: Vault) -> Self {
        let state = SyncState::new(vault.vault_id());
        Self { vault, state }
    }

    async fn sync(&mut self, b: &FolderBackend) -> sync::SyncReport {
        SyncEngine::default()
            .sync(&mut self.vault, b, &mut self.state)
            .await
            .unwrap()
    }
}

/// Paths of all segment files of `device`, sorted by counter.
async fn segment_files(
    b: &FolderBackend,
    v: &Vault,
    device: &Vault,
) -> Vec<(SegmentName, PathBuf)> {
    let mut out: Vec<(SegmentName, PathBuf)> = b
        .list(&segments_prefix(v.vault_id()))
        .await
        .unwrap()
        .into_iter()
        .filter_map(|o| SegmentName::parse(v.vault_id(), &o.name))
        .filter(|s| s.device == device.device_id())
        .map(|s| {
            let p = b.root().join(&s.name);
            (s, p)
        })
        .collect();
    out.sort_by_key(|(s, _)| s.counter);
    out
}

fn setup() -> (tempfile::TempDir, FolderBackend) {
    let dir = tempfile::tempdir().unwrap();
    let backend = FolderBackend::new(dir.path().join("storage"));
    (dir, backend)
}

fn dir(t: &tempfile::TempDir) -> &Path {
    t.path()
}

#[tokio::test]
async fn three_devices_with_concurrent_edits_converge() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    let mut web = add_host(&mut a.vault, "web");
    let r = a.sync(&b).await;
    assert!(r.is_clean());
    assert_eq!(r.uploaded.as_ref().unwrap().counter, 1);

    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    let mut c = Device::new(replica(&a.vault, dir(&tmp), "c.db"));
    let r = bdev.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(labels(&bdev.vault), vec!["web"]);
    assert!(r.uploaded.is_none(), "nothing local to upload");
    c.sync(&b).await;

    // Concurrent edits on all three devices, including the same record.
    web.config.ssh.port = Some(2222);
    a.vault.put(&web).unwrap();
    let mut web_b: Host = bdev.vault.get(&web.id.to_string()).unwrap().unwrap();
    web_b.tags = vec!["prod".into()];
    bdev.vault.put(&web_b).unwrap();
    add_host(&mut bdev.vault, "db");
    add_host(&mut c.vault, "cache");

    for _ in 0..2 {
        a.sync(&b).await;
        bdev.sync(&b).await;
        c.sync(&b).await;
    }
    let ha: Vec<Host> = a.vault.list().unwrap();
    for d in [&bdev, &c] {
        let mut x: Vec<Host> = d.vault.list().unwrap();
        let mut y = ha.clone();
        x.sort_by_key(|h| h.id);
        y.sort_by_key(|h| h.id);
        assert_eq!(x, y);
    }
    assert_eq!(labels(&a.vault), vec!["cache", "db", "web"]);
    let merged: Host = c.vault.get(&web.id.to_string()).unwrap().unwrap();
    assert_eq!(merged.config.ssh.port, Some(2222));
    assert_eq!(merged.tags, vec!["prod".to_owned()]);

    // The storage holds no plaintext.
    for (_, p) in segment_files(&b, &a.vault, &bdev.vault).await {
        let raw = std::fs::read(p).unwrap();
        assert!(!raw.windows(5).any(|w| w == b"cache" || w == b"10.0."));
    }
}

#[tokio::test]
async fn state_roundtrips_through_device_local_settings() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    add_host(&mut a.vault, "web");
    a.sync(&b).await;
    a.state.save(&mut a.vault, "folder-1").unwrap();
    let loaded = SyncState::load(&a.vault, "folder-1").unwrap();
    assert_eq!(loaded, a.state);
    // Saving the state must not create replicated ops.
    let (ops, _) = a.vault.local_ops_since(a.state.cursor).unwrap();
    assert!(ops.is_empty());
    assert_eq!(
        SyncState::load(&a.vault, "other").unwrap(),
        SyncState::new(a.vault.vault_id())
    );
    // A state of another vault is refused.
    let mut other = Device::new(new_vault(dir(&tmp), "o.db"));
    let err = SyncEngine::default()
        .sync(&mut other.vault, &b, &mut a.state.clone())
        .await
        .unwrap_err();
    assert!(matches!(err, sync::SyncError::StateMismatch { .. }));
}

#[tokio::test]
async fn tampered_and_renamed_segments_are_rejected() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    add_host(&mut a.vault, "one");
    a.sync(&b).await;
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));

    let files = segment_files(&b, &a.vault, &a.vault).await;
    let (seg, path) = &files[0];
    let original = std::fs::read(path).unwrap();
    let mut bytes = original.clone();
    let mid = bytes.len() / 2;
    bytes[mid] ^= 0x01;
    std::fs::write(path, &bytes).unwrap();

    let r = bdev.sync(&b).await;
    assert!(
        matches!(&r.issues[..], [Issue::Tampered { name, .. }] if *name == seg.name),
        "{:?}",
        r.issues
    );
    assert!(labels(&bdev.vault).is_empty(), "nothing was applied");
    assert!(bdev.state.head(a.vault.device_id()).is_none());

    // A valid segment moved to another position fails authentication too.
    std::fs::write(path, &original).unwrap();
    let moved = SegmentName::new(
        a.vault.vault_id(),
        a.vault.device_id(),
        2,
        SegmentKind::Delta,
    )
    .unwrap();
    b.put(&moved.name, &original, None).await.unwrap();
    let r = bdev.sync(&b).await;
    assert_eq!(labels(&bdev.vault), vec!["one"], "segment 1 is fine again");
    assert!(
        matches!(&r.issues[..], [Issue::Tampered { name, .. }] if *name == moved.name),
        "{:?}",
        r.issues
    );
}

#[tokio::test]
async fn truncation_and_rollback_are_detected() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    add_host(&mut a.vault, "one");
    a.sync(&b).await;
    bdev.sync(&b).await;
    add_host(&mut a.vault, "two");
    a.sync(&b).await;
    add_host(&mut a.vault, "three");
    a.sync(&b).await;

    let files = segment_files(&b, &a.vault, &a.vault).await;
    assert_eq!(files.len(), 3);
    let seg2 = std::fs::read(&files[1].1).unwrap();
    std::fs::remove_file(&files[1].1).unwrap();

    // Truncation in the middle of A's chain: B stops before the gap.
    let r = bdev.sync(&b).await;
    assert_eq!(
        r.issues,
        vec![Issue::Gap {
            device: a.vault.device_id(),
            expected: 2,
            found: 3
        }]
    );
    assert_eq!(labels(&bdev.vault), vec!["one"]);

    // Once the file reappears (e.g. it was just slow to propagate) everything is applied.
    std::fs::write(&files[1].1, &seg2).unwrap();
    let r = bdev.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(labels(&bdev.vault), vec!["one", "three", "two"]);

    // Rollback: the storage hides A's newest segment from a device that has seen it.
    std::fs::remove_file(&files[2].1).unwrap();
    let r = bdev.sync(&b).await;
    assert_eq!(
        r.issues,
        vec![Issue::Rollback {
            device: a.vault.device_id(),
            expected: 3,
            visible: 2
        }]
    );

    // A notices that its own uploads were rolled back and re-seeds with a snapshot.
    let r = a.sync(&b).await;
    assert!(r.issues.iter().any(|i| matches!(i, Issue::Rollback { .. })));
    let up = r.uploaded.unwrap();
    assert_eq!((up.kind, up.counter), (SegmentKind::Snapshot, 4));
    let r = bdev.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
}

#[tokio::test]
async fn compaction_keeps_data_and_prunes_safely() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    for i in 0..3 {
        add_host(&mut a.vault, &format!("a{i}"));
        a.sync(&b).await;
        add_host(&mut bdev.vault, &format!("b{i}"));
        bdev.sync(&b).await;
    }
    a.sync(&b).await;
    let mut c = Device::new(replica(&a.vault, dir(&tmp), "c.db"));
    c.sync(&b).await;
    assert_eq!(segment_files(&b, &a.vault, &a.vault).await.len(), 3);

    // Own-only compaction.
    let r = SyncEngine::default()
        .compact(&mut a.vault, &b, &mut a.state, CompactOptions::default())
        .await
        .unwrap();
    let snap = r.snapshot.unwrap();
    assert_eq!(snap.kind, SegmentKind::Snapshot);
    assert_eq!(r.deleted.len(), 3);
    let files = segment_files(&b, &a.vault, &a.vault).await;
    assert_eq!(files.len(), 1);
    assert_eq!(segment_files(&b, &a.vault, &bdev.vault).await.len(), 3);

    // A device that was in sync before, and a brand-new device, both see everything.
    let r = c.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    let mut d = Device::new(replica(&a.vault, dir(&tmp), "d.db"));
    let r = d.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    let all = vec!["a0", "a1", "a2", "b0", "b1", "b2"];
    assert_eq!(labels(&d.vault), all);

    // Pruning other devices' segments covered by a new snapshot.
    let r = SyncEngine::default()
        .compact(
            &mut a.vault,
            &b,
            &mut a.state,
            CompactOptions {
                prune_foreign: true,
            },
        )
        .await
        .unwrap();
    assert!(r.sync.is_clean());
    assert!(segment_files(&b, &a.vault, &bdev.vault).await.is_empty());
    assert_eq!(segment_files(&b, &a.vault, &a.vault).await.len(), 1);

    // B keeps working: its next segment chains onto the pruned history, and every device
    // (old and new) verifies it through the snapshot's coverage.
    add_host(&mut bdev.vault, "b3");
    let r = bdev.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(r.uploaded.unwrap().counter, 4);
    for dev in [&mut a, &mut c, &mut d] {
        let r = dev.sync(&b).await;
        assert!(r.is_clean(), "{:?}", r.issues);
        assert!(labels(&dev.vault).contains(&"b3".to_owned()));
    }
    let mut e = Device::new(replica(&a.vault, dir(&tmp), "e.db"));
    let r = e.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(labels(&e.vault).len(), 7);
}

#[tokio::test]
async fn forks_are_reported() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    add_host(&mut a.vault, "one");
    a.sync(&b).await;
    let stale = a.state.clone();
    add_host(&mut a.vault, "two");
    a.sync(&b).await;
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    bdev.sync(&b).await;

    // Simulate a restored backup of A: same device id, stale state, writes another #2.
    std::fs::remove_file(&segment_files(&b, &a.vault, &a.vault).await[1].1).unwrap();
    let mut restored = stale;
    add_host(&mut a.vault, "three");
    let r = SyncEngine::default()
        .sync(&mut a.vault, &b, &mut restored)
        .await
        .unwrap();
    assert_eq!(r.uploaded.unwrap().counter, 2);
    let r = bdev.sync(&b).await;
    assert!(
        r.issues.contains(&Issue::Fork {
            device: a.vault.device_id(),
            counter: 2
        }),
        "{:?}",
        r.issues
    );
}

#[tokio::test]
async fn conflict_copies_and_foreign_files_are_ignored() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    add_host(&mut a.vault, "one");
    a.sync(&b).await;
    let files = segment_files(&b, &a.vault, &a.vault).await;
    let p = &files[0].1;
    let copy = p.with_file_name(format!(
        "{} (conflicted copy 2026-01-01).seg",
        p.file_stem().unwrap().to_str().unwrap()
    ));
    std::fs::copy(p, copy).unwrap();
    std::fs::write(p.with_file_name("notes.txt"), b"hello").unwrap();
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    let r = bdev.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(r.ignored.len(), 1, "{:?}", r.ignored);
    assert_eq!(labels(&bdev.vault), vec!["one"]);
}

/// Writes an unauthenticated file under a well-formed segment name of `device`.
fn plant(b: &FolderBackend, v: &Vault, device: &Vault, first: u64, last: u64) -> String {
    let name = format!(
        "{}{}/{first:016x}-{last:016x}-00.seg",
        segments_prefix(v.vault_id()),
        device.device_id()
    );
    let p = b.root().join(&name);
    std::fs::create_dir_all(p.parent().unwrap()).unwrap();
    std::fs::write(p, b"junk").unwrap();
    name
}

#[tokio::test]
async fn planted_junk_does_not_hide_a_rollback() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    for l in ["one", "two", "three"] {
        add_host(&mut a.vault, l);
        a.sync(&b).await;
    }
    bdev.sync(&b).await;
    let own = a.vault.device_id();

    // The storage deletes A's chain and plants a junk name above it.
    for (_, p) in segment_files(&b, &a.vault, &a.vault).await {
        std::fs::remove_file(p).unwrap();
    }
    let junk = plant(&b, &a.vault, &a.vault, 4, 4);
    add_host(&mut a.vault, "four");
    let r = a.sync(&b).await;
    assert!(
        r.issues.contains(&Issue::Rollback {
            device: own,
            expected: 3,
            visible: 0
        }),
        "{:?}",
        r.issues
    );
    assert!(r.issues.iter().any(
        |i| matches!(i, Issue::Tampered { device, name, .. } if *device == own && *name == junk)
    ));
    // A re-seeds above the junk instead of chaining a delta onto it.
    let up = r.uploaded.unwrap();
    assert_eq!((up.kind, up.counter), (SegmentKind::Snapshot, 5));
    assert!(a.sync(&b).await.is_clean());

    // Other devices, old and new, skip the junk and converge.
    let r = bdev.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(labels(&bdev.vault), vec!["four", "one", "three", "two"]);
    let mut c = Device::new(replica(&a.vault, dir(&tmp), "c.db"));
    let r = c.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
    assert_eq!(labels(&c.vault).len(), 4);
}

#[tokio::test]
async fn junk_at_the_head_position_is_not_a_fork() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    add_host(&mut a.vault, "one");
    a.sync(&b).await;
    add_host(&mut a.vault, "two");
    a.sync(&b).await;
    bdev.sync(&b).await;
    let own = a.vault.device_id();

    // Head file replaced by junk at the same position: a rollback, repaired by A.
    std::fs::remove_file(&segment_files(&b, &a.vault, &a.vault).await[1].1).unwrap();
    plant(&b, &a.vault, &a.vault, 2, 2);
    let r = bdev.sync(&b).await;
    assert!(!r.issues.iter().any(|i| matches!(i, Issue::Fork { .. })));
    assert!(r.issues.contains(&Issue::Rollback {
        device: own,
        expected: 2,
        visible: 1
    }));
    let r = a.sync(&b).await;
    assert!(!r.upload_blocked, "{:?}", r.issues);
    let up = r.uploaded.unwrap();
    assert_eq!((up.kind, up.counter), (SegmentKind::Snapshot, 3));
    assert!(bdev.sync(&b).await.is_clean());

    // Junk next to a real delta is reported once and skipped, not taken for a fork.
    add_host(&mut a.vault, "three");
    assert_eq!(a.sync(&b).await.uploaded.unwrap().counter, 4);
    plant(&b, &a.vault, &a.vault, 4, 4);
    let r = bdev.sync(&b).await;
    assert!(
        matches!(&r.issues[..], [Issue::Tampered { device, .. }] if *device == own),
        "{:?}",
        r.issues
    );
    assert_eq!(labels(&bdev.vault), vec!["one", "three", "two"]);
    assert!(bdev.sync(&b).await.is_clean());
}

#[tokio::test]
async fn a_bad_newest_snapshot_falls_back_to_the_chain() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    add_host(&mut a.vault, "one");
    a.sync(&b).await;
    add_host(&mut a.vault, "two");
    a.sync(&b).await;
    let own = a.vault.device_id();
    let junk = plant(&b, &a.vault, &a.vault, 0, 9);

    let mut c = Device::new(replica(&a.vault, dir(&tmp), "c.db"));
    let r = c.sync(&b).await;
    assert_eq!(labels(&c.vault), vec!["one", "two"], "deltas still applied");
    assert!(
        matches!(&r.issues[..], [Issue::Tampered { device, name, .. }] if *device == own && *name == junk),
        "{:?}",
        r.issues
    );
    // The owner re-seeds above the junk; readers then skip it.
    let up = a.sync(&b).await.uploaded.unwrap();
    assert_eq!((up.kind, up.counter), (SegmentKind::Snapshot, 10));
    let r = c.sync(&b).await;
    assert!(r.is_clean(), "{:?}", r.issues);
}

/// A folder backend whose reads take a while, counting how many run at once.
struct SlowReads {
    inner: FolderBackend,
    running: std::sync::atomic::AtomicUsize,
    most: std::sync::atomic::AtomicUsize,
}

#[async_trait::async_trait]
impl SyncBackend for SlowReads {
    async fn list(&self, prefix: &str) -> Result<Vec<sync::ObjectInfo>, sync::SyncError> {
        self.inner.list(prefix).await
    }
    async fn get(&self, name: &str) -> Result<Vec<u8>, sync::SyncError> {
        use std::sync::atomic::Ordering::SeqCst;
        let now = self.running.fetch_add(1, SeqCst) + 1;
        self.most.fetch_max(now, SeqCst);
        tokio::time::sleep(std::time::Duration::from_millis(20)).await;
        self.running.fetch_sub(1, SeqCst);
        self.inner.get(name).await
    }
    async fn put(
        &self,
        name: &str,
        bytes: &[u8],
        precondition: Option<sync::Precondition>,
    ) -> Result<String, sync::SyncError> {
        self.inner.put(name, bytes, precondition).await
    }
    async fn delete(&self, name: &str) -> Result<(), sync::SyncError> {
        self.inner.delete(name).await
    }
}

#[tokio::test]
async fn segments_are_downloaded_a_few_at_a_time_and_applied_in_order() {
    let (tmp, b) = setup();
    let mut a = Device::new(new_vault(dir(&tmp), "a.db"));
    let mut bdev = Device::new(replica(&a.vault, dir(&tmp), "b.db"));
    let mut names = Vec::new();
    for i in 0..9 {
        let name = format!("host-{i}");
        add_host(&mut a.vault, &name);
        names.push(name);
        a.sync(&b).await;
    }
    // A gap after the sixth: the segments after it are not applied, and the bad one there
    // (downloaded ahead) is not reported.
    let files = segment_files(&b, &a.vault, &a.vault).await;
    assert_eq!(files.len(), 9);
    std::fs::remove_file(&files[6].1).unwrap();
    std::fs::write(&files[7].1, b"junk").unwrap();

    let slow = SlowReads {
        inner: FolderBackend::new(b.root().to_path_buf()),
        running: 0.into(),
        most: 0.into(),
    };
    let r = SyncEngine::default()
        .sync(&mut bdev.vault, &slow, &mut bdev.state)
        .await
        .unwrap();
    assert_eq!(
        r.issues,
        vec![Issue::Gap {
            device: a.vault.device_id(),
            expected: 7,
            found: 8
        }]
    );
    assert_eq!(r.segments_applied, 6);
    let mut expected = names[..6].to_vec();
    expected.sort();
    assert_eq!(labels(&bdev.vault), expected);
    let most = slow.most.load(std::sync::atomic::Ordering::SeqCst);
    assert!((2..=4).contains(&most), "{most} downloads at once");
}
