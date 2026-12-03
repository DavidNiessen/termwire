// SPDX-License-Identifier: GPL-3.0-or-later
//! Reading and writing whole files (or parts of them) for an in-app editor or viewer.
//!
//! * [`read_file`] refuses anything that is not a regular file and stops at a size limit.
//! * [`write_atomic`] writes to a new, randomly named part file (created with `O_EXCL`, so a
//!   planted symlink is never followed), keeps the permissions of the file it replaces and
//!   renames it over the original, so a failed save never leaves a truncated file behind. A
//!   symlink is saved through: its target is replaced, the link stays.
//! * [`Expect`] makes saves conflict-aware: a file that changed (size or modification time)
//!   since it was read is not overwritten unless the caller says so.

use crate::error::FsError;
use crate::fs::{Entry, EntryKind, FileSystem};
use crate::transfer::create_random_part;
use std::time::SystemTime;
use tokio::io::{AsyncReadExt, AsyncWriteExt};

/// Size and modification time of a file, as seen when it was read.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Stamp {
    pub size: u64,
    pub modified: Option<SystemTime>,
}

impl From<&Entry> for Stamp {
    fn from(e: &Entry) -> Self {
        Self {
            size: e.size,
            modified: e.modified,
        }
    }
}

/// What a save expects to find at the destination.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Expect {
    /// Nothing: the file must not exist yet ([`FsError::AlreadyExists`] otherwise).
    New,
    /// The file as it was read; [`FsError::RemoteChanged`] if it changed or disappeared.
    Unchanged(Stamp),
    /// Anything: create or overwrite.
    Any,
}

/// A file read into memory.
#[derive(Debug, Clone)]
pub struct FileContent {
    pub bytes: Vec<u8>,
    /// The file's metadata when it was read.
    pub entry: Entry,
}

/// Reads all of `path` if it is a regular file of at most `max` bytes.
///
/// # Errors
/// [`FsError::Unsupported`] for directories and special files, [`FsError::LimitExceeded`] when
/// the file is larger than `max`, and any error of the file system.
pub async fn read_file(fs: &dyn FileSystem, path: &str, max: u64) -> Result<FileContent, FsError> {
    let entry = fs.stat(path).await?;
    if entry.kind != EntryKind::File {
        return Err(FsError::Unsupported(format!(
            "{path} is not a regular file"
        )));
    }
    if entry.size > max {
        return Err(FsError::LimitExceeded(format!(
            "{path} is larger than {max} bytes"
        )));
    }
    let mut r = fs.open_read(path, 0).await?;
    let mut bytes = Vec::with_capacity(usize::try_from(entry.size).unwrap_or(0));
    // The file may have grown since `stat`: never read more than the limit.
    let n = (&mut r)
        .take(max + 1)
        .read_to_end(&mut bytes)
        .await
        .map_err(|e| FsError::stream(&e, path))?;
    if n as u64 > max {
        return Err(FsError::LimitExceeded(format!(
            "{path} is larger than {max} bytes"
        )));
    }
    Ok(FileContent { bytes, entry })
}

/// Reads up to `len` bytes of `path` starting at `offset` (fewer at the end of the file).
///
/// # Errors
/// Any error of the file system.
pub async fn read_range(
    fs: &dyn FileSystem,
    path: &str,
    offset: u64,
    len: u64,
) -> Result<Vec<u8>, FsError> {
    let mut r = fs.open_read(path, offset).await?;
    let mut out = Vec::with_capacity(usize::try_from(len.min(1 << 20)).unwrap_or(0));
    (&mut r)
        .take(len)
        .read_to_end(&mut out)
        .await
        .map_err(|e| FsError::stream(&e, path))?;
    Ok(out)
}

/// The path a save of `path` writes to: the target of a symlink, `path` otherwise.
async fn save_target(fs: &dyn FileSystem, path: &str) -> Result<(String, Option<Entry>), FsError> {
    match fs.lstat(path).await {
        Ok(e) if e.kind == EntryKind::Symlink => {
            let target = fs.canonicalize(path).await?;
            let entry = fs.stat(&target).await?;
            Ok((target, Some(entry)))
        }
        Ok(e) => Ok((path.to_owned(), Some(e))),
        Err(FsError::NotFound(_)) => Ok((path.to_owned(), None)),
        Err(e) => Err(e),
    }
}

