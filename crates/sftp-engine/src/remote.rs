// SPDX-License-Identifier: GPL-3.0-or-later
//! A remote file system over SFTP (`russh-sftp`).

use crate::error::FsError;
use crate::fs::{Entry, EntryKind, FileReader, FileSystem, FileWriter, FsKind, WriteMode};
use crate::path::{
    remote_file_name, remote_join, remote_parent, validate_name, validate_remote_name,
};
use async_trait::async_trait;
use russh_sftp::client::error::Error as SftpError;
use russh_sftp::client::{RawSftpSession, SftpSession};
use russh_sftp::protocol::{FileAttributes, FileType, OpenFlags, StatusCode};
use std::io::SeekFrom;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::AsyncSeekExt;

/// Maximum number of symlinks resolved (one `stat` each) per directory listing.
const MAX_LINK_RESOLVES: usize = 256;
/// Most entries (and bytes of names) one listing reads before giving up, so a hostile server
/// streaming endless `READDIR` answers cannot exhaust memory.
pub const MAX_LIST_ENTRIES: usize = 250_000;
const MAX_LIST_NAME_BYTES: usize = 64 * 1024 * 1024;

/// An SFTP session as a [`FileSystem`]. Cheap to clone.
#[derive(Clone)]
pub struct Remote {
    session: Arc<SftpSession>,
    lister: Option<Arc<RawSftpSession>>,
}

impl std::fmt::Debug for Remote {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Remote").finish_non_exhaustive()
    }
}

impl Remote {
    /// A remote file system on `session`. Listings use `russh-sftp`'s `read_dir`, which reads
    /// until the server says it is done; use [`Self::with_lister`] for untrusted servers.
    #[must_use]
    pub fn new(session: SftpSession) -> Self {
        Self::from_arc(Arc::new(session))
    }

    #[must_use]
    pub fn from_arc(session: Arc<SftpSession>) -> Self {
        Self {
            session,
            lister: None,
        }
    }

    /// Like [`Self::new`], with a second (initialized) SFTP session on its own channel that
    /// reads listings page by page and stops after [`MAX_LIST_ENTRIES`] entries.
    #[must_use]
    pub fn with_lister(session: SftpSession, lister: RawSftpSession) -> Self {
        Self {
            session: Arc::new(session),
            lister: Some(Arc::new(lister)),
        }
    }

    /// The underlying session (for operations not covered by [`FileSystem`]).
    #[must_use]
    pub fn session(&self) -> &Arc<SftpSession> {
        &self.session
    }
}

fn kind_of(t: FileType) -> EntryKind {
    match t {
        FileType::Dir => EntryKind::Dir,
        FileType::File => EntryKind::File,
        FileType::Symlink => EntryKind::Symlink,
        FileType::Other => EntryKind::Other,
    }
}

fn time(t: Option<u32>) -> Option<SystemTime> {
    t.map(|s| UNIX_EPOCH + Duration::from_secs(u64::from(s)))
}

fn unix_secs(t: SystemTime) -> u32 {
    t.duration_since(UNIX_EPOCH)
        .map_or(0, |d| u32::try_from(d.as_secs()).unwrap_or(u32::MAX))
}

fn entry_from(name: String, path: String, a: &FileAttributes) -> Entry {
    Entry {
        hidden: name.starts_with('.'),
        name,
        path,
        kind: kind_of(a.file_type()),
        size: a.size.unwrap_or(0),
        modified: time(a.mtime),
        accessed: time(a.atime),
        permissions: a.permissions.map(|p| p & 0o7777),
        uid: a.uid,
        gid: a.gid,
        owner: a.user.clone(),
        group: a.group.clone(),
        link_target_kind: None,
    }
}

/// Reads a directory page by page (`OPENDIR`/`READDIR`), giving up with
/// [`FsError::LimitExceeded`] after [`MAX_LIST_ENTRIES`] entries or 64 MiB of names.
async fn read_dir_capped(
    raw: &RawSftpSession,
    path: &str,
) -> Result<Vec<(String, FileAttributes)>, FsError> {
    let handle = raw
        .opendir(path)
        .await
        .map_err(|e| FsError::sftp(&e, path))?
        .handle;
    let mut out = Vec::new();
    let mut bytes = 0usize;
    let result = loop {
        match raw.readdir(&handle).await {
            Ok(page) => {
                for f in page.files {
                    if f.filename == "." || f.filename == ".." {
                        continue;
                    }
                    bytes += f.filename.len();
                    out.push((f.filename, f.attrs));
                }
                if out.len() > MAX_LIST_ENTRIES || bytes > MAX_LIST_NAME_BYTES {
                    break Err(FsError::LimitExceeded(format!(
                        "{path} has more than {MAX_LIST_ENTRIES} entries"
                    )));
                }
            }
            Err(SftpError::Status(s)) if s.status_code == StatusCode::Eof => break Ok(()),
            Err(e) => break Err(FsError::sftp(&e, path)),
        }
    };
    if let Err(e) = raw.close(&handle).await {
        tracing::debug!("closing directory {path}: {e}");
    }
    result.map(|()| out)
}

