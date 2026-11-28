// SPDX-License-Identifier: GPL-3.0-or-later
//! Pack files: writing the objects a remote lacks (push) and indexing a received pack
//! into the local object database (fetch).
//!
//! Packs we write contain whole objects only (no deltas): the payload is encrypted segment
//! data that neither compresses nor deltifies, so deltas would only cost CPU.

use super::{MAX_WALK, git_err, open_repo};
use crate::error::SyncError;
use gix::ObjectId;
use gix::objs::Kind;
use std::collections::HashSet;
use std::io::Write as _;
use std::path::Path;

/// Largest pack accepted from or sent to a remote.
pub const MAX_PACK: usize = 1 << 30;

/// Every object reachable from `tips` (commits, trees, blobs, tags), skipping `known` and
/// everything reachable only through it. Gitlinks (submodule entries) are not followed.
fn reachable(
    repo: &gix::Repository,
    tips: impl IntoIterator<Item = ObjectId>,
    known: &HashSet<ObjectId>,
) -> Result<Vec<ObjectId>, SyncError> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    let mut stack: Vec<ObjectId> = tips.into_iter().collect();
    while let Some(id) = stack.pop() {
        if known.contains(&id) || !seen.insert(id) {
            continue;
        }
        if seen.len() > MAX_WALK {
            return Err(SyncError::Backend("git: too many objects".into()));
        }
        let obj = repo.find_object(id).map_err(git_err)?;
        match obj.kind {
            Kind::Commit => {
                let c = obj.into_commit();
                stack.push(c.tree_id().map_err(git_err)?.detach());
                stack.extend(c.parent_ids().map(gix::Id::detach));
            }
            Kind::Tree => {
                for e in obj.into_tree().iter() {
                    let e = e.map_err(git_err)?;
                    if !e.mode().is_commit() {
                        stack.push(e.object_id());
                    }
                }
            }
            Kind::Tag => {
                stack.push(obj.into_tag().target_id().map_err(git_err)?.detach());
            }
            Kind::Blob => {}
        }
        out.push(id);
    }
    Ok(out)
}

/// The objects a remote needs to receive `new`, given that it has everything reachable from
/// `remote_tips` (tips we do not have locally are ignored).
pub fn missing_objects(
    repo: &gix::Repository,
    new: ObjectId,
    remote_tips: &[ObjectId],
) -> Result<Vec<ObjectId>, SyncError> {
    let present: Vec<ObjectId> = remote_tips
        .iter()
        .copied()
        .filter(|t| repo.has_object(*t))
        .collect();
    let known: HashSet<ObjectId> = reachable(repo, present, &HashSet::new())?
        .into_iter()
        .collect();
    reachable(repo, [new], &known)
}

fn type_id(kind: Kind) -> u8 {
    match kind {
        Kind::Commit => 1,
        Kind::Tree => 2,
        Kind::Blob => 3,
        Kind::Tag => 4,
    }
}

/// Writes a version 2 pack of `ids` (whole objects, zlib-compressed, SHA-1 trailer).
pub fn write_pack(repo: &gix::Repository, ids: &[ObjectId]) -> Result<Vec<u8>, SyncError> {
    let count =
        u32::try_from(ids.len()).map_err(|_| SyncError::Backend("git: too many objects".into()))?;
    let mut out = Vec::new();
    out.extend_from_slice(b"PACK");
    out.extend_from_slice(&2u32.to_be_bytes());
    out.extend_from_slice(&count.to_be_bytes());
    for id in ids {
        let obj = repo.find_object(*id).map_err(git_err)?;
        let mut size = obj.data.len() as u64;
        let mut byte = (type_id(obj.kind) << 4) | (size & 0x0f) as u8;
        size >>= 4;
        while size != 0 {
            out.push(byte | 0x80);
            byte = (size & 0x7f) as u8;
            size >>= 7;
        }
        out.push(byte);
        let mut z =
            gix::zlib::stream::deflate::Write::new(&mut out, gix::zlib::Compression::BEST_SPEED);
        z.write_all(&obj.data)?;
        z.flush()?;
        if out.len() > MAX_PACK {
            return Err(SyncError::Backend("git: pack too large".into()));
        }
    }
    let mut hasher = gix::hash::hasher(gix::hash::Kind::Sha1);
    hasher.update(&out);
    let digest = hasher.try_finalize().map_err(git_err)?;
    out.extend_from_slice(digest.as_bytes());
    Ok(out)
}