/// Saves `bytes` to `path` atomically (part file + rename) and returns the new metadata.
///
/// # Errors
/// [`FsError::RemoteChanged`] / [`FsError::AlreadyExists`] when `expect` does not hold,
/// [`FsError::Unsupported`] when `path` is not a regular file, and any error of the file system.
pub async fn write_atomic(
    fs: &dyn FileSystem,
    path: &str,
    bytes: &[u8],
    expect: Expect,
) -> Result<Entry, FsError> {
    let (target, existing) = save_target(fs, path).await?;
    match (&existing, expect) {
        (Some(e), _) if e.kind != EntryKind::File => {
            return Err(FsError::Unsupported(format!(
                "{path} is not a regular file"
            )));
        }
        (Some(_), Expect::New) => return Err(FsError::AlreadyExists(path.to_owned())),
        (Some(e), Expect::Unchanged(s)) if Stamp::from(e) != s => {
            return Err(FsError::RemoteChanged(path.to_owned()));
        }
        (None, Expect::Unchanged(_)) => return Err(FsError::RemoteChanged(path.to_owned())),
        _ => {}
    }
    let (part, mut w) = create_random_part(fs, &target).await?;
    // Give the part file the file's permissions (while it can still be written) before any
    // of the content is in it: a private file is never readable by others, not even while
    // it is saved. If that fails for a private file, nothing is written.
    let mode = existing.as_ref().and_then(|e| e.permissions);
    if let Some(p) = mode
        && let Err(e) = fs.chmod(&part, (p & 0o7777) | 0o600).await
        // No permission bits for group or others (0o077).
        && p.trailing_zeros() >= 6
    {
        drop(w);
        let _ = fs.remove_file(&part).await;
        return Err(e);
    }
    let written = async {
        w.write_all(bytes).await?;
        w.shutdown().await
    }
    .await;
    if let Err(e) = written {
        let _ = fs.remove_file(&part).await;
        return Err(FsError::stream(&e, &part));
    }
    if let Some(p) = mode {
        let _ = fs.chmod(&part, p & 0o7777).await;
    }
    if let Err(e) = fs.rename_replace(&part, &target).await {
        let _ = fs.remove_file(&part).await;
        return Err(e);
    }
    fs.stat(&target).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::Local;

    fn s(p: &std::path::Path) -> String {
        p.to_string_lossy().into_owned()
    }

    #[tokio::test]
    async fn reads_whole_files_and_ranges() {
        let d = tempfile::tempdir().expect("tmp");
        let f = d.path().join("a.txt");
        std::fs::write(&f, b"hello world").expect("w");
        let c = read_file(&Local, &s(&f), 1024).await.expect("read");
        assert_eq!(c.bytes, b"hello world");
        assert_eq!(c.entry.size, 11);
        assert_eq!(
            read_range(&Local, &s(&f), 6, 100).await.expect("range"),
            b"world"
        );
        assert!(matches!(
            read_file(&Local, &s(&f), 5).await,
            Err(FsError::LimitExceeded(_))
        ));
        assert!(matches!(
            read_file(&Local, &s(d.path()), 1024).await,
            Err(FsError::Unsupported(_))
        ));
    }

    #[tokio::test]
    async fn writes_atomically_and_detects_conflicts() {
        let d = tempfile::tempdir().expect("tmp");
        let f = d.path().join("conf.ini");
        let p = s(&f);
        write_atomic(&Local, &p, b"a=1\n", Expect::New)
            .await
            .expect("create");
        assert_eq!(std::fs::read(&f).expect("r"), b"a=1\n");
        assert!(matches!(
            write_atomic(&Local, &p, b"x", Expect::New).await,
            Err(FsError::AlreadyExists(_))
        ));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            std::fs::set_permissions(&f, std::fs::Permissions::from_mode(0o640)).expect("chmod");
        }
        let stamp = Stamp::from(&Local.stat(&p).await.expect("stat"));
        let saved = write_atomic(&Local, &p, b"a=2\n", Expect::Unchanged(stamp))
            .await
            .expect("save");
        assert_eq!(std::fs::read(&f).expect("r"), b"a=2\n");
        assert_eq!(saved.size, 4);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let m = std::fs::metadata(&f).expect("meta").permissions().mode();
            assert_eq!(m & 0o777, 0o640, "permissions kept");
        }

        // Changed elsewhere since it was read: refused, then forced.
        std::fs::write(&f, b"a=3, from elsewhere\n").expect("w");
        assert!(matches!(
            write_atomic(&Local, &p, b"a=4\n", Expect::Unchanged(stamp)).await,
            Err(FsError::RemoteChanged(_))
        ));
        write_atomic(&Local, &p, b"a=4\n", Expect::Any)
            .await
            .expect("force");
        assert_eq!(std::fs::read(&f).expect("r"), b"a=4\n");

        // Deleted since it was read.
        let gone = d.path().join("gone");
        assert!(matches!(
            write_atomic(&Local, &s(&gone), b"x", Expect::Unchanged(stamp)).await,
            Err(FsError::RemoteChanged(_))
        ));

        let leftovers = std::fs::read_dir(d.path())
            .expect("ls")
            .filter_map(Result::ok)
            .filter(|e| e.file_name().to_string_lossy().ends_with("sshc-part"))
            .count();
        assert_eq!(leftovers, 0, "part files left behind");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn saves_through_symlinks() {
        let d = tempfile::tempdir().expect("tmp");
        let real = d.path().join("real.txt");
        let link = d.path().join("link.txt");
        std::fs::write(&real, b"old").expect("w");
        std::os::unix::fs::symlink(&real, &link).expect("symlink");
        write_atomic(&Local, &s(&link), b"new", Expect::Any)
            .await
            .expect("save");
        assert_eq!(std::fs::read(&real).expect("r"), b"new");
        assert!(
            std::fs::symlink_metadata(&link)
                .expect("meta")
                .file_type()
                .is_symlink()
        );
    }
}