fn name_for(path: &str) -> String {
    remote_file_name(path).unwrap_or_else(|| path.to_owned())
}

#[async_trait]
impl FileSystem for Remote {
    fn kind(&self) -> FsKind {
        FsKind::Remote
    }

    fn join(&self, dir: &str, name: &str) -> Result<String, FsError> {
        remote_join(dir, name)
    }

    fn parent(&self, path: &str) -> Option<String> {
        remote_parent(path)
    }

    fn file_name(&self, path: &str) -> Option<String> {
        remote_file_name(path)
    }

    async fn list(&self, path: &str) -> Result<Vec<Entry>, FsError> {
        let rd: Vec<(String, FileAttributes)> = match &self.lister {
            Some(raw) => read_dir_capped(raw, path).await?,
            None => self
                .session
                .read_dir(path)
                .await
                .map_err(|e| FsError::sftp(&e, path))?
                .map(|de| (de.file_name(), de.metadata()))
                .collect(),
        };
        let mut out = Vec::new();
        let mut resolved = 0usize;
        for (name, attrs) in rd {
            // Never trust server-provided names: drop anything that is not a single remote
            // path component. Other odd names (`a\\b`, control characters…) are real files:
            // they are listed (so they can be deleted, and a download reports them as
            // skipped instead of silently leaving them out); local joins refuse them.
            if let Err(e) = validate_remote_name(&name) {
                tracing::warn!(dir = %path, "ignoring unsafe entry name from server: {e}");
                continue;
            }
            if validate_name(&name).is_err() {
                tracing::debug!(dir = %path, name = ?name, "entry name cannot be stored locally");
            }
            let full = remote_join(path, &name)?;
            let mut e = entry_from(name, full, &attrs);
            if e.kind == EntryKind::Symlink && resolved < MAX_LINK_RESOLVES {
                resolved += 1;
                e.link_target_kind = self
                    .session
                    .metadata(e.path.as_str())
                    .await
                    .ok()
                    .map(|a| kind_of(a.file_type()));
            }
            out.push(e);
        }
        Ok(out)
    }