/// Number of objects announced in a pack header (`None` if the header is malformed).
fn pack_count(pack: &[u8]) -> Option<u32> {
    if pack.get(..4)? != b"PACK" {
        return None;
    }
    Some(u32::from_be_bytes(pack.get(8..12)?.try_into().ok()?))
}

/// Verifies `pack` and stores it, with a generated index, in the object database of the
/// repository at `path`. Thin packs are not accepted (we never ask for them).
pub fn store_pack(path: &Path, pack: &[u8]) -> Result<(), SyncError> {
    match pack_count(pack) {
        None => return Err(SyncError::Backend("git: the remote sent no pack".into())),
        Some(0) => return Ok(()),
        Some(_) => {}
    }
    let repo = open_repo(path)?;
    let dir = repo.git_dir().join("objects").join("pack");
    std::fs::create_dir_all(&dir)?;
    let mut input: &[u8] = pack;
    let outcome = gix_pack::Bundle::write_to_directory(
        &mut input,
        Some(&dir),
        &mut gix::progress::Discard,
        &std::sync::atomic::AtomicBool::new(false),
        None::<gix::objs::find::Never>,
        gix::hash::Kind::Sha1,
        gix_pack::bundle::write::Options {
            thread_limit: Some(1),
            ..Default::default()
        },
    )
    .map_err(git_err)?;
    // Nothing collects garbage in this repository, so the pack needs no `.keep` marker.
    if let Some(keep) = outcome.keep_path {
        let _ = std::fs::remove_file(keep);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]
    use super::*;
    use crate::SyncBackend;
    use crate::backends::GitBackend;

    #[tokio::test]
    async fn written_packs_index_and_carry_only_missing_objects() {
        let tmp = tempfile::tempdir().unwrap();
        let src = GitBackend::init(tmp.path().join("src.git")).unwrap();
        src.put("a/one", b"1", None).await.unwrap();
        let first = src.tip().await.unwrap().unwrap();
        src.put("a/two", &vec![7u8; 100_000], None).await.unwrap();
        let second = src.tip().await.unwrap().unwrap();
        let (first, second) = (
            ObjectId::from_hex(first.as_bytes()).unwrap(),
            ObjectId::from_hex(second.as_bytes()).unwrap(),
        );
        let repo = open_repo(src.path()).unwrap();

        // Everything: 2 commits, 2 root trees + 2 `a` trees, 2 blobs.
        let all = missing_objects(&repo, second, &[]).unwrap();
        assert_eq!(all.len(), 8);
        // The remote has `first`: commit 2, its two trees and the new blob.
        let delta = missing_objects(&repo, second, &[first]).unwrap();
        assert_eq!(delta.len(), 4);
        // Unknown remote tips are ignored.
        let unknown = ObjectId::from_hex(b"1111111111111111111111111111111111111111").unwrap();
        assert_eq!(missing_objects(&repo, second, &[unknown]).unwrap().len(), 8);

        let dst_path = tmp.path().join("dst.git");
        GitBackend::init(&dst_path).unwrap();
        let pack = write_pack(&repo, &all).unwrap();
        store_pack(&dst_path, &pack).unwrap();
        let dst = open_repo(&dst_path).unwrap();
        for id in &all {
            assert!(dst.has_object(*id), "{id}");
        }
        // No leftover `.keep` files; an empty pack is accepted; garbage is not.
        let keeps = std::fs::read_dir(dst_path.join("objects/pack"))
            .unwrap()
            .filter(|e| {
                e.as_ref()
                    .unwrap()
                    .path()
                    .extension()
                    .is_some_and(|x| x == "keep")
            })
            .count();
        assert_eq!(keeps, 0);
        store_pack(&dst_path, &write_pack(&repo, &[]).unwrap()).unwrap();
        assert!(store_pack(&dst_path, b"nope").is_err());
        let mut corrupt = pack.clone();
        let n = corrupt.len();
        corrupt[n - 30] ^= 0xff;
        assert!(store_pack(&tmp.path().join("src.git"), &corrupt).is_err());
    }
}