    async fn stat(&self, path: &str) -> Result<Entry, FsError> {
        let a = self
            .session
            .metadata(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))?;
        Ok(entry_from(name_for(path), path.to_owned(), &a))
    }

    async fn lstat(&self, path: &str) -> Result<Entry, FsError> {
        let a = self
            .session
            .symlink_metadata(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))?;
        let mut e = entry_from(name_for(path), path.to_owned(), &a);
        if e.kind == EntryKind::Symlink {
            e.link_target_kind = self
                .session
                .metadata(path)
                .await
                .ok()
                .map(|a| kind_of(a.file_type()));
        }
        Ok(e)
    }

    async fn canonicalize(&self, path: &str) -> Result<String, FsError> {
        self.session
            .canonicalize(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))
    }

    async fn home(&self) -> Result<String, FsError> {
        self.canonicalize(".").await
    }

    async fn mkdir(&self, path: &str) -> Result<(), FsError> {
        match self.session.create_dir(path).await {
            Ok(()) => Ok(()),
            Err(e) => {
                // SFTP v3 reports "exists" as a generic failure.
                if self.session.symlink_metadata(path).await.is_ok() {
                    Err(FsError::AlreadyExists(path.to_owned()))
                } else {
                    Err(FsError::sftp(&e, path))
                }
            }
        }
    }

    async fn remove_file(&self, path: &str) -> Result<(), FsError> {
        self.session
            .remove_file(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))
    }

    async fn remove_dir(&self, path: &str) -> Result<(), FsError> {
        self.session
            .remove_dir(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))
    }

    async fn rename(&self, from: &str, to: &str) -> Result<(), FsError> {
        self.session
            .rename(from, to)
            .await
            .map_err(|e| FsError::sftp(&e, from))
    }

    async fn rename_replace(&self, from: &str, to: &str) -> Result<(), FsError> {
        match self.session.posix_rename(from, to).await {
            Ok(true) => Ok(()),
            Ok(false) => {
                // No posix-rename@openssh.com: emulate (not atomic).
                if let Ok(e) = self.lstat(to).await
                    && e.kind != EntryKind::Dir
                {
                    self.remove_file(to).await?;
                }
                self.rename(from, to).await
            }
            Err(e) => Err(FsError::sftp(&e, from)),
        }
    }

    async fn chmod(&self, path: &str, mode: u32) -> Result<(), FsError> {
        let attrs = FileAttributes {
            permissions: Some(mode & 0o7777),
            ..FileAttributes::empty()
        };
        self.session
            .set_metadata(path, attrs)
            .await
            .map_err(|e| FsError::sftp(&e, path))
    }

    async fn set_times(
        &self,
        path: &str,
        modified: SystemTime,
        accessed: Option<SystemTime>,
    ) -> Result<(), FsError> {
        // SFTP v3 sets both times at once.
        let attrs = FileAttributes {
            mtime: Some(unix_secs(modified)),
            atime: Some(unix_secs(accessed.unwrap_or(modified))),
            ..FileAttributes::empty()
        };
        self.session
            .set_metadata(path, attrs)
            .await
            .map_err(|e| FsError::sftp(&e, path))
    }

    async fn read_link(&self, path: &str) -> Result<String, FsError> {
        self.session
            .read_link(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))
    }

    async fn disk_usage(&self, path: &str) -> Result<Option<crate::DiskUsage>, FsError> {
        let Some(v) = self
            .session
            .fs_info(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))?
        else {
            return Ok(None);
        };
        let unit = if v.fragment_size > 0 {
            v.fragment_size
        } else {
            v.block_size
        };
        Ok(Some(crate::DiskUsage {
            total: v.blocks.saturating_mul(unit),
            available: v.blocks_avail.saturating_mul(unit),
        }))
    }

    async fn open_read(&self, path: &str, offset: u64) -> Result<FileReader, FsError> {
        let mut f = self
            .session
            .open(path)
            .await
            .map_err(|e| FsError::sftp(&e, path))?;
        if offset > 0 {
            f.seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| FsError::stream(&e, path))?;
        }
        Ok(Box::new(f))
    }

    async fn open_write(&self, path: &str, mode: WriteMode) -> Result<FileWriter, FsError> {
        let flags = match mode {
            WriteMode::Truncate => OpenFlags::CREATE | OpenFlags::TRUNCATE | OpenFlags::WRITE,
            WriteMode::CreateNew => OpenFlags::CREATE | OpenFlags::EXCLUDE | OpenFlags::WRITE,
            WriteMode::Resume { .. } => OpenFlags::WRITE,
        };
        // Resume only continues a regular file, never a symlink planted under its name.
        let before = match mode {
            WriteMode::Resume { .. } => {
                let a = self
                    .session
                    .symlink_metadata(path)
                    .await
                    .map_err(|e| FsError::sftp(&e, path))?;
                if a.file_type() != FileType::File {
                    return Err(FsError::UnsafePath(format!("{path} is not a regular file")));
                }
                Some(a)
            }
            _ => None,
        };
        let mut f = match self.session.open_with_flags(path, flags).await {
            Ok(f) => f,
            // SFTP v3 reports "exists" as a generic failure.
            Err(_)
                if mode == WriteMode::CreateNew
                    && self.session.symlink_metadata(path).await.is_ok() =>
            {
                return Err(FsError::AlreadyExists(path.to_owned()));
            }
            Err(e) => return Err(FsError::sftp(&e, path)),
        };
        if let (WriteMode::Resume { offset }, Some(before)) = (mode, before) {
            let a = f.metadata().await.map_err(|e| FsError::sftp(&e, path))?;
            // Swapped for a symlink between the check and the open: the handle then
            // describes another file.
            let same = a.size == before.size
                && a.mtime == before.mtime
                && a.uid == before.uid
                && a.gid == before.gid
                && a.permissions == before.permissions;
            if !same {
                return Err(FsError::UnsafePath(format!("{path} changed while opening")));
            }
            let size = a.size.unwrap_or(0);
            if size < offset {
                return Err(FsError::Io(format!(
                    "{path}: cannot resume at {offset}, file has {size} bytes"
                )));
            }
            f.seek(SeekFrom::Start(offset))
                .await
                .map_err(|e| FsError::stream(&e, path))?;
        }
        Ok(Box::new(f))
    }
}
